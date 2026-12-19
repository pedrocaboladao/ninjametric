import { pool } from "../db/pool";
import axios from "axios";
import { listLojas, getValidAccessToken } from "./tokenStore";
import { listarItensAtivos, getItemsBasicInfo } from "./mercadoLivreApi";
import { listarProdutos } from "./produtosService";
import { normalizarSku } from "./financeiroService";
import {
  extrairItemIdDaUrl,
  extrairCatalogoDaUrl,
  resolverItemIdPorUserProduct,
  getItemFullComToken,
  definirSkuDoItem,
  definirSkusDasVariacoes,
  extrairSkuDoItem,
  MlItemFull,
  atualizarFichaDoItem,
  trocarDescricaoDoItem,
  trocarTituloDoItem,
  getItemDescriptionComToken,
  atualizarPrecoItem,
  criarDescontoDoVendedor, tirarDescontoDoVendedor,
} from "./mercadoLivreItems";

// Edição de anúncio pela API oficial — hoje só o SKU. Regras que esta tela segue:
// só muda quando uma pessoa confirma; grava apenas o SKU (preço, estoque, fotos
// e título não são enviados); confere no ML depois de gravar; e guarda o SKU
// antigo em anuncio_sku_historico pra dar pra desfazer.

export interface VariacaoEditavel {
  id: number;
  nome: string;
  sku: string | null;
  custo: number | null;
  // Pra tela avisar antes de tirar uma cor (aba SKU, "Tirar cores").
  estoque: number | null;
  vendidas: number | null;
  // Os campos que formam a cor (ex.: Acabamento e Cor), pra "Adicionar cor"
  // abrir preenchido com os de uma cor que já existe.
  combinacao: { id: string; nome: string; valor: string }[];
}

export interface AnuncioEditavel {
  lojaId: number;
  lojaNome: string;
  itemId: string;
  titulo: string;
  foto: string | null;
  preco: number;
  // SKU do anúncio quando ele não tem variações (null se vazio).
  sku: string | null;
  custo: number | null;
  variacoes: VariacaoEditavel[];
}

export interface HistoricoSku {
  id: number;
  lojaNome: string;
  itemId: string;
  variacaoId: string | null;
  skuAntigo: string | null;
  skuNovo: string;
  usuarioNome: string | null;
  criadoEm: string;
}

const TAMANHO_MAXIMO_SKU = 100;

export async function lojaDoMercadoLivre(lojaId: number) {
  const loja = (await listLojas()).find((l) => l.id === lojaId);
  if (!loja || loja.ml_user_id === null) throw new Error("Essa loja não tem conta do Mercado Livre conectada.");
  return loja;
}

async function custosPorSku(): Promise<Map<string, number>> {
  const produtos = await listarProdutos();
  const mapa = new Map<string, number>();
  for (const p of produtos) {
    if (p.custo !== null && p.custo !== undefined) mapa.set(normalizarSku(p.sku), p.custo);
  }
  return mapa;
}

export async function custoDoSku(sku: string): Promise<number | null> {
  return (await custosPorSku()).get(normalizarSku(sku)) ?? null;
}

// Aceita o código (MLB123 ou só os números) ou o link do anúncio.
export async function descobrirItemId(lojaId: number, mlUserId: number, entrada: string): Promise<string> {
  const texto = entrada.trim();
  if (/^\d{6,}$/.test(texto)) return `MLB${texto}`;
  if (/^https?:/i.test(texto) && (await extrairCatalogoDaUrl(texto))) {
    throw new Error("Esse é o link da página de catálogo, não do seu anúncio. Cole o código MLB do anúncio.");
  }
  const id = await extrairItemIdDaUrl(texto);
  if (id.tipo === "item") return id.id;
  const itemId = await resolverItemIdPorUserProduct(lojaId, mlUserId, id.id);
  if (!itemId) throw new Error("Não achei anúncio desse produto nessa loja.");
  return itemId;
}

export async function lerItem(lojaId: number, itemId: string): Promise<MlItemFull> {
  try {
    return await getItemFullComToken(lojaId, itemId);
  } catch (err) {
    const status = (err as { response?: { status?: number } }).response?.status;
    if (status === 403 || status === 404) {
      throw new Error(`O anúncio ${itemId} não foi encontrado nessa loja. Confira o código e a loja escolhida.`);
    }
    throw err;
  }
}

