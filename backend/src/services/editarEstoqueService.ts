import axios from "axios";
import { randomUUID } from "crypto";
import { pool } from "../db/pool";
import { getValidAccessToken } from "./tokenStore";
import { extrairSkuDoItem, MlItemFull } from "./mercadoLivreItems";
import { lerItem, lojaDoMercadoLivre, nomeDaVariacao } from "./editarAnuncioService";

// Aba Estoque do Editar anúncio (26/12/2026, pedido do dono). Até aqui o painel
// só repunha estoque de anúncio que o Mercado Livre já tinha pausado por falta
// dele (Revisar anúncios); em anúncio ativo não dava pra zerar, baixar nem
// corrigir. Nasceu de uma lista do Hudson com 38 anúncios da Hangar em cor que
// não existe na Tabela de Preços, que ele queria parar de vender sem excluir.
//
// Mesmas regras das outras abas: conferir é só leitura, nada muda sem
// confirmação, só o estoque vai no pedido, o pedido leva o estoque visto na
// conferência (quem mudou no meio é recusado), tudo é relido depois de gravar e
// cada mudança fica em anuncio_estoque_historico.
//
// - Estoque zero em anúncio sem cores dentro: o Mercado Livre pausa o anúncio
//   ("sem estoque") e reativa sozinho quando o estoque volta.
// - Anúncio com as cores dentro: cada cor tem o seu estoque. TODAS as cores vão
//   no pedido, as que não mudam só com o id (o Mercado Livre apaga a cor que não
//   for enviada).
// - Full: o estoque é o do galpão do Mercado Livre, não muda por aqui.
// - No modelo novo (cada cor é um anúncio) o estoque é do produto: outro anúncio
//   da loja com o mesmo user_product_id (ex.: o de catálogo e o comum da mesma
//   cor) divide o estoque. A conferência avisa quais são.

const ML_API = "https://api.mercadolibre.com";
const MAXIMO_POR_CONFERENCIA = 50;
const MAXIMO_POR_GRAVACAO = 10;
const EM_PARALELO = 5;
export const ESTOQUE_MAXIMO = 99999;

type ItemComEstoque = MlItemFull & {
  seller_id?: number | string;
  sub_status?: string[];
  shipping: MlItemFull["shipping"] & { logistic_type?: string };
};

export interface LinhaDeEstoque {
  // null = anúncio sem cores dentro (o estoque é do anúncio).
  variacaoId: number | null;
  nome: string | null;
  sku: string | null;
  estoque: number;
  vendidas: number | null;
}

export interface EstoqueConferido {
  itemId: string;
  titulo: string | null;
  status: string | null;
  pausadoSemEstoque: boolean;
  catalogo: boolean;
  linhas: LinhaDeEstoque[];
  // Outros anúncios da loja que são o mesmo produto no Mercado Livre: dividem o estoque.
  dividemEstoque: string[];
  problema: string | null;
}

export interface EstoqueMudado {
  itemId: string;
  ok: boolean;
  erro: string | null;
  aviso: string | null;
  status: string | null;
  // Como ficou depois de gravar (relido no Mercado Livre).
  linhas: { variacaoId: number | null; estoque: number }[];
}

export interface HistoricoDeEstoque {
  id: number;
  lojaId: number;
  lojaNome: string;
  itemId: string;
  titulo: string | null;
  variacaoId: number | null;
  nome: string | null;
  sku: string | null;
  estoqueAntes: number;
  estoquePedido: number;
  estoqueDepois: number | null;
  resultado: string;
  erro: string | null;
  loteId: string | null;
  usuarioNome: string | null;
  criadoEm: string;
}

const esperar = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function emParalelo<T, R>(itens: T[], limite: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const saida: R[] = new Array(itens.length);
  let proximo = 0;
  await Promise.all(
    Array.from({ length: Math.min(limite, itens.length) }, async () => {
      while (proximo < itens.length) {
        const i = proximo++;
        saida[i] = await fn(itens[i]);
      }
    })
  );
  return saida;
}

