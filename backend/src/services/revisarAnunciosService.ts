import axios from "axios";
import { pool } from "../db/pool";
import { getValidAccessToken } from "./tokenStore";
import { lojaDoMercadoLivre } from "./editarAnuncioService";
import { extrairSkuDoItem, MlAttribute } from "./mercadoLivreItems";
import { listarProdutos } from "./produtosService";
import { normalizarSku } from "./financeiroService";

// Revisar anúncios: acha os anúncios que o Mercado Livre parou por dois motivos
// que dá pra resolver pela API oficial, e resolve daqui:
//   - "o preço teve uma alteração atípica" (pausa preventiva): a pessoa confere
//     o preço e manda reativar;
//   - falta de estoque: a pessoa informa o estoque e o anúncio volta.
// O terceiro motivo grande, "verifique o produto de catálogo que sugerimos"
// (inativo pra revisar), NÃO tem comando na API: foi testado em 11/12/2026 (ver
// CLAUDE.md). A tela só conta quantos são.
//
// Regras: só grava quando uma pessoa confirma; relê o anúncio na hora de
// gravar e recusa se ele mudou; confere depois de gravar; e guarda tudo em
// anuncio_revisao_historico.

const ML_API = "https://api.mercadolibre.com";
export const MAXIMO_POR_PEDIDO = 10;
// Nome que o Mercado Livre dá à pausa preventiva por mudança de preço.
const MODERACAO_DE_PRECO = "PAUSED_PREVENTION_PRICE";
const ESTOQUE_MAXIMO = 99999;

const CAMPOS =
  "id,title,price,thumbnail,permalink,status,sub_status,tags,available_quantity,sold_quantity,seller_custom_field,seller_id,attributes,variations,shipping,listing_type_id,catalog_listing";

interface ItemLido {
  id: string;
  title: string;
  price: number | null;
  thumbnail?: string;
  permalink?: string;
  status: string;
  sub_status?: string[];
  tags?: string[];
  available_quantity?: number;
  sold_quantity?: number;
  seller_custom_field?: string | null;
  seller_id?: number;
  attributes?: MlAttribute[];
  variations?: Array<{ id: number; available_quantity?: number; seller_custom_field?: string | null; attributes?: MlAttribute[] }>;
  shipping?: { mode?: string; logistic_type?: string };
  listing_type_id?: string;
  catalog_listing?: boolean;
}

export interface LinhaDeRevisao {
  itemId: string;
  titulo: string;
  foto: string | null;
  link: string | null;
  sku: string | null;
  preco: number | null;
  // Preço da Tabela de Preços pro tipo do anúncio; null se o SKU não está nela
  // (ou se as cores de dentro têm preços de tabela diferentes).
  precoTabela: number | null;
  estoque: number;
  vendidos: number;
  // Estoque no Full: fica no galpão do Mercado Livre e não se repõe por aqui.
  full: boolean;
  // Além do motivo listado, a própria loja pausou o anúncio.
  pausadoPelaLoja: boolean;
  // Quantas cores o anúncio tem dentro (0 = nenhuma).
  variacoes: number;
  // Só na lista de preço: quando o Mercado Livre pausou.
  moderadoEm: string | null;
  // Só na lista de preço: a última troca de preço feita pelo painel nesse anúncio.
  ultimaTroca: { precoAntes: number | null; precoDepois: number | null; usuarioNome: string | null; criadoEm: string } | null;
}

export interface ListaPorPreco {
  linhas: LinhaDeRevisao[];
  // Pausados com penalidade por outro motivo (ex.: política de envio): a
  // contagem e os códigos, pra relação em planilha.
  outrosMotivos: { motivo: string; quantos: number; ids: string[] }[];
  // Anúncios cuja pausa não deu pra ler agora.
  semLeitura: number;
}

export interface ResumoDaRevisao {
  // "Inativos para revisar" (catálogo sugerido e afins): não dá pra resolver pela API.
  inativosParaRevisar: number;
  pausadosComPenalidade: number;
  pausados: number;
}

export interface ResultadoDaRevisao {
  itemId: string;
  ok: boolean;
  // ok com ressalva (ex.: estoque reposto mas continua pausado pela loja)
  aviso: string | null;
  erro: string | null;
}

