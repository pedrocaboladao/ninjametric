import axios from "axios";
import { getValidAccessToken, listLojas } from "./tokenStore";

const ML_API_BASE = "https://api.mercadolibre.com";

interface MlErrorCause {
  cause_id?: number;
  code?: string;
  message?: string;
  // "error" derruba a criação; "warning" vem junto só como aviso (ex.: um
  // atributo que o Mercado Livre ignorou por não ser editável) e não deve
  // disparar nenhuma correção automática.
  type?: string;
}

// Erro estruturado do Mercado Livre — guarda as "causas" originais (cause_id,
// code) além da mensagem, pra quem chamar poder decidir automaticamente uma
// ação diferente (ex.: cause_id 374 = categoria exige o modelo User Product
// em vez do array `variations` clássico) sem precisar reinterpretar texto.
export class ErroMercadoLivre extends Error {
  causas: MlErrorCause[];
  // Código HTTP da resposta (400 = o Mercado Livre recusou o conteúdo; 500 = o
  // erro foi dele).
  status?: number;
  constructor(mensagem: string, causas: MlErrorCause[] = [], status?: number) {
    super(mensagem);
    this.name = "ErroMercadoLivre";
    this.causas = causas;
    this.status = status;
  }
}

// Erro do lado do Mercado Livre, não do anúncio: 429 ou 5xx sem nenhuma causa
// apontada (o clássico 500 "Oops! Something went wrong..." com `cause: []`).
// Repetir o mesmo pedido costuma passar.
export function ehRecusaPassageiraDoMl(err: unknown): boolean {
  if (!(err instanceof ErroMercadoLivre) || err.status === undefined) return false;
  return (err.status === 429 || err.status >= 500) && err.causas.length === 0;
}

// Anúncio que a loja criou de `desde` pra cá com esse SKU e esse nome de
// família (ou esse título, fora do modelo de família). Serve pra não criar em
// dobro: quando o Mercado Livre responde erro interno na criação, não dá pra
// saber só pela resposta se o anúncio chegou a nascer. A busca por SKU vem do
// mais novo pro mais antigo (`start_time_desc`, conferido), então bastam os
// primeiros. Devolve o código do anúncio ou null.
export async function acharAnuncioRecemCriado(
  lojaId: number,
  mlUserId: number,
  sku: string,
  alvo: { familyName?: string; title?: string },
  desde: Date
): Promise<string | null> {
  const accessToken = await getValidAccessToken(lojaId);
  const headers = { Authorization: `Bearer ${accessToken}` };
  const { data } = await axios.get<{ results?: string[] }>(`${ML_API_BASE}/users/${mlUserId}/items/search`, {
    headers,
    params: { seller_sku: sku, orders: "start_time_desc", limit: 5 },
  });
  for (const id of data.results ?? []) {
    const { data: item } = await axios.get<{ id: string; date_created?: string; family_name?: string | null; title?: string }>(
      `${ML_API_BASE}/items/${id}`,
      { headers, params: { attributes: "id,date_created,family_name,title" } }
    );
    if (!item.date_created || new Date(item.date_created).getTime() < desde.getTime()) continue;
    if (alvo.familyName ? item.family_name === alvo.familyName : item.title === alvo.title) return item.id;
  }
  return null;
}

// Por padrão, o axios só dá "Request failed with status code 400" — sem o
// motivo de verdade que o Mercado Livre manda no corpo da resposta (ex.:
// atributo obrigatório faltando, categoria não aceita o tipo de anúncio,
// etc.). Essa função extrai esse detalhe pra virar uma mensagem útil.
function mensagemErroMl(err: unknown, contexto: string): Error {
  if (axios.isAxiosError(err)) {
    const corpo = err.response?.data as { cause?: MlErrorCause[] } | string | undefined;

    // Corpo em HTML = página de erro do servidor/proxy do Mercado Livre
    // ("tengine"), não a API respondendo. Despejar esse HTML inteiro na tela
    // não ajuda ninguém — vira uma frase que diz o que de fato aconteceu.
    if (typeof corpo === "string" && corpo.toLowerCase().includes("<html")) {
      return new Error(
        `${contexto}: o servidor do Mercado Livre recusou a chamada (HTTP ${err.response?.status ?? "?"}) ` +
          `sem detalhe de API — costuma ser bloqueio temporário do lado deles, não um problema do anúncio.`
      );
    }

    if (corpo && typeof corpo === "object") {
      return new ErroMercadoLivre(`${contexto}: ${JSON.stringify(corpo)}`, corpo.cause ?? [], err.response?.status);
    }
  }
  return new Error(`${contexto}: ${err instanceof Error ? err.message : "erro desconhecido"}`);
}

