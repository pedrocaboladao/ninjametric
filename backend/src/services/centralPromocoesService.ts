import axios from "axios";
import { pool } from "../db/pool";
import { listLojas, getValidAccessToken } from "./tokenStore";
import { listarProdutos } from "./produtosService";
import { normalizarSku } from "./financeiroService";
import { calcularMargem } from "./agenteCatalogoService";
import {
  conferirListaDePromocoes,
  listarItensDaCampanha,
  consultarItemNaCampanha,
  modificarItemCampanha,
  adicionarItemCampanha,
  removerItemCampanha,
  buscarAnunciosAtivosDaLoja,
  listarItensAtivos,
  getTaxaMlParaPreco,
  getFreteEstimadoPreVenda,
  CampanhaPropriaMl,
  ItemNaCampanhaMl,
  MlItemBasicInfo,
} from "./mercadoLivreApi";
import { campanhasPropriasDaLoja } from "./promocoesDaContaService";

// Central de Promoções: abre uma campanha própria da loja como ela está AGORA
// no Mercado Livre e deixa colocar anúncio, trocar o preço promocional e tirar
// anúncio, um a um, pela API oficial. Regras que o módulo segue:
//   - só grava quando uma pessoa confirma na tela;
//   - o preço digitado precisa caber na faixa que o Mercado Livre aceita;
//   - cada mudança é espelhada em promocoes_itens, que é de onde a renovação
//     automática (promocoesService) tira a lista: quem entra por aqui renova
//     junto, quem sai por aqui não volta na renovação;
//   - tudo fica em promocoes_central_historico (quem, quando, antes e depois).

const ML_API = "https://api.mercadolibre.com";
const PERCENTUAL_MINIMO = 5;
const PERCENTUAL_MAXIMO = 70;
// Itens por pedido de gravação. A tela manda em levas desse tamanho pra não
// passar do tempo de espera do proxy e pra mostrar o andamento.
export const MAX_ITENS_POR_PEDIDO = 25;
const MAX_ANUNCIOS_NA_BUSCA = 100;
// A busca por SKU traz todas as cores de um produto, e cada cor costuma ter
// vários anúncios: o teto dela é maior.
const MAX_ANUNCIOS_NA_BUSCA_POR_SKU = 600;
const EM_PARALELO = 4;

export interface CampanhaDaCentral extends CampanhaPropriaMl {
  // o painel acompanha essa campanha (ela entra na renovação automática)
  acompanhada: boolean;
}

export type Situacao = "na_campanha" | "programado" | "pode_entrar" | "fora";

export interface LinhaDaCentral {
  itemId: string;
  titulo: string;
  foto: string | null;
  link: string | null;
  sku: string | null;
  situacao: Situacao;
  // por que não pode entrar (só em "fora")
  motivo: string | null;
  precoCheio: number | null;
  // Preço da Tabela de Preços pro tipo do anúncio (clássico ou premium). Nulo
  // quando o SKU não está na planilha, ou quando o anúncio tem as cores dentro
  // e elas têm preços de tabela diferentes.
  precoTabela: number | null;
  precoPromocional: number | null;
  precoMinimo: number | null;
  precoMaximo: number | null;
  precoSugerido: number | null;
}

export interface MargemDaCentral {
  itemId: string;
  preco: number;
  custo: number | null;
  taxaMl: number | null;
  frete: number;
  imposto: number;
  margem: number | null;
  percentual: number | null;
}

export interface ResultadoDaCentral {
  itemId: string;
  ok: boolean;
  // "entrou", "alterou", "saiu", "igual" (já estava com esse preço)
  acao: string;
  erro: string | null;
  linha: LinhaDaCentral | null;
}

export interface HistoricoDaCentral {
  id: number;
  lojaNome: string;
  campanhaNome: string | null;
  itemId: string;
  titulo: string | null;
  acao: string;
  precoCheio: number | null;
  precoAntes: number | null;
  precoDepois: number | null;
  usuarioNome: string | null;
  criadoEm: string;
}

function centavos(valor: number): number {
  return Math.round((valor + 1e-9) * 100) / 100;
}

async function lojaDoMl(lojaId: number) {
  const loja = (await listLojas()).find((l) => l.id === lojaId);
  if (!loja || loja.ml_user_id === null) throw new Error("Essa loja não tem conta do Mercado Livre conectada.");
  return loja;
}

function validarPromotionId(promotionId: unknown): string {
  if (typeof promotionId !== "string" || !/^[A-Z]{1,3}-MLB\d+$/.test(promotionId)) {
    throw new Error("Campanha inválida.");
  }
  return promotionId;
}

