import React, { useState, useEffect, useMemo } from 'react';
import {
  X,
  UserPlus,
  Trash2,
  ChevronLeft,
  ChevronRight,
  Calendar as CalendarIcon,
  Clock,
  Plus,
  Minus,
  FileText,
  Users,
  CheckCircle2,
  AlertCircle,
  RotateCcw,
  Pencil,
  Settings,
  Lock
} from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';
import { supabase } from '../supabaseClient';
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import {
  dbLocal,
  type LocalFuncionarioHoras,
  type LocalLancamentoHoras,
  type LocalConfigJornada,
  type LocalRegistroPonto
} from '../db/localDb';
import { syncService } from '../services/syncService';
import {
  criarConfigJornadaPadrao,
  horaParaMinutos,
  minutosParaHoraRelogio
} from '../utils/pontoCalculator';

interface BancoHorasModalProps {
  aberto: boolean;
  onFechar: () => void;
  unidade: string;
  dadosUnidade: {
    razao: string;
    cnpj: string;
    site: string;
    endereco: string;
    cep: string;
    whatsapp: string;
    email: string;
  };
  dispararToast: (
    mensagem: string,
    tipo?: 'sucesso' | 'erro' | 'aviso' | 'retirada' | 'neutro'
  ) => void;
}

const MESES_NOMES = [
  'Janeiro',
  'Fevereiro',
  'Março',
  'Abril',
  'Maio',
  'Junho',
  'Julho',
  'Agosto',
  'Setembro',
  'Outubro',
  'Novembro',
  'Dezembro'
];

const DIAS_SEMANA = ['DOM', 'SEG', 'TER', 'QUA', 'QUI', 'SEX', 'SÁB'];

export function formatarMinutosHoras(minutosTotais: number, exibirSinal = true): string {
  if (!minutosTotais || minutosTotais === 0) return '00:00';
  const abs = Math.abs(Math.round(minutosTotais));
  const horas = Math.floor(abs / 60);
  const mins = abs % 60;
  const sinal = minutosTotais > 0 ? '+' : minutosTotais < 0 ? '-' : '';
  return `${exibirSinal ? sinal : ''}${String(horas).padStart(2, '0')}:${String(mins).padStart(2, '0')}`;
}

const formatarDataPtBr = (dataIso: string): string => {
  if (!dataIso) return '';
  const [ano, mes, dia] = dataIso.split('-');
  return `${dia}/${mes}/${ano}`;
};