// Categoria migrada pro modelo User Product: a API recusa o array
// `variations` clássico e exige que cada variação vire um item/anúncio
// independente, ligado aos demais pelo mesmo `family_name`. Já vimos dois
// cause_id diferentes reportarem essa mesma causa raiz: 369 (sem family_name
// no corpo) e 374 (variations inválido junto com family_name) — por isso
// também checa a mensagem, caso apareça outro cause_id novo no futuro.
const CAUSE_IDS_USER_PRODUCT = new Set([369, 374]);

export function requerModeloUserProduct(err: unknown): boolean {
  if (!(err instanceof ErroMercadoLivre)) return false;
  return err.causas.some(
    (c) =>
      (c.cause_id !== undefined && CAUSE_IDS_USER_PRODUCT.has(c.cause_id)) ||
      c.message?.toLowerCase().includes("family_name") ||
      c.message?.toLowerCase().includes("family name")
  );
}

// Algumas categorias recusam reaproveitar o GTIN do anúncio original (código
// já usado em outra categoria/anúncio, ou um GTIN inventado/errado que já
// estava cadastrado no anúncio de origem) — mas outras categorias EXIGEM o
// GTIN, então não dá pra simplesmente nunca enviar. A estratégia é: tentar
// com o GTIN normal e, só se vier esse erro específico, tentar de novo sem
// o atributo. O Mercado Livre usa DOIS codes diferentes pra isso — achado ao
// vivo (família de 9 anúncios: 8 falharam com "product_identifier.
// invalid_format", cause_id 7711, código não reconhecido aqui — só o outro
// tratava esse caso, então a família inteira falhava em vez de cair no
// fallback de tentar sem o GTIN).
const CODES_GTIN_INVALIDO = new Set(["item.attribute.invalid_product_identifier", "item.attribute.product_identifier.invalid_format"]);

export function requerRemoverGtin(err: unknown): boolean {
  if (!(err instanceof ErroMercadoLivre)) return false;
  return err.causas.some((c) => (c.code && CODES_GTIN_INVALIDO.has(c.code)) || c.cause_id === 7711);
}

// Contas cadastradas como "Marca" (loja oficial) no Mercado Livre passam a
// exigir official_store_id em QUALQUER anúncio novo — achado real: a CASG,
// clonando um anúncio dela pra ela mesma, recebeu esse erro mesmo sem nunca
// ter mandado esse campo (não é algo específico de cruzar lojas diferentes).
export function officialStoreIdInvalido(err: unknown): boolean {
  if (!(err instanceof ErroMercadoLivre)) return false;
  return err.causas.some((c) => c.code === "item.official_store_id.invalid");
}

// O valor é fixo por CONTA (não por anúncio) — não existe endpoint dedicado
// pra consultar isso direto, então descobre pegando de qualquer anúncio
// ativo já existente da loja de destino.
export async function obterOfficialStoreIdDaLoja(lojaId: number): Promise<string | number | null> {
  const loja = (await listLojas()).find((l) => l.id === lojaId);
  if (!loja?.ml_user_id) return null;

  const accessToken = await getValidAccessToken(lojaId);
  const { data } = await axios.get<{ results: string[] }>(`${ML_API_BASE}/users/${loja.ml_user_id}/items/search`, {
    headers: { Authorization: `Bearer ${accessToken}` },
    params: { status: "active", limit: 1 },
  });
  const itemId = data.results[0];
  if (!itemId) return null;

  const item = await getItemFullComToken(lojaId, itemId);
  return item.official_store_id ?? null;
}

// Anúncios antigos podem não ter atributos que categorias exigem hoje em dia
// (ex.: declaração de inflamabilidade, cubagem, GTIN). O Mercado Livre usa
// mais de um código pra essa mesma ideia — "missing_required" (obrigatório
// direto), "missing_conditional_required" (obrigatório dependendo de outra
// coisa, ex.: GTIN só é obrigatório se não tiver Marca+Modelo) e
// "business_conditional" (obrigatório por causa de outro campo já
// preenchido, ex.: UNITS_PER_PACK quando "Formato de venda" = Unidade) —
// por isso aceita os três.
const CODES_ATRIBUTO_FALTANDO = new Set([
  "item.attributes.missing_required",
  "item.attribute.missing_conditional_required",
  "create.item.attribute.business_conditional",
]);

export function atributoObrigatorioFaltando(err: unknown, attributeId: string): boolean {
  if (!(err instanceof ErroMercadoLivre)) return false;
  return err.causas.some((c) => c.code && CODES_ATRIBUTO_FALTANDO.has(c.code) && c.message?.includes(`[${attributeId}]`));
}

// Ids de TODOS os atributos que o erro aponta como obrigatórios e faltando
// (ex.: "The attributes [PAINT_TYPE] are required for category..." — pode
// vir mais de um id dentro dos colchetes, separados por vírgula). Ignora
// causas type=warning, que não derrubam a criação.
export function atributosObrigatoriosFaltando(err: unknown): string[] {
  if (!(err instanceof ErroMercadoLivre)) return [];
  const ids = new Set<string>();
  for (const causa of err.causas) {
    if (causa.type === "warning") continue;
    if (!causa.code || !CODES_ATRIBUTO_FALTANDO.has(causa.code)) continue;
    const colchetes = causa.message?.match(/\[([^\]]+)\]/);
    if (!colchetes) continue;
    for (const bruto of colchetes[1].split(",")) {
      const id = bruto.trim();
      if (/^[A-Z0-9_]+$/.test(id)) ids.add(id);
    }
  }
  return [...ids];
}

