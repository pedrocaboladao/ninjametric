import type { AdsDoAnuncio, LinhaCurvaAbc } from "../types/curvaAbc";

// Regras da Curva ABC, sem nada de tela: juntar o gasto de Ads nas vendas,
// agrupar (por SKU ou por anúncio), ordenar pelo critério escolhido e dar a
// classe de cada item.

export type Agrupamento = "sku" | "mlb";
export type Criterio = "faturamento" | "margem" | "lucro" | "unidades";
// A/B/C = dentro da curva. sem_venda = nada vendido no período (vendeu no
// anterior, ou só gastou Ads). sem_custo = só nos critérios de margem, quando
// nenhuma venda tem custo.
export type Classe = "A" | "B" | "C" | "sem_venda" | "sem_custo";
export type Tendencia = "subindo" | "estavel" | "caindo" | "novo" | "parou" | "nenhuma";

// Variação a partir da qual deixa de ser "estável".
const LIMIAR_TENDENCIA = 20;

// Venda com o Ads do anúncio já encaixado (zero quando não houve gasto).
export interface LinhaComAds extends LinhaCurvaAbc {
  gastoAds: number;
  receitaAds: number;
  cliques: number;
  // Anunciando agora (anúncio ativo em campanha ativa) e em quais campanhas.
  adsAtivo: boolean;
  campanhas: string[];
}

// Encaixa o gasto de Ads de cada anúncio nas linhas de venda dele. Um anúncio
// com variações tem uma linha por SKU: o gasto é dividido entre elas na
// proporção do faturamento, pra a visão por SKU não contar o mesmo gasto duas
// vezes. Anúncio que gastou e não vendeu nada vira uma linha própria — é
// justamente a verba sem retorno que a tela precisa mostrar. Já o que só está
// em campanha, sem gasto e sem venda, não vira linha: seriam milhares de
// linhas zeradas.
export function juntarAds(linhas: LinhaCurvaAbc[], ads: AdsDoAnuncio[]): LinhaComAds[] {
  const adsPorItem = new Map(ads.map((a) => [`${a.lojaId}:${a.itemId}`, a]));
  const faturamentoPorItem = new Map<string, { total: number; linhas: number }>();
  for (const l of linhas) {
    const chave = `${l.lojaId}:${l.itemId}`;
    const atual = faturamentoPorItem.get(chave) ?? { total: 0, linhas: 0 };
    atual.total += l.faturamento;
    atual.linhas += 1;
    faturamentoPorItem.set(chave, atual);
  }

  const resultado: LinhaComAds[] = linhas.map((l) => {
    const chave = `${l.lojaId}:${l.itemId}`;
    const a = adsPorItem.get(chave);
    if (!a) return { ...l, gastoAds: 0, receitaAds: 0, cliques: 0, adsAtivo: false, campanhas: [] };
    const base = faturamentoPorItem.get(chave)!;
    const fatia = base.total > 0 ? l.faturamento / base.total : 1 / base.linhas;
    return { ...l, gastoAds: a.gasto * fatia, receitaAds: a.receitaAds * fatia, cliques: a.cliques * fatia, adsAtivo: a.ativo, campanhas: a.campanhas };
  });

  for (const a of ads) {
    if (a.gasto <= 0 || faturamentoPorItem.has(`${a.lojaId}:${a.itemId}`)) continue;
    resultado.push({
      lojaId: a.lojaId,
      lojaNome: a.lojaNome,
      itemId: a.itemId,
      sku: null,
      titulo: a.titulo,
      thumbnail: null,
      familiaId: a.familiaId,
      emPromocao: a.emPromocao,
      precoAtual: null,
      precoCheio: null,
      statusAnuncio: null,
      unidades: 0,
      vendas: 0,
      faturamento: 0,
      margem: 0,
      faturamentoComCusto: 0,
      unidadesAnterior: 0,
      faturamentoAnterior: 0,
      ultimaVenda: null,
      gastoAds: a.gasto,
      receitaAds: a.receitaAds,
      cliques: a.cliques,
      adsAtivo: a.ativo,
      campanhas: a.campanhas,
    });
  }
  return resultado;
}

