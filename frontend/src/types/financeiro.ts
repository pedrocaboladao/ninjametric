export interface VendaFinanceira {
  orderId: number;
  itemId: string;
  dataCriacao: string;
  lojaId: number;
  lojaNome: string;
  titulo: string;
  sku: string | null;
  thumbnail: string | null;
  // Foto da cor vendida (anúncio com as cores dentro do mesmo MLB). Nulo
  // quando o anúncio não tem variação: aí a capa (`thumbnail`) já é a certa.
  fotoVariacao: string | null;
  valorUnitario: number;
  quantidade: number;
  receitaTotal: number;
  custoTotal: number | null;
  taxaMlTotal: number;
  freteVendedorTotal: number | null;
  freteCompradorTotal: number | null;
  impostoTotal: number;
  margemContribuicao: number | null;
  margemPercentual: number | null;
}

export interface ResumoPedidos {
  totalPedidos: number;
  pedidosAprovados: number;
  pedidosCancelados: number;
}

export interface LojaComFalha {
  lojaId: number;
  lojaNome: string;
}

export interface ResultadoFinanceiro {
  vendas: VendaFinanceira[];
  resumoPedidos: ResumoPedidos;
  gastoAdsTotal: number;
  lojasComFalha: LojaComFalha[];
}

export interface DetalheEquilibrio {
  label: string;
  valor: number;
}

export interface PontoEquilibrio {
  margemAposAds: number;
  custoFixoMensal: number;
  diasDecorridos: number;
  diasNoMes: number;
  projecaoFechamento: number;
  percentualAtingido: number | null;
  detalhamento: DetalheEquilibrio[];
}

export interface LinhaRelatorioEquilibrio {
  lojaId: number;
  lojaNome: string;
  margemAposAds: number;
  custoFixoMensal: number;
  projecaoFechamento: number;
  percentualAtingido: number | null;
}
