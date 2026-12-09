import { listLojas } from "./tokenStore";
import { pool } from "../db/pool";
import { searchOrders, getCustoFreteDoEnvio, getItemsBasicInfo, MlOrder, type MlItemBasicInfo } from "./mercadoLivreApi";
import { listarProdutos } from "./produtosService";
import { janelaUltimosDias, janelaEntre, janelaMesAtual } from "./dateUtils";
import { obterGastoAdsHistorico, obterGastoAdsHistoricoPorLoja } from "./adsService";
import { listarVendasFinanceirasShopee, listarLojasComShopee } from "./financeiroShopeeService";
import { obterGastoAdsShopeePorLoja } from "./shopeeAdsService";

const STATUS_VALIDOS = new Set(["paid", "confirmed"]);
const STATUS_CANCELADO = "cancelled";
const DIAS_JANELA = 7;

// A planilha de produtos às vezes tem o SKU digitado sem acento (ex.:
// "CAMURCA") enquanto o Mercado Livre tem o SKU real com acento
// ("CAMURÇA") — mesma peça, grafias diferentes. Normaliza (maiúsculas +
// remove acento) tanto na hora de indexar a planilha quanto na hora de
// procurar o SKU da venda, pra essas duas grafias baterem.
export function normalizarSku(sku: string): string {
  return sku
    .toLowerCase()
    .replace(/á/g, "a")
    .replace(/à/g, "a")
    .replace(/ã/g, "a")
    .replace(/â/g, "a")
    .replace(/ä/g, "a")
    .replace(/é/g, "e")
    .replace(/è/g, "e")
    .replace(/ê/g, "e")
    .replace(/ë/g, "e")
    .replace(/í/g, "i")
    .replace(/ì/g, "i")
    .replace(/î/g, "i")
    .replace(/ï/g, "i")
    .replace(/ó/g, "o")
    .replace(/ò/g, "o")
    .replace(/õ/g, "o")
    .replace(/ô/g, "o")
    .replace(/ö/g, "o")
    .replace(/ú/g, "u")
    .replace(/ù/g, "u")
    .replace(/û/g, "u")
    .replace(/ü/g, "u")
    .replace(/ç/g, "c")
    .replace(/ñ/g, "n")
    .trim()
    .toUpperCase()
    // Ignora só hífen/espaço/barra — separadores cosméticos de verdade na
    // convenção de SKU das lojas ("BRILHACOR-16LTS" = "BRILHACOR 16LTS").
    // NÃO mexe no ponto: ele é decimal, muda o número — "INGAFLEX-3.6KG"
    // (produto de 3,6kg) virava igual a "INGAFLEX-36KG" (produto de 36kg,
    // custo 7x maior) quando o ponto também era removido. Bug real, achado
    // comparando com a planilha de custos de verdade: 56 grupos de SKU
    // colidindo com custo errado por causa disso.
    .replace(/[\s\-/]+/g, "");
}

// Arredonda pra cima no meio-a-meio (ex.: 42,995 -> 43,00), igual à
// convenção do sistema externo — o toFixed nativo do JS erra esse caso
// específico (42.995.toFixed(2) dá "42.99" em vez de "43.00", porque o
// número não é representável exatamente em ponto flutuante binário; o
// pequeno epsilon somado antes corrige isso sem afetar nenhum outro valor).
function arredondarCentavos(valor: number): number {
  return Math.round((valor + 1e-9) * 100) / 100;
}

// TEMP: os 2 pedidos de 02/08/2026 abaixo já saíram com a grafia antiga do
// SKU ("RESIFLEX-18KG-MARROM-TELHA") antes da correção no anúncio do
// Mercado Livre — pedido feito não muda de SKU depois, só as vendas novas
// já saem com a grafia certa (que já está na planilha). É só pra esses 2
// pedidos históricos baterem no gráfico de hoje; pode remover depois.
const CUSTO_MANUAL_TEMP_POR_PEDIDO: Record<number, number> = {
  2000017713022558: 110,
  2000017713024336: 110,
};