async function comLimite<T, R>(itens: T[], limite: number, fn: (item: T) => Promise<R>): Promise<R[]> {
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

// Dados dos anúncios (título, foto, SKU, categoria...). Não usa
// getItemsBasicInfo: ela perde os anúncios cujo lote volta 403
// "ResourceDeprecated" (ver CLAUDE.md; acontece com anúncio que está na
// campanha da Hangar) e espera 1,5s a cada lote que falha — numa campanha de
// 450 anúncios isso passava de um minuto. Aqui os lotes vão em paralelo e o
// lote que falhar é relido anúncio por anúncio, que funciona.
const CAMPOS_DO_ANUNCIO =
  "id,title,price,thumbnail,permalink,category_id,listing_type_id,seller_custom_field,status,original_price,shipping,attributes,variations";
// As leituras vão com include_attributes=all: sem ele, anúncio com as cores
// dentro vem SEM o SKU de cada cor (o SELLER_SKU mora nos atributos da
// variação), e a tela ficava sem custo, sem margem e sem preço de tabela nesses
// anúncios (medido na Hangar: 18 de 50 dos mais vendidos fora da campanha).

// Preço de tabela por SKU, pra coluna "Tabela". Fica aqui, e não como parâmetro
// de montarLinha, porque montarLinha é chamada de vários lugares; quem carrega é
// infoDosAnuncios, que todo caminho chama antes de montar linha. listarProdutos
// já guarda a planilha por 1h, então recarregar a cada vez não custa nada. Se a
// planilha falhar, a coluna sai vazia e a Central segue funcionando.
let precosDaTabela = new Map<string, { classico: number; premium: number }>();

async function atualizarTabela(): Promise<void> {
  try {
    const produtos = await listarProdutos();
    precosDaTabela = new Map(produtos.map((p) => [normalizarSku(p.sku), { classico: p.precoClassico, premium: p.precoPremium }]));
  } catch (err) {
    console.error("Central de Promoções: não consegui ler a Tabela de Preços:", err);
  }
}

function precoDeTabela(item: MlItemBasicInfo | undefined, skus: string[]): number | null {
  const tipo = item?.listing_type_id === "gold_pro" ? "premium" : item?.listing_type_id === "gold_special" ? "classico" : null;
  if (!tipo || skus.length === 0) return null;
  const precos = new Set<number>();
  for (const sku of skus) {
    const preco = precosDaTabela.get(normalizarSku(sku))?.[tipo];
    // SKU fora da planilha no meio das cores: melhor não mostrar nada do que
    // mostrar o preço de uma cor como se fosse o do anúncio inteiro.
    if (!preco || preco <= 0) return null;
    precos.add(preco);
  }
  return precos.size === 1 ? [...precos][0] : null;
}

async function infoDosAnuncios(lojaId: number, ids: string[]): Promise<Map<string, MlItemBasicInfo>> {
  await atualizarTabela();
  const info = new Map<string, MlItemBasicInfo>();
  const unicos = Array.from(new Set(ids));
  if (unicos.length === 0) return info;
  const headers = { Authorization: `Bearer ${await getValidAccessToken(lojaId)}` };
  const lotes: string[][] = [];
  for (let i = 0; i < unicos.length; i += 20) lotes.push(unicos.slice(i, i + 20));

  const umPorUm: string[] = [];
  await comLimite(lotes, 5, async (lote) => {
    try {
      const { data } = await axios.get<Array<{ code: number; body: MlItemBasicInfo }>>(`${ML_API}/items`, {
        headers,
        params: { ids: lote.join(","), attributes: CAMPOS_DO_ANUNCIO, include_attributes: "all" },
      });
      for (const entrada of data) {
        if (entrada.code === 200) info.set(entrada.body.id, entrada.body);
        else umPorUm.push(...lote.filter((id) => id === entrada.body?.id));
      }
    } catch {
      umPorUm.push(...lote);
    }
  });
  await comLimite(
    umPorUm.filter((id) => !info.has(id)),
    8,
    async (id) => {
      try {
        const { data } = await axios.get<MlItemBasicInfo>(`${ML_API}/items/${id}`, {
          headers,
          params: { attributes: CAMPOS_DO_ANUNCIO, include_attributes: "all" },
        });
        info.set(id, data);
      } catch {
        // não existe nessa loja (ou foi apagado): fica sem informação mesmo
      }
    }
  );
  return info;
}

function skuDe(alvo: { seller_custom_field?: string | null; attributes?: Array<{ id: string; value_name?: string | null }> }): string | null {
  return alvo.attributes?.find((a) => a.id === "SELLER_SKU")?.value_name || alvo.seller_custom_field || null;
}

// SKUs do anúncio: o do anúncio ou, quando o SKU fica nas variações, o de cada uma.
function skusDoAnuncio(item: MlItemBasicInfo): string[] {
  const doItem = skuDe(item);
  if (doItem) return [doItem];
  return Array.from(new Set((item.variations ?? []).map(skuDe).filter((s): s is string => Boolean(s))));
}

function situacaoDe(status: string | undefined): Situacao {
  if (status === "started") return "na_campanha";
  if (status === "pending") return "programado";
  if (status === "candidate") return "pode_entrar";
  return "fora";
}

function montarLinha(
  itemId: string,
  info: MlItemBasicInfo | undefined,
  naCampanha: ItemNaCampanhaMl | null,
  // a consulta da situação falhou: não é o mesmo que "o Mercado Livre não aceita"
  leituraFalhou = false
): LinhaDaCentral {
  const skus = info ? skusDoAnuncio(info) : [];
  const situacao = situacaoDe(naCampanha?.status);
  return {
    itemId,
    titulo: info?.title ?? itemId,
    foto: info?.thumbnail ? info.thumbnail.replace(/^http:/, "https:") : null,
    link: info?.permalink ?? null,
    sku: skus.length === 0 ? null : skus.length === 1 ? skus[0] : `${skus[0]} (+${skus.length - 1})`,
    situacao,
    motivo:
      situacao !== "fora"
        ? null
        : !info
          ? "Anúncio não encontrado nessa loja."
          : info.status && info.status !== "active"
            ? "O anúncio não está ativo."
            : leituraFalhou
              ? "Não consegui ler a situação desse anúncio no Mercado Livre agora. Atualize a lista e tente de novo."
              : "O Mercado Livre não aceita esse anúncio nessa campanha (reputação, condição ou exposição do anúncio).",
    precoCheio: naCampanha?.precoCheio ?? info?.original_price ?? info?.price ?? null,
    precoTabela: precoDeTabela(info, skus),
    precoPromocional: naCampanha?.precoPromocional ?? null,
    precoMinimo: naCampanha?.precoMinimo ?? null,
    precoMaximo: naCampanha?.precoMaximo ?? null,
    precoSugerido: naCampanha?.precoSugerido ?? null,
  };
}

// Conferência da lista de promoções da conta como o Mercado Livre devolve.
export async function conferirListaDaLoja(lojaId: number): Promise<unknown[]> {
  const loja = await lojaDoMl(lojaId);
  return conferirListaDePromocoes(lojaId, loja.ml_user_id as number);
}

export async function listarCampanhasDaLoja(lojaId: number): Promise<CampanhaDaCentral[]> {
  const loja = await lojaDoMl(lojaId);
  const campanhas = await campanhasPropriasDaLoja(lojaId, loja.ml_user_id as number);
  const { rows } = await pool.query<{ promotion_id: string }>(
    "SELECT DISTINCT promotion_id FROM promocoes_campanhas WHERE loja_id = $1 AND promotion_id = ANY($2)",
    [lojaId, campanhas.map((c) => c.promotionId)]
  );
  const acompanhadas = new Set(rows.map((r) => r.promotion_id));
  return campanhas.map((c) => ({ ...c, acompanhada: acompanhadas.has(c.promotionId) }));
}

// Todos os anúncios que estão na campanha agora (com desconto no ar ou programados).
export async function abrirCampanha(lojaId: number, promotionIdBruto: unknown): Promise<LinhaDaCentral[]> {
  await lojaDoMl(lojaId);
  const promotionId = validarPromotionId(promotionIdBruto);
  const [noAr, programados] = await Promise.all([
    listarItensDaCampanha(lojaId, promotionId, "started"),
    listarItensDaCampanha(lojaId, promotionId, "pending"),
  ]);
  const todos = [...noAr, ...programados];
  const info = await infoDosAnuncios(
    lojaId,
    todos.map((i) => i.itemId)
  );
  return todos
    .map((i) => montarLinha(i.itemId, info.get(i.itemId), i))
    .sort((a, b) => a.titulo.localeCompare(b.titulo, "pt-BR"));
}

// --- SKU de todos os anúncios ativos da loja ---------------------------------
//
// A busca do Mercado Livre por SKU (seller_sku) só acha o SKU EXATO, com as
// mesmas maiúsculas: "RESIFLEX-18KG-" não devolve nada (medido em 12/12/2026;
// q= também não procura no SKU). O dono procura pelo começo do SKU pra trazer
// todas as cores de um produto, como faz no painel do Mercado Livre. Pra isso
// o painel lê o SKU de todos os ativos da loja e guarda por meia hora: a
// primeira busca da loja espera essa leitura (medido na Catedral, 3.464 ativos:
// cerca de 1 minuto, porque o lote /items?ids= é recusado em mais da metade das
// vezes e cai na leitura um a um); as seguintes só leem a situação de cada
// achado na campanha (320 anúncios em 20s). Anúncio criado nessa meia hora só
// aparece pelo SKU exato.
const INDICE_VALIDADE_MS = 30 * 60 * 1000;
interface IndiceDeSkus {
  // anúncio -> SKUs dele já normalizados (do anúncio e de cada cor de dentro)
  porAnuncio: Map<string, string[]>;
  em: number;
}
const indicesDeSkus = new Map<number, IndiceDeSkus>();
const indicesEmMontagem = new Map<number, Promise<IndiceDeSkus>>();

type ComSku = { seller_custom_field?: string | null; attributes?: Array<{ id: string; value_name?: string | null }> };
interface AnuncioSoComSku extends ComSku {
  id: string;
  variations?: ComSku[];
}

// Todos os SKUs que aparecem no anúncio: no campo novo, no antigo e em cada cor.
function todosOsSkus(item: AnuncioSoComSku): string[] {
  const achados = new Set<string>();
  for (const alvo of [item, ...(item.variations ?? [])]) {
    const doCampo = alvo.attributes?.find((a) => a.id === "SELLER_SKU")?.value_name;
    for (const sku of [doCampo, alvo.seller_custom_field]) {
      const normal = sku ? normalizarSku(sku) : "";
      if (normal) achados.add(normal);
    }
  }
  return [...achados];
}

async function montarIndiceDeSkus(lojaId: number, mlUserId: number): Promise<IndiceDeSkus> {
  const ids = await listarItensAtivos(lojaId, mlUserId);
  const headers = { Authorization: `Bearer ${await getValidAccessToken(lojaId)}` };
  const params = { attributes: "id,seller_custom_field,attributes,variations", include_attributes: "all" };
  const porAnuncio = new Map<string, string[]>();
  const lotes: string[][] = [];
  for (let i = 0; i < ids.length; i += 20) lotes.push(ids.slice(i, i + 20));
  const umPorUm: string[] = [];
  await comLimite(lotes, 6, async (lote) => {
    try {
      const { data } = await axios.get<Array<{ code: number; body: AnuncioSoComSku }>>(`${ML_API}/items`, {
        headers,
        params: { ids: lote.join(","), ...params },
      });
      for (const entrada of data) if (entrada.code === 200) porAnuncio.set(entrada.body.id, todosOsSkus(entrada.body));
    } catch {
      // cai na leitura um a um
    }
    umPorUm.push(...lote.filter((id) => !porAnuncio.has(id)));
  });
  await comLimite(umPorUm, 10, async (id) => {
    for (let tentativa = 0; tentativa < 2; tentativa++) {
      try {
        const { data } = await axios.get<AnuncioSoComSku>(`${ML_API}/items/${id}`, { headers, params });
        porAnuncio.set(id, todosOsSkus(data));
        return;
      } catch {
        // tenta mais uma vez; se não der, o anúncio fica fora da busca por SKU
      }
    }
  });
  if (ids.length > 0 && porAnuncio.size < ids.length * 0.9) {
    throw new Error("Não consegui ler o SKU de boa parte dos anúncios da loja no Mercado Livre agora. Tente de novo em instantes.");
  }
  return { porAnuncio, em: Date.now() };
}

async function indiceDeSkus(lojaId: number, mlUserId: number): Promise<IndiceDeSkus> {
  const guardado = indicesDeSkus.get(lojaId);
  if (guardado && Date.now() - guardado.em < INDICE_VALIDADE_MS) return guardado;
  let montando = indicesEmMontagem.get(lojaId);
  if (!montando) {
    montando = montarIndiceDeSkus(lojaId, mlUserId)
      .then((indice) => {
        indicesDeSkus.set(lojaId, indice);
        return indice;
      })
      .finally(() => indicesEmMontagem.delete(lojaId));
    indicesEmMontagem.set(lojaId, montando);
  }
  return montando;
}

// Começa a ler os SKUs da loja sem esperar (a tela chama quando a pessoa
// escolhe procurar por SKU, pra leitura andar enquanto ela digita).
export async function aquecerSkusDaLoja(lojaId: number): Promise<{ pronto: boolean }> {
  const loja = await lojaDoMl(lojaId);
  const guardado = indicesDeSkus.get(lojaId);
  if (guardado && Date.now() - guardado.em < INDICE_VALIDADE_MS) return { pronto: true };
  indiceDeSkus(lojaId, loja.ml_user_id as number).catch((err) => {
    console.error(`Central de Promoções: não consegui ler os SKUs da loja ${lojaId}:`, err instanceof Error ? err.message : err);
  });
  return { pronto: false };
}

// Anúncios ativos da loja cujo SKU (do anúncio ou de alguma cor de dentro)
// começa com o que foi digitado. Hífen, espaço, barra e maiúsculas não contam.
async function anunciosPeloComecoDoSku(lojaId: number, mlUserId: number, digitado: string): Promise<string[]> {
  const comeco = normalizarSku(digitado);
  if (comeco.length < 3) throw new Error("Digite pelo menos 3 letras ou números do SKU.");
  const indice = await indiceDeSkus(lojaId, mlUserId);
  const achados: Array<{ id: string; sku: string }> = [];
  for (const [id, skus] of indice.porAnuncio) {
    const bate = skus.filter((s) => s.startsWith(comeco)).sort()[0];
    if (bate) achados.push({ id, sku: bate });
  }
  achados.sort((a, b) => a.sku.localeCompare(b.sku) || a.id.localeCompare(b.id));
  const ids = achados.map((a) => a.id);
  // Anúncio criado depois da leitura guardada: o Mercado Livre acha pelo SKU exato.
  try {
    for (const id of await buscarAnunciosAtivosDaLoja(lojaId, mlUserId, { sku: digitado })) if (!ids.includes(id)) ids.push(id);
  } catch {
    // é só um complemento
  }
  return ids;
}

// Procura anúncios da loja pra colocar na campanha: por código (MLB ou link,
// vários de uma vez), por SKU (inteiro ou só o começo) ou por texto do título.
// Cada um volta com a situação dele NESSA campanha.
export async function procurarAnuncios(
  lojaId: number,
  promotionIdBruto: unknown,
  busca: { codigos?: unknown; sku?: unknown; texto?: unknown }
): Promise<{ linhas: LinhaDaCentral[]; cortou: boolean; limite: number; total: number }> {
  const loja = await lojaDoMl(lojaId);
  const promotionId = validarPromotionId(promotionIdBruto);

  let ids: string[] = [];
  let limite = MAX_ANUNCIOS_NA_BUSCA;
  if (typeof busca.codigos === "string" && busca.codigos.trim()) {
    ids = Array.from(new Set((busca.codigos.toUpperCase().match(/MLB-?\d{6,}/g) ?? []).map((c) => c.replace("-", ""))));
    // número solto, sem "MLB" na frente (um por linha)
    for (const solto of busca.codigos.split(/[\s,;]+/)) {
      if (/^\d{8,}$/.test(solto) && !ids.includes(`MLB${solto}`)) ids.push(`MLB${solto}`);
    }
    if (ids.length === 0) throw new Error("Não achei nenhum código MLB no que foi colado.");
  } else if (typeof busca.sku === "string" && busca.sku.trim()) {
    ids = await anunciosPeloComecoDoSku(lojaId, loja.ml_user_id as number, busca.sku.trim());
    limite = MAX_ANUNCIOS_NA_BUSCA_POR_SKU;
  } else if (typeof busca.texto === "string" && busca.texto.trim().length >= 3) {
    ids = await buscarAnunciosAtivosDaLoja(lojaId, loja.ml_user_id as number, { texto: busca.texto.trim() });
  } else {
    throw new Error("Cole os códigos MLB, ou digite um SKU, ou pelo menos 3 letras do título.");
  }

  // A busca por título já para em 100 no Mercado Livre: chegar no teto quer
  // dizer que tem mais. Nas outras o total é conhecido.
  const porTitulo = limite === MAX_ANUNCIOS_NA_BUSCA && !(typeof busca.codigos === "string" && busca.codigos.trim());
  const total = ids.length;
  const cortou = porTitulo ? total >= limite : total > limite;
  ids = ids.slice(0, limite);
  return { linhas: await linhasComSituacao(lojaId, promotionId, ids), cortou, limite, total };
}

// Cada anúncio com os dados dele e a situação NESSA campanha (pode entrar, com
// a faixa de preço aceita; já está; ou não pode). Uma consulta por anúncio.
async function linhasComSituacao(lojaId: number, promotionId: string, ids: string[]): Promise<LinhaDaCentral[]> {
  const info = await infoDosAnuncios(lojaId, ids);
  return comLimite(ids, 6, async (itemId) => {
    let naCampanha: ItemNaCampanhaMl | null = null;
    let leituraFalhou = false;
    try {
      naCampanha = await consultarItemNaCampanha(lojaId, promotionId, itemId);
    } catch {
      leituraFalhou = true;
    }
    return montarLinha(itemId, info.get(itemId), naCampanha, leituraFalhou);
  });
}

// --- Quem está fora da campanha ---------------------------------------------
//
// Os anúncios ativos da loja que NÃO estão na campanha, pra colocar sem ter que
// colar código. O que deixa isso leve: a lista de fora é só a diferença entre
// duas listas de CÓDIGOS (todos os ativos da loja menos os da campanha), sem
// consulta por anúncio. Medido na Hangar: 2.468 códigos em 11s. Os dados e a
// situação de cada anúncio são lidos só da página pedida (PAGINA_DE_FORA por
// vez), como em procurarAnuncios.
//
// A lista de códigos fica guardada alguns minutos por loja+campanha, pra as
// páginas seguintes saírem da mesma ordem sem ler tudo de novo (a tela tem
// "Carregar todos", que pede página atrás de página). Quem entra na campanha no
// meio disso NÃO é tirado da lista guardada, senão as páginas mudariam de lugar
// e a tela pularia anúncios: fica anotado em "entraram", some das páginas e sai
// da conta do total.
export const PAGINA_DE_FORA = 50;
const FORA_VALIDADE_MS = 10 * 60 * 1000;
const DIAS_DE_VENDA_PRA_ORDENAR = 60;
interface ListaDeFora {
  ids: string[];
  em: number;
  entraram: Set<string>;
  // Ativos que ficaram de fora da lista por já estarem em OUTRA campanha
  // própria da loja.
  emOutraCampanha: number;
}
const listasDeFora = new Map<string, ListaDeFora>();

export interface PaginaDeFora {
  // Quantos anúncios ativos da loja estão fora da campanha agora.
  total: number;
  // Quantos ativos não aparecem aqui por já estarem em outra campanha própria.
  emOutraCampanha: number;
  // Quantas páginas a lista guardada tem (pra tela saber quando parar de pedir).
  paginas: number;
  pagina: number;
  porPagina: number;
  linhas: LinhaDaCentral[];
}

// Chamado quando um anúncio entra na campanha por aqui: ele deixa de contar
// como "fora" na lista guardada dessa loja+campanha.
function anotarQueEntrou(lojaId: number, promotionId: string, itemId: string): void {
  const lista = listasDeFora.get(`${lojaId}|${promotionId}`);
  if (lista && lista.ids.includes(itemId)) lista.entraram.add(itemId);
}

async function codigosDeFora(lojaId: number, mlUserId: number, promotionId: string, refazer: boolean): Promise<ListaDeFora> {
  const chave = `${lojaId}|${promotionId}`;
  const guardada = listasDeFora.get(chave);
  if (!refazer && guardada && Date.now() - guardada.em < FORA_VALIDADE_MS) return guardada;

  const [ativos, noAr, programados, campanhas] = await Promise.all([
    listarItensAtivos(lojaId, mlUserId),
    listarItensDaCampanha(lojaId, promotionId, "started"),
    listarItensDaCampanha(lojaId, promotionId, "pending"),
    campanhasPropriasDaLoja(lojaId, mlUserId),
  ]);
  const dentro = new Set([...noAr, ...programados].map((i) => i.itemId));
  // Loja com mais de uma campanha própria (Inga e Perpétua, 12/12/2026): o
  // Mercado Livre devolve "pode entrar" nesta campanha pra anúncio que já está
  // na outra, e aceita o mesmo anúncio nas duas (medido: 325 anúncios da Inga
  // estavam nas duas). Quem já está em outra campanha própria não entra na
  // lista de "quem está fora": senão "marcar todos" poria o anúncio em duas
  // campanhas, com dois preços. Se a leitura de alguma outra campanha falhar,
  // a lista inteira falha: melhor do que listar como "fora" quem está dentro.
  const outras = campanhas.filter((c) => c.promotionId !== promotionId);
  const listasDasOutras = await Promise.all(
    outras.flatMap((c) => [listarItensDaCampanha(lojaId, c.promotionId, "started"), listarItensDaCampanha(lojaId, c.promotionId, "pending")])
  );
  const emOutra = new Set(listasDasOutras.flat().map((i) => i.itemId));
  const fora = ativos.filter((id) => !dentro.has(id) && !emOutra.has(id));
  const emOutraCampanha = ativos.filter((id) => !dentro.has(id) && emOutra.has(id)).length;

  // Os que mais venderam primeiro: é quem mais interessa pôr em promoção. As
  // vendas saem do que a Curva ABC já guarda (nenhuma consulta ao Mercado
  // Livre). Se essa leitura falhar, a lista sai na ordem em que veio.
  const vendidos = new Map<string, number>();
  try {
    const { rows } = await pool.query<{ item_id: string; unidades: string }>(
      `SELECT item_id, SUM(unidades) AS unidades
       FROM curva_abc_vendas_dia
       WHERE loja_id = $1 AND dia >= CURRENT_DATE - $2::int
       GROUP BY item_id`,
      [lojaId, DIAS_DE_VENDA_PRA_ORDENAR]
    );
    for (const r of rows) vendidos.set(r.item_id, Number(r.unidades));
  } catch (err) {
    console.error("Central de Promoções: não consegui ordenar quem está fora pelas vendas:", err);
  }
  // sort é estável: quem não vendeu fica na ordem em que veio.
  fora.sort((a, b) => (vendidos.get(b) ?? 0) - (vendidos.get(a) ?? 0));

  if (listasDeFora.size > 200) {
    for (const [k, v] of listasDeFora) if (Date.now() - v.em >= FORA_VALIDADE_MS) listasDeFora.delete(k);
  }
  const nova: ListaDeFora = { ids: fora, em: Date.now(), entraram: new Set(), emOutraCampanha };
  listasDeFora.set(chave, nova);
  return nova;
}

export async function listarForaDaCampanha(
  lojaId: number,
  promotionIdBruto: unknown,
  paginaBruta: unknown,
  refazer: boolean
): Promise<PaginaDeFora> {
  const loja = await lojaDoMl(lojaId);
  const promotionId = validarPromotionId(promotionIdBruto);
  const pagina = Number.isInteger(Number(paginaBruta)) && Number(paginaBruta) >= 0 ? Number(paginaBruta) : 0;
  const lista = await codigosDeFora(lojaId, loja.ml_user_id as number, promotionId, refazer);
  // Quem está lendo as páginas seguintes segura a mesma lista: se ela vencesse
  // no meio de um "Carregar todos", a ordem mudaria e a tela pularia anúncios.
  if (pagina > 0) lista.em = Date.now();
  const ids = lista.ids
    .slice(pagina * PAGINA_DE_FORA, (pagina + 1) * PAGINA_DE_FORA)
    .filter((id) => !lista.entraram.has(id));
  const linhas = ids.length > 0 ? await linhasComSituacao(lojaId, promotionId, ids) : [];
  // Entrou na campanha por outro caminho (pelo Mercado Livre, por outra pessoa)
  // desde que a lista foi montada: também deixa de ser "fora".
  const dentro = (l: LinhaDaCentral) => l.situacao === "na_campanha" || l.situacao === "programado";
  for (const l of linhas) if (dentro(l)) lista.entraram.add(l.itemId);
  return {
    total: lista.ids.length - lista.entraram.size,
    emOutraCampanha: lista.emOutraCampanha,
    paginas: Math.ceil(lista.ids.length / PAGINA_DE_FORA),
    pagina,
    porPagina: PAGINA_DE_FORA,
    linhas: linhas.filter((l) => !dentro(l)),
  };
}

// --- Margem ---------------------------------------------------------------

const FRETE_VALIDADE_MS = 6 * 60 * 60 * 1000;
const fretes = new Map<string, { valor: number; em: number }>();

async function freteDoVendedor(lojaId: number, item: MlItemBasicInfo): Promise<number> {
  // Sem frete grátis quem paga é o comprador; fora do Mercado Envios (me2) o
  // Mercado Livre não cobra frete do vendedor (mesma regra do Repricing).
  if (!item.shipping?.free_shipping || (item.shipping.mode && item.shipping.mode !== "me2")) return 0;
  const chave = `${lojaId}:${item.id}`;
  const guardado = fretes.get(chave);
  if (guardado && Date.now() - guardado.em < FRETE_VALIDADE_MS) return guardado.valor;
  const valor = (await getFreteEstimadoPreVenda(lojaId, item.id)) ?? 0;
  fretes.set(chave, { valor, em: Date.now() });
  return valor;
}

// Margem estimada de cada anúncio num preço: preço - custo da planilha - taxa
// do Mercado Livre naquele preço - imposto da loja - frete por conta do
// vendedor. Em anúncio com SKU por variação e custos diferentes, vale o custo
// mais alto (erra pro lado seguro).
export async function calcularMargens(
  lojaId: number,
  pedidos: Array<{ itemId: string; preco: number }>
): Promise<MargemDaCentral[]> {
  const loja = await lojaDoMl(lojaId);
  const validos = pedidos
    .filter((p) => typeof p?.itemId === "string" && /^MLB\d+$/.test(p.itemId) && Number.isFinite(p.preco) && p.preco > 0)
    .slice(0, 60);
  if (validos.length === 0) return [];

  const [info, produtos] = await Promise.all([
    infoDosAnuncios(
      lojaId,
      validos.map((p) => p.itemId)
    ),
    listarProdutos(),
  ]);
  const custoPorSku = new Map<string, number>();
  for (const p of produtos) {
    if (p.custo !== null && p.custo !== undefined) custoPorSku.set(normalizarSku(p.sku), p.custo);
  }

  return comLimite(validos, 8, async ({ itemId, preco }) => {
    const item = info.get(itemId);
    const vazio = { itemId, preco, custo: null, taxaMl: null, frete: 0, imposto: 0, margem: null, percentual: null };
    if (!item) return vazio;
    const custos = skusDoAnuncio(item)
      .map((s) => custoPorSku.get(normalizarSku(s)))
      .filter((c): c is number => c !== undefined);
    const custo = custos.length > 0 ? Math.max(...custos) : null;
    const [taxaMl, frete] = await Promise.all([
      item.category_id && item.listing_type_id
        ? getTaxaMlParaPreco(lojaId, item.category_id, item.listing_type_id, preco)
        : Promise.resolve(null),
      freteDoVendedor(lojaId, item),
    ]);
    const imposto = centavos(preco * (loja.imposto_percentual / 100));
    const semFrete = calcularMargem(preco, custo, taxaMl, loja.imposto_percentual);
    const margem = semFrete === null ? null : centavos(semFrete - frete);
    return { itemId, preco, custo, taxaMl, frete, imposto, margem, percentual: margem === null ? null : (margem / preco) * 100 };
  });
}

// --- Gravação -------------------------------------------------------------

function mensagemDoMl(err: unknown): string {
  if (axios.isAxiosError(err)) {
    const corpo = err.response?.data as
      | { message?: string; cause?: Array<{ code?: string; message?: string; description?: string }> }
      | undefined;
    const detalhes = [corpo?.message, ...(corpo?.cause ?? []).map((c) => c.message ?? c.description ?? c.code)]
      .filter(Boolean)
      .join(" | ");
    if (!err.response) return "Sem resposta do Mercado Livre (falha de conexão). Tente de novo.";
    // Medido na Catedral em 12/12/2026: os 64 recusados com essa mensagem tinham
    // todos desconto individual ativo (a consulta ainda dizia "pode entrar").
    if (detalhes.includes("No candidates found")) {
      return "O Mercado Livre recusou. Costuma ser desconto individual ativo no anúncio: tire o desconto na aba Preço do Editar anúncio e coloque de novo.";
    }
    return `O Mercado Livre recusou${detalhes ? `: ${detalhes}` : ` (HTTP ${err.response.status}).`}`;
  }
  return err instanceof Error ? err.message : "Erro desconhecido.";
}

function ehPassageiro(err: unknown): boolean {
  if (!axios.isAxiosError(err)) return false;
  const status = err.response?.status;
  if (!err.response || status === 409 || status === 429 || (status !== undefined && status >= 500)) return true;
  // "Offer Locked" (LockedEntityException): o Mercado Livre tranca a família
  // inteira enquanto grava uma cor dela. Com várias cores da mesma família na
  // mesma leva, as outras eram recusadas na hora (Catedral, 13/12/2026: 3 de 5
  // cores do Brilha Cor; repetindo, entraram).
  return /capacity constraint|something went wrong|too many requests|offer locked|LockedEntity/i.test(
    JSON.stringify(err.response?.data ?? "")
  );
}

const ESPERAS_MS = [1500, 4000, 8000];

async function insistindo(fn: () => Promise<void>): Promise<void> {
  for (let tentativa = 0; ; tentativa++) {
    try {
      await fn();
      return;
    } catch (err) {
      if (!ehPassageiro(err) || tentativa >= ESPERAS_MS.length) throw err;
      await new Promise((r) => setTimeout(r, ESPERAS_MS[tentativa]));
    }
  }
}

// Linha de promocoes_campanhas que acompanha essa campanha (a mais nova, se
// houver mais de uma). Sem linha, começa a acompanhar agora — é o que faz a
// campanha entrar na renovação automática.
async function campanhaAcompanhada(lojaId: number, campanha: CampanhaPropriaMl, criar: boolean): Promise<number | null> {
  const { rows } = await pool.query<{ id: number }>(
    "SELECT id FROM promocoes_campanhas WHERE loja_id = $1 AND promotion_id = $2 ORDER BY id DESC LIMIT 1",
    [lojaId, campanha.promotionId]
  );
  if (rows.length > 0) return rows[0].id;
  if (!criar) return null;
  const hoje = new Date().toISOString().slice(0, 10);
  const criada = await pool.query<{ id: number }>(
    `INSERT INTO promocoes_campanhas
       (loja_id, promotion_id, nome, percentual_desconto, data_inicio, data_fim, status, processamento, itens_total)
     VALUES ($1, $2, $3, 0, $4, $5, $6, 'concluido', 0)
     RETURNING id`,
    [lojaId, campanha.promotionId, campanha.nome, (campanha.inicio ?? hoje).slice(0, 10), (campanha.fim ?? hoje).slice(0, 10), campanha.status]
  );
  return criada.rows[0].id;
}

// Tira o anúncio de tudo que a renovação lê (quem entrou, fila e falhas).
async function esquecerItem(lojaId: number, promotionId: string, itemId: string): Promise<number> {
  const { rows } = await pool.query<{ id: number }>(
    "SELECT id FROM promocoes_campanhas WHERE loja_id = $1 AND promotion_id = $2",
    [lojaId, promotionId]
  );
  let apagados = 0;
  for (const { id } of rows) {
    const r = await pool.query("DELETE FROM promocoes_itens WHERE campanha_id = $1 AND item_id = $2", [id, itemId]);
    apagados += r.rowCount ?? 0;
    await pool.query("DELETE FROM promocoes_itens_pendentes WHERE campanha_id = $1 AND item_id = $2", [id, itemId]);
    await pool.query(
      `UPDATE promocoes_campanhas
       SET falhas_itens = COALESCE(
             (SELECT jsonb_agg(f) FROM jsonb_array_elements(falhas_itens) f WHERE f->>'itemId' <> $2), '[]'::jsonb),
           itens_ok = GREATEST(itens_ok - $3, 0),
           itens_total = GREATEST(itens_total - $3, 0),
           itens_processados = GREATEST(itens_processados - $3, 0)
       WHERE id = $1`,
      [id, itemId, r.rowCount ?? 0]
    );
  }
  return apagados;
}

async function lembrarItem(
  campanhaId: number,
  lojaId: number,
  promotionId: string,
  itemId: string,
  titulo: string,
  precoCheio: number,
  precoPromocional: number
): Promise<void> {
  await esquecerItem(lojaId, promotionId, itemId);
  const percentual = Math.round((1 - precoPromocional / precoCheio) * 1_000_000) / 10_000;
  await pool.query(
    `INSERT INTO promocoes_itens (campanha_id, item_id, titulo, preco_original, deal_price, percentual)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [campanhaId, itemId, titulo, precoCheio, precoPromocional, percentual]
  );
  await pool.query(
    `UPDATE promocoes_campanhas
     SET itens_ok = itens_ok + 1, itens_total = itens_total + 1, itens_processados = itens_processados + 1
     WHERE id = $1`,
    [campanhaId]
  );
}

async function registrar(
  usuario: { id: number; nome: string },
  lojaId: number,
  campanha: CampanhaPropriaMl,
  itemId: string,
  titulo: string,
  acao: string,
  precoCheio: number | null,
  precoAntes: number | null,
  precoDepois: number | null
): Promise<void> {
  await pool.query(
    `INSERT INTO promocoes_central_historico
       (loja_id, promotion_id, campanha_nome, item_id, titulo, acao, preco_cheio, preco_antes, preco_depois, usuario_id, usuario_nome)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
    [lojaId, campanha.promotionId, campanha.nome, itemId, titulo, acao, precoCheio, precoAntes, precoDepois, usuario.id, usuario.nome]
  );
}

async function campanhaDaLoja(lojaId: number, promotionId: string): Promise<CampanhaPropriaMl> {
  const loja = await lojaDoMl(lojaId);
  const campanha = (await campanhasPropriasDaLoja(lojaId, loja.ml_user_id as number)).find((c) => c.promotionId === promotionId);
  if (!campanha) throw new Error("Essa campanha não está mais rodando nem programada nessa loja. Atualize a tela.");
  return campanha;
}

function lerItens<T>(valor: unknown, ler: (v: Record<string, unknown>) => T | null): T[] {
  if (!Array.isArray(valor) || valor.length === 0) throw new Error("Nenhum anúncio foi escolhido.");
  if (valor.length > MAX_ITENS_POR_PEDIDO) throw new Error(`Mande no máximo ${MAX_ITENS_POR_PEDIDO} anúncios por vez.`);
  const lidos: T[] = [];
  for (const v of valor) {
    const lido = v && typeof v === "object" ? ler(v as Record<string, unknown>) : null;
    if (lido === null) throw new Error("Um dos anúncios do pedido é inválido.");
    lidos.push(lido);
  }
  return lidos;
}

// Põe cada anúncio na campanha com o preço digitado, ou troca o preço de quem
// já está nela. Um anúncio recusado não atrapalha os outros: cada um volta com
// o seu resultado.
export async function aplicarPrecos(
  usuario: { id: number; nome: string },
  lojaId: number,
  promotionIdBruto: unknown,
  itensBrutos: unknown
): Promise<ResultadoDaCentral[]> {
  const promotionId = validarPromotionId(promotionIdBruto);
  const itens = lerItens(itensBrutos, (v) => {
    const preco = Number(v.preco);
    return typeof v.itemId === "string" && /^MLB\d+$/.test(v.itemId) && Number.isFinite(preco) && preco > 0
      ? { itemId: v.itemId, preco: centavos(preco) }
      : null;
  });
  const campanha = await campanhaDaLoja(lojaId, promotionId);
  const info = await infoDosAnuncios(
    lojaId,
    itens.map((i) => i.itemId)
  );
  const campanhaId = await campanhaAcompanhada(lojaId, campanha, true);

  return comLimite(itens, EM_PARALELO, async ({ itemId, preco }): Promise<ResultadoDaCentral> => {
    const item = info.get(itemId);
    const falha = (erro: string): ResultadoDaCentral => ({ itemId, ok: false, acao: "", erro, linha: null });
    try {
      // Relê a situação na hora: a faixa de preço e o "está ou não na
      // campanha" podem ter mudado desde que a tela abriu.
      const agora = await consultarItemNaCampanha(lojaId, promotionId, itemId);
      if (!agora) return falha("O Mercado Livre não aceita esse anúncio nessa campanha.");
      const precoCheio = agora.precoCheio;
      if (!precoCheio || precoCheio <= 0) return falha("O Mercado Livre não informou o preço cheio desse anúncio.");
      const percentual = (1 - preco / precoCheio) * 100;
      if (preco >= precoCheio) return falha("O preço promocional precisa ser menor que o preço cheio.");
      if (percentual < PERCENTUAL_MINIMO - 0.05 || percentual > PERCENTUAL_MAXIMO + 0.05) {
        return falha(`O desconto ficou em ${percentual.toFixed(1).replace(".", ",")}%. O Mercado Livre aceita de ${PERCENTUAL_MINIMO}% a ${PERCENTUAL_MAXIMO}%.`);
      }
      if (agora.precoMinimo !== null && preco < agora.precoMinimo - 0.005) {
        return falha(`Preço abaixo do mínimo que o Mercado Livre aceita nesse anúncio (R$ ${agora.precoMinimo.toFixed(2).replace(".", ",")}).`);
      }
      if (agora.precoMaximo !== null && preco > agora.precoMaximo + 0.005) {
        return falha(`Preço acima do máximo que o Mercado Livre aceita nesse anúncio (R$ ${agora.precoMaximo.toFixed(2).replace(".", ",")}).`);
      }

      const jaEsta = agora.status === "started" || agora.status === "pending";
      let acao = jaEsta ? "alterou" : "entrou";
      if (jaEsta && agora.precoPromocional !== null && Math.abs(agora.precoPromocional - preco) < 0.005) {
        acao = "igual";
      } else if (jaEsta) {
        await insistindo(() => modificarItemCampanha(lojaId, itemId, promotionId, preco));
      } else if (agora.status === "candidate") {
        await insistindo(() => adicionarItemCampanha(lojaId, itemId, promotionId, "SELLER_CAMPAIGN", preco));
      } else {
        return falha(`O anúncio está com a situação "${agora.status}" nessa campanha e não dá pra mexer nele agora.`);
      }

      // Confere no Mercado Livre o que ficou gravado de verdade.
      const depois = (await consultarItemNaCampanha(lojaId, promotionId, itemId)) ?? agora;
      const gravado = depois.precoPromocional ?? preco;
      const titulo = item?.title ?? itemId;
      if (campanhaId !== null) await lembrarItem(campanhaId, lojaId, promotionId, itemId, titulo, precoCheio, gravado);
      if (acao !== "igual") {
        await registrar(usuario, lojaId, campanha, itemId, titulo, acao, precoCheio, agora.precoPromocional, gravado);
      }
      anotarQueEntrou(lojaId, promotionId, itemId);
      // Logo depois de entrar, a releitura do Mercado Livre ainda devolve
      // "pode entrar" por alguns instantes. O pedido foi aceito: a linha volta
      // como dentro da campanha, senão a tela deixa o anúncio na lista de quem
      // está fora (aconteceu na Catedral em 12/12/2026: 582 entraram e a tela
      // continuou mostrando os 2.320 de fora e 1.147 na campanha).
      const situacaoAgora = depois.status === "candidate" ? (campanha.status === "pending" ? "pending" : "started") : depois.status;
      return {
        itemId,
        ok: true,
        acao,
        erro: null,
        linha: montarLinha(itemId, item, { ...depois, status: situacaoAgora, precoPromocional: gravado }),
      };
    } catch (err) {
      return falha(mensagemDoMl(err));
    }
  });
}

// Tira anúncios da campanha. Também tira da lista que a renovação automática
// usa, pra eles não voltarem sozinhos na próxima renovação.
export async function tirarDaCampanha(
  usuario: { id: number; nome: string },
  lojaId: number,
  promotionIdBruto: unknown,
  itensBrutos: unknown
): Promise<ResultadoDaCentral[]> {
  const promotionId = validarPromotionId(promotionIdBruto);
  const ids = lerItens(itensBrutos, (v) => (typeof v.itemId === "string" && /^MLB\d+$/.test(v.itemId) ? v.itemId : null));
  const campanha = await campanhaDaLoja(lojaId, promotionId);
  const info = await infoDosAnuncios(lojaId, ids);

  return comLimite(ids, EM_PARALELO, async (itemId): Promise<ResultadoDaCentral> => {
    const item = info.get(itemId);
    try {
      const agora = await consultarItemNaCampanha(lojaId, promotionId, itemId);
      const estava = agora?.status === "started" || agora?.status === "pending";
      if (estava) {
        try {
          await insistindo(() => removerItemCampanha(lojaId, itemId, promotionId, "SELLER_CAMPAIGN"));
        } catch (err) {
          return { itemId, ok: false, acao: "", erro: err instanceof Error ? err.message : mensagemDoMl(err), linha: null };
        }
      }
      await esquecerItem(lojaId, promotionId, itemId);
      // Saiu: se a lista guardada de "quem está fora" o dava como entrado, volta a contar.
      listasDeFora.get(`${lojaId}|${promotionId}`)?.entraram.delete(itemId);
      const titulo = item?.title ?? itemId;
      if (estava) {
        await registrar(usuario, lojaId, campanha, itemId, titulo, "saiu", agora?.precoCheio ?? null, agora?.precoPromocional ?? null, null);
      }
      const depois = await consultarItemNaCampanha(lojaId, promotionId, itemId).catch(() => null);
      return { itemId, ok: true, acao: estava ? "saiu" : "igual", erro: null, linha: montarLinha(itemId, item, depois) };
    } catch (err) {
      return { itemId, ok: false, acao: "", erro: mensagemDoMl(err), linha: null };
    }
  });
}

export async function listarHistoricoDaCentral(lojasPermitidas?: number[]): Promise<HistoricoDaCentral[]> {
  const { rows } = await pool.query<{
    id: number;
    loja_nome: string;
    campanha_nome: string | null;
    item_id: string;
    titulo: string | null;
    acao: string;
    preco_cheio: string | null;
    preco_antes: string | null;
    preco_depois: string | null;
    usuario_nome: string | null;
    criado_em: Date;
  }>(
    `SELECT h.id, l.nome AS loja_nome, h.campanha_nome, h.item_id, h.titulo, h.acao, h.preco_cheio, h.preco_antes,
            h.preco_depois, h.usuario_nome, h.criado_em
     FROM promocoes_central_historico h
     JOIN lojas l ON l.id = h.loja_id
     WHERE $1::int[] IS NULL OR h.loja_id = ANY($1)
     ORDER BY h.id DESC
     LIMIT 60`,
    [lojasPermitidas ?? null]
  );
  const numero = (v: string | null) => (v === null ? null : Number(v));
  return rows.map((r) => ({
    id: r.id,
    lojaNome: r.loja_nome,
    campanhaNome: r.campanha_nome,
    itemId: r.item_id,
    titulo: r.titulo,
    acao: r.acao,
    precoCheio: numero(r.preco_cheio),
    precoAntes: numero(r.preco_antes),
    precoDepois: numero(r.preco_depois),
    usuarioNome: r.usuario_nome,
    criadoEm: new Date(r.criado_em).toISOString(),
  }));
}
