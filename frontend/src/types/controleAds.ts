export type NivelControleAds = "motor" | "atencao" | "sangria" | "sem_dados";

export interface MetaControleAds {
  motorMinimo: number;
  atencaoMinimo: number;
}

export interface DiaControleAds {
  data: string;
  gasto: number;
  receitaAds: number;
  faturamento: number;
}

export interface IndicadoresControleAds {
  gasto: number;
  faturamento: number;
  receitaAtribuida: number;
  roas: number | null;
  lucroAposAds: number | null;
  margemPosAds: number | null;
}

export interface ContaControleAds extends IndicadoresControleAds {
  lojaId: number;
  lojaNome: string;
  nivel: NivelControleAds;
  meta: MetaControleAds;
  metaPadrao: boolean;
  gastoSemVenda: number;
  // As três vendas dos produtos anunciados. Opcionais: uma tela nova pode abrir
  // antes de o servidor novo subir.
  vendaDireta?: number;
  vendaIndireta?: number;
  vendaOrganica?: number;
  vendasSemCusto: number;
  skusSemCusto: string[];
  coberturaCusto: number;
  roasEquilibrio: number | null;
  // Zerado quando não há comparação.
  anterior: IndicadoresControleAds;
  diario: DiaControleAds[];
}

export type TipoAcaoAds = "pausar" | "corrigir" | "crescer" | "manter" | "aguardar" | "parada";

export interface AcaoSugeridaAds {
  tipo: TipoAcaoAds;
  titulo: string;
  motivo: string;
}

export interface CampanhaControleAds {
  lojaId: number;
  lojaNome: string;
  campanhaId: number;
  nome: string;
  status: string;
  gasto: number;
  receita: number;
  cliques: number;
  pedidos: number | null;
  roas: number | null;
  roasObjetivo: number | null;
  orcamento: number | null;
  roasMinimo: number | null;
  lucroAposAds: number | null;
  margemPosAds: number | null;
  margemEstimada: boolean;
  // Contando tudo que os produtos da campanha venderam, com e sem anúncio.
  // Opcionais: uma tela nova pode abrir antes de o servidor novo subir.
  vendaTotal?: number;
  lucroTotal?: number | null;
  parteDoAnuncio?: number | null;
  vendaDireta?: number;
  vendaIndireta?: number;
  vendaOrganica?: number;
  nivel: NivelControleAds;
  acao: AcaoSugeridaAds;
  anterior: { gasto: number; receita: number; roas: number | null } | null;
}

export interface AnuncioDaCampanhaAds {
  itemId: string;
  titulo: string;
  status: string;
  thumbnail: string | null;
  link: string | null;
  cliques: number;
  unidades: number;
  gasto: number;
  receita: number;
  roas: number | null;
  roasMinimo: number | null;
  lucroAposAds: number | null;
  margemEstimada: boolean;
}

export interface DetalheCampanhaControleAds {
  anuncios: AnuncioDaCampanhaAds[];
  totalAnuncios: number;
  disputa: {
    aparece: number;
    perdePorOrcamento: number;
    perdePorPosicao: number;
    roasDoMercado: number | null;
  } | null;
}

export interface LinhaAcaoCampanha {
  campanha: string;
  loja: string;
  roas: number | null;
  roasMinimo: number | null;
  gasto: number | null;
  resultado: number | null;
  acao: string;
}

export interface LinhaGovernancaAds {
  loja: string;
  vendasSemCusto: number;
  skus: string[];
}

export interface PlanoDeAcaoControleAds {
  pensamento: string | null;
  resumo: string;
  regraDaSemana: string;
  cortar: LinhaAcaoCampanha[];
  escalar: LinhaAcaoCampanha[];
  margem: LinhaAcaoCampanha[];
  governanca: LinhaGovernancaAds[];
}

export interface StatusPlanoControleAds {
  permitido: boolean;
}

export interface PainelControleAds {
  inicio: string;
  fim: string;
  anterior: { inicio: string; fim: string };
  emAndamento: boolean;
  metaPadrao: MetaControleAds;
  contas: ContaControleAds[];
  campanhas: CampanhaControleAds[];
  lojasSemLeitura: { lojaId: number; lojaNome: string; motivo: string }[];
}