// Erro citando o atributo mas com um code diferente de "está faltando" —
// ou seja, a categoria de destino não aceita esse atributo (ex.: cubagem
// que enviamos por padrão, mas essa categoria específica rejeita).
export function atributoRejeitado(err: unknown, attributeId: string): boolean {
  if (!(err instanceof ErroMercadoLivre)) return false;
  return err.causas.some(
    (c) => c.message?.includes(`[${attributeId}]`) && !(c.code && CODES_ATRIBUTO_FALTANDO.has(c.code))
  );
}

// A categoria de destino aceita o atributo, mas não aceita o VALOR que
// mandamos (ex.: "Attribute [BASE_TYPE] is not valid, item values
// [(45947933:Manta Liquida)]"). Acontece porque o value_id é da tabela de
// valores da categoria do anúncio original — outra categoria/produto pode
// ter o mesmo valor com outro id, ou não ter esse valor. Devolve os ids
// dos atributos citados, pra quem chamar decidir o que fazer.
const CODE_VALOR_INVALIDO = "invalid.item.attribute.values";

export function atributosComValorInvalido(err: unknown): string[] {
  if (!(err instanceof ErroMercadoLivre)) return [];
  const ids: string[] = [];
  for (const causa of err.causas) {
    if (causa.type === "warning") continue;
    if (causa.code !== CODE_VALOR_INVALIDO) continue;
    const encontrado = causa.message?.match(/Attribute \[([A-Za-z0-9_]+)\]/);
    if (encontrado) ids.push(encontrado[1]);
  }
  return ids;
}

export interface MlAttribute {
  id: string;
  name?: string;
  value_id?: string | null;
  value_name?: string | null;
  // Atributo multivalorado (ex.: PRODUCT_FEATURES) guarda o valor aqui, em
  // vez de value_id/value_name — na criação o formato aceito é a lista de
  // {id, name}.
  values?: Array<{ id?: string | null; name?: string | null }>;
}

export interface MlVariation {
  id: number;
  price: number;
  available_quantity: number;
  sold_quantity?: number;
  attribute_combinations: MlAttribute[];
  picture_ids?: string[];
  // O SKU que aparece na tela do Mercado Livre ("Código de identificação")
  // é o atributo SELLER_SKU DESSA variação, dentro de "attributes" — que a
  // leitura só devolve com o parâmetro include_attributes=all (ver
  // getItemFullComToken). O seller_custom_field é um campo interno legado,
  // sem relação com o SKU da tela (confirmado na documentação).
  attributes?: MlAttribute[];
  seller_custom_field?: string | null;
}

export interface MlPicture {
  id: string;
  url: string;
  secure_url: string;
}

export interface MlItemFull {
  id: string;
  title: string;
  category_id: string;
  price: number;
  // Preço cheio, quando o anúncio está em promoção (aí "price" é o promocional).
  original_price?: number | null;
  currency_id: string;
  available_quantity: number;
  condition: string;
  listing_type_id: string;
  buying_mode: string;
  pictures: MlPicture[];
  attributes: MlAttribute[];
  variations: MlVariation[];
  // Presente quando a conta é cadastrada como "Marca" (loja oficial) no
  // Mercado Livre — nesse caso, TODO anúncio novo exige esse valor (ver
  // officialStoreIdInvalido/obterOfficialStoreIdDaLoja).
  official_store_id?: string | number | null;
  // SKU do item — código que o resto do sistema usa como referência real de
  // produto (Financeiro/Produtos/Precificação). Separado dos atributos
  // (existe também um atributo SELLER_SKU em algumas categorias, mas esse
  // campo dedicado é o canônico).
  seller_custom_field?: string | null;
  family_name?: string;
  // "active", "under_review", "paused", "closed"... Anúncio recém-criado
  // leva alguns segundos pra sair de "under_review".
  status?: string;
  // Presentes quando o anúncio já é do modelo User Product — cada "cor" é um
  // item/anúncio separado, todos com o mesmo family_id.
  family_id?: number;
  user_product_id?: string;
  // Presentes quando o anúncio compete no "buy box" de um produto de
  // catálogo — catalog_product_id é o mesmo id que aparece na URL pública
  // (mercadolivre.com.br/.../p/MLB...). Usado pra clonar mantendo o vínculo
  // de catálogo em vez de criar um anúncio solto (ver clonarAnuncioService.ts).
  catalog_listing?: boolean;
  catalog_product_id?: string | null;
  shipping: {
    mode: string;
    local_pick_up: boolean;
    free_shipping: boolean;
    tags?: string[];
  };
  site_id: string;
  permalink: string;
}

