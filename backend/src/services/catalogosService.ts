import axios from "axios";
import { pool } from "../db/pool";
import { listLojas, getValidAccessToken } from "./tokenStore";
import { listarProdutos } from "./produtosService";
import { normalizarSku } from "./financeiroService";
import { listarAnunciosDeCatalogoAtivos, buscarAnunciosAtivosDaLoja, getTaxaMlParaPreco, getFreteEstimadoPreVenda } from "./mercadoLivreApi";
import { getItemFullComToken, extrairSkuDoItem, atualizarFichaDoItem } from "./mercadoLivreItems";
import { publicarNoCatalogo } from "./clonarAnuncioService";
import { aplicarPrecos, calcularMargens } from "./centralPromocoesService";

// Catálogos: acha as páginas de catálogo do Mercado Livre em que alguma loja do
// grupo vende e a loja escolhida ainda não, e cria nelas um anúncio NOVO dessa
// loja, um por vez, com confirmação e histórico (pedido do dono, 13/12/2026).
//
// - Nunca vincula nem converte anúncio que já existe: é sempre um anúncio a
//   mais, copiado do anúncio de catálogo de outra loja do grupo (o "modelo").
// - O Mercado Livre não diz quem vende numa página de catálogo (ver CLAUDE.md,
//   "Página de catálogo"). O caminho é o inverso: listar os anúncios de catálogo
//   de cada loja e juntar pelo catalog_product_id. Esse mapa do grupo fica na
//   memória e é montado em segundo plano.
// - Loja cuja leitura falhou NÃO conta como "não está em página nenhuma": fica
//   marcada, e a tela não lista o que falta numa loja que não foi lida.

// Por enquanto só o login do dono usa (cria anúncio de verdade e mostra em que
// páginas cada loja do grupo está). Pra abrir, é aqui e em podeVerCatalogos.
export const DONO_DOS_CATALOGOS = "pedroca";

const VALIDADE_DO_MAPA_MS = 6 * 60 * 60 * 1000;
const LOJAS_EM_PARALELO = 3;
const POR_PAGINA = 25;
const DIAS_DE_VENDA = 60;
const TIPOS = ["gold_special", "gold_pro"] as const;
export type TipoDeAnuncio = (typeof TIPOS)[number];
// Trava da busca de anúncios de catálogo (listarItensDeCatalogoAtivos): loja
// que bate nela pode ter mais. Até 13/12/2026 a busca parava em 1.000.
const TETO_DA_LISTA = 30000;
const ESTOQUE_MAXIMO = 9999;
// A campanha própria pede pelo menos 5% de desconto sobre o preço cheio.
const DESCONTO_MINIMO_DA_CAMPANHA = 0.05;

interface Presenca {
  lojaId: number;
  itemId: string;
  preco: number;
  tipo: string;
  // SKU do anúncio, lido junto com o mapa; null = sem SKU ou não deu pra ler.
  sku: string | null;
}

interface LojaNoMapa {
  lojaId: number;
  nome: string;
  anuncios: number;
  paginas: number;
  // Bateu no teto da busca: pode ter mais anúncios de catálogo do que os lidos.
  noTeto: boolean;
  erro: string | null;
}

interface Mapa {
  montadoEm: number;
  segundos: number;
  lojas: LojaNoMapa[];
  porPagina: Map<string, Presenca[]>;
}

let mapa: Mapa | null = null;
let montando: { feitas: number; total: number; desde: number } | null = null;
let erroDaMontagem: string | null = null;

async function lojasDoMercadoLivre(): Promise<Array<{ id: number; nome: string; mlUserId: number; imposto: number }>> {
  return (await listLojas())
    .filter((l) => l.ml_user_id !== null && l.ml_user_id !== undefined)
    .map((l) => ({ id: l.id, nome: l.nome, mlUserId: Number(l.ml_user_id), imposto: l.imposto_percentual }));
}

const ML_API_BASE = "https://api.mercadolibre.com";

// SKU de cada anúncio de catálogo da loja, lido junto com o mapa: é ele que diz
// se o produto da página tem preço na Tabela de Preços. Lotes de 20 e, quando
// o lote é recusado (403 ResourceDeprecated, ver CLAUDE.md), um por um.
async function lerSkus(lojaId: number, ids: string[]): Promise<Map<string, string | null>> {
  const saida = new Map<string, string | null>();
  if (ids.length === 0) return saida;
  const headers = { Authorization: `Bearer ${await getValidAccessToken(lojaId)}` };
  const attributes = "id,seller_custom_field,attributes";
  type Corpo = { id: string; seller_custom_field?: string | null; attributes?: Array<{ id: string; value_name?: string | null }> };
  const umPorUm = (lote: string[]) =>
    emParalelo(lote, 5, async (id) => {
      try {
        const { data } = await axios.get<Corpo>(`${ML_API_BASE}/items/${id}`, { headers, params: { attributes } });
        saida.set(id, extrairSkuDoItem(data) ?? null);
      } catch {
        // fica sem SKU lido: a página só entra na lista se outra loja tiver o SKU
      }
    });
  const lotes: string[][] = [];
  for (let i = 0; i < ids.length; i += 20) lotes.push(ids.slice(i, i + 20));
  await emParalelo(lotes, 3, async (lote) => {
    try {
      const { data } = await axios.get<Array<{ code: number; body: Corpo }>>(`${ML_API_BASE}/items`, { headers, params: { ids: lote.join(","), attributes } });
      for (const e of data) if (e.code === 200 && e.body?.id) saida.set(e.body.id, extrairSkuDoItem(e.body) ?? null);
      const faltaram = lote.filter((id) => !saida.has(id));
      if (faltaram.length > 0) await umPorUm(faltaram);
    } catch {
      await umPorUm(lote);
    }
  });
  return saida;
}

async function montarMapa(): Promise<void> {
  const lojas = await lojasDoMercadoLivre();
  const inicio = Date.now();
  montando = { feitas: 0, total: lojas.length, desde: inicio };
  erroDaMontagem = null;
  const porPagina = new Map<string, Presenca[]>();
  const resumo: LojaNoMapa[] = [];
  let proxima = 0;
  const trabalhar = async () => {
    while (proxima < lojas.length) {
      const loja = lojas[proxima++];
      try {
        const anuncios = await listarAnunciosDeCatalogoAtivos(loja.id, loja.mlUserId);
        const skus = await lerSkus(loja.id, anuncios.filter((a) => a.catalog_product_id).map((a) => a.id));
        const paginas = new Set<string>();
        for (const a of anuncios) {
          if (!a.catalog_product_id) continue;
          paginas.add(a.catalog_product_id);
          const lista = porPagina.get(a.catalog_product_id) ?? [];
          lista.push({ lojaId: loja.id, itemId: a.id, preco: a.price, tipo: a.listing_type_id ?? "", sku: skus.get(a.id) ?? null });
          porPagina.set(a.catalog_product_id, lista);
        }
        resumo.push({ lojaId: loja.id, nome: loja.nome, anuncios: anuncios.length, paginas: paginas.size, noTeto: anuncios.length >= TETO_DA_LISTA, erro: null });
      } catch (err) {
        resumo.push({
          lojaId: loja.id,
          nome: loja.nome,
          anuncios: 0,
          paginas: 0,
          noTeto: false,
          erro: err instanceof Error ? err.message.slice(0, 200) : "Falha ao ler os anúncios de catálogo.",
        });
      }
      if (montando) montando.feitas++;
    }
  };
  await Promise.all(Array.from({ length: Math.min(LOJAS_EM_PARALELO, lojas.length) }, trabalhar));
  resumo.sort((a, b) => b.paginas - a.paginas || a.nome.localeCompare(b.nome));
  mapa = { montadoEm: Date.now(), segundos: Math.round((Date.now() - inicio) / 1000), lojas: resumo, porPagina };
}

// Põe o mapa do grupo pra montar em segundo plano, se ainda não existe, se está
// velho ou se a pessoa pediu pra refazer. Responde na hora; a tela acompanha.
export function pedirMapa(refazer: boolean): void {
  if (montando) return;
  if (!refazer && mapa && Date.now() - mapa.montadoEm < VALIDADE_DO_MAPA_MS) return;
  montando = { feitas: 0, total: 0, desde: Date.now() };
  void montarMapa()
    .catch((err) => {
      console.error("Catálogos: falha ao montar o mapa do grupo:", err);
      erroDaMontagem = err instanceof Error ? err.message : "Falha ao montar o mapa do grupo.";
    })
    .finally(() => {
      montando = null;
    });
}

export interface EstadoDoMapa {
  montando: { feitas: number; total: number } | null;
  erro: string | null;
  montadoEm: string | null;
  segundos: number | null;
  paginas: number;
  lojas: LojaNoMapa[];
}

export function estadoDoMapa(): EstadoDoMapa {
  return {
    montando: montando ? { feitas: montando.feitas, total: montando.total } : null,
    erro: erroDaMontagem,
    montadoEm: mapa ? new Date(mapa.montadoEm).toISOString() : null,
    segundos: mapa?.segundos ?? null,
    paginas: mapa?.porPagina.size ?? 0,
    lojas: mapa?.lojas ?? [],
  };
}

function mapaPronto(): Mapa {
  if (!mapa) throw new Error("O mapa dos catálogos do grupo ainda não foi montado. Espere terminar e tente de novo.");
  return mapa;
}

function lojaLida(m: Mapa, lojaId: number): LojaNoMapa {
  const loja = m.lojas.find((l) => l.lojaId === lojaId);
  if (!loja) throw new Error("Essa loja não é do Mercado Livre ou não entrou no mapa. Atualize o mapa.");
  if (loja.erro) {
    throw new Error(`Não consegui ler os anúncios de catálogo dessa loja (${loja.erro}). Sem essa leitura não dá pra saber o que falta: atualize o mapa.`);
  }
  return loja;
}

async function vendidosPorAnuncio(itemIds: string[]): Promise<Map<string, number>> {
  if (itemIds.length === 0) return new Map();
  const { rows } = await pool.query<{ item_id: string; unidades: string }>(
    `SELECT item_id, sum(unidades) AS unidades
     FROM curva_abc_vendas_dia
     WHERE dia >= (now() AT TIME ZONE 'America/Sao_Paulo')::date - $2::int AND item_id = ANY($1)
     GROUP BY item_id`,
    [itemIds, DIAS_DE_VENDA]
  );
  return new Map(rows.map((r) => [r.item_id, Number(r.unidades)]));
}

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

export function numeroDoAtributo(atributos: Array<{ id: string; value_name?: string | null }>, id: string): number | null {
  const texto = atributos.find((a) => a.id === id)?.value_name;
  const n = texto ? Number(String(texto).replace(",", ".").replace(/[^\d.]/g, "")) : NaN;
  return Number.isFinite(n) && n > 0 ? n : null;
}

export interface LojaNaPagina {
  lojaId: number;
  nome: string;
  itemId: string;
  preco: number;
  tipo: string;
  vendidos: number;
}

