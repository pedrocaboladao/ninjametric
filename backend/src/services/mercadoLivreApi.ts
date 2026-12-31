import axios from "axios";
import { getValidAccessToken } from "./tokenStore";

const ML_API_BASE = "https://api.mercadolibre.com";

export interface MlOrderItem {
  item: {
    id: string;
    title: string;
    // SKU como estava no anúncio NO MOMENTO DA VENDA — corrigir o SKU depois no
    // anúncio não muda isso nos pedidos antigos (ver financeiroService).
    seller_sku?: string;
    variation_id?: number | null;
  };
  quantity: number;
  unit_price: number;
  // Comissão do Mercado Livre — valor por unidade (confirmado empiricamente:
  // dois pedidos do mesmo produto/preço com quantidades diferentes vieram
  // com o mesmo sale_fee, ou seja, não é o total da linha já multiplicado).
  sale_fee?: number;
}

export interface MlOrder {
  id: number;
  date_created: string;
  status: string;
  total_amount: number;
  buyer?: { nickname?: string };
  order_items: MlOrderItem[];
  shipping?: { id: number };
}

interface MlOrderSearchResponse {
  results: MlOrder[];
  paging: { total: number; offset: number; limit: number };
}

export async function searchOrders(
  lojaId: number,
  sellerMlUserId: number,
  fromIso: string,
  toIso: string
): Promise<MlOrder[]> {
  const accessToken = await getValidAccessToken(lojaId);
  const orders: MlOrder[] = [];
  let offset = 0;
  const limit = 50;

  while (true) {
    const { data } = await axios.get<MlOrderSearchResponse>(`${ML_API_BASE}/orders/search`, {
      headers: { Authorization: `Bearer ${accessToken}` },
      params: {
        seller: sellerMlUserId,
        "order.date_created.from": fromIso,
        "order.date_created.to": toIso,
        sort: "date_desc",
        offset,
        limit,
      },
    });

    orders.push(...data.results);

    offset += limit;
    if (offset >= data.paging.total || data.results.length === 0) {
      break;
    }
  }

  return orders;
}

export type PromocaoStatus = "com_promocao" | "sem_promocao" | "anuncio_pausado" | "nao_verificado";

interface MlPromotionEntry {
  status: string;
}

// Consulta a Central de Promoções do ML para um anúncio. Requer a permissão
// de "Preços e promoções" habilitada no app e a conta reautorizada depois
// disso (mudar permissão não atualiza tokens já emitidos) — sem isso, a API
// responde 403 PA_UNAUTHORIZED_RESULT_FROM_POLICIES, e nesse caso tratamos
// como "não verificado" em vez de quebrar o restante do painel. Anúncios
// pausados/encerrados respondem 400 "Item status is not allowed (closed)" —
// distinguimos esse caso porque não é um problema de permissão nem falta de
// promoção, é só um anúncio que não está mais ativo pra ter promoção.
export async function getPromocaoStatus(lojaId: number, itemId: string): Promise<PromocaoStatus> {
  try {
    const accessToken = await getValidAccessToken(lojaId);
    const { data } = await axios.get<MlPromotionEntry[]>(
      `${ML_API_BASE}/seller-promotions/items/${itemId}`,
      { headers: { Authorization: `Bearer ${accessToken}` }, params: { app_version: "v2" } }
    );
    const emPromocao = data.some((p) => p.status === "started");
    return emPromocao ? "com_promocao" : "sem_promocao";
  } catch (err) {
    if (axios.isAxiosError(err) && err.response?.status === 400) {
      const mensagem = (err.response.data as { message?: string })?.message ?? "";
      if (mensagem.toLowerCase().includes("closed")) {
        return "anuncio_pausado";
      }
    }
    return "nao_verificado";
  }
}

export interface MlCampanhaVendedor {
  id: string;
  type: string;
  sub_type: string;
  status: string;
  start_date: string;
  finish_date: string;
  name: string;
}

// Cria uma campanha do vendedor (desconto por %, prazo máximo de 14 dias —
// regra do próprio Mercado Livre, não uma limitação nossa). dataInicio e
// dataFim vêm no formato "YYYY-MM-DD"; a API exige formato local sem fuso
// ("YYYY-MM-DDT00:00:00"), não ISO com "Z".
export async function criarCampanhaVendedor(
  lojaId: number,
  nome: string,
  dataInicio: string,
  dataFim: string
): Promise<MlCampanhaVendedor> {
  const accessToken = await getValidAccessToken(lojaId);
  const { data } = await axios.post<MlCampanhaVendedor>(
    `${ML_API_BASE}/seller-promotions/promotions`,
    {
      promotion_type: "SELLER_CAMPAIGN",
      name: nome,
      sub_type: "FLEXIBLE_PERCENTAGE",
      start_date: `${dataInicio}T00:00:00`,
      finish_date: `${dataFim}T00:00:00`,
    },
    { headers: { Authorization: `Bearer ${accessToken}` }, params: { app_version: "v2" } }
  );
  return data;
}

// Adiciona um item a uma promoção com o preço final já calculado (não manda
// percentual pra API — o Mercado Livre trabalha com preço final em R$ por
// item, ver deal_price). promotionType aceita qualquer tipo devolvido por
// consultarPromocoesDoItem (SELLER_CAMPAIGN, SMART, DEAL — não só campanha
// própria, ver promocoesOportunidadesService).
//
// offerId: só o tipo SMART tem/precisa disso (campo ref_id da resposta de
// consultarPromocoesDoItem) — descoberto ao vivo depois de um 400 real
// "Offer id is required" tentando aprovar sem mandar esse campo. Sem
// confirmação oficial se os outros tipos algum dia vão precisar também,
// então só manda quando vier preenchido.
export async function adicionarItemCampanha(
  lojaId: number,
  itemId: string,
  promotionId: string,
  promotionType: string,
  dealPrice: number,
  offerId?: string | null
): Promise<void> {
  const accessToken = await getValidAccessToken(lojaId);
  await axios.post(
    `${ML_API_BASE}/seller-promotions/items/${itemId}`,
    {
      promotion_id: promotionId,
      promotion_type: promotionType,
      deal_price: dealPrice,
      ...(offerId ? { offer_id: offerId } : {}),
    },
    { headers: { Authorization: `Bearer ${accessToken}` }, params: { app_version: "v2" } }
  );
}

// Sai de uma promoção (inverso de adicionarItemCampanha). Formato CONFIRMADO
// contra a doc oficial (via navegador — o fetch direto continua bloqueado
// por proteção anti-bot) na página "Campanha co-participação para PIX":
// DELETE /seller-promotions/items/{itemId}?promotion_type=X&promotion_id=Y
// &offer_id=Z&app_version=v2. offer_id vem obrigatório nesse exemplo (tipo
// BANK/PIX) — mandamos só quando vier preenchido (mesmo espírito de
// adicionarItemCampanha), já que tipos sem oferta fechada (LIGHTNING, DEAL,
// PRICE_DISCOUNT) não têm refId nenhum pra mandar. Repassa a mensagem crua
// do Mercado Livre no erro — se algum tipo precisar de algo a mais que isso,
// a mensagem real do ML aparece na tela em vez de um "Request failed" genérico.
export async function removerItemCampanha(
  lojaId: number,
  itemId: string,
  promotionId: string,
  promotionType: string,
  offerId?: string | null
): Promise<void> {
  const accessToken = await getValidAccessToken(lojaId);
  try {
    await axios.delete(`${ML_API_BASE}/seller-promotions/items/${itemId}`, {
      headers: { Authorization: `Bearer ${accessToken}` },
      params: {
        app_version: "v2",
        promotion_id: promotionId,
        promotion_type: promotionType,
        ...(offerId ? { offer_id: offerId } : {}),
      },
    });
  } catch (err) {
    if (axios.isAxiosError(err)) {
      const corpo = err.response?.data as
        | { message?: string; cause?: Array<{ code?: string; message?: string; description?: string }> }
        | undefined;
      const detalhes = [corpo?.message, ...(corpo?.cause ?? []).map((c) => c.message ?? c.description ?? c.code)]
        .filter(Boolean)
        .join(" | ");
      throw new Error(`Mercado Livre recusou sair da promoção (HTTP ${err.response?.status}${detalhes ? `: ${detalhes}` : ""}).`);
    }
    throw err;
  }
}

export async function obterDetalhesCampanha(lojaId: number, promotionId: string): Promise<MlCampanhaVendedor> {
  const accessToken = await getValidAccessToken(lojaId);
  const { data } = await axios.get<MlCampanhaVendedor>(
    `${ML_API_BASE}/seller-promotions/promotions/${promotionId}`,
    { headers: { Authorization: `Bearer ${accessToken}` }, params: { promotion_type: "SELLER_CAMPAIGN", app_version: "v2" } }
  );
  return data;
}

export interface MlItemCampanha {
  itemId: string;
  status: string;
  price: number;
  originalPrice: number;
}

