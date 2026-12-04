import { supabase, SUPABASE_URL, SUPABASE_KEY } from '../supabaseClient';
import {
  dbLocal,
  type LocalVenda,
  type LocalFuncionarioHoras,
  type LocalLancamentoHoras
} from '../db/localDb';

export type SyncStatusType = 'online' | 'offline' | 'syncing';

export interface SyncState {
  status: SyncStatusType;
  isOnline: boolean;
  isSyncing: boolean;
  pendingCount: number;
  lastSyncAt: Date | null;
}

type SyncListener = (state: SyncState) => void;

class SyncService {
  private isOnline: boolean = typeof navigator !== 'undefined' ? navigator.onLine : true;
  private isSyncing: boolean = false;
  private pendingCount: number = 0;
  private lastSyncAt: Date | null = null;
  private listeners: Set<SyncListener> = new Set();
  private intervalId: any = null;
  private tabelaBancoHorasIndisponivel: boolean = false;

  constructor() {
    if (typeof window !== 'undefined') {
      window.addEventListener('online', () => this.handleNetworkChange(true));
      window.addEventListener('offline', () => this.handleNetworkChange(false));

      // Checagem periódica real a cada 15 segundos
      this.intervalId = setInterval(() => {
        this.verificarEAtualizar();
      }, 15000);

      // Verificação inicial rápida
      setTimeout(() => {
        this.verificarEAtualizar();
      }, 500);
    }
  }

  public subscribe(listener: SyncListener): () => void {
    this.listeners.add(listener);
    listener(this.getState());
    return () => {
      this.listeners.delete(listener);
    };
  }

  public getState(): SyncState {
    let status: SyncStatusType = 'online';
    if (!this.isOnline) {
      status = 'offline';
    } else if (this.isSyncing) {
      status = 'syncing';
    }

    return {
      status,
      isOnline: this.isOnline,
      isSyncing: this.isSyncing,
      pendingCount: this.pendingCount,
      lastSyncAt: this.lastSyncAt,
    };
  }

  public reportarStatusRede(online: boolean) {
    if (this.isOnline !== online) {
      this.isOnline = online;
      this.notify();
    }
  }

  private notify() {
    const state = this.getState();
    this.listeners.forEach((cb) => {
      try {
        cb(state);
      } catch (e) {
        console.error('Erro no listener de sincronização:', e);
      }
    });
  }

  private async handleNetworkChange(online: boolean) {
    if (!online) {
      this.isOnline = false;
      this.notify();
      return;
    }
    const conectado = await this.testarConexao();
    if (conectado) {
      await this.sincronizar();
    }
  }

  public async contarPendentes(): Promise<number> {
    try {
      const pendentesVendas = await dbLocal.vendas.where('sync_status').equals('pending').count();
      const pendentesSessoes = await dbLocal.sessoes.where('sync_status').equals('pending').count();
      const pendentesUploads = await dbLocal.storageQueue.count();

      let pendentesBH = 0;
      if (!this.tabelaBancoHorasIndisponivel) {
        const pFunc = await dbLocal.funcionariosHoras.where('sync_status').equals('pending').count();
        const pLanc = await dbLocal.lancamentosHoras.where('sync_status').equals('pending').count();
        pendentesBH = pFunc + pLanc;
      }

      this.pendingCount = pendentesVendas + pendentesSessoes + pendentesUploads + pendentesBH;
      this.notify();
      return this.pendingCount;
    } catch {
      return 0;
    }
  }

  public async testarConexao(): Promise<boolean> {
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      this.isOnline = false;
      this.notify();
      return false;
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 3000);