export function nomeDaVariacao(v: MlItemFull["variations"][number]): string {
  const partes = (v.attribute_combinations ?? []).map((a) => a.value_name).filter(Boolean);
  return partes.length > 0 ? partes.join(" · ") : `Variação ${v.id}`;
}

export async function buscarAnuncio(lojaId: number, entrada: string): Promise<AnuncioEditavel> {
  const loja = await lojaDoMercadoLivre(lojaId);
  const itemId = await descobrirItemId(lojaId, loja.ml_user_id as number, entrada);
  const [item, custos] = await Promise.all([lerItem(lojaId, itemId), custosPorSku()]);
  const custoDe = (sku: string | null) => (sku ? custos.get(normalizarSku(sku)) ?? null : null);

  const variacoes = (item.variations ?? []).map((v) => {
    const sku = extrairSkuDoItem(v) ?? null;
    return {
      id: v.id,
      nome: nomeDaVariacao(v),
      sku,
      custo: custoDe(sku),
      estoque: v.available_quantity ?? null,
      vendidas: v.sold_quantity ?? null,
      combinacao: (v.attribute_combinations ?? []).map((a) => ({ id: a.id, nome: a.name ?? a.id, valor: a.value_name ?? "" })),
    };
  });
  const sku = variacoes.length > 0 ? null : extrairSkuDoItem(item) ?? null;

  return {
    lojaId,
    lojaNome: loja.nome,
    itemId,
    titulo: item.title,
    foto: item.pictures?.[0]?.secure_url ?? null,
    preco: item.price,
    sku,
    custo: custoDe(sku),
    variacoes,
  };
}

function validarSku(valor: unknown): string {
  const sku = typeof valor === "string" ? valor.trim() : "";
  if (!sku) throw new Error("O SKU novo não pode ficar vazio.");
  if (sku.length > TAMANHO_MAXIMO_SKU || /[\r\n\t]/.test(sku)) {
    throw new Error(`SKU inválido (máximo de ${TAMANHO_MAXIMO_SKU} caracteres, sem quebra de linha).`);
  }
  return sku;
}