// ---------------------------------------------------------------------------
// Central de Promoções: leitura e edição ao vivo das campanhas próprias.
// ---------------------------------------------------------------------------

export interface CampanhaPropriaMl {
  promotionId: string;
  nome: string;
  // "started" (rodando) ou "pending" (programada)
  status: string;
  inicio: string | null;
  fim: string | null;
}

export interface PromocaoDaContaMl {
  id?: string;
  type: string;
  status: string;
  name?: string;
  start_date?: string;
  finish_date?: string;
}

interface PaginaDePromocoesDaConta {
  results?: PromocaoDaContaMl[];
  paging?: { offset?: number; limit?: number; total?: number; searchAfter?: string };
}

const MAX_PAGINAS_DE_PROMOCOES = 40;

function chaveDaPromocao(p: PromocaoDaContaMl): string {
  return [p.type, p.id ?? "", p.name ?? "", p.start_date ?? "", p.status].join("|");
}

// Junta as páginas de promoções da conta. Função separada (e exportada) pra
// dar pra testar sem o Mercado Livre: `pedir` devolve uma página.
export async function juntarPaginasDePromocoes(
  pedir: (params: Record<string, unknown>) => Promise<PaginaDePromocoesDaConta>
): Promise<{ promocoes: PromocaoDaContaMl[]; total: number | null; completa: boolean }> {
  const promocoes: PromocaoDaContaMl[] = [];
  const vistas = new Set<string>();
  const guardar = (pagina: PaginaDePromocoesDaConta): number => {
    let novas = 0;
    for (const p of pagina.results ?? []) {
      const chave = chaveDaPromocao(p);
      if (vistas.has(chave)) continue;
      vistas.add(chave);
      promocoes.push(p);
      novas++;
    }
    return novas;
  };

  // A primeira página vai como sempre foi (sem limit), pra não mudar nada em
  // loja de poucas promoções.
  let pagina = await pedir({});
  let lidas = (pagina.results ?? []).length;
  guardar(pagina);
  let total = typeof pagina.paging?.total === "number" ? pagina.paging.total : null;

  for (let n = 1; n < MAX_PAGINAS_DE_PROMOCOES; n++) {
    if ((pagina.results ?? []).length === 0) break;
    if (total !== null && lidas >= total) break;
    // Dois jeitos de pedir a página seguinte (a resposta traz os dois: offset
    // e searchAfter). Qual deles esse caminho respeita não foi medido: tenta o
    // offset e, se não vier nada novo, o search_after.
    const limite = pagina.paging?.limit;
    const jeitos: Array<Record<string, unknown>> = [{ offset: lidas, ...(limite ? { limit: limite } : {}) }];
    if (pagina.paging?.searchAfter) jeitos.push({ search_after: pagina.paging.searchAfter, ...(limite ? { limit: limite } : {}) });
    let avancou = false;
    for (const params of jeitos) {
      let seguinte: PaginaDePromocoesDaConta;
      try {
        seguinte = await pedir(params);
      } catch {
        continue;
      }
      const novas = guardar(seguinte);
      if (novas === 0) continue;
      lidas += (seguinte.results ?? []).length;
      if (typeof seguinte.paging?.total === "number") total = seguinte.paging.total;
      pagina = seguinte;
      avancou = true;
      break;
    }
    if (!avancou) break;
  }
  return { promocoes, total, completa: total === null || lidas >= total };
}

// Todas as promoções da conta (campanha própria, DEAL, SMART...), de qualquer
// situação. O Mercado Livre devolve isso em páginas de 50 e, até 31/12/2026,
// o painel lia só a primeira: na Maringá Full, com dezenas de campanhas
// próprias pequenas, as que estavam no ar ficavam da segunda página em diante
// e a Central de Promoções abria como se a loja não tivesse campanha nenhuma
// (a campanha existia: aberta pelo código, vinha com os 294 anúncios).
export async function listarPromocoesDaConta(lojaId: number, mlUserId: number | string): Promise<PromocaoDaContaMl[]> {
  const accessToken = await getValidAccessToken(lojaId);
  const pedir = async (params: Record<string, unknown>): Promise<PaginaDePromocoesDaConta> => {
    for (let tentativa = 0; ; tentativa++) {
      try {
        const { data } = await axios.get<PaginaDePromocoesDaConta>(`${ML_API_BASE}/seller-promotions/users/${mlUserId}`, {
          headers: { Authorization: `Bearer ${accessToken}` },
          params: { app_version: "v2", ...params },
        });
        return data;
      } catch (err) {
        const status = axios.isAxiosError(err) ? err.response?.status : undefined;
        const passageiro = status === 409 || status === 429 || (status !== undefined && status >= 500) || (axios.isAxiosError(err) && !err.response);
        if (!passageiro || tentativa >= 3) throw err;
        await new Promise((r) => setTimeout(r, 1500 * (tentativa + 1)));
      }
    }
  };
  const { promocoes, total, completa } = await juntarPaginasDePromocoes(pedir);
  if (!completa) {
    console.warn(`Promoções da loja ${lojaId}: o Mercado Livre diz ${total} e só vieram ${promocoes.length}.`);
  }
  return promocoes;
}

// Conferência, só leitura: a resposta do Mercado Livre pra lista de promoções
// da conta, pedida de vários jeitos, resumida (quantas vieram, o paging e a
// contagem por tipo e situação). Existe pra descobrir como esse caminho pagina
// e filtra; a documentação recusa leitura automática.
export async function conferirListaDePromocoes(lojaId: number, mlUserId: number | string): Promise<unknown[]> {
  const accessToken = await getValidAccessToken(lojaId);
  const resumo = async (rotulo: string, params: Record<string, unknown>) => {
    try {
      const { data } = await axios.get<PaginaDePromocoesDaConta>(`${ML_API_BASE}/seller-promotions/users/${mlUserId}`, {
        headers: { Authorization: `Bearer ${accessToken}` },
        params: { app_version: "v2", ...params },
      });
      const resultados = data.results ?? [];
      const contagem: Record<string, number> = {};
      for (const p of resultados) contagem[`${p.type}|${p.status}`] = (contagem[`${p.type}|${p.status}`] ?? 0) + 1;
      return {
        rotulo,
        quantas: resultados.length,
        paging: data.paging ?? null,
        outrasChaves: Object.keys(data as object).filter((k) => k !== "results" && k !== "paging"),
        contagem,
        primeira: resultados[0] ? `${resultados[0].id ?? "sem id"} ${resultados[0].name ?? ""}` : null,
        ultima: resultados.length ? `${resultados[resultados.length - 1].id ?? "sem id"} ${resultados[resultados.length - 1].name ?? ""}` : null,
        exemplo: resultados[0] ?? null,
      };
    } catch (err) {
      const status = axios.isAxiosError(err) ? err.response?.status : undefined;
      const corpo = axios.isAxiosError(err) ? JSON.stringify(err.response?.data ?? null).slice(0, 300) : String(err);
      return { rotulo, erro: status ?? "sem resposta", corpo };
    }
  };
  const saida: unknown[] = [];
  const primeira = (await resumo("como o painel pede", {})) as { paging?: { searchAfter?: string } | null; quantas?: number };
  saida.push(primeira);
  const cursor = primeira.paging?.searchAfter;
  const n = primeira.quantas ?? 50;
  const jeitos: Array<[string, Record<string, unknown>]> = [
    ["offset", { offset: n }],
    ["offset + limit", { offset: n, limit: 50 }],
    ["limit 200", { limit: 200 }],
    ["promotion_type SELLER_CAMPAIGN", { promotion_type: "SELLER_CAMPAIGN" }],
    ["type SELLER_CAMPAIGN", { type: "SELLER_CAMPAIGN" }],
    ["status started", { status: "started" }],
    ["sem app_version", { app_version: undefined }],
  ];
  if (cursor) {
    jeitos.unshift(["search_after", { search_after: cursor }], ["searchAfter", { searchAfter: cursor }]);
  }
  for (const [rotulo, params] of jeitos) saida.push(await resumo(rotulo, params));
  return saida;
}

// Campanhas próprias (SELLER_CAMPAIGN) da loja que estão rodando ou programadas.
export async function listarCampanhasProprias(lojaId: number, mlUserId: number): Promise<CampanhaPropriaMl[]> {
  const promocoes = await listarPromocoesDaConta(lojaId, mlUserId);
  return promocoes
    .filter((p) => p.type === "SELLER_CAMPAIGN" && (p.status === "started" || p.status === "pending") && p.id)
    .map((p) => ({
      promotionId: p.id as string,
      nome: p.name ?? "Campanha própria",
      status: p.status,
      inicio: p.start_date ?? null,
      fim: p.finish_date ?? null,
    }));
}

export interface ItemNaCampanhaMl {
  itemId: string;
  // "started" (com o desconto no ar), "pending" (programado) ou "candidate"
  // (pode entrar, ainda não entrou)
  status: string;
  precoCheio: number | null;
  precoPromocional: number | null;
  // faixa de preço promocional que o Mercado Livre aceita (só vem em "candidate")
  precoMinimo: number | null;
  precoMaximo: number | null;
  precoSugerido: number | null;
}