function lerCodigo(valor: unknown): string {
  const itemId = typeof valor === "string" ? valor.trim().toUpperCase() : "";
  if (!/^MLB\d+$/.test(itemId)) throw new Error("Código de anúncio inválido.");
  return itemId;
}

export function linhasDoAnuncio(item: MlItemFull): LinhaDeEstoque[] {
  const variacoes = item.variations ?? [];
  if (variacoes.length === 0) {
    return [{ variacaoId: null, nome: null, sku: extrairSkuDoItem(item) ?? null, estoque: item.available_quantity ?? 0, vendidas: null }];
  }
  return variacoes.map((v) => ({
    variacaoId: v.id,
    nome: nomeDaVariacao(v),
    sku: extrairSkuDoItem(v) ?? null,
    estoque: v.available_quantity ?? 0,
    vendidas: v.sold_quantity ?? null,
  }));
}

export function porQueNaoDa(item: ItemComEstoque, mlUserId: number | string | null): string | null {
  // ml_user_id chega do banco como texto: comparar sempre com Number().
  if (item.seller_id !== undefined && Number(item.seller_id) !== Number(mlUserId)) return "Esse anúncio não é dessa loja.";
  if (item.status === "closed") return "O anúncio está encerrado.";
  if (item.shipping?.logistic_type === "fulfillment") {
    return "O estoque desse anúncio fica no Full (galpão do Mercado Livre): não muda por aqui.";
  }
  return null;
}

// Outros anúncios da loja com o mesmo user_product_id, menos os encerrados. Se
// a busca falhar a lista vem vazia: é só um aviso na tela.
async function quemDivideOEstoque(lojaId: number, mlUserId: number | string, item: MlItemFull): Promise<string[]> {
  if (!item.user_product_id) return [];
  try {
    const headers = { Authorization: `Bearer ${await getValidAccessToken(lojaId)}` };
    const { data } = await axios.get<{ results?: string[] }>(`${ML_API}/users/${mlUserId}/items/search`, {
      headers,
      params: { user_product_id: item.user_product_id },
    });
    const outros = (data.results ?? []).filter((id) => id !== item.id).slice(0, 8);
    const vivos = await Promise.all(
      outros.map(async (id) => {
        try {
          const r = await axios.get<{ status?: string }>(`${ML_API}/items/${id}`, { headers, params: { attributes: "id,status" } });
          return r.data.status === "closed" ? null : id;
        } catch {
          return null;
        }
      })
    );
    return vivos.filter((id): id is string => id !== null);
  } catch {
    return [];
  }
}

export async function conferirEstoques(lojaId: number, bruto: unknown): Promise<EstoqueConferido[]> {
  if (!Array.isArray(bruto) || bruto.length === 0) throw new Error("Nenhum anúncio na lista.");
  if (bruto.length > MAXIMO_POR_CONFERENCIA) throw new Error(`No máximo ${MAXIMO_POR_CONFERENCIA} anúncios por pedido.`);
  const ids = [...new Set(bruto.map(lerCodigo))];
  const loja = await lojaDoMercadoLivre(lojaId);
  return emParalelo(ids, EM_PARALELO, async (itemId): Promise<EstoqueConferido> => {
    const base: EstoqueConferido = {
      itemId,
      titulo: null,
      status: null,
      pausadoSemEstoque: false,
      catalogo: false,
      linhas: [],
      dividemEstoque: [],
      problema: null,
    };
    try {
      const item = (await lerItem(lojaId, itemId)) as ItemComEstoque;
      const problema = porQueNaoDa(item, loja.ml_user_id);
      return {
        ...base,
        titulo: item.title,
        status: item.status ?? null,
        pausadoSemEstoque: item.status === "paused" && (item.sub_status ?? []).includes("out_of_stock"),
        catalogo: Boolean(item.catalog_listing),
        linhas: linhasDoAnuncio(item),
        dividemEstoque: problema ? [] : await quemDivideOEstoque(lojaId, loja.ml_user_id as number, item),
        problema,
      };
    } catch (err) {
      return { ...base, problema: err instanceof Error ? err.message.slice(0, 200) : "Não consegui ler o anúncio." };
    }
  });
}