export async function alterarSku(
  usuario: { id: number; nome: string },
  lojaId: number,
  itemId: string,
  mudancas: { sku?: unknown; variacoes?: { id: unknown; sku: unknown }[] }
): Promise<AnuncioEditavel> {
  await lojaDoMercadoLivre(lojaId);
  if (!/^MLB\d+$/.test(itemId)) throw new Error("Código de anúncio inválido.");

  // Relê na hora de gravar: o anúncio pode ter mudado desde que a tela abriu.
  const item = await lerItem(lojaId, itemId);
  const variacoes = item.variations ?? [];
  const registros: { variacaoId: number | null; antigo: string | null; novo: string }[] = [];

  if (variacoes.length > 0) {
    const novos = new Map<number, string>();
    for (const m of mudancas.variacoes ?? []) {
      const v = variacoes.find((x) => x.id === Number(m.id));
      if (!v) throw new Error("Uma das variações não existe mais nesse anúncio. Busque o anúncio de novo.");
      const novo = validarSku(m.sku);
      const antigo = extrairSkuDoItem(v) ?? null;
      if (novo === antigo) continue;
      novos.set(v.id, novo);
      registros.push({ variacaoId: v.id, antigo, novo });
    }
    if (registros.length === 0) throw new Error("Nenhum SKU foi alterado.");
    // Manda TODAS as variações: o ML apaga as que não forem enviadas. As que
    // não mudam vão só com o id e ficam intactas.
    await definirSkusDasVariacoes(
      lojaId,
      itemId,
      variacoes.map((v) => ({ id: v.id, sku: novos.get(v.id) })),
      "O Mercado Livre não aceitou o SKU novo"
    );
  } else {
    const novo = validarSku(mudancas.sku);
    const antigo = extrairSkuDoItem(item) ?? null;
    if (novo === antigo) throw new Error("O SKU novo é igual ao atual.");
    registros.push({ variacaoId: null, antigo, novo });
    await definirSkuDoItem(lojaId, itemId, novo, "O Mercado Livre não aceitou o SKU novo");
  }

  for (const r of registros) {
    await pool.query(
      `INSERT INTO anuncio_sku_historico (loja_id, item_id, variacao_id, sku_antigo, sku_novo, usuario_id, usuario_nome)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [lojaId, itemId, r.variacaoId, r.antigo, r.novo, usuario.id, usuario.nome]
    );
  }

  // Confere se mudou de verdade: o ML às vezes aceita a chamada e ignora o campo.
  const depois = await buscarAnuncio(lojaId, itemId);
  const naoMudou = registros.some((r) => {
    const atual = r.variacaoId === null ? depois.sku : depois.variacoes.find((v) => v.id === r.variacaoId)?.sku;
    return atual !== r.novo;
  });
  if (naoMudou) {
    throw new Error("O Mercado Livre recebeu o pedido, mas o SKU ainda não mudou. Confira o anúncio em alguns minutos.");
  }
  return depois;
}

export async function listarHistoricoSku(lojasPermitidas?: number[]): Promise<HistoricoSku[]> {
  const { rows } = await pool.query<{
    id: number;
    loja_nome: string;
    item_id: string;
    variacao_id: string | null;
    sku_antigo: string | null;
    sku_novo: string;
    usuario_nome: string | null;
    criado_em: Date;
  }>(
    `SELECT h.id, l.nome AS loja_nome, h.item_id, h.variacao_id, h.sku_antigo, h.sku_novo, h.usuario_nome, h.criado_em
     FROM anuncio_sku_historico h
     JOIN lojas l ON l.id = h.loja_id
     WHERE $1::int[] IS NULL OR h.loja_id = ANY($1)
     ORDER BY h.id DESC
     LIMIT 50`,
    [lojasPermitidas ?? null]
  );
  return rows.map((r) => ({
    id: r.id,
    lojaNome: r.loja_nome,
    itemId: r.item_id,
    variacaoId: r.variacao_id,
    skuAntigo: r.sku_antigo,
    skuNovo: r.sku_novo,
    usuarioNome: r.usuario_nome,
    criadoEm: new Date(r.criado_em).toISOString(),
  }));
}

// Descrição e ficha de um anúncio que já está no ar. A ficha mescla por id:
// só os campos enviados mudam. Depois de gravar, relê pra conferir.
export interface ConteudoDoAnuncio {
  itemId: string;
  titulo: string;
  familia: string | null;
  descricao: string;
  ficha: Array<{ id: string; nome: string; valor: string | null }>;
}

export async function lerConteudo(lojaId: number, entrada: string): Promise<ConteudoDoAnuncio> {
  const loja = await lojaDoMercadoLivre(lojaId);
  const itemId = await descobrirItemId(lojaId, loja.ml_user_id as number, entrada);
  const [item, descricao] = await Promise.all([lerItem(lojaId, itemId), getItemDescriptionComToken(lojaId, itemId)]);
  return {
    itemId,
    titulo: item.title,
    familia: item.family_name ?? null,
    descricao,
    ficha: (item.attributes ?? []).map((a) => ({ id: a.id, nome: a.name ?? a.id, valor: a.value_name ?? null })),
  };
}

export async function alterarConteudo(
  lojaId: number,
  itemId: string,
  pedido: { titulo?: string; descricao?: string; atributos?: Array<{ id: string; value_name: string }> }
): Promise<ConteudoDoAnuncio> {
  await lojaDoMercadoLivre(lojaId);
  if (!/^MLB\d+$/.test(itemId)) throw new Error("Código de anúncio inválido.");
  if (!pedido.titulo && !pedido.descricao && !pedido.atributos?.length) throw new Error("Nada pra alterar.");
  if (pedido.titulo) {
    const item = await lerItem(lojaId, itemId);
    await trocarTituloDoItem(lojaId, itemId, pedido.titulo, Boolean(item.family_name));
  }
  if (pedido.atributos?.length) {
    if (pedido.atributos.some((a) => a.id === "SELLER_SKU")) {
      throw new Error("O SKU muda pela tela de SKU, não por aqui.");
    }
    await atualizarFichaDoItem(lojaId, itemId, pedido.atributos as MlItemFull["attributes"]);
  }
  if (pedido.descricao) await trocarDescricaoDoItem(lojaId, itemId, pedido.descricao);
  return lerConteudo(lojaId, itemId);
}

// Sobe o preço cheio do anúncio e cria em seguida o "Desconto por porcentagem"
// que leva o preço final ao valor pedido (plano 999 da Collor Mix, 12/2026:
// cheio = Tabela/0,90, final = Tabela). Pelo painel do Mercado Livre cada
// anúncio leva ~1 min e a conta pede reconhecimento facial de tempos em
// tempos; pela API são segundos e sem selfie.
// Travas: só anúncio ativo, sem variações dentro e sem promoção ativa; o preço
// de hoje tem que ser o informado (ou já o cheio novo, pra poder repetir); e
// se a promoção for recusada o preço volta ao de antes na hora, pra nenhum
// anúncio ficar no ar com o preço cheio sem desconto.
export interface PrecoComPromocao {
  itemId: string;
  precoAntes: number;
  precoCheio: number;
  precoFinal: number;
  inicio: string;
  fim: string;
}

function horaLocalSp(d: Date): string {
  const p = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "America/Sao_Paulo",
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
  }).format(d);
  return p.replace(" ", "T");
}

export async function aplicarPrecoComPromocao(
  lojaId: number,
  itemId: string,
  pedido: { precoHoje: number; precoCheio: number; precoFinal: number; dataFim: string }
): Promise<PrecoComPromocao> {
  await lojaDoMercadoLivre(lojaId);
  if (!/^MLB\d+$/.test(itemId)) throw new Error("Código de anúncio inválido.");
  const { precoHoje, precoCheio, precoFinal, dataFim } = pedido;
  if (![precoHoje, precoCheio, precoFinal].every((v) => Number.isFinite(v) && v > 0)) {
    throw new Error("Preços inválidos.");
  }
  if (precoFinal >= precoCheio) throw new Error("O preço final tem que ficar abaixo do cheio.");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dataFim)) throw new Error("Data final inválida (AAAA-MM-DD).");
  const inicio = horaLocalSp(new Date(Date.now() + 2 * 60 * 1000));
  const fim = `${dataFim}T23:59:59`;
  if (fim <= inicio) throw new Error("A data final já passou.");

  const item = await lerItem(lojaId, itemId);
  if (item.status !== "active") throw new Error(`Anúncio não está ativo (${item.status ?? "?"}).`);
  if (item.variations?.length) throw new Error("Anúncio com variações dentro: fora desta rota.");
  if (item.original_price && item.original_price > item.price) {
    throw new Error(`Anúncio já tem promoção ativa (${item.price} de ${item.original_price}).`);
  }
  const precoAntes = item.price;
  const igual = (a: number, b: number) => Math.abs(a - b) < 0.005;
  if (!igual(precoAntes, precoHoje) && !igual(precoAntes, precoCheio)) {
    throw new Error(`O preço de hoje é ${precoAntes}, não ${precoHoje}.`);
  }

  if (!igual(precoAntes, precoCheio)) await atualizarPrecoItem(lojaId, itemId, precoCheio);
  try {
    await criarDescontoDoVendedor(lojaId, itemId, precoFinal, inicio, fim);
  } catch (err) {
    if (!igual(precoAntes, precoCheio)) {
      try {
        await atualizarPrecoItem(lojaId, itemId, precoAntes);
      } catch (errVolta) {
        throw new Error(
          `${err instanceof Error ? err.message : err} — e o preço NÃO voltou a ${precoAntes}: ${errVolta instanceof Error ? errVolta.message : errVolta}`
        );
      }
    }
    throw err;
  }
  return { itemId, precoAntes, precoCheio, precoFinal, inicio, fim };
}

// Só troca o preço cheio, sem promoção (12/2026: Pedra Ingá 40KG da Collor
// Mix vendia abaixo da Tabela). Pela API o preço muda só no anúncio pedido; a
// tela "Alterar anúncio" do ML muda a família inteira. Só mexe se o preço de
// hoje é o informado e não há promoção ativa (o cheio mudaria por baixo dela).
export async function aplicarPrecoNovo(
  lojaId: number,
  itemId: string,
  pedido: { precoHoje: number; precoNovo: number }
): Promise<{ itemId: string; precoAntes: number; precoNovo: number }> {
  await lojaDoMercadoLivre(lojaId);
  if (!/^MLB\d+$/.test(itemId)) throw new Error("Código de anúncio inválido.");
  const { precoHoje, precoNovo } = pedido;
  if (![precoHoje, precoNovo].every((v) => Number.isFinite(v) && v > 0)) throw new Error("Preços inválidos.");
  const item = await lerItem(lojaId, itemId);
  if (item.status !== "active") throw new Error(`Anúncio não está ativo (${item.status ?? "?"}).`);
  if (item.variations?.length) throw new Error("Anúncio com variações dentro: fora desta rota.");
  if (item.original_price && item.original_price > item.price) {
    throw new Error(`Anúncio tem promoção ativa (${item.price} de ${item.original_price}).`);
  }
  const igual = (a: number, b: number) => Math.abs(a - b) < 0.005;
  if (!igual(item.price, precoHoje)) throw new Error(`O preço de hoje é ${item.price}, não ${precoHoje}.`);
  if (!igual(item.price, precoNovo)) await atualizarPrecoItem(lojaId, itemId, precoNovo);
  return { itemId, precoAntes: item.price, precoNovo };
}

// Tira o desconto próprio (PRICE_DISCOUNT) e o anúncio volta ao preço cheio.
// 12/2026: Resiflex com desconto abaixo da Tabela, e a tela do ML dava erro.
// Só tira se o preço cheio é o informado, pra não deixar o anúncio num preço
// que ninguém conferiu.
export async function tirarDescontoProprio(
  lojaId: number,
  itemId: string,
  precoCheio: number
): Promise<{ itemId: string; precoCheio: number }> {
  await lojaDoMercadoLivre(lojaId);
  if (!/^MLB\d+$/.test(itemId)) throw new Error("Código de anúncio inválido.");
  if (!Number.isFinite(precoCheio) || precoCheio <= 0) throw new Error("Preço cheio inválido.");
  const item = await lerItem(lojaId, itemId);
  if (item.status !== "active") throw new Error(`Anúncio não está ativo (${item.status ?? "?"}).`);
  const cheio = item.original_price && item.original_price > item.price ? item.original_price : item.price;
  if (Math.abs(cheio - precoCheio) >= 0.005) throw new Error(`O preço cheio é ${cheio}, não ${precoCheio}.`);
  await tirarDescontoDoVendedor(lojaId, itemId);
  return { itemId, precoCheio };
}

// Retrato de preço e promoção de todos os anúncios ativos de uma loja — só
// leitura. Criado em 12/2026 porque a lista de anúncios do painel do Mercado
// Livre ficou fora do ar ("Não foi possível mostrar seus anúncios") e era a
// única fonte pra conferir se cada anúncio está em promoção e no preço da
// Tabela. Roda em segundo plano (a loja grande passa de 2 mil anúncios, uma
// chamada de promoção por anúncio); a tela/o script pede de novo até vir
// "pronto". Fica na memória: um deploy no meio perde o retrato.
export interface LinhaDoRetrato {
  itemId: string;
  sku: string | null;
  titulo: string;
  tipo: string | null;
  preco: number;
  promocoes: Array<{ tipo: string; nome: string | null; precoFinal: number | null }>;
  precoFinal: number;
  erro?: string;
}

interface RetratoEmAndamento {
  estado: "rodando" | "pronto" | "falhou";
  iniciadoEm: string;
  total: number;
  // Soma do paging.total que o ML informa por tipo de anúncio (conferência).
  totalMl?: number;
  feitos: number;
  itens: LinhaDoRetrato[];
  erro?: string;
}

const retratos = new Map<number, RetratoEmAndamento>();

async function promocoesAtivasDoItem(lojaId: number, itemId: string): Promise<LinhaDoRetrato["promocoes"]> {
  for (let tentativa = 0; ; tentativa++) {
    try {
      const accessToken = await getValidAccessToken(lojaId);
      const { data } = await axios.get<Array<{ type?: string; name?: string; status: string; deal_price?: number; price?: number }>>(
        `https://api.mercadolibre.com/seller-promotions/items/${itemId}`,
        { headers: { Authorization: `Bearer ${accessToken}` }, params: { app_version: "v2" } }
      );
      return data
        .filter((p) => p.status === "started")
        .map((p) => ({ tipo: p.type ?? "?", nome: p.name ?? null, precoFinal: p.deal_price ?? p.price ?? null }));
    } catch (err) {
      const status = axios.isAxiosError(err) ? err.response?.status ?? 0 : 0;
      if (tentativa < 3 && (status === 0 || status === 409 || status === 429 || status >= 500)) {
        await new Promise((r) => setTimeout(r, 2000 * (tentativa + 1)));
        continue;
      }
      throw err;
    }
  }
}