interface RespostaItensDaCampanha {
  results?: Array<{
    id: string;
    status: string;
    price?: number;
    original_price?: number;
    min_discounted_price?: number;
    max_discounted_price?: number;
    suggested_discounted_price?: number;
  }>;
  paging?: { total?: number; searchAfter?: string };
}

// O Mercado Livre recusa essa leitura de vez em quando com 409 "internal
// capacity constraints" (visto ao vivo no meio da paginação): repete com
// espera crescente antes de desistir.
async function paginaDeItensDaCampanha(
  lojaId: number,
  promotionId: string,
  filtros: Record<string, string>
): Promise<RespostaItensDaCampanha> {
  const accessToken = await getValidAccessToken(lojaId);
  for (let tentativa = 0; ; tentativa++) {
    try {
      const { data } = await axios.get<RespostaItensDaCampanha>(
        `${ML_API_BASE}/seller-promotions/promotions/${promotionId}/items`,
        {
          headers: { Authorization: `Bearer ${accessToken}` },
          params: { promotion_type: "SELLER_CAMPAIGN", app_version: "v2", limit: 50, ...filtros },
        }
      );
      return data;
    } catch (err) {
      const status = axios.isAxiosError(err) ? err.response?.status : undefined;
      const passageiro = status === 409 || status === 429 || (status !== undefined && status >= 500) || (axios.isAxiosError(err) && !err.response);
      if (!passageiro || tentativa >= 5) throw err;
      await esperarMs(1500 * (tentativa + 1));
    }
  }
}

function paraItemNaCampanha(r: NonNullable<RespostaItensDaCampanha["results"]>[number]): ItemNaCampanhaMl {
  return {
    itemId: r.id,
    status: r.status,
    precoCheio: r.original_price ?? null,
    precoPromocional: r.status === "candidate" ? null : r.price ?? null,
    precoMinimo: r.min_discounted_price ?? null,
    precoMaximo: r.max_discounted_price ?? null,
    precoSugerido: r.suggested_discounted_price ?? null,
  };
}

// Anúncios que estão numa campanha própria, num status. Pagina por
// search_after — o offset desse recurso não funciona (ver o comentário logo
// abaixo sobre a obterItensDaCampanha antiga); com search_after e o filtro de
// status a lista vem completa (medido: 450 de 450 na Hangar, ~5s). O filtro
// status=candidate devolve lista vazia: pra saber se um anúncio PODE entrar,
// use consultarItemNaCampanha.
export async function listarItensDaCampanha(
  lojaId: number,
  promotionId: string,
  status: "started" | "pending"
): Promise<ItemNaCampanhaMl[]> {
  const vistos = new Map<string, ItemNaCampanhaMl>();
  let searchAfter: string | undefined;
  // 1.000 páginas de 50: a Palazzo Collors tinha 11.965 anúncios em promoção em 12/12/2026.
  for (let pagina = 0; pagina < 1000; pagina++) {
    const data = await paginaDeItensDaCampanha(lojaId, promotionId, {
      status,
      ...(searchAfter ? { search_after: searchAfter } : {}),
    });
    const resultados = data.results ?? [];
    for (const r of resultados) vistos.set(r.id, paraItemNaCampanha(r));
    searchAfter = data.paging?.searchAfter;
    if (!searchAfter || resultados.length === 0) break;
  }
  return Array.from(vistos.values());
}

// Situação de UM anúncio numa campanha própria: dentro (started/pending), pode
// entrar (candidate, com a faixa de preço aceita) ou null quando o Mercado
// Livre não lista o anúncio pra essa campanha (não elegível).
export async function consultarItemNaCampanha(
  lojaId: number,
  promotionId: string,
  itemId: string
): Promise<ItemNaCampanhaMl | null> {
  const data = await paginaDeItensDaCampanha(lojaId, promotionId, { item_id: itemId });
  const achado = (data.results ?? []).find((r) => r.id === itemId);
  return achado ? paraItemNaCampanha(achado) : null;
}

// Troca o preço promocional de um anúncio que já está na campanha (só em
// campanha FLEXIBLE_PERCENTAGE, que é o tipo das nossas). Só o preço vai no
// pedido.
export async function modificarItemCampanha(
  lojaId: number,
  itemId: string,
  promotionId: string,
  dealPrice: number
): Promise<void> {
  const accessToken = await getValidAccessToken(lojaId);
  await axios.put(
    `${ML_API_BASE}/seller-promotions/items/${itemId}`,
    { promotion_id: promotionId, promotion_type: "SELLER_CAMPAIGN", deal_price: dealPrice },
    { headers: { Authorization: `Bearer ${accessToken}` }, params: { app_version: "v2" } }
  );
}

// Anúncios ATIVOS da loja por texto do título ou por SKU, direto na busca do
// Mercado Livre (rápido; não varre a loja inteira). No máximo 100.
export async function buscarAnunciosAtivosDaLoja(
  lojaId: number,
  mlUserId: number,
  filtro: { texto?: string; sku?: string }
): Promise<string[]> {
  const accessToken = await getValidAccessToken(lojaId);
  const ids: string[] = [];
  for (let offset = 0; offset < 100; offset += 50) {
    const { data } = await axios.get<{ results: string[] }>(`${ML_API_BASE}/users/${mlUserId}/items/search`, {
      headers: { Authorization: `Bearer ${accessToken}` },
      params: {
        status: "active",
        limit: 50,
        offset,
        ...(filtro.sku ? { seller_sku: filtro.sku } : {}),
        ...(filtro.texto ? { q: filtro.texto } : {}),
      },
    });
    ids.push(...(data.results ?? []));
    if ((data.results ?? []).length < 50) break;
  }
  return Array.from(new Set(ids));
}

// Existiu aqui uma obterItensDaCampanha() que listava os itens de uma
// campanha pelo endpoint /seller-promotions/promotions/{id}/items — removida
// porque a paginação por offset dele é pouco confiável em campanha grande:
// pedir offset diferente devolvia essencialmente os mesmos ~50 itens
// embaralhados, travando a descoberta bem abaixo do total real (achado ao
// vivo: campanha com 229 itens no Mercado Livre, função só via 50). A lista
// de itens de uma campanha agora é montada em
// promocoesService.descobrirCampanhasNaLoja a partir do scan item-a-item
// (consultarPromocoesDoItem, que já roda pra achar a campanha) — mais
// confiável, e sem chamada extra por item.

// Só os anúncios ativos que estão em página de catálogo. Separado de
// listarItensAtivos porque a Discrepância precisa só destes (pra descobrir de
// qual loja é o anúncio quando o link colado é o da página de catálogo) e ler
// a loja inteira pra isso seria caro à toa.
//
// Até 13/12/2026 a busca ia por "offset", que o Mercado Livre corta em 1.000:
// loja com mais anúncios de catálogo do que isso vinha pela metade, calada.
// Nesse dia a Catedral foi de 221 pra 987 (entrada em massa nos catálogos) e
// ia passar do teto. O "scan" sem filtro não devolve anúncio de catálogo (ver
// listarItensAtivos), mas COM o filtro catalog_listing devolve: medido na
// Catedral, 987 de 987, todos de catálogo.
export async function listarItensDeCatalogoAtivos(
  lojaId: number,
  mlUserId: number,
  situacao: "active" | "paused" = "active"
): Promise<string[]> {
  const accessToken = await getValidAccessToken(lojaId);
  const itens = new Set<string>();
  let scrollId: string | undefined;
  // Trava de 300 páginas de 100 (30 mil), só pra nunca ficar em laço.
  for (let pagina = 0; pagina < 300; pagina++) {
    const { data } = await axios.get<{ results: string[]; scroll_id?: string }>(`${ML_API_BASE}/users/${mlUserId}/items/search`, {
      headers: { Authorization: `Bearer ${accessToken}` },
      params: { status: situacao, catalog_listing: "true", search_type: "scan", limit: 100, ...(scrollId ? { scroll_id: scrollId } : {}) },
    });
    const resultados = data.results ?? [];
    for (const id of resultados) itens.add(id);
    if (resultados.length === 0 || !data.scroll_id) break;
    scrollId = data.scroll_id;
  }
  return Array.from(itens);
}

export interface AnuncioDeCatalogoResumo {
  id: string;
  price: number;
  catalog_product_id?: string | null;
  listing_type_id?: string;
  date_created?: string;
}

