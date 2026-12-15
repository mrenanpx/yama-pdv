import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import { supabase } from '../supabaseClient';

export type EscopoRelatorioAnual = 'MOGI' | 'SUZANO' | 'CONSOLIDADO';

export interface DadosRelatorioAnual {
  ano: number;
  escopo: EscopoRelatorioAnual;
  totalSessoes: number;
  totalVendas: number;
  totalRetiradas: number;
  totalRepasseCaixa2: number;
  totalAtendimentos: number;
  totalCancelamentos: number;
  ticketMedioGlobal: number;
  mediaMensal: number;
  mediaPorSessao: number;
  meses: Array<{
    indice: number;
    nome: string;
    sigla: string;
    sessoes: number;
    atendimentos: number;
    ticketMedio: number;
    retiradas: number;
    faturamento: number;
    percentualAno: number;
  }>;
  setores: Array<{
    setor: string;
    lancamentos: number;
    total: number;
    percentual: number;
  }>;
  pagamentos: Array<{
    forma: string;
    transacoes: number;
    total: number;
    percentual: number;
  }>;
  porUnidade: Array<{
    unidade: string;
    sessoes: number;
    atendimentos: number;
    faturamento: number;
    retiradas: number;
    ticketMedio: number;
    percentual: number;
  }>;
}

const MESES_PT = [
  { nome: 'Janeiro', sigla: 'JAN' },
  { nome: 'Fevereiro', sigla: 'FEV' },
  { nome: 'Março', sigla: 'MAR' },
  { nome: 'Abril', sigla: 'ABR' },
  { nome: 'Maio', sigla: 'MAI' },
  { nome: 'Junho', sigla: 'JUN' },
  { nome: 'Julho', sigla: 'JUL' },
  { nome: 'Agosto', sigla: 'AGO' },
  { nome: 'Setembro', sigla: 'SET' },
  { nome: 'Outubro', sigla: 'OUT' },
  { nome: 'Novembro', sigla: 'NOV' },
  { nome: 'Dezembro', sigla: 'DEZ' }
];

const SETORES_CONHECIDOS = [
  'MATERIAIS',
  'CÓPIA',
  'IMPR. P/B',
  'IMPR. COLOR',
  'PLASTIFICAÇÃO',
  'ENCADERNAÇÃO',
  'CARIMBO',
  'GRÁFICA',
  'INFORMÁTICA',
  'PACOTE',
  'MENSALISTA'
];

const FORMAS_PAGAMENTO_PADRAO = ['DINHEIRO', 'PIX', 'DÉBITO', 'CRÉDITO'];

const formatarMoeda = (valor: number): string =>
  valor.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

const formatarCompacto = (valor: number): string => {
  if (valor >= 1_000_000) return `R$ ${(valor / 1_000_000).toFixed(1).replace('.', ',')}M`;
  if (valor >= 1_000) return `R$ ${(valor / 1_000).toFixed(1).replace('.', ',')}k`;
  return `R$ ${valor.toFixed(0)}`;
};

const obterMesBRT = (isoString: string): number => {
  const dt = new Date(isoString);
  if (isNaN(dt.getTime())) return 0;
  const brtMs = dt.getTime() - 3 * 60 * 60 * 1000;
  return new Date(brtMs).getUTCMonth();
};