// listarItensAtivos parou em 2.500 na Collor Mix (10/12/2026), que tem mais
// que isso: o scan do ML não entregou o resto. Aqui a busca é repetida por
// tipo de anúncio (cada um fica abaixo do teto) e somada à lista geral; o
// total que o próprio ML informa vai junto no retrato pra conferir.
async function idsAtivosPorTipo(lojaId: number, mlUserId: number, tipo: string): Promise<{ ids: string[]; totalMl: number }> {
  const accessToken = await getValidAccessToken(lojaId);
  const ids: string[] = [];
  let scrollId: string | undefined;
  let totalMl = 0;
  // 600 páginas de 100: a Palazzo Collors tinha 27.472 ativos em 12/12/2026.
  for (let pagina = 0; pagina < 600; pagina++) {
    const { data } = await axios.get<{ results: string[]; scroll_id?: string; paging?: { total?: number } }>(
      `https://api.mercadolibre.com/users/${mlUserId}/items/search`,
      {
        headers: { Authorization: `Bearer ${accessToken}` },
        params: { status: "active", listing_type_id: tipo, search_type: "scan", limit: 100, ...(scrollId ? { scroll_id: scrollId } : {}) },
      }
    );
    if (pagina === 0) totalMl = data.paging?.total ?? 0;
    ids.push(...data.results);
    if (data.results.length === 0 || !data.scroll_id) break;
    scrollId = data.scroll_id;
  }
  return { ids, totalMl };
}

