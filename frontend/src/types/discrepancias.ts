export interface Discrepancia {
  id: number;
  usuarioId: number | null;
  usuarioNome: string | null;
  lojaId: number | null;
  lojaNome: string | null;
  link: string;
  mlb: string;
  sku: string | null;
  titulo: string | null;
  preco: number | null;
  criadoEm: string;
  resposta: string | null;
}

// Uma das lojas nossas que vendem na mesma página de catálogo — a tela
// pergunta de qual é a discrepância quando o link não diz.
export interface OpcaoDeLoja {
  lojaId: number;
  lojaNome: string;
  mlb: string;
  preco: number;
  tipo: string | null;
}

export interface VendaRecente {
  margemPercentual: number | null;
  dataVenda: string;
  valorUnitario: number;
}

export interface PrecoOficial {
  classico: number;
  premium: number;
  shopee: number;
}

export interface UltimasVendasResposta {
  vendas: VendaRecente[];
  totalUltimos30Dias: number;
  precoOficial: PrecoOficial | null;
}

export interface RankingUsuarioDiscrepancias {
  usuarioId: number;
  nome: string;
  quantidade: number;
}

export interface LojaMaisDiscrepante {
  lojaId: number;
  nome: string;
  quantidade: number;
}

export interface RankingDiscrepancias {
  usuarios: RankingUsuarioDiscrepancias[];
  lojaMaisDiscrepante: LojaMaisDiscrepante | null;
}

export interface DiscrepanciaCorrigida {
  id: number;
  mlb: string;
  sku: string | null;
  titulo: string | null;
  link: string;
  lojaId: number | null;
  lojaNome: string | null;
  preco: number | null;
  usuarioNome: string | null;
  corrigidoEm: string;
}