export interface PaginaQueFalta {
  produtoId: string;
  link: string;
  titulo: string | null;
  foto: string | null;
  sku: string | null;
  tabelaClassico: number | null;
  tabelaPremium: number | null;
  custo: number | null;
  // Peso da embalagem cadastrado no anúncio usado de modelo, em gramas: é dele
  // que sai o frete, e ele vai copiado pro anúncio novo.
  pesoGramas: number | null;
  // Unidades que as lojas do grupo venderam nessa página em 60 dias.
  vendidos: number;
  lojas: LojaNaPagina[];
  // Anúncio de outra loja usado de modelo pro anúncio novo (o que mais vendeu).
  modelo: { lojaId: number; itemId: string; tipo: string; estoque: number | null; categoria: string | null; comVariacoes: boolean };
  // Quem está ganhando a página agora (lido pelo anúncio de modelo); null = não deu pra ler.
  disputa: DisputaDaPagina | null;
  // A última vez que a loja tentou entrar nessa página e não deu, em palavras
  // simples. "bloqueio" = o Mercado Livre não deixa essa loja nessa página.
  ultimaRecusa: { texto: string; quando: string; bloqueio: boolean } | null;
  // Não deu pra ler o anúncio de modelo agora.
  erro: string | null;
}

// Por que uma entrada não deu certo, em palavras simples. O Mercado Livre
// responde com uma lista de avisos na frente do erro de verdade, e na tela isso
// virava um bloco de código que não dizia nada.
// - seller.optin.fake: "Seller Optin is forbidden for seller X and parent
//   product Y". Medido na Catedral (13/12/2026), família Resiflex 45 kg: a loja
//   teve um anúncio cancelado nessa família por "possível falsificação" e outro
//   derrubado junto (moderação FAKES_INFRACTIONS_TRANSITIVITY), e o Mercado
//   Livre não deixa ela entrar em nenhuma página do mesmo produto-pai. Não é
//   pra contornar.
// - item.attribute.missing.seller.package.dimensions: o anúncio copiado não
//   tem peso e medidas da embalagem.
type TipoDeRecusa = "bloqueio" | "embalagem" | "margem" | "outro";
const TEXTO_DO_BLOQUEIO =
  "O Mercado Livre não deixa esta loja entrar nesta página: ela tem uma punição por suspeita de falsificação nessa família de produto. Só se resolve contestando com o Mercado Livre.";
const TEXTO_DA_EMBALAGEM = "O anúncio copiado não tem peso e medidas da embalagem, e o Mercado Livre exige isso pra criar o anúncio.";

function lerRecusa(detalhe: string): { tipo: TipoDeRecusa; texto: string } {
  if (/seller\.optin\.fake|não deixa esta loja entrar/.test(detalhe)) return { tipo: "bloqueio", texto: TEXTO_DO_BLOQUEIO };
  if (/^Não achei no grupo um anúncio/.test(detalhe)) return { tipo: "embalagem", texto: detalhe.slice(0, 260) };
  if (/missing\.seller\.package\.dimensions|peso e medidas da embalagem/.test(detalhe)) return { tipo: "embalagem", texto: TEXTO_DA_EMBALAGEM };
  if (/margem estimada/i.test(detalhe)) return { tipo: "margem", texto: "A margem estimada no preço da tabela é negativa." };
  return { tipo: "outro", texto: detalhe.slice(0, 200) };
}

// As páginas em que o Mercado Livre não deixa a loja entrar (ver lerRecusa).
async function paginasBloqueadas(lojaId: number): Promise<Set<string>> {
  const { rows } = await pool.query<{ catalog_product_id: string }>(
    `SELECT DISTINCT catalog_product_id FROM catalogo_entradas
     WHERE loja_id = $1 AND resultado = 'falhou' AND (detalhe LIKE '%seller.optin.fake%' OR detalhe LIKE '%não deixa esta loja entrar%')`,
    [lojaId]
  );
  return new Set(rows.map((r) => r.catalog_product_id));
}

export interface ListaDoQueFalta {
  // páginas de catálogo em que alguma loja do grupo vende
  doGrupo: number;
  // em quantas dessas a loja escolhida já está
  daLoja: number;
  // Páginas que faltam mas não aparecem na lista: nenhuma loja do grupo tem ali
  // um anúncio com SKU que esteja na Tabela de Preços (regra do dono: sem
  // preço de tabela, nem aparece a opção de entrar).
  semTabela: number;
  // Páginas que faltam mas foram tiradas da lista porque uma das lojas que a
  // pessoa pediu pra deixar de fora já vende nelas.
  comLojaDeFora: number;
  total: number;
  pagina: number;
  paginas: number;
  porPagina: number;
  linhas: PaginaQueFalta[];
}

export interface DisputaDaPagina {
  // Anúncio que ganha a página hoje e por quanto vende.
  vencedorItemId: string | null;
  vencedorPreco: number | null;
  // Nome da loja do grupo dona do anúncio que ganha; null = é de fora do grupo.
  vencedorLoja: string | null;
  // Preço que o Mercado Livre pede do anúncio lido pra ele ganhar.
  precoParaGanhar: number | null;
}

interface LeituraDaDisputa {
  status: string;
  precoAtual: number | null;
  precoParaGanhar: number | null;
  vencedorItemId: string | null;
  vencedorPreco: number | null;
}

// Disputa da página de catálogo vista por um anúncio (com o token da loja
// dele): quem ganha, por quanto, e quanto esse anúncio precisaria custar pra
// ganhar. Quando o próprio anúncio ganha, o Mercado Livre não manda "winner".
async function lerDisputa(lojaId: number, itemId: string): Promise<LeituraDaDisputa | null> {
  try {
    const { data } = await axios.get<{
      status?: string;
      current_price?: number | null;
      price_to_win?: number | null;
      winner?: { item_id?: string | null; price?: number | null } | null;
    }>(`${ML_API_BASE}/items/${itemId}/price_to_win`, {
      headers: { Authorization: `Bearer ${await getValidAccessToken(lojaId)}` },
      params: { version: "v2" },
    });
    const ganha = data.status === "winning" || data.status === "sharing_first_place";
    return {
      status: data.status ?? "",
      precoAtual: data.current_price ?? null,
      precoParaGanhar: data.price_to_win ?? null,
      vencedorItemId: data.winner?.item_id ?? (ganha ? itemId : null),
      vencedorPreco: data.winner?.price ?? (ganha ? (data.current_price ?? null) : null),
    };
  } catch {
    return null;
  }
}

// Loja do grupo dona de um anúncio, pelo mapa (null = não é de nenhuma loja lida).
function lojaDoAnuncio(m: Mapa, produtoId: string | null, itemId: string): string | null {
  const nomeDe = (lojaId: number) => m.lojas.find((l) => l.lojaId === lojaId)?.nome ?? `Loja ${lojaId}`;
  const naPagina = produtoId ? (m.porPagina.get(produtoId) ?? []).find((p) => p.itemId === itemId) : undefined;
  if (naPagina) return nomeDe(naPagina.lojaId);
  for (const presencas of m.porPagina.values()) {
    const achou = presencas.find((p) => p.itemId === itemId);
    if (achou) return nomeDe(achou.lojaId);
  }
  return null;
}

interface PaginaOrdenada {
  produtoId: string;
  presencas: Presenca[];
  vendidos: number;
  // Anúncio de modelo: o que mais vendeu entre os que têm o SKU na tabela.
  modelo: Presenca;
  tabelaClassico: number;
}

// As páginas em que o grupo vende e a loja não, só as que têm preço de Clássico
// na Tabela de Preços, das que mais venderam em 60 dias pras que menos.
// "lojasDeFora": a pessoa escolhe lojas cujas páginas não quer (ex.: as outras
// lojas dela mesma, pra não disputar consigo). Página em que qualquer uma delas
// já vende sai da lista.
async function oQueFalta(
  m: Mapa,
  lojaId: number,
  busca: string,
  lojasDeFora: Set<number>
): Promise<{ daLoja: number; semTabela: number; comLojaDeFora: number; ordenadas: PaginaOrdenada[]; vendidos: Map<string, number> }> {
  const produtos = await listarProdutos();
  const tabela = new Map(produtos.map((p) => [normalizarSku(p.sku), p]));
  // Só o preço de Clássico conta: é com ele que se entra no catálogo.
  const classicoDe = (p: Presenca): number => (p.sku ? tabela.get(normalizarSku(p.sku))?.precoClassico || 0 : 0);

  let daLoja = 0;
  let semTabela = 0;
  let comLojaDeFora = 0;
  const faltam: Array<[string, Presenca[]]> = [];
  for (const [produtoId, presencas] of m.porPagina) {
    if (presencas.some((p) => p.lojaId === lojaId)) daLoja++;
    else if (!presencas.some((p) => classicoDe(p) > 0)) semTabela++;
    else if (presencas.some((p) => lojasDeFora.has(p.lojaId))) comLojaDeFora++;
    else if (!busca || produtoId.includes(busca) || presencas.some((p) => p.itemId.includes(busca) || (p.sku ?? "").toUpperCase().includes(busca))) {
      faltam.push([produtoId, presencas]);
    }
  }

  const vendidos = await vendidosPorAnuncio(faltam.flatMap(([, ps]) => ps.map((p) => p.itemId)));
  const ordenadas = faltam
    .map(([produtoId, presencas]): PaginaOrdenada => {
      const modelo = [...presencas].filter((p) => classicoDe(p) > 0).sort((a, b) => (vendidos.get(b.itemId) ?? 0) - (vendidos.get(a.itemId) ?? 0))[0];
      return {
        produtoId,
        presencas,
        vendidos: presencas.reduce((soma, p) => soma + (vendidos.get(p.itemId) ?? 0), 0),
        modelo,
        tabelaClassico: classicoDe(modelo),
      };
    })
    .sort((a, b) => b.vendidos - a.vendidos || b.presencas.length - a.presencas.length || a.produtoId.localeCompare(b.produtoId));
  return { daLoja, semTabela, comLojaDeFora, ordenadas, vendidos };
}

// As páginas de catálogo em que o grupo vende e a loja ainda não, das que mais
// vendem pras que menos. Os dados de cada página (título, tabela, quem ganha)
// são lidos só da fatia pedida.
// "1,3,4" (ids de loja) vira o conjunto das lojas a deixar de fora.
function lerLojasDeFora(valor: unknown, lojaId: number): Set<number> {
  const ids = typeof valor === "string" ? valor.split(",").map((v) => Number(v.trim())) : [];
  return new Set(ids.filter((id) => Number.isInteger(id) && id > 0 && id !== lojaId));
}