// SKU antigo → SKU novo da Tabela de Preços (07/12/2026). Pedido feito não
// muda de SKU: as vendas de antes da troca dos anúncios (a maioria da Maringá
// Full, ago–set) ficaram com a grafia antiga e saíam "sem custo". Só serve
// pra ACHAR O CUSTO — o custo continua vindo da Tabela, e o SKU da venda não
// é trocado (quem lê o SKU, como a conferência da Fábrica, vê o original).
// SILICONEHYDRO-3.6L-INCOLOR é o RESINAHYD-3.6L-INCOLOR (confirmado pelo Hudson em 08/12).
const SKU_ANTIGO_PARA_NOVO: Record<string, string> = Object.fromEntries(
  [
    ...[
      "CONFETT1", "CONFETT2", "CINZA", "OUROIMPERIAL", "BRANCO", "CARVALHO",
      "PRETO", "BLACKIMPERIAL", "BRAZA", "OUROPRETO", "DUBAI",
    ].map((cor) => [`PEDRANATURAL-REV-20KG-PRIMER900ML-${cor}`, `PEDRAREVCOLLOR-20KG-PRIMER900ML-${cor}`]),
    ["RECICLADA-18L-CINZA", "RECICLADA-18L-CINZAMEDIO"],
    ["RESIFLEX-18KG+50M-PALHA", "RESIFLEX-18KG-50M-PALHA"],
    ["BRILHACOR-16L-CINZA", "BRILHACOR-16L-CINZAMEDIO"],
    ["BRILHATELHA-3.6-MARROM", "BRILHATELHA-3.6L-MARROM"],
    ["BRILHATELHA-3.6-VERMELHOXIDO", "BRILHATELHA-3.6L-VERMELHOXIDO"],
    ["SILICONEHYDRO-3.6L-INCOLOR", "RESINAHYD-3.6L-INCOLOR"],
    // Collor Mix (08/12) — mesmas decisões do Nivelar do Mercado Turbo de 07/12.
    // Piso 16L sem "EMBORRACHADO"; CINZA é o CINZAMEDIO.
    ...["AZUL", "CHUMBO", "CINZAMEDIO", "CONCRETO", "MARROM", "PRETO", "VERDE", "VERMELHOXIDO"].map(
      (cor) => [`RESIFLEXPISO-16L-${cor}`, `RESIFLEXPISO-EMBORRACHADO-16L-${cor}`]
    ),
    ["RESIFLEXPISO-16L-CINZA", "RESIFLEXPISO-EMBORRACHADO-16L-CINZAMEDIO"],
    // Primer: o anúncio vende por cor, a Tabela cadastra por combo.
    ...["INGA", "REVCOLLOR", "RESIFLEX"].flatMap((marca) =>
      ["900ML", "3.6L"].flatMap((tam) =>
        Object.entries({
          CINZA: 1, CONFETT2: 1, NEBRASKA: 1,
          CONFETT1: 2, BRANCO: 2, DUBAI: 2,
          OUROPRETO: 3,
          BRAZA: 4, PRETO: 4, BLACKESTRELADO: 4, BLACKIMPERIAL: 4,
          PALHA: 5, OUROIMPERIAL: 5, CARVALHO: 5, BARCELONA: 5,
        }).map(([cor, combo]) => [`PRIMER${marca}-${tam}-${cor}`, `PRIMER${marca}-${tam}-COMBO${combo}`])
      )
    ),
    // Lixa no formato antigo do anúncio (com furo e sem furo custam igual).
    ["SA331-POL5-KIT10-GRAO1500", "SA331-SF-P5-K10-G1500"],
  ].map(([antigo, novo]) => [normalizarSku(antigo), novo])
);

function custoDoSku(custoPorSku: Map<string, number | null>, sku: string): number | null {
  const chave = normalizarSku(sku);
  const direto = custoPorSku.get(chave);
  if (direto !== undefined && direto !== null) return direto;
  const novo = SKU_ANTIGO_PARA_NOVO[chave];
  return novo ? custoPorSku.get(normalizarSku(novo)) ?? null : null;
}

