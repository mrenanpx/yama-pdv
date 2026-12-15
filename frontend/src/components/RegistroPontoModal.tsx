import React, { useState, useEffect, useRef, useMemo } from 'react';
import {
  X,
  Clock,
  LogIn,
  Utensils,
  CheckCircle2,
  AlertCircle,
  AlertTriangle,
  ListChecks,
  ChevronRight,
  Lock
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
  const [seletor, setSeletor] = useState<'ENTRADA_SAIDA' | 'ALMOCO'>('ENTRADA_SAIDA');
  const [codigoInput, setCodigoInput] = useState<string>('');
  const [processando, setProcessando] = useState<boolean>(false);
  const [mostrarMovimentacoes, setMostrarMovimentacoes] = useState<boolean>(false);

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
    setSeletor('ENTRADA_SAIDA');
    setAlertaSemAlmoco(null);
    setUltimoFeedback(null);
    setMostrarMovimentacoes(false);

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

    const saldoFmt = formatarMinutosHoras(resultado.saldoMinutos);
    const msgSaldo =
      resultado.saldoMinutos === 0
        ? 'Saldo do dia: 00:00 (dentro da tolerância)'
        : `Banco de Horas atualizado: ${saldoFmt}`;

    mostrarFeedback(
      'sucesso',
      `SAÍDA REGISTRADA — ${funcionario.nome}`,
      `Horário: ${horaSaida} · ${msgSaldo}`
    );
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

      if (seletor === 'ENTRADA_SAIDA') {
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
          mostrarFeedback(
            'sucesso',
            `ENTRADA REGISTRADA — ${funcionario.nome}`,
            `Entrada gravada às ${horaBatida}. Bom trabalho!`
          );
          dispararToast(`Ponto Entrada: ${funcionario.nome} (${horaBatida})`, 'sucesso');

          await syncService.contarPendentes();
          void syncService.sincronizar();
          focarInput();
          return;
        }

        if (pontoAtual.saida) {
          mostrarFeedback(
            'aviso',
            `Expediente já encerrado — ${funcionario.nome}`,
            `A saída de hoje já foi registrada às ${pontoAtual.saida}.`
          );
          setCodigoInput('');
          focarInput();
          return;
        }

        const jornadaHoje = obterJornadaDoDia(hojeIso, configJornada, funcionario);
        const fezAlmocoCompleto = Boolean(pontoAtual.saida_almoco && pontoAtual.volta_almoco);

        if (jornadaHoje.almocoPrevistoMin > 0 && !fezAlmocoCompleto) {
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
          return;
        }

        await finalizarSaidaComCalculo(funcionario, pontoAtual, horaBatida);
        setCodigoInput('');
        focarInput();
        return;
      }

      // SELETOR === 'ALMOCO'
      if (!pontoAtual || !pontoAtual.entrada) {
        mostrarFeedback(
          'erro',
          `Entrada pendente — ${funcionario.nome}`,
          'Registre primeiro a ENTRADA antes de bater o horário de almoço.'
        );
        setSeletor('ENTRADA_SAIDA');
        setCodigoInput('');
        focarInput();
        return;
      }

      if (pontoAtual.saida) {
        mostrarFeedback(
          'aviso',
          `Expediente já encerrado — ${funcionario.nome}`,
          `A saída final já foi registrada às ${pontoAtual.saida}.`
        );
        setSeletor('ENTRADA_SAIDA');
        setCodigoInput('');
        focarInput();
        return;
      }

      if (!pontoAtual.saida_almoco) {
        const atualizado: LocalRegistroPonto = {
          ...pontoAtual,
          saida_almoco: horaBatida,
          atualizado_em: agoraIso,
          sync_status: 'pending'
        };
        await dbLocal.registrosPonto.put(atualizado);
        await carregarDados();
        setCodigoInput('');
        mostrarFeedback(
          'sucesso',
          `SAÍDA ALMOÇO — ${funcionario.nome}`,
          `Início do intervalo registrado às ${horaBatida}. Bom almoço!`
        );
        dispararToast(`Saída Almoço: ${funcionario.nome} (${horaBatida})`, 'aviso');

        await syncService.contarPendentes();
        void syncService.sincronizar();
        focarInput();
        return;
      }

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

        // Trava automática: assim que volta do almoço, aponta imediatamente para ENTRADA / SAÍDA
        setSeletor('ENTRADA_SAIDA');

        mostrarFeedback(
          'sucesso',
          `VOLTA ALMOÇO — ${funcionario.nome}`,
          `Retorno registrado às ${horaBatida}. Modo alterado para ENTRADA / SAÍDA.`
        );
        dispararToast(`Volta Almoço: ${funcionario.nome} (${horaBatida})`, 'sucesso');

        await syncService.contarPendentes();
        void syncService.sincronizar();
        focarInput();
        return;
      }

      // Se já concluiu o almoço, bloqueia novo registro em ALMOÇO e redireciona para ENTRADA / SAÍDA
      setSeletor('ENTRADA_SAIDA');
      mostrarFeedback(
        'aviso',
        `Almoço já concluído — ${funcionario.nome}`,
        `Saída às ${pontoAtual.saida_almoco} e volta às ${pontoAtual.volta_almoco}. Modo direcionado para ENTRADA / SAÍDA.`
      );
      setCodigoInput('');
      focarInput();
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

  // Trava inteligente do botão ALMOÇO caso todos os que já iniciaram o dia já tenham voltado do almoço
  // ou caso haja funcionários no meio do expediente já com almoço concluído e nenhum aguardando almoço
  const algumAguardandoAlmoco = useMemo(() => {
    if (pontosHoje.length === 0) return false;
    return pontosHoje.some(p => p.entrada && !p.saida && (!p.saida_almoco || !p.volta_almoco));
  }, [pontosHoje]);

  const almocoBloqueado = useMemo(() => {
    if (pontosHoje.length === 0) return false;
    const algumAtivo = pontosHoje.some(p => p.entrada && !p.saida);
    return algumAtivo && !algumAguardandoAlmoco;
  }, [pontosHoje, algumAguardandoAlmoco]);

  useEffect(() => {
    if (almocoBloqueado && seletor === 'ALMOCO') {
      setSeletor('ENTRADA_SAIDA');
    }
  }, [almocoBloqueado, seletor]);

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
        className={`bg-white rounded-3xl w-[490px] max-w-[95vw] max-h-[90vh] flex flex-col shadow-2xl overflow-hidden relative shrink-0 transition-all duration-200 ${
          ultimoFeedback?.tipo === 'erro'
            ? 'border-2 border-rose-500 ring-4 ring-rose-500/35 shadow-rose-500/20'
            : 'border border-slate-200'
        }`}
      >
        {/* CABEÇALHO COM RELÓGIO EM TEMPO REAL */}
        {/* CABEÇALHO LIMPO E BEM ACOMODADO */}
        <div className="px-6 py-4 bg-gradient-to-r from-slate-900 via-slate-900 to-slate-800 text-white flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-2xl bg-emerald-500/20 border border-emerald-400/30 text-emerald-400 flex items-center justify-center shrink-0">
              <Clock className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h3 className="text-base font-black tracking-tight leading-tight">
                Registro de Ponto
              </h3>
              <p className="text-[11px] font-bold text-slate-400 uppercase tracking-wider truncate mt-0.5">
                Unidade {unidade}
              </p>
            </div>
          </div>

          {!modoQuiosque && (
            <button
              type="button"
              onClick={onFechar}
              className="p-2 rounded-xl text-slate-400 hover:text-white hover:bg-slate-800 transition cursor-pointer shrink-0"
              title="Fechar"
            >
              <X className="w-5 h-5" />
            </button>
          )}
        </div>

        {/* CORPO PRINCIPAL DO REGISTRO DE PONTO */}
        <div className="p-6 flex flex-col gap-5 overflow-y-auto">
            {/* RELÓGIO GRANDE EM DESTAQUE (PLUS JAKARTA SANS + TABULAR NUMS) */}
            <div className="flex flex-col items-center justify-center py-3.5 px-5 rounded-2xl bg-slate-50/90 border border-slate-200/80 shadow-2xs">
              <div className="flex items-center gap-2 mb-1">
                <span className="relative flex h-2 w-2">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
                  <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500"></span>
                </span>
                <span className="text-[10px] font-extrabold uppercase tracking-widest text-slate-400">
                  Horário Atual
                </span>
              </div>
              <div className="font-sans tabular-nums text-5xl font-extrabold text-slate-900 tracking-tight leading-none">
                {relogioFormatado}
              </div>
              <span className="text-xs font-bold text-slate-500 mt-1.5">
                {dataExtenso}
              </span>
            </div>

            {/* 1. SELETOR DESLIZANTE DE TIPO DE BATIDA */}
            <div>
              <span className="text-[10px] font-black uppercase tracking-widest text-slate-400 block mb-2">
                1. Tipo de Entrada
              </span>
              <div className="relative grid grid-cols-2 p-1.5 rounded-2xl bg-slate-100 border border-slate-200/90 shadow-inner">
                <button
                  type="button"
                  onClick={() => {
                    setSeletor('ENTRADA_SAIDA');
                    focarInput();
                  }}
                  className={`relative z-10 py-3 px-4 rounded-xl flex items-center justify-center gap-2 font-black text-xs uppercase tracking-wider transition-colors cursor-pointer ${
                    seletor === 'ENTRADA_SAIDA'
                      ? 'text-white'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {seletor === 'ENTRADA_SAIDA' && (
                    <motion.div
                      layoutId="pontoSeletorPill"
                      transition={{ type: 'spring', stiffness: 450, damping: 32 }}
                      className="absolute inset-0 rounded-xl bg-emerald-600 shadow-md shadow-emerald-600/25 -z-10"
                    />
                  )}
                  <LogIn className="w-4 h-4 shrink-0" />
                  <span>Entrada / Saída</span>
                </button>

                <button
                  type="button"
                  disabled={almocoBloqueado}
                  onClick={() => {
                    if (almocoBloqueado) return;
                    setSeletor('ALMOCO');
                    focarInput();
                  }}
                  title={
                    almocoBloqueado
                      ? 'Todos os funcionários ativos hoje já concluíram o almoço. Utilize Entrada / Saída.'
                      : 'Registrar saída ou volta do almoço'
                  }
                  className={`relative z-10 py-3 px-4 rounded-xl flex items-center justify-center gap-2 font-black text-xs uppercase tracking-wider transition-colors ${
                    almocoBloqueado
                      ? 'text-slate-400 cursor-not-allowed opacity-65'
                      : seletor === 'ALMOCO'
                      ? 'text-white cursor-pointer'
                      : 'text-slate-600 hover:text-slate-900 cursor-pointer'
                  }`}
                >
                  {seletor === 'ALMOCO' && !almocoBloqueado && (
                    <motion.div
                      layoutId="pontoSeletorPill"
                      transition={{ type: 'spring', stiffness: 450, damping: 32 }}
                      className="absolute inset-0 rounded-xl bg-amber-500 shadow-md shadow-amber-500/25 -z-10"
                    />
                  )}
                  {almocoBloqueado ? (
                    <Lock className="w-4 h-4 shrink-0" />
                  ) : (
                    <Utensils className="w-4 h-4 shrink-0" />
                  )}
                  <span>Almoço</span>
                </button>
              </div>
            </div>

            {/* 2. CAMPO DINÂMICO DE 6 DÍGITOS (TECLADO FÍSICO) */}
            <div
              onClick={() => focarInput()}
              className={`rounded-3xl p-6 text-center relative cursor-text shadow-inner transition-colors duration-200 ${
                ultimoFeedback?.tipo === 'erro' && codigoInput.length === 0
                  ? 'bg-rose-50/70 border border-rose-300'
                  : 'bg-gradient-to-b from-slate-50 to-slate-100/70 border border-slate-200/90'
              }`}
            >
              <span className="text-[10px] font-black uppercase tracking-widest text-slate-500 block mb-1.5">
                2. Digite sua Data de Nascimento (6 dígitos)
              </span>
              <p className="text-[11px] font-medium text-slate-400 mb-5">
                Use o teclado do computador (ex: <strong className="text-slate-600">010120</strong> — 01/01/2000) — o registro é automático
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
              <div className="flex items-center justify-center gap-2">
                {[0, 1, 2, 3, 4, 5].map(idx => {
                  const char = codigoInput[idx] || '';
                  const ativo = codigoInput.length === idx && !alertaSemAlmoco;
                  const placeholderLetra = idx < 2 ? 'D' : idx < 4 ? 'M' : 'A';

                  return (
                    <React.Fragment key={idx}>
                      {(idx === 2 || idx === 4) && (
                        <span className="text-slate-300 font-black text-xl select-none">/</span>
                      )}
                      <motion.div
                        animate={char ? { scale: [1, 1.08, 1] } : { scale: 1 }}
                        transition={{ duration: 0.15 }}
                        className={`w-12 h-14 rounded-2xl border-2 flex items-center justify-center text-2xl font-black transition-all ${
                          char
                            ? seletor === 'ENTRADA_SAIDA'
                              ? 'bg-white border-emerald-500 text-slate-900 shadow-sm'
                              : 'bg-white border-amber-500 text-slate-900 shadow-sm'
                            : ativo
                            ? 'bg-white border-sky-500 ring-4 ring-sky-500/15 text-slate-400 shadow-2xs'
                            : 'bg-white/80 border-slate-200 text-slate-300'
                        }`}
                      >
                        {char || (
                          <span className="text-xs font-bold opacity-50">{placeholderLetra}</span>
                        )}
                      </motion.div>
                    </React.Fragment>
                  );
                })}
              </div>
            </div>

            {/* FEEDBACK IMEDIATO DO REGISTRO */}
            <AnimatePresence mode="wait">
              {ultimoFeedback && (
                <motion.div
                  key={ultimoFeedback.id}
                  initial={{ opacity: 0, y: 6, scale: 0.98 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: -4, scale: 0.98 }}
                  className={`p-3.5 rounded-2xl border flex items-start gap-3 ${
                    ultimoFeedback.tipo === 'sucesso'
                      ? 'bg-emerald-50 border-emerald-300 text-emerald-900'
                      : ultimoFeedback.tipo === 'erro'
                      ? 'bg-rose-50 border-rose-300 text-rose-900'
                      : 'bg-amber-50 border-amber-300 text-amber-900'
                  }`}
                >
                  {ultimoFeedback.tipo === 'sucesso' ? (
                    <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
                  ) : (
                    <AlertCircle
                      className={`w-5 h-5 shrink-0 mt-0.5 ${
                        ultimoFeedback.tipo === 'erro' ? 'text-rose-600' : 'text-amber-600'
                      }`}
                    />
                  )}
                  <div className="min-w-0">
                    <div className="text-xs font-black uppercase tracking-wide">
                      {ultimoFeedback.titulo}
                    </div>
                    <div className="text-xs font-semibold opacity-85 mt-0.5">
                      {ultimoFeedback.detalhe}
                    </div>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>

            {/* RODAPÉ COM BOTÃO DEDICADO PARA MOVIMENTAÇÕES DO DIA */}
            <div className="flex items-center justify-between pt-2 border-t border-slate-200/80">
              <span className="text-[11px] font-bold text-slate-400">
                Tolerância configurada: ±{configJornada.tolerancia_min} min
              </span>

              <button
                type="button"
                onClick={e => {
                  e.stopPropagation();
                  setMostrarMovimentacoes(v => !v);
                  focarInput();
                }}
                className={`flex items-center gap-2 px-4 py-2.5 rounded-xl border text-xs font-black uppercase tracking-wider transition cursor-pointer ${
                  mostrarMovimentacoes
                    ? 'bg-sky-600 text-white border-sky-600 shadow-sm'
                    : 'bg-slate-100 hover:bg-sky-50 text-slate-700 hover:text-sky-700 border-slate-200 hover:border-sky-300'
                }`}
              >
                <ListChecks className="w-4 h-4" />
                <span>Movimentações do Dia ({pontosHoje.length})</span>
                <ChevronRight
                  className={`w-3.5 h-3.5 transition-transform ${
                    mostrarMovimentacoes ? 'rotate-180' : ''
                  }`}
                />
              </button>
            </div>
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
                  Caso queira bater o almoço, cancele e selecione <strong>ALMOÇO</strong>.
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

                  {!almocoBloqueado && (
                    <button
                      type="button"
                      onClick={() => {
                        setAlertaSemAlmoco(null);
                        setSeletor('ALMOCO');
                        focarInput();
                      }}
                      className="w-full py-2.5 px-4 rounded-xl bg-amber-50 hover:bg-amber-100 border border-amber-200 text-amber-800 font-extrabold text-xs uppercase tracking-wider transition cursor-pointer"
                    >
                      Não — Mudar para Almoço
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

      {/* SEGUNDO CARD INDEPENDENTE AO LADO: MOVIMENTAÇÕES DO DIA POR NOME */}
      <AnimatePresence>
        {mostrarMovimentacoes && (
          <motion.div
            initial={{ opacity: 0, x: 24, scale: 0.97 }}
            animate={{ opacity: 1, x: 0, scale: 1 }}
            exit={{ opacity: 0, x: 24, scale: 0.97 }}
            transition={{ duration: 0.2, ease: 'easeOut' }}
            onClick={e => {
              e.stopPropagation();
              focarInput();
            }}
            className="bg-white border border-slate-200 rounded-3xl w-[370px] max-w-[90vw] h-[540px] max-h-[88vh] flex flex-col shadow-2xl overflow-hidden shrink-0"
          >
            <div className="px-5 py-4 bg-slate-50 border-b border-slate-200 flex items-center justify-between shrink-0">
              <div>
                <span className="text-[10px] font-black uppercase tracking-wider text-sky-600 block">
                  Resumo por Nome
                </span>
                <h4 className="text-sm font-black text-slate-900">
                  Movimentações de Hoje ({pontosHoje.length})
                </h4>
              </div>
              <button
                type="button"
                onClick={() => {
                  setMostrarMovimentacoes(false);
                  focarInput();
                }}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-200/60 cursor-pointer"
                title="Fechar painel"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-3.5 space-y-2.5 bg-slate-50/40">
              {movimentacoesOrdenadas.length === 0 ? (
                <p className="text-xs text-slate-400 text-center py-8 font-medium">
                  Nenhum funcionário cadastrado nesta unidade.
                </p>
              ) : (
                movimentacoesOrdenadas.map(({ funcionario, ponto }) => (
                  <div
                    key={funcionario.id}
                    className="p-3 rounded-2xl bg-white border border-slate-200/90 shadow-2xs space-y-2"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-black text-xs text-slate-900 truncate">
                        {funcionario.nome}
                      </span>
                      {ponto?.saida ? (
                        <span className="px-2 py-0.5 rounded-md bg-emerald-50 border border-emerald-200 text-emerald-700 text-[9px] font-black uppercase">
                          Finalizado
                        </span>
                      ) : ponto?.entrada ? (
                        <span className="px-2 py-0.5 rounded-md bg-sky-50 border border-sky-200 text-sky-700 text-[9px] font-black uppercase">
                          Em Expediente
                        </span>
                      ) : (
                        <span className="px-2 py-0.5 rounded-md bg-slate-100 border border-slate-200 text-slate-400 text-[9px] font-bold uppercase">
                          Sem Registro
                        </span>
                      )}
                    </div>

                    <div className="grid grid-cols-4 gap-1.5 text-center">
                      <div className="p-1.5 rounded-lg bg-slate-50 border border-slate-200/70">
                        <span className="text-[8px] font-bold uppercase text-slate-400 block">
                          Entrada
                        </span>
                        <span className="text-[11px] font-black text-emerald-700">
                          {ponto?.entrada || '--:--'}
                        </span>
                      </div>
                      <div className="p-1.5 rounded-lg bg-slate-50 border border-slate-200/70">
                        <span className="text-[8px] font-bold uppercase text-slate-400 block">
                          Saí. Alm
                        </span>
                        <span className="text-[11px] font-black text-amber-700">
                          {ponto?.saida_almoco || '--:--'}
                        </span>
                      </div>
                      <div className="p-1.5 rounded-lg bg-slate-50 border border-slate-200/70">
                        <span className="text-[8px] font-bold uppercase text-slate-400 block">
                          Vol. Alm
                        </span>
                        <span className="text-[11px] font-black text-amber-700">
                          {ponto?.volta_almoco || '--:--'}
                        </span>
                      </div>
                      <div className="p-1.5 rounded-lg bg-slate-50 border border-slate-200/70">
                        <span className="text-[8px] font-bold uppercase text-slate-400 block">
                          Saída
                        </span>
                        <span className="text-[11px] font-black text-slate-800">
                          {ponto?.saida || '--:--'}
                        </span>
                      </div>
                    </div>
                  </div>
                ))
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </motion.div>
  );
};