// Página de catálogo, preço e tipo de cada anúncio de catálogo ativo da loja.
//
// Lê em lotes de 20 (/items?ids=). Alguns anúncios fazem o lote INTEIRO voltar
// 403 "ResourceDeprecated" — medido na Catedral: 13 de 233, sempre os mesmos,
// e pedir o lote só com eles dá 403 também. Lidos um a um por /items/{id}
// esses mesmos anúncios respondem normal, então é esse o plano B do lote que
// falha. Pede só os campos usados ("attributes"), que é mais leve.
//
// "comPausados" traz também os pausados: é o que a entrada nos catálogos usa
// pra não criar um segundo anúncio numa página em que a loja tem um parado.
export async function listarAnunciosDeCatalogoAtivos(
  lojaId: number,
  mlUserId: number,
  comPausados = false
): Promise<AnuncioDeCatalogoResumo[]> {
  const ativos = await listarItensDeCatalogoAtivos(lojaId, mlUserId);
  const ids = comPausados ? Array.from(new Set([...ativos, ...(await listarItensDeCatalogoAtivos(lojaId, mlUserId, "paused"))])) : ativos;
  const accessToken = await getValidAccessToken(lojaId);
  const headers = { Authorization: `Bearer ${accessToken}` };
  const attributes = "id,price,catalog_product_id,listing_type_id,date_created";

  const lerUmPorUm = async (lote: string[]): Promise<AnuncioDeCatalogoResumo[]> => {
    const lidos = await Promise.all(
      lote.map(async (id) => {
        try {
          const { data } = await axios.get<AnuncioDeCatalogoResumo>(`${ML_API_BASE}/items/${id}`, {
            headers,
            params: { attributes },
          });
          return data;
        } catch (err) {
          console.error(
            `Falha ao ler o anúncio de catálogo ${id} (loja ${lojaId}), pulando:`,
            err instanceof Error ? err.message : err
          );
          return null;
        }
      })
    );
    return lidos.filter((a): a is AnuncioDeCatalogoResumo => a !== null);
  };

  const anuncios: AnuncioDeCatalogoResumo[] = [];
  for (let i = 0; i < ids.length; i += 20) {
    const lote = ids.slice(i, i + 20);
    try {
      const { data } = await axios.get<Array<{ code: number; body: AnuncioDeCatalogoResumo }>>(`${ML_API_BASE}/items`, {
        headers,
        params: { ids: lote.join(","), attributes },
      });
      anuncios.push(...data.filter((e) => e.code === 200).map((e) => e.body));
    } catch {
      anuncios.push(...(await lerUmPorUm(lote)));
    }
  }
  return anuncios;
}

// Lista o item_id de todos os anúncios ATIVOS de uma loja — usada só pra
// descoberta automática de campanhas já existentes (ver
// promocoesService.descobrirCampanhas): não tem outro jeito de achar
// "quais anúncios estão em promoção" sem checar anúncio por anúncio, já
// que o Mercado Livre não tem endpoint de "listar minhas campanhas".
export async function listarItensAtivos(lojaId: number, mlUserId: number): Promise<string[]> {
  const accessToken = await getValidAccessToken(lojaId);
  const itemIds: string[] = [];
  let scrollId: string | undefined;
  // A busca de itens do ML não pagina por offset além de 1000 resultados —
  // achado real: a Catedral tem mais de 1000 anúncios ativos, e a
  // descoberta automática de promoções batia esse teto e nem chegava a
  // checar o resto (campanha real ficando com bem menos itens do que
  // deveria). search_type=scan + scroll_id é o mecanismo do próprio ML pra
  // ir além de 1000 (documentação oficial: "release the offset", usa o
  // scroll_id devolvido a cada resposta pra pedir a próxima leva). Trava de
  // segurança de 500 páginas de 100 (até 50 mil itens) pra nunca ficar em loop
  // infinito se o scroll_id parar de vir por algum motivo.
  //
  // Até 12/12/2026 o pedido ia sem "limit" e a trava era de 50 páginas: como o
  // Mercado Livre devolve 50 por página quando ninguém pede outro tamanho, a
  // lista parava em 2.500 anúncios, calada. Medido nesse dia: a Catedral tinha
  // 3.464 ativos (a lista trazia 2.519), a Inga 4.482 (2.500) e a Perpétua
  // 4.357 (2.507). Tudo que parte desta lista enxergava só um pedaço da loja.
  const MAX_PAGINAS = 500;
  for (let pagina = 0; pagina < MAX_PAGINAS; pagina++) {
    const { data } = await axios.get<{ results: string[]; scroll_id?: string }>(
      `${ML_API_BASE}/users/${mlUserId}/items/search`,
      {
        headers: { Authorization: `Bearer ${accessToken}` },
        params: { status: "active", search_type: "scan", limit: 100, ...(scrollId ? { scroll_id: scrollId } : {}) },
      }
    );
    itemIds.push(...data.results);
    if (data.results.length === 0 || !data.scroll_id) break;
    scrollId = data.scroll_id;
  }
  // search_type=scan NÃO devolve anúncios de catálogo (achado real:
  // comparando o export do Mercado Livre com o nosso, os 16 itens que
  // faltavam tinham TODOS catalog_listing=true, enquanto uma amostra dos
  // que aparecem normalmente tinha TODOS catalog_listing=false — padrão
  // 100% consistente). Busca suplementar sem scan, filtrando só catálogo,
  // pra cobrir esse buraco — paginação por offset de novo aqui é segura
  // porque catálogo costuma ser um subconjunto pequeno da loja inteira,
  // bem longe do teto de 1000 que motivou trocar pro scan em primeiro lugar.
  const itensCatalogo = await listarItensDeCatalogoAtivos(lojaId, mlUserId);

  // Paginação por scroll pode repetir item entre páginas (comportamento
  // conhecido desse tipo de paginação, se o catálogo muda durante a
  // varredura) — sem isso, um item "started" repetido vira contagem dobrada
  // de itens na campanha (achado real: 493 itens encontrados numa campanha
  // que o próprio Mercado Livre mostra ~229).
  return Array.from(new Set([...itemIds, ...itensCatalogo]));
}

const CAP_CANDIDATOS_POR_GAUGE = 150;

// "reputation_health_gauge" (unhealthy/warning) devolve uma lista de
// candidatos a problema de qualidade de anúncio — não é um proxy limpo só
// da Experiência de Compra (mistura anúncio parado, ficha de catálogo
// divergente etc., confirmado ao vivo contra a Catedral: itens "warning"
// que na verdade tinham nota "Boa"). Serve só pra reduzir a lista antes de
// checar o detalhe de cada um (ver getPurchaseExperienceDoItem). Paginação
// normal por offset (não precisa do scan/scroll de listarItensAtivos,
// porque paramos bem antes do teto de 1000 pelo cap abaixo). Loja com mais
// candidatos que o cap tem o resto ignorado nessa rodada — aviso explícito
// no log, nunca corta calado.
export async function buscarCandidatosSaudeReputacao(
  lojaId: number,
  mlUserId: number,
  gauge: "unhealthy" | "warning",
  cap: number = CAP_CANDIDATOS_POR_GAUGE
): Promise<string[]> {
  const accessToken = await getValidAccessToken(lojaId);
  const itemIds: string[] = [];
  let offset = 0;
  let total = 0;
  const limit = 50;

  while (itemIds.length < cap) {
    const { data } = await axios.get<{ results: string[]; paging: { total: number } }>(
      `${ML_API_BASE}/users/${mlUserId}/items/search`,
      {
        headers: { Authorization: `Bearer ${accessToken}` },
        params: { reputation_health_gauge: gauge, offset, limit },
      }
    );
    itemIds.push(...data.results);
    total = data.paging.total;
    if (data.results.length < limit) break;
    offset += limit;
  }

  if (total > cap) {
    console.warn(
      `[mercadoLivreApi] loja ${lojaId}: ${total} candidatos "${gauge}", checando só os primeiros ${cap}.`
    );
  }

  return itemIds.slice(0, cap);
}

export interface PurchaseExperienceDetalhe {
  color: string;
  value: number;
  text: string | null;
  motivoTexto: string | null;
  recomendacaoTexto: string | null;
}

// item_id não vem no corpo da resposta (só "up_id" pra item de catálogo) —
// quem chama já sabe o item_id, foi ele que passou na URL. "locale" é
// obrigatório (achado ao vivo: sem ele, 400 "Missing or invalid locale").
export async function getPurchaseExperienceDoItem(
  lojaId: number,
  itemId: string
): Promise<PurchaseExperienceDetalhe | null> {
  try {
    const accessToken = await getValidAccessToken(lojaId);
    const { data } = await axios.get<{
      reputation?: { color?: string; value?: number; text?: string };
      reasoning?: { subtitles?: { text?: string }[] };
      recommendations?: { subtitles?: { text?: string }[] };
      principal_actionable?: { text?: string };
    }>(`${ML_API_BASE}/reputation/items/${itemId}/purchase_experience/integrators`, {
      headers: { Authorization: `Bearer ${accessToken}` },
      params: { locale: "pt_BR" },
    });

    if (!data.reputation) return null;

    return {
      color: data.reputation.color ?? "gray",
      value: data.reputation.value ?? -1,
      text: data.reputation.text ?? null,
      motivoTexto: data.reasoning?.subtitles?.[0]?.text ?? null,
      recomendacaoTexto: data.recommendations?.subtitles?.[0]?.text ?? data.principal_actionable?.text ?? null,
    };
  } catch {
    return null;
  }
}