export interface VendaFinanceira {
  orderId: number;
  itemId: string;
  dataCriacao: string;
  lojaId: number;
  lojaNome: string;
  titulo: string;
  sku: string | null;
  thumbnail: string | null;
  // Foto da cor que foi vendida, quando o anúncio tem as cores dentro do mesmo
  // MLB. `thumbnail` é sempre a capa do anúncio, e a capa pode ser de outra
  // cor. Nulo em anúncio sem variação (a capa já é a foto certa).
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

// Contagem de pedidos por status na janela pesquisada — vem do mesmo
// resultado de busca dos pedidos (só olhamos os já pagos/confirmados pra
// montar a lista de vendas, mas os outros status já vieram junto).
export interface ResumoPedidos {
  totalPedidos: number;
  pedidosAprovados: number;
  pedidosCancelados: number;
  valorCancelado: number;
}

export interface LojaComFalha {
  lojaId: number;
  lojaNome: string;
}

export interface ResultadoFinanceiro {
  vendas: VendaFinanceira[];
  resumoPedidos: ResumoPedidos;
  gastoAdsTotal: number;
  // Lojas cujo pedido de vendas falhou (token vencido, rate limit do ML
  // etc.) e por isso ficaram de fora do resumo/total — sem isso, o número
  // final parece completo mas pode estar faltando loja, em silencio.
  lojasComFalha: LojaComFalha[];
}

async function comConcorrenciaLimitada<T, R>(itens: T[], limite: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const resultados: R[] = new Array(itens.length);
  let indice = 0;
  async function worker() {
    while (indice < itens.length) {
      const i = indice++;
      resultados[i] = await fn(itens[i]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limite, itens.length) }, worker));
  return resultados;
}

// Endereço da miniatura de uma foto do anúncio, a partir do id dela. As fotos
// vêm no tamanho grande (`...-O.jpg`); a miniatura é o mesmo endereço com `-I`
// (conferido: é assim que o próprio `thumbnail` do anúncio vem). Se a foto não
// estiver na lista do anúncio, monta o endereço pelo id — o Mercado Livre
// responde a mesma imagem em .jpg ou .webp.
function miniaturaDaFoto(
  pictureId: string | undefined,
  fotos: Array<{ id: string; url?: string; secure_url?: string }> | undefined
): string | null {
  if (!pictureId) return null;
  const foto = fotos?.find((f) => f.id === pictureId);
  const endereco = foto?.secure_url ?? foto?.url;
  if (endereco && /-O\.[a-z]+$/i.test(endereco)) {
    return endereco.replace(/^http:/, "https:").replace(/-O(\.[a-z]+)$/i, "-I$1");
  }
  return `https://http2.mlstatic.com/D_${pictureId}-I.jpg`;
}

// Cache curto: é um feed de atividade recente, não precisa reprocessar tudo
// a cada requisição, mas também não faz sentido guardar por horas como o
// diagnóstico de promoções (que é mais "foto do dia").
const CACHE_TTL_MS = 15 * 60 * 1000;
const cache = new Map<string, { data: ResultadoFinanceiro; expiraEm: number }>();