async function montarRetrato(lojaId: number, mlUserId: number, r: RetratoEmAndamento): Promise<void> {
  const geral = await listarItensAtivos(lojaId, mlUserId);
  const porTipo = await Promise.all(["gold_pro", "gold_special", "free"].map((t) => idsAtivosPorTipo(lojaId, mlUserId, t)));
  r.totalMl = porTipo.reduce((s, t) => s + t.totalMl, 0);
  const ids = Array.from(new Set([...geral, ...porTipo.flatMap((t) => t.ids)]));
  r.total = ids.length;
  const info = await getItemsBasicInfo(lojaId, ids);
  let i = 0;
  const worker = async () => {
    while (i < ids.length) {
      const itemId = ids[i++];
      const item = info.get(itemId);
      const linha: LinhaDoRetrato = {
        itemId,
        sku: item?.seller_custom_field ?? null,
        titulo: item?.title ?? "",
        tipo: item?.listing_type_id ?? null,
        preco: item?.price ?? 0,
        promocoes: [],
        precoFinal: item?.price ?? 0,
      };
      if (!item) linha.erro = "não li o anúncio";
      try {
        linha.promocoes = await promocoesAtivasDoItem(lojaId, itemId);
        const precos = linha.promocoes.map((p) => p.precoFinal).filter((v): v is number => v !== null && v > 0);
        if (precos.length) linha.precoFinal = Math.min(...precos);
      } catch (err) {
        linha.erro = `promoção: ${err instanceof Error ? err.message : String(err)}`;
      }
      r.itens.push(linha);
      r.feitos++;
    }
  };
  await Promise.all(Array.from({ length: 8 }, worker));
}

export async function retratoDePrecos(lojaId: number, refazer: boolean): Promise<RetratoEmAndamento> {
  const loja = await lojaDoMercadoLivre(lojaId);
  const atual = retratos.get(lojaId);
  if (atual && (atual.estado === "rodando" || !refazer)) return atual;
  const r: RetratoEmAndamento = { estado: "rodando", iniciadoEm: new Date().toISOString(), total: 0, feitos: 0, itens: [] };
  retratos.set(lojaId, r);
  montarRetrato(lojaId, loja.ml_user_id as number, r)
    .then(() => {
      r.estado = "pronto";
    })
    .catch((err) => {
      r.estado = "falhou";
      r.erro = err instanceof Error ? err.message : String(err);
    });
  return r;
}
