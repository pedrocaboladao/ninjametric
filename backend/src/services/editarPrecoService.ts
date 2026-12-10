import axios from "axios";
import { randomUUID } from "crypto";
import { pool } from "../db/pool";
import { getValidAccessToken } from "./tokenStore";
import { consultarPromocoesDoItem } from "./mercadoLivreApi";
import {
  getAtributosDaCategoria,
  atualizarPrecoItem,
  tirarDescontoDoVendedor,
  extrairSkuDoItem,
  MlAttribute,
} from "./mercadoLivreItems";
import { listarProdutos } from "./produtosService";
import { normalizarSku } from "./financeiroService";
import { calcularMargens, type MargemDaCentral } from "./centralPromocoesService";
import { lojaDoMercadoLivre, descobrirItemId, lerItem } from "./editarAnuncioService";
import { anunciosDasOutrasCores, nomeDaCor } from "./editarTextosService";

// Aba "Preço" da tela Editar anúncio: troca o preço cheio de um anúncio (ou de
// vários, colando código e preço) e tira o desconto individual.
//
// Existe pra mudança de preço deixar de ser feita por comando de script (ver
// "Regra do servidor" no CLAUDE.md). As regras de quando pode mexer são as
// mesmas dos comandos /preco e /desconto de editarAnuncioService.ts; o que a
// tela acrescenta é confirmação, margem, releitura depois de gravar e histórico
// (anuncio_preco_historico).
//
// O que não é óbvio:
// - "Preço cheio" é o preço do anúncio sem promoção. A troca só acontece SEM
//   promoção ativa: mexer no cheio por baixo de uma promoção muda o preço
//   final sem ninguém ter conferido.
// - **O preço do anúncio NÃO diz se ele está em promoção.** Às vezes o Mercado
//   Livre devolve o cheio em original_price e o que o cliente paga em price;
//   às vezes price continua no cheio com a promoção rodando (medido na Hangar,
//   10/12/2026: MLB4282048669 vinha com price 69,90, sem original_price, e
//   tinha desconto individual ativo de 47,90; outro tinha desconto individual
//   e campanha própria ao mesmo tempo, com price no cheio). Por isso aqui a
//   promoção é sempre lida em /seller-promotions/items/{id}, um por anúncio, e
//   leitura que falha conta como "não dá pra mexer", nunca como "sem promoção".
// - Anúncio com as cores dentro (variações) fica de fora: o preço mora em cada
//   variação e esse caminho nunca foi testado aqui.
// - Mudança de mais de 50% pra cima ou pra baixo só passa com confirmação
//   própria: é o que pega o erro de digitação (18 no lugar de 180).
// - Em família o preço é de cada cor (cada cor é um anúncio); a tela deixa
//   levar o mesmo preço pras outras cores, uma a uma, pelo mesmo caminho.

const ML_API_BASE = "https://api.mercadolibre.com";
export const MAXIMO_NA_CONFERENCIA = 40;
export const MAXIMO_POR_GRAVACAO = 10;
// Abaixo de metade ou acima do dobro do preço atual pede confirmação própria.
const MUDANCA_GRANDE_PRA_BAIXO = 0.5;
const MUDANCA_GRANDE_PRA_CIMA = 2;

export type TipoDeAnuncio = "classico" | "premium" | "outro";

export interface PromocaoAtiva {
  tipo: string;
  nome: string | null;
  precoFinal: number | null;
}

export interface CorComPreco {
  itemId: string;
  cor: string;
  status: string | null;
  precoCheio: number;
  emPromocao: boolean;
  atual: boolean;
}

export interface PrecoDoAnuncio {
  lojaId: number;
  lojaNome: string;
  itemId: string;
  titulo: string;
  foto: string | null;
  status: string | null;
  sku: string | null;
  tipo: TipoDeAnuncio;
  // Preço do anúncio sem promoção.
  precoCheio: number;
  // O que o cliente paga agora (igual ao cheio quando não há promoção).
  precoFinal: number;
  promocoes: PromocaoAtiva[];
  temDescontoIndividual: boolean;
  // Preço da Tabela de Preços pro tipo do anúncio (clássico ou premium).
  precoTabela: number | null;
  // Margem estimada no preço que o cliente paga agora.
  margem: MargemDaCentral | null;
  podeTrocar: boolean;
  motivoBloqueio: string | null;
  // Todas as cores da família, a aberta incluída (só ela fora de família).
  familia: CorComPreco[];
}