async function resolveRedirect(url: string): Promise<string> {
  try {
    const { request } = await axios.get(url, { maxRedirects: 5 });
    return request?.res?.responseUrl ?? url;
  } catch {
    return url;
  }
}

export type IdentificadorAnuncio = { tipo: "item"; id: string } | { tipo: "user_product"; id: string };

// Extrai só da parte "de caminho" da URL (antes de ?/#) — links de recomendação
// do próprio Mercado Livre costumam levar parâmetros de rastreamento
// (ex.: "wid=MLB...") que também batem com o padrão de um MLB e confundiam
// a extração antiga, pegando o item errado.
function extrairDoCaminho(url: string): IdentificadorAnuncio | null {
  const caminho = url.split(/[?#]/)[0];
  const userProduct = caminho.match(/MLBU(\d+)/i);
  if (userProduct) return { tipo: "user_product", id: `MLBU${userProduct[1]}` };

  const item = caminho.match(/MLB-?(\d+)/i);
  if (item) return { tipo: "item", id: `MLB${item[1]}` };

  return null;
}

export async function extrairItemIdDaUrl(url: string): Promise<IdentificadorAnuncio> {
  const direto = extrairDoCaminho(url);
  if (direto) return direto;

  const final = await resolveRedirect(url);
  const resolvido = extrairDoCaminho(final);
  if (!resolvido) {
    throw new Error("Não foi possível identificar o código do anúncio (MLB) nessa URL.");
  }
  return resolvido;
}

export interface LinkDeCatalogo {
  // código da PÁGINA de catálogo (o que vem depois de "/p/")
  produtoId: string;
  // anúncio que a página estava mostrando, quando o link diz
  itemIdNoLink: string | null;
}

function lerLinkDeCatalogo(url: string): LinkDeCatalogo | null {
  const caminho = url.split(/[?#]/)[0];
  const produto = caminho.match(/\/p\/(MLB\d+)/i);
  if (!produto) return null;

  let resto = url.slice(caminho.length);
  try {
    resto = decodeURIComponent(resto);
  } catch {
    // parâmetro mal formado: procura no texto cru mesmo
  }
  // "pdp_filters=item_id:MLB..." é o anúncio que a página foi aberta mostrando;
  // "wid=MLB..." é o anúncio do cartão clicado na busca.
  const item = resto.match(/item_id[:=](MLB\d+)/i) ?? resto.match(/[?&#]wid=(MLB\d+)/i);
  return { produtoId: produto[1].toUpperCase(), itemIdNoLink: item ? item[1].toUpperCase() : null };
}

// Link de página de catálogo ("mercadolivre.com.br/<nome>/p/MLB123"): o código
// do caminho é o da PÁGINA, dividida por todos os vendedores, e não o de um
// anúncio — por isso extrairItemIdDaUrl não serve pra ele (devolveria o código
// da página como se fosse anúncio, e nenhuma loja é dona dele). Devolve null
// quando o link não é de catálogo.
export async function extrairCatalogoDaUrl(url: string): Promise<LinkDeCatalogo | null> {
  const direto = lerLinkDeCatalogo(url);
  if (direto) return direto;
  if (extrairDoCaminho(url)) return null;
  return lerLinkDeCatalogo(await resolveRedirect(url));
}

// Resolve um user_product_id (link "/up/MLBU...") pro item_id de fato — só
// funciona com o token da conta dona do produto (mesma regra dos itens).
export async function resolverItemIdPorUserProduct(
  lojaId: number,
  mlUserId: number,
  userProductId: string
): Promise<string | null> {
  const accessToken = await getValidAccessToken(lojaId);
  const headers = { Authorization: `Bearer ${accessToken}` };
  let ids: string[];
  try {
    const { data } = await axios.get<{ results: string[] }>(`${ML_API_BASE}/users/${mlUserId}/items/search`, {
      headers,
      params: { user_product_id: userProductId },
    });
    ids = data.results ?? [];
  } catch {
    return null;
  }
  if (ids.length <= 1) return ids[0] ?? null;

  // O mesmo produto pode ter mais de um anúncio, e a busca devolve os
  // encerrados junto, sem ordem garantida. Achado ao vivo (Hangar, 12/2026):
  // a cor Camurça tinha um anúncio ativo e um encerrado antigo com outra
  // "Linha" na ficha; o clone copiava o encerrado e o Mercado Livre punha essa
  // cor numa família separada das outras. Vale o ativo; sem ativo, o pausado;
  // encerrado só quando não existe outro.
  const peso = (status: string | undefined): number =>
    status === "active" ? 0 : status === "paused" ? 1 : status === "closed" ? 3 : 2;
  const comStatus = await Promise.all(
    ids.map(async (id) => {
      try {
        const { data } = await axios.get<{ status?: string }>(`${ML_API_BASE}/items/${id}`, {
          headers,
          params: { attributes: "id,status" },
        });
        return { id, peso: peso(data.status) };
      } catch {
        return { id, peso: 2 };
      }
    })
  );
  // sort é estável: no empate fica a ordem que a busca devolveu.
  comStatus.sort((a, b) => a.peso - b.peso);
  return comStatus[0].id;
}

// Lista todas as "cores" (user_product_ids) de uma família do modelo User Product.
export async function listarFamiliaUserProducts(
  lojaId: number,
  siteId: string,
  familyId: number
): Promise<string[]> {
  const accessToken = await getValidAccessToken(lojaId);
  const { data } = await axios.get<{ user_products_ids: string[] }>(
    `${ML_API_BASE}/sites/${siteId}/user-products-families/${familyId}`,
    { headers: { Authorization: `Bearer ${accessToken}` } }
  );
  return data.user_products_ids;
}

// A API do Mercado Livre só deixa ler os detalhes completos de um anúncio (/items/{id})
// com o token da PRÓPRIA conta dona do anúncio — sem token dá PolicyAgent 403, e com o
// token de outra conta (mesmo sendo outra das nossas 4 lojas) dá access_denied 403.
// Por isso o clone só funciona para anúncios que pertencem a uma das 4 lojas cadastradas.

export async function getItemFullComToken(lojaId: number, itemId: string): Promise<MlItemFull> {
  const accessToken = await getValidAccessToken(lojaId);
  // include_attributes=all: sem ele, a leitura NÃO devolve os atributos das
  // variações (onde mora o SELLER_SKU de cada cor/tamanho — o "Código de
  // identificação" da tela). Só acrescenta dados; não muda o resto.
  const { data } = await axios.get<MlItemFull>(`${ML_API_BASE}/items/${itemId}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
    params: { include_attributes: "all" },
  });
  return data;
}

// Família e ficha de um anúncio, pra conferir se as cores de um clone ficaram
// juntas. O family_id tem 16 dígitos e o JavaScript arredondaria: a resposta
// é lida crua e o número vira texto antes do JSON.parse.
export async function lerFamiliaEFicha(
  lojaId: number,
  itemId: string
): Promise<{ familiaId: string | null; attributes: MlAttribute[] }> {
  const accessToken = await getValidAccessToken(lojaId);
  const { data } = await axios.get<string>(`${ML_API_BASE}/items/${itemId}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
    params: { attributes: "id,family_id,attributes" },
    transformResponse: (r) => r,
  });
  const item = JSON.parse(String(data).replace(/"family_id"\s*:\s*(\d+)/g, '"family_id":"$1"')) as {
    family_id?: string | null;
    attributes?: MlAttribute[];
  };
  return { familiaId: item.family_id ?? null, attributes: item.attributes ?? [] };
}

// Troca campos da ficha de um anúncio. O PUT de "attributes" mescla por id:
// os campos que não forem enviados ficam como estão.
export async function atualizarFichaDoItem(lojaId: number, itemId: string, attributes: MlAttribute[]): Promise<void> {
  const accessToken = await getValidAccessToken(lojaId);
  try {
    await axios.put(
      `${ML_API_BASE}/items/${itemId}`,
      { attributes },
      { headers: { Authorization: `Bearer ${accessToken}` } }
    );
  } catch (err) {
    throw mensagemErroMl(err, "Não consegui alterar a ficha do anúncio");
  }
}

export async function getItemDescriptionComToken(lojaId: number, itemId: string): Promise<string> {
  try {
    const accessToken = await getValidAccessToken(lojaId);
    const { data } = await axios.get<{ plain_text: string }>(`${ML_API_BASE}/items/${itemId}/description`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    return data.plain_text ?? "";
  } catch {
    return "";
  }
}

// Categoria é informação pública, não precisa de token.
export async function getCategoryName(categoryId: string): Promise<string> {
  try {
    const { data } = await axios.get<{ name: string }>(`${ML_API_BASE}/categories/${categoryId}`);
    return data.name;
  } catch {
    return categoryId;
  }
}

export interface MlCategoryAttribute {
  id: string;
  name: string;
  // "string" = texto livre (a lista "values" é só sugestão; qualquer
  // value_name é aceito). "list"/"boolean" etc. = valor fechado da lista.
  value_type?: string;
  values?: Array<{ id: string; name: string }>;
  // Papel do campo na formação da família (modelo em que cada cor é um
  // anúncio): "PARENT_PK" precisa ter o mesmo valor em todas as cores pra
  // elas ficarem juntas; "CHILD_PK" (cor, peso...) pode variar.
  hierarchy?: string;
  tags?: Record<string, unknown>;
}

const cacheAtributosCategoria = new Map<string, MlCategoryAttribute[]>();

// Definição dos atributos de uma categoria (nome de exibição e valores
// aceitos de cada campo) — endpoint público. Cacheado em memória: um clone
// em lote consulta a mesma categoria várias vezes seguidas.
export async function getAtributosDaCategoria(categoryId: string): Promise<MlCategoryAttribute[]> {
  const emCache = cacheAtributosCategoria.get(categoryId);
  if (emCache) return emCache;
  const { data } = await axios.get<MlCategoryAttribute[]>(`${ML_API_BASE}/categories/${categoryId}/attributes`);
  cacheAtributosCategoria.set(categoryId, data);
  return data;
}

export interface NovoItemPayload {
  // No modelo User Product (quando family_name é usado), o título é gerado
  // automaticamente pelo Mercado Livre a partir do family_name + atributos —
  // enviar "title" junto dá erro "The fields [title] are invalid". Mesma
  // regra vale pra anúncio de catálogo (catalog_listing): o título vem do
  // produto de catálogo, não do vendedor.
  title?: string;
  // Vincula o anúncio novo ao mesmo produto de catálogo do original — ele
  // passa a competir no buy box em vez de ser um anúncio solto.
  catalog_listing?: boolean;
  catalog_product_id?: string;
  category_id: string;
  price: number;
  currency_id: string;
  available_quantity: number;
  buying_mode: string;
  condition: string;
  listing_type_id: string;
  // "source" = endereço da imagem (o Mercado Livre baixa de lá); "id" = foto
  // que já foi enviada pra conta por enviarFoto.
  pictures: Array<{ source: string } | { id: string }>;
  attributes: MlAttribute[];
  seller_custom_field?: string | null;
  family_name?: string;
  // Só enviado quando a loja de destino exige (ver officialStoreIdInvalido).
  official_store_id?: string | number | null;
  variations?: Array<{
    attribute_combinations: MlAttribute[];
    price: number;
    available_quantity: number;
    // SELLER_SKU da variação vai aqui dentro (é o SKU real da tela);
    // seller_custom_field é só o campo interno legado.
    attributes?: MlAttribute[];
    seller_custom_field?: string | null;
  }>;
  shipping: {
    mode: string;
    local_pick_up: boolean;
    free_shipping: boolean;
  };
}

export async function createItem(lojaId: number, payload: NovoItemPayload): Promise<MlItemFull> {
  const accessToken = await getValidAccessToken(lojaId);
  try {
    const { data } = await axios.post<MlItemFull>(`${ML_API_BASE}/items`, payload, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    return data;
  } catch (err) {
    throw mensagemErroMl(err, "Falha ao criar o anúncio no Mercado Livre");
  }
}

interface MlFotoEnviada {
  id: string;
  variations?: Array<{ size?: string; url?: string; secure_url?: string }>;
}

// Guarda uma foto do computador na conta da loja, sem ligar a anúncio nenhum
// (ela só aparece pra alguém quando um anúncio passa a usá-la). Devolve o id
// e o endereço da maior versão que o Mercado Livre gerou.
export async function enviarFoto(
  lojaId: number,
  arquivo: { buffer: Buffer; mimetype: string; nome: string }
): Promise<{ id: string; url: string }> {
  const accessToken = await getValidAccessToken(lojaId);
  const corpo = new FormData();
  corpo.append("file", new Blob([new Uint8Array(arquivo.buffer)], { type: arquivo.mimetype }), arquivo.nome);

  let data: MlFotoEnviada;
  try {
    ({ data } = await axios.post<MlFotoEnviada>(`${ML_API_BASE}/pictures/items/upload`, corpo, {
      headers: { Authorization: `Bearer ${accessToken}` },
      maxBodyLength: Infinity,
      maxContentLength: Infinity,
    }));
  } catch (err) {
    const corpoErro = axios.isAxiosError(err) ? (err.response?.data as { message?: unknown } | undefined) : undefined;
    if (corpoErro && typeof corpoErro === "object" && typeof corpoErro.message === "string") {
      throw new Error(`O Mercado Livre recusou a foto: ${corpoErro.message}`);
    }
    throw mensagemErroMl(err, "O Mercado Livre recusou a foto");
  }

  const area = (tamanho?: string): number => {
    const [largura, altura] = (tamanho ?? "").split("x").map(Number);
    return Number.isFinite(largura) && Number.isFinite(altura) ? largura * altura : 0;
  };
  const maior = [...(data.variations ?? [])].sort((a, b) => area(b.size) - area(a.size))[0];
  const url = maior?.secure_url ?? maior?.url?.replace(/^http:/, "https:");
  if (!data.id || !url) {
    throw new Error("O Mercado Livre recebeu a foto, mas não devolveu o endereço dela. Tente enviar de novo.");
  }
  return { id: data.id, url };
}

export async function setItemDescription(lojaId: number, itemId: string, plainText: string): Promise<void> {
  if (!plainText.trim()) return;
  const accessToken = await getValidAccessToken(lojaId);
  try {
    await axios.post(
      `${ML_API_BASE}/items/${itemId}/description`,
      { plain_text: plainText },
      { headers: { Authorization: `Bearer ${accessToken}` } }
    );
  } catch (err) {
    throw mensagemErroMl(err, "Anúncio criado, mas falhou ao salvar a descrição");
  }
}

// Troca a descrição de um anúncio que já existe. O POST acima só serve pra
// anúncio que ainda não tem descrição; pra trocar, o Mercado Livre usa PUT.
export async function trocarDescricaoDoItem(lojaId: number, itemId: string, plainText: string): Promise<void> {
  const accessToken = await getValidAccessToken(lojaId);
  try {
    await axios.put(
      `${ML_API_BASE}/items/${itemId}/description`,
      { plain_text: plainText },
      { headers: { Authorization: `Bearer ${accessToken}` }, params: { api_version: 2 } }
    );
  } catch (err) {
    throw mensagemErroMl(err, "O Mercado Livre não aceitou a descrição nova");
  }
}

// Troca o título. Em anúncio de família (cada cor é um MLB) o título é
// gerado do family_name, então é esse campo que vai; nos outros vai o title.
export async function trocarTituloDoItem(lojaId: number, itemId: string, titulo: string, familia: boolean): Promise<void> {
  const accessToken = await getValidAccessToken(lojaId);
  try {
    await axios.put(
      `${ML_API_BASE}/items/${itemId}`,
      familia ? { family_name: titulo } : { title: titulo },
      { headers: { Authorization: `Bearer ${accessToken}` } }
    );
  } catch (err) {
    throw mensagemErroMl(err, "O Mercado Livre não aceitou o título novo");
  }
}

// Existiu aqui a ativação de "Envios Flex" pro clone (ativarEnviosFlex). Foi
// tirada em 12/2026 por decisão do dono: o servidor da frente do Mercado
// Livre barrava essa chamada como robô, e pra passar ela se identificava
// como navegador — o único ponto do sistema que contornava um filtro deles.
// O clone agora sai sem mexer em flex; quem quiser ativa pelo painel do
// Mercado Livre (a conta costuma ligar sozinha nos anúncios elegíveis).

// Muda o preço de venda do anúncio — usado só pelo robô do Repricing
// (repricingService.ts), que valida o preço mínimo antes de chamar. O ML
// atualiza só o campo enviado. Anúncio com a automatização de preços nativa
// do ML ligada recusa com item.price.not_modifiable.
export async function atualizarPrecoItem(lojaId: number, itemId: string, novoPreco: number): Promise<void> {
  const accessToken = await getValidAccessToken(lojaId);
  try {
    await axios.put(
      `${ML_API_BASE}/items/${itemId}`,
      { price: novoPreco },
      { headers: { Authorization: `Bearer ${accessToken}` } }
    );
  } catch (err) {
    throw mensagemErroMl(err, "Falha ao atualizar o preço do anúncio");
  }
}

// Cria o "Desconto por porcentagem" do vendedor (PRICE_DISCOUNT) com o preço
// final em R$. É o mesmo desconto da tela "Criar Desconto por porcentagem" do
// Mercado Livre, que pelo painel deles pede reconhecimento facial a cada
// tantas edições; pela API não pede. Datas no formato local sem fuso.
export async function criarDescontoDoVendedor(
  lojaId: number,
  itemId: string,
  precoFinal: number,
  inicio: string,
  fim: string
): Promise<void> {
  const accessToken = await getValidAccessToken(lojaId);
  try {
    await axios.post(
      `${ML_API_BASE}/seller-promotions/items/${itemId}`,
      { promotion_type: "PRICE_DISCOUNT", deal_price: precoFinal, start_date: inicio, finish_date: fim },
      { headers: { Authorization: `Bearer ${accessToken}` }, params: { app_version: "v2" } }
    );
  } catch (err) {
    throw mensagemErroMl(err, "O Mercado Livre não aceitou a promoção");
  }
}

// Tira o "Desconto por porcentagem" (PRICE_DISCOUNT) do anúncio; o preço
// volta ao cheio. Não mexe em campanhas (SELLER_CAMPAIGN, OFERTA NATAL...).
export async function tirarDescontoDoVendedor(lojaId: number, itemId: string): Promise<void> {
  const accessToken = await getValidAccessToken(lojaId);
  try {
    await axios.delete(`${ML_API_BASE}/seller-promotions/items/${itemId}`, {
      headers: { Authorization: `Bearer ${accessToken}` },
      params: { promotion_type: "PRICE_DISCOUNT", app_version: "v2" },
    });
  } catch (err) {
    throw mensagemErroMl(err, "O Mercado Livre não tirou o desconto");
  }
}

// Grava o SKU do item. O que vale pra tela e pras buscas é o ATRIBUTO
// SELLER_SKU ("só a informação carregada no atributo SELLER_SKU é levada em
// conta", segundo a documentação) — o seller_custom_field vai junto só por
// compatibilidade com integrações antigas. O PUT de "attributes" atualiza
// por id (não apaga os demais atributos).
export async function definirSkuDoItem(
  lojaId: number,
  itemId: string,
  sku: string,
  contexto = "Anúncio criado, mas falhou ao gravar o SKU"
): Promise<void> {
  const accessToken = await getValidAccessToken(lojaId);
  try {
    await axios.put(
      `${ML_API_BASE}/items/${itemId}`,
      { seller_custom_field: sku, attributes: [{ id: "SELLER_SKU", value_name: sku }] },
      { headers: { Authorization: `Bearer ${accessToken}` } }
    );
  } catch (err) {
    throw mensagemErroMl(err, contexto);
  }
}

// Em anúncio com variações, o SKU da tela ("Código de identificação") é o
// atributo SELLER_SKU de CADA variação. ATENÇÃO: o PUT de "variations"
// APAGA as variações que não forem enviadas — por isso essa função recebe
// TODAS as variações do anúncio, mesmo as sem SKU (que vão só com o id,
// pra sobreviverem intactas).
export async function definirSkusDasVariacoes(
  lojaId: number,
  itemId: string,
  variacoes: Array<{ id: number; sku?: string }>,
  contexto = "Anúncio criado, mas falhou ao gravar o SKU das variações"
): Promise<void> {
  const accessToken = await getValidAccessToken(lojaId);
  try {
    await axios.put(
      `${ML_API_BASE}/items/${itemId}`,
      {
        variations: variacoes.map((v) =>
          v.sku
            ? { id: v.id, seller_custom_field: v.sku, attributes: [{ id: "SELLER_SKU", value_name: v.sku }] }
            : { id: v.id }
        ),
      },
      { headers: { Authorization: `Bearer ${accessToken}` } }
    );
  } catch (err) {
    throw mensagemErroMl(err, contexto);
  }
}

// Põe uma variação nova num anúncio que já tem variações (aba SKU do Editar
// anúncio, "Adicionar cor"). As que existem vão só com o id e ficam intactas:
// o Mercado Livre apaga a variação que não é enviada.
export async function adicionarVariacaoNoItem(
  lojaId: number,
  itemId: string,
  existentes: number[],
  nova: {
    attribute_combinations: { id: string; value_name: string }[];
    price: number;
    available_quantity: number;
    picture_ids: string[];
    attributes: { id: string; value_name: string }[];
  }
): Promise<void> {
  const accessToken = await getValidAccessToken(lojaId);
  try {
    await axios.put(
      `${ML_API_BASE}/items/${itemId}`,
      { variations: [...existentes.map((id) => ({ id })), nova] },
      { headers: { Authorization: `Bearer ${accessToken}` } }
    );
  } catch (err) {
    throw mensagemErroMl(err, "O Mercado Livre não aceitou a cor nova");
  }
}

// Lê o SKU de um item OU de uma variação (as duas formas têm o mesmo
// formato: atributos + campo legado). O atributo SELLER_SKU é o que vale
// (é o que aparece na tela e nas buscas); o seller_custom_field entra só
// como reserva pra anúncio antigo que ainda usa o campo legado.
export function extrairSkuDoItem(item: {
  seller_custom_field?: string | null;
  attributes?: MlAttribute[];
}): string | undefined {
  const atributo = item.attributes?.find((a) => a.id === "SELLER_SKU");
  return atributo?.value_name || item.seller_custom_field || undefined;
}

// Troca a lista de fotos de um anúncio que já existe (módulo Editor de fotos).
// "fotos" são ids de foto que o Mercado Livre já tem: as que o anúncio já
// usava e as enviadas por enviarFoto. A lista substitui a anterior, na ordem.
// Em anúncio com as variações dentro, "variacoes" precisa trazer TODAS, cada
// uma com as suas fotos: só vão o id e picture_ids, então preço, estoque e
// SKU de cada variação ficam como estão.
export async function substituirFotosDoItem(
  lojaId: number,
  itemId: string,
  fotos: string[],
  variacoes?: Array<{ id: number; picture_ids: string[] }>
): Promise<void> {
  const accessToken = await getValidAccessToken(lojaId);
  try {
    await axios.put(
      `${ML_API_BASE}/items/${itemId}`,
      { pictures: fotos.map((id) => ({ id })), ...(variacoes ? { variations: variacoes } : {}) },
      { headers: { Authorization: `Bearer ${accessToken}` } }
    );
  } catch (err) {
    throw mensagemErroMl(err, "O Mercado Livre não aceitou as fotos novas");
  }
}

export async function atualizarFotosDasVariacoes(
  lojaId: number,
  itemId: string,
  variacoes: Array<{ id: number; picture_ids: string[] }>
): Promise<void> {
  const accessToken = await getValidAccessToken(lojaId);
  try {
    await axios.put(
      `${ML_API_BASE}/items/${itemId}`,
      { variations: variacoes },
      { headers: { Authorization: `Bearer ${accessToken}` } }
    );
  } catch (err) {
    throw mensagemErroMl(err, "Anúncio criado, mas falhou ao vincular as fotos das variações");
  }
}