export async function listarVendasFinanceiras(
  lojaIdFiltro?: number,
  lojasPermitidas?: number[],
  dataInicio?: string,
  dataFim?: string,
  forcarAtualizacao = false,
  // false = não guarda o resultado no cache em memória. Pra quem varre muitas
  // janelas diferentes em segundo plano (histórico da Curva ABC): cada janela
  // é uma chave nova que ninguém vai reler, e o cache nunca apaga chave velha.
  guardarNoCache = true
): Promise<ResultadoFinanceiro> {
  const lojas = (await listLojas()).filter(
    (l) =>
      l.ml_user_id !== null &&
      (lojaIdFiltro === undefined || l.id === lojaIdFiltro) &&
      (lojasPermitidas === undefined || lojasPermitidas.includes(l.id))
  );

  const chaveCache = `${lojas
    .map((l) => l.id)
    .sort((a, b) => a - b)
    .join(",")}|${dataInicio ?? ""}|${dataFim ?? ""}`;
  const emCache = cache.get(chaveCache);
  if (!forcarAtualizacao && emCache && emCache.expiraEm > Date.now()) {
    return emCache.data;
  }

  const janela = dataInicio && dataFim ? janelaEntre(dataInicio, dataFim) : janelaUltimosDias(DIAS_JANELA);

  const lojasComFalha: LojaComFalha[] = [];

  const [produtos, ordersPorLoja, gastoAdsTotal] = await Promise.all([
    listarProdutos(forcarAtualizacao),
    Promise.all(
      lojas.map(async (loja) => {
        // Uma loja com erro (token vencido, rate limit do ML, item
        // descontinuado etc.) nao pode derrubar o feed financeiro das
        // outras — mesmo principio ja aplicado na descoberta de promocoes.
        // Mas o numero final nao pode parecer completo quando faltou loja:
        // registra em lojasComFalha pra aparecer um aviso na tela.
        let orders: MlOrder[] = [];
        try {
          orders = await searchOrders(loja.id, loja.ml_user_id as number, janela.inicioDia, janela.agora);
        } catch (err) {
          console.error(`Falha ao buscar pedidos da loja ${loja.nome} (${loja.id}), seguindo sem ela:`, err);
          lojasComFalha.push({ lojaId: loja.id, lojaNome: loja.nome });
        }
        return {
          lojaId: loja.id,
          lojaNome: loja.nome,
          impostoPercentual: loja.imposto_percentual,
          orders,
        };
      })
    ),
    // Gasto de Ads não é por venda (é por campanha/dia), por isso não entra
    // na margem de cada linha da tabela — só no total da janela, pra dar uma
    // ideia de margem "depois do investimento em publicidade" sem misturar
    // com o custo fixo (que ainda não existe no sistema, vai entrar só no DRE).
    // Vem do histórico salvo (imune a campanhas excluídas), não da API ao vivo.
    obterGastoAdsHistorico(lojaIdFiltro, lojasPermitidas, dataInicio, dataFim),
  ]);

  const custoPorSku = new Map(produtos.map((p) => [normalizarSku(p.sku), p.custo]));

  const todosOsPedidos = ordersPorLoja.flatMap((l) => l.orders);
  const pedidosCancelados = todosOsPedidos.filter((o) => o.status === STATUS_CANCELADO);
  const resumoPedidos: ResumoPedidos = {
    totalPedidos: todosOsPedidos.length,
    pedidosAprovados: todosOsPedidos.filter((o) => STATUS_VALIDOS.has(o.status)).length,
    pedidosCancelados: pedidosCancelados.length,
    valorCancelado: pedidosCancelados.reduce((soma, o) => soma + Number(o.total_amount), 0),
  };

  // Pedidos válidos (pagos/confirmados) de todas as lojas, achatados numa
  // lista só, pra buscar o frete de cada um com paralelismo limitado — sem
  // isso, uma janela com muitos pedidos ficaria lenta (uma chamada de frete
  // por pedido, sequencial).
  const pedidosValidos: { loja: (typeof ordersPorLoja)[number]; order: MlOrder }[] = [];
  for (const l of ordersPorLoja) {
    for (const o of l.orders.filter((x: MlOrder) => STATUS_VALIDOS.has(x.status))) {
      pedidosValidos.push({ loja: l, order: o });
    }
  }

  // Miniatura por item — busca em lote (getItemsBasicInfo já pagina de 20 em
  // 20 por loja), não uma chamada por venda. Agrupado por loja porque o
  // token de acesso é por loja, mesmo a rota de multiget sendo dado público.
  const itemIdsPorLoja = new Map<number, Set<string>>();
  for (const { loja, order } of pedidosValidos) {
    const set = itemIdsPorLoja.get(loja.lojaId) ?? new Set<string>();
    for (const item of order.order_items) set.add(item.item.id);
    itemIdsPorLoja.set(loja.lojaId, set);
  }
  const thumbnailPorItem = new Map<string, string | null>();
  // SKU ATUAL do anúncio (e de cada variação). O pedido guarda o SKU de quando
  // a venda foi feita; se o SKU estava errado/vazio e foi corrigido depois, o
  // pedido antigo continuaria "sem custo" pra sempre. Já temos o item na mão
  // (mesma busca da miniatura), então usamos o SKU atual como segunda chance.
  const skuAtualPorItem = new Map<string, string>();
  const skuAtualPorVariacao = new Map<string, string>();
  const fotoPorVariacao = new Map<string, string>();
  // Anúncios que o Mercado Livre devolveu de fato (pra saber quem ficou de fora).
  const itensLidos = new Set<string>();

  function guardarDadosDosItens(info: Map<string, MlItemBasicInfo>) {
    // O Mercado Livre devolve thumbnail em http:// — o painel é servido
    // em https, então o navegador bloqueia como conteúdo misto. mlstatic
    // aceita https normalmente, só troca o protocolo.
    for (const [itemId, i] of info) {
      itensLidos.add(itemId);
      thumbnailPorItem.set(itemId, i.thumbnail ? i.thumbnail.replace(/^http:/, "https:") : null);
      if (i.seller_custom_field) skuAtualPorItem.set(itemId, i.seller_custom_field);
      for (const v of i.variations ?? []) {
        const skuVariacao =
          v.attributes?.find((a) => a.id === "SELLER_SKU")?.value_name ?? v.seller_custom_field ?? null;
        if (skuVariacao) skuAtualPorVariacao.set(`${itemId}:${v.id}`, skuVariacao);
        const foto = miniaturaDaFoto(v.picture_ids?.[0], i.pictures);
        if (foto) fotoPorVariacao.set(`${itemId}:${v.id}`, foto);
      }
    }
  }

  const [fretesPorPedido] = await Promise.all([
    comConcorrenciaLimitada(pedidosValidos, 15, async ({ loja, order }) => {
      if (!order.shipping?.id) return { vendedor: null, comprador: null, itensNoEnvio: 1 };
      return getCustoFreteDoEnvio(loja.lojaId, order.shipping.id);
    }),
    Promise.all(
      Array.from(itemIdsPorLoja.entries()).map(async ([lojaId, ids]) => {
        guardarDadosDosItens(await getItemsBasicInfo(lojaId, Array.from(ids)));
      })
    ),
  ]);

  // Repescagem. Com muitas lojas juntas, o Mercado Livre recusa parte dos lotes
  // de anúncios e `getItemsBasicInfo` devolve só o que conseguiu, sem avisar
  // (medido em 09/12/2026: "todas as lojas" num dia, 162 de 776 vendas sem
  // foto, em 8 das 23 lojas; a mesma loja pedida sozinha vinha completa). Quem
  // faltou é pedido de novo aqui, depois que as leituras de frete terminaram e
  // poucas lojas por vez. Sem falta, não custa nada.
  const faltando = Array.from(itemIdsPorLoja.entries())
    .map(([lojaId, ids]) => ({ lojaId, ids: Array.from(ids).filter((id) => !itensLidos.has(id)) }))
    .filter((l) => l.ids.length > 0);
  if (faltando.length > 0) {
    await comConcorrenciaLimitada(faltando, 3, async ({ lojaId, ids }) => {
      try {
        guardarDadosDosItens(await getItemsBasicInfo(lojaId, ids));
      } catch (err) {
        console.error(`Falha na repescagem dos anúncios da loja ${lojaId}:`, err);
      }
    });
    // Último recurso, só pra foto: a capa que a Curva ABC guardou do anúncio.
    // Não tem a foto da cor nem o SKU atual, mas a linha não fica sem imagem.
    const aindaSemFoto = faltando.flatMap((l) => l.ids).filter((id) => !itensLidos.has(id));
    if (aindaSemFoto.length > 0) {
      console.error(`Feed financeiro: ${aindaSemFoto.length} anúncio(s) sem leitura no Mercado Livre, usando a capa guardada.`);
      try {
        const { rows } = await pool.query<{ item_id: string; thumbnail: string }>(
          "SELECT item_id, thumbnail FROM curva_abc_itens WHERE item_id = ANY($1::text[]) AND thumbnail IS NOT NULL",
          [aindaSemFoto]
        );
        for (const r of rows) thumbnailPorItem.set(r.item_id, r.thumbnail.replace(/^http:/, "https:"));
      } catch (err) {
        console.error("Falha ao buscar capas guardadas:", err);
      }
    }
  }

  const vendas: VendaFinanceira[] = [];
  pedidosValidos.forEach(({ loja, order }, indice) => {
    const freteDoPedido = fretesPorPedido[indice];
    // O list_cost/cost do envio é do ENVIO inteiro, não do pedido — quando
    // dois pedidos diferentes (ex.: cores diferentes do mesmo produto) vão
    // despachados juntos, os dois compartilham o mesmo envio e o mesmo
    // list_cost cheio (confirmado com um pedido real). Por isso rateia pelo
    // total de itens do ENVIO (itensNoEnvio), não pelos itens do pedido —
    // dividir só pelos itens do pedido fazia um pedido "levar" o frete que
    // devia ser dividido com outro.
    const freteVendedorAlocado =
      freteDoPedido.vendedor !== null ? freteDoPedido.vendedor / freteDoPedido.itensNoEnvio : null;
    // Frete comprador é só informativo (não entra na margem) — arredonda por
    // pedido pra bater com a convenção do sistema externo, em vez de manter
    // a fração exata como fazemos no frete vendedor (que afeta a margem).
    const freteCompradorAlocado =
      freteDoPedido.comprador !== null
        ? arredondarCentavos(freteDoPedido.comprador / freteDoPedido.itensNoEnvio)
        : null;

    for (const item of order.order_items) {
      let sku = item.item.seller_sku ?? null;
      let custoUnitario =
        CUSTO_MANUAL_TEMP_POR_PEDIDO[order.id] ??
        (sku !== null ? custoDoSku(custoPorSku, sku) : null);
      if (custoUnitario === null) {
        // Só entra aqui quando o SKU do pedido não achou custo (vazio, errado ou
        // fora da planilha) — venda que já tinha custo nunca é alterada.
        const skuAtual =
          (item.item.variation_id ? skuAtualPorVariacao.get(`${item.item.id}:${item.item.variation_id}`) : undefined) ??
          skuAtualPorItem.get(item.item.id);
        const custoDoSkuAtual = skuAtual ? custoDoSku(custoPorSku, skuAtual) : undefined;
        if (skuAtual && custoDoSkuAtual !== undefined && custoDoSkuAtual !== null) {
          sku = skuAtual;
          custoUnitario = custoDoSkuAtual;
        }
      }
      const receitaTotal = item.unit_price * item.quantity;
      const taxaMlTotal = (item.sale_fee ?? 0) * item.quantity;
      const custoTotal = custoUnitario !== null ? custoUnitario * item.quantity : null;
      // Arredonda por venda (não só no total da janela) — igual à convenção
      // do sistema externo. Sem isso, somar as frações exatas de cada venda
      // e arredondar só o total pode fechar num centavo diferente de somar
      // cada venda já arredondada (confirmado comparando um dia inteiro:
      // 731,3971 fecha em R$731,40 somando bruto, mas em R$731,39 somando
      // cada linha arredondada primeiro).
      const impostoTotal = arredondarCentavos(receitaTotal * (loja.impostoPercentual / 100));
      // Frete do comprador não é custo da loja — não entra na margem, é só
      // informativo (na prática costuma ser 0, já que os anúncios têm frete
      // grátis pro comprador).
      const margemContribuicao =
        custoTotal !== null
          ? receitaTotal - custoTotal - taxaMlTotal - (freteVendedorAlocado ?? 0) - impostoTotal
          : null;

      vendas.push({
        orderId: order.id,
        itemId: item.item.id,
        dataCriacao: order.date_created,
        lojaId: loja.lojaId,
        lojaNome: loja.lojaNome,
        titulo: item.item.title,
        sku,
        thumbnail: thumbnailPorItem.get(item.item.id) ?? null,
        fotoVariacao: item.item.variation_id
          ? fotoPorVariacao.get(`${item.item.id}:${item.item.variation_id}`) ?? null
          : null,
        valorUnitario: item.unit_price,
        quantidade: item.quantity,
        receitaTotal,
        custoTotal,
        taxaMlTotal,
        freteVendedorTotal: freteVendedorAlocado,
        freteCompradorTotal: freteCompradorAlocado,
        impostoTotal,
        margemContribuicao,
        margemPercentual:
          margemContribuicao !== null && receitaTotal > 0 ? (margemContribuicao / receitaTotal) * 100 : null,
      });
    }
  });

  vendas.sort((a, b) => new Date(b.dataCriacao).getTime() - new Date(a.dataCriacao).getTime());

  const resultado: ResultadoFinanceiro = { vendas, resumoPedidos, gastoAdsTotal, lojasComFalha };
  if (guardarNoCache) cache.set(chaveCache, { data: resultado, expiraEm: Date.now() + CACHE_TTL_MS });
  return resultado;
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

// Sempre o mês corrente (dia 1 até hoje), independente do período escolhido
// nos filtros da tela — ponto de equilíbrio é um conceito de mês fechado,
// não faz sentido variar com um filtro de data arbitrário.
//
// Soma Mercado Livre + Shopee no mesmo número — pro dono, é a margem real da
// loja inteira, não faz sentido bater meta só olhando um canal de venda.
export async function calcularPontoEquilibrio(
  lojaIdFiltro?: number,
  lojasPermitidas?: number[],
  forcarAtualizacao = false
): Promise<PontoEquilibrio> {
  const mes = janelaMesAtual();
  const dataInicio = mes.inicioDia.slice(0, 10);
  const dataFim = mes.agora.slice(0, 10);

  // Best-effort: um token da Shopee expirado/revogado não pode derrubar o
  // ponto de equilíbrio inteiro (inclusive pra loja que nem usa Shopee) — na
  // pior hipótese, essa rodada só some com a margem da Shopee, igual ficava
  // antes dessa loja ter Shopee conectado.
  const vendasShopeePromise = listarVendasFinanceirasShopee(
    lojaIdFiltro,
    lojasPermitidas,
    dataInicio,
    dataFim,
    forcarAtualizacao
  ).catch((err) => {
    console.error("Ponto de equilíbrio: falha ao buscar dados da Shopee, seguindo só com Mercado Livre:", err);
    return {
      vendas: [],
      resumoPedidos: { totalPedidos: 0, pedidosAprovados: 0, pedidosCancelados: 0, valorCancelado: 0 },
      gastoAdsTotal: 0,
    };
  });

  const [{ vendas, gastoAdsTotal }, vendasShopee, lojas, lojasComShopee] = await Promise.all([
    listarVendasFinanceiras(lojaIdFiltro, lojasPermitidas, dataInicio, dataFim, forcarAtualizacao),
    vendasShopeePromise,
    listLojas(),
    listarLojasComShopee(),
  ]);
  const idsComShopee = new Set(lojasComShopee.map((l) => l.id));

  // Custo fixo é por loja — soma só das lojas que entram no filtro atual
  // (uma loja específica, ou o total de "todas"/"minhas lojas"). Conta tanto
  // quem tem Mercado Livre quanto quem tem só Shopee conectado — sem isso,
  // uma loja só-Shopee contribuiria com margem mas nunca com custo fixo.
  const custoFixoMensal = lojas
    .filter(
      (l) =>
        (l.ml_user_id !== null || idsComShopee.has(l.id)) &&
        (lojaIdFiltro === undefined || l.id === lojaIdFiltro) &&
        (lojasPermitidas === undefined || lojasPermitidas.includes(l.id))
    )
    .reduce((soma, l) => soma + l.custo_fixo_mensal, 0);

  const margemPorLojaMl = new Map<number, number>();
  for (const v of vendas) {
    margemPorLojaMl.set(v.lojaId, (margemPorLojaMl.get(v.lojaId) ?? 0) + (v.margemContribuicao ?? 0));
  }
  const margemPorLojaShopee = new Map<number, number>();
  for (const v of vendasShopee.vendas) {
    margemPorLojaShopee.set(v.lojaId, (margemPorLojaShopee.get(v.lojaId) ?? 0) + (v.margemContribuicao ?? 0));
  }
  const nomePorLoja = new Map(lojas.map((l) => [l.id, l.nome]));

  const detalhamento: DetalheEquilibrio[] = [];
  for (const [lojaId, valor] of margemPorLojaMl) {
    if (valor !== 0) detalhamento.push({ label: nomePorLoja.get(lojaId) ?? `Loja ${lojaId}`, valor });
  }
  for (const [lojaId, valor] of margemPorLojaShopee) {
    if (valor !== 0) detalhamento.push({ label: `${nomePorLoja.get(lojaId) ?? `Loja ${lojaId}`} (Shopee)`, valor });
  }
  const gastoAdsTotalCombinado = gastoAdsTotal + vendasShopee.gastoAdsTotal;
  if (gastoAdsTotalCombinado !== 0) {
    detalhamento.push({ label: "Gastos com Ads", valor: -gastoAdsTotalCombinado });
  }
  detalhamento.sort((a, b) => b.valor - a.valor);

  const margemContribuicao =
    vendas.reduce((soma, v) => soma + (v.margemContribuicao ?? 0), 0) +
    vendasShopee.vendas.reduce((soma, v) => soma + (v.margemContribuicao ?? 0), 0);
  const margemAposAds = margemContribuicao - gastoAdsTotalCombinado;
  const projecaoFechamento =
    mes.diasDecorridos > 0 ? (margemAposAds / mes.diasDecorridos) * mes.diasNoMes : margemAposAds;

  return {
    margemAposAds,
    custoFixoMensal,
    diasDecorridos: mes.diasDecorridos,
    diasNoMes: mes.diasNoMes,
    projecaoFechamento,
    percentualAtingido: custoFixoMensal > 0 ? (margemAposAds / custoFixoMensal) * 100 : null,
    detalhamento,
  };
}

export interface LinhaRelatorioEquilibrio {
  lojaId: number;
  lojaNome: string;
  margemAposAds: number;
  custoFixoMensal: number;
  projecaoFechamento: number;
  percentualAtingido: number | null;
}

// Ponto de equilíbrio de CADA loja, não o combinado — reaproveita a mesma
// busca em lote de calcularPontoEquilibrio (vendas ML + Shopee de todas as
// lojas permitidas de uma vez, não 1 chamada por loja) e só monta o
// detalhamento por loja em cima do que já vem separado (margemPorLoja*, e
// agora também o gasto de ads por loja via as versões *PorLoja de
// adsService/shopeeAdsService). Mesmo mês corrente que o card único.
export async function gerarRelatorioPontoEquilibrio(
  lojaIdFiltro?: number,
  lojasPermitidas?: number[]
): Promise<LinhaRelatorioEquilibrio[]> {
  const mes = janelaMesAtual();
  const dataInicio = mes.inicioDia.slice(0, 10);
  const dataFim = mes.agora.slice(0, 10);

  const vendasShopeePromise = listarVendasFinanceirasShopee(lojaIdFiltro, lojasPermitidas, dataInicio, dataFim).catch((err) => {
    console.error("Relatório de ponto de equilíbrio: falha ao buscar dados da Shopee, seguindo só com Mercado Livre:", err);
    return { vendas: [], resumoPedidos: { totalPedidos: 0, pedidosAprovados: 0, pedidosCancelados: 0, valorCancelado: 0 }, gastoAdsTotal: 0 };
  });

  const [{ vendas }, vendasShopee, lojas, lojasComShopee, gastoAdsMlPorLoja, gastoAdsShopeePorLoja] = await Promise.all([
    listarVendasFinanceiras(lojaIdFiltro, lojasPermitidas, dataInicio, dataFim),
    vendasShopeePromise,
    listLojas(),
    listarLojasComShopee(),
    obterGastoAdsHistoricoPorLoja(lojaIdFiltro, lojasPermitidas, dataInicio, dataFim),
    obterGastoAdsShopeePorLoja(lojaIdFiltro, lojasPermitidas, dataInicio, dataFim),
  ]);
  const idsComShopee = new Set(lojasComShopee.map((l) => l.id));

  const margemPorLojaMl = new Map<number, number>();
  for (const v of vendas) {
    margemPorLojaMl.set(v.lojaId, (margemPorLojaMl.get(v.lojaId) ?? 0) + (v.margemContribuicao ?? 0));
  }
  const margemPorLojaShopee = new Map<number, number>();
  for (const v of vendasShopee.vendas) {
    margemPorLojaShopee.set(v.lojaId, (margemPorLojaShopee.get(v.lojaId) ?? 0) + (v.margemContribuicao ?? 0));
  }

  const lojasNoRelatorio = lojas.filter(
    (l) =>
      (l.ml_user_id !== null || idsComShopee.has(l.id)) &&
      (lojaIdFiltro === undefined || l.id === lojaIdFiltro) &&
      (lojasPermitidas === undefined || lojasPermitidas.includes(l.id))
  );

  return lojasNoRelatorio
    .map((l) => {
      const margemContribuicao = (margemPorLojaMl.get(l.id) ?? 0) + (margemPorLojaShopee.get(l.id) ?? 0);
      const gastoAds = (gastoAdsMlPorLoja.get(l.id) ?? 0) + (gastoAdsShopeePorLoja.get(l.id) ?? 0);
      const margemAposAds = margemContribuicao - gastoAds;
      const custoFixoMensal = l.custo_fixo_mensal;
      return {
        lojaId: l.id,
        lojaNome: l.nome,
        margemAposAds,
        custoFixoMensal,
        projecaoFechamento: mes.diasDecorridos > 0 ? (margemAposAds / mes.diasDecorridos) * mes.diasNoMes : margemAposAds,
        percentualAtingido: custoFixoMensal > 0 ? (margemAposAds / custoFixoMensal) * 100 : null,
      };
    })
    .sort((a, b) => (b.percentualAtingido ?? -Infinity) - (a.percentualAtingido ?? -Infinity));
}