export interface MlPromocaoAtiva {
  ativa: boolean;
  precoPromocional: number | null;
}

// Igual ao endpoint de getPromocaoStatus, mas também captura o preço
// promocional (deal_price) quando a promoção está rodando — pro cálculo de
// margem simulada do anúncio (ver anunciosNegativosService.ts). Mesmo campo
// "deal_price" descoberto na resposta de listar itens de uma campanha (ver
// listarItensDaCampanha), aceito com fallback pra "price" por segurança.
export async function getPromocaoAtivaDoItem(lojaId: number, itemId: string): Promise<MlPromocaoAtiva> {
  try {
    const accessToken = await getValidAccessToken(lojaId);
    const { data } = await axios.get<Array<{ status: string; deal_price?: number; price?: number }>>(
      `${ML_API_BASE}/seller-promotions/items/${itemId}`,
      { headers: { Authorization: `Bearer ${accessToken}` }, params: { app_version: "v2" } }
    );
    const ativa = data.find((p) => p.status === "started");
    if (!ativa) return { ativa: false, precoPromocional: null };
    return { ativa: true, precoPromocional: ativa.deal_price ?? ativa.price ?? null };
  } catch {
    return { ativa: false, precoPromocional: null };
  }
}

export interface MlPromocaoDoItem {
  promotionId: string;
  type: string;
  status: string;
  // Mesmo campo que getPromocaoAtivaDoItem já lê dessa resposta (deal_price
  // com fallback pra price) — capturado aqui também porque a descoberta
  // automática de campanhas (promocoesService.descobrirCampanhasNaLoja)
  // passou a montar a lista de itens da campanha a partir desse scan
  // item-a-item em vez do endpoint de listagem por campanha (paginação por
  // offset pouco confiável em campanha grande — ver obterItensDaCampanha).
  dealPrice: number | null;
  // Só vêm quando status === "candidate" (proposta ainda não aceita) — o ML
  // dá uma faixa de preço em vez do preço final, ver
  // promocoesOportunidadesService pro cálculo de margem em cima disso.
  minDiscountedPrice: number | null;
  maxDiscountedPrice: number | null;
  suggestedDiscountedPrice: number | null;
  name: string | null;
  // Só confirmado no tipo SMART ("Impulsione suas vendas"/"Aumente suas
  // vendas") — e, testado ao vivo, aparece mesmo com status "candidate"
  // (antes de entrar), não só "started". meliPercentage é o % do preço
  // original que o próprio Mercado Livre banca, sellerPercentage o % que
  // sai do bolso do vendedor — nos outros tipos (DEAL, PRICE_DISCOUNT,
  // SELLER_CAMPAIGN) esses campos nunca vêm, ou seja, não têm ajuda do ML
  // (ver promocoesOportunidadesService, que só automatiza SMART por causa
  // disso).
  meliPercentage: number | null;
  sellerPercentage: number | null;
  originalPrice: number | null;
  // Só no tipo SMART, formato "CANDIDATE-{itemId}-{n}" (candidate) ou
  // "OFFER-{itemId}-{n}" (started). Descoberto na marra: tentar aprovar
  // mandando só promotion_id devolveu 400 "Offer id is required" — é esse
  // campo que a API quer no join (ver adicionarItemCampanha).
  refId: string | null;
}

