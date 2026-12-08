export interface Loja {
  id: number;
  nome: string;
}

export interface PreviewAnuncio {
  itemOriginalId: string;
  tituloOriginal: string;
  categoriaId: string;
  categoriaNome: string;
  preco: number;
  // Preço cheio do original quando ele está em promoção ("preco" é o promocional).
  precoCheio: number | null;
  // Família (cada variação é um anúncio separado): aceita preço por variação.
  familia: boolean;
  moeda: string;
  quantidadeDisponivel: number;
  condicao: string;
  siteId: string;
  fotos: string[];
  numAtributos: number;
  numVariacoes: number;
  // "fotos" de cada variação: na família, as do anúncio daquela variação; no
  // anúncio com variações dentro, as que o original liga àquela variação.
  variacoes: Array<{ index: number; resumo: string; preco: number; fotos: string[] }>;
  frete: { modo: string; freteGratis: boolean; retiradaLocal: boolean };
  descricao: string;
  linkOriginal: string;
  lojaOrigemId: number;
  // Presente quando o anúncio original compete no buy box de um produto de
  // catálogo — habilita a opção de clonar mantendo o vínculo.
  catalogProductId: string | null;
}

export interface ResultadoClone {
  novoItemId: string;
  permalink: string;
  avisos?: string[];
}

export const TIPOS_ANUNCIO = [
  { value: "gold_special", label: "Clássico" },
  { value: "gold_pro", label: "Premium" },
] as const;
