import React, { useState, useEffect, useRef, useMemo } from 'react';
import {
  X,
  Clock,
  AlertCircle,
  AlertTriangle,
  ListChecks
} from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  dbLocal,
  type LocalFuncionarioHoras,
  type LocalConfigJornada,
  type LocalRegistroPonto,
  type LocalLancamentoHoras
} from '../db/localDb';
import { syncService } from '../services/syncService';
import { supabase } from '../supabaseClient';
import {
  criarConfigJornadaPadrao,
  obterJornadaDoDia,
  calcularFechamentoPontoDia,
  horaParaMinutos
} from '../utils/pontoCalculator';
import { formatarMinutosHoras } from './BancoHorasModal';

interface RegistroPontoModalProps {
  aberto: boolean;
  onFechar: () => void;
  unidade: string;
  dispararToast: (
    mensagem: string,
    tipo?: 'sucesso' | 'erro' | 'aviso' | 'retirada' | 'neutro'
  ) => void;
  modoQuiosque?: boolean;
}

const DIAS_SEMANA_EXTENSO = [
  'Domingo',
  'Segunda-feira',
  'Terça-feira',
  'Quarta-feira',
  'Quinta-feira',
  'Sexta-feira',
  'Sábado'
];

export const RegistroPontoModal: React.FC<RegistroPontoModalProps> = ({
  aberto,
  onFechar,
  unidade,
  dispararToast,
  modoQuiosque = false
}) => {
  const [agora, setAgora] = useState<Date>(() => new Date());
  const [saidaSemAlmoco, setSaidaSemAlmoco] = useState<boolean>(false);
  const [codigoInput, setCodigoInput] = useState<string>('');
  const [processando, setProcessando] = useState<boolean>(false);
  const [abaAtiva, setAbaAtiva] = useState<'REGISTRAR' | 'MOVIMENTACOES'>('REGISTRAR');

  const [funcionarios, setFuncionarios] = useState<LocalFuncionarioHoras[]>([]);
  const [configJornada, setConfigJornada] = useState<LocalConfigJornada>(() =>
    criarConfigJornadaPadrao(unidade)
  );
  const [pontosHoje, setPontosHoje] = useState<LocalRegistroPonto[]>([]);

  // Confirmação de segurança quando vai bater SAÍDA sem ter batido o horário de almoço
  const [alertaSemAlmoco, setAlertaSemAlmoco] = useState<{
    funcionario: LocalFuncionarioHoras;
    pontoExistente: LocalRegistroPonto;
    horaBatida: string;
    tempoCorridoMin: number;
  } | null>(null);

  // Feedback visual dentro do modal de ponto
  const [ultimoFeedback, setUltimoFeedback] = useState<{
    id: number;
    tipo: 'sucesso' | 'erro' | 'aviso';
    titulo: string;
    detalhe: string;
  } | null>(null);

  const inputOcultoRef = useRef<HTMLInputElement>(null);

  const hojeIso = useMemo(() => {
    const y = agora.getFullYear();
    const m = String(agora.getMonth() + 1).padStart(2, '0');
    const d = String(agora.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }, [agora]);

  const horaAtualHHMM = useMemo(() => {
    const h = String(agora.getHours()).padStart(2, '0');
    const m = String(agora.getMinutes()).padStart(2, '0');
    return `${h}:${m}`;
  }, [agora]);

  const relogioFormatado = useMemo(() => {
    return agora.toLocaleTimeString('pt-BR', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit'
    });
  }, [agora]);

  const dataExtenso = useMemo(() => {
    const diaSem = DIAS_SEMANA_EXTENSO[agora.getDay()];
    const dataBr = agora.toLocaleDateString('pt-BR');
    return `${diaSem}, ${dataBr}`;
  }, [agora]);

  useEffect(() => {
    if (!aberto) return;
    setAgora(new Date());
    const timer = setInterval(() => setAgora(new Date()), 1000);
    return () => clearInterval(timer);
  }, [aberto]);

  const focarInput = () => {
    setTimeout(() => {
      if (inputOcultoRef.current && !alertaSemAlmoco) {
        inputOcultoRef.current.focus();
      }
    }, 30);
  };

  const carregarDados = async () => {
    try {
      const funcs = await dbLocal.funcionariosHoras
        .where('unidade')
        .equals(unidade)
        .and(f => f.ativo !== false)
        .sortBy('nome');

      const cfg = await dbLocal.configJornada.get(unidade);
      const pts = await dbLocal.registrosPonto
        .where('unidade')
        .equals(unidade)
        .and(p => p.data === hojeIso)
        .toArray();

      setFuncionarios(funcs);
      setConfigJornada(cfg || criarConfigJornadaPadrao(unidade));
      setPontosHoje(pts);
    } catch (e) {
      console.error('Erro ao carregar dados no Registro de Ponto:', e);
    }
  };

  useEffect(() => {
    if (!aberto) return;
    setCodigoInput('');
    setSaidaSemAlmoco(false);
    setAlertaSemAlmoco(null);
    setUltimoFeedback(null);
    setAbaAtiva('REGISTRAR');

    const iniciar = async () => {
      await carregarDados();
      focarInput();
      await syncService.carregarBancoHorasNuvem(unidade);
      await carregarDados();
    };
    void iniciar();
  }, [aberto, unidade]);

  // Realtime: sincroniza batidas, funcionários e jornada automaticamente entre terminais
  useEffect(() => {
    if (!aberto || !unidade) return;
    let ativo = true;

    const atualizarDaNuvem = async () => {
      await syncService.carregarBancoHorasNuvem(unidade);
      if (ativo) {
        await carregarDados();
      }
    };

    const channel = supabase
      .channel(`ponto-realtime-${unidade}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'banco_horas_ponto', filter: `unidade=eq.${unidade}` },
        () => {
          void atualizarDaNuvem();
        }
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'banco_horas_funcionarios', filter: `unidade=eq.${unidade}` },
        () => {
          void atualizarDaNuvem();
        }
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'banco_horas_config', filter: `unidade=eq.${unidade}` },
        () => {
          void atualizarDaNuvem();
        }
      )
      .subscribe();

    return () => {
      ativo = false;
      void supabase.removeChannel(channel);
    };
  }, [aberto, unidade]);

  useEffect(() => {
    if (!aberto) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        if (alertaSemAlmoco) {
          setAlertaSemAlmoco(null);
          setCodigoInput('');
          focarInput();
        } else if (!modoQuiosque) {
          onFechar();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [aberto, alertaSemAlmoco, onFechar, modoQuiosque]);

  const mostrarFeedback = (
    tipo: 'sucesso' | 'erro' | 'aviso',
    titulo: string,
    detalhe: string
  ) => {
    const id = Date.now();
    setUltimoFeedback({ id, tipo, titulo, detalhe });
    setTimeout(() => {
      setUltimoFeedback(atual => (atual?.id === id ? null : atual));
    }, 4500);
  };

  const finalizarSaidaComCalculo = async (
    funcionario: LocalFuncionarioHoras,
    pontoExistente: LocalRegistroPonto,
    horaSaida: string,
    semAlmocoModo?: 'SEM_ALMOCO' | 'DESCONTOU_PADRAO'
  ) => {
    const resultado = calcularFechamentoPontoDia({
      dataIso: hojeIso,
      entrada: pontoExistente.entrada!,
      saida_almoco: pontoExistente.saida_almoco,
      volta_almoco: pontoExistente.volta_almoco,
      saida: horaSaida,
      config: configJornada,
      funcionario,
      semAlmocoModo
    });

    let lancamentoId = pontoExistente.lancamento_id;

    if (resultado.saldoMinutos !== 0) {
      const idLanc = lancamentoId || crypto.randomUUID();
      lancamentoId = idLanc;

      const novoLanc: LocalLancamentoHoras = {
        id: idLanc,
        funcionario_id: funcionario.id,
        unidade,
        data: hojeIso,
        tipo: resultado.saldoMinutos > 0 ? 'POSITIVA' : 'NEGATIVA',
        minutos: resultado.saldoMinutos,
        observacao: resultado.resumoObservacao,
        excluido: false,
        criado_em: new Date().toISOString(),
        sync_status: 'pending'
      };

      await dbLocal.lancamentosHoras.put(novoLanc);
    } else if (lancamentoId) {
      await dbLocal.lancamentosHoras.update(lancamentoId, {
        excluido: true,
        sync_status: 'pending'
      });
      lancamentoId = undefined;
    }

    const pontoAtualizado: LocalRegistroPonto = {
      ...pontoExistente,
      saida: horaSaida,
      lancamento_id: lancamentoId,
      saldo_minutos: resultado.saldoMinutos,
      sem_almoco_modo: semAlmocoModo,
      atualizado_em: new Date().toISOString(),
      sync_status: 'pending'
    };

    await dbLocal.registrosPonto.put(pontoAtualizado);
    await carregarDados();

    dispararToast(`Ponto Saída: ${funcionario.nome} (${horaSaida})`, 'sucesso');

    await syncService.contarPendentes();
    void syncService.sincronizar();
  };

  const processarCodigoSeisDigitos = async (codigo6: string) => {
    if (processando) return;
    setProcessando(true);

    try {
      const matches = funcionarios.filter(
        f => (f.data_nascimento || '').replace(/\D/g, '') === codigo6
      );

      if (matches.length === 0) {
        mostrarFeedback(
          'erro',
          'Funcionário não encontrado',
          `Nenhum cadastro com a data ${codigo6.slice(0, 2)}/${codigo6.slice(2, 4)}/${codigo6.slice(4, 6)} na unidade ${unidade}.`
        );
        setCodigoInput('');
        focarInput();
        return;
      }

      const funcionario = matches[0];
      const pontoId = `${funcionario.id}_${hojeIso}`;
      const pontoAtual = await dbLocal.registrosPonto.get(pontoId);
      const horaBatida = horaAtualHHMM;
      const agoraIso = new Date().toISOString();
      const jornadaHoje = obterJornadaDoDia(hojeIso, configJornada, funcionario);

      // 1ª batida do dia -> ENTRADA
      if (!pontoAtual || !pontoAtual.entrada) {
        const novoPonto: LocalRegistroPonto = {
          id: pontoId,
          funcionario_id: funcionario.id,
          unidade,
          data: hojeIso,
          entrada: horaBatida,
          atualizado_em: agoraIso,
          sync_status: 'pending'
        };

        await dbLocal.registrosPonto.put(novoPonto);
        await carregarDados();
        setCodigoInput('');
        setSaidaSemAlmoco(false);
        dispararToast(`Ponto Entrada: ${funcionario.nome} (${horaBatida})`, 'sucesso');

        await syncService.contarPendentes();
        void syncService.sincronizar();
        focarInput();
        return;
      }

      // Expediente já finalizado
      if (pontoAtual.saida) {
        mostrarFeedback(
          'aviso',
          `Expediente já encerrado — ${funcionario.nome}`,
          `A saída de hoje já foi registrada às ${pontoAtual.saida}.`
        );
        setCodigoInput('');
        setSaidaSemAlmoco(false);
        focarInput();
        return;
      }

      // 2ª batida do dia -> SAÍDA ALMOÇO (automático) ou SAÍDA DIRETA (sábado / sem almoço marcado)
      if (!pontoAtual.saida_almoco) {
        const precisaAlmoco = jornadaHoje.almocoPrevistoMin > 0;

        if (precisaAlmoco && !saidaSemAlmoco) {
          const atualizado: LocalRegistroPonto = {
            ...pontoAtual,
            saida_almoco: horaBatida,
            atualizado_em: agoraIso,
            sync_status: 'pending'
          };
          await dbLocal.registrosPonto.put(atualizado);
          await carregarDados();
          setCodigoInput('');
          setSaidaSemAlmoco(false);
          dispararToast(`Saída Almoço: ${funcionario.nome} (${horaBatida})`, 'aviso');

          await syncService.contarPendentes();
          void syncService.sincronizar();
          focarInput();
          return;
        }

        if (precisaAlmoco && saidaSemAlmoco) {
          const tempoCorridoMin = Math.max(
            0,
            horaParaMinutos(horaBatida) - horaParaMinutos(pontoAtual.entrada)
          );
          setAlertaSemAlmoco({
            funcionario,
            pontoExistente: pontoAtual,
            horaBatida,
            tempoCorridoMin
          });
          setCodigoInput('');
          setSaidaSemAlmoco(false);
          return;
        }

        // Jornada sem almoço previsto (ex: sábado) -> vai direto para SAÍDA
        await finalizarSaidaComCalculo(funcionario, pontoAtual, horaBatida);
        setCodigoInput('');
        setSaidaSemAlmoco(false);
        focarInput();
        return;
      }

      // 3ª batida do dia -> VOLTA ALMOÇO (automático)
      if (!pontoAtual.volta_almoco) {
        const atualizado: LocalRegistroPonto = {
          ...pontoAtual,
          volta_almoco: horaBatida,
          atualizado_em: agoraIso,
          sync_status: 'pending'
        };
        await dbLocal.registrosPonto.put(atualizado);
        await carregarDados();
        setCodigoInput('');
        setSaidaSemAlmoco(false);

        dispararToast(`Volta Almoço: ${funcionario.nome} (${horaBatida})`, 'sucesso');

        await syncService.contarPendentes();
        void syncService.sincronizar();
        focarInput();
        return;
      }

      // 4ª batida do dia -> SAÍDA FINAL (automático)
      await finalizarSaidaComCalculo(funcionario, pontoAtual, horaBatida);
      setCodigoInput('');
      setSaidaSemAlmoco(false);
      focarInput();
      return;
    } finally {
      setProcessando(false);
    }
  };

  const handleAlterarCodigo = (novoValor: string) => {
    if (alertaSemAlmoco || processando) return;
    const apenasDigitos = novoValor.replace(/\D/g, '').slice(0, 6);
    setCodigoInput(apenasDigitos);
    if (apenasDigitos.length === 6) {
      void processarCodigoSeisDigitos(apenasDigitos);
    }
  };

  // Última e penúltima batida do dia (tags fixas no modal e no modo quiosque)
  const ultimasDuasBatidas = useMemo(() => {
    const mapaNomes = new Map(funcionarios.map(f => [f.id, f.nome]));
    const lista: Array<{
      id: string;
      nome: string;
      hora: string;
      tipoLabel: 'Entrada' | 'Saída Almoço' | 'Volta Almoço' | 'Saída';
      categoria: 'INICIO_FIM' | 'ALMOCO';
      ordemEtapa: number;
      atualizadoEm: string;
    }> = [];

    for (const p of pontosHoje) {
      const nome = mapaNomes.get(p.funcionario_id) || 'Funcionário';
      const atualizadoEm = p.atualizado_em || '';

      if (p.entrada) {
        lista.push({
          id: `${p.id}_entrada`,
          nome,
          hora: p.entrada,
          tipoLabel: 'Entrada',
          categoria: 'INICIO_FIM',
          ordemEtapa: 1,
          atualizadoEm
        });
      }
      if (p.saida_almoco) {
        lista.push({
          id: `${p.id}_saida_almoco`,
          nome,
          hora: p.saida_almoco,
          tipoLabel: 'Saída Almoço',
          categoria: 'ALMOCO',
          ordemEtapa: 2,
          atualizadoEm
        });
      }
      if (p.volta_almoco) {
        lista.push({
          id: `${p.id}_volta_almoco`,
          nome,
          hora: p.volta_almoco,
          tipoLabel: 'Volta Almoço',
          categoria: 'ALMOCO',
          ordemEtapa: 3,
          atualizadoEm
        });
      }
      if (p.saida) {
        lista.push({
          id: `${p.id}_saida`,
          nome,
          hora: p.saida,
          tipoLabel: 'Saída',
          categoria: 'INICIO_FIM',
          ordemEtapa: 4,
          atualizadoEm
        });
      }
    }

    lista.sort((a, b) => {
      const diffHora = horaParaMinutos(b.hora) - horaParaMinutos(a.hora);
      if (diffHora !== 0) return diffHora;
      const diffAtualizado = b.atualizadoEm.localeCompare(a.atualizadoEm);
      if (diffAtualizado !== 0) return diffAtualizado;
      return b.ordemEtapa - a.ordemEtapa;
    });

    return [lista[0] || null, lista[1] || null] as const;
  }, [pontosHoje, funcionarios]);

  // Lista ordenada por NOME para o painel lateral de "Movimentações do Dia"
  const movimentacoesOrdenadas = useMemo(() => {
    const mapaPonto = new Map(pontosHoje.map(p => [p.funcionario_id, p]));
    return funcionarios
      .map(f => ({
        funcionario: f,
        ponto: mapaPonto.get(f.id) || null
      }))
      .sort((a, b) => a.funcionario.nome.localeCompare(b.funcionario.nome));
  }, [funcionarios, pontosHoje]);

  if (!aberto) return null;

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.15 }}
      onClick={() => focarInput()}
      className={
        modoQuiosque
          ? 'relative z-10 flex items-center justify-center gap-4 p-4 select-none w-full'
          : 'fixed inset-0 bg-slate-950/60 backdrop-blur-xs z-50 flex items-center justify-center gap-4 p-4 select-none'
      }
    >
      {/* CARD PRINCIPAL: REGISTRO DE PONTO (TAMANHO FIXO E PROPORCIONAL) */}
      <motion.div
        initial={{ scale: 0.96, opacity: 0, y: 12 }}
        animate={
          ultimoFeedback?.tipo === 'erro'
            ? { scale: 1, opacity: 1, y: 0, x: [0, -8, 8, -5, 5, 0] }
            : { scale: 1, opacity: 1, y: 0, x: 0 }
        }
        exit={{ scale: 0.96, opacity: 0, y: 12 }}
        transition={{ duration: ultimoFeedback?.tipo === 'erro' ? 0.35 : 0.2, ease: 'easeOut' }}
        onClick={e => {
          e.stopPropagation();
          focarInput();
        }}
        className={`bg-white rounded-3xl w-[500px] max-w-[95vw] max-h-[92vh] flex flex-col shadow-2xl overflow-hidden relative shrink-0 transition-all duration-200 ${
          ultimoFeedback?.tipo === 'erro'
            ? 'border-2 border-rose-500 ring-4 ring-rose-500/35 shadow-rose-500/20'
            : 'border border-slate-200/90'
        }`}
      >
        {/* CABEÇALHO HERO COMPACTO COM RELÓGIO EM DESTAQUE */}
        <div className="px-5 pt-4 pb-4 bg-gradient-to-br from-slate-900 via-slate-900 to-slate-800 text-white shrink-0">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-8 h-8 rounded-xl bg-emerald-500/15 border border-emerald-400/25 text-emerald-400 flex items-center justify-center shrink-0">
                <Clock className="w-4 h-4" />
              </div>
              <div className="flex items-center gap-2 min-w-0 flex-wrap">
                <h3 className="text-sm font-black tracking-tight leading-none">
                  Registro de Ponto
                </h3>
                <span className="px-2 py-0.5 rounded-md bg-white/10 border border-white/10 text-[10px] font-bold uppercase tracking-wider text-slate-300">
                  Unidade {unidade}
                </span>
              </div>
            </div>

            {!modoQuiosque && (
              <button
                type="button"
                onClick={onFechar}
                className="p-1.5 rounded-xl text-slate-400 hover:text-white hover:bg-white/10 transition cursor-pointer shrink-0"
                title="Fechar"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>

          <div className="mt-3.5 flex flex-col items-center justify-center text-center">
            <div className="font-sans tabular-nums text-[42px] sm:text-5xl font-extrabold text-white tracking-tight leading-none">
              {relogioFormatado}
            </div>
            <div className="mt-1.5 flex items-center gap-2 text-xs font-semibold text-slate-300">
              <span className="relative flex h-2 w-2 shrink-0">
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
                <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500"></span>
              </span>
              <span>{dataExtenso}</span>
            </div>
          </div>
        </div>

        {/* ABAS LIMPAS NO TOPO DO CORPO */}
        <div className="px-5 pt-2.5 bg-slate-50/70 border-b border-slate-200/80 flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={e => {
              e.stopPropagation();
              setAbaAtiva('REGISTRAR');
              focarInput();
            }}
            className={`px-3.5 py-2 text-xs font-extrabold border-b-2 transition-colors cursor-pointer ${
              abaAtiva === 'REGISTRAR'
                ? 'border-slate-900 text-slate-900'
                : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            Registrar Ponto
          </button>
          <button
            type="button"
            onClick={e => {
              e.stopPropagation();
              setAbaAtiva('MOVIMENTACOES');
            }}
            className={`px-3.5 py-2 text-xs font-extrabold border-b-2 transition-colors flex items-center gap-1.5 cursor-pointer ${
              abaAtiva === 'MOVIMENTACOES'
                ? 'border-slate-900 text-slate-900'
                : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            <ListChecks className="w-3.5 h-3.5" />
            <span>Movimentações ({pontosHoje.length})</span>
          </button>
        </div>

        {/* CORPO PRINCIPAL */}
        <div className="flex-1 overflow-y-auto px-5 py-4">
          {abaAtiva === 'REGISTRAR' ? (
            <div className="flex flex-col gap-4">
              {/* INPUT LIMPO DA DATA DE NASCIMENTO */}
              <div onClick={() => focarInput()} className="text-center cursor-text pt-1">
                <p className="text-[11px] font-semibold text-slate-500 mb-3.5">
                  Digite os 6 dígitos da data de nascimento (ex:{' '}
                  <strong className="text-slate-700">010100</strong> para 01/01/2000) — entrada, almoço e saída são automáticos
                </p>

                {/* Input real invisível focado automaticamente */}
                <input
                  ref={inputOcultoRef}
                  type="text"
                  inputMode="numeric"
                  autoFocus
                  value={codigoInput}
                  onChange={e => handleAlterarCodigo(e.target.value)}
                  className="sr-only"
                />

                {/* 6 Caixas Visuais DD / MM / AA */}
                <div className="flex items-center justify-center gap-1.5 sm:gap-2">
                  {[0, 1, 2, 3, 4, 5].map(idx => {
                    const char = codigoInput[idx] || '';
                    const ativo = codigoInput.length === idx && !alertaSemAlmoco;
                    const placeholderLetra = idx < 2 ? 'D' : idx < 4 ? 'M' : 'A';

                    return (
                      <React.Fragment key={idx}>
                        {(idx === 2 || idx === 4) && (
                          <span className="text-slate-300 font-black text-lg select-none">/</span>
                        )}
                        <motion.div
                          animate={char ? { scale: [1, 1.07, 1] } : { scale: 1 }}
                          transition={{ duration: 0.14 }}
                          className={`w-11 h-13 rounded-xl border-2 flex items-center justify-center text-xl font-black tabular-nums transition-all ${
                            ultimoFeedback?.tipo === 'erro' && codigoInput.length === 0
                              ? 'bg-rose-50/60 border-rose-300 text-rose-400'
                              : char
                              ? saidaSemAlmoco
                                ? 'bg-white border-amber-500 text-slate-900 shadow-2xs'
                                : 'bg-white border-emerald-500 text-slate-900 shadow-2xs'
                              : ativo
                              ? 'bg-white border-sky-500 ring-4 ring-sky-500/15 text-slate-400'
                              : 'bg-slate-50/80 border-slate-200 text-slate-300'
                          }`}
                        >
                          {char || (
                            <span className="text-[11px] font-bold opacity-60">{placeholderLetra}</span>
                          )}
                        </motion.div>
                      </React.Fragment>
                    );
                  })}
                </div>

                {/* Checkbox discreto e sem borda externa */}
                <div className="mt-3.5 flex justify-center">
                  <label
                    onClick={e => e.stopPropagation()}
                    className={`inline-flex items-center gap-2 text-xs font-semibold cursor-pointer select-none transition-colors ${
                      saidaSemAlmoco ? 'text-amber-700' : 'text-slate-500 hover:text-slate-800'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={saidaSemAlmoco}
                      onChange={e => {
                        setSaidaSemAlmoco(e.target.checked);
                        focarInput();
                      }}
                      className="w-4 h-4 rounded border-slate-300 text-amber-600 focus:ring-amber-500 cursor-pointer accent-amber-600"
                    />
                    <span>Saída direta (não fez horário de almoço)</span>
                  </label>
                </div>
              </div>

              {/* FAIXA COMPACTA COM OS DOIS ÚLTIMOS REGISTROS */}
              <div className="grid grid-cols-2 gap-2 pt-1">
                {[
                  { slot: 'ultima', item: ultimasDuasBatidas[0] },
                  { slot: 'penultima', item: ultimasDuasBatidas[1] }
                ].map(({ slot, item }) => {
                  const isAlmoco = item?.categoria === 'ALMOCO';
                  return (
                    <div
                      key={slot}
                      className={`rounded-xl border px-3 py-2 flex items-center justify-between gap-2 min-w-0 transition-colors ${
                        !item
                          ? 'bg-slate-50/80 border-slate-200/70 text-slate-400'
                          : isAlmoco
                          ? 'bg-orange-50/80 border-orange-200/80 text-orange-950'
                          : 'bg-blue-50/80 border-blue-200/80 text-blue-950'
                      }`}
                    >
                      {item ? (
                        <>
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span
                              className={`text-[9px] font-black uppercase tracking-wider px-2 py-0.5 rounded-full text-white whitespace-nowrap shrink-0 ${
                                isAlmoco ? 'bg-orange-500' : 'bg-blue-600'
                              }`}
                            >
                              {item.tipoLabel}
                            </span>
                            <span className="text-xs font-bold truncate">
                              {item.nome}
                            </span>
                          </div>
                          <span
                            className={`text-xs font-black tabular-nums shrink-0 ${
                              isAlmoco ? 'text-orange-700' : 'text-blue-700'
                            }`}
                          >
                            {item.hora}
                          </span>
                        </>
                      ) : (
                        <span className="text-[11px] font-medium text-slate-400 w-full text-center truncate">
                          Aguardando registro
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>

              {/* ALERTAS DE ERRO OU AVISO */}
              <AnimatePresence mode="wait">
                {ultimoFeedback && ultimoFeedback.tipo !== 'sucesso' && (
                  <motion.div
                    key={ultimoFeedback.id}
                    initial={{ opacity: 0, y: 4, scale: 0.98 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    exit={{ opacity: 0, y: -4, scale: 0.98 }}
                    className={`p-3 rounded-xl border flex items-start gap-2.5 ${
                      ultimoFeedback.tipo === 'erro'
                        ? 'bg-rose-50 border-rose-200 text-rose-900'
                        : 'bg-amber-50 border-amber-200 text-amber-900'
                    }`}
                  >
                    <AlertCircle
                      className={`w-4 h-4 shrink-0 mt-0.5 ${
                        ultimoFeedback.tipo === 'erro' ? 'text-rose-600' : 'text-amber-600'
                      }`}
                    />
                    <div className="min-w-0">
                      <div className="text-xs font-black uppercase tracking-wide">
                        {ultimoFeedback.titulo}
                      </div>
                      <div className="text-[11px] font-semibold opacity-85 mt-0.5">
                        {ultimoFeedback.detalhe}
                      </div>
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          ) : (
            /* ABA MOVIMENTAÇÕES: TABELA COMPACTA E MODERNA */
            <div>
              {movimentacoesOrdenadas.length === 0 ? (
                <p className="text-xs text-slate-400 text-center py-8 font-medium">
                  Nenhum funcionário cadastrado nesta unidade.
                </p>
              ) : (
                <div className="border border-slate-200/80 rounded-xl overflow-hidden">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="bg-slate-50 border-b border-slate-200/80 text-[10px] font-black uppercase tracking-wider text-slate-500">
                        <th className="py-2 px-3">Funcionário</th>
                        <th className="py-2 px-2 text-center">Entrada</th>
                        <th className="py-2 px-2 text-center">Saí. Alm.</th>
                        <th className="py-2 px-2 text-center">Vol. Alm.</th>
                        <th className="py-2 px-2 text-center">Saída</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 text-xs">
                      {movimentacoesOrdenadas.map(({ funcionario, ponto }) => {
                        const statusCor = ponto?.saida
                          ? 'bg-emerald-500'
                          : ponto?.entrada
                          ? 'bg-sky-500'
                          : 'bg-slate-300';
                        const statusTitulo = ponto?.saida
                          ? 'Expediente finalizado'
                          : ponto?.entrada
                          ? 'Em expediente'
                          : 'Sem registro hoje';

                        return (
                          <tr key={funcionario.id} className="hover:bg-slate-50/70 transition-colors">
                            <td className="py-2 px-3 font-bold text-slate-800 max-w-[140px]">
                              <div className="flex items-center gap-2 min-w-0">
                                <span
                                  title={statusTitulo}
                                  className={`w-2 h-2 rounded-full shrink-0 ${statusCor}`}
                                />
                                <span className="truncate">{funcionario.nome}</span>
                              </div>
                            </td>
                            <td className="py-2 px-2 text-center font-bold tabular-nums text-emerald-700">
                              {ponto?.entrada || <span className="text-slate-300 font-normal">--:--</span>}
                            </td>
                            <td className="py-2 px-2 text-center font-bold tabular-nums text-amber-700">
                              {ponto?.saida_almoco || <span className="text-slate-300 font-normal">--:--</span>}
                            </td>
                            <td className="py-2 px-2 text-center font-bold tabular-nums text-amber-700">
                              {ponto?.volta_almoco || <span className="text-slate-300 font-normal">--:--</span>}
                            </td>
                            <td className="py-2 px-2 text-center font-bold tabular-nums text-slate-800">
                              {ponto?.saida || <span className="text-slate-300 font-normal">--:--</span>}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </div>

        {/* RODAPÉ DISCRETO */}
        <div className="px-5 py-2.5 bg-slate-50/70 border-t border-slate-100 flex items-center justify-between text-[11px] font-semibold text-slate-400 shrink-0">
          <span>Tolerância configurada: ±{configJornada.tolerancia_min} min</span>
          {abaAtiva === 'MOVIMENTACOES' && (
            <div className="flex items-center gap-2.5 text-[10px]">
              <span className="inline-flex items-center gap-1">
                <span className="w-1.5 h-1.5 rounded-full bg-sky-500" />
                Em expediente
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                Finalizado
              </span>
            </div>
          )}
        </div>

        {/* ALERTA DE SEGURANÇA: SAÍDA SEM HORÁRIO DE ALMOÇO */}
        <AnimatePresence>
          {alertaSemAlmoco && (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="absolute inset-0 bg-slate-950/65 backdrop-blur-xs z-30 flex items-center justify-center p-5"
            >
              <motion.div
                initial={{ scale: 0.94, opacity: 0 }}
                animate={{ scale: 1, opacity: 1 }}
                exit={{ scale: 0.94, opacity: 0 }}
                className="bg-white border border-slate-200 p-6 rounded-3xl w-full max-w-[420px] text-center shadow-2xl"
              >
                <div className="w-13 h-13 rounded-2xl bg-amber-50 border border-amber-200 text-amber-600 mx-auto flex items-center justify-center mb-3.5">
                  <AlertTriangle className="w-7 h-7" />
                </div>

                <h4 className="text-base font-black text-slate-900 mb-1.5">
                  O funcionário não fez a hora de almoço, deseja continuar?
                </h4>

                <p className="text-xs text-slate-600 font-medium leading-relaxed mb-5">
                  <strong>{alertaSemAlmoco.funcionario.nome}</strong> entrou às{' '}
                  <strong>{alertaSemAlmoco.pontoExistente.entrada}</strong>
                  {alertaSemAlmoco.pontoExistente.saida_almoco
                    ? ` e bateu saída para almoço às ${alertaSemAlmoco.pontoExistente.saida_almoco} sem registrar a volta.`
                    : ' e ainda não registrou o intervalo de almoço.'}{' '}
                  Caso queira bater o almoço, cancele e desmarque <strong>Saída direta</strong>.
                </p>

                <div className="space-y-2">
                  <button
                    type="button"
                    onClick={() => {
                      const dados = alertaSemAlmoco;
                      setAlertaSemAlmoco(null);
                      void finalizarSaidaComCalculo(
                        dados.funcionario,
                        dados.pontoExistente,
                        dados.horaBatida,
                        'SEM_ALMOCO'
                      ).then(() => focarInput());
                    }}
                    className="w-full py-3 px-4 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-black text-xs uppercase tracking-wider shadow-sm transition cursor-pointer"
                  >
                    Sim, Continuar (Saída sem Almoço)
                  </button>

                  {alertaSemAlmoco.tempoCorridoMin > 360 && (
                    <button
                      type="button"
                      onClick={() => {
                        const dados = alertaSemAlmoco;
                        setAlertaSemAlmoco(null);
                        void finalizarSaidaComCalculo(
                          dados.funcionario,
                          dados.pontoExistente,
                          dados.horaBatida,
                          'DESCONTOU_PADRAO'
                        ).then(() => focarInput());
                      }}
                      className="w-full py-2.5 px-4 rounded-xl bg-amber-500 hover:bg-amber-600 text-white font-black text-xs uppercase tracking-wider shadow-sm transition cursor-pointer"
                    >
                      Sim, mas Descontar 1h de Almoço
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => {
                      setAlertaSemAlmoco(null);
                      focarInput();
                    }}
                    className="w-full py-2.5 px-4 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-extrabold text-xs uppercase tracking-wider transition cursor-pointer"
                  >
                    Cancelar
                  </button>
                </div>
              </motion.div>
            </motion.div>
          )}
        </AnimatePresence>
      </motion.div>
    </motion.div>
  );
};