export interface ItemCurva {
  chave: string;
  titulo: string;
  thumbnail: string | null;
  sku: string | null;
  quantidadeSkus: number;
  itemIds: string[];
  // Códigos de família dos anúncios do grupo (um só na visão por MLB; por SKU
  // pode haver um por loja).
  familias: string[];
  lojas: string[];
  unidades: number;
  vendas: number;
  faturamento: number;
  margem: number;
  faturamentoComCusto: number;
  unidadesAnterior: number;
  faturamentoAnterior: number;
  ultimaVenda: string | null;
  gastoAds: number;
  receitaAds: number;
  cliques: number;
  // "Agora": quantos anúncios do grupo estão com preço promocional, quantos
  // estão anunciando no Ads e quantos estão pausados. promocaoConhecida = false
  // enquanto o servidor ainda não consultou nenhum deles.
  anunciosEmPromocao: number;
  promocaoConhecida: boolean;
  // Um exemplo de preço promocional do grupo, pra mostrar "de X por Y".
  exemploDePromocao: { de: number; por: number } | null;
  anunciosComAdsAtivo: number;
  campanhas: string[];
  anunciosPausados: number;
  // Preenchidos por classificar():
  valor: number | null;
  classe: Classe;
  posicao: number | null;
  participacao: number | null;
  acumulado: number | null;
  margemPercentual: number | null;
  // Margem que sobra depois de pagar o Ads do período (R$ e % do faturamento).
  lucro: number | null;
  lucroPercentual: number | null;
  // Gasto de Ads como % do faturamento total do item (TACOS).
  pesoAds: number | null;
  variacao: number | null;
  tendencia: Tendencia;
}

