export interface LinhaCurvaAbc {
  lojaId: number;
  lojaNome: string;
  itemId: string;
  sku: string | null;
  titulo: string;
  thumbnail: string | null;
  // Código da família do anúncio no Mercado Livre (liga as cores do mesmo
  // produto). Texto, não número: tem 16 dígitos e arredondaria.
  familiaId: string | null;
  // Retrato do anúncio na última rodada do servidor (a cada 3h). emPromocao =
  // está com preço promocional agora; null = ainda não consultado.
  emPromocao: boolean | null;
  precoAtual: number | null;
  precoCheio: number | null;
  statusAnuncio: string | null;
  unidades: number;
  vendas: number;
  faturamento: number;
  // Margem só das vendas com custo cadastrado; faturamentoComCusto é o
  // faturamento dessas mesmas vendas (base certa pra margem em %).
  margem: number;
  faturamentoComCusto: number;
  unidadesAnterior: number;
  faturamentoAnterior: number;
  // null só em linha criada na tela pra anúncio que gastou Ads e não vendeu.
  ultimaVenda: string | null;
}

export interface CoberturaLoja {
  lojaId: number;
  lojaNome: string;
  diasLidos: number;
  diasLidosAnterior: number;
}

export interface ResultadoCurvaAbc {
  periodo: { de: string; ate: string; dias: number };
  anterior: { de: string; ate: string };
  linhas: LinhaCurvaAbc[];
  cobertura: CoberturaLoja[];
  historicoEmAndamento: boolean;
}

export interface AdsDoAnuncio {
  lojaId: number;
  lojaNome: string;
  itemId: string;
  titulo: string;
  familiaId: string | null;
  emPromocao: boolean | null;
  // Anunciando agora: anúncio ativo dentro de uma campanha ativa.
  ativo: boolean;
  campanhas: string[];
  gasto: number;
  // Vendas que o próprio Mercado Livre atribui ao anúncio pago.
  receitaAds: number;
  cliques: number;
  impressoes: number;
}

export interface ResultadoAdsCurvaAbc {
  anuncios: AdsDoAnuncio[];
  lojasComFalha: string[];
}
