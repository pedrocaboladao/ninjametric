import axios from "axios";
import { pool } from "../db/pool";
import { getValidAccessToken } from "./tokenStore";
import { lojaDoMercadoLivre } from "./editarAnuncioService";
import { getItemFullComToken, getItemDescriptionComToken, extrairSkuDoItem, MlAttribute } from "./mercadoLivreItems";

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
  for (let pagina = 0; pagina < 100; pagina++) {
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
}

const CAMPOS =
  "id,title,price,thumbnail,permalink,status,sub_status,sold_quantity,available_quantity,seller_custom_field,seller_id,attributes";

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
        params: { ids: lote.join(","), attributes: CAMPOS },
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
        const { data } = await axios.get<ItemResumido>(`${ML_API}/items/${id}`, { headers, params: { attributes: CAMPOS } });
        lidos.set(id, data);
      } catch {
        // não existe ou não é dessa loja: fica de fora da lista
      }
    })
  );

  return ids.flatMap((id) => {
    const item = lidos.get(id);
    if (!item || (item.seller_id !== undefined && item.seller_id !== loja.ml_user_id)) return [];
    return [
      {
        itemId: item.id,
        titulo: item.title,
        sku: extrairSkuDoItem(item) ?? null,
        preco: item.price,
        situacao: item.status,
        excluido: item.sub_status?.includes("deleted") ?? false,
        vendidos: item.sold_quantity ?? 0,
        estoque: item.available_quantity ?? 0,
        foto: item.thumbnail ? item.thumbnail.replace(/^http:/, "https:") : null,
        link: item.permalink ?? null,
      },
    ];
  });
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
    if (item.seller_id !== undefined && item.seller_id !== loja.ml_user_id) {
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
