import { supabase, SUPABASE_URL, SUPABASE_KEY } from '../supabaseClient';
import {
  dbLocal,
  type LocalVenda,
  type LocalFuncionarioHoras,
  type LocalLancamentoHoras,
  type LocalConfigJornada,
  type LocalRegistroPonto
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

function isErroDeRede(err: any): boolean {
  if (!err) return false;
  const msg = String(err.message || err.details || err || '').toLowerCase();
  return (
    err.name === 'AbortError' ||
    err.name === 'TypeError' ||
    msg.includes('failed to fetch') ||
    msg.includes('networkerror') ||
    msg.includes('network request failed') ||
    msg.includes('load failed') ||
    msg.includes('aborted') ||
    msg.includes('fetch')
  );
}

// Helpers para compatibilidade caso as colunas novas de banco_horas_funcionarios ainda não tenham sido criadas no Supabase
function serializarMetaNoCargo(func: LocalFuncionarioHoras): string {
  const temJornada =
    func.carga_seg_sex_min !== undefined ||
    func.almoco_seg_sex_min !== undefined ||
    func.carga_sabado_min !== undefined ||
    func.almoco_sabado_min !== undefined ||
    func.tolerancia_min !== undefined;

  if (!func.data_nascimento && !func.entrada_seg_sex && !func.entrada_sabado && !temJornada) {
    return func.cargo || '';
  }
  return JSON.stringify({
    dn: func.data_nascimento || '',
    e1: func.entrada_seg_sex || '',
    e2: func.entrada_sabado || '',
    ...(func.carga_seg_sex_min !== undefined ? { cs: func.carga_seg_sex_min } : {}),
    ...(func.almoco_seg_sex_min !== undefined ? { as: func.almoco_seg_sex_min } : {}),
    ...(func.carga_sabado_min !== undefined ? { csab: func.carga_sabado_min } : {}),
    ...(func.almoco_sabado_min !== undefined ? { asab: func.almoco_sabado_min } : {}),
    ...(func.tolerancia_min !== undefined ? { tol: func.tolerancia_min } : {})
  });
}

function extrairMetaDoFuncionarioNuvem(f: any): {
  data_nascimento: string;
  entrada_seg_sex: string;
  entrada_sabado: string;
  carga_seg_sex_min?: number;
  almoco_seg_sex_min?: number;
  carga_sabado_min?: number;
  almoco_sabado_min?: number;
  tolerancia_min?: number;
  cargo: string;
} {
  let dn = f.data_nascimento || '';
  let e1 = f.entrada_seg_sex || '';
  let e2 = f.entrada_sabado || '';
  let cs: number | undefined = f.carga_seg_sex_min ?? undefined;
  let asMin: number | undefined = f.almoco_seg_sex_min ?? undefined;
  let csab: number | undefined = f.carga_sabado_min ?? undefined;
  let asab: number | undefined = f.almoco_sabado_min ?? undefined;
  let tol: number | undefined = f.tolerancia_min ?? undefined;
  let cargo = f.cargo || '';

  if (typeof cargo === 'string' && cargo.startsWith('{"dn":')) {
    try {
      const parsed = JSON.parse(cargo);
      if (!dn && parsed.dn) dn = String(parsed.dn);
      if (!e1 && parsed.e1) e1 = String(parsed.e1);
      if (!e2 && parsed.e2) e2 = String(parsed.e2);
      if (cs === undefined && parsed.cs !== undefined) cs = Number(parsed.cs);
      if (asMin === undefined && parsed.as !== undefined) asMin = Number(parsed.as);
      if (csab === undefined && parsed.csab !== undefined) csab = Number(parsed.csab);
      if (asab === undefined && parsed.asab !== undefined) asab = Number(parsed.asab);
      if (tol === undefined && parsed.tol !== undefined) tol = Number(parsed.tol);
      cargo = '';
    } catch {
      // Ignora JSON inválido
    }
  }

  return {
    data_nascimento: dn,
    entrada_seg_sex: e1,
    entrada_sabado: e2,
    carga_seg_sex_min: cs,
    almoco_seg_sex_min: asMin,
    carga_sabado_min: csab,
    almoco_sabado_min: asab,
    tolerancia_min: tol,
    cargo
  };
}

class SyncService {
  private isOnline: boolean = typeof navigator !== 'undefined' ? navigator.onLine : true;
  private isSyncing: boolean = false;
  private syncQueued: boolean = false;
  private pendingCount: number = 0;
  private lastSyncAt: Date | null = null;
  private listeners: Set<SyncListener> = new Set();
  private heartbeatTimer: any = null;
  private tabelaBancoHorasIndisponivel: boolean = false;
  private tabelasPontoIndisponiveis: boolean = false;

  constructor() {
    if (typeof window !== 'undefined') {
      window.addEventListener('online', () => this.handleNetworkChange(true));
      window.addEventListener('offline', () => this.handleNetworkChange(false));
      window.addEventListener('focus', () => {
        if (!this.isOnline || this.pendingCount > 0) {
          void this.verificarEAtualizar();
        }
      });
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible' && (!this.isOnline || this.pendingCount > 0)) {
          void this.verificarEAtualizar();
        }
      });

      setTimeout(async () => {
        await this.limparUploadsObsoletos();
        await this.verificarEAtualizar();
        this.agendarProximoCheck();
      }, 400);
    }
  }

  private agendarProximoCheck() {
    if (this.heartbeatTimer) {
      clearTimeout(this.heartbeatTimer);
    }
    const intervalo = !this.isOnline || this.pendingCount > 0 ? 8000 : 20000;
    this.heartbeatTimer = setTimeout(async () => {
      await this.verificarEAtualizar();
      this.agendarProximoCheck();
    }, intervalo);
  }

  private async limparUploadsObsoletos() {
    try {
      const itens = await dbLocal.storageQueue.toArray();
      for (const item of itens) {
        if (item.id && item.caminho && item.caminho.includes('/banco_horas/')) {
          await dbLocal.storageQueue.delete(item.id);
        }
      }
    } catch {
      // Ignora erro silenciosamente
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
      this.agendarProximoCheck();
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
      this.agendarProximoCheck();
      return;
    }
    const conectado = await this.testarConexao();
    if (conectado) {
      await this.sincronizar();
    }
    this.agendarProximoCheck();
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

      let pendentesPonto = 0;
      if (!this.tabelasPontoIndisponiveis) {
        const pConf = await dbLocal.configJornada.where('sync_status').equals('pending').count();
        const pReg = await dbLocal.registrosPonto.where('sync_status').equals('pending').count();
        pendentesPonto = pConf + pReg;
      }

      this.pendingCount = pendentesVendas + pendentesSessoes + pendentesUploads + pendentesBH + pendentesPonto;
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
    await this.limparUploadsObsoletos();
    await this.contarPendentes();
    const onlineAgora = await this.testarConexao();

    if (onlineAgora && this.pendingCount > 0 && !this.isSyncing) {
      await this.sincronizar();
    }
  }

  public async sincronizar(): Promise<{ sucesso: boolean; sincronizados: number; erro?: string }> {
    if (this.isSyncing) {
      this.syncQueued = true;
      return { sucesso: true, sincronizados: 0 };
    }

    const conectado = await this.testarConexao();
    if (!conectado) {
      this.agendarProximoCheck();
      return { sucesso: false, sincronizados: 0, erro: 'Sem conexão com a internet.' };
    }

    this.isSyncing = true;
    this.notify();

    let totalSincronizados = 0;

    try {
      await this.limparUploadsObsoletos();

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

          if (errBusca) {
            if (isErroDeRede(errBusca)) {
              this.reportarStatusRede(false);
              break;
            }
            continue;
          }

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
            errOperacao = error && error.code === '23505' ? null : error;
          }

          if (!errOperacao) {
            await dbLocal.sessoes.update(sessao.id, { sync_status: 'synced' });
            totalSincronizados++;
          } else if (isErroDeRede(errOperacao)) {
            this.reportarStatusRede(false);
            break;
          }
        } catch (e) {
          if (isErroDeRede(e)) {
            this.reportarStatusRede(false);
            break;
          }
          console.error('Erro ao sincronizar sessão:', sessao.id, e);
        }
      }

      // 2. Sincronizar Vendas Pendentes
      if (this.isOnline) {
        const vendasPendentes = await dbLocal.vendas.where('sync_status').equals('pending').sortBy('criado_em');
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
                  } else if (isErroDeRede(errInsertCancel)) {
                    this.reportarStatusRede(false);
                    break;
                  }
                } else {
                  await dbLocal.vendas.update(venda.id, { sync_status: 'synced', sync_action: undefined });
                  totalSincronizados++;
                }
              } else if (isErroDeRede(error)) {
                this.reportarStatusRede(false);
                break;
              }
            } else {
              const { error } = await supabase.from('vendas').insert([payload]);
              if (!error || error.code === '23505') {
                await dbLocal.vendas.update(venda.id, { sync_status: 'synced', sync_action: undefined });
                totalSincronizados++;
              } else if (isErroDeRede(error)) {
                this.reportarStatusRede(false);
                break;
              }
            }
          } catch (e) {
            if (isErroDeRede(e)) {
              this.reportarStatusRede(false);
              break;
            }
            console.error('Erro ao sincronizar venda:', venda.id, e);
          }
        }
      }

      // 3. Sincronizar Uploads de Relatórios de Fechamento Pendentes
      if (this.isOnline) {
        const uploadsPendentes = await dbLocal.storageQueue.toArray();
        for (const uploadItem of uploadsPendentes) {
          try {
            if (!uploadItem.id) continue;
            if (uploadItem.caminho.includes('/banco_horas/')) {
              await dbLocal.storageQueue.delete(uploadItem.id);
              continue;
            }

            const { error: errInsert } = await supabase.storage
              .from(uploadItem.bucket)
              .upload(uploadItem.caminho, uploadItem.blob, {
                contentType: uploadItem.contentType,
                upsert: false
              });

            if (!errInsert) {
              await dbLocal.storageQueue.delete(uploadItem.id);
              totalSincronizados++;
              continue;
            }

            if (isErroDeRede(errInsert)) {
              this.reportarStatusRede(false);
              break;
            }

            const msgErr = String((errInsert as any).message || '').toLowerCase();
            const statusErr = String((errInsert as any).statusCode || '');
            const jaExisteArquivo =
              statusErr === '409' ||
              msgErr.includes('already exists') ||
              msgErr.includes('duplicate');

            if (jaExisteArquivo) {
              const { error: errUpsert } = await supabase.storage
                .from(uploadItem.bucket)
                .upload(uploadItem.caminho, uploadItem.blob, {
                  contentType: uploadItem.contentType,
                  upsert: true
                });

              if (!errUpsert || !isErroDeRede(errUpsert)) {
                await dbLocal.storageQueue.delete(uploadItem.id);
                totalSincronizados++;
              } else {
                this.reportarStatusRede(false);
                break;
              }
            }
          } catch (e) {
            if (isErroDeRede(e)) {
              this.reportarStatusRede(false);
              break;
            }
            console.error('Erro ao sincronizar upload de arquivo:', uploadItem.caminho, e);
          }
        }
      }

      // 4. Sincronizar Funcionários e Lançamentos do Banco de Horas
      if (this.isOnline) {
        const funcPendentes = await dbLocal.funcionariosHoras.where('sync_status').equals('pending').toArray();
        const lancPendentes = await dbLocal.lancamentosHoras.where('sync_status').equals('pending').toArray();

        if (funcPendentes.length > 0 || lancPendentes.length > 0) {
          let tabelaNaoCriada = false;

          for (const func of funcPendentes) {
            try {
              const payloadCompleto = {
                id: func.id,
                unidade: func.unidade,
                nome: func.nome,
                cargo: '',
                data_nascimento: func.data_nascimento || '',
                entrada_seg_sex: func.entrada_seg_sex || '',
                entrada_sabado: func.entrada_sabado || '',
                carga_seg_sex_min: func.carga_seg_sex_min ?? null,
                almoco_seg_sex_min: func.almoco_seg_sex_min ?? null,
                carga_sabado_min: func.carga_sabado_min ?? null,
                almoco_sabado_min: func.almoco_sabado_min ?? null,
                tolerancia_min: func.tolerancia_min ?? null,
                ativo: func.ativo,
                criado_em: func.criado_em
              };

              let { error } = await supabase.from('banco_horas_funcionarios').upsert(payloadCompleto);

              // Fallback transparente caso o ALTER TABLE com as colunas novas ainda não tenha sido rodado no Supabase
              if (error && error.code === 'PGRST204') {
                const payloadLegado = {
                  id: func.id,
                  unidade: func.unidade,
                  nome: func.nome,
                  cargo: serializarMetaNoCargo(func),
                  ativo: func.ativo,
                  criado_em: func.criado_em
                };
                const resFallback = await supabase.from('banco_horas_funcionarios').upsert(payloadLegado);
                error = resFallback.error;
              }

              if (!error) {
                this.tabelaBancoHorasIndisponivel = false;
                await dbLocal.funcionariosHoras.update(func.id, { sync_status: 'synced' });
                totalSincronizados++;
              } else if (error.code === 'PGRST205' || error.code === '42P01') {
                tabelaNaoCriada = true;
                break;
              } else if (isErroDeRede(error)) {
                this.reportarStatusRede(false);
                break;
              }
            } catch (e) {
              if (isErroDeRede(e)) {
                this.reportarStatusRede(false);
                break;
              }
              console.error('Erro ao sincronizar funcionário banco de horas:', func.id, e);
            }
          }

          if (!tabelaNaoCriada && this.isOnline) {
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
                } else if (isErroDeRede(error)) {
                  this.reportarStatusRede(false);
                  break;
                }
              } catch (e) {
                if (isErroDeRede(e)) {
                  this.reportarStatusRede(false);
                  break;
                }
                console.error('Erro ao sincronizar lançamento banco de horas:', lanc.id, e);
              }
            }
          }

          if (tabelaNaoCriada) {
            this.tabelaBancoHorasIndisponivel = true;
          }
        }
      }

      // 5. Sincronizar Configuração de Jornada e Registros de Ponto Diários
      if (this.isOnline) {
        const configsPendentes = await dbLocal.configJornada.where('sync_status').equals('pending').toArray();
        const pontosPendentes = await dbLocal.registrosPonto.where('sync_status').equals('pending').toArray();

        if (configsPendentes.length > 0 || pontosPendentes.length > 0) {
          let pontoNaoCriado = false;

          for (const cfg of configsPendentes) {
            try {
              const payload = {
                unidade: cfg.unidade,
                entrada_seg_sex: cfg.entrada_seg_sex,
                carga_seg_sex_min: cfg.carga_seg_sex_min,
                almoco_seg_sex_min: cfg.almoco_seg_sex_min,
                entrada_sabado: cfg.entrada_sabado,
                carga_sabado_min: cfg.carga_sabado_min,
                almoco_sabado_min: cfg.almoco_sabado_min,
                tolerancia_min: cfg.tolerancia_min,
                atualizado_em: cfg.atualizado_em
              };

              const { error } = await supabase.from('banco_horas_config').upsert(payload);
              if (!error) {
                this.tabelasPontoIndisponiveis = false;
                await dbLocal.configJornada.update(cfg.unidade, { sync_status: 'synced' });
                totalSincronizados++;
              } else if (error.code === 'PGRST205' || error.code === '42P01') {
                pontoNaoCriado = true;
                break;
              } else if (isErroDeRede(error)) {
                this.reportarStatusRede(false);
                break;
              }
            } catch (e) {
              if (isErroDeRede(e)) {
                this.reportarStatusRede(false);
                break;
              }
            }
          }

          if (!pontoNaoCriado && this.isOnline) {
            for (const pt of pontosPendentes) {
              try {
                const payload = {
                  id: pt.id,
                  funcionario_id: pt.funcionario_id,
                  unidade: pt.unidade,
                  data: pt.data,
                  entrada: pt.entrada || null,
                  saida_almoco: pt.saida_almoco || null,
                  volta_almoco: pt.volta_almoco || null,
                  saida: pt.saida || null,
                  lancamento_id: pt.lancamento_id || null,
                  saldo_minutos: pt.saldo_minutos ?? null,
                  sem_almoco_modo: pt.sem_almoco_modo || null,
                  atualizado_em: pt.atualizado_em
                };

                const { error } = await supabase.from('banco_horas_ponto').upsert(payload);
                if (!error) {
                  this.tabelasPontoIndisponiveis = false;
                  await dbLocal.registrosPonto.update(pt.id, { sync_status: 'synced' });
                  totalSincronizados++;
                } else if (error.code === 'PGRST205' || error.code === '42P01') {
                  pontoNaoCriado = true;
                  break;
                } else if (isErroDeRede(error)) {
                  this.reportarStatusRede(false);
                  break;
                }
              } catch (e) {
                if (isErroDeRede(e)) {
                  this.reportarStatusRede(false);
                  break;
                }
              }
            }
          }

          if (pontoNaoCriado) {
            this.tabelasPontoIndisponiveis = true;
          }
        }
      }

      if (this.isOnline) {
        this.lastSyncAt = new Date();
      }
      await this.contarPendentes();
      return { sucesso: true, sincronizados: totalSincronizados };
    } catch (err: any) {
      if (isErroDeRede(err)) {
        this.reportarStatusRede(false);
      }
      console.error('Falha geral no processo de sincronização:', err);
      return { sucesso: false, sincronizados: totalSincronizados, erro: err.message || 'Falha ao sincronizar' };
    } finally {
      this.isSyncing = false;
      this.notify();
      this.agendarProximoCheck();

      if (this.syncQueued && this.isOnline) {
        this.syncQueued = false;
        void this.sincronizar();
      } else {
        this.syncQueued = false;
      }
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
          .map(f => {
            const meta = extrairMetaDoFuncionarioNuvem(f);
            return {
              id: String(f.id),
              unidade: f.unidade,
              nome: f.nome,
              cargo: meta.cargo,
              data_nascimento: meta.data_nascimento,
              entrada_seg_sex: meta.entrada_seg_sex,
              entrada_sabado: meta.entrada_sabado,
              carga_seg_sex_min: meta.carga_seg_sex_min,
              almoco_seg_sex_min: meta.almoco_seg_sex_min,
              carga_sabado_min: meta.carga_sabado_min,
              almoco_sabado_min: meta.almoco_sabado_min,
              tolerancia_min: meta.tolerancia_min,
              ativo: f.ativo !== false,
              criado_em: f.criado_em || new Date().toISOString(),
              sync_status: 'synced'
            };
          });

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
      } else if (errFunc && isErroDeRede(errFunc)) {
        this.reportarStatusRede(false);
        return;
      }

      // Carrega configuração de jornada e pontos se as tabelas já existirem no Supabase
      const { data: cfgNuvem, error: errCfg } = await supabase
        .from('banco_horas_config')
        .select('*')
        .eq('unidade', unidade)
        .maybeSingle();

      if (!errCfg && cfgNuvem) {
        this.tabelasPontoIndisponiveis = false;
        const cfgLocal = await dbLocal.configJornada.get(unidade);
        if (!cfgLocal || cfgLocal.sync_status !== 'pending') {
          const salvarCfg: LocalConfigJornada = {
            unidade: cfgNuvem.unidade,
            entrada_seg_sex: cfgNuvem.entrada_seg_sex || '09:00',
            carga_seg_sex_min: Number(cfgNuvem.carga_seg_sex_min ?? 480),
            almoco_seg_sex_min: Number(cfgNuvem.almoco_seg_sex_min ?? 60),
            entrada_sabado: cfgNuvem.entrada_sabado || '09:00',
            carga_sabado_min: Number(cfgNuvem.carga_sabado_min ?? 300),
            almoco_sabado_min: Number(cfgNuvem.almoco_sabado_min ?? 0),
            tolerancia_min: Number(cfgNuvem.tolerancia_min ?? 5),
            atualizado_em: cfgNuvem.atualizado_em || new Date().toISOString(),
            sync_status: 'synced'
          };
          await dbLocal.configJornada.put(salvarCfg);
        }
      }

      const { data: pontosNuvem, error: errPontos } = await supabase
        .from('banco_horas_ponto')
        .select('*')
        .eq('unidade', unidade);

      if (!errPontos && pontosNuvem) {
        this.tabelasPontoIndisponiveis = false;
        const pendentesPonto = await dbLocal.registrosPonto
          .where('unidade')
          .equals(unidade)
          .and(p => p.sync_status === 'pending')
          .toArray();
        const idsPontoPendentes = new Set(pendentesPonto.map(p => String(p.id)));

        const pontosSalvar: LocalRegistroPonto[] = pontosNuvem
          .filter(p => !idsPontoPendentes.has(String(p.id)))
          .map(p => ({
            id: String(p.id),
            funcionario_id: String(p.funcionario_id),
            unidade: p.unidade,
            data: String(p.data).slice(0, 10),
            entrada: p.entrada || undefined,
            saida_almoco: p.saida_almoco || undefined,
            volta_almoco: p.volta_almoco || undefined,
            saida: p.saida || undefined,
            lancamento_id: p.lancamento_id || undefined,
            saldo_minutos: p.saldo_minutos ?? undefined,
            sem_almoco_modo: p.sem_almoco_modo || undefined,
            atualizado_em: p.atualizado_em || new Date().toISOString(),
            sync_status: 'synced'
          }));

        if (pontosSalvar.length > 0) {
          await dbLocal.registrosPonto.bulkPut(pontosSalvar);
        }
      }
    } catch (e) {
      if (isErroDeRede(e)) {
        this.reportarStatusRede(false);
      }
      console.warn('Falha ao carregar Banco de Horas/Ponto da nuvem (mantendo dados locais):', e);
    }
  }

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