interface LinhaPedida {
  variacaoId: number | null;
  estoqueVisto: number;
  estoqueNovo: number;
}

interface Pedido {
  itemId: string;
  linhas: LinhaPedida[];
}

const ehEstoque = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= ESTOQUE_MAXIMO;

export function lerPedidos(bruto: unknown): Pedido[] {
  if (!Array.isArray(bruto) || bruto.length === 0) throw new Error("Nenhum anúncio na lista.");
  if (bruto.length > MAXIMO_POR_GRAVACAO) throw new Error(`No máximo ${MAXIMO_POR_GRAVACAO} anúncios por pedido.`);
  const vistos = new Set<string>();
  return bruto.map((p) => {
    const itemId = lerCodigo(p?.itemId);
    if (vistos.has(itemId)) throw new Error(`${itemId} aparece duas vezes na lista.`);
    vistos.add(itemId);
    const brutas: unknown[] = Array.isArray(p?.linhas) ? p.linhas : [];
    if (brutas.length === 0 || brutas.length > 200) throw new Error(`Faltou o estoque novo de ${itemId}.`);
    const cores = new Set<number | null>();
    const linhas = brutas.map((b): LinhaPedida => {
      const l = b as { variacaoId?: unknown; estoqueVisto?: unknown; estoqueNovo?: unknown };
      const variacaoId = l.variacaoId === null || l.variacaoId === undefined ? null : Number(l.variacaoId);
      if (variacaoId !== null && (!Number.isSafeInteger(variacaoId) || variacaoId <= 0)) throw new Error(`Cor inválida em ${itemId}.`);
      if (cores.has(variacaoId)) throw new Error(`A mesma cor aparece duas vezes em ${itemId}.`);
      cores.add(variacaoId);
      if (!ehEstoque(l.estoqueVisto) || !ehEstoque(l.estoqueNovo)) {
        throw new Error(`Estoque inválido em ${itemId}: use um número inteiro de 0 a ${ESTOQUE_MAXIMO.toLocaleString("pt-BR")}.`);
      }
      return { variacaoId, estoqueVisto: l.estoqueVisto, estoqueNovo: l.estoqueNovo };
    });
    return { itemId, linhas };
  });
}

// O que vai no PUT, ou o motivo de não dar. Função pura: é aqui que mora a
// regra de nunca deixar uma cor de fora do pedido.
export function montarPedido(
  item: MlItemFull,
  pedidas: LinhaPedida[]
): { erro: string } | { corpo: Record<string, unknown> | null; mudancas: Array<LinhaDeEstoque & { novo: number }> } {
  const atuais = linhasDoAnuncio(item);
  const temCores = (item.variations ?? []).length > 0;
  const mudancas: Array<LinhaDeEstoque & { novo: number }> = [];
  for (const p of pedidas) {
    if (temCores && p.variacaoId === null) return { erro: "Esse anúncio tem as cores dentro: o estoque é de cada cor. Confira de novo." };
    if (!temCores && p.variacaoId !== null) return { erro: "Esse anúncio não tem mais cores dentro. Confira de novo." };
    const atual = atuais.find((a) => a.variacaoId === p.variacaoId);
    if (!atual) return { erro: "Uma das cores não existe mais nesse anúncio. Confira de novo." };
    if (atual.estoque !== p.estoqueVisto) {
      return { erro: `O estoque mudou desde a conferência (${atual.nome ? `${atual.nome}: ` : ""}agora é ${atual.estoque}). Confira de novo.` };
    }
    if (p.estoqueNovo !== atual.estoque) mudancas.push({ ...atual, novo: p.estoqueNovo });
  }
  if (mudancas.length === 0) return { corpo: null, mudancas };
  if (!temCores) return { corpo: { available_quantity: mudancas[0].novo }, mudancas };
  const novos = new Map(mudancas.map((m) => [m.variacaoId, m.novo]));
  return {
    corpo: {
      variations: (item.variations ?? []).map((v) => (novos.has(v.id) ? { id: v.id, available_quantity: novos.get(v.id) } : { id: v.id })),
    },
    mudancas,
  };
}