export function agrupar(linhas: LinhaComAds[], agrupamento: Agrupamento): ItemCurva[] {
  interface Grupo {
    item: ItemCurva;
    maiorFaturamento: number;
    // O anúncio que mais faturou no grupo: dono do título, da foto e do link.
    principal: string;
    skus: Set<string>;
    itens: Set<string>;
    familias: Set<string>;
    lojas: Set<string>;
    emPromocao: Set<string>;
    comAdsAtivo: Set<string>;
    pausados: Set<string>;
    campanhas: Set<string>;
  }
  const grupos = new Map<string, Grupo>();
  for (const l of linhas) {
    // Por SKU, venda sem SKU não se mistura com outras: fica sozinha no anúncio dela.
    const chave = agrupamento === "sku" && l.sku ? `sku:${l.sku}` : `mlb:${l.lojaId}:${l.itemId}`;
    let g = grupos.get(chave);
    if (!g) {
      g = {
        maiorFaturamento: -1,
        principal: l.itemId,
        skus: new Set(),
        itens: new Set(),
        familias: new Set(),
        lojas: new Set(),
        emPromocao: new Set(),
        comAdsAtivo: new Set(),
        pausados: new Set(),
        campanhas: new Set(),
        item: {
          chave,
          titulo: l.titulo,
          thumbnail: l.thumbnail,
          sku: null,
          quantidadeSkus: 0,
          itemIds: [],
          familias: [],
          lojas: [],
          unidades: 0,
          vendas: 0,
          faturamento: 0,
          margem: 0,
          faturamentoComCusto: 0,
          unidadesAnterior: 0,
          faturamentoAnterior: 0,
          ultimaVenda: l.ultimaVenda,
          gastoAds: 0,
          receitaAds: 0,
          cliques: 0,
          anunciosEmPromocao: 0,
          promocaoConhecida: false,
          exemploDePromocao: null,
          anunciosComAdsAtivo: 0,
          campanhas: [],
          anunciosPausados: 0,
          valor: null,
          classe: "C",
          posicao: null,
          participacao: null,
          acumulado: null,
          margemPercentual: null,
          lucro: null,
          lucroPercentual: null,
          pesoAds: null,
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
    i.gastoAds += l.gastoAds;
    i.receitaAds += l.receitaAds;
    i.cliques += l.cliques;
    if (l.ultimaVenda !== null && (i.ultimaVenda === null || l.ultimaVenda > i.ultimaVenda)) i.ultimaVenda = l.ultimaVenda;
    if (l.sku) g.skus.add(l.sku);
    g.itens.add(l.itemId);
    if (l.familiaId) g.familias.add(l.familiaId);
    g.lojas.add(l.lojaNome);
    // Sets por anúncio: um anúncio com várias cores vem em várias linhas e só
    // pode contar uma vez.
    const anuncio = `${l.lojaId}:${l.itemId}`;
    if (l.emPromocao !== null) i.promocaoConhecida = true;
    if (l.emPromocao) {
      g.emPromocao.add(anuncio);
      if (i.exemploDePromocao === null && l.precoAtual !== null && l.precoCheio !== null) {
        i.exemploDePromocao = { de: l.precoCheio, por: l.precoAtual };
      }
    }
    if (l.adsAtivo) g.comAdsAtivo.add(anuncio);
    if (l.statusAnuncio !== null && l.statusAnuncio !== "active") g.pausados.add(anuncio);
    for (const c of l.campanhas) g.campanhas.add(c);
    // Título e foto do grupo: os do anúncio que mais faturou dentro dele.
    const peso = l.faturamento + l.faturamentoAnterior;
    if (peso > g.maiorFaturamento) {
      g.maiorFaturamento = peso;
      g.principal = l.itemId;
      i.titulo = l.titulo;
      i.thumbnail = l.thumbnail;
    }
  }
  return Array.from(grupos.values()).map((g) => ({
    ...g.item,
    sku: g.skus.size === 1 ? Array.from(g.skus)[0] : null,
    quantidadeSkus: g.skus.size,
    // O principal vem primeiro: é o MLB mostrado na linha e o que o título abre.
    itemIds: [g.principal, ...Array.from(g.itens).filter((id) => id !== g.principal)],
    familias: Array.from(g.familias),
    lojas: Array.from(g.lojas).sort(),
    anunciosEmPromocao: g.emPromocao.size,
    anunciosComAdsAtivo: g.comAdsAtivo.size,
    anunciosPausados: g.pausados.size,
    campanhas: Array.from(g.campanhas).sort(),
  }));
}

export function valorDoCriterio(item: ItemCurva, criterio: Criterio): number | null {
  if (criterio === "faturamento") return item.faturamento;
  if (criterio === "unidades") return item.unidades;
  if (item.faturamentoComCusto <= 0) return null;
  return criterio === "margem" ? item.margem : item.margem - item.gastoAds;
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
      // Sem venda no período: fora da curva. Vendeu mas sem custo: não dá pra
      // dizer. Vendeu e o valor deu zero ou negativo: fim da curva (C).
      classe: item.unidades === 0 ? "sem_venda" : item.valor === null ? "sem_custo" : "C",
    }));

  return [...classificados, ...foraDaCurva].map((item) => {
    const atual = criterio === "unidades" ? item.unidades : item.faturamento;
    const anterior = criterio === "unidades" ? item.unidadesAnterior : item.faturamentoAnterior;
    const variacao = compararComAnterior && anterior > 0 ? ((atual - anterior) / anterior) * 100 : null;
    let tendencia: Tendencia = "estavel";
    if (atual === 0 && anterior === 0) tendencia = "nenhuma";
    else if (compararComAnterior) {
      if (atual === 0) tendencia = "parou";
      else if (anterior === 0) tendencia = "novo";
      else if (variacao !== null && variacao > LIMIAR_TENDENCIA) tendencia = "subindo";
      else if (variacao !== null && variacao < -LIMIAR_TENDENCIA) tendencia = "caindo";
    }
    const temCusto = item.faturamentoComCusto > 0;
    const lucro = temCusto ? item.margem - item.gastoAds : null;
    return {
      ...item,
      margemPercentual: temCusto ? (item.margem / item.faturamentoComCusto) * 100 : null,
      lucro,
      lucroPercentual: lucro !== null ? (lucro / item.faturamentoComCusto) * 100 : null,
      pesoAds: item.faturamento > 0 ? (item.gastoAds / item.faturamento) * 100 : null,
      variacao,
      tendencia,
    };
  });
}

// --- Listas prontas pra campanha ---

export type ChaveLista =
  | "escalar"
  | "sem_anuncio"
  | "ads_comendo"
  | "sem_retorno"
  | "rever"
  | "apostas"
  | "caindo"
  | "parados"
  | "sem_custo";

export interface DefinicaoLista {
  chave: ChaveLista;
  nome: string;
  oQueFazer: string;
  // A lista depende da comparação com o período anterior / do gasto de Ads.
  precisaDeTendencia: boolean;
  precisaDeAds: boolean;
  filtro: (item: ItemCurva, margemSaudavel: number) => boolean;
}

// Abaixo disso, gasto sem venda é ruído: com centenas de variações em campanha,
// quase todo anúncio gasta alguns reais num mês sem vender, e listar todos
// esconderia os que de fato queimam verba (sem esse corte, a lista "Verba sem
// retorno" saía com 1.553 itens em 4 lojas).
const GASTO_RELEVANTE = 30;
const GASTO_RELEVANTE_ROTULO = "R$ 30";