export async function listarOQueFalta(lojaId: number, paginaBruta: unknown, buscaBruta: unknown, foraBruto?: unknown): Promise<ListaDoQueFalta> {
  const m = mapaPronto();
  lojaLida(m, lojaId);
  const nomes = new Map(m.lojas.map((l) => [l.lojaId, l.nome]));
  const busca = typeof buscaBruta === "string" ? buscaBruta.trim().toUpperCase() : "";
  const { daLoja, semTabela, comLojaDeFora, ordenadas, vendidos } = await oQueFalta(m, lojaId, busca, lerLojasDeFora(foraBruto, lojaId));
  const tabela = new Map((await listarProdutos()).map((p) => [normalizarSku(p.sku), p]));

  const paginas = Math.max(1, Math.ceil(ordenadas.length / POR_PAGINA));
  const pagina = Number.isInteger(Number(paginaBruta)) && Number(paginaBruta) >= 0 ? Math.min(Number(paginaBruta), paginas - 1) : 0;
  const fatia = ordenadas.slice(pagina * POR_PAGINA, (pagina + 1) * POR_PAGINA);
  const { rows: recusas } = await pool.query<{ catalog_product_id: string; detalhe: string | null; criado_em: Date }>(
    `SELECT DISTINCT ON (catalog_product_id) catalog_product_id, detalhe, criado_em FROM catalogo_entradas
     WHERE loja_id = $1 AND catalog_product_id = ANY($2) AND resultado = 'falhou'
     ORDER BY catalog_product_id, id DESC`,
    [lojaId, fatia.map((f) => f.produtoId)]
  );
  const recusaDaPagina = new Map(recusas.map((r) => [r.catalog_product_id, r]));

  const linhas = await emParalelo(fatia, 6, async ({ produtoId, presencas, vendidos: total, modelo: ref }): Promise<PaginaQueFalta> => {
    const lojas: LojaNaPagina[] = presencas
      .map((p) => ({ lojaId: p.lojaId, nome: nomes.get(p.lojaId) ?? `Loja ${p.lojaId}`, itemId: p.itemId, preco: p.preco, tipo: p.tipo, vendidos: vendidos.get(p.itemId) ?? 0 }))
      .sort((a, b) => b.vendidos - a.vendidos);
    const linha: PaginaQueFalta = {
      produtoId,
      link: `https://www.mercadolivre.com.br/p/${produtoId}`,
      titulo: null,
      foto: null,
      sku: null,
      tabelaClassico: null,
      tabelaPremium: null,
      custo: null,
      pesoGramas: null,
      vendidos: total,
      lojas,
      modelo: { lojaId: ref.lojaId, itemId: ref.itemId, tipo: ref.tipo, estoque: null, categoria: null, comVariacoes: false },
      disputa: null,
      ultimaRecusa: null,
      erro: null,
    };
    const recusa = recusaDaPagina.get(produtoId);
    if (recusa) {
      const lida = lerRecusa(recusa.detalhe ?? "");
      linha.ultimaRecusa = { texto: lida.texto, quando: recusa.criado_em.toISOString(), bloqueio: lida.tipo === "bloqueio" };
    }
    const [item, disputa] = await Promise.all([
      getItemFullComToken(ref.lojaId, ref.itemId).catch((err: unknown) => (err instanceof Error ? err : new Error("Não consegui ler o anúncio de modelo."))),
      lerDisputa(ref.lojaId, ref.itemId),
    ]);
    if (disputa) {
      linha.disputa = {
        vencedorItemId: disputa.vencedorItemId,
        vencedorPreco: disputa.vencedorPreco,
        vencedorLoja: disputa.vencedorItemId ? lojaDoAnuncio(m, produtoId, disputa.vencedorItemId) : null,
        precoParaGanhar: disputa.precoParaGanhar,
      };
    }
    if (item instanceof Error) {
      linha.erro = item.message.slice(0, 160);
      return linha;
    }
    const sku = extrairSkuDoItem(item) ?? null;
    const daTabela = sku ? tabela.get(normalizarSku(sku)) : undefined;
    linha.titulo = item.title;
    linha.foto = item.pictures?.[0]?.secure_url ?? null;
    linha.sku = sku;
    linha.tabelaClassico = daTabela?.precoClassico || null;
    linha.tabelaPremium = daTabela?.precoPremium || null;
    linha.custo = daTabela?.custo ?? null;
    linha.pesoGramas = numeroDoAtributo(item.attributes ?? [], "SELLER_PACKAGE_WEIGHT");
    linha.modelo = {
      lojaId: ref.lojaId,
      itemId: ref.itemId,
      tipo: item.listing_type_id,
      estoque: item.available_quantity,
      categoria: item.category_id,
      comVariacoes: (item.variations ?? []).length > 0,
    };
    return linha;
  });

  return { doGrupo: m.porPagina.size, daLoja, semTabela, comLojaDeFora, total: ordenadas.length, pagina, paginas, porPagina: POR_PAGINA, linhas };
}

export interface PaginaDoLote {
  produtoId: string;
  modeloLojaId: number;
  modeloItemId: string;
  // Tipo do anúncio copiado: o anúncio novo nasce com o mesmo (regra do dono pro lote).
  tipo: TipoDeAnuncio;
  sku: string | null;
  tabelaClassico: number;
  vendidos: number;
  // O Mercado Livre já recusou essa loja nessa página (punição): o lote pula.
  bloqueada: boolean;
}

// A lista inteira do que falta, na mesma ordem da tela, só com o necessário pra
// entrada em massa (nenhuma consulta por página ao Mercado Livre).
export async function listarTudoQueFalta(lojaId: number, foraBruto?: unknown): Promise<{ total: number; itens: PaginaDoLote[] }> {
  const m = mapaPronto();
  lojaLida(m, lojaId);
  const { ordenadas } = await oQueFalta(m, lojaId, "", lerLojasDeFora(foraBruto, lojaId));
  const bloqueadas = await paginasBloqueadas(lojaId);
  return {
    total: ordenadas.length,
    itens: ordenadas.map((o) => ({
      produtoId: o.produtoId,
      modeloLojaId: o.modelo.lojaId,
      modeloItemId: o.modelo.itemId,
      tipo: o.modelo.tipo === "gold_pro" ? "gold_pro" : "gold_special",
      sku: o.modelo.sku,
      tabelaClassico: o.tabelaClassico,
      vendidos: o.vendidos,
      bloqueada: bloqueadas.has(o.produtoId),
    })),
  };
}

function centavos(n: number): number {
  return Math.round(n * 100) / 100;
}

export interface MargemDaEntrada {
  preco: number;
  custo: number | null;
  taxaMl: number | null;
  frete: number;
  imposto: number;
  margem: number | null;
  percentual: number | null;
  // Peso da embalagem com que o anúncio novo vai nascer, quando o SKU diz o
  // peso (ver "Peso da embalagem pelo SKU"); null = vai o do anúncio copiado.
  pesoPeloSkuGramas: number | null;
}

// ---------------------------------------------------------------------------
// Peso da embalagem pelo SKU
// ---------------------------------------------------------------------------
// Regra do dono (13/12/2026): "o peso dos produtos está no SKU" e "não posso
// cair no peso errado". Na primeira entrada em massa o anúncio novo copiava o
// peso do anúncio de outra loja, e dos 540 criados com peso no SKU, 304
// nasceram com peso que não batia (RESIFLEX-18KG com 4,2 kg, INGAFLEX-18KG com
// 2,7 kg, PEDRAREVCOLLOR-20KG com 101 g): frete e margem estimados por baixo.
// - O peso do SKU é o do produto (18KG = 18 kg); a embalagem pesa um pouco
//   mais. Vale o cadastro entre 97% e 120% do peso do SKU.
// - As medidas não estão no SKU: vêm, junto com o peso, do cadastro mais comum
//   entre os anúncios do grupo com o mesmo SKU e o peso batendo.
// - Se o anúncio copiado já bate, nada muda. Se não bate e ninguém do grupo
//   tem o cadastro certo, o anúncio NÃO é criado.
// - Litro conta como quilo (regra do dono, 13/12/2026): 18L = 18 kg, 45L =
//   45 kg, com a mesma folga do kg.
// - SKU sem quilo nem litro (metros, ml, gramas) fica como antes: vale o do
//   copiado.
const PESO_MINIMO_SOBRE_O_SKU = 0.97;
const PESO_MAXIMO_SOBRE_O_SKU = 1.2;
const ANUNCIOS_POR_LOJA_NA_BUSCA_DE_EMBALAGEM = 6;
// "ML" não entra: o número tem que vir colado na unidade, e em "900ML" não vem.
const UNIDADE_DE_PESO = "(?:KG|L|LT|LTS|LITROS?)";

export function pesoDoSkuEmGramas(sku: string | null): number | null {
  const achado = new RegExp(`(?:^|-)(\\d+(?:\\.\\d+)?)${UNIDADE_DE_PESO}(?:-|$)`, "i").exec(sku ?? "");
  const kg = achado ? Number(achado[1]) : NaN;
  return Number.isFinite(kg) && kg > 0 ? Math.round(kg * 1000) : null;
}

// O produto sem a cor: "RESIFLEX-18KG-BRANCO" -> "RESIFLEX-18KG". A cor não
// muda a embalagem, então o que foi achado numa cor vale pras outras. Só vale
// quando depois do peso vem uma palavra só (a cor): SKU de kit, como
// "SELATURBO-18KG-50M-BROXA-CERAMICA", não divide embalagem com ninguém.
function produtoDoSku(sku: string): string {
  const achado = new RegExp(`^(.*?\\d+(?:\\.\\d+)?${UNIDADE_DE_PESO})(?:-[^-]+)?$`, "i").exec(sku);
  return normalizarSku(achado ? achado[1] : sku);
}

interface Embalagem {
  pesoGramas: number;
  peso: string;
  altura: string;
  largura: string;
  comprimento: string;
  // De que anúncio veio (serve também pra estimar o frete nesse peso).
  lojaId: number;
  itemId: string;
}

export function embalagemDoAnuncio(
  item: { id: string; attributes?: Array<{ id: string; value_name?: string | null }> },
  lojaId: number,
  gramasDoSku: number
): Embalagem | null {
  const texto = (id: string) => (item.attributes ?? []).find((a) => a.id === id)?.value_name?.trim() || null;
  const peso = texto("SELLER_PACKAGE_WEIGHT");
  const altura = texto("SELLER_PACKAGE_HEIGHT");
  const largura = texto("SELLER_PACKAGE_WIDTH");
  const comprimento = texto("SELLER_PACKAGE_LENGTH");
  const pesoGramas = numeroDoAtributo(item.attributes ?? [], "SELLER_PACKAGE_WEIGHT");
  if (!peso || !altura || !largura || !comprimento || pesoGramas === null) return null;
  // O Mercado Livre devolve o peso em gramas ("18320 g"); em kg não é esperado.
  if (!/\bg$/i.test(peso)) return null;
  if (pesoGramas < gramasDoSku * PESO_MINIMO_SOBRE_O_SKU || pesoGramas > gramasDoSku * PESO_MAXIMO_SOBRE_O_SKU) return null;
  return { pesoGramas, peso, altura, largura, comprimento, lojaId, itemId: item.id };
}