function textoDoErro(err: unknown): string {
  if (axios.isAxiosError(err)) {
    const corpo = err.response?.data as { message?: string; cause?: Array<{ message?: string; type?: string }> } | string | undefined;
    if (corpo && typeof corpo === "object") {
      const causas = (corpo.cause ?? []).filter((c) => c.type !== "warning" && c.message).map((c) => c.message as string);
      const texto = causas.length > 0 ? causas.join(" ") : corpo.message;
      if (texto) return `O Mercado Livre não aceitou: ${texto}`.slice(0, 300);
    }
    return `O Mercado Livre não aceitou o pedido (erro ${err.response?.status ?? "de rede"}).`;
  }
  return err instanceof Error ? err.message.slice(0, 300) : "Falha ao mudar o estoque.";
}

async function registrar(
  usuario: { id: number; nome: string },
  lojaId: number,
  item: MlItemFull,
  m: LinhaDeEstoque & { novo: number },
  depois: number | null,
  resultado: "mudou" | "nao_mudou" | "recusado",
  erro: string | null,
  loteId: string
): Promise<void> {
  await pool.query(
    `INSERT INTO anuncio_estoque_historico
       (loja_id, item_id, titulo, variacao_id, nome, sku, estoque_antes, estoque_pedido, estoque_depois, resultado, erro, lote_id, usuario_id, usuario_nome)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
    [lojaId, item.id, item.title, m.variacaoId, m.nome, m.sku, m.estoque, m.novo, depois, resultado, erro, loteId, usuario.id, usuario.nome]
  );
}

export async function mudarEstoques(
  usuario: { id: number; nome: string },
  lojaId: number,
  bruto: unknown,
  loteIdBruto?: unknown
): Promise<EstoqueMudado[]> {
  const pedidos = lerPedidos(bruto);
  const loja = await lojaDoMercadoLivre(lojaId);
  const loteId = typeof loteIdBruto === "string" && /^[\w-]{8,64}$/.test(loteIdBruto) ? loteIdBruto : randomUUID();

  return emParalelo(pedidos, 3, async ({ itemId, linhas }): Promise<EstoqueMudado> => {
    const falha = (erro: string): EstoqueMudado => ({ itemId, ok: false, erro, aviso: null, status: null, linhas: [] });
    try {
      const item = (await lerItem(lojaId, itemId)) as ItemComEstoque;
      const problema = porQueNaoDa(item, loja.ml_user_id);
      if (problema) return falha(problema);
      const plano = montarPedido(item, linhas);
      if ("erro" in plano) return falha(plano.erro);
      const como = (i: MlItemFull) => linhasDoAnuncio(i).map((l) => ({ variacaoId: l.variacaoId, estoque: l.estoque }));
      if (plano.corpo === null) return { itemId, ok: true, erro: null, aviso: "Já estava com esse estoque.", status: item.status ?? null, linhas: como(item) };

      // O que vale é o que ficou gravado: o Mercado Livre às vezes responde com
      // erro e a mudança foi feita, e às vezes aceita e demora a mostrar.
      let erro: string | null = null;
      try {
        await axios.put(`${ML_API}/items/${itemId}`, plano.corpo, { headers: { Authorization: `Bearer ${await getValidAccessToken(lojaId)}` } });
      } catch (err) {
        erro = textoDoErro(err);
      }

      let depois = item;
      const ficou = (m: { variacaoId: number | null }) => linhasDoAnuncio(depois).find((l) => l.variacaoId === m.variacaoId)?.estoque ?? null;
      for (const espera of [1200, 3000]) {
        await esperar(espera);
        depois = (await lerItem(lojaId, itemId)) as ItemComEstoque;
        if (plano.mudancas.every((m) => ficou(m) === m.novo)) break;
      }
      const naoMudaram = plano.mudancas.filter((m) => ficou(m) !== m.novo);
      for (const m of plano.mudancas) {
        const mudou = ficou(m) === m.novo;
        await registrar(usuario, lojaId, item, m, ficou(m), mudou ? "mudou" : erro ? "recusado" : "nao_mudou", mudou ? null : erro, loteId);
      }
      if (naoMudaram.length > 0) {
        return {
          itemId,
          ok: false,
          erro: erro ?? "O Mercado Livre recebeu o pedido, mas o estoque ainda não mudou. Confira em alguns minutos.",
          aviso: null,
          status: depois.status ?? null,
          linhas: como(depois),
        };
      }

      const total = linhasDoAnuncio(depois).reduce((s, l) => s + l.estoque, 0);
      const sub = (depois as ItemComEstoque).sub_status ?? [];
      const aviso =
        total === 0
          ? depois.status === "paused"
            ? "Ficou sem estoque: o Mercado Livre pausou o anúncio."
            : "Ficou sem estoque. O Mercado Livre pausa o anúncio em instantes."
          : depois.status === "paused"
            ? sub.includes("out_of_stock")
              ? "Estoque gravado. O Mercado Livre reativa o anúncio em instantes."
              : "Estoque gravado, mas o anúncio continua pausado por outro motivo."
            : null;
      return { itemId, ok: true, erro: null, aviso, status: depois.status ?? null, linhas: como(depois) };
    } catch (err) {
      return falha(textoDoErro(err));
    }
  });
}

// lojas undefined = todas (quem tem acesso a tudo).
export async function listarHistoricoDeEstoque(lojas?: number[]): Promise<HistoricoDeEstoque[]> {
  const { rows } = await pool.query<{
    id: number;
    loja_id: number;
    loja_nome: string;
    item_id: string;
    titulo: string | null;
    variacao_id: string | null;
    nome: string | null;
    sku: string | null;
    estoque_antes: number;
    estoque_pedido: number;
    estoque_depois: number | null;
    resultado: string;
    erro: string | null;
    lote_id: string | null;
    usuario_nome: string | null;
    criado_em: Date;
  }>(
    `SELECT h.id, h.loja_id, l.nome AS loja_nome, h.item_id, h.titulo, h.variacao_id, h.nome, h.sku, h.estoque_antes,
            h.estoque_pedido, h.estoque_depois, h.resultado, h.erro, h.lote_id, h.usuario_nome, h.criado_em
     FROM anuncio_estoque_historico h
     JOIN lojas l ON l.id = h.loja_id
     WHERE $1::int[] IS NULL OR h.loja_id = ANY($1)
     ORDER BY h.id DESC
     LIMIT 80`,
    [lojas ?? null]
  );
  return rows.map((r) => ({
    id: r.id,
    lojaId: r.loja_id,
    lojaNome: r.loja_nome,
    itemId: r.item_id,
    titulo: r.titulo,
    variacaoId: r.variacao_id === null ? null : Number(r.variacao_id),
    nome: r.nome,
    sku: r.sku,
    estoqueAntes: r.estoque_antes,
    estoquePedido: r.estoque_pedido,
    estoqueDepois: r.estoque_depois,
    resultado: r.resultado,
    erro: r.erro,
    loteId: r.lote_id,
    usuarioNome: r.usuario_nome,
    criadoEm: r.criado_em.toISOString(),
  }));
}