export interface LinhaConferida {
  itemId: string;
  titulo: string;
  sku: string | null;
  status: string | null;
  precoCheio: number | null;
  precoNovo: number;
  precoTabela: number | null;
  margem: MargemDaCentral | null;
  // Por que essa linha não pode ser gravada (null = pode).
  problema: string | null;
  mudancaGrande: boolean;
  semMudanca: boolean;
}

export interface ResultadoDoPreco {
  itemId: string;
  ok: boolean;
  semMudanca?: boolean;
  precoAntes?: number;
  precoDepois?: number;
  aviso?: string;
  erro?: string;
}

export interface HistoricoDePreco {
  id: number;
  lojaId: number;
  lojaNome: string;
  itemId: string;
  titulo: string | null;
  acao: "preco" | "tirou_desconto";
  precoAntes: number | null;
  precoDepois: number | null;
  loteId: string | null;
  usuarioNome: string | null;
  criadoEm: string;
}

// O que esta tela precisa de um anúncio, lido um a um (o lote /items?ids= do
// Mercado Livre recusa com frequência — ver getItemsBasicInfo).
interface AnuncioLeve {
  id: string;
  title: string;
  status?: string;
  price: number;
  original_price?: number | null;
  listing_type_id?: string;
  category_id?: string;
  seller_custom_field?: string | null;
  attributes?: MlAttribute[];
  variations?: Array<{ id: number }>;
}

const CAMPOS_LEVES = "id,title,status,price,original_price,listing_type_id,category_id,seller_custom_field,attributes,variations";

function centavos(valor: number): number {
  return Math.round(valor * 100) / 100;
}

function reais(valor: number): string {
  return valor.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

function igual(a: number, b: number): boolean {
  return Math.abs(a - b) < 0.005;
}

function mensagem(err: unknown): string {
  const texto = err instanceof Error ? err.message : String(err);
  // Recusa conhecida do Mercado Livre, dita em português de gente.
  if (texto.includes("item.price.not_modifiable")) {
    return "O Mercado Livre não deixa mudar o preço desse anúncio por fora (costuma ser a automatização de preços dele ligada no anúncio).";
  }
  return texto;
}

async function emGrupos<T, R>(itens: T[], limite: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const saida: R[] = new Array(itens.length);
  let proximo = 0;
  async function trabalhador() {
    while (proximo < itens.length) {
      const i = proximo++;
      saida[i] = await fn(itens[i]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limite, itens.length) }, trabalhador));
  return saida;
}

async function lerLeve(lojaId: number, itemId: string): Promise<AnuncioLeve | null> {
  const accessToken = await getValidAccessToken(lojaId);
  try {
    const { data } = await axios.get<AnuncioLeve>(`${ML_API_BASE}/items/${itemId}`, {
      headers: { Authorization: `Bearer ${accessToken}` },
      params: { attributes: CAMPOS_LEVES },
    });
    return data;
  } catch (err) {
    const status = axios.isAxiosError(err) ? err.response?.status : undefined;
    // 403/404 = o anúncio não é dessa loja (ou não existe). O resto é falha de
    // leitura e não pode parecer "anúncio não encontrado".
    if (status === 403 || status === 404) return null;
    throw new Error(`Não consegui ler o anúncio ${itemId} no Mercado Livre. Tente de novo.`);
  }
}

function precoCheioDe(item: { price: number; original_price?: number | null }): number {
  return item.original_price && item.original_price > item.price ? item.original_price : item.price;
}

function emPromocao(item: { price: number; original_price?: number | null }): boolean {
  return Boolean(item.original_price && item.original_price > item.price + 0.005);
}

function tipoDe(listingTypeId: string | undefined): TipoDeAnuncio {
  if (listingTypeId === "gold_special") return "classico";
  if (listingTypeId === "gold_pro") return "premium";
  return "outro";
}

interface Tabela {
  precoDe(sku: string | null, tipo: TipoDeAnuncio): number | null;
}

async function lerTabela(): Promise<Tabela> {
  const produtos = await listarProdutos();
  const porSku = new Map(produtos.map((p) => [normalizarSku(p.sku), p]));
  return {
    precoDe(sku, tipo) {
      if (!sku || tipo === "outro") return null;
      const produto = porSku.get(normalizarSku(sku));
      if (!produto) return null;
      const preco = tipo === "premium" ? produto.precoPremium : produto.precoClassico;
      return preco > 0 ? preco : null;
    },
  };
}