const embalagensAchadas = new Map<string, { em: number; valor: Embalagem | null }>();
const VALIDADE_DA_EMBALAGEM_MS = 6 * 60 * 60 * 1000;
const VALIDADE_DE_NAO_ACHEI_MS = 10 * 60 * 1000;

// Procura nos anúncios ativos de todas as lojas do grupo, pelo SKU exato, o
// cadastro de embalagem mais comum entre os que batem com o peso do SKU.
export async function acharEmbalagemNoGrupo(sku: string, gramasDoSku: number): Promise<Embalagem | null> {
  const doProduto = embalagensAchadas.get(produtoDoSku(sku));
  if (doProduto?.valor && Date.now() - doProduto.em < VALIDADE_DA_EMBALAGEM_MS) return doProduto.valor;
  const chaveDoSku = `sku:${normalizarSku(sku)}`;
  const doSku = embalagensAchadas.get(chaveDoSku);
  if (doSku && Date.now() - doSku.em < VALIDADE_DE_NAO_ACHEI_MS) return doSku.valor;

  const candidatas: Embalagem[] = [];
  await emParalelo(await lojasDoMercadoLivre(), 5, async (loja) => {
    try {
      const ids = (await buscarAnunciosAtivosDaLoja(loja.id, loja.mlUserId, { sku })).slice(0, ANUNCIOS_POR_LOJA_NA_BUSCA_DE_EMBALAGEM);
      for (const id of ids) {
        try {
          const item = await getItemFullComToken(loja.id, id);
          // Só anúncio em que o SKU é o do anúncio inteiro (não o de uma cor de dentro).
          if (normalizarSku(extrairSkuDoItem(item) ?? "") !== normalizarSku(sku)) continue;
          const embalagem = embalagemDoAnuncio(item, loja.id, gramasDoSku);
          if (embalagem) candidatas.push(embalagem);
        } catch {
          // anúncio que não deu pra ler não entra na conta
        }
      }
    } catch {
      // loja que não respondeu não entra na conta
    }
  });
  const votos = new Map<string, { n: number; embalagem: Embalagem }>();
  for (const c of candidatas) {
    const chave = `${c.pesoGramas}|${c.altura}|${c.largura}|${c.comprimento}`;
    const atual = votos.get(chave);
    if (atual) atual.n++;
    else votos.set(chave, { n: 1, embalagem: c });
  }
  const escolhida = [...votos.values()].sort((a, b) => b.n - a.n)[0]?.embalagem ?? null;
  if (escolhida) embalagensAchadas.set(produtoDoSku(sku), { em: Date.now(), valor: escolhida });
  else embalagensAchadas.set(chaveDoSku, { em: Date.now(), valor: null });
  return escolhida;
}

// Com que embalagem o anúncio novo nasce. "trocar" = o cadastro do anúncio
// copiado não bate com o SKU e vai o do grupo; "faltou" = não bate e ninguém do
// grupo tem o cadastro certo (o anúncio não é criado).
async function embalagemPeloSku(
  itemDoModelo: { id: string; attributes?: Array<{ id: string; value_name?: string | null }> },
  modeloLojaId: number,
  sku: string | null
): Promise<{ gramasDoSku: number | null; doModelo: boolean; trocar: Embalagem | null; faltou: boolean }> {
  const gramasDoSku = pesoDoSkuEmGramas(sku);
  if (gramasDoSku === null || !sku) return { gramasDoSku: null, doModelo: true, trocar: null, faltou: false };
  if (embalagemDoAnuncio(itemDoModelo, modeloLojaId, gramasDoSku)) return { gramasDoSku, doModelo: true, trocar: null, faltou: false };
  const trocar = await acharEmbalagemNoGrupo(sku, gramasDoSku);
  return { gramasDoSku, doModelo: false, trocar, faltou: trocar === null };
}

function avisoDeEmbalagemQueFaltou(sku: string | null, gramasDoSku: number | null): string {
  const kg = ((gramasDoSku ?? 0) / 1000).toLocaleString("pt-BR");
  return `Não achei no grupo um anúncio de ${sku} com peso e medidas da embalagem batendo com o SKU (${kg} kg). Não criei o anúncio, pra ele não nascer com o peso errado.`;
}

// Margem estimada do anúncio novo num preço: custo da planilha, taxa do
// Mercado Livre pro tipo escolhido, imposto da loja de destino e o frete que o
// anúncio de modelo paga hoje (o peso da embalagem vai copiado dele).
async function margemEstimada(
  lojaId: number,
  imposto: number,
  modelo: { lojaId: number; itemId: string },
  tipo: TipoDeAnuncio,
  preco: number
): Promise<MargemDaEntrada> {
  const item = await getItemFullComToken(modelo.lojaId, modelo.itemId);
  const sku = extrairSkuDoItem(item);
  // Se o anúncio novo vai nascer com a embalagem de outro anúncio do grupo (o
  // peso do copiado não bate com o SKU), o frete estimado é o desse outro.
  const embalagem = await embalagemPeloSku(item, modelo.lojaId, sku ?? null);
  if (embalagem.faltou) throw new Error(avisoDeEmbalagemQueFaltou(sku ?? null, embalagem.gramasDoSku));
  const freteDe = embalagem.trocar ? { lojaId: embalagem.trocar.lojaId, itemId: embalagem.trocar.itemId } : modelo;
  const produto = sku ? (await listarProdutos()).find((p) => normalizarSku(p.sku) === normalizarSku(sku)) : undefined;
  const custo = produto?.custo ?? null;
  const pagaFrete = item.shipping?.free_shipping && (!item.shipping.mode || item.shipping.mode === "me2");
  const [taxaMl, frete] = await Promise.all([
    getTaxaMlParaPreco(lojaId, item.category_id, tipo, preco),
    pagaFrete ? getFreteEstimadoPreVenda(freteDe.lojaId, freteDe.itemId) : Promise.resolve(0),
  ]);
  const valorDoImposto = centavos(preco * (imposto / 100));
  const valorDoFrete = frete ?? 0;
  const margem = custo === null || taxaMl === null ? null : centavos(preco - custo - taxaMl - valorDoImposto - valorDoFrete);
  const pesoPeloSkuGramas =
    embalagem.gramasDoSku === null ? null : (embalagem.trocar?.pesoGramas ?? (embalagem.doModelo ? numeroDoAtributo(item.attributes ?? [], "SELLER_PACKAGE_WEIGHT") : null));
  return {
    preco,
    custo,
    taxaMl,
    frete: valorDoFrete,
    imposto: valorDoImposto,
    margem,
    percentual: margem === null ? null : (margem / preco) * 100,
    pesoPeloSkuGramas,
  };
}

function lerTipo(valor: unknown): TipoDeAnuncio {
  if (valor !== "gold_special" && valor !== "gold_pro") throw new Error("Escolha o tipo do anúncio: Clássico ou Premium.");
  return valor;
}

function lerPreco(valor: unknown, nome: string): number {
  const n = Number(valor);
  if (!Number.isFinite(n) || n <= 0) throw new Error(`${nome} inválido.`);
  return centavos(n);
}

function modeloNoMapa(produtoId: unknown, modeloLoja: unknown, modeloItem: unknown): { produtoId: string; modelo: Presenca } {
  const m = mapaPronto();
  if (typeof produtoId !== "string" || !/^MLB\d+$/.test(produtoId)) throw new Error("Página de catálogo inválida.");
  const modelo = (m.porPagina.get(produtoId) ?? []).find((p) => p.lojaId === Number(modeloLoja) && p.itemId === modeloItem);
  if (!modelo) throw new Error("Não achei esse anúncio de modelo nessa página. Atualize a lista e tente de novo.");
  return { produtoId, modelo };
}

export async function previaDaEntrada(
  lojaId: number,
  pedido: { produtoId?: unknown; modeloLojaId?: unknown; modeloItemId?: unknown; tipo?: unknown; preco?: unknown }
): Promise<MargemDaEntrada> {
  const { modelo } = modeloNoMapa(pedido.produtoId, pedido.modeloLojaId, pedido.modeloItemId);
  const loja = (await lojasDoMercadoLivre()).find((l) => l.id === lojaId);
  if (!loja) throw new Error("Loja não encontrada no Mercado Livre.");
  return margemEstimada(lojaId, loja.imposto, modelo, lerTipo(pedido.tipo), lerPreco(pedido.preco, "Preço"));
}

export interface ResultadoDaEntrada {
  itemId: string;
  link: string;
  entrouNaCampanha: boolean;
  avisos: string[];
}

// Entradas em andamento, pra dois cliques seguidos não criarem dois anúncios
// na mesma página.
const emAndamento = new Set<string>();

async function gravarHistorico(
  usuario: { id: number; nome: string },
  lojaId: number,
  e: {
    produtoId: string;
    itemId: string | null;
    titulo: string | null;
    sku: string | null;
    modelo: Presenca;
    tipo: string;
    precoCheio: number;
    precoPromocional: number | null;
    promotionId: string | null;
    entrouNaCampanha: boolean;
    estoque: number;
    resultado: "criado" | "falhou";
    detalhe: string | null;
  }
): Promise<number | null> {
  try {
    const { rows } = await pool.query<{ id: number }>(
      `INSERT INTO catalogo_entradas
        (loja_id, catalog_product_id, item_id, titulo, sku, referencia_loja_id, referencia_item_id, listing_type,
         preco_cheio, preco_promocional, promotion_id, entrou_na_campanha, estoque, resultado, detalhe, usuario_id, usuario_nome)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) RETURNING id`,
      [
        lojaId,
        e.produtoId,
        e.itemId,
        e.titulo,
        e.sku,
        e.modelo.lojaId,
        e.modelo.itemId,
        e.tipo,
        e.precoCheio,
        e.precoPromocional,
        e.promotionId,
        e.entrouNaCampanha,
        e.estoque,
        e.resultado,
        e.detalhe,
        usuario.id,
        usuario.nome,
      ]
    );
    return rows[0]?.id ?? null;
  } catch (err) {
    console.error("Catálogos: não consegui gravar o histórico da entrada:", err);
    return null;
  }
}

const esperar = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Entrada que o painel anotou como "falhou" depois de o anúncio já ter nascido
// (ver "Entradas que ficaram pela metade", mais abaixo).
const MARCA_PELA_METADE = "Anúncio criado, mas%";

// Os anúncios de catálogo da loja agora, ativos e pausados. Guardado por 3
// minutos: ler uma loja de mil anúncios de catálogo leva uns 25s, e na entrada
// em massa isso era pago em cada página. O que o painel cria nesse meio tempo
// não depende desta lista: a trava do histórico (6h) segura.
const VALIDADE_DA_RELEITURA_MS = 3 * 60 * 1000;
const releituras = new Map<number, { em: number; lista: Promise<Awaited<ReturnType<typeof listarAnunciosDeCatalogoAtivos>>> }>();