export interface HistoricoDeRevisao {
  id: number;
  lojaNome: string;
  itemId: string;
  titulo: string | null;
  acao: string;
  detalhe: string | null;
  resultado: string;
  usuarioNome: string | null;
  criadoEm: string;
}

const esperar = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function autorizacao(lojaId: number) {
  return { Authorization: `Bearer ${await getValidAccessToken(lojaId)}` };
}

// O id da conta vem do banco como TEXTO (BIGINT) e do Mercado Livre como
// número: comparar sempre com Number() (ver "Excluir anúncios" no CLAUDE.md).
function ehDaLoja(sellerId: number | undefined, mlUserId: number | string | null): boolean {
  return sellerId !== undefined && Number(sellerId) === Number(mlUserId);
}

async function emGrupos<T, R>(itens: T[], limite: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const resultados: R[] = new Array(itens.length);
  let proximo = 0;
  async function trabalhar() {
    while (proximo < itens.length) {
      const i = proximo++;
      resultados[i] = await fn(itens[i]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limite, itens.length) }, trabalhar));
  return resultados;
}

// Códigos dos anúncios da loja que batem com o filtro. A busca "scan" passa do
// teto de 1000 mas não devolve anúncio de catálogo: por isso a segunda busca.
export async function buscarCodigos(lojaId: number, mlUserId: number | string, filtro: Record<string, string>): Promise<string[]> {
  const headers = await autorizacao(lojaId);
  const url = `${ML_API}/users/${mlUserId}/items/search`;
  const ids = new Set<string>();
  let scrollId: string | undefined;
  // 600 páginas de 100: a Palazzo Collors tinha 27.472 ativos em 12/12/2026.
  for (let pagina = 0; pagina < 600; pagina++) {
    const { data } = await axios.get<{ results: string[]; scroll_id?: string }>(url, {
      headers,
      params: { ...filtro, search_type: "scan", limit: 100, ...(scrollId ? { scroll_id: scrollId } : {}) },
    });
    data.results.forEach((id) => ids.add(id));
    if (data.results.length === 0 || !data.scroll_id) break;
    scrollId = data.scroll_id;
  }
  for (let offset = 0; offset < 1000; offset += 50) {
    const { data } = await axios.get<{ results: string[] }>(url, {
      headers,
      params: { ...filtro, catalog_listing: true, limit: 50, offset },
    });
    data.results.forEach((id) => ids.add(id));
    if (data.results.length < 50) break;
  }
  return [...ids];
}

// Lotes de 20 em paralelo; o lote que falhar (acontece, ver CLAUDE.md) é relido um a um.
async function lerItens(lojaId: number, ids: string[]): Promise<Map<string, ItemLido>> {
  const headers = await autorizacao(lojaId);
  const lidos = new Map<string, ItemLido>();
  const lotes: string[][] = [];
  for (let i = 0; i < ids.length; i += 20) lotes.push(ids.slice(i, i + 20));
  const sobras: string[] = [];
  await emGrupos(lotes, 5, async (lote) => {
    try {
      const { data } = await axios.get<Array<{ code: number; body: ItemLido }>>(`${ML_API}/items`, {
        headers,
        params: { ids: lote.join(","), attributes: CAMPOS, include_attributes: "all" },
      });
      data.forEach((e) => {
        if (e.code === 200) lidos.set(e.body.id, e.body);
      });
    } catch {
      // cai na releitura um a um abaixo
    }
    sobras.push(...lote.filter((id) => !lidos.has(id)));
  });
  await emGrupos(sobras, 8, async (id) => {
    try {
      lidos.set(id, await lerUm(lojaId, id));
    } catch {
      // não existe ou não respondeu: fica de fora
    }
  });
  return lidos;
}

async function lerUm(lojaId: number, itemId: string): Promise<ItemLido> {
  const { data } = await axios.get<ItemLido>(`${ML_API}/items/${itemId}`, {
    headers: await autorizacao(lojaId),
    params: { attributes: CAMPOS, include_attributes: "all" },
  });
  return data;
}

