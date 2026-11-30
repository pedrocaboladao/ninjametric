export interface LinhaCurvaAbc {
  lojaId: number;
  lojaNome: string;
  itemId: string;
  sku: string | null;
  titulo: string;
  thumbnail: string | null;
  unidades: number;
  vendas: number;
  faturamento: number;
  // Margem só das vendas com custo cadastrado; faturamentoComCusto é o
  // faturamento dessas mesmas vendas (base certa pra margem em %).
  margem: number;
  faturamentoComCusto: number;
  unidadesAnterior: number;
  faturamentoAnterior: number;
  ultimaVenda: string;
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
