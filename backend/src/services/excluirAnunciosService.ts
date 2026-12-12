import axios from "axios";
import { pool } from "../db/pool";
import { getValidAccessToken } from "./tokenStore";
import { lojaDoMercadoLivre } from "./editarAnuncioService";
import { getItemFullComToken, getItemDescriptionComToken, extrairSkuDoItem, MlAttribute } from "./mercadoLivreItems";
import { listarProdutos } from "./produtosService";
import { normalizarSku } from "./financeiroService";
import { dataISOBR } from "./dateUtils";

// Exclusão de anúncios pela API oficial do Mercado Livre. NÃO TEM VOLTA: o ML
// encerra o anúncio e depois marca como excluído. Por isso, antes de mexer, o
// anúncio inteiro (ficha, variações e descrição) é copiado pra
// anuncio_exclusoes — se não der pra copiar, não exclui.

const ML_API = "https://api.mercadolibre.com";

export const SITUACOES = ["active", "paused", "closed", "inactive"] as const;
export type Situacao = (typeof SITUACOES)[number];

export const MAXIMO_DETALHES = 50;
export const MAXIMO_POR_PEDIDO = 5;

export interface LinhaExclusao {
  itemId: string;
  titulo: string;
  sku: string | null;
  preco: number | null;
  situacao: string;
  excluido: boolean;
  vendidos: number;
  estoque: number;
  foto: string | null;
  link: string | null;
  // "mercado_envios", "a_combinar" (o Mercado Livre chama de not_specified:
  // envio combinado com o comprador) ou "outro" (frete próprio do vendedor).
  envio: "mercado_envios" | "a_combinar" | "outro";
  // Por que está pausado: "falta_estoque", "pelo_vendedor" ou null (o Mercado
  // Livre não diz, ou o anúncio não está pausado).
  motivoPausa: "falta_estoque" | "pelo_vendedor" | null;
  // Dia em que o anúncio foi criado (AAAA-MM-DD), ou null se não veio.
  criadoEm: string | null;
  // O SKU está na Tabela de Preços? null = anúncio sem SKU, ou a planilha não pôde ser lida.
  naTabela: boolean | null;
}

// Vendas de cada anúncio no período que o painel tem guardado (o mesmo
// histórico da Curva ABC), pra filtrar "sem venda há X meses".
export interface VendasDaLoja {
  hoje: string;
  // Desde que dia o histórico dessa loja está completo, sem buraco, até hoje.
  // null = não dá pra afirmar nada sobre venda recente nessa loja.
  coberturaDesde: string | null;
  porAnuncio: Record<string, { ultima: string; unidades: number }>;
}

export interface ResultadoExclusao {
  itemId: string;
  ok: boolean;
  erro: string | null;
}

export interface HistoricoExclusao {
  id: number;
  lojaNome: string;
  itemId: string;
  titulo: string | null;
  sku: string | null;
  resultado: string;
  erro: string | null;
  usuarioNome: string | null;
  criadoEm: string;
}

const esperar = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function autorizacao(lojaId: number) {
  return { Authorization: `Bearer ${await getValidAccessToken(lojaId)}` };
}

// Códigos dos anúncios da loja numa situação (ou de um SKU). A busca "scan"
// passa do teto de 1000, mas não devolve anúncio de catálogo — por isso a
// segunda busca, só de catálogo (ver listarItensAtivos).
export async function listarCodigos(
  lojaId: number,
  situacao: Situacao,
  sku: string | null
): Promise<{ ids: string[] }> {
  const loja = await lojaDoMercadoLivre(lojaId);
  const headers = await autorizacao(lojaId);
  const url = `${ML_API}/users/${loja.ml_user_id}/items/search`;
  const ids = new Set<string>();

  if (sku) {
    for (let offset = 0; offset < 1000; offset += 50) {
      const { data } = await axios.get<{ results: string[] }>(url, {
        headers,
        params: { seller_sku: sku, status: situacao, limit: 50, offset },
      });
      data.results.forEach((id) => ids.add(id));
      if (data.results.length < 50) break;
    }
    return { ids: [...ids] };
  }

  let scrollId: string | undefined;
  // 600 páginas de 100: a Palazzo Collors tinha 27.472 ativos em 12/12/2026.
  for (let pagina = 0; pagina < 600; pagina++) {
    const { data } = await axios.get<{ results: string[]; scroll_id?: string }>(url, {
      headers,
      params: { status: situacao, search_type: "scan", limit: 100, ...(scrollId ? { scroll_id: scrollId } : {}) },
    });
    data.results.forEach((id) => ids.add(id));
    if (data.results.length === 0 || !data.scroll_id) break;
    scrollId = data.scroll_id;
  }
  for (let offset = 0; offset < 1000; offset += 50) {
    const { data } = await axios.get<{ results: string[] }>(url, {
      headers,
      params: { status: situacao, catalog_listing: true, limit: 50, offset },
    });
    data.results.forEach((id) => ids.add(id));
    if (data.results.length < 50) break;
  }
  return { ids: [...ids] };
}

