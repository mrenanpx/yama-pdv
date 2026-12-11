import type { LocalConfigJornada, LocalFuncionarioHoras } from '../db/localDb';

export const criarConfigJornadaPadrao = (unidade: string): LocalConfigJornada => ({
  unidade,
  entrada_seg_sex: '09:00',
  carga_seg_sex_min: 480, // 8h
  almoco_seg_sex_min: 60, // 1h
  entrada_sabado: '09:00',
  carga_sabado_min: 300, // 5h (09h às 14h)
  almoco_sabado_min: 0,
  tolerancia_min: 5, // ±5 min
  atualizado_em: new Date().toISOString(),
  sync_status: 'synced'
});

export function horaParaMinutos(hhmm: string): number {
  if (!hhmm || !hhmm.includes(':')) return 0;
  const [hStr, mStr] = hhmm.split(':');
  const h = parseInt(hStr, 10) || 0;
  const m = parseInt(mStr, 10) || 0;
  return h * 60 + m;
}

export function minutosParaHoraRelogio(minutosDia: number): string {
  const normalizado = ((Math.round(minutosDia) % 1440) + 1440) % 1440;
  const h = Math.floor(normalizado / 60);
  const m = normalizado % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

export function formatarNascimentoExibicao(ddmmaa?: string): string {
  if (!ddmmaa || ddmmaa.length !== 6) return ddmmaa || '';
  return `${ddmmaa.slice(0, 2)}/${ddmmaa.slice(2, 4)}/${ddmmaa.slice(4, 6)}`;
}

export interface InfoJornadaDia {
  diaSemana: number; // 0 = Dom .. 6 = Sáb
  isDomingo: boolean;
  isSabado: boolean;
  entradaPrevistaMin: number | null;
  saidaPrevistaMin: number | null;
  cargaPrevistaMin: number;
  almocoPrevistoMin: number;
  toleranciaMin: number;
}

export function obterJornadaDoDia(
  dataIso: string,
  config: LocalConfigJornada,
  funcionario?: LocalFuncionarioHoras
): InfoJornadaDia {
  const [ano, mes, dia] = dataIso.split('-').map(Number);
  const diaSemana = new Date(ano, (mes || 1) - 1, dia || 1).getDay();
  const toleranciaMin = Math.max(
    0,
    Number(funcionario?.tolerancia_min ?? config.tolerancia_min ?? 5)
  );

  if (diaSemana === 0) {
    return {
      diaSemana,
      isDomingo: true,
      isSabado: false,
      entradaPrevistaMin: null,
      saidaPrevistaMin: null,
      cargaPrevistaMin: 0,
      almocoPrevistoMin: 0,
      toleranciaMin
    };
  }

  if (diaSemana === 6) {
    const entStr = (funcionario?.entrada_sabado || '').trim() || config.entrada_sabado || '09:00';
    const entradaPrevistaMin = horaParaMinutos(entStr);
    const cargaPrevistaMin = Number(
      funcionario?.carga_sabado_min ?? config.carga_sabado_min ?? 300
    );
    const almocoPrevistoMin = Number(
      funcionario?.almoco_sabado_min ?? config.almoco_sabado_min ?? 0
    );
    const saidaPrevistaMin = entradaPrevistaMin + cargaPrevistaMin + almocoPrevistoMin;

    return {
      diaSemana,
      isDomingo: false,
      isSabado: true,
      entradaPrevistaMin,
      saidaPrevistaMin,
      cargaPrevistaMin,
      almocoPrevistoMin,
      toleranciaMin
    };
  }

  const entStr = (funcionario?.entrada_seg_sex || '').trim() || config.entrada_seg_sex || '09:00';
  const entradaPrevistaMin = horaParaMinutos(entStr);
  const cargaPrevistaMin = Number(
    funcionario?.carga_seg_sex_min ?? config.carga_seg_sex_min ?? 480
  );
  const almocoPrevistoMin = Number(
    funcionario?.almoco_seg_sex_min ?? config.almoco_seg_sex_min ?? 60
  );
  const saidaPrevistaMin = entradaPrevistaMin + cargaPrevistaMin + almocoPrevistoMin;

  return {
    diaSemana,
    isDomingo: false,
    isSabado: false,
    entradaPrevistaMin,
    saidaPrevistaMin,
    cargaPrevistaMin,
    almocoPrevistoMin,
    toleranciaMin
  };
}

export interface ResultadoCalculoPonto {
  trabalhadoEfetivoMin: number;
  saldoMinutos: number;
  resumoObservacao: string;
}

export function calcularFechamentoPontoDia(params: {
  dataIso: string;
  entrada: string;
  saida_almoco?: string;
  volta_almoco?: string;
  saida: string;
  config: LocalConfigJornada;
  funcionario?: LocalFuncionarioHoras;
  semAlmocoModo?: 'SEM_ALMOCO' | 'DESCONTOU_PADRAO';
}): ResultadoCalculoPonto {
  const {
    dataIso,
    entrada,
    saida_almoco,
    volta_almoco,
    saida,
    config,
    funcionario,
    semAlmocoModo
  } = params;

  const jornada = obterJornadaDoDia(dataIso, config, funcionario);
  const T = jornada.toleranciaMin;

  const entReal = horaParaMinutos(entrada);
  const saiReal = horaParaMinutos(saida);

  // 1. Entrada efetiva com tolerância (±T min)
  let entEfet = entReal;
  if (jornada.entradaPrevistaMin !== null && Math.abs(entReal - jornada.entradaPrevistaMin) <= T) {
    entEfet = jornada.entradaPrevistaMin;
  }

  // 2. Verifica almoço
  const temAlmocoCompleto = Boolean(saida_almoco && volta_almoco);
  let almEfet = 0;

  if (temAlmocoCompleto) {
    const almReal = Math.max(0, horaParaMinutos(volta_almoco!) - horaParaMinutos(saida_almoco!));
    if (jornada.almocoPrevistoMin > 0 && Math.abs(almReal - jornada.almocoPrevistoMin) <= T) {
      almEfet = jornada.almocoPrevistoMin;
    } else {
      almEfet = almReal;
    }
  } else if (semAlmocoModo === 'DESCONTOU_PADRAO' && jornada.almocoPrevistoMin > 0) {
    almEfet = jornada.almocoPrevistoMin;
  } else {
    almEfet = 0;
  }

  // 3. Saída efetiva com tolerância (±T min)
  let saiEfet = saiReal;
  if (jornada.entradaPrevistaMin !== null && jornada.saidaPrevistaMin !== null) {
    // Se saiu sem fazer almoço em dia útil, a meta contínua sem intervalo seria entrada + carga
    const alvoSaida =
      !temAlmocoCompleto && semAlmocoModo === 'SEM_ALMOCO' && jornada.almocoPrevistoMin > 0
        ? jornada.entradaPrevistaMin + jornada.cargaPrevistaMin
        : jornada.saidaPrevistaMin;

    if (Math.abs(saiReal - alvoSaida) <= T) {
      saiEfet = alvoSaida;
    }
  }

  // 4. Total trabalhado líquido e saldo final
  const trabalhadoEfetivoMin = Math.max(0, saiEfet - entEfet - almEfet);
  const saldoMinutos = jornada.isDomingo
    ? trabalhadoEfetivoMin
    : trabalhadoEfetivoMin - jornada.cargaPrevistaMin;

  let resumoObservacao = `Ponto: ${entrada} às ${saida}`;
  if (temAlmocoCompleto) {
    resumoObservacao = `Ponto: ${entrada} | Alm ${saida_almoco}-${volta_almoco} | ${saida}`;
  } else if (jornada.almocoPrevistoMin > 0) {
    resumoObservacao =
      semAlmocoModo === 'DESCONTOU_PADRAO'
        ? `Ponto (c/ 1h almoço): ${entrada} às ${saida}`
        : `Ponto (s/ almoço): ${entrada} às ${saida}`;
  }

  return {
    trabalhadoEfetivoMin,
    saldoMinutos,
    resumoObservacao
  };
}