export async function buscarDadosRelatorioAnual(
  ano: number,
  escopo: EscopoRelatorioAnual,
  onProgresso?: (msg: string) => void
): Promise<DadosRelatorioAnual> {
  const inicioAno = `${ano}-01-01T00:00:00-03:00`;
  const fimAno = `${ano}-12-31T23:59:59.999-03:00`;

  onProgresso?.('Buscando sessões de caixa do ano...');

  const sessoes: Array<{ id: string; unidade: string; aberto_em: string }> = [];
  let offsetSessao = 0;
  const TAM_PAGINA = 1000;

  while (true) {
    let query = supabase
      .from('caixa_sessoes')
      .select('id, unidade, aberto_em')
      .gte('aberto_em', inicioAno)
      .lte('aberto_em', fimAno)
      .order('aberto_em', { ascending: true })
      .range(offsetSessao, offsetSessao + TAM_PAGINA - 1);

    if (escopo !== 'CONSOLIDADO') {
      query = query.eq('unidade', escopo);
    }

    const { data, error } = await query;
    if (error) {
      throw new Error(`Erro ao consultar sessões: ${error.message}`);
    }
    if (!data || data.length === 0) break;
    sessoes.push(...(data as Array<{ id: string; unidade: string; aberto_em: string }>));
    if (data.length < TAM_PAGINA) break;
    offsetSessao += TAM_PAGINA;
  }

  const sessaoMapa = new Map<string, { unidade: string; mes: number }>();
  const mesesSessoes = Array.from({ length: 12 }, () => 0);
  const unidadesMap = new Map<
    string,
    { sessoes: number; atendimentosSet: Set<string>; faturamento: number; retiradas: number }
  >();

  for (const s of sessoes) {
    const mes = obterMesBRT(s.aberto_em);
    const uni = (s.unidade || 'MOGI').toUpperCase();
    sessaoMapa.set(String(s.id), { unidade: uni, mes });
    mesesSessoes[mes] += 1;

    if (!unidadesMap.has(uni)) {
      unidadesMap.set(uni, { sessoes: 0, atendimentosSet: new Set(), faturamento: 0, retiradas: 0 });
    }
    unidadesMap.get(uni)!.sessoes += 1;
  }

  onProgresso?.(`Lendo lançamentos de ${sessoes.length} sessões...`);

  const vendas: Array<{
    sessao_id: string;
    numero_sequencial: number;
    setor: string;
    valor: number;
    forma_pagto: string;
    is_caixa_2: boolean;
    criado_em: string;
  }> = [];

  const idsSessoes = sessoes.map(s => s.id);
  const TAM_LOTE_SESSOES = 80;

  for (let i = 0; i < idsSessoes.length; i += TAM_LOTE_SESSOES) {
    const loteIds = idsSessoes.slice(i, i + TAM_LOTE_SESSOES);
    let offsetVenda = 0;

    while (true) {
      const { data, error } = await supabase
        .from('vendas')
        .select('sessao_id, numero_sequencial, setor, valor, forma_pagto, is_caixa_2, criado_em')
        .in('sessao_id', loteIds)
        .range(offsetVenda, offsetVenda + TAM_PAGINA - 1);

      if (error) {
        throw new Error(`Erro ao consultar vendas: ${error.message}`);
      }
      if (!data || data.length === 0) break;
      vendas.push(...(data as typeof vendas));
      if (data.length < TAM_PAGINA) break;
      offsetVenda += TAM_PAGINA;
    }
  }

  onProgresso?.('Consolidando totais e indicadores...');

  let totalVendas = 0;
  let totalRetiradas = 0;
  let totalRepasseCaixa2 = 0;
  let totalCancelamentos = 0;

  const atendimentosGlobais = new Set<string>();
  const mesesAtendimentos = Array.from({ length: 12 }, () => new Set<string>());
  const mesesFaturamento = Array.from({ length: 12 }, () => 0);
  const mesesRetiradas = Array.from({ length: 12 }, () => 0);

  const setoresMap = new Map<string, { lancamentos: number; total: number }>();
  SETORES_CONHECIDOS.forEach(s => setoresMap.set(s, { lancamentos: 0, total: 0 }));

  const pagamentosMap = new Map<string, { transacoes: number; total: number }>();
  FORMAS_PAGAMENTO_PADRAO.forEach(p => pagamentosMap.set(p, { transacoes: 0, total: 0 }));

  for (const v of vendas) {
    const pagto = String(v.forma_pagto || '').toUpperCase();
    if (pagto === 'CANCELADO') {
      totalCancelamentos += 1;
      continue;
    }

    const valor = Number(v.valor) || 0;
    const setor = String(v.setor || 'OUTROS').toUpperCase();
    const infoSessao = sessaoMapa.get(String(v.sessao_id));
    const mes = infoSessao ? infoSessao.mes : obterMesBRT(v.criado_em);
    const uni = infoSessao ? infoSessao.unidade : 'MOGI';
    const chaveCliente = `${v.sessao_id}_${v.numero_sequencial}`;

    atendimentosGlobais.add(chaveCliente);
    mesesAtendimentos[mes].add(chaveCliente);
    if (unidadesMap.has(uni)) {
      unidadesMap.get(uni)!.atendimentosSet.add(chaveCliente);
    }

    if (setor === 'RETIRADA') {
      totalRetiradas += valor;
      mesesRetiradas[mes] += valor;
      if (unidadesMap.has(uni)) {
        unidadesMap.get(uni)!.retiradas += valor;
      }
    } else {
      totalVendas += valor;
      mesesFaturamento[mes] += valor;
      if (unidadesMap.has(uni)) {
        unidadesMap.get(uni)!.faturamento += valor;
      }

      const setorAtual = setoresMap.get(setor) || { lancamentos: 0, total: 0 };
      setorAtual.lancamentos += 1;
      setorAtual.total += valor;
      setoresMap.set(setor, setorAtual);

      const pagtoAtual = pagamentosMap.get(pagto) || { transacoes: 0, total: 0 };
      pagtoAtual.transacoes += 1;
      pagtoAtual.total += valor;
      pagamentosMap.set(pagto, pagtoAtual);

      if (pagto === 'DINHEIRO' && v.is_caixa_2) {
        totalRepasseCaixa2 += valor;
      }
    }
  }

  const totalAtendimentos = atendimentosGlobais.size;
  const ticketMedioGlobal = totalAtendimentos > 0 ? totalVendas / totalAtendimentos : 0;
  const mesesComMovimento = mesesFaturamento.filter(v => v > 0).length || 1;
  const mediaMensal = totalVendas / mesesComMovimento;
  const mediaPorSessao = sessoes.length > 0 ? totalVendas / sessoes.length : 0;

  const meses = MESES_PT.map((m, idx) => {
    const fat = mesesFaturamento[idx];
    const atend = mesesAtendimentos[idx].size;
    return {
      indice: idx,
      nome: m.nome,
      sigla: m.sigla,
      sessoes: mesesSessoes[idx],
      atendimentos: atend,
      ticketMedio: atend > 0 ? fat / atend : 0,
      retiradas: mesesRetiradas[idx],
      faturamento: fat,
      percentualAno: totalVendas > 0 ? (fat / totalVendas) * 100 : 0
    };
  });

  const setores = Array.from(setoresMap.entries())
    .map(([setor, info]) => ({
      setor,
      lancamentos: info.lancamentos,
      total: info.total,
      percentual: totalVendas > 0 ? (info.total / totalVendas) * 100 : 0
    }))
    .filter(s => s.total > 0 || SETORES_CONHECIDOS.includes(s.setor))
    .sort((a, b) => b.total - a.total);

  const pagamentos = Array.from(pagamentosMap.entries())
    .map(([forma, info]) => ({
      forma,
      transacoes: info.transacoes,
      total: info.total,
      percentual: totalVendas > 0 ? (info.total / totalVendas) * 100 : 0
    }))
    .filter(p => p.total > 0 || FORMAS_PAGAMENTO_PADRAO.includes(p.forma))
    .sort((a, b) => b.total - a.total);

  const porUnidade = Array.from(unidadesMap.entries())
    .map(([unidade, info]) => {
      const atend = info.atendimentosSet.size;
      return {
        unidade,
        sessoes: info.sessoes,
        atendimentos: atend,
        faturamento: info.faturamento,
        retiradas: info.retiradas,
        ticketMedio: atend > 0 ? info.faturamento / atend : 0,
        percentual: totalVendas > 0 ? (info.faturamento / totalVendas) * 100 : 0
      };
    })
    .sort((a, b) => b.faturamento - a.faturamento);

  return {
    ano,
    escopo,
    totalSessoes: sessoes.length,
    totalVendas,
    totalRetiradas,
    totalRepasseCaixa2,
    totalAtendimentos,
    totalCancelamentos,
    ticketMedioGlobal,
    mediaMensal,
    mediaPorSessao,
    meses,
    setores,
    pagamentos,
    porUnidade
  };
}