interface ItemResumido {
  id: string;
  title: string;
  price: number | null;
  thumbnail?: string;
  permalink?: string;
  status: string;
  sub_status?: string[];
  sold_quantity?: number;
  available_quantity?: number;
  seller_custom_field?: string | null;
  seller_id?: number;
  attributes?: MlAttribute[];
  date_created?: string;
  shipping?: { mode?: string };
  variations?: Array<{ seller_custom_field?: string | null; attributes?: MlAttribute[] }>;
}

const CAMPOS =
  "id,title,price,thumbnail,permalink,status,sub_status,sold_quantity,available_quantity,seller_custom_field,seller_id,attributes,date_created,shipping,variations";

// SKUs do anúncio: o do anúncio ou, quando as cores ficam dentro dele, o de
// cada cor (por isso as leituras vão com include_attributes=all: sem ele o SKU
// das cores não vem).
function skusDoAnuncio(item: ItemResumido): string[] {
  const doItem = extrairSkuDoItem(item);
  if (doItem) return [doItem];
  return [...new Set((item.variations ?? []).map((v) => extrairSkuDoItem(v)).filter((s): s is string => Boolean(s)))];
}

// SKUs da Tabela de Preços (normalizados). null se a planilha não pôde ser
// lida: aí a tela não afirma que o SKU está fora dela.
async function skusDaTabela(): Promise<Set<string> | null> {
  try {
    return new Set((await listarProdutos()).map((p) => normalizarSku(p.sku)));
  } catch (err) {
    console.error("Excluir anúncios: não consegui ler a Tabela de Preços:", err);
    return null;
  }
}

// O anúncio é dessa loja? O id da conta vem do banco como TEXTO (a coluna é
// BIGINT) e do Mercado Livre como número: comparar direto nunca batia, a lista
// vinha sempre vazia e toda exclusão era recusada como "não é dessa loja"
// (a tela ficou assim da estreia até 11/12/2026). Sem seller_id na resposta,
// segue como antes: não barra.
function ehDaLoja(sellerId: number | undefined, mlUserId: number | string | null): boolean {
  return sellerId === undefined || Number(sellerId) === Number(mlUserId);
}