    try {
      const response = await fetch(`${SUPABASE_URL}/rest/v1/caixa_sessoes?select=id&limit=1`, {
        method: 'HEAD',
        headers: {
          apikey: SUPABASE_KEY,
          Authorization: `Bearer ${SUPABASE_KEY}`,
        },
        cache: 'no-store',
        signal: controller.signal,
      });

      this.isOnline = response.status >= 200 && response.status < 500;
      this.notify();
      return this.isOnline;
    } catch {
      this.isOnline = false;
      this.notify();
      return false;
    } finally {
      clearTimeout(timeoutId);
    }
  }

  public async verificarEAtualizar() {
    await this.contarPendentes();
    const onlineAgora = await this.testarConexao();

    if (onlineAgora && this.pendingCount > 0 && !this.isSyncing) {
      await this.sincronizar();
    }
  }

  private async sincronizarBancoHorasFallbackStorage(unidadesAfetadas: string[]): Promise<boolean> {
    let tudoOk = true;
    for (const uni of unidadesAfetadas) {
      try {
        const funcionarios = await dbLocal.funcionariosHoras.where('unidade').equals(uni).toArray();
        const lancamentos = await dbLocal.lancamentosHoras.where('unidade').equals(uni).toArray();
        const jsonStr = JSON.stringify({
          unidade: uni,
          atualizado_em: new Date().toISOString(),
          funcionarios,
          lancamentos
        });
        const blob = new Blob([jsonStr], { type: 'application/json' });
        const caminho = `${uni.toLowerCase()}/banco_horas/banco_horas_dados.json`;

        const { error } = await supabase.storage
          .from('relatorios')
          .upload(caminho, blob, { contentType: 'application/json', upsert: true });

        if (!error) {
          for (const f of funcionarios) {
            if (f.sync_status === 'pending') {
              await dbLocal.funcionariosHoras.update(f.id, { sync_status: 'synced' });
            }
          }
          for (const l of lancamentos) {
            if (l.sync_status === 'pending') {
              await dbLocal.lancamentosHoras.update(l.id, { sync_status: 'synced' });
            }
          }
        } else {
          tudoOk = false;
        }
      } catch {
        tudoOk = false;
      }
    }
    return tudoOk;
  }

  public async sincronizar(): Promise<{ sucesso: boolean; sincronizados: number; erro?: string }> {
    if (this.isSyncing) {
      return { sucesso: true, sincronizados: 0 };
    }

    const conectado = await this.testarConexao();
    if (!conectado) {
      return { sucesso: false, sincronizados: 0, erro: 'Sem conexão com a internet.' };
    }

    this.isSyncing = true;
    this.notify();

    let totalSincronizados = 0;

    try {
      // 1. Sincronizar Sessões Pendentes
      const sessoesPendentes = await dbLocal.sessoes.where('sync_status').equals('pending').toArray();
      for (const sessao of sessoesPendentes) {
        try {
          const payload = {
            id: sessao.id,
            unidade: sessao.unidade,
            status: sessao.status,
            troco_inicial: sessao.troco_inicial,
            caixa_2_ativo: sessao.caixa_2_ativo,
            aberto_em: sessao.aberto_em,
            ...(sessao.fechado_em ? { fechado_em: sessao.fechado_em } : {}),
            ...(sessao.repasse_caixa_2 !== undefined ? { repasse_caixa_2: sessao.repasse_caixa_2 } : {})
          };

          const { data: jaExiste, error: errBusca } = await supabase
            .from('caixa_sessoes')
            .select('id')
            .eq('id', sessao.id);

          if (!errBusca) {
            let errOperacao: any = null;
            if (jaExiste && jaExiste.length > 0) {
              const { error } = await supabase
                .from('caixa_sessoes')
                .update({
                  status: sessao.status,
                  troco_inicial: sessao.troco_inicial,
                  caixa_2_ativo: sessao.caixa_2_ativo,
                  ...(sessao.fechado_em ? { fechado_em: sessao.fechado_em } : {}),
                  ...(sessao.repasse_caixa_2 !== undefined ? { repasse_caixa_2: sessao.repasse_caixa_2 } : {})
                })
                .eq('id', sessao.id);
              errOperacao = error;
            } else {
              const { error } = await supabase.from('caixa_sessoes').insert([payload]);
              if (error && error.code === '23505') {
                errOperacao = null;
              } else {
                errOperacao = error;
              }
            }

            if (!errOperacao) {
              await dbLocal.sessoes.update(sessao.id, { sync_status: 'synced' });
              totalSincronizados++;
            }
          }
        } catch (e) {
          console.error('Erro ao sincronizar sessão:', sessao.id, e);
        }
      }

      // 2. Sincronizar Vendas Pendentes (Inserts e Cancelamentos)
      const vendasPendentes = await dbLocal.vendas.where('sync_status').equals('pending').toArray();
      for (const venda of vendasPendentes) {
        try {
          const payload = {
            id: venda.id,
            sessao_id: venda.sessao_id,
            unidade: venda.unidade,
            numero_sequencial: venda.numero_sequencial,
            setor: venda.setor,
            valor: venda.valor,
            quantidade: venda.quantidade,
            forma_pagto: venda.forma_pagto,
            observacao: venda.observacao,
            is_caixa_2: venda.is_caixa_2,
            criado_em: venda.criado_em
          };

          if (venda.sync_action === 'cancel') {
            const { data: atualizadas, error } = await supabase
              .from('vendas')
              .update({ forma_pagto: 'CANCELADO', observacao: venda.observacao })
              .eq('id', venda.id)
              .select('id');

            if (!error) {
              if (!atualizadas || atualizadas.length === 0) {
                const { error: errInsertCancel } = await supabase.from('vendas').insert([payload]);
                if (!errInsertCancel || errInsertCancel.code === '23505') {
                  await dbLocal.vendas.update(venda.id, { sync_status: 'synced', sync_action: undefined });
                  totalSincronizados++;
                }
              } else {
                await dbLocal.vendas.update(venda.id, { sync_status: 'synced', sync_action: undefined });
                totalSincronizados++;
              }
            }
          } else {
            const { error } = await supabase.from('vendas').insert([payload]);
            if (!error || error.code === '23505') {
              await dbLocal.vendas.update(venda.id, { sync_status: 'synced', sync_action: undefined });
              totalSincronizados++;
            }
          }
        } catch (e) {
          console.error('Erro ao sincronizar venda:', venda.id, e);
        }
      }

      // 3. Sincronizar Uploads de Relatórios Pendentes (PDFs)
      const uploadsPendentes = await dbLocal.storageQueue.toArray();
      for (const uploadItem of uploadsPendentes) {
        try {
          const { error } = await supabase.storage
            .from(uploadItem.bucket)
            .upload(uploadItem.caminho, uploadItem.blob, {
              contentType: uploadItem.contentType,
              upsert: true
            });

          if (!error && uploadItem.id) {
            await dbLocal.storageQueue.delete(uploadItem.id);
            totalSincronizados++;
          }
        } catch (e) {
          console.error('Erro ao sincronizar upload de arquivo:', uploadItem.caminho, e);
        }
      }

      // 4. Sincronizar Funcionários e Lançamentos do Banco de Horas
      const funcPendentes = await dbLocal.funcionariosHoras.where('sync_status').equals('pending').toArray();
      const lancPendentes = await dbLocal.lancamentosHoras.where('sync_status').equals('pending').toArray();

      if (funcPendentes.length > 0 || lancPendentes.length > 0) {
        let tabelaNaoCriada = false;

        for (const func of funcPendentes) {
          try {
            const payload = {
              id: func.id,
              unidade: func.unidade,
              nome: func.nome,
              cargo: func.cargo || '',
              ativo: func.ativo,
              criado_em: func.criado_em
            };

            const { error } = await supabase.from('banco_horas_funcionarios').upsert(payload);
            if (!error) {
              this.tabelaBancoHorasIndisponivel = false;
              await dbLocal.funcionariosHoras.update(func.id, { sync_status: 'synced' });
              totalSincronizados++;
            } else if (error.code === 'PGRST205' || error.code === '42P01') {
              tabelaNaoCriada = true;
              break;
            }
          } catch (e) {
            console.error('Erro ao sincronizar funcionário banco de horas:', func.id, e);
          }
        }

        if (!tabelaNaoCriada) {
          for (const lanc of lancPendentes) {
            try {
              const payload = {
                id: lanc.id,
                funcionario_id: lanc.funcionario_id,
                unidade: lanc.unidade,
                data: lanc.data,
                tipo: lanc.tipo,
                minutos: lanc.minutos,
                observacao: lanc.observacao || '',
                excluido: !!lanc.excluido,
                criado_em: lanc.criado_em
              };

              const { error } = await supabase.from('banco_horas_lancamentos').upsert(payload);
              if (!error) {
                this.tabelaBancoHorasIndisponivel = false;
                await dbLocal.lancamentosHoras.update(lanc.id, { sync_status: 'synced' });
                totalSincronizados++;
              } else if (error.code === 'PGRST205' || error.code === '42P01') {
                tabelaNaoCriada = true;
                break;
              }
            } catch (e) {
              console.error('Erro ao sincronizar lançamento banco de horas:', lanc.id, e);
            }
          }
        }

        if (tabelaNaoCriada) {
          const unidadesAfetadas = Array.from(
            new Set([...funcPendentes.map(f => f.unidade), ...lancPendentes.map(l => l.unidade)])
          );
          const salvouNoStorage = await this.sincronizarBancoHorasFallbackStorage(unidadesAfetadas);
          if (!salvouNoStorage) {
            this.tabelaBancoHorasIndisponivel = true;
          } else {
            this.tabelaBancoHorasIndisponivel = false;
            totalSincronizados += funcPendentes.length + lancPendentes.length;
          }
        }
      }

      this.lastSyncAt = new Date();
      await this.contarPendentes();
      return { sucesso: true, sincronizados: totalSincronizados };
    } catch (err: any) {
      console.error('Falha geral no processo de sincronização:', err);
      return { sucesso: false, sincronizados: totalSincronizados, erro: err.message || 'Falha ao sincronizar' };
    } finally {
      this.isSyncing = false;
      this.notify();
    }
  }

  public async carregarBancoHorasNuvem(unidade: string): Promise<void> {
    if (!navigator.onLine || !this.isOnline) return;

    try {
      const { data: funcsNuvem, error: errFunc } = await supabase
        .from('banco_horas_funcionarios')
        .select('*')
        .eq('unidade', unidade);

      if (!errFunc && funcsNuvem) {
        this.tabelaBancoHorasIndisponivel = false;

        const pendentesFunc = await dbLocal.funcionariosHoras
          .where('unidade')
          .equals(unidade)
          .and(f => f.sync_status === 'pending')
          .toArray();
        const idsFuncPendentes = new Set(pendentesFunc.map(f => String(f.id)));

        const funcsSalvar: LocalFuncionarioHoras[] = funcsNuvem
          .filter(f => !idsFuncPendentes.has(String(f.id)))
          .map(f => ({
            id: String(f.id),
            unidade: f.unidade,
            nome: f.nome,
            cargo: f.cargo || '',
            ativo: f.ativo !== false,
            criado_em: f.criado_em || new Date().toISOString(),
            sync_status: 'synced'
          }));

        if (funcsSalvar.length > 0) {
          await dbLocal.funcionariosHoras.bulkPut(funcsSalvar);
        }

        const { data: lancsNuvem, error: errLanc } = await supabase
          .from('banco_horas_lancamentos')
          .select('*')
          .eq('unidade', unidade);

        if (!errLanc && lancsNuvem) {
          const pendentesLanc = await dbLocal.lancamentosHoras
            .where('unidade')
            .equals(unidade)
            .and(l => l.sync_status === 'pending')
            .toArray();
          const idsLancPendentes = new Set(pendentesLanc.map(l => String(l.id)));

          const lancsSalvar: LocalLancamentoHoras[] = lancsNuvem
            .filter(l => !idsLancPendentes.has(String(l.id)))
            .map(l => ({
              id: String(l.id),
              funcionario_id: String(l.funcionario_id),
              unidade: l.unidade,
              data: String(l.data).slice(0, 10),
              tipo: l.tipo,
              minutos: Number(l.minutos),
              observacao: l.observacao || '',
              excluido: !!l.excluido,
              criado_em: l.criado_em || new Date().toISOString(),
              sync_status: 'synced'
            }));

          if (lancsSalvar.length > 0) {
            await dbLocal.lancamentosHoras.bulkPut(lancsSalvar);
          }
        }
        return;
      }

      // Fallback: se a tabela SQL ainda não foi criada (PGRST205), busca o backup JSON no Storage
      if (errFunc && (errFunc.code === 'PGRST205' || errFunc.code === '42P01')) {
        const caminho = `${unidade.toLowerCase()}/banco_horas/banco_horas_dados.json`;
        const { data: blobJson, error: errDown } = await supabase.storage
          .from('relatorios')
          .download(caminho);

        if (!errDown && blobJson) {
          const texto = await blobJson.text();
          const parsed = JSON.parse(texto);

          if (Array.isArray(parsed.funcionarios)) {
            const pendentesFunc = await dbLocal.funcionariosHoras
              .where('unidade')
              .equals(unidade)
              .and(f => f.sync_status === 'pending')
              .toArray();
            const idsFuncPendentes = new Set(pendentesFunc.map(f => String(f.id)));

            const funcsSalvar: LocalFuncionarioHoras[] = parsed.funcionarios
              .filter((f: any) => !idsFuncPendentes.has(String(f.id)))
              .map((f: any) => ({
                ...f,
                sync_status: 'synced'
              }));
            if (funcsSalvar.length > 0) {
              await dbLocal.funcionariosHoras.bulkPut(funcsSalvar);
            }
          }

          if (Array.isArray(parsed.lancamentos)) {
            const pendentesLanc = await dbLocal.lancamentosHoras
              .where('unidade')
              .equals(unidade)
              .and(l => l.sync_status === 'pending')
              .toArray();
            const idsLancPendentes = new Set(pendentesLanc.map(l => String(l.id)));

            const lancsSalvar: LocalLancamentoHoras[] = parsed.lancamentos
              .filter((l: any) => !idsLancPendentes.has(String(l.id)))
              .map((l: any) => ({
                ...l,
                sync_status: 'synced'
              }));
            if (lancsSalvar.length > 0) {
              await dbLocal.lancamentosHoras.bulkPut(lancsSalvar);
            }
          }
        }
      }
    } catch (e) {
      console.warn('Falha ao carregar Banco de Horas da nuvem (mantendo dados locais):', e);
    }
  }

  // Helpers para salvar dados no cache local quando lidos da nuvem, protegendo registros 'pending'
  public async cacheSessao(sessao: any) {
    if (!sessao || !sessao.id) return;
    try {
      const idStr = String(sessao.id);
      const localExistente = await dbLocal.sessoes.get(idStr);
      if (localExistente && localExistente.sync_status === 'pending') {
        return;
      }

      await dbLocal.sessoes.put({
        id: idStr,
        unidade: sessao.unidade,
        status: sessao.status,
        troco_inicial: Number(sessao.troco_inicial) || 0,
        caixa_2_ativo: !!sessao.caixa_2_ativo,
        aberto_em: sessao.aberto_em,
        fechado_em: sessao.fechado_em,
        repasse_caixa_2: sessao.repasse_caixa_2,
        sync_status: 'synced'
      });
    } catch (e) {
      console.error('Erro ao salvar sessão em cache local:', e);
    }
  }

  public async cacheVendas(vendasRaw: any[], sessaoId: string) {
    if (!vendasRaw || vendasRaw.length === 0) return;
    try {
      const sessaoIdStr = String(sessaoId);
      const pendentesLocais = await dbLocal.vendas
        .where('sessao_id')
        .equals(sessaoIdStr)
        .and(v => v.sync_status === 'pending')
        .toArray();
      const idsPendentes = new Set(pendentesLocais.map(v => String(v.id)));

      const records: LocalVenda[] = vendasRaw
        .filter(v => !idsPendentes.has(String(v.id)))
        .map(v => ({
          id: String(v.id),
          sessao_id: sessaoIdStr,
          unidade: v.unidade,
          numero_sequencial: Number(v.numero_sequencial),
          setor: v.setor,
          valor: Number(v.valor),
          quantidade: Number(v.quantidade || 1),
          forma_pagto: v.forma_pagto,
          observacao: v.observacao || '',
          is_caixa_2: !!v.is_caixa_2,
          criado_em: v.criado_em || new Date().toISOString(),
          sync_status: 'synced'
        }));

      if (records.length > 0) {
        await dbLocal.vendas.bulkPut(records);
      }
    } catch (e) {
      console.error('Erro ao salvar vendas em cache local:', e);
    }
  }
}

export const syncService = new SyncService();