function anunciosDaLojaAgora(lojaId: number, mlUserId: number, semGuardado = false) {
  const guardada = releituras.get(lojaId);
  if (!semGuardado && guardada && Date.now() - guardada.em < VALIDADE_DA_RELEITURA_MS) return guardada.lista;
  const lista = listarAnunciosDeCatalogoAtivos(lojaId, mlUserId, true);
  releituras.set(lojaId, { em: Date.now(), lista });
  // Leitura que falhou não fica guardada.
  lista.catch(() => {
    if (releituras.get(lojaId)?.lista === lista) releituras.delete(lojaId);
  });
  return lista;
}

// Cria UM anúncio novo da loja na página de catálogo pedida. Travas: o modelo
// tem que estar no mapa; a loja é relida na hora e não pode já ter anúncio
// nessa página; margem negativa só passa com confirmação própria. Se pedido,
// tenta colocar o anúncio novo na campanha pelo preço promocional; se a
// campanha não aceitar ainda, o anúncio fica criado e isso vira aviso.
export async function entrarNoCatalogo(
  usuario: { id: number; nome: string },
  lojaId: number,
  pedido: {
    produtoId?: unknown;
    modeloLojaId?: unknown;
    modeloItemId?: unknown;
    tipo?: unknown;
    precoCheio?: unknown;
    estoque?: unknown;
    promotionId?: unknown;
    precoPromocional?: unknown;
    confirmouMargemNegativa?: unknown;
  }
): Promise<ResultadoDaEntrada> {
  const m = mapaPronto();
  lojaLida(m, lojaId);
  const { produtoId, modelo } = modeloNoMapa(pedido.produtoId, pedido.modeloLojaId, pedido.modeloItemId);
  if (modelo.lojaId === lojaId) throw new Error("O anúncio de modelo é da própria loja.");
  const tipo = lerTipo(pedido.tipo);
  const precoCheio = lerPreco(pedido.precoCheio, "Preço cheio");
  const estoque = Number(pedido.estoque);
  if (!Number.isInteger(estoque) || estoque < 1 || estoque > ESTOQUE_MAXIMO) throw new Error(`Estoque inválido: use de 1 a ${ESTOQUE_MAXIMO}.`);
  const promotionId = typeof pedido.promotionId === "string" && pedido.promotionId.trim() ? pedido.promotionId.trim() : null;
  const precoPromocional = promotionId ? lerPreco(pedido.precoPromocional, "Preço promocional") : null;
  if (precoPromocional !== null && precoPromocional > centavos(precoCheio * (1 - DESCONTO_MINIMO_DA_CAMPANHA))) {
    throw new Error("O preço promocional precisa ficar pelo menos 5% abaixo do preço cheio, senão a campanha não aceita.");
  }

  const loja = (await lojasDoMercadoLivre()).find((l) => l.id === lojaId);
  if (!loja) throw new Error("Loja não encontrada no Mercado Livre.");

  const chave = `${lojaId}:${produtoId}`;
  if (emAndamento.has(chave)) throw new Error("Já tem uma entrada nessa página em andamento. Espere terminar.");
  emAndamento.add(chave);
  try {
    // Relê a loja AGORA: o mapa pode estar velho, e duplicar anúncio na mesma
    // página é infração no Mercado Livre. Pausado também conta.
    const agora = await anunciosDaLojaAgora(lojaId, loja.mlUserId);
    const jaTem = agora.find((a) => a.catalog_product_id === produtoId);
    if (jaTem) {
      const lista = m.porPagina.get(produtoId) ?? [];
      if (!lista.some((p) => p.lojaId === lojaId)) lista.push({ lojaId, itemId: jaTem.id, preco: jaTem.price, tipo: jaTem.listing_type_id ?? "", sku: null });
      m.porPagina.set(produtoId, lista);
      throw new Error(`A loja já tem um anúncio nessa página de catálogo (${jaTem.id}). Não criei outro.`);
    }
    // Anúncio recém-criado pode demorar a aparecer na busca do Mercado Livre.
    const { rows: recentes } = await pool.query<{ item_id: string }>(
      `SELECT item_id FROM catalogo_entradas
       WHERE loja_id = $1 AND catalog_product_id = $2 AND criado_em > now() - interval '6 hours'
         AND (resultado = 'criado' OR detalhe LIKE $3)
       LIMIT 1`,
      [lojaId, produtoId, MARCA_PELA_METADE]
    );
    if (recentes.length > 0) {
      throw new Error(`Essa loja entrou nessa página há pouco (${recentes[0].item_id ?? "anúncio criado, ainda sem o código anotado"}). Não criei outro.`);
    }

    // Só entra em página cujo produto tem preço de CLÁSSICO na Tabela de Preços
    // (regras do dono: sem preço de tabela não entra, e no catálogo o preço de
    // entrada é sempre o de Clássico, mesmo em anúncio Premium). A tela já não
    // mostra o botão nesses casos; aqui vale pra qualquer pedido.
    const itemDoModelo = await getItemFullComToken(modelo.lojaId, modelo.itemId);
    const skuDoModelo = extrairSkuDoItem(itemDoModelo) ?? null;
    if (!skuDoModelo) throw new Error("O anúncio de modelo está sem SKU: sem ele não dá pra saber o preço de tabela. Não criei o anúncio.");
    const naTabela = (await listarProdutos()).find((p) => normalizarSku(p.sku) === normalizarSku(skuDoModelo));
    if (!naTabela?.precoClassico) {
      throw new Error(`O SKU ${skuDoModelo} não tem preço de Clássico na Tabela de Preços. Não criei o anúncio.`);
    }

    // Peso da embalagem pelo SKU: o anúncio novo não nasce com peso que não bate.
    const embalagem = await embalagemPeloSku(itemDoModelo, modelo.lojaId, skuDoModelo);
    if (embalagem.faltou) {
      const motivo = avisoDeEmbalagemQueFaltou(skuDoModelo, embalagem.gramasDoSku);
      await gravarHistorico(usuario, lojaId, {
        produtoId,
        itemId: null,
        titulo: itemDoModelo.title,
        sku: skuDoModelo,
        modelo,
        tipo,
        precoCheio,
        precoPromocional,
        promotionId,
        entrouNaCampanha: false,
        estoque,
        resultado: "falhou",
        detalhe: motivo,
      });
      throw new Error(motivo);
    }

    const precoDoComprador = precoPromocional ?? precoCheio;
    const margem = await margemEstimada(lojaId, loja.imposto, modelo, tipo, precoDoComprador);
    if (margem.margem !== null && margem.margem < 0 && pedido.confirmouMargemNegativa !== true) {
      throw new Error("A margem estimada nesse preço é negativa. Confirme na tela que quer criar mesmo assim.");
    }

    let criado: { novoItemId: string; permalink: string; avisos?: string[] };
    let titulo: string | null = null;
    let sku: string | null = null;
    try {
      const item = await getItemFullComToken(modelo.lojaId, modelo.itemId);
      titulo = item.title;
      sku = extrairSkuDoItem(item) ?? null;
      criado = await publicarNoCatalogo(modelo.lojaId, modelo.itemId, lojaId, {
        listingType: tipo,
        preco: precoCheio,
        estoque,
        embalagem: embalagem.trocar
          ? { peso: embalagem.trocar.peso, altura: embalagem.trocar.altura, largura: embalagem.trocar.largura, comprimento: embalagem.trocar.comprimento }
          : undefined,
      });
    } catch (err) {
      const cru = err instanceof Error ? err.message : "Falha ao criar o anúncio.";
      // Na tela e no começo do histórico vai o motivo em palavras simples; a
      // resposta do Mercado Livre fica guardada depois dele.
      const lida = lerRecusa(cru);
      const motivo = lida.tipo === "outro" ? cru : `${lida.texto} [${cru}]`;
      await gravarHistorico(usuario, lojaId, {
        produtoId,
        itemId: null,
        titulo,
        sku,
        modelo,
        tipo,
        precoCheio,
        precoPromocional,
        promotionId,
        entrouNaCampanha: false,
        estoque,
        resultado: "falhou",
        detalhe: motivo.slice(0, 900),
      });
      throw new Error(lida.tipo === "outro" ? cru : lida.texto);
    }

    // A partir daqui o anúncio existe: nada mais pode virar erro da operação.
    // O histórico é anotado JÁ, antes da campanha (que espera 4 a 14 segundos):
    // em 14/12/2026 uma publicação reiniciou o servidor no meio de um lote na
    // Hangar e um anúncio nasceu sem ficar anotado em lugar nenhum. Assim, se o
    // servidor cair nesse intervalo, o anúncio fica no histórico como criado e
    // fora da campanha, e o quadro "Entradas que ficaram pela metade" resolve.
    const anotacao = await gravarHistorico(usuario, lojaId, {
      produtoId,
      itemId: criado.novoItemId,
      titulo,
      sku,
      modelo,
      tipo,
      precoCheio,
      precoPromocional,
      promotionId,
      entrouNaCampanha: false,
      estoque,
      resultado: "criado",
      detalhe: promotionId ? "O anúncio foi criado; a entrada na campanha não chegou a ser anotada (o servidor reiniciou no meio?)." : null,
    });
    const avisos = [...(criado.avisos ?? [])];
    const lista = m.porPagina.get(produtoId) ?? [];
    lista.push({ lojaId, itemId: criado.novoItemId, preco: precoCheio, tipo, sku });
    m.porPagina.set(produtoId, lista);

    let entrouNaCampanha = false;
    if (promotionId && precoPromocional !== null) {
      let motivo = "sem resposta";
      // O Mercado Livre leva alguns segundos pra aceitar anúncio novo em campanha.
      for (const espera of [4000, 10000]) {
        await esperar(espera);
        try {
          const [r] = await aplicarPrecos(usuario, lojaId, promotionId, [{ itemId: criado.novoItemId, preco: precoPromocional }]);
          if (r?.ok) {
            entrouNaCampanha = true;
            break;
          }
          motivo = r?.erro ?? motivo;
        } catch (err) {
          motivo = err instanceof Error ? err.message : motivo;
        }
      }
      if (!entrouNaCampanha) {
        avisos.push(
          `O anúncio foi criado, mas ainda não entrou na campanha (${motivo}). Ele está à venda pelo preço cheio; coloque na campanha pela Central de Promoções daqui a alguns minutos.`
        );
      }
    }

    const detalheFinal = avisos.length ? avisos.join(" | ").slice(0, 900) : null;
    if (anotacao !== null) {
      await pool
        .query(`UPDATE catalogo_entradas SET entrou_na_campanha = $2, detalhe = $3 WHERE id = $1`, [anotacao, entrouNaCampanha, detalheFinal])
        .catch((err) => console.error("Catálogos: não consegui fechar o histórico da entrada:", err));
    } else {
      // A anotação de antes falhou: tenta a linha inteira de novo.
      await gravarHistorico(usuario, lojaId, {
        produtoId,
        itemId: criado.novoItemId,
        titulo,
        sku,
        modelo,
        tipo,
        precoCheio,
        precoPromocional,
        promotionId,
        entrouNaCampanha,
        estoque,
        resultado: "criado",
        detalhe: detalheFinal,
      });
    }
    return { itemId: criado.novoItemId, link: criado.permalink, entrouNaCampanha, avisos };
  } finally {
    emAndamento.delete(chave);
  }
}