// Por que o preço cheio desse anúncio não pode ser trocado agora (null = pode).
// "promocoes" é a lista lida de /seller-promotions: o preço do anúncio sozinho
// não diz se há promoção (ver o cabeçalho).
function bloqueioDe(item: AnuncioLeve, promocoes: PromocaoAtiva[]): string | null {
  if (item.status !== "active" && item.status !== "paused") {
    return "Só dá pra trocar preço de anúncio ativo ou pausado.";
  }
  if ((item.variations ?? []).length > 0) {
    return "Esse anúncio tem as cores dentro dele (variações). A troca de preço por aqui ainda não cobre esse tipo: troque no Mercado Livre.";
  }
  if (promocoes.some((p) => p.tipo === "PRICE_DISCOUNT")) {
    return "Tem desconto individual ativo. Tire o desconto primeiro e depois troque o preço cheio.";
  }
  if (promocoes.length > 0 || emPromocao(item)) {
    return "Está em promoção. Tire o anúncio da promoção primeiro (pela Central de Promoções, se for campanha própria) e depois troque o preço cheio.";
  }
  return null;
}

// O que o cliente paga agora: o menor entre o preço do anúncio e o preço final
// das promoções ativas (o campo price nem sempre traz a promoção).
function precoQueOClientePaga(item: { price: number }, promocoes: PromocaoAtiva[]): number {
  const finais = promocoes.map((p) => p.precoFinal).filter((v): v is number => v !== null && v > 0);
  return Math.min(item.price, ...finais);
}

async function promocoesAtivas(lojaId: number, itemId: string): Promise<PromocaoAtiva[]> {
  // Essa leitura dá 409 "internal capacity constraints" de vez em quando. Uma
  // leitura que falhou não pode parecer "sem promoção": tenta de novo e, se
  // não der, avisa.
  for (let tentativa = 0; ; tentativa++) {
    try {
      const todas = await consultarPromocoesDoItem(lojaId, itemId);
      return todas.filter((p) => p.status === "started").map((p) => ({ tipo: p.type, nome: p.name, precoFinal: p.dealPrice }));
    } catch (err) {
      if (tentativa >= 2) throw new Error("Não consegui ler as promoções do anúncio no Mercado Livre. Tente de novo.");
      await new Promise((r) => setTimeout(r, 1500 * (tentativa + 1)));
    }
  }
}

async function margemNoPreco(lojaId: number, itemId: string, preco: number): Promise<MargemDaCentral | null> {
  try {
    return (await calcularMargens(lojaId, [{ itemId, preco }]))[0] ?? null;
  } catch {
    // A margem é informativa: sem ela a tela ainda mostra e troca o preço.
    return null;
  }
}

export async function lerPreco(lojaId: number, entrada: string): Promise<PrecoDoAnuncio> {
  const loja = await lojaDoMercadoLivre(lojaId);
  const itemId = await descobrirItemId(lojaId, loja.ml_user_id as number, entrada);
  const item = await lerItem(lojaId, itemId);
  const [promocoes, tabela, definicoes] = await Promise.all([
    promocoesAtivas(lojaId, itemId),
    lerTabela(),
    getAtributosDaCategoria(item.category_id),
  ]);

  const tipo = tipoDe(item.listing_type_id);
  const sku = (item.variations ?? []).length > 0 ? null : extrairSkuDoItem(item) ?? null;
  const temDescontoIndividual = promocoes.some((p) => p.tipo === "PRICE_DISCOUNT");
  const precoCheio = precoCheioDe(item);
  const precoFinal = precoQueOClientePaga(item, promocoes);
  const leve: AnuncioLeve = { ...item, variations: item.variations ?? [] };
  const motivoBloqueio = bloqueioDe(leve, promocoes);

  // Família que não deu pra listar não derruba a tela: abre só com a cor buscada.
  let outras: CorComPreco[] = [];
  try {
    const ids = await anunciosDasOutrasCores(lojaId, loja.ml_user_id as number, item);
    const lidas = await emGrupos(ids, 6, async (id) => {
      const cor = await lerLeve(lojaId, id).catch(() => null);
      if (!cor) return null;
      // Promoção que não deu pra ler conta como "em promoção": não entra na
      // troca em conjunto (a gravação conferiria de novo de qualquer jeito).
      const comPromocao = await promocoesAtivas(lojaId, id)
        .then((ps) => ps.length > 0)
        .catch(() => true);
      return { cor, comPromocao };
    });
    outras = lidas
      .filter((c): c is { cor: AnuncioLeve; comPromocao: boolean } => c !== null)
      .map(({ cor: c, comPromocao }) => ({
        itemId: c.id,
        cor: nomeDaCor(c.attributes ?? [], definicoes, c.id),
        status: c.status ?? null,
        precoCheio: precoCheioDe(c),
        emPromocao: comPromocao || emPromocao(c),
        atual: false,
      }));
  } catch (err) {
    console.error(`Editar anúncio (preço): não consegui listar a família de ${itemId}:`, mensagem(err));
  }

  return {
    lojaId,
    lojaNome: loja.nome,
    itemId,
    titulo: item.title,
    foto: item.pictures?.[0]?.secure_url ?? null,
    status: item.status ?? null,
    sku,
    tipo,
    precoCheio,
    precoFinal,
    promocoes,
    temDescontoIndividual,
    precoTabela: tabela.precoDe(sku, tipo),
    margem: await margemNoPreco(lojaId, itemId, precoFinal),
    podeTrocar: motivoBloqueio === null,
    motivoBloqueio,
    familia: [
      {
        itemId,
        cor: nomeDaCor(item.attributes ?? [], definicoes, itemId),
        status: item.status ?? null,
        precoCheio,
        emPromocao: emPromocao(item) || promocoes.length > 0,
        atual: true,
      },
      ...outras,
    ],
  };
}

