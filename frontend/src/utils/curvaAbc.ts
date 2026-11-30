import type { LinhaCurvaAbc } from "../types/curvaAbc";

// Regras da Curva ABC, sem nada de tela: agrupar as vendas (por SKU ou por
// anúncio), ordenar pelo critério escolhido e dar a classe de cada item.

export type Agrupamento = "sku" | "mlb";
export type Criterio = "faturamento" | "margem" | "unidades";
// A/B/C = dentro da curva. sem_venda = vendeu no período anterior e nada no
// atual. sem_custo = só no critério margem, quando nenhuma venda tem custo.
export type Classe = "A" | "B" | "C" | "sem_venda" | "sem_custo";
export type Tendencia = "subindo" | "estavel" | "caindo" | "novo" | "parou";

// Variação a partir da qual deixa de ser "estável".
const LIMIAR_TENDENCIA = 20;

export interface ItemCurva {
  chave: string;
  titulo: string;
  thumbnail: string | null;
  sku: string | null;
  quantidadeSkus: number;
  itemIds: string[];
  lojas: string[];
  unidades: number;
  vendas: number;
  faturamento: number;
  margem: number;
  faturamentoComCusto: number;
  unidadesAnterior: number;
  faturamentoAnterior: number;
  ultimaVenda: string;
  // Preenchidos por classificar():
  valor: number | null;
  classe: Classe;
  posicao: number | null;
  participacao: number | null;
  acumulado: number | null;
  margemPercentual: number | null;
  variacao: number | null;
  tendencia: Tendencia;
}

export function agrupar(linhas: LinhaCurvaAbc[], agrupamento: Agrupamento): ItemCurva[] {
  const grupos = new Map<string, { item: ItemCurva; maiorFaturamento: number; skus: Set<string>; itens: Set<string>; lojas: Set<string> }>();
  for (const l of linhas) {
    // Por SKU, venda sem SKU não se mistura com outras: fica sozinha no anúncio dela.
    const chave = agrupamento === "sku" && l.sku ? `sku:${l.sku}` : `mlb:${l.lojaId}:${l.itemId}`;
    let g = grupos.get(chave);
    if (!g) {
      g = {
        maiorFaturamento: -1,
        skus: new Set(),
        itens: new Set(),
        lojas: new Set(),
        item: {
          chave,
          titulo: l.titulo,
          thumbnail: l.thumbnail,
          sku: null,
          quantidadeSkus: 0,
          itemIds: [],
          lojas: [],
          unidades: 0,
          vendas: 0,
          faturamento: 0,
          margem: 0,
          faturamentoComCusto: 0,
          unidadesAnterior: 0,
          faturamentoAnterior: 0,
          ultimaVenda: l.ultimaVenda,
          valor: null,
          classe: "C",
          posicao: null,
          participacao: null,
          acumulado: null,
          margemPercentual: null,
          variacao: null,
          tendencia: "estavel",
        },
      };
      grupos.set(chave, g);
    }
    const i = g.item;
    i.unidades += l.unidades;
    i.vendas += l.vendas;
    i.faturamento += l.faturamento;
    i.margem += l.margem;
    i.faturamentoComCusto += l.faturamentoComCusto;
    i.unidadesAnterior += l.unidadesAnterior;
    i.faturamentoAnterior += l.faturamentoAnterior;
    if (l.ultimaVenda > i.ultimaVenda) i.ultimaVenda = l.ultimaVenda;
    if (l.sku) g.skus.add(l.sku);
    g.itens.add(l.itemId);
    g.lojas.add(l.lojaNome);
    // Título e foto do grupo: os do anúncio que mais faturou dentro dele.
    const peso = l.faturamento + l.faturamentoAnterior;
    if (peso > g.maiorFaturamento) {
      g.maiorFaturamento = peso;
      i.titulo = l.titulo;
      i.thumbnail = l.thumbnail;
    }
  }
  return Array.from(grupos.values()).map((g) => ({
    ...g.item,
    sku: g.skus.size === 1 ? Array.from(g.skus)[0] : null,
    quantidadeSkus: g.skus.size,
    itemIds: Array.from(g.itens),
    lojas: Array.from(g.lojas).sort(),
  }));
}

export function valorDoCriterio(item: ItemCurva, criterio: Criterio): number | null {
  if (criterio === "faturamento") return item.faturamento;
  if (criterio === "unidades") return item.unidades;
  return item.faturamentoComCusto > 0 ? item.margem : null;
}