// ---------------------------------------------------------------------------
// Entradas que ficaram pela metade
// ---------------------------------------------------------------------------
// Na primeira entrada em massa (13/12/2026, Catedral, 1.027 páginas) o anúncio
// nascia, o Mercado Livre recusava a descrição (página de catálogo não aceita
// descrição própria) e a entrada era anotada como "falhou", sem o código do
// anúncio novo e sem entrar na campanha: 222 anúncios. Duas peças consertam:
// - reconhecer: só leitura no Mercado Livre. Acha o anúncio da loja naquela
//   página criado na hora da tentativa e anota o código no histórico.
// - colocar na campanha: os criados que ficaram de fora entram pelo preço
//   promocional anotado na entrada (a tabela de Clássico), pela mesma
//   gravação da Central de Promoções.

export interface PendenciasDasEntradas {
  // Anúncio criado que o painel anotou como falha.
  pelaMetade: number;
  // Anúncio criado que não entrou na campanha pedida: está à venda pelo preço cheio.
  foraDaCampanha: number;
}

const FORA_DA_CAMPANHA = `resultado = 'criado' AND item_id IS NOT NULL AND NOT entrou_na_campanha
  AND promotion_id IS NOT NULL AND preco_promocional IS NOT NULL`;

export async function pendenciasDasEntradas(lojaId: number): Promise<PendenciasDasEntradas> {
  const { rows } = await pool.query<{ pela_metade: string; fora: string }>(
    `SELECT count(*) FILTER (WHERE resultado = 'falhou' AND item_id IS NULL AND detalhe LIKE $2) AS pela_metade,
            count(*) FILTER (WHERE ${FORA_DA_CAMPANHA}) AS fora
     FROM catalogo_entradas WHERE loja_id = $1`,
    [lojaId, MARCA_PELA_METADE]
  );
  return { pelaMetade: Number(rows[0]?.pela_metade ?? 0), foraDaCampanha: Number(rows[0]?.fora ?? 0) };
}

// Quanto antes e depois da anotação no histórico o anúncio pode ter nascido.
const ANTES_DA_ANOTACAO_MS = 5 * 60 * 1000;
const DEPOIS_DA_ANOTACAO_MS = 60 * 1000;

// Também adota o anúncio que nasceu sem anotação NENHUMA: em 14/12/2026 uma
// publicação reiniciou o servidor no meio de um lote na Hangar e dois anúncios
// (os dois pedidos que estavam no ar) nasceram no Mercado Livre sem linha no
// histórico. Só é adotado anúncio de catálogo da loja criado nas últimas 48h,
// fora do histórico, numa página em que a loja não tem entrada anotada, com o
// SKU na tabela e o preço com a cara do módulo (o de Clássico, ou até 21%
// acima), e só se a loja teve entrada pelo módulo nessas 48h.
const JANELA_DE_ADOCAO_MS = 48 * 60 * 60 * 1000;

export async function reconhecerEntradasPelaMetade(
  lojaId: number
): Promise<{ reconhecidas: number; naoAchadas: number; adotadas: number; pendencias: PendenciasDasEntradas }> {
  const loja = (await lojasDoMercadoLivre()).find((l) => l.id === lojaId);
  if (!loja) throw new Error("Loja não encontrada no Mercado Livre.");
  const { rows } = await pool.query<{ id: number; catalog_product_id: string; listing_type: string | null; preco_cheio: string | null; sku: string | null; criado_em: Date }>(
    `SELECT id, catalog_product_id, listing_type, preco_cheio, sku, criado_em FROM catalogo_entradas
     WHERE loja_id = $1 AND resultado = 'falhou' AND item_id IS NULL AND detalhe LIKE $2 ORDER BY id`,
    [lojaId, MARCA_PELA_METADE]
  );
  const anuncios = await anunciosDaLojaAgora(lojaId, loja.mlUserId, true);
  const { rows: anotados } = await pool.query<{ item_id: string }>(`SELECT item_id FROM catalogo_entradas WHERE loja_id = $1 AND item_id IS NOT NULL`, [lojaId]);
  const usados = new Set(anotados.map((r) => r.item_id));
  const porPagina = new Map<string, typeof anuncios>();
  for (const a of anuncios) {
    if (!a.catalog_product_id) continue;
    porPagina.set(a.catalog_product_id, [...(porPagina.get(a.catalog_product_id) ?? []), a]);
  }

  let reconhecidas = 0;
  for (const r of rows) {
    const anotadoEm = r.criado_em.getTime();
    const achado = (porPagina.get(r.catalog_product_id) ?? []).find((a) => {
      if (usados.has(a.id) || !a.date_created) return false;
      const nasceu = new Date(a.date_created).getTime();
      return nasceu >= anotadoEm - ANTES_DA_ANOTACAO_MS && nasceu <= anotadoEm + DEPOIS_DA_ANOTACAO_MS;
    });
    if (!achado) continue;
    usados.add(achado.id);
    await pool.query(
      `UPDATE catalogo_entradas SET resultado = 'criado', item_id = $2, entrou_na_campanha = false, detalhe = $3 WHERE id = $1`,
      [
        r.id,
        achado.id,
        "O anúncio foi criado, mas ficou sem entrar na campanha: o Mercado Livre recusou a descrição (página de catálogo não aceita descrição própria) e o painel tinha anotado como falha. Está à venda pelo preço cheio.",
      ]
    );
    reconhecidas++;
    if (mapa) {
      const lista = mapa.porPagina.get(r.catalog_product_id) ?? [];
      if (!lista.some((p) => p.itemId === achado.id)) {
        lista.push({ lojaId, itemId: achado.id, preco: achado.price, tipo: achado.listing_type_id ?? r.listing_type ?? "", sku: r.sku });
        mapa.porPagina.set(r.catalog_product_id, lista);
      }
    }
  }
  let adotadas = 0;
  const desde = Date.now() - JANELA_DE_ADOCAO_MS;
  const semAnotacao = anuncios.filter((a) => a.catalog_product_id && a.date_created && new Date(a.date_created).getTime() >= desde && !usados.has(a.id));
  if (semAnotacao.length > 0) {
    const { rows: ultimas } = await pool.query<{ promotion_id: string | null; usuario_id: number | null; usuario_nome: string | null }>(
      `SELECT promotion_id, usuario_id, usuario_nome FROM catalogo_entradas
       WHERE loja_id = $1 AND resultado = 'criado' AND criado_em > now() - interval '48 hours' ORDER BY id DESC LIMIT 1`,
      [lojaId]
    );
    const { rows: paginasAnotadas } = await pool.query<{ catalog_product_id: string }>(
      `SELECT DISTINCT catalog_product_id FROM catalogo_entradas WHERE loja_id = $1 AND resultado = 'criado'`,
      [lojaId]
    );
    const comEntrada = new Set(paginasAnotadas.map((r) => r.catalog_product_id));
    const ultima = ultimas[0];
    if (ultima) {
      const tabela = new Map((await listarProdutos()).map((p) => [normalizarSku(p.sku), p]));
      for (const a of semAnotacao.slice(0, 30)) {
        const pagina = a.catalog_product_id as string;
        if (comEntrada.has(pagina)) continue;
        try {
          const item = await getItemFullComToken(lojaId, a.id);
          const sku = extrairSkuDoItem(item) ?? null;
          const classico = sku ? tabela.get(normalizarSku(sku))?.precoClassico : undefined;
          if (!sku || !classico) continue;
          if (item.price < classico - 0.005 || item.price > classico * 1.21 + 1) continue;
          await pool.query(
            `INSERT INTO catalogo_entradas
              (loja_id, catalog_product_id, item_id, titulo, sku, listing_type, preco_cheio, preco_promocional, promotion_id,
               entrou_na_campanha, estoque, resultado, detalhe, usuario_id, usuario_nome)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,false,$10,'criado',$11,$12,$13)`,
            [
              lojaId,
              pagina,
              a.id,
              item.title,
              sku,
              item.listing_type_id,
              item.price,
              ultima.promotion_id ? classico : null,
              ultima.promotion_id,
              item.available_quantity,
              "Anotado depois: o anúncio nasceu enquanto o servidor reiniciava e tinha ficado sem anotação. Está à venda pelo preço cheio, fora da campanha.",
              ultima.usuario_id,
              ultima.usuario_nome,
            ]
          );
          comEntrada.add(pagina);
          usados.add(a.id);
          adotadas++;
        } catch (err) {
          console.error(`Catálogos: não consegui anotar o anúncio ${a.id} que estava sem histórico:`, err);
        }
      }
    }
  }
  return { reconhecidas, naoAchadas: rows.length - reconhecidas, adotadas, pendencias: await pendenciasDasEntradas(lojaId) };
}

const POR_LEVA_NA_CAMPANHA = 20;

export interface LevaNaCampanha {
  feitos: Array<{ itemId: string; ok: boolean; erro: string | null }>;
  // Até onde esta leva foi: a tela manda de volta pra pedir a seguinte.
  ultimoId: number;
  restam: number;
}

// Uma leva dos anúncios criados que ficaram fora da campanha. A tela pede uma
// atrás da outra, mandando o "ultimoId" da anterior: quem o Mercado Livre
// recusa não é pedido de novo na mesma rodada.
export async function colocarNaCampanhaOsDeFora(usuario: { id: number; nome: string }, lojaId: number, depoisDeBruto: unknown): Promise<LevaNaCampanha> {
  const depoisDe = Number.isInteger(Number(depoisDeBruto)) ? Number(depoisDeBruto) : 0;
  const { rows } = await pool.query<{ id: number; item_id: string; promotion_id: string; preco_promocional: string }>(
    `SELECT id, item_id, promotion_id, preco_promocional FROM catalogo_entradas
     WHERE loja_id = $1 AND id > $2 AND ${FORA_DA_CAMPANHA} ORDER BY id LIMIT ${POR_LEVA_NA_CAMPANHA}`,
    [lojaId, depoisDe]
  );
  const feitos: LevaNaCampanha["feitos"] = [];
  const porCampanha = new Map<string, typeof rows>();
  for (const r of rows) porCampanha.set(r.promotion_id, [...(porCampanha.get(r.promotion_id) ?? []), r]);
  for (const [promotionId, daCampanha] of porCampanha) {
    let resultados: Awaited<ReturnType<typeof aplicarPrecos>> = [];
    let falhaGeral: string | null = null;
    try {
      resultados = await aplicarPrecos(usuario, lojaId, promotionId, daCampanha.map((r) => ({ itemId: r.item_id, preco: Number(r.preco_promocional) })));
    } catch (err) {
      falhaGeral = err instanceof Error ? err.message : "Falha ao colocar na campanha.";
    }
    const porItem = new Map(resultados.map((x) => [x.itemId, x]));
    for (const r of daCampanha) {
      const x = porItem.get(r.item_id);
      const ok = x?.ok === true;
      const erro = ok ? null : (x?.erro ?? falhaGeral ?? "sem resposta");
      feitos.push({ itemId: r.item_id, ok, erro });
      if (ok) {
        await pool.query(`UPDATE catalogo_entradas SET entrou_na_campanha = true, detalhe = $2 WHERE id = $1`, [r.id, "Entrou na campanha depois da criação, pelo acerto da tela."]);
      }
    }
  }
  const ultimoId = rows.length > 0 ? rows[rows.length - 1].id : depoisDe;
  const { rows: resto } = await pool.query<{ n: string }>(
    `SELECT count(*) AS n FROM catalogo_entradas WHERE loja_id = $1 AND id > $2 AND ${FORA_DA_CAMPANHA}`,
    [lojaId, ultimoId]
  );
  return { feitos, ultimoId, restam: Number(resto[0]?.n ?? 0) };
}