// Por que o Mercado Livre moderou o anúncio por último. null = não tem
// moderação registrada. Lança erro se a consulta falhar: "não consegui ler" não
// pode virar "não é preço".
async function ultimaModeracao(lojaId: number, itemId: string): Promise<{ nome: string; motivo: string; quando: string | null } | null> {
  const { data } = await axios.get<Array<{ name?: string; date_created?: string; wordings?: Array<{ type?: string; value?: string }> }>>(
    `${ML_API}/moderations/last_moderation/${itemId}-ITM`,
    { headers: await autorizacao(lojaId) }
  );
  const m = Array.isArray(data) ? data[0] : undefined;
  if (!m?.name) return null;
  return {
    nome: m.name,
    motivo: m.wordings?.find((w) => w.type === "REASON")?.value ?? m.name,
    quando: m.date_created ?? null,
  };
}

function skusDoAnuncio(item: ItemLido): string[] {
  const doItem = extrairSkuDoItem(item);
  if (doItem) return [doItem];
  return [...new Set((item.variations ?? []).map((v) => extrairSkuDoItem(v)).filter((s): s is string => Boolean(s)))];
}

type Tabela = Map<string, { classico: number; premium: number }>;

async function tabelaDePrecos(): Promise<Tabela> {
  try {
    return new Map((await listarProdutos()).map((p) => [normalizarSku(p.sku), { classico: p.precoClassico, premium: p.precoPremium }]));
  } catch (err) {
    console.error("Revisar anúncios: não consegui ler a Tabela de Preços:", err);
    return new Map();
  }
}

function precoDeTabela(item: ItemLido, skus: string[], tabela: Tabela): number | null {
  const tipo = item.listing_type_id === "gold_pro" ? "premium" : item.listing_type_id === "gold_special" ? "classico" : null;
  if (!tipo || skus.length === 0) return null;
  const precos = new Set<number>();
  for (const sku of skus) {
    const preco = tabela.get(normalizarSku(sku))?.[tipo];
    if (!preco || preco <= 0) return null;
    precos.add(preco);
  }
  return precos.size === 1 ? [...precos][0] : null;
}

function montarLinha(item: ItemLido, tabela: Tabela): LinhaDeRevisao {
  const skus = skusDoAnuncio(item);
  const sub = item.sub_status ?? [];
  return {
    itemId: item.id,
    titulo: item.title,
    foto: item.thumbnail ? item.thumbnail.replace(/^http:/, "https:") : null,
    link: item.permalink ?? null,
    sku: skus.length === 0 ? null : skus.length === 1 ? skus[0] : `${skus[0]} (+${skus.length - 1})`,
    preco: item.price,
    precoTabela: precoDeTabela(item, skus, tabela),
    estoque: item.available_quantity ?? 0,
    vendidos: item.sold_quantity ?? 0,
    full: item.shipping?.logistic_type === "fulfillment",
    pausadoPelaLoja: sub.includes("paused_by_seller"),
    variacoes: (item.variations ?? []).length,
    moderadoEm: null,
    ultimaTroca: null,
  };
}

export async function resumoDaRevisao(lojaId: number): Promise<ResumoDaRevisao> {
  const loja = await lojaDoMercadoLivre(lojaId);
  const headers = await autorizacao(lojaId);
  const total = async (filtro: Record<string, string>) => {
    const { data } = await axios.get<{ paging?: { total?: number } }>(`${ML_API}/users/${loja.ml_user_id}/items/search`, {
      headers,
      params: { ...filtro, limit: 1 },
    });
    return data.paging?.total ?? 0;
  };
  const [inativosParaRevisar, pausadosComPenalidade, pausados] = await Promise.all([
    total({ status: "pending" }),
    total({ status: "paused", tags: "moderation_penalty" }),
    total({ status: "paused" }),
  ]);
  return { inativosParaRevisar, pausadosComPenalidade, pausados };
}

