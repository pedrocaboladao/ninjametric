import axios from "axios";
import { pool } from "../db/pool";
import { listLojas, getValidAccessToken } from "./tokenStore";
import { listarProdutos } from "./produtosService";
import { normalizarSku } from "./financeiroService";
import { listarAnunciosDeCatalogoAtivos, getTaxaMlParaPreco, getFreteEstimadoPreVenda } from "./mercadoLivreApi";
import { getItemFullComToken, extrairSkuDoItem } from "./mercadoLivreItems";
import { publicarNoCatalogo } from "./clonarAnuncioService";
import { aplicarPrecos } from "./centralPromocoesService";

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
// A busca de anúncios de catálogo do Mercado Livre para em 1.000 por loja
// (limite do "offset"): loja que bate nesse teto pode ter mais.
const TETO_DA_LISTA = 1000;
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

function numeroDoAtributo(atributos: Array<{ id: string; value_name?: string | null }>, id: string): number | null {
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
  // Não deu pra ler o anúncio de modelo agora.
  erro: string | null;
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
  total: number;
  pagina: number;
  paginas: number;
  porPagina: number;
  linhas: PaginaQueFalta[];
}

// As páginas de catálogo em que o grupo vende e a loja ainda não, das que mais
// vendem pras que menos. Os dados de cada página (título, SKU, tabela) são
// lidos só da fatia pedida.
export async function listarOQueFalta(lojaId: number, paginaBruta: unknown, buscaBruta: unknown): Promise<ListaDoQueFalta> {
  const m = mapaPronto();
  lojaLida(m, lojaId);
  const nomes = new Map(m.lojas.map((l) => [l.lojaId, l.nome]));
  const busca = typeof buscaBruta === "string" ? buscaBruta.trim().toUpperCase() : "";

  const produtos = await listarProdutos();
  const tabela = new Map(produtos.map((p) => [normalizarSku(p.sku), p]));
  const temTabela = (p: Presenca) => {
    const linha = p.sku ? tabela.get(normalizarSku(p.sku)) : undefined;
    // Só o preço de Clássico conta: é com ele que se entra no catálogo.
    return Boolean(linha?.precoClassico);
  };

  let daLoja = 0;
  let semTabela = 0;
  const faltam: Array<[string, Presenca[]]> = [];
  for (const [produtoId, presencas] of m.porPagina) {
    if (presencas.some((p) => p.lojaId === lojaId)) daLoja++;
    else if (!presencas.some(temTabela)) semTabela++;
    else if (!busca || produtoId.includes(busca) || presencas.some((p) => p.itemId.includes(busca) || (p.sku ?? "").toUpperCase().includes(busca))) {
      faltam.push([produtoId, presencas]);
    }
  }

  const vendidos = await vendidosPorAnuncio(faltam.flatMap(([, ps]) => ps.map((p) => p.itemId)));
  const somaDe = (ps: Presenca[]) => ps.reduce((soma, p) => soma + (vendidos.get(p.itemId) ?? 0), 0);
  const ordenadas = faltam
    .map(([produtoId, presencas]) => ({ produtoId, presencas, vendidos: somaDe(presencas) }))
    .sort((a, b) => b.vendidos - a.vendidos || b.presencas.length - a.presencas.length || a.produtoId.localeCompare(b.produtoId));

  const paginas = Math.max(1, Math.ceil(ordenadas.length / POR_PAGINA));
  const pagina = Number.isInteger(Number(paginaBruta)) && Number(paginaBruta) >= 0 ? Math.min(Number(paginaBruta), paginas - 1) : 0;
  const fatia = ordenadas.slice(pagina * POR_PAGINA, (pagina + 1) * POR_PAGINA);

  const linhas = await emParalelo(fatia, 6, async ({ produtoId, presencas, vendidos: total }): Promise<PaginaQueFalta> => {
    const lojas: LojaNaPagina[] = presencas
      .map((p) => ({ lojaId: p.lojaId, nome: nomes.get(p.lojaId) ?? `Loja ${p.lojaId}`, itemId: p.itemId, preco: p.preco, tipo: p.tipo, vendidos: vendidos.get(p.itemId) ?? 0 }))
      .sort((a, b) => b.vendidos - a.vendidos);
    // O modelo é o anúncio que mais vendeu ENTRE os que têm o SKU na tabela:
    // é do SKU dele que saem o preço de tabela e o custo do anúncio novo.
    const comTabela = new Set(presencas.filter(temTabela).map((p) => p.itemId));
    const ref = lojas.find((l) => comTabela.has(l.itemId)) ?? lojas[0];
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
      erro: null,
    };
    try {
      const item = await getItemFullComToken(ref.lojaId, ref.itemId);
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
    } catch (err) {
      linha.erro = err instanceof Error ? err.message.slice(0, 160) : "Não consegui ler o anúncio de modelo.";
    }
    return linha;
  });

  return { doGrupo: m.porPagina.size, daLoja, semTabela, total: ordenadas.length, pagina, paginas, porPagina: POR_PAGINA, linhas };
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
  const produto = sku ? (await listarProdutos()).find((p) => normalizarSku(p.sku) === normalizarSku(sku)) : undefined;
  const custo = produto?.custo ?? null;
  const pagaFrete = item.shipping?.free_shipping && (!item.shipping.mode || item.shipping.mode === "me2");
  const [taxaMl, frete] = await Promise.all([
    getTaxaMlParaPreco(lojaId, item.category_id, tipo, preco),
    pagaFrete ? getFreteEstimadoPreVenda(modelo.lojaId, modelo.itemId) : Promise.resolve(0),
  ]);
  const valorDoImposto = centavos(preco * (imposto / 100));
  const valorDoFrete = frete ?? 0;
  const margem = custo === null || taxaMl === null ? null : centavos(preco - custo - taxaMl - valorDoImposto - valorDoFrete);
  return { preco, custo, taxaMl, frete: valorDoFrete, imposto: valorDoImposto, margem, percentual: margem === null ? null : (margem / preco) * 100 };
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
): Promise<void> {
  try {
    await pool.query(
      `INSERT INTO catalogo_entradas
        (loja_id, catalog_product_id, item_id, titulo, sku, referencia_loja_id, referencia_item_id, listing_type,
         preco_cheio, preco_promocional, promotion_id, entrou_na_campanha, estoque, resultado, detalhe, usuario_id, usuario_nome)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)`,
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
  } catch (err) {
    console.error("Catálogos: não consegui gravar o histórico da entrada:", err);
  }
}

const esperar = (ms: number) => new Promise((r) => setTimeout(r, ms));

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
    // página é infração no Mercado Livre.
    const agora = await listarAnunciosDeCatalogoAtivos(lojaId, loja.mlUserId);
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
       WHERE loja_id = $1 AND catalog_product_id = $2 AND resultado = 'criado' AND criado_em > now() - interval '6 hours'
       LIMIT 1`,
      [lojaId, produtoId]
    );
    if (recentes.length > 0) throw new Error(`Essa loja entrou nessa página há pouco (${recentes[0].item_id}). Não criei outro.`);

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
      criado = await publicarNoCatalogo(modelo.lojaId, modelo.itemId, lojaId, { listingType: tipo, preco: precoCheio, estoque });
    } catch (err) {
      const motivo = err instanceof Error ? err.message : "Falha ao criar o anúncio.";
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
      throw new Error(motivo);
    }

    // A partir daqui o anúncio existe: nada mais pode virar erro da operação.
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
      detalhe: avisos.length ? avisos.join(" | ").slice(0, 900) : null,
    });
    return { itemId: criado.novoItemId, link: criado.permalink, entrouNaCampanha, avisos };
  } finally {
    emAndamento.delete(chave);
  }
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