// ---------------------------------------------------------------------------
// Peso da embalagem dos anúncios que já foram criados
// ---------------------------------------------------------------------------
// Os anúncios criados antes da regra do peso pelo SKU copiaram o peso do
// anúncio de outra loja (304 dos 780 da Catedral com peso que não bate). A tela
// confere os criados de uma loja, em levas, e corrige os errados: peso e
// medidas trocados pelo cadastro do grupo que bate com o SKU (o mesmo
// embalagemPeloSku da criação), com histórico. Só os quatro campos da
// embalagem vão no pedido; o resto do anúncio não é tocado.

export interface PesoConferido {
  entradaId: number;
  itemId: string;
  sku: string | null;
  // certo: bate com o SKU · errado: não bate · sem_peso_no_sku: SKU sem quilo
  // nem litro (metros etc.) · nao_li: o Mercado Livre não devolveu o anúncio
  situacao: "certo" | "errado" | "sem_peso_no_sku" | "nao_li";
  pesoDoSkuGramas: number | null;
  pesoAtualGramas: number | null;
  medidasAtuais: string | null;
  // Pra onde vai, se errado; null = ninguém do grupo tem o cadastro certo.
  novo: { pesoGramas: number; medidas: string } | null;
}

export function medidasDe(atributos: Array<{ id: string; value_name?: string | null }>): string | null {
  const texto = (id: string) => atributos.find((a) => a.id === id)?.value_name?.trim() || null;
  const partes = [texto("SELLER_PACKAGE_HEIGHT"), texto("SELLER_PACKAGE_WIDTH"), texto("SELLER_PACKAGE_LENGTH")];
  return partes.every((p) => p !== null) ? partes.join(" x ") : null;
}

const TEMPO_DE_UMA_LEVA_DE_PESOS_MS = 30_000;
const POR_LEVA_DE_PESOS = 40;

// Uma leva da conferência. A tela pede uma atrás da outra com o "ultimoId".
export async function conferirPesosDosCriados(
  lojaId: number,
  depoisDeBruto: unknown
): Promise<{ linhas: PesoConferido[]; ultimoId: number; restam: number }> {
  const depoisDe = Number.isInteger(Number(depoisDeBruto)) ? Number(depoisDeBruto) : 0;
  const { rows } = await pool.query<{ id: number; item_id: string; sku: string | null }>(
    `SELECT id, item_id, sku FROM catalogo_entradas
     WHERE loja_id = $1 AND resultado = 'criado' AND item_id IS NOT NULL AND id > $2 ORDER BY id LIMIT ${POR_LEVA_DE_PESOS}`,
    [lojaId, depoisDe]
  );
  const inicio = Date.now();
  const linhas: PesoConferido[] = [];
  let ultimoId = depoisDe;
  // Cinco por vez; para de pegar anúncio novo quando a leva já demorou (a busca
  // da embalagem no grupo leva alguns segundos na primeira cor de cada produto).
  for (let i = 0; i < rows.length && Date.now() - inicio < TEMPO_DE_UMA_LEVA_DE_PESOS_MS; i += 5) {
    const grupo = rows.slice(i, i + 5);
    const feitas = await Promise.all(
      grupo.map(async (r): Promise<PesoConferido> => {
        const base: PesoConferido = {
          entradaId: r.id,
          itemId: r.item_id,
          sku: r.sku,
          situacao: "nao_li",
          pesoDoSkuGramas: null,
          pesoAtualGramas: null,
          medidasAtuais: null,
          novo: null,
        };
        try {
          const item = await getItemFullComToken(lojaId, r.item_id);
          const sku = extrairSkuDoItem(item) ?? r.sku;
          const gramas = pesoDoSkuEmGramas(sku);
          base.sku = sku;
          base.pesoDoSkuGramas = gramas;
          base.pesoAtualGramas = numeroDoAtributo(item.attributes ?? [], "SELLER_PACKAGE_WEIGHT");
          base.medidasAtuais = medidasDe(item.attributes ?? []);
          if (gramas === null || !sku) return { ...base, situacao: "sem_peso_no_sku" };
          if (embalagemDoAnuncio(item, lojaId, gramas)) return { ...base, situacao: "certo" };
          const nova = await acharEmbalagemNoGrupo(sku, gramas);
          return {
            ...base,
            situacao: "errado",
            novo: nova ? { pesoGramas: nova.pesoGramas, medidas: `${nova.altura} x ${nova.largura} x ${nova.comprimento}` } : null,
          };
        } catch {
          return base;
        }
      })
    );
    linhas.push(...feitas);
    ultimoId = grupo[grupo.length - 1].id;
  }
  const { rows: resto } = await pool.query<{ n: string }>(
    `SELECT count(*) AS n FROM catalogo_entradas WHERE loja_id = $1 AND resultado = 'criado' AND item_id IS NOT NULL AND id > $2`,
    [lojaId, ultimoId]
  );
  return { linhas, ultimoId, restam: Number(resto[0]?.n ?? 0) };
}

const MAXIMO_DE_PESOS_POR_PEDIDO = 10;
// (A tela manda de 5 em 5: quando o Mercado Livre demora a responder a troca,
// 10 de uma vez passaria do tempo do proxy.)

export interface PesoCorrigido {
  entradaId: number;
  itemId: string | null;
  ok: boolean;
  // "corrigido" ou "igual" (já estava certo quando foi relido)
  acao: string;
  erro: string | null;
}