function precoValido(valor: unknown): number | null {
  const n = typeof valor === "number" ? valor : Number(valor);
  if (!Number.isFinite(n) || n <= 0 || n > 1_000_000) return null;
  return centavos(n);
}

function ehMudancaGrande(precoAtual: number, precoNovo: number): boolean {
  const razao = precoNovo / precoAtual;
  return razao < MUDANCA_GRANDE_PRA_BAIXO || razao > MUDANCA_GRANDE_PRA_CIMA;
}

// Confere uma lista de "anúncio + preço novo" SEM gravar nada: é a tabela que a
// pessoa olha antes de mandar o lote.
export async function conferirPrecos(
  lojaId: number,
  linhas: Array<{ itemId: string; preco: number }>
): Promise<LinhaConferida[]> {
  await lojaDoMercadoLivre(lojaId);
  if (linhas.length === 0) return [];
  if (linhas.length > MAXIMO_NA_CONFERENCIA) throw new Error(`Confira no máximo ${MAXIMO_NA_CONFERENCIA} anúncios por vez.`);

  const tabela = await lerTabela();
  const lidas = await emGrupos(linhas, 8, async ({ itemId, preco }): Promise<LinhaConferida> => {
    const vazia: LinhaConferida = {
      itemId,
      titulo: "",
      sku: null,
      status: null,
      precoCheio: null,
      precoNovo: preco,
      precoTabela: null,
      margem: null,
      problema: null,
      mudancaGrande: false,
      semMudanca: false,
    };
    const precoNovo = precoValido(preco);
    if (precoNovo === null) return { ...vazia, problema: "Preço inválido." };
    let item: AnuncioLeve | null;
    try {
      item = await lerLeve(lojaId, itemId);
    } catch (err) {
      return { ...vazia, precoNovo, problema: mensagem(err) };
    }
    if (!item) return { ...vazia, precoNovo, problema: "Anúncio não encontrado nessa loja." };
    const tipo = tipoDe(item.listing_type_id);
    const sku = (item.variations ?? []).length > 0 ? null : extrairSkuDoItem(item) ?? null;
    const precoCheio = precoCheioDe(item);
    let problema: string | null;
    try {
      problema = bloqueioDe(item, await promocoesAtivas(lojaId, itemId));
    } catch (err) {
      problema = mensagem(err);
    }
    return {
      itemId,
      titulo: item.title,
      sku,
      status: item.status ?? null,
      precoCheio,
      precoNovo,
      precoTabela: tabela.precoDe(sku, tipo),
      margem: null,
      problema,
      mudancaGrande: ehMudancaGrande(precoCheio, precoNovo),
      semMudanca: igual(precoCheio, precoNovo),
    };
  });

  // Margem no preço novo, só de quem pode ser gravado.
  const paraMargem = lidas.filter((l) => l.problema === null).map((l) => ({ itemId: l.itemId, preco: l.precoNovo }));
  try {
    const margens = new Map((await calcularMargens(lojaId, paraMargem)).map((m) => [m.itemId, m]));
    for (const l of lidas) l.margem = margens.get(l.itemId) ?? null;
  } catch (err) {
    console.error("Editar anúncio (preço): falha ao calcular margens do lote:", mensagem(err));
  }
  return lidas;
}