// corteA/corteB em % acumulada (80 e 95 = A até 80%, B até 95%, C o resto).
// Um item é da classe em que a curva estava ANTES dele — o que cruza o corte
// ainda pertence à classe de cima, senão a classe A nunca chegaria nos 80%.
// compararComAnterior = false quando o período anterior ainda não tem histórico
// completo: a tendência não é calculada pra não chamar de "novo" o que só
// não foi lido ainda.
export function classificar(
  itens: ItemCurva[],
  criterio: Criterio,
  corteA: number,
  corteB: number,
  compararComAnterior: boolean
): ItemCurva[] {
  const comValor = itens.map((item) => ({ ...item, valor: valorDoCriterio(item, criterio) }));
  const naCurva = comValor.filter((i) => i.valor !== null && i.valor > 0).sort((a, b) => (b.valor as number) - (a.valor as number));
  const total = naCurva.reduce((s, i) => s + (i.valor as number), 0);

  let acumuladoAntes = 0;
  const classificados: ItemCurva[] = naCurva.map((item, indice) => {
    const participacao = ((item.valor as number) / total) * 100;
    const classe: Classe = acumuladoAntes < corteA ? "A" : acumuladoAntes < corteB ? "B" : "C";
    acumuladoAntes += participacao;
    return { ...item, classe, posicao: indice + 1, participacao, acumulado: Math.min(acumuladoAntes, 100) };
  });

  const foraDaCurva: ItemCurva[] = comValor
    .filter((i) => i.valor === null || i.valor <= 0)
    .map((item) => ({
      ...item,
      // Vendeu e deu margem zero ou negativa: fica no fim da curva (C). Sem
      // venda no período: fora dela. Sem custo: não dá pra dizer.
      classe: item.valor === null ? "sem_custo" : item.unidades === 0 ? "sem_venda" : "C",
    }));

  return [...classificados, ...foraDaCurva].map((item) => {
    const atual = criterio === "unidades" ? item.unidades : item.faturamento;
    const anterior = criterio === "unidades" ? item.unidadesAnterior : item.faturamentoAnterior;
    const variacao = compararComAnterior && anterior > 0 ? ((atual - anterior) / anterior) * 100 : null;
    let tendencia: Tendencia = "estavel";
    if (compararComAnterior) {
      if (atual === 0 && anterior > 0) tendencia = "parou";
      else if (anterior === 0 && atual > 0) tendencia = "novo";
      else if (variacao !== null && variacao > LIMIAR_TENDENCIA) tendencia = "subindo";
      else if (variacao !== null && variacao < -LIMIAR_TENDENCIA) tendencia = "caindo";
    }
    return {
      ...item,
      margemPercentual: item.faturamentoComCusto > 0 ? (item.margem / item.faturamentoComCusto) * 100 : null,
      variacao,
      tendencia,
    };
  });
}

// --- Listas prontas pra campanha ---

export type ChaveLista = "escalar" | "rever" | "apostas" | "caindo" | "parados" | "sem_custo";

export interface DefinicaoLista {
  chave: ChaveLista;
  nome: string;
  oQueFazer: string;
  // precisaDeTendencia: a lista depende da comparação com o período anterior.
  precisaDeTendencia: boolean;
  filtro: (item: ItemCurva, margemSaudavel: number) => boolean;
}

const temMargemBoa = (i: ItemCurva, saudavel: number) => i.margemPercentual !== null && i.margemPercentual >= saudavel;
const temMargemFraca = (i: ItemCurva, saudavel: number) => i.margemPercentual !== null && i.margemPercentual < saudavel;

export const LISTAS: DefinicaoLista[] = [
  {
    chave: "escalar",
    nome: "Estrelas pra escalar",
    oQueFazer: "Classe A com margem saudável. São os candidatos naturais a receber mais verba de anúncio.",
    precisaDeTendencia: false,
    filtro: (i, s) => i.classe === "A" && temMargemBoa(i, s),
  },
  {
    chave: "rever",
    nome: "Vende muito, sobra pouco",
    oQueFazer: "Classe A ou B com margem abaixo da saudável. Antes de pôr verba, reveja preço ou custo: anunciar aqui só aumenta venda de margem fraca.",
    precisaDeTendencia: false,
    filtro: (i, s) => (i.classe === "A" || i.classe === "B") && temMargemFraca(i, s),
  },
  {
    chave: "apostas",
    nome: "Apostas",
    oQueFazer: "Classe B ou C com margem saudável e venda subindo (ou produto novo). Bons pra um teste de campanha com verba pequena.",
    precisaDeTendencia: true,
    filtro: (i, s) => (i.classe === "B" || i.classe === "C") && temMargemBoa(i, s) && (i.tendencia === "subindo" || i.tendencia === "novo"),
  },
  {
    chave: "caindo",
    nome: "Perdendo força",
    oQueFazer: "Classe A ou B que caiu mais de 20% contra o período anterior. Vale campanha ou promoção pra recuperar antes que saia da curva.",
    precisaDeTendencia: true,
    filtro: (i) => (i.classe === "A" || i.classe === "B") && i.tendencia === "caindo",
  },
  {
    chave: "parados",
    nome: "Pararam de vender",
    oQueFazer: "Venderam no período anterior e nada neste. Confira estoque, preço e se o anúncio continua ativo antes de pensar em campanha.",
    precisaDeTendencia: true,
    filtro: (i) => i.tendencia === "parou",
  },
  {
    chave: "sem_custo",
    nome: "Sem custo cadastrado",
    oQueFazer: "Vendem, mas nenhuma venda tem custo na planilha, então a margem é desconhecida. Cadastre o custo antes de decidir verba.",
    precisaDeTendencia: false,
    filtro: (i) => i.faturamento > 0 && i.faturamentoComCusto === 0,
  },
];