// Corrige o peso e as medidas da embalagem de até 10 anúncios criados pelo
// módulo. Cada um é relido na hora, e conferido de novo depois de gravar.
export async function corrigirPesosDosCriados(usuario: { id: number; nome: string }, lojaId: number, idsBrutos: unknown): Promise<PesoCorrigido[]> {
  const ids = Array.isArray(idsBrutos) ? [...new Set(idsBrutos.map(Number).filter((n) => Number.isInteger(n) && n > 0))] : [];
  if (ids.length === 0) throw new Error("Nenhum anúncio pra corrigir.");
  if (ids.length > MAXIMO_DE_PESOS_POR_PEDIDO) throw new Error(`No máximo ${MAXIMO_DE_PESOS_POR_PEDIDO} anúncios por pedido.`);
  const loja = (await lojasDoMercadoLivre()).find((l) => l.id === lojaId);
  if (!loja) throw new Error("Loja não encontrada no Mercado Livre.");
  const { rows } = await pool.query<{ id: number; item_id: string; sku: string | null }>(
    `SELECT id, item_id, sku FROM catalogo_entradas WHERE loja_id = $1 AND id = ANY($2) AND resultado = 'criado' AND item_id IS NOT NULL`,
    [lojaId, ids]
  );
  const porId = new Map(rows.map((r) => [r.id, r]));

  const anotar = async (itemId: string, sku: string | null, antes: string | null, depois: string | null, resultado: string, detalhe: string | null) => {
    try {
      await pool.query(
        `INSERT INTO catalogo_pesos_historico (loja_id, item_id, sku, antes, depois, resultado, detalhe, usuario_id, usuario_nome)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [lojaId, itemId, sku, antes, depois, resultado, detalhe, usuario.id, usuario.nome]
      );
    } catch (err) {
      console.error("Catálogos: não consegui gravar o histórico do peso:", err);
    }
  };
  const emTexto = (pesoGramas: number | null, medidas: string | null) => `${pesoGramas ?? "sem peso"} g | ${medidas ?? "sem medidas"}`;

  return emParalelo(ids, 3, async (entradaId): Promise<PesoCorrigido> => {
    const r = porId.get(entradaId);
    if (!r) return { entradaId, itemId: null, ok: false, acao: "", erro: "Essa entrada não é um anúncio criado nessa loja." };
    const falha = (erro: string): PesoCorrigido => ({ entradaId, itemId: r.item_id, ok: false, acao: "", erro });
    try {
      const item = await getItemFullComToken(lojaId, r.item_id);
      if (Number((item as { seller_id?: number | string }).seller_id) !== loja.mlUserId) return falha("O anúncio não é dessa loja.");
      if (item.status === "closed") return falha("O anúncio está encerrado.");
      const sku = extrairSkuDoItem(item) ?? r.sku;
      const gramas = pesoDoSkuEmGramas(sku);
      if (gramas === null || !sku) return falha("O SKU não diz o peso (kg ou litro).");
      if (embalagemDoAnuncio(item, lojaId, gramas)) return { entradaId, itemId: r.item_id, ok: true, acao: "igual", erro: null };
      const nova = await acharEmbalagemNoGrupo(sku, gramas);
      if (!nova) return falha("Nenhum anúncio do grupo com esse SKU tem peso e medidas batendo com o SKU.");
      const antes = emTexto(numeroDoAtributo(item.attributes ?? [], "SELLER_PACKAGE_WEIGHT"), medidasDe(item.attributes ?? []));
      const depoisPedido = emTexto(nova.pesoGramas, `${nova.altura} x ${nova.largura} x ${nova.comprimento}`);
      // O que vale é o que ficou gravado, não a resposta do pedido: na primeira
      // troca de verdade (13/12/2026, MLB8151621626) o Mercado Livre respondeu
      // com erro interno dele (SocketTimeout) e a troca tinha sido gravada. Por
      // isso o anúncio é relido sempre; se o pedido deu erro e nada mudou,
      // tenta mais uma vez.
      const trocar = async (): Promise<string | null> => {
        try {
          await atualizarFichaDoItem(lojaId, r.item_id, [
            { id: "SELLER_PACKAGE_WEIGHT", value_name: nova.peso },
            { id: "SELLER_PACKAGE_HEIGHT", value_name: nova.altura },
            { id: "SELLER_PACKAGE_WIDTH", value_name: nova.largura },
            { id: "SELLER_PACKAGE_LENGTH", value_name: nova.comprimento },
          ]);
          return null;
        } catch (err) {
          await esperar(2500);
          return err instanceof Error ? err.message : "O Mercado Livre recusou a troca.";
        }
      };
      let erroDoPedido = await trocar();
      let relido = await getItemFullComToken(lojaId, r.item_id);
      if (erroDoPedido && !embalagemDoAnuncio(relido, lojaId, gramas)) {
        erroDoPedido = await trocar();
        relido = await getItemFullComToken(lojaId, r.item_id);
      }
      const ficou = emTexto(numeroDoAtributo(relido.attributes ?? [], "SELLER_PACKAGE_WEIGHT"), medidasDe(relido.attributes ?? []));
      if (!embalagemDoAnuncio(relido, lojaId, gramas)) {
        if (erroDoPedido) {
          await anotar(r.item_id, sku, antes, depoisPedido, "falhou", erroDoPedido.slice(0, 600));
          return falha(erroDoPedido.slice(0, 300));
        }
        await anotar(r.item_id, sku, antes, ficou, "nao_mudou", "O Mercado Livre aceitou o pedido, mas o peso não ficou o do SKU.");
        return falha("O Mercado Livre aceitou o pedido, mas o peso do anúncio não mudou.");
      }
      await anotar(r.item_id, sku, antes, ficou, "corrigido", erroDoPedido ? "O Mercado Livre respondeu com erro, mas a troca ficou gravada." : null);
      return { entradaId, itemId: r.item_id, ok: true, acao: "corrigido", erro: null };
    } catch (err) {
      return falha(err instanceof Error ? err.message.slice(0, 300) : "Falha ao corrigir o peso.");
    }
  });
}

export interface EntradaNoHistorico {
  id: number;
  lojaId: number;
  lojaNome: string;
  produtoId: string;
  itemId: string | null;
  titulo: string | null;
  sku: string | null;
  tipo: string | null;
  precoCheio: number | null;
  precoPromocional: number | null;
  entrouNaCampanha: boolean;
  estoque: number | null;
  resultado: string;
  detalhe: string | null;
  usuarioNome: string | null;
  criadoEm: string;
}

export async function listarHistoricoDeEntradas(): Promise<EntradaNoHistorico[]> {
  const { rows } = await pool.query<{
    id: number;
    loja_id: number;
    loja_nome: string;
    catalog_product_id: string;
    item_id: string | null;
    titulo: string | null;
    sku: string | null;
    listing_type: string | null;
    preco_cheio: string | null;
    preco_promocional: string | null;
    entrou_na_campanha: boolean;
    estoque: number | null;
    resultado: string;
    detalhe: string | null;
    usuario_nome: string | null;
    criado_em: Date;
  }>(
    `SELECT e.id, e.loja_id, l.nome AS loja_nome, e.catalog_product_id, e.item_id, e.titulo, e.sku, e.listing_type,
            e.preco_cheio, e.preco_promocional, e.entrou_na_campanha, e.estoque, e.resultado, e.detalhe, e.usuario_nome, e.criado_em
     FROM catalogo_entradas e JOIN lojas l ON l.id = e.loja_id
     ORDER BY e.criado_em DESC LIMIT 60`
  );
  return rows.map((r) => ({
    id: r.id,
    lojaId: r.loja_id,
    lojaNome: r.loja_nome,
    produtoId: r.catalog_product_id,
    itemId: r.item_id,
    titulo: r.titulo,
    sku: r.sku,
    tipo: r.listing_type,
    precoCheio: r.preco_cheio === null ? null : Number(r.preco_cheio),
    precoPromocional: r.preco_promocional === null ? null : Number(r.preco_promocional),
    entrouNaCampanha: r.entrou_na_campanha,
    estoque: r.estoque,
    resultado: r.resultado,
    detalhe: r.detalhe,
    usuarioNome: r.usuario_nome,
    criadoEm: r.criado_em.toISOString(),
  }));
}

// ---------------------------------------------------------------------------
// Conferência: os anúncios que entraram pelo módulo estão dando lucro?
// ---------------------------------------------------------------------------

export interface EntradaConferida {
  id: number;
  lojaId: number;
  lojaNome: string;
  produtoId: string;
  itemId: string;
  titulo: string | null;
  sku: string | null;
  tipo: string | null;
  criadoEm: string;
  // Situação do anúncio agora no Mercado Livre (active, paused, closed...).
  status: string | null;
  estoque: number | null;
  precoCheio: number | null;
  // O que o comprador paga agora: o preço da promoção no ar, ou o cheio.
  precoDoComprador: number | null;
  emPromocao: boolean;
  custo: number | null;
  taxaMl: number | null;
  frete: number | null;
  imposto: number | null;
  margem: number | null;
  percentual: number | null;
  // Disputa da página: "winning", "sharing_first_place", "competing", "listed".
  disputa: { status: string; precoParaGanhar: number | null; vencedorPreco: number | null; vencedorLoja: string | null } | null;
  erro: string | null;
}

export interface ConferenciaDasEntradas {
  linhas: EntradaConferida[];
  resumo: { total: number; comLucro: number; comPrejuizo: number; semConta: number; ganhando: number; foraDoAr: number };
}

// Preço da promoção que está no ar no anúncio (a menor), ou null se não tem.
async function precoEmPromocao(lojaId: number, itemId: string): Promise<number | null> {
  try {
    const { data } = await axios.get<Array<{ status?: string; price?: number | null }>>(`${ML_API_BASE}/seller-promotions/items/${itemId}`, {
      headers: { Authorization: `Bearer ${await getValidAccessToken(lojaId)}` },
      params: { app_version: "v2" },
    });
    const precos = (Array.isArray(data) ? data : []).filter((p) => p.status === "started" && typeof p.price === "number" && p.price > 0).map((p) => p.price as number);
    return precos.length > 0 ? Math.min(...precos) : null;
  } catch {
    return null;
  }
}

// Relê cada anúncio criado pelo módulo e faz a conta de verdade no preço que o
// comprador paga agora: custo da planilha, taxa, imposto da loja e o frete que
// o anúncio NOVO paga (não mais o do anúncio copiado). Só leitura.
export async function conferirEntradas(lojaIdBruto: unknown): Promise<ConferenciaDasEntradas> {
  const lojaId = Number.isInteger(Number(lojaIdBruto)) && Number(lojaIdBruto) > 0 ? Number(lojaIdBruto) : null;
  const { rows } = await pool.query<{
    id: number;
    loja_id: number;
    loja_nome: string;
    catalog_product_id: string;
    item_id: string;
    titulo: string | null;
    sku: string | null;
    listing_type: string | null;
    criado_em: Date;
  }>(
    `SELECT e.id, e.loja_id, l.nome AS loja_nome, e.catalog_product_id, e.item_id, e.titulo, e.sku, e.listing_type, e.criado_em
     FROM catalogo_entradas e JOIN lojas l ON l.id = e.loja_id
     WHERE e.resultado = 'criado' AND e.item_id IS NOT NULL AND ($1::int IS NULL OR e.loja_id = $1)
     ORDER BY e.criado_em DESC LIMIT 400`,
    [lojaId]
  );

  const linhas = await emParalelo(rows, 5, async (r): Promise<EntradaConferida> => {
    const linha: EntradaConferida = {
      id: r.id,
      lojaId: r.loja_id,
      lojaNome: r.loja_nome,
      produtoId: r.catalog_product_id,
      itemId: r.item_id,
      titulo: r.titulo,
      sku: r.sku,
      tipo: r.listing_type,
      criadoEm: r.criado_em.toISOString(),
      status: null,
      estoque: null,
      precoCheio: null,
      precoDoComprador: null,
      emPromocao: false,
      custo: null,
      taxaMl: null,
      frete: null,
      imposto: null,
      margem: null,
      percentual: null,
      disputa: null,
      erro: null,
    };
    try {
      const [item, promocional, disputa] = await Promise.all([
        getItemFullComToken(r.loja_id, r.item_id),
        precoEmPromocao(r.loja_id, r.item_id),
        lerDisputa(r.loja_id, r.item_id),
      ]);
      linha.status = item.status ?? null;
      linha.estoque = item.available_quantity;
      linha.tipo = item.listing_type_id;
      linha.precoCheio = item.original_price && item.original_price > item.price ? item.original_price : item.price;
      linha.precoDoComprador = promocional !== null && promocional < item.price ? promocional : item.price;
      linha.emPromocao = linha.precoDoComprador < (linha.precoCheio ?? 0) - 0.005;
      if (disputa) {
        linha.disputa = {
          status: disputa.status,
          precoParaGanhar: disputa.precoParaGanhar,
          vencedorPreco: disputa.vencedorPreco,
          vencedorLoja: disputa.vencedorItemId && mapa ? lojaDoAnuncio(mapa, r.catalog_product_id, disputa.vencedorItemId) : null,
        };
      }
    } catch (err) {
      linha.erro =
        axios.isAxiosError(err) && err.response?.status === 404
          ? "O Mercado Livre não acha mais esse anúncio (foi excluído?)."
          : err instanceof Error
            ? err.message.slice(0, 160)
            : "Não consegui ler o anúncio.";
    }
    return linha;
  });

  // A margem é pedida por loja, em levas (calcularMargens aceita 60 por vez).
  const porLoja = new Map<number, EntradaConferida[]>();
  for (const l of linhas) if (l.precoDoComprador !== null) porLoja.set(l.lojaId, [...(porLoja.get(l.lojaId) ?? []), l]);
  for (const [loja, lista] of porLoja) {
    for (let i = 0; i < lista.length; i += 50) {
      const leva = lista.slice(i, i + 50);
      try {
        const margens = await calcularMargens(
          loja,
          leva.map((l) => ({ itemId: l.itemId, preco: l.precoDoComprador as number }))
        );
        const porItem = new Map(margens.map((mg) => [mg.itemId, mg]));
        for (const l of leva) {
          const mg = porItem.get(l.itemId);
          if (!mg) continue;
          l.custo = mg.custo;
          l.taxaMl = mg.taxaMl;
          l.frete = mg.frete;
          l.imposto = mg.imposto;
          l.margem = mg.margem;
          l.percentual = mg.percentual;
        }
      } catch (err) {
        for (const l of leva) l.erro = l.erro ?? (err instanceof Error ? err.message.slice(0, 160) : "Não consegui calcular a margem.");
      }
    }
  }

  const ganha = (l: EntradaConferida) => l.disputa?.status === "winning" || l.disputa?.status === "sharing_first_place";
  return {
    linhas,
    resumo: {
      total: linhas.length,
      comLucro: linhas.filter((l) => l.margem !== null && l.margem >= 0).length,
      comPrejuizo: linhas.filter((l) => l.margem !== null && l.margem < 0).length,
      semConta: linhas.filter((l) => l.margem === null).length,
      ganhando: linhas.filter(ganha).length,
      foraDoAr: linhas.filter((l) => l.status !== null && l.status !== "active").length,
    },
  };
}