export const BancoHorasModal: React.FC<BancoHorasModalProps> = ({
  aberto,
  onFechar,
  unidade,
  dadosUnidade,
  dispararToast
}) => {
  const hoje = useMemo(() => new Date(), []);
  const hojeIso = useMemo(() => {
    const y = hoje.getFullYear();
    const m = String(hoje.getMonth() + 1).padStart(2, '0');
    const d = String(hoje.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }, [hoje]);

  const [anoRef, setAnoRef] = useState<number>(hoje.getFullYear());
  const [mesRef, setMesRef] = useState<number>(hoje.getMonth()); // 0..11
  const [abaAtiva, setAbaAtiva] = useState<'calendario' | 'resumo'>('calendario');

  const [funcionarios, setFuncionarios] = useState<LocalFuncionarioHoras[]>([]);
  const [lancamentos, setLancamentos] = useState<LocalLancamentoHoras[]>([]);
  const [pontosUnidade, setPontosUnidade] = useState<LocalRegistroPonto[]>([]);
  const [funcionarioSelecionadoId, setFuncionarioSelecionadoId] = useState<string | null>(null);

  // Novo funcionário
  const [novoNome, setNovoNome] = useState('');
  const [novoNascimento, setNovoNascimento] = useState('');
  const [mostrarFormNovoFunc, setMostrarFormNovoFunc] = useState(false);

  // Edição de funcionário existente
  const [funcionarioEditando, setFuncionarioEditando] = useState<LocalFuncionarioHoras | null>(null);
  const [editNome, setEditNome] = useState('');
  const [editNascimento, setEditNascimento] = useState('');
  const [editEntradaSegSex, setEditEntradaSegSex] = useState('');
  const [editEntradaSabado, setEditEntradaSabado] = useState('');

  // Configuração de jornada da unidade (protegida por senha)
  const [modalSenhaJornadaAberto, setModalSenhaJornadaAberto] = useState(false);
  const [senhaJornadaInput, setSenhaJornadaInput] = useState('');
  const [erroSenhaJornada, setErroSenhaJornada] = useState<string | null>(null);
  const [modalConfigAberto, setModalConfigAberto] = useState(false);
  const [cfgAlvoId, setCfgAlvoId] = useState<string>('PADRAO_UNIDADE');
  const [configJornada, setConfigJornada] = useState<LocalConfigJornada>(() =>
    criarConfigJornadaPadrao(unidade)
  );
  const [cfgEntradaSegSex, setCfgEntradaSegSex] = useState('09:00');
  const [cfgCargaSegSexH, setCfgCargaSegSexH] = useState('8');
  const [cfgCargaSegSexM, setCfgCargaSegSexM] = useState('0');
  const [cfgAlmocoSegSexMin, setCfgAlmocoSegSexMin] = useState('60');
  const [cfgEntradaSabado, setCfgEntradaSabado] = useState('09:00');
  const [cfgCargaSabadoH, setCfgCargaSabadoH] = useState('5');
  const [cfgCargaSabadoM, setCfgCargaSabadoM] = useState('0');
  const [cfgAlmocoSabadoMin, setCfgAlmocoSabadoMin] = useState('0');
  const [cfgToleranciaMin, setCfgToleranciaMin] = useState('5');

  // Confirmações
  const [funcionarioParaRemover, setFuncionarioParaRemover] = useState<LocalFuncionarioHoras | null>(null);
  const [confirmarQuitacao, setConfirmarQuitacao] = useState<boolean>(false);

  // Feedback interno visível sobre o modal
  const [feedbackInterno, setFeedbackInterno] = useState<{
    id: number;
    texto: string;
    tipo: 'sucesso' | 'erro' | 'aviso' | 'retirada' | 'neutro';
  } | null>(null);

  const notificar = (
    texto: string,
    tipo: 'sucesso' | 'erro' | 'aviso' | 'retirada' | 'neutro' = 'sucesso'
  ) => {
    const id = Date.now();
    setFeedbackInterno({ id, texto, tipo });
    setTimeout(() => {
      setFeedbackInterno(atual => (atual?.id === id ? null : atual));
    }, 2800);
    dispararToast(texto, tipo);
  };

  // Dia selecionado no calendário (inicia no dia de hoje para manter o painel sempre pronto)
  const [diaSelecionadoIso, setDiaSelecionadoIso] = useState<string | null>(hojeIso);
  const [tipoLancamento, setTipoLancamento] = useState<'POSITIVA' | 'NEGATIVA'>('POSITIVA');
  const [horasInput, setHorasInput] = useState<string>('1');
  const [minutosInput, setMinutosInput] = useState<string>('0');
  const [obsInput, setObsInput] = useState<string>('');

  const prefixoMesAtual = useMemo(() => {
    return `${anoRef}-${String(mesRef + 1).padStart(2, '0')}`;
  }, [anoRef, mesRef]);

  const inicioMesIso = `${prefixoMesAtual}-01`;

  const carregarDadosLocais = async () => {
    try {
      const funcs = await dbLocal.funcionariosHoras
        .where('unidade')
        .equals(unidade)
        .and(f => f.ativo !== false)
        .sortBy('nome');

      const lancs = await dbLocal.lancamentosHoras
        .where('unidade')
        .equals(unidade)
        .and(l => !l.excluido)
        .sortBy('data');

      const pts = await dbLocal.registrosPonto
        .where('unidade')
        .equals(unidade)
        .toArray();

      const cfgSalva = await dbLocal.configJornada.get(unidade);
      const cfg = cfgSalva || criarConfigJornadaPadrao(unidade);

      setFuncionarios(funcs);
      setLancamentos(lancs);
      setPontosUnidade(pts);
      setConfigJornada(cfg);

      setFuncionarioSelecionadoId(atual => {
        if (atual && funcs.some(f => f.id === atual)) return atual;
        return funcs.length > 0 ? funcs[0].id : null;
      });
    } catch (err) {
      console.error('Erro ao carregar Banco de Horas local:', err);
    }
  };

  useEffect(() => {
    if (!aberto) return;
    let ativo = true;

    const iniciar = async () => {
      await carregarDadosLocais();
      await syncService.carregarBancoHorasNuvem(unidade);
      if (ativo) {
        await carregarDadosLocais();
      }
    };

    iniciar();

    const atualizarDaNuvem = async () => {
      await syncService.carregarBancoHorasNuvem(unidade);
      if (ativo) {
        await carregarDadosLocais();
      }
    };

    const channel = supabase
      .channel(`banco-horas-realtime-${unidade}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'banco_horas_ponto', filter: `unidade=eq.${unidade}` },
        () => {
          void atualizarDaNuvem();
        }
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'banco_horas_lancamentos', filter: `unidade=eq.${unidade}` },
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
        if (funcionarioEditando) {
          setFuncionarioEditando(null);
        } else if (modalSenhaJornadaAberto) {
          setModalSenhaJornadaAberto(false);
        } else if (modalConfigAberto) {
          setModalConfigAberto(false);
        } else if (funcionarioParaRemover) {
          setFuncionarioParaRemover(null);
        } else if (confirmarQuitacao) {
          setConfirmarQuitacao(false);
        } else {
          onFechar();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [aberto, funcionarioEditando, modalSenhaJornadaAberto, modalConfigAberto, funcionarioParaRemover, confirmarQuitacao, onFechar]);

  const funcionarioSelecionado = useMemo(
    () => funcionarios.find(f => f.id === funcionarioSelecionadoId) || null,
    [funcionarios, funcionarioSelecionadoId]
  );

  // Cálculos consolidados de todos os funcionários para o mês de referência
  const resumoPorFuncionario = useMemo(() => {
    const mapa: Record<
      string,
      {
        funcionario: LocalFuncionarioHoras;
        positivasMes: number;
        negativasMes: number;
        ajustesMes: number;
        saldoMes: number;
        saldoAnterior: number;
        saldoAcumuladoFinal: number;
        diasComRegistroMes: number;
        lancamentosMes: LocalLancamentoHoras[];
      }
    > = {};

    funcionarios.forEach(f => {
      mapa[f.id] = {
        funcionario: f,
        positivasMes: 0,
        negativasMes: 0,
        ajustesMes: 0,
        saldoMes: 0,
        saldoAnterior: 0,
        saldoAcumuladoFinal: 0,
        diasComRegistroMes: 0,
        lancamentosMes: []
      };
    });

    const diasSetPorFunc: Record<string, Set<string>> = {};

    lancamentos.forEach(l => {
      const item = mapa[l.funcionario_id];
      if (!item) return;

      if (l.data < inicioMesIso) {
        item.saldoAnterior += Number(l.minutos) || 0;
      } else if (l.data.startsWith(prefixoMesAtual)) {
        const min = Number(l.minutos) || 0;
        if (l.tipo === 'POSITIVA') {
          item.positivasMes += Math.abs(min);
        } else if (l.tipo === 'NEGATIVA') {
          item.negativasMes += Math.abs(min);
        } else {
          item.ajustesMes += min;
        }
        item.saldoMes += min;
        item.lancamentosMes.push(l);

        if (!diasSetPorFunc[l.funcionario_id]) {
          diasSetPorFunc[l.funcionario_id] = new Set();
        }
        diasSetPorFunc[l.funcionario_id].add(l.data);
      }
    });

    Object.values(mapa).forEach(item => {
      item.saldoAcumuladoFinal = item.saldoAnterior + item.saldoMes;
      item.diasComRegistroMes = diasSetPorFunc[item.funcionario.id]?.size || 0;
      item.lancamentosMes.sort((a, b) => a.data.localeCompare(b.data) || a.criado_em.localeCompare(b.criado_em));
    });

    return mapa;
  }, [funcionarios, lancamentos, inicioMesIso, prefixoMesAtual]);

  const dadosFuncAtual = funcionarioSelecionado
    ? resumoPorFuncionario[funcionarioSelecionado.id]
    : null;

  // Mapa de lançamentos por dia (YYYY-MM-DD) do funcionário selecionado no mês atual
  const lancamentosPorDiaFunc = useMemo(() => {
    const porDia: Record<string, LocalLancamentoHoras[]> = {};
    if (!dadosFuncAtual) return porDia;
    dadosFuncAtual.lancamentosMes.forEach(l => {
      if (!porDia[l.data]) porDia[l.data] = [];
      porDia[l.data].push(l);
    });
    return porDia;
  }, [dadosFuncAtual]);

  // Construção da grade do calendário
  const diasCalendario = useMemo(() => {
    const primeiroDiaSemana = new Date(anoRef, mesRef, 1).getDay(); // 0 (Dom) .. 6 (Sáb)
    const totalDiasMes = new Date(anoRef, mesRef + 1, 0).getDate();

    const celulas: Array<{ dia: number | null; dataIso: string | null }> = [];
    for (let i = 0; i < primeiroDiaSemana; i++) {
      celulas.push({ dia: null, dataIso: null });
    }
    for (let d = 1; d <= totalDiasMes; d++) {
      const dataIso = `${anoRef}-${String(mesRef + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
      celulas.push({ dia: d, dataIso });
    }
    while (celulas.length % 7 !== 0) {
      celulas.push({ dia: null, dataIso: null });
    }
    return celulas;
  }, [anoRef, mesRef]);

  const navegarMes = (direcao: -1 | 1) => {
    setDiaSelecionadoIso(null);
    if (direcao === -1) {
      if (mesRef === 0) {
        setMesRef(11);
        setAnoRef(a => a - 1);
      } else {
        setMesRef(m => m - 1);
      }
    } else {
      if (mesRef === 11) {
        setMesRef(0);
        setAnoRef(a => a + 1);
      } else {
        setMesRef(m => m + 1);
      }
    }
  };

  const irParaMesAtual = () => {
    setDiaSelecionadoIso(null);
    setAnoRef(hoje.getFullYear());
    setMesRef(hoje.getMonth());
  };

  const handleAdicionarFuncionario = async (e: React.FormEvent) => {
    e.preventDefault();
    const nomeLimpo = novoNome.trim().toUpperCase();
    const nascLimpo = novoNascimento.replace(/\D/g, '').slice(0, 6);

    if (!nomeLimpo) {
      notificar('Informe o nome do funcionário.', 'aviso');
      return;
    }

    if (nascLimpo && nascLimpo.length !== 6) {
      notificar('A data de nascimento deve ter 6 dígitos (DDMMAA).', 'aviso');
      return;
    }

    if (funcionarios.some(f => f.nome.toUpperCase() === nomeLimpo)) {
      notificar('Já existe um funcionário com este nome.', 'aviso');
      return;
    }

    if (nascLimpo && funcionarios.some(f => (f.data_nascimento || '') === nascLimpo)) {
      notificar('Já existe outro funcionário com essa data de nascimento.', 'aviso');
      return;
    }

    const novoRegistro: LocalFuncionarioHoras = {
      id: crypto.randomUUID(),
      unidade,
      nome: nomeLimpo,
      cargo: '',
      data_nascimento: nascLimpo,
      ativo: true,
      criado_em: new Date().toISOString(),
      sync_status: 'pending'
    };

    await dbLocal.funcionariosHoras.put(novoRegistro);
    setNovoNome('');
    setNovoNascimento('');
    setMostrarFormNovoFunc(false);
    await carregarDadosLocais();
    setFuncionarioSelecionadoId(novoRegistro.id);
    setAbaAtiva('calendario');
    notificar(`Funcionário ${nomeLimpo} adicionado!`, 'sucesso');

    await syncService.contarPendentes();
    void syncService.sincronizar();
  };

  const abrirModalEdicaoFuncionario = (func: LocalFuncionarioHoras) => {
    setFuncionarioEditando(func);
    setEditNome(func.nome);
    setEditNascimento((func.data_nascimento || '').replace(/\D/g, '').slice(0, 6));
    setEditEntradaSegSex(func.entrada_seg_sex || '');
    setEditEntradaSabado(func.entrada_sabado || '');
  };

  const handleSalvarEdicaoFuncionario = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!funcionarioEditando) return;

    const nomeLimpo = editNome.trim().toUpperCase();
    const nascLimpo = editNascimento.replace(/\D/g, '').slice(0, 6);

    if (!nomeLimpo) {
      notificar('O nome do funcionário é obrigatório.', 'aviso');
      return;
    }

    if (nascLimpo && nascLimpo.length !== 6) {
      notificar('A data de nascimento deve conter 6 dígitos (ex: 010120).', 'aviso');
      return;
    }

    if (
      funcionarios.some(
        f => f.id !== funcionarioEditando.id && f.nome.toUpperCase() === nomeLimpo
      )
    ) {
      notificar('Já existe outro funcionário com este nome.', 'aviso');
      return;
    }

    if (
      nascLimpo &&
      funcionarios.some(
        f => f.id !== funcionarioEditando.id && (f.data_nascimento || '') === nascLimpo
      )
    ) {
      notificar('Já existe outro funcionário usando este código de nascimento.', 'aviso');
      return;
    }

    await dbLocal.funcionariosHoras.update(funcionarioEditando.id, {
      nome: nomeLimpo,
      cargo: '',
      data_nascimento: nascLimpo,
      entrada_seg_sex: editEntradaSegSex.trim(),
      entrada_sabado: editEntradaSabado.trim(),
      sync_status: 'pending'
    });

    setFuncionarioEditando(null);
    await carregarDadosLocais();
    notificar(`Dados de ${nomeLimpo} atualizados!`, 'sucesso');

    await syncService.contarPendentes();
    void syncService.sincronizar();
  };

  const solicitarSenhaJornada = () => {
    setSenhaJornadaInput('');
    setErroSenhaJornada(null);
    setModalSenhaJornadaAberto(true);
  };

  const handleConfirmarSenhaJornada = (e: React.FormEvent) => {
    e.preventDefault();
    if (senhaJornadaInput.trim() === '100418') {
      setModalSenhaJornadaAberto(false);
      setSenhaJornadaInput('');
      setErroSenhaJornada(null);
      abrirModalConfigJornada();
    } else {
      setErroSenhaJornada('Senha incorreta. Tente novamente.');
      setSenhaJornadaInput('');
    }
  };

  const carregarCamposJornadaParaAlvo = (alvoId: string) => {
    const func = funcionarios.find(f => f.id === alvoId);
    const entSegSex = (func?.entrada_seg_sex || '').trim() || configJornada.entrada_seg_sex || '09:00';
    const cargaSegSex = func?.carga_seg_sex_min ?? configJornada.carga_seg_sex_min ?? 480;
    const almocoSegSex = func?.almoco_seg_sex_min ?? configJornada.almoco_seg_sex_min ?? 60;

    const entSabado = (func?.entrada_sabado || '').trim() || configJornada.entrada_sabado || '09:00';
    const cargaSabado = func?.carga_sabado_min ?? configJornada.carga_sabado_min ?? 300;
    const almocoSabado = func?.almoco_sabado_min ?? configJornada.almoco_sabado_min ?? 0;

    const tol = func?.tolerancia_min ?? configJornada.tolerancia_min ?? 5;

    setCfgEntradaSegSex(entSegSex);
    setCfgCargaSegSexH(String(Math.floor(cargaSegSex / 60)));
    setCfgCargaSegSexM(String(cargaSegSex % 60));
    setCfgAlmocoSegSexMin(String(almocoSegSex));

    setCfgEntradaSabado(entSabado);
    setCfgCargaSabadoH(String(Math.floor(cargaSabado / 60)));
    setCfgCargaSabadoM(String(cargaSabado % 60));
    setCfgAlmocoSabadoMin(String(almocoSabado));

    setCfgToleranciaMin(String(tol));
  };

  const abrirModalConfigJornada = () => {
    const alvoInicial =
      funcionarioSelecionadoId && funcionarios.some(f => f.id === funcionarioSelecionadoId)
        ? funcionarioSelecionadoId
        : funcionarios[0]?.id || 'PADRAO_UNIDADE';

    setCfgAlvoId(alvoInicial);
    carregarCamposJornadaParaAlvo(alvoInicial);
    setModalConfigAberto(true);
  };

  const handleSalvarConfigJornada = async (e: React.FormEvent) => {
    e.preventDefault();
    const cargaSegSexMin =
      Math.max(0, parseInt(cfgCargaSegSexH, 10) || 0) * 60 +
      Math.max(0, parseInt(cfgCargaSegSexM, 10) || 0);
    const almocoSegSexMin = Math.max(0, parseInt(cfgAlmocoSegSexMin, 10) || 0);

    const cargaSabadoMin =
      Math.max(0, parseInt(cfgCargaSabadoH, 10) || 0) * 60 +
      Math.max(0, parseInt(cfgCargaSabadoM, 10) || 0);
    const almocoSabadoMin = Math.max(0, parseInt(cfgAlmocoSabadoMin, 10) || 0);

    const toleranciaMin = Math.max(0, parseInt(cfgToleranciaMin, 10) || 0);

    if (cfgAlvoId === 'PADRAO_UNIDADE') {
      const novaCfg: LocalConfigJornada = {
        unidade,
        entrada_seg_sex: cfgEntradaSegSex || '09:00',
        carga_seg_sex_min: cargaSegSexMin,
        almoco_seg_sex_min: almocoSegSexMin,
        entrada_sabado: cfgEntradaSabado || '09:00',
        carga_sabado_min: cargaSabadoMin,
        almoco_sabado_min: almocoSabadoMin,
        tolerancia_min: toleranciaMin,
        atualizado_em: new Date().toISOString(),
        sync_status: 'pending'
      };

      await dbLocal.configJornada.put(novaCfg);
      setModalConfigAberto(false);
      await carregarDadosLocais();
      notificar(`Jornada padrão da unidade ${unidade} atualizada!`, 'sucesso');
    } else {
      const funcAlvo = funcionarios.find(f => f.id === cfgAlvoId);
      await dbLocal.funcionariosHoras.update(cfgAlvoId, {
        entrada_seg_sex: cfgEntradaSegSex || '09:00',
        carga_seg_sex_min: cargaSegSexMin,
        almoco_seg_sex_min: almocoSegSexMin,
        entrada_sabado: cfgEntradaSabado || '09:00',
        carga_sabado_min: cargaSabadoMin,
        almoco_sabado_min: almocoSabadoMin,
        tolerancia_min: toleranciaMin,
        sync_status: 'pending'
      });

      setModalConfigAberto(false);
      await carregarDadosLocais();
      notificar(
        `Jornada de ${funcAlvo ? funcAlvo.nome : 'funcionário'} atualizada!`,
        'sucesso'
      );
    }

    await syncService.contarPendentes();
    void syncService.sincronizar();
  };

  const handleConfirmarRemocaoFuncionario = async () => {
    if (!funcionarioParaRemover) return;
    const alvo = funcionarioParaRemover;

    await dbLocal.funcionariosHoras.update(alvo.id, {
      ativo: false,
      sync_status: 'pending'
    });

    setFuncionarioParaRemover(null);
    setDiaSelecionadoIso(null);
    await carregarDadosLocais();
    notificar(`Funcionário ${alvo.nome} removido.`, 'aviso');

    await syncService.contarPendentes();
    void syncService.sincronizar();
  };

  const aplicarAtalhoTempo = (h: number, m: number) => {
    setHorasInput(String(h));
    setMinutosInput(String(m));
  };

  const handleAdicionarLancamentoDia = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!funcionarioSelecionado || !diaSelecionadoIso) return;

    const h = Math.max(0, parseInt(horasInput, 10) || 0);
    const m = Math.max(0, parseInt(minutosInput, 10) || 0);
    const totalMinAbs = h * 60 + m;

    if (totalMinAbs <= 0) {
      notificar('Informe uma quantidade de horas ou minutos maior que zero.', 'aviso');
      return;
    }

    const minutosAssinados = tipoLancamento === 'POSITIVA' ? totalMinAbs : -totalMinAbs;

    const novoLanc: LocalLancamentoHoras = {
      id: crypto.randomUUID(),
      funcionario_id: funcionarioSelecionado.id,
      unidade,
      data: diaSelecionadoIso,
      tipo: tipoLancamento,
      minutos: minutosAssinados,
      observacao: obsInput.trim(),
      excluido: false,
      criado_em: new Date().toISOString(),
      sync_status: 'pending'
    };

    await dbLocal.lancamentosHoras.put(novoLanc);
    setObsInput('');
    await carregarDadosLocais();

    notificar(
      `${tipoLancamento === 'POSITIVA' ? 'Horas positivas' : 'Horas negativas'} (${formatarMinutosHoras(minutosAssinados)}) registradas!`,
      tipoLancamento === 'POSITIVA' ? 'sucesso' : 'retirada'
    );

    await syncService.contarPendentes();
    void syncService.sincronizar();
  };

  const handleExcluirLancamento = async (lancId: string) => {
    await dbLocal.lancamentosHoras.update(lancId, {
      excluido: true,
      sync_status: 'pending'
    });
    await carregarDadosLocais();
    notificar('Registro de horas removido.', 'aviso');

    await syncService.contarPendentes();
    void syncService.sincronizar();
  };

  const handleQuitarSaldoAcumulado = async () => {
    if (!funcionarioSelecionado || !dadosFuncAtual) return;
    const saldoAtual = dadosFuncAtual.saldoAcumuladoFinal;
    if (saldoAtual === 0) {
      setConfirmarQuitacao(false);
      return;
    }

    // Define a data do ajuste dentro do mês visualizado (hoje se for o mês atual, ou último dia do mês visualizado)
    const ultimoDiaMes = new Date(anoRef, mesRef + 1, 0).getDate();
    const dataAjuste = hojeIso.startsWith(prefixoMesAtual)
      ? hojeIso
      : `${prefixoMesAtual}-${String(ultimoDiaMes).padStart(2, '0')}`;

    const ajusteLanc: LocalLancamentoHoras = {
      id: crypto.randomUUID(),
      funcionario_id: funcionarioSelecionado.id,
      unidade,
      data: dataAjuste,
      tipo: 'AJUSTE',
      minutos: -saldoAtual,
      observacao: `Quitação / Baixa de saldo (${formatarMinutosHoras(saldoAtual)})`,
      excluido: false,
      criado_em: new Date().toISOString(),
      sync_status: 'pending'
    };

    await dbLocal.lancamentosHoras.put(ajusteLanc);
    setConfirmarQuitacao(false);
    await carregarDadosLocais();
    notificar(`Saldo de ${funcionarioSelecionado.nome} zerado/quitado!`, 'sucesso');

    await syncService.contarPendentes();
    void syncService.sincronizar();
  };

  const gerarRelatorioPdf = async (apenasSelecionado = false) => {
    const listaAlvo = apenasSelecionado && funcionarioSelecionado
      ? [funcionarioSelecionado]
      : funcionarios;

    if (listaAlvo.length === 0) {
      notificar('Cadastre ao menos um funcionário para gerar o relatório.', 'aviso');
      return;
    }

    const doc = new jsPDF();
    const nomeMesUpper = MESES_NOMES[mesRef].toUpperCase();

    try {
      doc.addImage('/logo-orc.png', 'PNG', 14, 10, 22, 22);
    } catch {
      // Prossegue sem imagem caso indisponível
    }

    doc.setFont('Helvetica', 'bold');
    doc.setFontSize(13);
    doc.setTextColor(15, 23, 42);
    doc.text(dadosUnidade.razao, 40, 17);

    doc.setFont('Helvetica', 'normal');
    doc.setFontSize(9);
    doc.setTextColor(80, 80, 80);
    doc.text(`UNIDADE ${unidade}  |  CNPJ: ${dadosUnidade.cnpj}  |  Emissão: ${new Date().toLocaleString('pt-BR')}`, 40, 23);

    doc.setDrawColor(220, 224, 230);
    doc.line(14, 35, 196, 35);

    doc.setFont('Helvetica', 'bold');
    doc.setFontSize(12);
    doc.setTextColor(15, 23, 42);
    const tituloRelatorio = apenasSelecionado && funcionarioSelecionado
      ? `EXTRATO INDIVIDUAL DE BANCO DE HORAS — ${nomeMesUpper} / ${anoRef}`
      : `RELATÓRIO GERAL DE BANCO DE HORAS — ${nomeMesUpper} / ${anoRef}`;
    doc.text(tituloRelatorio, 14, 43);

    // 1. Tabela Resumo Geral
    const linhasResumo = listaAlvo.map(f => {
      const r = resumoPorFuncionario[f.id];
      const saldoFinal = r.saldoAcumuladoFinal;
      const situacao =
        saldoFinal > 0
          ? 'POSITIVO'
          : saldoFinal < 0
          ? 'NEGATIVO'
          : 'ZERADO';

      return [
        f.nome,
        r.positivasMes > 0 ? `+${formatarMinutosHoras(r.positivasMes, false)}` : '00:00',
        r.negativasMes > 0 ? `-${formatarMinutosHoras(r.negativasMes, false)}` : '00:00',
        formatarMinutosHoras(r.saldoAnterior),
        formatarMinutosHoras(saldoFinal),
        situacao
      ];
    });

    autoTable(doc, {
      startY: 48,
      head: [[
        'FUNCIONÁRIO',
        'POSITIVAS',
        'NEGATIVAS',
        'MÊS ANTERIOR',
        'BANCO FINAL',
        'SITUAÇÃO'
      ]],
      body: linhasResumo,
      theme: 'grid',
      styles: { font: 'Helvetica', fontSize: 8.5, cellPadding: 2.5, valign: 'middle' },
      headStyles: { fillColor: [15, 23, 42], fontSize: 8, fontStyle: 'bold', halign: 'center' },
      columnStyles: {
        0: { cellWidth: 62, fontStyle: 'bold', halign: 'left' },
        1: { cellWidth: 24, halign: 'right' },
        2: { cellWidth: 24, halign: 'right' },
        3: { cellWidth: 26, halign: 'right' },
        4: { cellWidth: 24, halign: 'right', fontStyle: 'bold' },
        5: { cellWidth: 22, halign: 'center', fontStyle: 'bold' }
      },
      didParseCell: (data) => {
        if (data.section === 'head' && data.column.index === 0) {
          data.cell.styles.halign = 'left';
        }
        if (data.section === 'body') {
          const valorTexto = String(data.cell.raw || '');
          if (data.column.index === 1 && valorTexto !== '00:00') {
            data.cell.styles.textColor = [5, 150, 105];
          }
          if (data.column.index === 2 && valorTexto !== '00:00') {
            data.cell.styles.textColor = [225, 29, 72];
          }
          if (data.column.index === 4 || data.column.index === 5) {
            const saldoTxt = String(data.row.raw[4] || '');
            if (saldoTxt.startsWith('+')) {
              data.cell.styles.textColor = [5, 150, 105];
            } else if (saldoTxt.startsWith('-')) {
              data.cell.styles.textColor = [225, 29, 72];
            } else {
              data.cell.styles.textColor = [100, 116, 139];
            }
          }
        }
      }
    });

    let cursorY = (doc as any).lastAutoTable.finalY + 8;

    // 2. Detalhamento Diário Simplificado (Data · Tempo · Observação) para caber ao máximo em uma folha
    const funcionariosComRegistros = apenasSelecionado
      ? listaAlvo
      : listaAlvo.filter(f => resumoPorFuncionario[f.id].lancamentosMes.length > 0);

    if (funcionariosComRegistros.length > 0) {
      if (cursorY > 268) {
        doc.addPage();
        cursorY = 18;
      }

      doc.setFont('Helvetica', 'bold');
      doc.setFontSize(10);
      doc.setTextColor(15, 23, 42);
      doc.text('DETALHAMENTO DIÁRIO NO MÊS (DATA · TEMPO · OBSERVAÇÃO)', 14, cursorY);
      cursorY += 4;

      for (const f of funcionariosComRegistros) {
        const r = resumoPorFuncionario[f.id];

        if (cursorY > 272) {
          doc.addPage();
          cursorY = 18;
        }

        // Faixa compacta do funcionário
        doc.setFillColor(241, 245, 249);
        doc.rect(14, cursorY, 182, 5.5, 'F');
        doc.setFont('Helvetica', 'bold');
        doc.setFontSize(8.5);
        doc.setTextColor(15, 23, 42);
        doc.text(f.nome, 16, cursorY + 3.9);
        doc.text(
          `Banco Final: ${formatarMinutosHoras(r.saldoAcumuladoFinal)}`,
          194,
          cursorY + 3.9,
          { align: 'right' }
        );
        cursorY += 7;

        if (r.lancamentosMes.length === 0) {
          doc.setFont('Helvetica', 'italic');
          doc.setFontSize(8);
          doc.setTextColor(120, 120, 120);
          doc.text('Nenhuma ocorrência registrada neste mês.', 16, cursorY + 2);
          cursorY += 6;
          continue;
        }

        for (const l of r.lancamentosMes) {
          const obsTexto = (l.observacao || '-').trim();
          const obsQuebrado = doc.splitTextToSize(obsTexto, 134);
          const alturaLinha = Math.max(4.6, obsQuebrado.length * 3.8 + 1);

          if (cursorY + alturaLinha > 282) {
            doc.addPage();
            cursorY = 18;
          }

          doc.setFont('Helvetica', 'normal');
          doc.setFontSize(8);
          doc.setTextColor(71, 85, 105);
          doc.text(formatarDataPtBr(l.data), 16, cursorY + 3);

          const tempoFmt = formatarMinutosHoras(l.minutos);
          doc.setFont('Helvetica', 'bold');
          if (l.minutos > 0) {
            doc.setTextColor(5, 150, 105);
          } else if (l.minutos < 0) {
            doc.setTextColor(225, 29, 72);
          } else {
            doc.setTextColor(100, 116, 139);
          }
          doc.text(tempoFmt, 48, cursorY + 3, { align: 'right' });

          doc.setFont('Helvetica', 'normal');
          doc.setTextColor(30, 41, 59);
          doc.text(obsQuebrado, 54, cursorY + 3);

          doc.setDrawColor(235, 238, 242);
          doc.line(14, cursorY + alturaLinha, 196, cursorY + alturaLinha);
          cursorY += alturaLinha + 0.6;
        }

        cursorY += 2.5;
      }
    }

    if (apenasSelecionado && funcionarioSelecionado) {
      if (cursorY > 255) {
        doc.addPage();
        cursorY = 25;
      }
      doc.setDrawColor(160, 160, 160);
      doc.line(14, cursorY + 14, 95, cursorY + 14);
      doc.line(115, cursorY + 14, 196, cursorY + 14);
      doc.setFont('Helvetica', 'normal');
      doc.setFontSize(8);
      doc.setTextColor(90, 90, 90);
      doc.text(`Assinatura: ${funcionarioSelecionado.nome}`, 14, cursorY + 19);
      doc.text(`Responsável — Unidade ${unidade}`, 115, cursorY + 19);
    }

    const sufixoMes = `${String(mesRef + 1).padStart(2, '0')}_${anoRef}`;
    const nomeArquivo = apenasSelecionado && funcionarioSelecionado
      ? `Banco_Horas_${funcionarioSelecionado.nome.replace(/\s+/g, '_')}_${sufixoMes}.pdf`
      : `Relatorio_Banco_Horas_${unidade}_${sufixoMes}.pdf`;

    doc.save(nomeArquivo);
    notificar('Relatório de Banco de Horas gerado com sucesso!', 'sucesso');
  };

  if (!aberto) return null;

  const lancamentosDoDiaSelecionado = diaSelecionadoIso
    ? lancamentosPorDiaFunc[diaSelecionadoIso] || []
    : [];

  const pontoDoDiaSelecionado = useMemo(() => {
    if (!funcionarioSelecionado || !diaSelecionadoIso) return null;
    return (
      pontosUnidade.find(
        p => p.funcionario_id === funcionarioSelecionado.id && p.data === diaSelecionadoIso
      ) || null
    );
  }, [pontosUnidade, funcionarioSelecionado, diaSelecionadoIso]);

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.15 }}
      className="fixed inset-0 bg-slate-950/60 backdrop-blur-xs z-50 flex items-center justify-center p-3 sm:p-4 select-none"
    >
      <motion.div
        initial={{ scale: 0.97, opacity: 0, y: 10 }}
        animate={{ scale: 1, opacity: 1, y: 0 }}
        exit={{ scale: 0.97, opacity: 0, y: 10 }}
        transition={{ duration: 0.2, ease: 'easeOut' }}
        className="bg-white border border-slate-200 rounded-3xl w-[1440px] max-w-[96vw] h-[92vh] max-h-[900px] flex flex-col shadow-2xl overflow-hidden relative"
      >
        {/* CABEÇALHO SUPERIOR */}
        <div className="px-5 py-3.5 bg-slate-50/90 border-b border-slate-200 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-2xl bg-sky-500/10 border border-sky-500/20 text-sky-600 flex items-center justify-center shrink-0">
              <Clock className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h3 className="text-base lg:text-lg font-black text-slate-900 tracking-tight leading-tight truncate">
                Controle de Banco de Horas
              </h3>
              <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider truncate">
                Unidade {unidade} · Gestão Mensal de Horas
              </p>
            </div>
          </div>

          {/* SELETOR DE MÊS / ANO */}
          <div className="flex items-center gap-1.5 bg-white border border-slate-200/90 px-2 py-1 rounded-2xl shadow-2xs shrink-0">
            <button
              type="button"
              onClick={() => navegarMes(-1)}
              className="p-1.5 rounded-xl hover:bg-slate-100 text-slate-600 transition cursor-pointer"
              title="Mês anterior"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <div className="px-2.5 text-center min-w-[138px]">
              <span className="text-xs font-black uppercase tracking-wider text-slate-800">
                {MESES_NOMES[mesRef]} / {anoRef}
              </span>
            </div>
            <button
              type="button"
              onClick={() => navegarMes(1)}
              className="p-1.5 rounded-xl hover:bg-slate-100 text-slate-600 transition cursor-pointer"
              title="Próximo mês"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
            {(anoRef !== hoje.getFullYear() || mesRef !== hoje.getMonth()) && (
              <button
                type="button"
                onClick={irParaMesAtual}
                className="px-2 py-1 rounded-lg bg-sky-50 hover:bg-sky-100 text-sky-700 text-[10px] font-black uppercase tracking-wider transition cursor-pointer"
              >
                Hoje
              </button>
            )}
          </div>

          {/* ALTERNADOR DE VISÃO + BOTÃO PDF + FECHAR */}
          <div className="flex items-center gap-2 shrink-0">
            <div className="flex bg-slate-200/70 p-1 rounded-xl">
              <button
                type="button"
                onClick={() => setAbaAtiva('calendario')}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-extrabold transition cursor-pointer whitespace-nowrap ${
                  abaAtiva === 'calendario'
                    ? 'bg-white text-slate-900 shadow-2xs'
                    : 'text-slate-600 hover:text-slate-800'
                }`}
              >
                <CalendarIcon className="w-3.5 h-3.5 text-sky-600" />
                Calendário
              </button>
              <button
                type="button"
                onClick={() => {
                  setDiaSelecionadoIso(null);
                  setAbaAtiva('resumo');
                }}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-extrabold transition cursor-pointer whitespace-nowrap ${
                  abaAtiva === 'resumo'
                    ? 'bg-white text-slate-900 shadow-2xs'
                    : 'text-slate-600 hover:text-slate-800'
                }`}
              >
                <Users className="w-3.5 h-3.5 text-sky-600" />
                Resumo Geral ({funcionarios.length})
              </button>
            </div>

            <button
              type="button"
              onClick={solicitarSenhaJornada}
              className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-white hover:bg-slate-100 border border-slate-200 text-slate-700 text-xs font-extrabold transition cursor-pointer shadow-2xs whitespace-nowrap"
              title="Configurar carga horária, almoço e minutos de tolerância (Requer senha)"
            >
              <Lock className="w-3 h-3 text-slate-400" />
              <Settings className="w-3.5 h-3.5 text-sky-600" />
              Jornada
            </button>

            <button
              type="button"
              onClick={() => gerarRelatorioPdf(false)}
              className="flex items-center gap-2 px-3.5 py-2 rounded-xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-700 hover:to-teal-700 text-white text-xs font-black uppercase tracking-wider shadow-md shadow-emerald-600/20 transition cursor-pointer active:scale-95 whitespace-nowrap"
            >
              <FileText className="w-4 h-4" />
              Relatório do Mês (PDF)
            </button>

            <button
              type="button"
              onClick={onFechar}
              className="p-2 rounded-xl text-slate-400 hover:text-slate-700 hover:bg-slate-200/60 transition cursor-pointer"
              title="Fechar"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* CORPO PRINCIPAL */}
        <div className="flex flex-1 overflow-hidden">
          {/* COLUNA ESQUERDA: LISTA DE FUNCIONÁRIOS */}
          <div className="w-[260px] border-r border-slate-200 bg-slate-50/60 flex flex-col shrink-0">
            <div className="p-4 border-b border-slate-200">
              <div className="flex items-center justify-between mb-2.5">
                <span className="text-[11px] font-black uppercase tracking-widest text-slate-400">
                  Funcionários ({funcionarios.length})
                </span>
                <button
                  type="button"
                  onClick={() => setMostrarFormNovoFunc(v => !v)}
                  className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-[11px] font-extrabold transition cursor-pointer shadow-2xs"
                >
                  <UserPlus className="w-3.5 h-3.5" />
                  {mostrarFormNovoFunc ? 'Fechar' : 'Adicionar'}
                </button>
              </div>

              <AnimatePresence initial={false}>
                {mostrarFormNovoFunc && (
                  <motion.form
                    initial={{ height: 0, opacity: 0 }}
                    animate={{ height: 'auto', opacity: 1 }}
                    exit={{ height: 0, opacity: 0 }}
                    onSubmit={handleAdicionarFuncionario}
                    className="overflow-hidden space-y-2 pt-1"
                  >
                    <input
                      type="text"
                      value={novoNome}
                      onChange={e => setNovoNome(e.target.value)}
                      placeholder="Nome do funcionário *"
                      autoFocus
                      className="w-full px-3 py-2 border border-slate-300 rounded-xl bg-white text-xs font-bold text-slate-800 focus:outline-none focus:border-sky-500"
                    />
                    <div className="flex gap-2">
                      <input
                        type="text"
                        inputMode="numeric"
                        maxLength={6}
                        value={novoNascimento}
                        onChange={e => setNovoNascimento(e.target.value.replace(/\D/g, '').slice(0, 6))}
                        placeholder="Nasc. DDMMAA (6 díg.)"
                        className="flex-1 px-3 py-2 border border-slate-300 rounded-xl bg-white text-xs font-semibold text-slate-700 focus:outline-none focus:border-sky-500"
                      />
                      <button
                        type="submit"
                        className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black uppercase cursor-pointer transition"
                      >
                        Salvar
                      </button>
                    </div>
                  </motion.form>
                )}
              </AnimatePresence>
            </div>

            <div className="flex-1 overflow-y-auto p-3 space-y-2">
              {funcionarios.length === 0 ? (
                <div className="h-full flex flex-col items-center justify-center text-center px-4 py-8">
                  <div className="w-12 h-12 rounded-2xl bg-slate-200/70 text-slate-400 flex items-center justify-center mb-3">
                    <Users className="w-6 h-6" />
                  </div>
                  <p className="text-xs font-bold text-slate-600 mb-1">
                    Nenhum funcionário cadastrado
                  </p>
                  <p className="text-[11px] text-slate-400 leading-relaxed mb-4">
                    Clique em <strong>Adicionar</strong> acima para cadastrar a equipe da unidade {unidade}.
                  </p>
                  {!mostrarFormNovoFunc && (
                    <button
                      type="button"
                      onClick={() => setMostrarFormNovoFunc(true)}
                      className="px-4 py-2 rounded-xl bg-sky-600 hover:bg-sky-700 text-white text-xs font-black uppercase tracking-wider cursor-pointer transition shadow-sm"
                    >
                      + Novo Funcionário
                    </button>
                  )}
                </div>
              ) : (
                funcionarios.map(f => {
                  const r = resumoPorFuncionario[f.id];
                  const saldoFinal = r?.saldoAcumuladoFinal || 0;
                  const selecionado = f.id === funcionarioSelecionadoId && abaAtiva === 'calendario';

                  const badgeClass =
                    saldoFinal > 0
                      ? 'bg-emerald-500/15 text-emerald-700 border-emerald-500/30'
                      : saldoFinal < 0
                      ? 'bg-rose-500/15 text-rose-700 border-rose-500/30'
                      : 'bg-slate-200/70 text-slate-600 border-slate-300/60';

                  return (
                    <div
                      key={f.id}
                      onClick={() => {
                        setFuncionarioSelecionadoId(f.id);
                        setAbaAtiva('calendario');
                      }}
                      className={`group flex items-center justify-between p-3 rounded-2xl border transition-all cursor-pointer ${
                        selecionado
                          ? 'bg-white border-sky-500 ring-2 ring-sky-500/15 shadow-sm'
                          : 'bg-white/80 border-slate-200/90 hover:bg-white hover:border-slate-300'
                      }`}
                    >
                      <div className="min-w-0 pr-2">
                        <div className="font-black text-xs text-slate-900 truncate">
                          {f.nome}
                        </div>
                        <div className="text-[10px] font-medium text-slate-400 mt-0.5">
                          Mês: {formatarMinutosHoras(r?.saldoMes || 0)}
                        </div>
                      </div>

                      <div className="flex items-center gap-1 shrink-0">
                        <span
                          className={`px-2 py-0.5 rounded-lg border text-[11px] font-black ${badgeClass}`}
                          title="Saldo acumulado no Banco de Horas"
                        >
                          {formatarMinutosHoras(saldoFinal)}
                        </span>
                        <button
                          type="button"
                          onClick={e => {
                            e.stopPropagation();
                            abrirModalEdicaoFuncionario(f);
                          }}
                          title={`Editar dados de ${f.nome}`}
                          className="p-1.5 rounded-lg text-slate-400 hover:text-sky-600 hover:bg-sky-50 transition cursor-pointer"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={e => {
                            e.stopPropagation();
                            setFuncionarioParaRemover(f);
                          }}
                          title={`Remover ${f.nome}`}
                          className="p-1.5 rounded-lg text-slate-300 hover:text-rose-600 hover:bg-rose-50 opacity-0 group-hover:opacity-100 transition cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>

          {/* ÁREA DIREITA: CALENDÁRIO OU RESUMO GERAL */}
          <div className="flex-1 flex flex-col overflow-hidden bg-white">
            {abaAtiva === 'resumo' ? (
              /* ABA DE VISÃO GERAL CONSOLIDADA DE TODOS OS FUNCIONÁRIOS */
              <div className="flex-1 flex flex-col p-6 overflow-hidden">
                <div className="flex items-center justify-between mb-4">
                  <div>
                    <h4 className="text-base font-black text-slate-900">
                      Quadro Geral do Banco de Horas — {MESES_NOMES[mesRef]} / {anoRef}
                    </h4>
                    <p className="text-xs text-slate-500 font-medium">
                      Resumo consolidado de todos os colaboradores da unidade {unidade}. Clique em um funcionário para abrir o calendário dele.
                    </p>
                  </div>
                </div>

                <div className="flex-1 overflow-y-auto border border-slate-200 rounded-2xl bg-slate-50/50">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead className="bg-slate-100 text-slate-600 sticky top-0 uppercase font-black text-[10px] tracking-wider z-10">
                      <tr>
                        <th className="p-3.5 border-b border-slate-200">Funcionário</th>
                        <th className="p-3.5 border-b border-slate-200 text-center">Dias no Mês</th>
                        <th className="p-3.5 border-b border-slate-200 text-right">Positivas (Mês)</th>
                        <th className="p-3.5 border-b border-slate-200 text-right">Negativas (Mês)</th>
                        <th className="p-3.5 border-b border-slate-200 text-right">Saldo do Mês</th>
                        <th className="p-3.5 border-b border-slate-200 text-right">Saldo Anterior</th>
                        <th className="p-3.5 border-b border-slate-200 text-right">Banco Final</th>
                        <th className="p-3.5 border-b border-slate-200 text-center">Situação</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 bg-white">
                      {funcionarios.length === 0 ? (
                        <tr>
                          <td colSpan={8} className="p-10 text-center text-slate-400 font-semibold">
                            Nenhum funcionário cadastrado nesta unidade.
                          </td>
                        </tr>
                      ) : (
                        funcionarios.map(f => {
                          const r = resumoPorFuncionario[f.id];
                          const saldoFinal = r.saldoAcumuladoFinal;
                          return (
                            <tr
                              key={f.id}
                              onClick={() => {
                                setFuncionarioSelecionadoId(f.id);
                                setAbaAtiva('calendario');
                              }}
                              className="hover:bg-sky-50/50 transition cursor-pointer"
                            >
                              <td className="p-3.5">
                                <div className="font-black text-slate-900">{f.nome}</div>
                              </td>
                              <td className="p-3.5 text-center font-bold text-slate-600">
                                {r.diasComRegistroMes}
                              </td>
                              <td className="p-3.5 text-right font-black text-emerald-600">
                                {r.positivasMes > 0 ? `+${formatarMinutosHoras(r.positivasMes, false)}` : '00:00'}
                              </td>
                              <td className="p-3.5 text-right font-black text-rose-600">
                                {r.negativasMes > 0 ? `-${formatarMinutosHoras(r.negativasMes, false)}` : '00:00'}
                              </td>
                              <td
                                className={`p-3.5 text-right font-black ${
                                  r.saldoMes > 0
                                    ? 'text-emerald-600'
                                    : r.saldoMes < 0
                                    ? 'text-rose-600'
                                    : 'text-slate-500'
                                }`}
                              >
                                {formatarMinutosHoras(r.saldoMes)}
                              </td>
                              <td className="p-3.5 text-right font-bold text-slate-600">
                                {formatarMinutosHoras(r.saldoAnterior)}
                              </td>
                              <td
                                className={`p-3.5 text-right font-black text-sm ${
                                  saldoFinal > 0
                                    ? 'text-emerald-700'
                                    : saldoFinal < 0
                                    ? 'text-rose-700'
                                    : 'text-slate-600'
                                }`}
                              >
                                {formatarMinutosHoras(saldoFinal)}
                              </td>
                              <td className="p-3.5 text-center">
                                {saldoFinal > 0 ? (
                                  <span className="px-2.5 py-1 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-700 text-[10px] font-black">
                                    POSITIVAS A HAVER
                                  </span>
                                ) : saldoFinal < 0 ? (
                                  <span className="px-2.5 py-1 rounded-lg bg-rose-50 border border-rose-200 text-rose-700 text-[10px] font-black">
                                    DEVENDO HORAS
                                  </span>
                                ) : (
                                  <span className="px-2.5 py-1 rounded-lg bg-slate-100 border border-slate-200 text-slate-600 text-[10px] font-black">
                                    EM DIA
                                  </span>
                                )}
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            ) : !funcionarioSelecionado || !dadosFuncAtual ? (
              <div className="flex-1 flex flex-col items-center justify-center text-center p-8">
                <CalendarIcon className="w-12 h-12 text-slate-300 mb-3" />
                <h4 className="text-base font-black text-slate-700 mb-1">
                  Selecione ou cadastre um funcionário
                </h4>
                <p className="text-xs text-slate-400 max-w-sm">
                  Adicione um funcionário na barra à esquerda para registrar horas positivas e negativas diretamente nos dias do calendário.
                </p>
              </div>
            ) : (
              /* VISÃO DE CALENDÁRIO DO FUNCIONÁRIO SELECIONADO */
              <div className="flex-1 flex overflow-hidden">
                <div className="flex-1 flex flex-col p-5 overflow-y-auto">
                  {/* BARRA DE INDICADORES DO FUNCIONÁRIO */}
                  <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                    <div className="flex items-center gap-2.5">
                      <h4 className="text-base font-black text-slate-900 tracking-tight">
                        {funcionarioSelecionado.nome}
                      </h4>
                      <button
                        type="button"
                        onClick={() => abrirModalEdicaoFuncionario(funcionarioSelecionado)}
                        className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-sky-50 border border-slate-200 hover:border-sky-300 text-[10px] font-bold text-slate-600 hover:text-sky-700 transition cursor-pointer"
                        title="Editar nome e data de nascimento do funcionário"
                      >
                        <Pencil className="w-3 h-3" />
                        Editar
                      </button>
                    </div>

                    <div className="flex items-center gap-2">
                      {dadosFuncAtual.saldoAcumuladoFinal !== 0 && (
                        <button
                          type="button"
                          onClick={() => setConfirmarQuitacao(true)}
                          className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-amber-50 hover:bg-amber-100 border border-amber-200 text-amber-800 text-[11px] font-black transition cursor-pointer"
                          title="Dar baixa / zerar o saldo acumulado após pagamento ou compensação"
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                          Quitar / Zerar Banco
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => gerarRelatorioPdf(true)}
                        className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-[11px] font-extrabold transition cursor-pointer"
                        title="Baixar folha individual deste funcionário para conferência/assinatura"
                      >
                        <FileText className="w-3.5 h-3.5 text-sky-600" />
                        Extrato Individual PDF
                      </button>
                    </div>
                  </div>

                  {/* 4 CARDS DE MÉTRICAS */}
                  <div className="grid grid-cols-4 gap-3 mb-4 shrink-0">
                    <div className="p-3 rounded-2xl bg-emerald-50/70 border border-emerald-200/80">
                      <span className="text-[10px] font-black uppercase tracking-wider text-emerald-700/80 block">
                        Positivas ({MESES_NOMES[mesRef].slice(0, 3)})
                      </span>
                      <span className="text-lg font-black text-emerald-700">
                        +{formatarMinutosHoras(dadosFuncAtual.positivasMes, false)}
                      </span>
                    </div>

                    <div className="p-3 rounded-2xl bg-rose-50/70 border border-rose-200/80">
                      <span className="text-[10px] font-black uppercase tracking-wider text-rose-700/80 block">
                        Negativas ({MESES_NOMES[mesRef].slice(0, 3)})
                      </span>
                      <span className="text-lg font-black text-rose-700">
                        -{formatarMinutosHoras(dadosFuncAtual.negativasMes, false)}
                      </span>
                    </div>

                    <div className="p-3 rounded-2xl bg-slate-50 border border-slate-200">
                      <span className="text-[10px] font-black uppercase tracking-wider text-slate-400 block">
                        Saldo do Mês
                      </span>
                      <span
                        className={`text-lg font-black ${
                          dadosFuncAtual.saldoMes > 0
                            ? 'text-emerald-600'
                            : dadosFuncAtual.saldoMes < 0
                            ? 'text-rose-600'
                            : 'text-slate-700'
                        }`}
                      >
                        {formatarMinutosHoras(dadosFuncAtual.saldoMes)}
                      </span>
                    </div>

                    <div
                      className={`p-3 rounded-2xl border ${
                        dadosFuncAtual.saldoAcumuladoFinal > 0
                          ? 'bg-emerald-600 text-white border-emerald-700 shadow-sm'
                          : dadosFuncAtual.saldoAcumuladoFinal < 0
                          ? 'bg-rose-600 text-white border-rose-700 shadow-sm'
                          : 'bg-slate-800 text-white border-slate-900'
                      }`}
                    >
                      <span className="text-[10px] font-black uppercase tracking-wider opacity-85 block truncate">
                        Banco Acumulado
                      </span>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-lg font-black">
                          {formatarMinutosHoras(dadosFuncAtual.saldoAcumuladoFinal)}
                        </span>
                        <span className="text-[9px] font-black uppercase tracking-wider bg-white/20 px-1.5 py-0.5 rounded shrink-0">
                          {dadosFuncAtual.saldoAcumuladoFinal > 0
                            ? 'A HAVER'
                            : dadosFuncAtual.saldoAcumuladoFinal < 0
                            ? 'DEVENDO'
                            : 'ZERADO'}
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* GRADE DO CALENDÁRIO */}
                  <div className="flex-1 flex flex-col border border-slate-200 rounded-2xl overflow-hidden bg-slate-50/40 min-h-0">
                    <div className="grid grid-cols-7 bg-slate-100 border-b border-slate-200">
                      {DIAS_SEMANA.map(diaSem => (
                        <div
                          key={diaSem}
                          className="py-2 text-center text-[10px] font-black uppercase tracking-widest text-slate-500"
                        >
                          {diaSem}
                        </div>
                      ))}
                    </div>

                    <div className="flex-1 grid grid-cols-7 auto-rows-fr divide-x divide-y divide-slate-200/80">
                      {diasCalendario.map((cel, idx) => {
                        if (!cel.dia || !cel.dataIso) {
                          return <div key={`vazio-${idx}`} className="bg-slate-100/40" />;
                        }

                        const registrosDia = lancamentosPorDiaFunc[cel.dataIso] || [];
                        const isHoje = cel.dataIso === hojeIso;
                        const isSelecionado = cel.dataIso === diaSelecionadoIso;

                        const totalPosDia = registrosDia
                          .filter(r => r.minutos > 0)
                          .reduce((acc, r) => acc + Number(r.minutos), 0);
                        const totalNegDia = registrosDia
                          .filter(r => r.minutos < 0)
                          .reduce((acc, r) => acc + Math.abs(Number(r.minutos)), 0);
                        const observacoesDia = registrosDia
                          .map(r => (r.observacao || '').trim())
                          .filter(Boolean);
                        const temObs = observacoesDia.length > 0;

                        return (
                          <button
                            key={cel.dataIso}
                            type="button"
                            onClick={() => {
                              setDiaSelecionadoIso(cel.dataIso);
                              setObsInput('');
                            }}
                            className={`p-2 flex flex-col items-start justify-between text-left transition cursor-pointer relative group min-h-[68px] ${
                              isSelecionado
                                ? 'bg-sky-50/90 ring-2 ring-inset ring-sky-500 z-10'
                                : 'bg-white hover:bg-sky-50/40'
                            }`}
                          >
                            <div className="w-full flex items-center justify-between gap-1">
                              <span
                                className={`w-6 h-6 rounded-lg flex items-center justify-center text-xs font-black ${
                                  isHoje
                                    ? 'bg-sky-600 text-white shadow-2xs'
                                    : isSelecionado
                                    ? 'text-sky-700'
                                    : 'text-slate-700'
                                }`}
                              >
                                {cel.dia}
                              </span>

                              {temObs ? (
                                <span
                                  title={observacoesDia.join(' | ')}
                                  className="w-4 h-4 rounded-full bg-amber-100 border border-amber-300 text-amber-700 text-[9px] font-black flex items-center justify-center shrink-0"
                                >
                                  ?
                                </span>
                              ) : registrosDia.length === 0 ? (
                                <span className="opacity-0 group-hover:opacity-100 text-[10px] font-bold text-sky-600 transition">
                                  + Lançar
                                </span>
                              ) : null}
                            </div>

                            {/* Tags centralizadas e em destaque das horas positivas e negativas do dia */}
                            {registrosDia.length > 0 && (
                              <div className="flex-1 w-full flex flex-wrap items-center justify-center content-center gap-1.5 py-1">
                                {totalPosDia > 0 && (
                                  <span className="px-2.5 py-1 rounded-lg bg-emerald-100 border border-emerald-300/80 text-emerald-800 text-xs font-black tracking-tight shadow-2xs">
                                    +{formatarMinutosHoras(totalPosDia, false)}
                                  </span>
                                )}
                                {totalNegDia > 0 && (
                                  <span className="px-2.5 py-1 rounded-lg bg-rose-100 border border-rose-300/80 text-rose-800 text-xs font-black tracking-tight shadow-2xs">
                                    -{formatarMinutosHoras(totalNegDia, false)}
                                  </span>
                                )}
                              </div>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>

                {/* PAINEL LATERAL DIREITO FIXO DE LANÇAMENTO DO DIA SELECIONADO */}
                <div className="w-[300px] border-l border-slate-200 bg-slate-50/80 flex flex-col shrink-0 overflow-hidden">
                  {!diaSelecionadoIso ? (
                    <div className="flex-1 flex flex-col items-center justify-center text-center p-6">
                      <div className="w-12 h-12 rounded-2xl bg-sky-50 border border-sky-200/70 text-sky-600 flex items-center justify-center mb-3">
                        <CalendarIcon className="w-6 h-6" />
                      </div>
                      <h5 className="text-sm font-black text-slate-800 mb-1">
                        Selecione um dia
                      </h5>
                      <p className="text-xs text-slate-500 leading-relaxed">
                        Clique em qualquer dia no calendário ao lado para lançar horas positivas ou negativas.
                      </p>
                    </div>
                  ) : (
                    <div className="w-full flex flex-col h-full p-4">
                      <div className="flex items-center justify-between pb-3 mb-3 border-b border-slate-200">
                        <div>
                          <span className="text-[10px] font-black uppercase tracking-wider text-sky-600 block">
                            Dia Selecionado
                          </span>
                          <h5 className="text-base font-black text-slate-900">
                            {formatarDataPtBr(diaSelecionadoIso)}
                          </h5>
                        </div>
                        <span className="px-2 py-0.5 rounded-lg bg-sky-100/80 text-sky-700 text-[10px] font-black uppercase">
                          Edição
                        </span>
                      </div>

                      <form onSubmit={handleAdicionarLancamentoDia} className="space-y-3 mb-4">
                        {/* SELETOR DESLIZANTE POSITIVA / NEGATIVA */}
                        <div className="relative grid grid-cols-2 p-1 rounded-2xl bg-slate-200/70 border border-slate-200/90 shadow-inner">
                          <button
                            type="button"
                            onClick={() => setTipoLancamento('POSITIVA')}
                            className={`relative z-10 py-2.5 px-3 rounded-xl text-xs font-black flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                              tipoLancamento === 'POSITIVA'
                                ? 'text-white'
                                : 'text-slate-600 hover:text-slate-900'
                            }`}
                          >
                            {tipoLancamento === 'POSITIVA' && (
                              <motion.div
                                layoutId="bancoHorasTipoPill"
                                transition={{ type: 'spring', stiffness: 450, damping: 32 }}
                                className="absolute inset-0 rounded-xl bg-emerald-600 shadow-md shadow-emerald-600/25 -z-10"
                              />
                            )}
                            <Plus className="w-3.5 h-3.5 shrink-0" />
                            <span>Positivas</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => setTipoLancamento('NEGATIVA')}
                            className={`relative z-10 py-2.5 px-3 rounded-xl text-xs font-black flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                              tipoLancamento === 'NEGATIVA'
                                ? 'text-white'
                                : 'text-slate-600 hover:text-slate-900'
                            }`}
                          >
                            {tipoLancamento === 'NEGATIVA' && (
                              <motion.div
                                layoutId="bancoHorasTipoPill"
                                transition={{ type: 'spring', stiffness: 450, damping: 32 }}
                                className="absolute inset-0 rounded-xl bg-rose-600 shadow-md shadow-rose-600/25 -z-10"
                              />
                            )}
                            <Minus className="w-3.5 h-3.5 shrink-0" />
                            <span>Negativas</span>
                          </button>
                        </div>

                        {/* ATALHOS RÁPIDOS DE TEMPO */}
                        <div>
                          <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block mb-1.5">
                            Atalhos Rápidos
                          </span>
                          <div className="grid grid-cols-5 gap-1.5">
                            {[
                              { label: '15m', h: 0, m: 15 },
                              { label: '30m', h: 0, m: 30 },
                              { label: '1h', h: 1, m: 0 },
                              { label: '1h30', h: 1, m: 30 },
                              { label: '2h', h: 2, m: 0 }
                            ].map(at => (
                              <button
                                key={at.label}
                                type="button"
                                onClick={() => aplicarAtalhoTempo(at.h, at.m)}
                                className="py-1.5 rounded-lg bg-white hover:bg-sky-50 border border-slate-200 text-[11px] font-extrabold text-slate-700 transition cursor-pointer"
                              >
                                {at.label}
                              </button>
                            ))}
                          </div>
                        </div>

                        {/* INPUTS DE HORAS E MINUTOS */}
                        <div className="grid grid-cols-2 gap-2.5">
                          <div>
                            <label className="text-[10px] font-bold uppercase tracking-wider text-slate-500 block mb-1">
                              Horas
                            </label>
                            <input
                              type="number"
                              min={0}
                              value={horasInput}
                              onChange={e => setHorasInput(e.target.value)}
                              className="w-full px-3 py-2 border border-slate-300 rounded-xl bg-white text-sm font-black text-center text-slate-800 focus:outline-none focus:border-sky-500"
                            />
                          </div>
                          <div>
                            <label className="text-[10px] font-bold uppercase tracking-wider text-slate-500 block mb-1">
                              Minutos
                            </label>
                            <input
                              type="number"
                              min={0}
                              max={59}
                              value={minutosInput}
                              onChange={e => setMinutosInput(e.target.value)}
                              className="w-full px-3 py-2 border border-slate-300 rounded-xl bg-white text-sm font-black text-center text-slate-800 focus:outline-none focus:border-sky-500"
                            />
                          </div>
                        </div>

                        <div>
                          <label className="text-[10px] font-bold uppercase tracking-wider text-slate-500 block mb-1">
                            Motivo / Observação (opcional)
                          </label>
                          <input
                            type="text"
                            value={obsInput}
                            onChange={e => setObsInput(e.target.value)}
                            placeholder={
                              tipoLancamento === 'POSITIVA'
                                ? 'Ex: Hora extra após expediente...'
                                : 'Ex: Atraso ou saída antecipada...'
                            }
                            className="w-full px-3 py-2 border border-slate-300 rounded-xl bg-white text-xs font-semibold text-slate-800 focus:outline-none focus:border-sky-500"
                          />
                        </div>

                        <button
                          type="submit"
                          className={`w-full py-2.5 rounded-xl text-white font-black text-xs uppercase tracking-wider shadow-sm transition cursor-pointer active:scale-95 ${
                            tipoLancamento === 'POSITIVA'
                              ? 'bg-emerald-600 hover:bg-emerald-700'
                              : 'bg-rose-600 hover:bg-rose-700'
                          }`}
                        >
                          Registrar {tipoLancamento === 'POSITIVA' ? 'Horas Positivas' : 'Horas Negativas'}
                        </button>
                      </form>

                      {/* LISTA DOS LANÇAMENTOS JÁ REGISTRADOS NESTE DIA */}
                      <div className="flex-1 flex flex-col overflow-hidden border-t border-slate-200 pt-3">
                        {pontoDoDiaSelecionado && (
                          <div className="mb-2.5 p-2.5 rounded-xl bg-sky-50/70 border border-sky-200/80 text-[11px]">
                            <div className="font-black text-sky-800 uppercase text-[9px] tracking-wider mb-1">
                              Batidas de Ponto deste Dia
                            </div>
                            <div className="grid grid-cols-2 gap-1 text-slate-700 font-bold">
                              <span>Entrada: {pontoDoDiaSelecionado.entrada || '--:--'}</span>
                              <span>Saída: {pontoDoDiaSelecionado.saida || '--:--'}</span>
                              <span>Saí. Alm: {pontoDoDiaSelecionado.saida_almoco || '--:--'}</span>
                              <span>Vol. Alm: {pontoDoDiaSelecionado.volta_almoco || '--:--'}</span>
                            </div>
                          </div>
                        )}
                        <span className="text-[10px] font-black uppercase tracking-wider text-slate-400 mb-2">
                          Registros deste dia ({lancamentosDoDiaSelecionado.length})
                        </span>
                        <div className="flex-1 overflow-y-auto space-y-2 pr-1">
                          {lancamentosDoDiaSelecionado.length === 0 ? (
                            <p className="text-xs text-slate-400 italic py-4 text-center">
                              Nenhuma hora lançada neste dia.
                            </p>
                          ) : (
                            lancamentosDoDiaSelecionado.map(item => (
                              <div
                                key={item.id}
                                className="p-2.5 rounded-xl bg-white border border-slate-200 flex items-center justify-between gap-2 shadow-2xs"
                              >
                                <div className="min-w-0">
                                  <div className="flex items-center gap-1.5">
                                    <span
                                      className={`text-xs font-black ${
                                        item.minutos > 0
                                          ? 'text-emerald-600'
                                          : 'text-rose-600'
                                      }`}
                                    >
                                      {formatarMinutosHoras(item.minutos)}
                                    </span>
                                    <span className="text-[10px] font-bold uppercase text-slate-400">
                                      {item.tipo === 'AJUSTE' ? 'Quitação' : item.tipo}
                                    </span>
                                  </div>
                                  {item.observacao && (
                                    <p className="text-[11px] text-slate-500 truncate mt-0.5">
                                      {item.observacao}
                                    </p>
                                  )}
                                </div>
                                <button
                                  type="button"
                                  onClick={() => handleExcluirLancamento(item.id)}
                                  className="p-1.5 rounded-lg text-rose-500 hover:bg-rose-50 transition cursor-pointer shrink-0"
                                  title="Excluir lançamento"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            ))
                          )}
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>

        {/* MODAL INTERNO DE CONFIRMAÇÃO DE REMOÇÃO DE FUNCIONÁRIO */}
        <AnimatePresence>
          {funcionarioParaRemover && (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="absolute inset-0 bg-slate-950/50 backdrop-blur-xs z-30 flex items-center justify-center p-4"
            >
              <div className="bg-white border border-slate-200 p-6 rounded-3xl w-[380px] text-center shadow-2xl">
                <div className="w-12 h-12 rounded-2xl bg-rose-50 text-rose-600 mx-auto flex items-center justify-center mb-3">
                  <AlertCircle className="w-6 h-6" />
                </div>
                <h4 className="text-lg font-black text-slate-900 mb-1">
                  Remover Funcionário?
                </h4>
                <p className="text-xs text-slate-500 font-medium mb-5 leading-relaxed">
                  Deseja remover <strong>{funcionarioParaRemover.nome}</strong> da lista ativa do Banco de Horas da unidade {unidade}?
                </p>
                <div className="flex gap-2.5">
                  <button
                    type="button"
                    onClick={() => setFuncionarioParaRemover(null)}
                    className="flex-1 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-extrabold text-xs uppercase cursor-pointer transition"
                  >
                    Cancelar
                  </button>
                  <button
                    type="button"
                    onClick={handleConfirmarRemocaoFuncionario}
                    className="flex-1 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-extrabold text-xs uppercase cursor-pointer transition shadow-sm"
                  >
                    Sim, Remover
                  </button>
                </div>
              </div>
            </motion.div>
          )}

          {/* MODAL INTERNO DE QUITAÇÃO / ZERAR SALDO */}
          {confirmarQuitacao && funcionarioSelecionado && dadosFuncAtual && (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="absolute inset-0 bg-slate-950/50 backdrop-blur-xs z-30 flex items-center justify-center p-4"
            >
              <div className="bg-white border border-slate-200 p-6 rounded-3xl w-[400px] text-center shadow-2xl">
                <div className="w-12 h-12 rounded-2xl bg-emerald-50 text-emerald-600 mx-auto flex items-center justify-center mb-3">
                  <CheckCircle2 className="w-6 h-6" />
                </div>
                <h4 className="text-lg font-black text-slate-900 mb-1">
                  Quitar / Zerar Saldo Acumulado
                </h4>
                <p className="text-xs text-slate-500 font-medium mb-5 leading-relaxed">
                  Será registrado um ajuste de compensação para zerar o saldo atual de{' '}
                  <strong>{formatarMinutosHoras(dadosFuncAtual.saldoAcumuladoFinal)}</strong> de{' '}
                  <strong>{funcionarioSelecionado.nome}</strong>, mantendo todo o histórico preservado.
                </p>
                <div className="flex gap-2.5">
                  <button
                    type="button"
                    onClick={() => setConfirmarQuitacao(false)}
                    className="flex-1 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-extrabold text-xs uppercase cursor-pointer transition"
                  >
                    Cancelar
                  </button>
                  <button
                    type="button"
                    onClick={handleQuitarSaldoAcumulado}
                    className="flex-1 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold text-xs uppercase cursor-pointer transition shadow-sm"
                  >
                    Confirmar Baixa
                  </button>
                </div>
              </div>
            </motion.div>
          )}

          {/* MODAL INTERNO DE EDIÇÃO DE FUNCIONÁRIO (NOME + DATA DE NASCIMENTO + TURNO OPCIONAL) */}
          {funcionarioEditando && (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="absolute inset-0 bg-slate-950/50 backdrop-blur-xs z-30 flex items-center justify-center p-4"
            >
              <form
                onSubmit={handleSalvarEdicaoFuncionario}
                className="bg-white border border-slate-200 p-6 rounded-3xl w-[420px] shadow-2xl space-y-4"
              >
                <div className="flex items-center justify-between border-b border-slate-200 pb-3">
                  <div className="flex items-center gap-2.5">
                    <div className="w-9 h-9 rounded-xl bg-sky-50 text-sky-600 flex items-center justify-center">
                      <Pencil className="w-4 h-4" />
                    </div>
                    <div>
                      <h4 className="text-base font-black text-slate-900">
                        Editar Funcionário
                      </h4>
                      <p className="text-[10px] font-bold text-slate-400 uppercase">
                        Dados de Cadastro e Ponto
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setFuncionarioEditando(null)}
                    className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                <div>
                  <label className="text-[10px] font-black uppercase tracking-wider text-slate-500 block mb-1">
                    Nome do Funcionário *
                  </label>
                  <input
                    type="text"
                    value={editNome}
                    onChange={e => setEditNome(e.target.value)}
                    required
                    className="w-full px-3.5 py-2.5 border border-slate-300 rounded-xl bg-slate-50 text-xs font-bold text-slate-800 focus:outline-none focus:border-sky-500"
                  />
                </div>

                <div>
                  <label className="text-[10px] font-black uppercase tracking-wider text-slate-500 block mb-1.5">
                    Data de Nascimento — 6 Dígitos (DDMMAA) *
                  </label>
                  <input
                    type="text"
                    inputMode="numeric"
                    maxLength={6}
                    value={editNascimento}
                    onChange={e => setEditNascimento(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    placeholder="Ex: 010120 (para 01/01/2000)"
                    className="w-full px-3.5 py-2.5 border border-slate-300 rounded-xl bg-slate-50 text-sm font-black tracking-widest text-slate-800 focus:outline-none focus:border-sky-500"
                  />
                  <p className="text-[10px] text-slate-400 font-medium mt-1.5">
                    Este código de 6 dígitos será digitado pelo funcionário no Registro de Ponto.
                  </p>
                </div>

                <div className="flex gap-2.5 pt-2">
                  <button
                    type="button"
                    onClick={() => setFuncionarioEditando(null)}
                    className="flex-1 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-extrabold text-xs uppercase cursor-pointer transition"
                  >
                    Cancelar
                  </button>
                  <button
                    type="submit"
                    className="flex-1 py-2.5 rounded-xl bg-sky-600 hover:bg-sky-700 text-white font-extrabold text-xs uppercase cursor-pointer transition shadow-sm"
                  >
                    Salvar Alterações
                  </button>
                </div>
              </form>
            </motion.div>
          )}

          {/* MODAL INTERNO DE CONFIGURAÇÃO DE JORNADA E TOLERÂNCIA */}
          {modalConfigAberto && (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="absolute inset-0 bg-slate-950/50 backdrop-blur-xs z-30 flex items-center justify-center p-4"
            >
              <form
                onSubmit={handleSalvarConfigJornada}
                className="bg-white border border-slate-200 p-6 rounded-3xl w-[480px] shadow-2xl space-y-4"
              >
                <div className="flex items-center justify-between border-b border-slate-200 pb-3">
                  <div className="flex items-center gap-2.5">
                    <div className="w-9 h-9 rounded-xl bg-sky-50 text-sky-600 flex items-center justify-center">
                      <Settings className="w-4 h-4" />
                    </div>
                    <div>
                      <h4 className="text-base font-black text-slate-900">
                        Configurar Jornada e Tolerância
                      </h4>
                      <p className="text-[10px] font-bold text-slate-400 uppercase">
                        Unidade {unidade} · Regras do Registro de Ponto
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setModalConfigAberto(false)}
                    className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                {/* SELETOR DO FUNCIONÁRIO PARA CONFIGURAÇÃO INDIVIDUAL */}
                <div>
                  <label className="text-[10px] font-black uppercase tracking-wider text-slate-500 block mb-1.5">
                    Funcionário para Configurar
                  </label>
                  <select
                    value={cfgAlvoId}
                    onChange={e => {
                      const novoId = e.target.value;
                      setCfgAlvoId(novoId);
                      carregarCamposJornadaParaAlvo(novoId);
                    }}
                    className="w-full px-3.5 py-2.5 border border-slate-300 rounded-xl bg-slate-50 text-xs font-black text-slate-800 focus:outline-none focus:border-sky-500 cursor-pointer"
                  >
                    {funcionarios.map(f => (
                      <option key={f.id} value={f.id}>
                        {f.nome}
                        {f.carga_seg_sex_min !== undefined ? ' · (Jornada Individual)' : ''}
                      </option>
                    ))}
                    <option value="PADRAO_UNIDADE">
                      Padrão da Loja ({unidade}) — Novos Funcionários
                    </option>
                  </select>
                </div>

                {/* SEGUNDA A SEXTA */}
                <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-black text-slate-800 uppercase tracking-wide">
                      Segunda a Sexta-feira
                    </span>
                    <span className="text-[10px] font-bold text-sky-700 bg-sky-50 border border-sky-200 px-2 py-0.5 rounded-md">
                      Saída prevista:{' '}
                      {minutosParaHoraRelogio(
                        horaParaMinutos(cfgEntradaSegSex || '09:00') +
                          (parseInt(cfgCargaSegSexH, 10) || 0) * 60 +
                          (parseInt(cfgCargaSegSexM, 10) || 0) +
                          (parseInt(cfgAlmocoSegSexMin, 10) || 0)
                      )}
                    </span>
                  </div>
                  <div className="grid grid-cols-4 gap-2">
                    <div>
                      <label className="text-[10px] font-bold text-slate-500 block mb-1">
                        Entrada
                      </label>
                      <input
                        type="time"
                        value={cfgEntradaSegSex}
                        onChange={e => setCfgEntradaSegSex(e.target.value)}
                        className="w-full px-2.5 py-2 border border-slate-300 rounded-xl bg-white text-xs font-black text-slate-800"
                      />
                    </div>
                    <div>
                      <label className="text-[10px] font-bold text-slate-500 block mb-1">
                        Carga (H)
                      </label>
                      <input
                        type="number"
                        min={0}
                        max={24}
                        value={cfgCargaSegSexH}
                        onChange={e => setCfgCargaSegSexH(e.target.value)}
                        className="w-full px-2.5 py-2 border border-slate-300 rounded-xl bg-white text-xs font-black text-center text-slate-800"
                      />
                    </div>
                    <div>
                      <label className="text-[10px] font-bold text-slate-500 block mb-1">
                        Carga (Min)
                      </label>
                      <input
                        type="number"
                        min={0}
                        max={59}
                        value={cfgCargaSegSexM}
                        onChange={e => setCfgCargaSegSexM(e.target.value)}
                        className="w-full px-2.5 py-2 border border-slate-300 rounded-xl bg-white text-xs font-black text-center text-slate-800"
                      />
                    </div>
                    <div>
                      <label className="text-[10px] font-bold text-slate-500 block mb-1">
                        Almoço (Min)
                      </label>
                      <input
                        type="number"
                        min={0}
                        max={240}
                        value={cfgAlmocoSegSexMin}
                        onChange={e => setCfgAlmocoSegSexMin(e.target.value)}
                        className="w-full px-2.5 py-2 border border-slate-300 rounded-xl bg-white text-xs font-black text-center text-slate-800"
                      />
                    </div>
                  </div>
                </div>

                {/* SÁBADO */}
                <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-black text-slate-800 uppercase tracking-wide">
                      Sábado
                    </span>
                    <span className="text-[10px] font-bold text-sky-700 bg-sky-50 border border-sky-200 px-2 py-0.5 rounded-md">
                      Saída prevista:{' '}
                      {minutosParaHoraRelogio(
                        horaParaMinutos(cfgEntradaSabado || '09:00') +
                          (parseInt(cfgCargaSabadoH, 10) || 0) * 60 +
                          (parseInt(cfgCargaSabadoM, 10) || 0) +
                          (parseInt(cfgAlmocoSabadoMin, 10) || 0)
                      )}
                    </span>
                  </div>
                  <div className="grid grid-cols-4 gap-2">
                    <div>
                      <label className="text-[10px] font-bold text-slate-500 block mb-1">
                        Entrada
                      </label>
                      <input
                        type="time"
                        value={cfgEntradaSabado}
                        onChange={e => setCfgEntradaSabado(e.target.value)}
                        className="w-full px-2.5 py-2 border border-slate-300 rounded-xl bg-white text-xs font-black text-slate-800"
                      />
                    </div>
                    <div>
                      <label className="text-[10px] font-bold text-slate-500 block mb-1">
                        Carga (H)
                      </label>
                      <input
                        type="number"
                        min={0}
                        max={24}
                        value={cfgCargaSabadoH}
                        onChange={e => setCfgCargaSabadoH(e.target.value)}
                        className="w-full px-2.5 py-2 border border-slate-300 rounded-xl bg-white text-xs font-black text-center text-slate-800"
                      />
                    </div>
                    <div>
                      <label className="text-[10px] font-bold text-slate-500 block mb-1">
                        Carga (Min)
                      </label>
                      <input
                        type="number"
                        min={0}
                        max={59}
                        value={cfgCargaSabadoM}
                        onChange={e => setCfgCargaSabadoM(e.target.value)}
                        className="w-full px-2.5 py-2 border border-slate-300 rounded-xl bg-white text-xs font-black text-center text-slate-800"
                      />
                    </div>
                    <div>
                      <label className="text-[10px] font-bold text-slate-500 block mb-1">
                        Almoço (Min)
                      </label>
                      <input
                        type="number"
                        min={0}
                        max={240}
                        value={cfgAlmocoSabadoMin}
                        onChange={e => setCfgAlmocoSabadoMin(e.target.value)}
                        className="w-full px-2.5 py-2 border border-slate-300 rounded-xl bg-white text-xs font-black text-center text-slate-800"
                      />
                    </div>
                  </div>
                </div>

                {/* TOLERÂNCIA */}
                <div className="flex items-center justify-between p-3.5 rounded-2xl bg-amber-50/60 border border-amber-200/80">
                  <div className="pr-3">
                    <span className="text-xs font-black text-amber-900 block">
                      Tolerância por Batida (± minutos)
                    </span>
                    <span className="text-[10px] font-semibold text-amber-700">
                      Ex: com 5 min, bater entre 08:55 e 09:05 registra como 09:00.
                    </span>
                  </div>
                  <input
                    type="number"
                    min={0}
                    max={30}
                    value={cfgToleranciaMin}
                    onChange={e => setCfgToleranciaMin(e.target.value)}
                    className="w-20 px-3 py-2 border border-amber-300 rounded-xl bg-white text-sm font-black text-center text-slate-800 shrink-0"
                  />
                </div>

                <div className="flex gap-2.5 pt-1">
                  <button
                    type="button"
                    onClick={() => setModalConfigAberto(false)}
                    className="flex-1 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-extrabold text-xs uppercase cursor-pointer transition"
                  >
                    Cancelar
                  </button>
                  <button
                    type="submit"
                    className="flex-1 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold text-xs uppercase cursor-pointer transition shadow-sm"
                  >
                    Salvar Jornada
                  </button>
                </div>
              </form>
            </motion.div>
          )}

          {/* MODAL INTERNO DE SENHA PARA ACESSAR CONFIGURAÇÃO DE JORNADA */}
          {modalSenhaJornadaAberto && (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="absolute inset-0 bg-slate-950/55 backdrop-blur-xs z-30 flex items-center justify-center p-4"
            >
              <form
                onSubmit={handleConfirmarSenhaJornada}
                className="bg-white border border-slate-200 p-6 rounded-3xl w-[360px] text-center shadow-2xl space-y-4"
              >
                <div className="w-12 h-12 rounded-2xl bg-sky-50 border border-sky-200/80 text-sky-600 mx-auto flex items-center justify-center">
                  <Lock className="w-6 h-6" />
                </div>

                <div>
                  <h4 className="text-base font-black text-slate-900">
                    Acesso Restrito — Jornada
                  </h4>
                  <p className="text-xs font-medium text-slate-500 mt-1">
                    Digite a senha de autorização para editar a carga horária e tolerância:
                  </p>
                </div>

                <div>
                  <input
                    type="password"
                    inputMode="numeric"
                    autoFocus
                    value={senhaJornadaInput}
                    onChange={e => {
                      setSenhaJornadaInput(e.target.value);
                      if (erroSenhaJornada) setErroSenhaJornada(null);
                    }}
                    placeholder="••••••"
                    className="w-full px-4 py-3 border border-slate-300 rounded-xl bg-slate-50 text-center text-lg font-black tracking-[0.35em] text-slate-800 focus:outline-none focus:border-sky-500"
                  />
                  {erroSenhaJornada && (
                    <p className="text-[11px] font-bold text-rose-600 mt-2">
                      {erroSenhaJornada}
                    </p>
                  )}
                </div>

                <div className="flex gap-2.5">
                  <button
                    type="button"
                    onClick={() => {
                      setModalSenhaJornadaAberto(false);
                      setSenhaJornadaInput('');
                      setErroSenhaJornada(null);
                    }}
                    className="flex-1 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-extrabold text-xs uppercase cursor-pointer transition"
                  >
                    Cancelar
                  </button>
                  <button
                    type="submit"
                    className="flex-1 py-2.5 rounded-xl bg-sky-600 hover:bg-sky-700 text-white font-extrabold text-xs uppercase cursor-pointer transition shadow-sm"
                  >
                    Liberar
                  </button>
                </div>
              </form>
            </motion.div>
          )}
        </AnimatePresence>

        {/* TOAST INTERNO VISÍVEL DENTRO DO MODAL */}
        <AnimatePresence>
          {feedbackInterno && (
            <motion.div
              key={feedbackInterno.id}
              initial={{ opacity: 0, y: 16, scale: 0.95 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 10, scale: 0.95 }}
              className={`absolute bottom-5 right-6 z-40 flex items-center gap-2 px-4 py-2.5 rounded-xl shadow-lg border text-xs font-black tracking-wide pointer-events-none ${
                feedbackInterno.tipo === 'sucesso'
                  ? 'bg-emerald-600 text-white border-emerald-500'
                  : feedbackInterno.tipo === 'retirada' || feedbackInterno.tipo === 'erro'
                  ? 'bg-rose-600 text-white border-rose-500'
                  : 'bg-amber-600 text-white border-amber-500'
              }`}
            >
              {feedbackInterno.tipo === 'sucesso' ? (
                <CheckCircle2 className="w-4 h-4 shrink-0" />
              ) : (
                <AlertCircle className="w-4 h-4 shrink-0" />
              )}
              <span className="uppercase">{feedbackInterno.texto}</span>
            </motion.div>
          )}
        </AnimatePresence>
      </motion.div>
    </motion.div>
  );
};