// Versão mais rica de getPromocaoStatus (que só devolve um enum
// simplificado) — devolve o promotion_id e o tipo de cada promoção que o
// item está, usada só na descoberta automática pra saber A QUAL campanha
// um item pertence, não só se está "em promoção" ou não.
export async function consultarPromocoesDoItem(lojaId: number, itemId: string): Promise<MlPromocaoDoItem[]> {
  const accessToken = await getValidAccessToken(lojaId);
  const { data } = await axios.get<
    Array<{
      id?: string;
      promotion_id?: string;
      type: string;
      status: string;
      deal_price?: number;
      price?: number;
      min_discounted_price?: number;
      max_discounted_price?: number;
      suggested_discounted_price?: number;
      name?: string;
      meli_percentage?: number;
      seller_percentage?: number;
      original_price?: number;
      ref_id?: string;
      finish_date?: string;
    }>
  >(`${ML_API_BASE}/seller-promotions/items/${itemId}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
    params: { app_version: "v2" },
  });
  // MlCampanhaVendedor (resposta de criar/consultar uma promoção) usa "id",
  // não "promotion_id" — essa rota provavelmente segue o mesmo padrão. Não
  // temos uma resposta real confirmada pra essa rota especificamente, então
  // aceitamos os dois nomes em vez de arriscar quebrar de novo.
  return data.map((d) => ({
    promotionId: d.id ?? d.promotion_id ?? "",
    type: d.type,
    status: d.status,
    dealPrice: d.deal_price ?? d.price ?? null,
    minDiscountedPrice: d.min_discounted_price ?? null,
    maxDiscountedPrice: d.max_discounted_price ?? null,
    name: d.name || null,
    suggestedDiscountedPrice: d.suggested_discounted_price ?? null,
    meliPercentage: d.meli_percentage ?? null,
    sellerPercentage: d.seller_percentage ?? null,
    originalPrice: d.original_price ?? null,
    refId: d.ref_id ?? null,
    finishDate: d.finish_date ?? null,
  }));
}

export interface CampanhaExpirandoDaLoja {
  // Precisa pra poder ADICIONAR item nela depois (ver adicionarItemCampanha
  // em promocoesService.adicionarItensNaPromocaoGeral) — sem isso dava só
  // pra mostrar "faltam X dias", nunca pra agir em cima da campanha achada.
  promotionId: string;
  nome: string;
  finishDate: string;
}

// Lista todas as promoções da conta direto (sem amostrar anúncios) e devolve a
// campanha própria (SELLER_CAMPAIGN) em andamento que vence mais cedo.
export async function obterCampanhaAtivaDaLoja(lojaId: number, mlUserId: number): Promise<CampanhaExpirandoDaLoja | null> {
  const promocoes = await listarPromocoesDaConta(lojaId, mlUserId);

  let maisProxima: CampanhaExpirandoDaLoja | null = null;
  for (const p of promocoes) {
    if (p.type !== "SELLER_CAMPAIGN" || p.status !== "started" || !p.finish_date || !p.id) continue;
    if (!maisProxima || p.finish_date < maisProxima.finishDate) {
      maisProxima = { promotionId: p.id, nome: p.name ?? "Campanha própria", finishDate: p.finish_date };
    }
  }
  return maisProxima;
}

export type AdsStatus = "ads_ativo" | "sem_ads" | "nao_verificado";

// Consulta o Product Ads (publicidade paga) do Mercado Livre pra um anúncio.
// O item pode nunca ter sido incluído numa campanha (404) ou estar incluído
// mas não rodando no momento ("idle"/"paused") — nos dois casos tratamos
// como "sem_ads", só "active" conta como anúncio realmente em publicidade.
export async function getAdsStatus(lojaId: number, itemId: string): Promise<AdsStatus> {
  try {
    const accessToken = await getValidAccessToken(lojaId);
    const { data } = await axios.get<{ status: string }>(
      `${ML_API_BASE}/advertising/MLB/product_ads/ads/${itemId}`,
      { headers: { Authorization: `Bearer ${accessToken}`, "api-version": "2" } }
    );
    return data.status === "active" ? "ads_ativo" : "sem_ads";
  } catch (err) {
    if (axios.isAxiosError(err) && err.response?.status === 404) {
      return "sem_ads";
    }
    return "nao_verificado";
  }
}

export interface CustoFreteEnvio {
  // Quanto a loja efetivamente paga pelo envio — vem de
  // /shipments/{id}/costs (senders[].cost), não do shipping_option.list_cost
  // do /shipments/{id}. Confirmado com um pedido real e o "Detalhe do
  // recebimento" do próprio Mercado Livre: o list_cost é o preço "cheio" do
  // frete, mas o ML aplica um desconto obrigatório (visto: 50%, tipo
  // "mandatory") antes de debitar do vendedor — usar list_cost inflava o
  // frete vendedor bem acima do valor real cobrado.
  vendedor: number | null;
  // Quanto o comprador paga — /shipments/{id}/costs (receiver.cost). Nos
  // nossos anúncios costuma ser 0 (frete grátis), mas é informação real do
  // pedido, não uma suposição.
  comprador: number | null;
  // Quantos itens (de um ou mais pedidos) foram despachados juntos nesse
  // mesmo envio — confirmado com um pedido real que o custo do envio é do
  // ENVIO inteiro, não do pedido: quando dois pedidos diferentes (cores
  // diferentes do mesmo produto) vão juntos, o mesmo envio aparece pros
  // dois com o custo cheio. Sem dividir por isso, um pedido acaba "levando"
  // o frete que na real é compartilhado com outro.
  itensNoEnvio: number;
}

// Uma vez criado, o envio não muda de custo — cacheia por processo (sem
// TTL) pra não refazer a mesma chamada toda vez que o usuário troca o
// filtro de loja/data no Financeiro (o mesmo pedido aparece em janelas
// diferentes).
const cacheFreteEnvio = new Map<number, CustoFreteEnvio>();

interface MlShipmentCosts {
  receiver?: { cost?: number };
  senders?: { cost?: number }[];
}

export async function getCustoFreteDoEnvio(lojaId: number, shippingId: number): Promise<CustoFreteEnvio> {
  const emCache = cacheFreteEnvio.get(shippingId);
  if (emCache !== undefined) return emCache;

  try {
    const accessToken = await getValidAccessToken(lojaId);
    const headers = { Authorization: `Bearer ${accessToken}` };
    const [{ data: shipment }, { data: costs }] = await Promise.all([
      axios.get<{ shipping_items?: unknown[] }>(`${ML_API_BASE}/shipments/${shippingId}`, { headers }),
      axios.get<MlShipmentCosts>(`${ML_API_BASE}/shipments/${shippingId}/costs`, { headers }),
    ]);
    const resultado: CustoFreteEnvio = {
      vendedor: costs.senders?.reduce((soma, s) => soma + (s.cost ?? 0), 0) ?? null,
      comprador: costs.receiver?.cost ?? null,
      itensNoEnvio: Math.max(1, shipment.shipping_items?.length ?? 1),
    };
    // Só grava no cache permanente se veio um custo de vendedor real
    // (> 0) — um envio muito recente (ver listarVendasRecentes, que agora
    // consulta quase em tempo real) pode responder R$0 porque o Mercado
    // Livre ainda não terminou de calcular o frete daquele envio. Cachear
    // esse R$0 pra sempre travaria o frete errado permanentemente; sem
    // cachear, a próxima consulta tenta de novo até vir o valor real.
    if (resultado.vendedor !== null && resultado.vendedor > 0) {
      cacheFreteEnvio.set(shippingId, resultado);
    }
    return resultado;
  } catch {
    return { vendedor: null, comprador: null, itensNoEnvio: 1 };
  }
}

// CEP fixo só pra ter um destino válido pra cotação — testado com 3 CEPs de
// regiões bem diferentes (SP/RJ/POA) e o list_cost saiu igual nos 3, então
// não parece variar por destino pra fins de estimativa (frete grátis
// costuma ter custo fixo pro vendedor, independente de pra onde vai).
const CEP_REFERENCIA_FRETE = "01310100";

// Estimativa de frete ANTES de vender (não existe pedido/envio real ainda,
// então não dá pra usar getCustoFreteDoEnvio). Descoberto comparando com o
// "Você recebe" real da tela de promoções do Mercado Livre: o list_cost
// daqui bate quase exato (diferença de centavos) com o que a própria tela
// do ML usa como estimativa. IMPORTANTE: list_cost é o custo "cheio" —
// getCustoFreteDoEnvio (envio de verdade, pedido já feito) documenta que o
// ML aplica um desconto obrigatório nesse valor na hora de cobrar de
// verdade, então o frete real tende a sair MENOR que essa estimativa (ou
// seja, a margem real tende a ficar um pouco MELHOR que essa estimativa,
// não pior) — só confirma de verdade comparando com uma venda real (ver
// compararComVendaReal em promocoesOportunidadesService).
export async function getFreteEstimadoPreVenda(lojaId: number, itemId: string): Promise<number | null> {
  try {
    const accessToken = await getValidAccessToken(lojaId);
    const { data } = await axios.get<{ options?: Array<{ list_cost?: number }> }>(
      `${ML_API_BASE}/items/${itemId}/shipping_options`,
      { headers: { Authorization: `Bearer ${accessToken}` }, params: { zip_code: CEP_REFERENCIA_FRETE } }
    );
    return data.options?.[0]?.list_cost ?? null;
  } catch {
    return null;
  }
}

export interface MlItemBasicInfo {
  id: string;
  title: string;
  price: number;
  thumbnail: string;
  permalink: string;
  // O ML devolve o objeto completo do item nessa rota mesmo sem pedir campo
  // por campo — reaproveitado pro snapshot de estoque (ver estoqueService) e
  // pro agente de catálogo (catalog_listing/category_id/listing_type_id/
  // seller_custom_field, ver agenteCatalogoService).
  available_quantity?: number;
  catalog_listing?: boolean;
  category_id?: string;
  listing_type_id?: string;
  seller_custom_field?: string | null;
  // Status real do anúncio (active/paused/closed/...) — capturado pra
  // investigar por que alguns itens com promoção "started" confirmada não
  // aparecem na varredura de descoberta (hipótese: não estão com
  // status=active, então nem entram na lista de itens ativos escaneada).
  status?: string;
  // Também já vem no objeto completo — capturado pra investigar se a
  // contagem de "anúncios" numa campanha do painel do Mercado Livre conta
  // cada variação (cor/tamanho) separadamente, enquanto a descoberta
  // automática de promoções conta por item pai só (ver diagnóstico em
  // promocoesService.descobrirCampanhasNaLoja).
  variations?: Array<{
    id: number;
    seller_custom_field?: string | null;
    attributes?: Array<{ id: string; value_name?: string | null }>;
    // Fotos daquela cor, na ordem da galeria (ids de `pictures`).
    picture_ids?: string[];
  }>;
  // Todas as fotos do anúncio. Em anúncio com as variações dentro, as de todas
  // as cores vêm juntas aqui; quem diz qual é de qual é o `picture_ids` acima.
  pictures?: Array<{ id: string; url?: string; secure_url?: string }>;
  // Usados pelo Repricing (repricingService): preço cheio quando o anúncio
  // está em promoção, se o frete é por conta do vendedor, a página de
  // catálogo e o SKU gravado como atributo.
  original_price?: number | null;
  shipping?: { mode?: string; free_shipping?: boolean };
  catalog_product_id?: string | null;
  attributes?: Array<{ id: string; value_name?: string | null }>;
}

async function buscarLoteDeItens(
  batch: string[],
  accessToken: string
): Promise<Array<{ code: number; body: MlItemBasicInfo }>> {
  const { data } = await axios.get<Array<{ code: number; body: MlItemBasicInfo }>>(`${ML_API_BASE}/items`, {
    headers: { Authorization: `Bearer ${accessToken}` },
    params: { ids: batch.join(",") },
  });
  return data;
}

// Achado ao vivo: com "todas as lojas" + periodo maior, um unico item
// descontinuado pelo ML (403 ResourceDeprecated) ou um rate limit (429)
// derrubava a chamada do lote inteiro (ate 20 ids de uma vez), o que por sua
// vez derrubava o feed financeiro inteiro em vez de so aquele item. Isola o
// lote problematico: espera e tenta de novo uma vez (cobre 429 passageiro)
// e, se persistir, busca item por item pra salvar os 19 bons e so pular o
// que realmente ta com erro.
export async function getItemsBasicInfo(lojaId: number, itemIds: string[]): Promise<Map<string, MlItemBasicInfo>> {
  const result = new Map<string, MlItemBasicInfo>();
  if (itemIds.length === 0) return result;

  const accessToken = await getValidAccessToken(lojaId);
  const uniqueIds = Array.from(new Set(itemIds));

  for (let i = 0; i < uniqueIds.length; i += 20) {
    const batch = uniqueIds.slice(i, i + 20);
    let data: Array<{ code: number; body: MlItemBasicInfo }>;
    try {
      data = await buscarLoteDeItens(batch, accessToken);
    } catch (err) {
      try {
        await esperarMs(1500);
        data = await buscarLoteDeItens(batch, accessToken);
      } catch {
        // Plano B: um a um por /items/{id}, NÃO pelo lote de um item só. O 403
        // "ResourceDeprecated" é do endereço do lote: medido em 09/12/2026,
        // ele vem e vai (6, 33 e 74 recusas em três leituras seguidas dos
        // mesmos anúncios) e o lote de um item só era recusado junto — o feed
        // financeiro de "todas as lojas" perdia 1 em cada 5 anúncios.
        data = [];
        for (let j = 0; j < batch.length; j += 5) {
          const lidos = await Promise.all(
            batch.slice(j, j + 5).map(async (itemId) => {
              try {
                const { data: body } = await axios.get<MlItemBasicInfo>(`${ML_API_BASE}/items/${itemId}`, {
                  headers: { Authorization: `Bearer ${accessToken}` },
                });
                return { code: 200, body };
              } catch (errItem) {
                console.error(
                  `Falha ao buscar item ${itemId} (loja ${lojaId}), pulando:`,
                  errItem instanceof Error ? errItem.message : errItem
                );
                return null;
              }
            })
          );
          for (const entrada of lidos) if (entrada) data.push(entrada);
        }
      }
    }
    for (const entry of data) {
      if (entry.code === 200) {
        result.set(entry.body.id, entry.body);
      }
    }
  }

  return result;
}

export interface MlPriceToWin {
  itemId: string;
  currentPrice: number;
  priceToWin: number | null;
  status: string; // "winning" | "competing" | "sharing_first_place" | "listed"
  // Preço de quem está ganhando a página agora (o próprio anúncio, se winning).
  precoVencedor: number | null;
  // Só vem preenchido em "listed": por que o anúncio nem entra na disputa.
  motivos: string[];
  // false = o ML ainda está recalculando a disputa (ex.: logo depois de uma
  // mudança de preço) — status e price_to_win podem estar defasados.
  consistente: boolean;
}

// Detalhe da concorrência de catálogo (ver
// developers.mercadolivre.com.br/pt_br/concorrencia-em-catalogo). Item que
// não compete em catálogo (não fez opt-in) dá 404 — trata como "sem dado"
// em vez de derrubar o loop de itens da loja inteira.
export async function getPriceToWin(lojaId: number, itemId: string): Promise<MlPriceToWin | null> {
  try {
    const accessToken = await getValidAccessToken(lojaId);
    const { data } = await axios.get<{
      item_id: string;
      current_price: number;
      price_to_win: number | null;
      status: string;
      reason?: string[] | null;
      consistent?: boolean;
      winner?: { price?: number | null } | null;
    }>(`${ML_API_BASE}/items/${itemId}/price_to_win`, {
      headers: { Authorization: `Bearer ${accessToken}` },
      params: { version: "v2" },
    });
    return {
      itemId: data.item_id,
      currentPrice: data.current_price,
      priceToWin: data.price_to_win,
      status: data.status,
      precoVencedor: data.winner?.price ?? null,
      motivos: data.reason ?? [],
      consistente: data.consistent !== false,
    };
  } catch {
    return null;
  }
}

// Custo real de vender pelo ML num preço hipotético (taxa da categoria +
// tipo de anúncio) — usado pra saber se baixar até o price_to_win ainda
// deixa margem. Passando category_id + listing_type_id juntos o ML devolve
// um objeto único (confirmado na doc oficial "Custos por vender"); aceita
// os dois formatos por segurança, já que outras chamadas dessa API já
// vieram em formato inesperado antes (ver comentário em getAnunciosAds).
export async function getTaxaMlParaPreco(
  lojaId: number,
  categoryId: string,
  listingTypeId: string,
  price: number
): Promise<number | null> {
  try {
    const accessToken = await getValidAccessToken(lojaId);
    const { data } = await axios.get<
      { sale_fee_amount: number } | Array<{ sale_fee_amount: number; listing_type_id: string }>
    >(`${ML_API_BASE}/sites/MLB/listing_prices`, {
      headers: { Authorization: `Bearer ${accessToken}` },
      params: { price, category_id: categoryId, listing_type_id: listingTypeId },
    });
    const entrada = Array.isArray(data) ? (data.find((d) => d.listing_type_id === listingTypeId) ?? data[0]) : data;
    return entrada?.sale_fee_amount ?? null;
  } catch {
    return null;
  }
}

// Visitas de um único anúncio numa janela de datas (máx. 150 dias) — a API
// do ML só aceita 1 item por chamada nessa rota com data (diferente da rota
// sem data, que aceita vários ids de uma vez), por isso é chamada em loop
// com concorrência limitada pelo agente de conversão.
export async function getVisitasItem(lojaId: number, itemId: string, dataInicio: string, dataFim: string): Promise<number | null> {
  try {
    const accessToken = await getValidAccessToken(lojaId);
    // Achado real: apesar de "ids" aceitar só 1 item com data, a resposta
    // continua vindo como LISTA (1 elemento), não um objeto único — pegar
    // `data.total_visits` direto sempre voltava undefined (nunca deu erro,
    // só silenciosamente virava "0 visitas" em todo lugar que usa isso).
    const { data } = await axios.get<Array<{ item_id: string; total_visits: number }>>(`${ML_API_BASE}/items/visits`, {
      headers: { Authorization: `Bearer ${accessToken}` },
      params: { ids: itemId, date_from: dataInicio, date_to: dataFim },
    });
    return data[0]?.total_visits ?? null;
  } catch (err) {
    // Logado (não só engolido) — null aqui vira "0 visitas" na análise de
    // conversão (ver coletarConversaoDaLoja em agenteConversaoService.ts),
    // que some silenciosamente do relatório se ficar indistinguível de uma
    // falha real de API. O log é o que permite diferenciar as duas coisas.
    console.error(`getVisitasItem: falha ao buscar visitas do item ${itemId} (loja ${lojaId}):`, err);
    return null;
  }
}

// Total de visitas da CONTA inteira (todos os anúncios juntos) numa janela
// de datas — 1 chamada por loja, bem mais barato que somar visita por item
// (usado pro resumo do escritório, que só precisa do número agregado, não
// item por item).
export async function getVisitasContaHoje(
  lojaId: number,
  mlUserId: number,
  dataInicio: string,
  dataFim: string
): Promise<number | null> {
  try {
    const accessToken = await getValidAccessToken(lojaId);
    const { data } = await axios.get<{ total_visits: number }>(`${ML_API_BASE}/users/${mlUserId}/items_visits`, {
      headers: { Authorization: `Bearer ${accessToken}` },
      params: { date_from: dataInicio, date_to: dataFim },
    });
    return data.total_visits;
  } catch {
    return null;
  }
}

export interface MlCampanhaAds {
  id: number;
  name: string;
  status: string;
  budget: number;
  acos_target: number;
  metrics: {
    clicks: number;
    prints: number;
    cost: number;
    cpc: number;
    direct_amount: number;
    indirect_amount: number;
    total_amount: number;
    direct_items_quantity: number;
    indirect_items_quantity: number;
    acos: number;
  };
}

// Cada loja tem uma conta de anunciante própria dentro do Product Ads —
// precisa desse id antes de listar as campanhas. Uma loja pode nunca ter
// aberto o Product Ads (404) — nesse caso não tem o que gerir, retorna null.
function esperarMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Retentativa simples pra chamada de Ads que falha por motivo pontual (rede,
// 5xx do ML, timeout) — essas chamadas são lidas por telas/agentes que
// tratam "deu erro" e "não tem dado" da mesma forma mais acima na cadeia
// (ver getAdvertiserId, listarCampanhasAds e tacosService.ts), então uma
// falha de 1 chamada vira silenciosamente "essa loja está zerada". Uma
// retentativa rápida resolve a maioria dos casos sem esperar o usuário
// perceber e pedir de novo manualmente.
//
// 429 ("pedidos demais") é outro caso: repetir 600 ms depois só leva outro 429.
// Aí espera de verdade, e tenta mais vezes.
const ESPERAS_429_MS = [2000, 5000, 10000];
export async function comRetentativa<T>(fn: () => Promise<T>, tentativas = 2, esperaMs = 600): Promise<T> {
  let falhas = 0;
  let recusas429 = 0;
  while (true) {
    try {
      return await fn();
    } catch (err) {
      if (axios.isAxiosError(err) && err.response?.status === 429) {
        if (recusas429 >= ESPERAS_429_MS.length) throw err;
        await esperarMs(ESPERAS_429_MS[recusas429++]);
        continue;
      }
      falhas++;
      if (falhas >= tentativas) throw err;
      await esperarMs(esperaMs * falhas);
    }
  }
}

// Igual a getAdvertiserId, mas separa as duas situações que ela mistura:
// devolve null só quando a loja não tem conta de anunciante, e LANÇA o erro
// quando a consulta falhou (rede, token, 429, 5xx). Quem precisa saber se o
// "vazio" é de verdade usa esta.
export async function buscarAdvertiserId(lojaId: number): Promise<number | null> {
  try {
    return await comRetentativa(async () => {
      const accessToken = await getValidAccessToken(lojaId);
      const { data } = await axios.get<{ advertisers: { advertiser_id: number }[] }>(
        `${ML_API_BASE}/advertising/advertisers`,
        { headers: { Authorization: `Bearer ${accessToken}` }, params: { product_id: "PADS" } }
      );
      return data.advertisers?.[0]?.advertiser_id ?? null;
    });
  } catch (err) {
    const status = axios.isAxiosError(err) ? err.response?.status : undefined;
    // 404 = a loja nunca abriu o Product Ads. 400 e 403 são recusa do próprio
    // Mercado Livre pra essa conta: repetir não muda a resposta.
    if (status === 404) return null;
    if (status === 400 || status === 403) {
      console.error(`Mercado Livre recusou (${status}) a conta de anunciante da loja ${lojaId}; tratada como sem Product Ads.`);
      return null;
    }
    throw err;
  }
}

export async function getAdvertiserId(lojaId: number): Promise<number | null> {
  try {
    return await buscarAdvertiserId(lojaId);
  } catch (err) {
    // Antes tratava QUALQUER erro (token vencido, 500 do ML, rede) igual a
    // "loja nunca abriu o Product Ads" — mesmo sintoma (null), sem distinguir
    // no log, e sem tentar de novo. Já tentou 2x; só loga e devolve null.
    console.error(`Erro ao buscar advertiser_id da loja ${lojaId} (após retentativa):`, err);
    return null;
  }
}

// O endpoint de busca de campanhas fica sob /marketplace (não é o mesmo
// prefixo /advertising usado pro status simples de anúncio) e exige
// date_from/date_to — confirmado por tentativa e erro, a documentação
// pública lista o caminho sem o /marketplace, mas só esse funciona de
// verdade.
export async function getCampanhasAds(
  lojaId: number,
  advertiserId: number,
  dateFrom: string,
  dateTo: string
): Promise<MlCampanhaAds[]> {
  const accessToken = await getValidAccessToken(lojaId);
  const headers = { Authorization: `Bearer ${accessToken}`, "api-version": "2" };
  const metrics =
    "clicks,prints,cost,cpc,acos,direct_items_quantity,indirect_items_quantity,direct_amount,indirect_amount,total_amount";

  const campanhas: MlCampanhaAds[] = [];
  let offset = 0;
  const limit = 50;
  while (true) {
    const { data } = await axios.get<{ paging: { total: number }; results: MlCampanhaAds[] }>(
      `${ML_API_BASE}/marketplace/advertising/MLB/advertisers/${advertiserId}/product_ads/campaigns/search`,
      { headers, params: { limit, offset, date_from: dateFrom, date_to: dateTo, metrics } }
    );
    campanhas.push(...data.results);
    offset += limit;
    if (offset >= data.paging.total || data.results.length === 0) break;
  }
  return campanhas;
}

export interface MlAnuncioAds {
  item_id: string;
  campaign_id: number;
  title: string;
  status: string;
  metrics: {
    clicks: number;
    prints: number;
    cost: number;
    cpc: number;
    direct_amount: number;
    indirect_amount: number;
    total_amount: number;
    acos: number;
    // Unidades vendidas que o Mercado Livre credita ao anúncio.
    units_quantity?: number;
  };
  thumbnail?: string;
  permalink?: string;
  price?: number;
}

// Anúncio individual dentro de uma campanha — diferente de MlCampanhaAds
// (que é a campanha inteira, podendo ter vários produtos). Cada anúncio
// aqui já vem com o item_id do MLB, que é o mesmo id usado nas vendas do
// Financeiro — dá pra cruzar gasto de Ads com receita real por produto sem
// depender do nome da campanha.
export async function getAnunciosAds(
  lojaId: number,
  advertiserId: number,
  dateFrom: string,
  dateTo: string
): Promise<MlAnuncioAds[]> {
  const accessToken = await getValidAccessToken(lojaId);
  const headers = { Authorization: `Bearer ${accessToken}`, "api-version": "2" };
  const metrics = "clicks,prints,cost,cpc,acos,direct_amount,indirect_amount,total_amount,units_quantity";

  const anuncios: MlAnuncioAds[] = [];
  let offset = 0;
  // 500 é aceito e devolve a lista inteira (medido em 17/12/2026). Com 50 por
  // página, uma loja de 7 mil anúncios eram 147 pedidos por leitura, e telas que
  // leem dois períodos de 4 lojas batiam no limite do Mercado Livre (429). Não
  // ordenar por custo pra parar no primeiro zero: os anúncios fora de campanha
  // vêm depois dos zerados e o gasto deles se perderia.
  const limit = 500;
  while (true) {
    const { data } = await axios.get<{ paging: { total: number }; results: MlAnuncioAds[] }>(
      `${ML_API_BASE}/marketplace/advertising/MLB/advertisers/${advertiserId}/product_ads/ads/search`,
      { headers, params: { limit, offset, date_from: dateFrom, date_to: dateTo, metrics } }
    );
    anuncios.push(...data.results);
    offset += limit;
    if (offset >= data.paging.total || data.results.length === 0) break;
  }
  return anuncios;
}

export interface MlDiaAds {
  date: string;
  cost: number;
  total_amount: number;
}

// Gasto e receita de TODOS os anúncios da loja, um total por dia, num pedido só.
// Bate centavo a centavo com a soma de getAnunciosAds (medido). A mesma consulta
// em campaigns/search deixa de fora o que gastaram os anúncios que já saíram de
// campanha. O Mercado Livre só guarda 90 dias.
export async function getDiarioAds(lojaId: number, advertiserId: number, dateFrom: string, dateTo: string): Promise<MlDiaAds[]> {
  const accessToken = await getValidAccessToken(lojaId);
  const { data } = await axios.get<{ results: MlDiaAds[] }>(
    `${ML_API_BASE}/marketplace/advertising/MLB/advertisers/${advertiserId}/product_ads/ads/search`,
    {
      headers: { Authorization: `Bearer ${accessToken}`, "api-version": "2" },
      params: { limit: 50, offset: 0, date_from: dateFrom, date_to: dateTo, metrics: "cost,total_amount", aggregation_type: "DAILY" },
    }
  );
  return data.results ?? [];
}

export interface MlDisputaCampanhaAds {
  impression_share?: number;
  lost_impression_share_by_budget?: number;
  lost_impression_share_by_ad_rank?: number;
  acos_benchmark?: number;
}

// Quanto do leilão a campanha está pegando e por que perde o resto (frações de
// 0 a 1). Só existe campanha por campanha: a busca de campanhas recusa esses campos.
export async function getDisputaCampanhaAds(
  lojaId: number,
  campanhaId: number,
  dateFrom: string,
  dateTo: string
): Promise<MlDisputaCampanhaAds> {
  const accessToken = await getValidAccessToken(lojaId);
  const { data } = await axios.get<{ metrics: MlDisputaCampanhaAds }>(
    `${ML_API_BASE}/marketplace/advertising/MLB/product_ads/campaigns/${campanhaId}`,
    {
      headers: { Authorization: `Bearer ${accessToken}`, "api-version": "2" },
      params: {
        date_from: dateFrom,
        date_to: dateTo,
        metrics: "impression_share,lost_impression_share_by_budget,lost_impression_share_by_ad_rank,acos_benchmark",
      },
    }
  );
  return data.metrics;
}

export interface MlEstadoDoItem {
  // Código da família (family_id): no modelo User Product cada cor é um MLB
  // separado, e é a família que liga todas as cores do mesmo produto. TEXTO de
  // propósito — o número tem 16 dígitos, no limite em que o JavaScript
  // arredonda inteiro (acima de 9.007.199.254.740.992). null = sem família.
  familiaId: string | null;
  preco: number | null;
  // Preço cheio quando o anúncio está com preço promocional; null fora de promoção.
  precoCheio: number | null;
  status: string | null; // active | paused | closed | ...
}

// Retrato leve de cada anúncio (família, preço, preço cheio e status), pedindo
// só esses campos. A resposta é lida crua e o family_id vira string ANTES do
// JSON.parse, pra não arredondar. Anúncio que o ML não devolveu fica fora do mapa.
export async function getEstadoDosItens(lojaId: number, itemIds: string[]): Promise<Map<string, MlEstadoDoItem>> {
  const estados = new Map<string, MlEstadoDoItem>();
  const accessToken = await getValidAccessToken(lojaId);

  async function buscar(ids: string[]): Promise<void> {
    const { data: cru } = await axios.get<string>(`${ML_API_BASE}/items`, {
      headers: { Authorization: `Bearer ${accessToken}` },
      params: { ids: ids.join(","), attributes: "id,family_id,price,original_price,status" },
      responseType: "text",
      transformResponse: [(texto) => texto],
    });
    const entradas = JSON.parse(cru.replace(/"family_id"\s*:\s*(\d+)/g, '"family_id":"$1"')) as Array<{
      code: number;
      body?: { id?: string; family_id?: string | null; price?: number | null; original_price?: number | null; status?: string | null };
    }>;
    for (const e of entradas) {
      if (e.code !== 200 || !e.body?.id) continue;
      estados.set(e.body.id, {
        familiaId: e.body.family_id ?? null,
        preco: e.body.price ?? null,
        precoCheio: e.body.original_price ?? null,
        status: e.body.status ?? null,
      });
    }
  }

  const unicos = Array.from(new Set(itemIds));
  for (let i = 0; i < unicos.length; i += 20) {
    const lote = unicos.slice(i, i + 20);
    try {
      await buscar(lote);
    } catch {
      // Um único anúncio descontinuado (403 ResourceDeprecated) derruba o lote
      // de 20 inteiro — mesmo problema já tratado em getItemsBasicInfo. Refaz
      // um por um pra salvar os outros 19; o que falhar sozinho fica de fora.
      for (const id of lote) {
        try {
          await buscar([id]);
        } catch {
          // anúncio que o Mercado Livre não devolve mais
        }
      }
    }
  }
  return estados;
}