async function registrar(
  usuario: { id: number; nome: string },
  lojaId: number,
  itemId: string,
  titulo: string,
  acao: "preco" | "tirou_desconto",
  precoAntes: number,
  precoDepois: number,
  loteId: string
): Promise<void> {
  await pool.query(
    `INSERT INTO anuncio_preco_historico (loja_id, item_id, titulo, acao, preco_antes, preco_depois, lote_id, usuario_id, usuario_nome)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [lojaId, itemId, titulo, acao, precoAntes, precoDepois, loteId, usuario.id, usuario.nome]
  );
}

export interface PedidoDePreco {
  itemId: string;
  // O preço cheio que a tela mostrava: se mudou no Mercado Livre, recusa.
  precoHoje: number;
  precoNovo: number;
  confirmouMudancaGrande?: boolean;
}

// Troca o preço cheio de cada anúncio pedido. Nunca lança erro por causa de UM
// anúncio: o erro dele vira linha no resultado.
//
// "loteDaTela": a tela grava em levas de MAXIMO_POR_GRAVACAO, e todas as levas
// de uma mesma operação mandam o mesmo código, pra operação aparecer inteira
// (e poder ser desfeita inteira) no histórico.
export async function trocarPrecos(
  usuario: { id: number; nome: string },
  lojaId: number,
  pedidos: PedidoDePreco[],
  loteDaTela?: string
): Promise<ResultadoDoPreco[]> {
  await lojaDoMercadoLivre(lojaId);
  if (pedidos.length === 0) throw new Error("Nenhum anúncio pra alterar.");
  if (pedidos.length > MAXIMO_POR_GRAVACAO) throw new Error(`Envie no máximo ${MAXIMO_POR_GRAVACAO} anúncios por vez.`);
  if (new Set(pedidos.map((p) => p.itemId)).size !== pedidos.length) throw new Error("Há anúncio repetido na lista.");
  const loteId = loteDaTela && /^[A-Za-z0-9-]{8,64}$/.test(loteDaTela) ? loteDaTela : randomUUID();

  return emGrupos(pedidos, 3, async (p): Promise<ResultadoDoPreco> => {
    const itemId = p.itemId;
    try {
      if (!/^MLB\d+$/.test(itemId)) return { itemId, ok: false, erro: "Código de anúncio inválido." };
      const precoNovo = precoValido(p.precoNovo);
      const precoHoje = precoValido(p.precoHoje);
      if (precoNovo === null || precoHoje === null) return { itemId, ok: false, erro: "Preço inválido." };

      // Relê na hora de gravar: é daqui que sai o "antes" do histórico.
      const item = await lerLeve(lojaId, itemId);
      if (!item) return { itemId, ok: false, erro: "Anúncio não encontrado nessa loja." };
      const bloqueio = bloqueioDe(item, await promocoesAtivas(lojaId, itemId));
      if (bloqueio) return { itemId, ok: false, erro: bloqueio };

      const precoAntes = item.price;
      if (!igual(precoAntes, precoHoje)) {
        return {
          itemId,
          ok: false,
          erro: `O preço desse anúncio mudou no Mercado Livre (agora é ${reais(precoAntes)}). Confira de novo antes de gravar.`,
        };
      }
      if (igual(precoAntes, precoNovo)) return { itemId, ok: true, semMudanca: true, precoAntes, precoDepois: precoAntes };
      if (ehMudancaGrande(precoAntes, precoNovo) && !p.confirmouMudancaGrande) {
        return {
          itemId,
          ok: false,
          erro: `Mudança de mais de 50% (${reais(precoAntes)} para ${reais(precoNovo)}). Confirme que é isso mesmo antes de gravar.`,
        };
      }

      await atualizarPrecoItem(lojaId, itemId, precoNovo);
      await registrar(usuario, lojaId, itemId, item.title, "preco", precoAntes, precoNovo, loteId);

      // O Mercado Livre às vezes aceita o pedido e não muda o campo.
      const depois = await lerLeve(lojaId, itemId).catch(() => null);
      if (!depois) return { itemId, ok: true, precoAntes, precoDepois: precoNovo, aviso: "gravado, mas não consegui reler o anúncio pra conferir" };
      if (!igual(depois.price, precoNovo)) {
        return {
          itemId,
          ok: true,
          precoAntes,
          precoDepois: depois.price,
          aviso: `o Mercado Livre aceitou, mas o preço ainda aparece como ${reais(depois.price)}`,
        };
      }
      return { itemId, ok: true, precoAntes, precoDepois: precoNovo };
    } catch (err) {
      return { itemId, ok: false, erro: mensagem(err) };
    }
  });
}

// Tira o desconto individual ("Desconto por porcentagem") e o anúncio volta ao
// preço cheio. Não mexe em campanha própria nem nas promoções do Mercado Livre.
export async function tirarDescontoIndividual(
  usuario: { id: number; nome: string },
  lojaId: number,
  itemId: string,
  precoCheioVisto: number
): Promise<{ aviso: string | null; anuncio: PrecoDoAnuncio | null }> {
  await lojaDoMercadoLivre(lojaId);
  if (!/^MLB\d+$/.test(itemId)) throw new Error("Código de anúncio inválido.");
  const visto = precoValido(precoCheioVisto);
  if (visto === null) throw new Error("Preço cheio inválido.");

  const item = await lerLeve(lojaId, itemId);
  if (!item) throw new Error("Anúncio não encontrado nessa loja.");
  const promocoes = await promocoesAtivas(lojaId, itemId);
  const desconto = promocoes.find((p) => p.tipo === "PRICE_DISCOUNT");
  if (!desconto) throw new Error("Esse anúncio não tem desconto individual ativo.");
  const precoCheio = precoCheioDe(item);
  // Só tira se o cheio é o que a pessoa viu: é pra esse preço que o anúncio volta.
  if (!igual(precoCheio, visto)) {
    throw new Error(`O preço cheio desse anúncio mudou no Mercado Livre (agora é ${reais(precoCheio)}). Busque o anúncio de novo.`);
  }

  try {
    await tirarDescontoDoVendedor(lojaId, itemId);
  } catch (err) {
    throw new Error(mensagem(err));
  }
  await registrar(usuario, lojaId, itemId, item.title, "tirou_desconto", desconto.precoFinal ?? item.price, precoCheio, randomUUID());

  // Daqui pra frente o desconto JÁ saiu: uma releitura que falha não pode virar
  // "erro ao tirar o desconto" na tela.
  let anuncio: PrecoDoAnuncio | null = null;
  try {
    anuncio = await lerPreco(lojaId, itemId);
  } catch (err) {
    console.error(`Editar anúncio (preço): desconto tirado de ${itemId}, mas a releitura falhou:`, mensagem(err));
  }
  const aviso = !anuncio
    ? "O desconto foi tirado, mas não consegui reler o anúncio pra conferir. Busque o anúncio de novo."
    : anuncio.temDescontoIndividual
      ? "O Mercado Livre aceitou, mas o desconto ainda aparece. Costuma sumir em alguns instantes: busque o anúncio de novo pra conferir."
      : null;
  return { aviso, anuncio };
}

export async function margensNoPreco(lojaId: number, pedidos: Array<{ itemId: string; preco: number }>): Promise<MargemDaCentral[]> {
  return calcularMargens(lojaId, pedidos.slice(0, MAXIMO_NA_CONFERENCIA));
}

export async function listarHistoricoDePrecos(lojasPermitidas?: number[]): Promise<HistoricoDePreco[]> {
  const { rows } = await pool.query<{
    id: number;
    loja_id: number;
    loja_nome: string;
    item_id: string;
    titulo: string | null;
    acao: "preco" | "tirou_desconto";
    preco_antes: string | null;
    preco_depois: string | null;
    lote_id: string | null;
    usuario_nome: string | null;
    criado_em: Date;
  }>(
    `SELECT h.id, h.loja_id, l.nome AS loja_nome, h.item_id, h.titulo, h.acao, h.preco_antes, h.preco_depois, h.lote_id,
            h.usuario_nome, h.criado_em
     FROM anuncio_preco_historico h
     JOIN lojas l ON l.id = h.loja_id
     WHERE $1::int[] IS NULL OR h.loja_id = ANY($1)
     ORDER BY h.id DESC
     LIMIT 700`,
    [lojasPermitidas ?? null]
  );
  return rows.map((r) => ({
    id: r.id,
    lojaId: r.loja_id,
    lojaNome: r.loja_nome,
    itemId: r.item_id,
    titulo: r.titulo,
    acao: r.acao,
    precoAntes: r.preco_antes === null ? null : Number(r.preco_antes),
    precoDepois: r.preco_depois === null ? null : Number(r.preco_depois),
    loteId: r.lote_id,
    usuarioNome: r.usuario_nome,
    criadoEm: new Date(r.criado_em).toISOString(),
  }));
}