// Anúncios pausados pela pausa preventiva de preço. O Mercado Livre marca todo
// pausado com penalidade com a mesma etiqueta, seja por preço ou por outro
// motivo (ex.: política de envio): o que separa é a última moderação de cada um.
export async function listarPausadosPorPreco(lojaId: number): Promise<ListaPorPreco> {
  const loja = await lojaDoMercadoLivre(lojaId);
  const ids = await buscarCodigos(lojaId, loja.ml_user_id as number, { status: "paused", tags: "moderation_penalty" });

  let semLeitura = 0;
  const outros = new Map<string, string[]>();
  const dePreco = new Map<string, string | null>();
  await emGrupos(ids, 8, async (id) => {
    try {
      const m = await ultimaModeracao(lojaId, id);
      if (m?.nome === MODERACAO_DE_PRECO) dePreco.set(id, m.quando);
      else outros.set(m?.motivo ?? "Sem motivo informado", [...(outros.get(m?.motivo ?? "Sem motivo informado") ?? []), id]);
    } catch {
      semLeitura++;
    }
  });

  const [itens, tabela, trocas] = await Promise.all([
    lerItens(lojaId, [...dePreco.keys()]),
    tabelaDePrecos(),
    pool.query<{ item_id: string; preco_antes: string | null; preco_depois: string | null; usuario_nome: string | null; criado_em: Date }>(
      `SELECT DISTINCT ON (item_id) item_id, preco_antes, preco_depois, usuario_nome, criado_em
       FROM anuncio_preco_historico
       WHERE loja_id = $1 AND item_id = ANY($2) AND acao = 'preco'
       ORDER BY item_id, id DESC`,
      [lojaId, [...dePreco.keys()]]
    ),
  ]);
  const trocaDe = new Map(trocas.rows.map((r) => [r.item_id, r]));

  const linhas: LinhaDeRevisao[] = [];
  for (const [id, quando] of dePreco) {
    const item = itens.get(id);
    // Entre a busca e a leitura o anúncio pode ter voltado ou saído da loja.
    if (!item || !ehDaLoja(item.seller_id, loja.ml_user_id) || item.status !== "paused") continue;
    const troca = trocaDe.get(id);
    linhas.push({
      ...montarLinha(item, tabela),
      moderadoEm: quando,
      ultimaTroca: troca
        ? {
            precoAntes: troca.preco_antes === null ? null : Number(troca.preco_antes),
            precoDepois: troca.preco_depois === null ? null : Number(troca.preco_depois),
            usuarioNome: troca.usuario_nome,
            criadoEm: new Date(troca.criado_em).toISOString(),
          }
        : null,
    });
  }
  // Os pausados há menos tempo primeiro.
  linhas.sort((a, b) => (b.moderadoEm ?? "").localeCompare(a.moderadoEm ?? ""));
  return {
    linhas,
    outrosMotivos: [...outros].map(([motivo, ids]) => ({ motivo, quantos: ids.length, ids })).sort((a, b) => b.quantos - a.quantos),
    semLeitura,
  };
}

export const MAXIMO_NA_RELACAO = 100;

// Dados de uma leva dos pausados por outro motivo, pra relação em planilha.
// Só leitura; anúncio que não é da loja fica de fora.
export async function detalharModerados(lojaId: number, ids: string[]): Promise<LinhaDeRevisao[]> {
  const loja = await lojaDoMercadoLivre(lojaId);
  const [itens, tabela] = await Promise.all([lerItens(lojaId, ids), tabelaDePrecos()]);
  return ids.flatMap((id) => {
    const item = itens.get(id);
    return item && ehDaLoja(item.seller_id, loja.ml_user_id) ? [{ ...montarLinha(item, tabela), moderadoEm: null, ultimaTroca: null }] : [];
  });
}

// Anúncios pausados por falta de estoque.
export async function listarSemEstoque(lojaId: number): Promise<LinhaDeRevisao[]> {
  const loja = await lojaDoMercadoLivre(lojaId);
  const ids = await buscarCodigos(lojaId, loja.ml_user_id as number, { status: "paused" });
  const [itens, tabela] = await Promise.all([lerItens(lojaId, ids), tabelaDePrecos()]);
  const linhas: LinhaDeRevisao[] = [];
  for (const item of itens.values()) {
    if (!ehDaLoja(item.seller_id, loja.ml_user_id) || item.status !== "paused") continue;
    if (!(item.sub_status ?? []).includes("out_of_stock")) continue;
    linhas.push(montarLinha(item, tabela));
  }
  // Quem mais vendeu primeiro: é quem mais faz falta fora do ar.
  linhas.sort((a, b) => b.vendidos - a.vendidos);
  return linhas;
}

function textoDoErro(err: unknown): string {
  const resposta = (err as { response?: { status?: number; data?: { message?: string; cause?: { message?: string }[] } } }).response;
  if (!resposta) return err instanceof Error ? err.message : "Sem resposta do Mercado Livre. Tente de novo.";
  const detalhes = [resposta.data?.message, ...(resposta.data?.cause ?? []).map((c) => c.message)].filter(Boolean).join(" | ");
  return `O Mercado Livre recusou${detalhes ? `: ${detalhes}` : ` (HTTP ${resposta.status}).`}`;
}