const acimaDe = (valor: number | null, limite: number) => valor !== null && valor >= limite;
const abaixoDe = (valor: number | null, limite: number) => valor !== null && valor < limite;
const naClasse = (i: ItemCurva, ...classes: Classe[]) => classes.includes(i.classe);

export const LISTAS: DefinicaoLista[] = [
  {
    chave: "escalar",
    nome: "Estrelas pra escalar",
    oQueFazer: "Classe A com margem saudável mesmo depois de pagar o Ads. São os candidatos naturais a receber mais verba.",
    precisaDeTendencia: false,
    precisaDeAds: true,
    filtro: (i, s) => naClasse(i, "A") && acimaDe(i.lucroPercentual, s),
  },
  {
    chave: "sem_anuncio",
    nome: "Vendem sem anúncio",
    oQueFazer: "Classe A ou B com margem saudável, sem gasto de Ads no período e sem anúncio ativo agora. Vendem sozinhos: são os primeiros candidatos a uma campanha nova.",
    precisaDeTendencia: false,
    precisaDeAds: true,
    filtro: (i, s) => naClasse(i, "A", "B") && i.gastoAds === 0 && i.anunciosComAdsAtivo === 0 && acimaDe(i.margemPercentual, s),
  },
  {
    chave: "ads_comendo",
    nome: "Ads comendo a margem",
    oQueFazer: "A margem era saudável, mas depois do gasto de Ads fica abaixo dela (ainda positiva). Reduza a verba ou aperte a meta de ACOS da campanha.",
    precisaDeTendencia: false,
    precisaDeAds: true,
    filtro: (i, s) => i.gastoAds > 0 && acimaDe(i.margemPercentual, s) && abaixoDe(i.lucroPercentual, s) && acimaDe(i.lucroPercentual, 0),
  },
  {
    chave: "sem_retorno",
    nome: "Verba sem retorno",
    oQueFazer: `Gastaram ${GASTO_RELEVANTE_ROTULO} ou mais de Ads e não venderam nada no período, ou o gasto passou de toda a margem (prejuízo). Pause o anúncio pago ou corrija o anúncio antes de continuar.`,
    precisaDeTendencia: false,
    precisaDeAds: true,
    filtro: (i) => i.gastoAds >= GASTO_RELEVANTE && (i.unidades === 0 || abaixoDe(i.lucroPercentual, 0)),
  },
  {
    chave: "rever",
    nome: "Vende muito, sobra pouco",
    oQueFazer: "Classe A ou B com margem abaixo da saudável antes mesmo do Ads. Reveja preço ou custo: anunciar aqui só aumenta venda de margem fraca.",
    precisaDeTendencia: false,
    precisaDeAds: false,
    filtro: (i, s) => naClasse(i, "A", "B") && abaixoDe(i.margemPercentual, s),
  },
  {
    chave: "apostas",
    nome: "Apostas",
    oQueFazer: "Classe B ou C com margem saudável e venda subindo (ou produto novo). Bons pra um teste de campanha com verba pequena.",
    precisaDeTendencia: true,
    precisaDeAds: false,
    filtro: (i, s) => naClasse(i, "B", "C") && acimaDe(i.margemPercentual, s) && (i.tendencia === "subindo" || i.tendencia === "novo"),
  },
  {
    chave: "caindo",
    nome: "Perdendo força",
    oQueFazer: "Classe A ou B que caiu mais de 20% contra o período anterior. Vale campanha ou promoção pra recuperar antes que saia da curva.",
    precisaDeTendencia: true,
    precisaDeAds: false,
    filtro: (i) => naClasse(i, "A", "B") && i.tendencia === "caindo",
  },
  {
    chave: "parados",
    nome: "Pararam de vender",
    oQueFazer: "Venderam no período anterior e nada neste. Confira estoque, preço e se o anúncio continua ativo antes de pensar em campanha.",
    precisaDeTendencia: true,
    precisaDeAds: false,
    filtro: (i) => i.tendencia === "parou",
  },
  {
    chave: "sem_custo",
    nome: "Sem custo cadastrado",
    oQueFazer: "Vendem, mas nenhuma venda tem custo na planilha, então a margem é desconhecida. Cadastre o custo antes de decidir verba.",
    precisaDeTendencia: false,
    precisaDeAds: false,
    filtro: (i) => i.faturamento > 0 && i.faturamentoComCusto === 0,
  },
];