export function gerarPdfRelatorioAnual(dados: DadosRelatorioAnual): void {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const margem = 14;
  const larguraUtil = 210 - margem * 2; // 182mm
  const escopoTitulo =
    dados.escopo === 'CONSOLIDADO' ? 'CONSOLIDADO (MOGI + SUZANO)' : `UNIDADE ${dados.escopo}`;
  const dataEmissao = new Date().toLocaleString('pt-BR');

  // =========================================================================
  // PÁGINA 1: VISÃO EXECUTIVA, KPIs, GRÁFICO MENSAL E TABELA DE MESES
  // =========================================================================
  doc.setFillColor(15, 23, 42); // slate-900
  doc.rect(0, 0, 210, 28, 'F');
  doc.setFillColor(14, 165, 233); // sky-500 accent
  doc.rect(0, 28, 210, 1.5, 'F');

  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(15);
  doc.text('RELATÓRIO ANUAL DE DESEMPENHO', margem, 12.5);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(186, 230, 253); // sky-200
  doc.text(`YAMA PRINT PDV  •  ${escopoTitulo}  •  EXERCÍCIO ${dados.ano}`, margem, 20);

  doc.setFontSize(8);
  doc.setTextColor(148, 163, 184);
  doc.text(`Emitido em: ${dataEmissao}`, 210 - margem, 20, { align: 'right' });

  // Melhor mês
  const melhorMes = [...dados.meses].sort((a, b) => b.faturamento - a.faturamento)[0];

  // 6 Cards de KPIs (2 linhas x 3 colunas)
  const cards = [
    {
      label: 'FATURAMENTO ANUAL',
      valor: formatarMoeda(dados.totalVendas),
      sub: `Média mensal: ${formatarMoeda(dados.mediaMensal)}`,
      corBorda: [16, 185, 129] as [number, number, number],
      corFundo: [236, 253, 245] as [number, number, number]
    },
    {
      label: 'TOTAL DE ATENDIMENTOS',
      valor: dados.totalAtendimentos.toLocaleString('pt-BR'),
      sub: `${dados.totalSessoes} sessões de caixa operadas`,
      corBorda: [14, 165, 233] as [number, number, number],
      corFundo: [240, 249, 255] as [number, number, number]
    },
    {
      label: 'TICKET MÉDIO GLOBAL',
      valor: formatarMoeda(dados.ticketMedioGlobal),
      sub: `Média/sessão: ${formatarMoeda(dados.mediaPorSessao)}`,
      corBorda: [99, 102, 241] as [number, number, number],
      corFundo: [238, 242, 255] as [number, number, number]
    },
    {
      label: 'MELHOR MÊS DO ANO',
      valor: melhorMes && melhorMes.faturamento > 0 ? melhorMes.nome.toUpperCase() : '—',
      sub: melhorMes && melhorMes.faturamento > 0 ? formatarMoeda(melhorMes.faturamento) : 'Sem movimento',
      corBorda: [245, 158, 11] as [number, number, number],
      corFundo: [255, 251, 235] as [number, number, number]
    },
    {
      label: 'TOTAL DE RETIRADAS',
      valor: formatarMoeda(dados.totalRetiradas),
      sub:
        dados.totalVendas > 0
          ? `${((dados.totalRetiradas / dados.totalVendas) * 100).toFixed(1)}% do faturamento`
          : '0,0% do faturamento',
      corBorda: [244, 63, 94] as [number, number, number],
      corFundo: [255, 241, 242] as [number, number, number]
    },
    {
      label: 'REPASSE CAIXA 2',
      valor: formatarMoeda(dados.totalRepasseCaixa2),
      sub: `${dados.totalCancelamentos} cancelamento(s) ignorado(s)`,
      corBorda: [139, 92, 246] as [number, number, number],
      corFundo: [245, 243, 255] as [number, number, number]
    }
  ];

  const cardGap = 4;
  const cardW = (larguraUtil - cardGap * 2) / 3;
  const cardH = 19;
  let yAtual = 34;

  cards.forEach((c, idx) => {
    const col = idx % 3;
    const row = Math.floor(idx / 3);
    const x = margem + col * (cardW + cardGap);
    const y = yAtual + row * (cardH + 3.5);

    doc.setFillColor(...c.corFundo);
    doc.setDrawColor(226, 232, 240);
    doc.roundedRect(x, y, cardW, cardH, 2.2, 2.2, 'FD');

    // Barra lateral colorida
    doc.setFillColor(...c.corBorda);
    doc.roundedRect(x, y, 1.8, cardH, 1, 1, 'F');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(6.5);
    doc.setTextColor(100, 116, 139);
    doc.text(c.label, x + 4.2, y + 5.2);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.setTextColor(15, 23, 42);
    doc.text(c.valor, x + 4.2, y + 11.4);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6.8);
    doc.setTextColor(71, 85, 105);
    doc.text(c.sub, x + 4.2, y + 16.2);
  });

  yAtual += cardH * 2 + 10;

  // GRÁFICO VECTORIAL: EVOLUÇÃO MENSAL DO FATURAMENTO
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.setTextColor(15, 23, 42);
  doc.text(`EVOLUÇÃO MENSAL DO FATURAMENTO (${dados.ano})`, margem, yAtual);

  const chartX = margem;
  const chartY = yAtual + 3;
  const chartW = larguraUtil;
  const chartH = 48;

  doc.setFillColor(248, 250, 252);
  doc.setDrawColor(226, 232, 240);
  doc.roundedRect(chartX, chartY, chartW, chartH, 2.5, 2.5, 'FD');

  const plotLeft = chartX + 18;
  const plotRight = chartX + chartW - 5;
  const plotTop = chartY + 8;
  const plotBottom = chartY + chartH - 9;
  const plotW = plotRight - plotLeft;
  const plotH = plotBottom - plotTop;

  const maxFat = Math.max(...dados.meses.map(m => m.faturamento), 1);

  // Linhas de grade horizontais (0%, 50%, 100%)
  [0, 0.5, 1].forEach(ratio => {
    const gy = plotBottom - ratio * plotH;
    doc.setDrawColor(226, 232, 240);
    doc.setLineWidth(0.2);
    doc.line(plotLeft, gy, plotRight, gy);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6);
    doc.setTextColor(100, 116, 139);
    doc.text(formatarCompacto(maxFat * ratio), plotLeft - 2, gy + 1, { align: 'right' });
  });

  // 12 barras mensais
  const slotW = plotW / 12;
  const barW = slotW * 0.58;
  dados.meses.forEach((m, idx) => {
    const bx = plotLeft + idx * slotW + (slotW - barW) / 2;
    const altura = maxFat > 0 ? (m.faturamento / maxFat) * plotH : 0;
    const by = plotBottom - altura;

    const ehMelhor = melhorMes && m.indice === melhorMes.indice && m.faturamento > 0;
    if (m.faturamento > 0) {
      if (ehMelhor) {
        doc.setFillColor(16, 185, 129); // emerald-500
      } else {
        doc.setFillColor(14, 165, 233); // sky-500
      }
      doc.roundedRect(bx, by, barW, Math.max(altura, 0.8), 1, 1, 'F');

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(5.5);
      doc.setTextColor(30, 41, 59);
      doc.text(formatarCompacto(m.faturamento).replace('R$ ', ''), bx + barW / 2, by - 1.5, {
        align: 'center'
      });
    } else {
      doc.setFillColor(203, 213, 225);
      doc.rect(bx, plotBottom - 0.6, barW, 0.6, 'F');
    }

    doc.setFont('helvetica', ehMelhor ? 'bold' : 'normal');
    doc.setFontSize(6.5);
    doc.setTextColor(ehMelhor ? 5 : 71, ehMelhor ? 150 : 85, ehMelhor ? 105 : 105);
    doc.text(m.sigla, bx + barW / 2, plotBottom + 4.5, { align: 'center' });
  });

  yAtual = chartY + chartH + 6;

  // TABELA MENSAL DETALHADA
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.setTextColor(15, 23, 42);
  doc.text('RESUMO MENSAL DETALHADO', margem, yAtual);

  autoTable(doc, {
    startY: yAtual + 2.5,
    margin: { left: margem, right: margem },
    theme: 'grid',
    styles: {
      font: 'helvetica',
      fontSize: 7.4,
      cellPadding: 1.7,
      textColor: [30, 41, 59],
      lineColor: [226, 232, 240],
      lineWidth: 0.2
    },
    headStyles: {
      fillColor: [15, 23, 42],
      textColor: [255, 255, 255],
      fontStyle: 'bold',
      fontSize: 7.2
    },
    alternateRowStyles: {
      fillColor: [248, 250, 252]
    },
    columnStyles: {
      0: { fontStyle: 'bold', cellWidth: 28 },
      1: { halign: 'center', cellWidth: 18 },
      2: { halign: 'center', cellWidth: 24 },
      3: { halign: 'right', cellWidth: 26 },
      4: { halign: 'right', cellWidth: 28 },
      5: { halign: 'right', fontStyle: 'bold', cellWidth: 34 },
      6: { halign: 'right', cellWidth: 24 }
    },
    head: [['Mês', 'Sessões', 'Atendim.', 'Ticket Médio', 'Retiradas', 'Faturamento', '% Ano']],
    body: [
      ...dados.meses.map(m => [
        m.nome,
        String(m.sessoes),
        m.atendimentos.toLocaleString('pt-BR'),
        formatarMoeda(m.ticketMedio),
        formatarMoeda(m.retiradas),
        formatarMoeda(m.faturamento),
        `${m.percentualAno.toFixed(1)}%`
      ]),
      [
        'TOTAL ANUAL',
        String(dados.totalSessoes),
        dados.totalAtendimentos.toLocaleString('pt-BR'),
        formatarMoeda(dados.ticketMedioGlobal),
        formatarMoeda(dados.totalRetiradas),
        formatarMoeda(dados.totalVendas),
        '100,0%'
      ]
    ],
    didParseCell: data => {
      if (data.section === 'body' && data.row.index === 12) {
        data.cell.styles.fillColor = [224, 242, 254];
        data.cell.styles.textColor = [12, 74, 110];
        data.cell.styles.fontStyle = 'bold';
      }
    }
  });

  // Rodapé Página 1
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.5);
  doc.setTextColor(148, 163, 184);
  doc.text(`Yama Print PDV • Relatório Anual ${dados.ano} (${escopoTitulo})`, margem, 290);
  doc.text('Página 1 de 2', 210 - margem, 290, { align: 'right' });

  // =========================================================================
  // PÁGINA 2: SETORES, FORMAS DE PAGAMENTO E COMPARATIVO DE UNIDADES
  // =========================================================================
  doc.addPage();

  doc.setFillColor(15, 23, 42);
  doc.rect(0, 0, 210, 16, 'F');
  doc.setFillColor(14, 165, 233);
  doc.rect(0, 16, 210, 1.2, 'F');

  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.text(`DETALHAMENTO POR SETOR, PAGAMENTO E UNIDADE — ${dados.ano}`, margem, 10.5);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(186, 230, 253);
  doc.text(escopoTitulo, 210 - margem, 10.5, { align: 'right' });

  let y2 = 24;

  // GRÁFICO HORIZONTAL: TOP SETORES
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.setTextColor(15, 23, 42);
  doc.text('PARTICIPAÇÃO POR SETOR (TOP 8)', margem, y2);

  const topSetores = dados.setores.slice(0, 8);
  const maxSetor = Math.max(...topSetores.map(s => s.total), 1);
  const boxSetorY = y2 + 2.5;
  const boxSetorH = Math.max(topSetores.length * 6.5 + 5, 20);

  doc.setFillColor(248, 250, 252);
  doc.setDrawColor(226, 232, 240);
  doc.roundedRect(margem, boxSetorY, larguraUtil, boxSetorH, 2.2, 2.2, 'FD');

  const paletaSetor: Array<[number, number, number]> = [
    [14, 165, 233],
    [16, 185, 129],
    [99, 102, 241],
    [245, 158, 11],
    [236, 72, 153],
    [20, 184, 166],
    [139, 92, 246],
    [100, 116, 139]
  ];

  topSetores.forEach((s, idx) => {
    const sy = boxSetorY + 6.5 + idx * 6.5;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.2);
    doc.setTextColor(30, 41, 59);
    doc.text(s.setor, margem + 4, sy);

    const barAreaX = margem + 40;
    const barAreaW = 92;
    const fillW = maxSetor > 0 ? Math.max((s.total / maxSetor) * barAreaW, s.total > 0 ? 1.5 : 0) : 0;

    doc.setFillColor(226, 232, 240);
    doc.roundedRect(barAreaX, sy - 3.3, barAreaW, 3.8, 1, 1, 'F');

    if (fillW > 0) {
      const cor = paletaSetor[idx % paletaSetor.length];
      doc.setFillColor(...cor);
      doc.roundedRect(barAreaX, sy - 3.3, fillW, 3.8, 1, 1, 'F');
    }

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.2);
    doc.setTextColor(15, 23, 42);
    doc.text(`${formatarMoeda(s.total)} (${s.percentual.toFixed(1)}%)`, 210 - margem - 4, sy, {
      align: 'right'
    });
  });

  y2 = boxSetorY + boxSetorH + 6;

  // TABELA COMPLETA DE TODOS OS SETORES
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.setTextColor(15, 23, 42);
  doc.text('TABELA COMPLETA DE SETORES', margem, y2);

  autoTable(doc, {
    startY: y2 + 2.5,
    margin: { left: margem, right: margem },
    theme: 'grid',
    styles: {
      font: 'helvetica',
      fontSize: 7.5,
      cellPadding: 1.7,
      textColor: [30, 41, 59],
      lineColor: [226, 232, 240],
      lineWidth: 0.2
    },
    headStyles: {
      fillColor: [15, 23, 42],
      textColor: [255, 255, 255],
      fontStyle: 'bold',
      fontSize: 7.3
    },
    alternateRowStyles: {
      fillColor: [248, 250, 252]
    },
    columnStyles: {
      0: { fontStyle: 'bold', cellWidth: 62 },
      1: { halign: 'center', cellWidth: 36 },
      2: { halign: 'right', cellWidth: 36 },
      3: { halign: 'right', fontStyle: 'bold', cellWidth: 48 }
    },
    head: [['Setor', 'Lançamentos', 'Participação (%)', 'Total Faturado']],
    body: dados.setores.map(s => [
      s.setor,
      s.lancamentos.toLocaleString('pt-BR'),
      `${s.percentual.toFixed(1)}%`,
      formatarMoeda(s.total)
    ])
  });

  y2 = ((doc as any).lastAutoTable?.finalY || y2 + 55) + 7;

  // FORMAS DE PAGAMENTO (TABELA + BARRAS)
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.setTextColor(15, 23, 42);
  doc.text('DISTRIBUIÇÃO POR FORMA DE PAGAMENTO', margem, y2);

  autoTable(doc, {
    startY: y2 + 2.5,
    margin: { left: margem, right: margem },
    theme: 'grid',
    styles: {
      font: 'helvetica',
      fontSize: 7.6,
      cellPadding: 1.8,
      textColor: [30, 41, 59],
      lineColor: [226, 232, 240],
      lineWidth: 0.2
    },
    headStyles: {
      fillColor: [30, 64, 175], // blue-800
      textColor: [255, 255, 255],
      fontStyle: 'bold',
      fontSize: 7.4
    },
    alternateRowStyles: {
      fillColor: [248, 250, 252]
    },
    columnStyles: {
      0: { fontStyle: 'bold', cellWidth: 62 },
      1: { halign: 'center', cellWidth: 36 },
      2: { halign: 'right', cellWidth: 36 },
      3: { halign: 'right', fontStyle: 'bold', cellWidth: 48 }
    },
    head: [['Forma de Pagamento', 'Transações', 'Participação (%)', 'Total Recebido']],
    body: dados.pagamentos.map(p => [
      p.forma,
      p.transacoes.toLocaleString('pt-BR'),
      `${p.percentual.toFixed(1)}%`,
      formatarMoeda(p.total)
    ])
  });

  y2 = ((doc as any).lastAutoTable?.finalY || y2 + 30) + 7;

  // COMPARATIVO POR UNIDADE (NO CONSOLIDADO) OU RESUMO OPERACIONAL
  if (dados.escopo === 'CONSOLIDADO' && dados.porUnidade.length > 0 && y2 < 252) {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.5);
    doc.setTextColor(15, 23, 42);
    doc.text('COMPARATIVO POR UNIDADE', margem, y2);

    autoTable(doc, {
      startY: y2 + 2.5,
      margin: { left: margem, right: margem },
      theme: 'grid',
      styles: {
        font: 'helvetica',
        fontSize: 7.6,
        cellPadding: 1.8,
        textColor: [30, 41, 59],
        lineColor: [226, 232, 240],
        lineWidth: 0.2
      },
      headStyles: {
        fillColor: [6, 95, 70], // emerald-800
        textColor: [255, 255, 255],
        fontStyle: 'bold',
        fontSize: 7.4
      },
      columnStyles: {
        0: { fontStyle: 'bold', cellWidth: 34 },
        1: { halign: 'center', cellWidth: 22 },
        2: { halign: 'center', cellWidth: 26 },
        3: { halign: 'right', cellWidth: 28 },
        4: { halign: 'right', cellWidth: 26 },
        5: { halign: 'right', fontStyle: 'bold', cellWidth: 28 },
        6: { halign: 'right', cellWidth: 18 }
      },
      head: [['Unidade', 'Sessões', 'Atendim.', 'Ticket Médio', 'Retiradas', 'Faturamento', '%']],
      body: dados.porUnidade.map(u => [
        u.unidade,
        String(u.sessoes),
        u.atendimentos.toLocaleString('pt-BR'),
        formatarMoeda(u.ticketMedio),
        formatarMoeda(u.retiradas),
        formatarMoeda(u.faturamento),
        `${u.percentual.toFixed(1)}%`
      ])
    });
  }

  // Rodapé Página 2
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.5);
  doc.setTextColor(148, 163, 184);
  doc.text(`Yama Print PDV • Relatório Anual ${dados.ano} (${escopoTitulo})`, margem, 290);
  doc.text('Página 2 de 2', 210 - margem, 290, { align: 'right' });

  const sufixo = dados.escopo === 'CONSOLIDADO' ? 'CONSOLIDADO' : dados.escopo;
  doc.save(`Relatorio_Anual_YamaPrint_${sufixo}_${dados.ano}.pdf`);
}