async function registrar(
  usuario: { id: number; nome: string },
  lojaId: number,
  item: ItemLido,
  acao: "reativou_preco" | "repos_estoque",
  detalhe: string,
  resultado: "ok" | "parcial"
): Promise<void> {
  await pool.query(
    `INSERT INTO anuncio_revisao_historico (loja_id, item_id, titulo, acao, detalhe, resultado, usuario_id, usuario_nome)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [lojaId, item.id, item.title, acao, detalhe, resultado, usuario.id, usuario.nome]
  );
}

const reais = (valor: number | null) => (valor === null ? "sem preço" : `R$ ${valor.toFixed(2).replace(".", ",")}`);

// "O preço está certo": reativa os anúncios pausados pela pausa preventiva de
// preço. Cada pedido traz o preço que a tela mostrou; se o anúncio mudou de
// preço desde então, não reativa (a pessoa conferiu outro número).
export async function reativarPorPreco(
  usuario: { id: number; nome: string },
  lojaId: number,
  pedidos: Array<{ itemId: string; preco: number }>
): Promise<ResultadoDaRevisao[]> {
  const loja = await lojaDoMercadoLivre(lojaId);
  const resultados: ResultadoDaRevisao[] = [];
  // Um de cada vez: são poucos por pedido e o Mercado Livre limita chamadas de escrita.
  for (const { itemId, preco } of pedidos) {
    const falha = (erro: string): ResultadoDaRevisao => ({ itemId, ok: false, aviso: null, erro });
    try {
      const item = await lerUm(lojaId, itemId);
      if (!ehDaLoja(item.seller_id, loja.ml_user_id)) {
        resultados.push(falha("Esse anúncio não é dessa loja."));
        continue;
      }
      if (item.status === "active") {
        resultados.push({ itemId, ok: true, aviso: "Já estava ativo.", erro: null });
        continue;
      }
      if (item.status !== "paused" || !(item.tags ?? []).includes("moderation_penalty")) {
        resultados.push(falha("Esse anúncio não está mais pausado por preço. Atualize a lista."));
        continue;
      }
      if (item.price === null || Math.abs(item.price - preco) > 0.005) {
        resultados.push(falha(`O preço mudou desde que a tela abriu (agora ${reais(item.price)}). Atualize a lista e confira de novo.`));
        continue;
      }
      const moderacao = await ultimaModeracao(lojaId, itemId);
      if (moderacao?.nome !== MODERACAO_DE_PRECO) {
        resultados.push(falha(`O motivo da pausa não é o preço${moderacao ? `: ${moderacao.motivo}` : ""}.`));
        continue;
      }
      if ((item.sub_status ?? []).includes("out_of_stock")) {
        resultados.push(falha("Esse anúncio também está sem estoque. Reponha o estoque dele na aba Sem estoque."));
        continue;
      }

      await axios.put(`${ML_API}/items/${itemId}`, { status: "active" }, { headers: await autorizacao(lojaId) });

      // Confere: o Mercado Livre às vezes aceita o pedido e não muda nada.
      let depois = item;
      for (const espera of [1500, 3000]) {
        await esperar(espera);
        depois = await lerUm(lojaId, itemId);
        if (depois.status === "active") break;
      }
      if (depois.status === "active") {
        await registrar(usuario, lojaId, item, "reativou_preco", `preço conferido: ${reais(item.price)}`, "ok");
        resultados.push({ itemId, ok: true, aviso: null, erro: null });
      } else {
        resultados.push(falha("O Mercado Livre recebeu o pedido, mas o anúncio continua pausado. Confira em alguns minutos."));
      }
    } catch (err) {
      resultados.push(falha(textoDoErro(err)));
    }
  }
  return resultados;
}

// Repõe o estoque de anúncios pausados por falta de estoque; o Mercado Livre
// reativa sozinho quando o estoque volta. Em anúncio com as cores dentro, só as
// cores zeradas recebem a quantidade (as outras ficam como estão), e TODAS as
// cores vão no pedido só com id e estoque — o Mercado Livre apaga a cor que
// não for enviada.
export async function reporEstoque(
  usuario: { id: number; nome: string },
  lojaId: number,
  pedidos: Array<{ itemId: string; quantidade: number }>
): Promise<ResultadoDaRevisao[]> {
  const loja = await lojaDoMercadoLivre(lojaId);
  const resultados: ResultadoDaRevisao[] = [];
  for (const { itemId, quantidade } of pedidos) {
    const falha = (erro: string): ResultadoDaRevisao => ({ itemId, ok: false, aviso: null, erro });
    try {
      if (!Number.isInteger(quantidade) || quantidade < 1 || quantidade > ESTOQUE_MAXIMO) {
        resultados.push(falha(`Informe um estoque inteiro de 1 a ${ESTOQUE_MAXIMO}.`));
        continue;
      }
      const item = await lerUm(lojaId, itemId);
      if (!ehDaLoja(item.seller_id, loja.ml_user_id)) {
        resultados.push(falha("Esse anúncio não é dessa loja."));
        continue;
      }
      if (item.status !== "paused" || !(item.sub_status ?? []).includes("out_of_stock")) {
        resultados.push(falha("Esse anúncio não está mais pausado por falta de estoque. Atualize a lista."));
        continue;
      }
      if (item.shipping?.logistic_type === "fulfillment") {
        resultados.push(falha("O estoque desse anúncio fica no Full (galpão do Mercado Livre): só volta enviando mercadoria pra lá."));
        continue;
      }

      const variacoes = item.variations ?? [];
      const corpo =
        variacoes.length > 0
          ? { variations: variacoes.map((v) => ({ id: v.id, available_quantity: (v.available_quantity ?? 0) > 0 ? v.available_quantity : quantidade })) }
          : { available_quantity: quantidade };
      await axios.put(`${ML_API}/items/${itemId}`, corpo, { headers: await autorizacao(lojaId) });

      let depois = item;
      for (const espera of [1500, 3000]) {
        await esperar(espera);
        depois = await lerUm(lojaId, itemId);
        if (depois.status === "active") break;
      }
      const estoqueDepois = depois.available_quantity ?? 0;
      if (estoqueDepois <= 0) {
        resultados.push(falha("O Mercado Livre recebeu o pedido, mas o estoque continua zerado. Confira em alguns minutos."));
        continue;
      }
      const detalhe = `estoque 0 → ${estoqueDepois}`;
      if (depois.status === "active") {
        await registrar(usuario, lojaId, item, "repos_estoque", detalhe, "ok");
        resultados.push({ itemId, ok: true, aviso: null, erro: null });
      } else {
        await registrar(usuario, lojaId, item, "repos_estoque", detalhe, "parcial");
        const porque = (depois.sub_status ?? []).includes("paused_by_seller")
          ? "a loja também tinha pausado esse anúncio"
          : (depois.tags ?? []).includes("moderation_penalty")
            ? "o Mercado Livre também pausou ele por outro motivo (veja a aba Preço atípico)"
            : "o Mercado Livre ainda não reativou";
        resultados.push({ itemId, ok: true, aviso: `Estoque reposto (${estoqueDepois}), mas o anúncio continua pausado: ${porque}.`, erro: null });
      }
    } catch (err) {
      resultados.push(falha(textoDoErro(err)));
    }
  }
  return resultados;
}

// lojas undefined = todas (quem tem acesso a tudo).
export async function listarHistoricoDeRevisao(lojas?: number[]): Promise<HistoricoDeRevisao[]> {
  const { rows } = await pool.query<{
    id: number;
    loja_nome: string;
    item_id: string;
    titulo: string | null;
    acao: string;
    detalhe: string | null;
    resultado: string;
    usuario_nome: string | null;
    criado_em: Date;
  }>(
    `SELECT h.id, l.nome AS loja_nome, h.item_id, h.titulo, h.acao, h.detalhe, h.resultado, h.usuario_nome, h.criado_em
     FROM anuncio_revisao_historico h JOIN lojas l ON l.id = h.loja_id
     WHERE $1::int[] IS NULL OR h.loja_id = ANY($1)
     ORDER BY h.id DESC LIMIT 100`,
    [lojas ?? null]
  );
  return rows.map((r) => ({
    id: r.id,
    lojaNome: r.loja_nome,
    itemId: r.item_id,
    titulo: r.titulo,
    acao: r.acao,
    detalhe: r.detalhe,
    resultado: r.resultado,
    usuarioNome: r.usuario_nome,
    criadoEm: new Date(r.criado_em).toISOString(),
  }));
}