// Lê em lotes de 20; o lote que falhar (acontece, ver CLAUDE.md) é relido um a um.
export async function detalharAnuncios(lojaId: number, ids: string[]): Promise<LinhaExclusao[]> {
  const loja = await lojaDoMercadoLivre(lojaId);
  const headers = await autorizacao(lojaId);
  const lidos = new Map<string, ItemResumido>();
  const sobras: string[] = [];

  for (let i = 0; i < ids.length; i += 20) {
    const lote = ids.slice(i, i + 20);
    try {
      const { data } = await axios.get<Array<{ code: number; body: ItemResumido }>>(`${ML_API}/items`, {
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
  }
  await Promise.all(
    sobras.map(async (id) => {
      try {
        const { data } = await axios.get<ItemResumido>(`${ML_API}/items/${id}`, {
          headers,
          params: { attributes: CAMPOS, include_attributes: "all" },
        });
        lidos.set(id, data);
      } catch {
        // não existe ou não é dessa loja: fica de fora da lista
      }
    })
  );

  const tabela = await skusDaTabela();
  return ids.flatMap((id) => {
    const item = lidos.get(id);
    if (!item || !ehDaLoja(item.seller_id, loja.ml_user_id)) return [];
    const skus = skusDoAnuncio(item);
    const modo = item.shipping?.mode;
    const sub = item.sub_status ?? [];
    return [
      {
        itemId: item.id,
        titulo: item.title,
        sku: skus.length === 0 ? null : skus.length === 1 ? skus[0] : `${skus[0]} (+${skus.length - 1})`,
        preco: item.price,
        situacao: item.status,
        excluido: item.sub_status?.includes("deleted") ?? false,
        vendidos: item.sold_quantity ?? 0,
        estoque: item.available_quantity ?? 0,
        foto: item.thumbnail ? item.thumbnail.replace(/^http:/, "https:") : null,
        link: item.permalink ?? null,
        envio: modo === "me2" || modo === "me1" ? "mercado_envios" : modo === "not_specified" ? "a_combinar" : "outro",
        // Falta de estoque primeiro: esse anúncio volta sozinho quando o estoque entra.
        motivoPausa: sub.includes("out_of_stock") ? "falta_estoque" : sub.includes("paused_by_seller") ? "pelo_vendedor" : null,
        criadoEm: item.date_created ? dataISOBR(new Date(item.date_created)) : null,
        // Fora da tabela = nenhum SKU do anúncio está nela.
        naTabela: skus.length === 0 || tabela === null ? null : skus.some((s) => tabela.has(normalizarSku(s))),
      },
    ];
  });
}

function somarDias(dia: string, n: number): string {
  const d = new Date(`${dia}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

// Última venda e unidades de cada anúncio da loja, tiradas do que a Curva ABC
// já guarda (nenhuma consulta ao Mercado Livre). O que importa aqui é a
// COBERTURA: dia que ainda não foi lido não é "dia sem venda". Por isso a
// resposta diz desde quando o histórico está sem buraco; a tela só oferece
// "sem venda há X meses" dentro desse período.
export async function vendasDaLoja(lojaId: number): Promise<VendasDaLoja> {
  await lojaDoMercadoLivre(lojaId);
  const hoje = dataISOBR(new Date());
  const { rows: dias } = await pool.query<{ dia: string }>(
    "SELECT dia::text AS dia FROM curva_abc_dias_lidos WHERE loja_id = $1 AND dia >= $2::date - 400",
    [lojaId, hoje]
  );
  const lidos = new Set(dias.map((d) => d.dia));
  // O dia de hoje e o de ontem podem ainda não ter sido gravados: a corrente
  // começa no dia mais recente lido entre hoje e anteontem.
  let cursor: string | null = null;
  for (const recuo of [0, -1, -2]) {
    const dia = somarDias(hoje, recuo);
    if (lidos.has(dia)) {
      cursor = dia;
      break;
    }
  }
  let coberturaDesde: string | null = null;
  while (cursor !== null && lidos.has(cursor)) {
    coberturaDesde = cursor;
    cursor = somarDias(cursor, -1);
  }

  const porAnuncio: VendasDaLoja["porAnuncio"] = {};
  if (coberturaDesde !== null) {
    const { rows } = await pool.query<{ item_id: string; ultima: string; unidades: string }>(
      `SELECT item_id, max(dia)::text AS ultima, sum(unidades) AS unidades
       FROM curva_abc_vendas_dia
       WHERE loja_id = $1 AND dia >= $2::date
       GROUP BY item_id`,
      [lojaId, coberturaDesde]
    );
    for (const r of rows) porAnuncio[r.item_id] = { ultima: r.ultima, unidades: Number(r.unidades) };
  }
  return { hoje, coberturaDesde, porAnuncio };
}

function textoDoErro(err: unknown): string {
  const corpo = (err as { response?: { data?: { message?: string; cause?: { message?: string }[] } } }).response?.data;
  const detalhes = [corpo?.message, ...(corpo?.cause ?? []).map((c) => c.message)].filter(Boolean).join(" | ");
  return detalhes || (err instanceof Error ? err.message : "erro desconhecido");
}

async function excluirUm(
  usuario: { id: number; nome: string },
  loja: { id: number; ml_user_id: number | null },
  itemId: string
): Promise<ResultadoExclusao> {
  const headers = await autorizacao(loja.id);
  let registroId: number | null = null;
  let encerrou = false;
  try {
    const item = (await getItemFullComToken(loja.id, itemId)) as Awaited<ReturnType<typeof getItemFullComToken>> & {
      seller_id?: number;
      status?: string;
      sub_status?: string[];
      sold_quantity?: number;
    };
    if (!ehDaLoja(item.seller_id, loja.ml_user_id)) {
      return { itemId, ok: false, erro: "Esse anúncio não é dessa loja." };
    }
    if (item.sub_status?.includes("deleted")) return { itemId, ok: true, erro: null };

    // Anúncio sem descrição dá 404: aí a cópia segue sem ela.
    const descricao = await getItemDescriptionComToken(loja.id, itemId).catch((err) => {
      if ((err as { response?: { status?: number } }).response?.status === 404) return "";
      throw err;
    });
    const { rows } = await pool.query<{ id: number }>(
      `INSERT INTO anuncio_exclusoes (loja_id, item_id, titulo, sku, preco, situacao_antes, vendidos, retrato, resultado, usuario_id, usuario_nome)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, 'iniciado', $9, $10) RETURNING id`,
      [
        loja.id,
        itemId,
        item.title,
        extrairSkuDoItem(item) ?? null,
        item.price,
        item.status ?? null,
        item.sold_quantity ?? null,
        JSON.stringify({ item, descricao }),
        usuario.id,
        usuario.nome,
      ]
    );
    registroId = rows[0].id;

    if (item.status !== "closed") {
      await axios.put(`${ML_API}/items/${itemId}`, { status: "closed" }, { headers });
      encerrou = true;
    }
    // O ML às vezes demora uns segundos pra aceitar a exclusão depois de encerrar.
    for (let tentativa = 1; ; tentativa++) {
      try {
        await axios.put(`${ML_API}/items/${itemId}`, { deleted: "true" }, { headers });
        break;
      } catch (err) {
        if (tentativa >= 4) throw err;
        await esperar(tentativa * 1500);
      }
    }
    await pool.query("UPDATE anuncio_exclusoes SET resultado = 'excluido' WHERE id = $1", [registroId]);
    return { itemId, ok: true, erro: null };
  } catch (err) {
    const erro = encerrou
      ? `Foi ENCERRADO, mas o Mercado Livre não excluiu: ${textoDoErro(err)}. Tente excluir de novo (aba Encerrados).`
      : textoDoErro(err);
    if (registroId !== null) {
      await pool
        .query("UPDATE anuncio_exclusoes SET resultado = $2, erro = $3 WHERE id = $1", [
          registroId,
          encerrou ? "encerrado" : "falhou",
          erro,
        ])
        .catch(() => undefined);
    }
    return { itemId, ok: false, erro };
  }
}

export async function excluirAnuncios(
  usuario: { id: number; nome: string },
  lojaId: number,
  ids: string[]
): Promise<ResultadoExclusao[]> {
  const loja = await lojaDoMercadoLivre(lojaId);
  const resultados: ResultadoExclusao[] = [];
  // Um de cada vez: é uma ação sem volta e o ML limita chamadas de escrita.
  for (const itemId of ids) resultados.push(await excluirUm(usuario, loja, itemId));
  return resultados;
}

// lojas undefined = todas (dono).
export async function listarHistoricoExclusoes(lojas?: number[]): Promise<HistoricoExclusao[]> {
  const { rows } = await pool.query<{
    id: number;
    loja_nome: string;
    item_id: string;
    titulo: string | null;
    sku: string | null;
    resultado: string;
    erro: string | null;
    usuario_nome: string | null;
    criado_em: Date;
  }>(
    `SELECT e.id, l.nome AS loja_nome, e.item_id, e.titulo, e.sku, e.resultado, e.erro, e.usuario_nome, e.criado_em
     FROM anuncio_exclusoes e JOIN lojas l ON l.id = e.loja_id
     WHERE $1::int[] IS NULL OR e.loja_id = ANY($1)
     ORDER BY e.id DESC LIMIT 100`,
    [lojas ?? null]
  );
  return rows.map((r) => ({
    id: r.id,
    lojaNome: r.loja_nome,
    itemId: r.item_id,
    titulo: r.titulo,
    sku: r.sku,
    resultado: r.resultado,
    erro: r.erro,
    usuarioNome: r.usuario_nome,
    criadoEm: new Date(r.criado_em).toISOString(),
  }));
}
