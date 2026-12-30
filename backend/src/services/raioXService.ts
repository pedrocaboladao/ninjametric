import axios from "axios";
import { pool } from "../db/pool";
import { getValidAccessToken, listLojas } from "./tokenStore";
import { listarItensAtivos } from "./mercadoLivreApi";
import { extrairSkuDoItem, MlAttribute } from "./mercadoLivreItems";
import { listarProdutos } from "./produtosService";
import { normalizarSku } from "./financeiroService";
import { dataISOBR } from "./dateUtils";
import { somarDias, obterAdsCurvaAbc } from "./curvaAbcService";
import { buscarCodigos, listarPausadosPorPreco, listarSemEstoque, resumoDaRevisao } from "./revisarAnunciosService";

// Raio-x das lojas: um retrato por loja e por dia, com onde ela está perdendo
// (preço abaixo da tabela, anúncio parado, Ads sem venda...) e a lista do que
// atacar primeiro. É SÓ LEITURA: nada aqui muda anúncio, preço ou promoção — a
// tela manda a pessoa pra tela que resolve.
//
// O retrato é montado em segundo plano (uma vez por dia, ou no botão
// "Atualizar") e guardado em raio_x_retratos: a tela só lê o que está guardado.
// Uma loja por vez, pra não pesar o servidor.
//
// Por enquanto vale só pras 4 lojas do dono e só o login dele enxerga (pedido
// dele, 11/12/2026). Pra abrir pra mais lojas ou mais gente, é aqui.
export const LOJAS_RAIO_X = [1, 2, 3, 4];
export const DONO_DO_RAIO_X = "pedroca";

const ML_API = "https://api.mercadolibre.com";
const DIAS_GUARDADOS = 120;
const EXEMPLOS_POR_ACAO = 15;
// Diferença contra a tabela que ainda conta como "no preço da tabela": a
// renovação das campanhas refaz o preço pelo percentual e deixa centavos.
const TOLERANCIA = 0.01;
// Promoções que são da própria loja; as outras são campanhas do Mercado Livre
// (12.12, ofertas, "Impulsione suas vendas"...), em que preço abaixo da tabela
// pode ser de propósito e, em algumas, o Mercado Livre paga parte do desconto.
const PROMOCAO_DA_LOJA = "SELLER_CAMPAIGN";

export type DestinoDoRaioX = "revisar_anuncios" | "central_promocoes" | "editar_anuncio" | "curva_abc" | "perguntas";

export interface ExemploDoRaioX {
  itemId: string;
  titulo: string;
  link: string | null;
  sku: string | null;
  // Preço em que o anúncio está vendendo agora (o promocional, se tiver).
  preco: number | null;
  tabela: number | null;
  unidades30: number;
  // O número que ordena a lista (perda, gasto, faturamento parado...).
  valor: number | null;
  nota: string | null;
}

export interface AcaoDoRaioX {
  chave: string;
  titulo: string;
  quantos: number;
  // Em reais; null quando não dá pra pôr um valor.
  valor: number | null;
  valorRotulo: string | null;
  explicacao: string | null;
  destino: DestinoDoRaioX | null;
  // Quando o painel não resolve: o que fazer.
  semSolucao: string | null;
  exemplos: ExemploDoRaioX[];
}

export interface ReputacaoDoRaioX {
  // "5_green", "4_light_green", "3_yellow", "2_orange", "1_red" ou null (conta nova)
  nivel: string | null;
  // "platinum", "gold", "silver" ou null
  medalha: string | null;
  vendas60: number;
  reclamacoes: { taxa: number; quantas: number };
  atrasos: { taxa: number; quantas: number };
  cancelamentos: { taxa: number; quantas: number };
  // null = não deu pra ler
  perguntasSemResposta: number | null;
  tempoDeRespostaMin: number | null;
}

export interface VendasDoRaioX {
  de: string;
  ate: string;
  faturamento: number;
  margem: number;
  faturamentoComCusto: number;
  unidades: number;
  faturamentoAnterior: number;
  unidadesAnterior: number;
  // Dias do período (30) e do anterior (30) que a Curva ABC já tem gravados.
  diasLidos: number;
  diasLidosAnterior: number;
}

export interface AnunciosDoRaioX {
  ativos: number;
  pausados: number;
  paraRevisar: number;
  semEstoque: number;
  semEstoqueFull: number;
  porPreco: number;
  outrasPenalidades: number;
}

export interface PrecoDoRaioX {
  // Ativos lidos e, deles, os que deu pra comparar com a tabela.
  lidos: number;
  comparados: number;
  naTabela: number;
  acima: number;
  abaixo: number;
  abaixoEmCampanhaDoMl: number;
  premiumNoPrecoDeClassico: number;
  semPromocao: number;
  semPromocaoAcima: number;
  semSku: number;
  foraDaPlanilha: number;
  skusForaDaPlanilha: number;
  coresComPrecosDiferentes: number;
}

export interface AdsDoRaioX {
  gasto: number;
  receita: number;
  anunciando: number;
  gastoSemVenda: number;
  anunciosSemVenda: number;
}

export interface RetratoDaLoja {
  lojaId: number;
  lojaNome: string;
  dia: string;
  geradoEm: string;
  segundos: number;
  // Partes que não deu pra ler nessa rodada (a parte fica null e a tela avisa).
  falhas: string[];
  reputacao: ReputacaoDoRaioX | null;
  vendas: VendasDoRaioX | null;
  anuncios: AnunciosDoRaioX | null;
  preco: PrecoDoRaioX | null;
  ads: AdsDoRaioX | null;
  acoes: AcaoDoRaioX[];
}

export interface LojaNoRaioX {
  lojaId: number;
  lojaNome: string;
  retrato: RetratoDaLoja | null;
  // Retrato mais antigo dos 7 dias antes do atual, só os números das ações: é
  // contra ele que a tela mostra se melhorou ou piorou.
  anterior: { dia: string; acoes: Record<string, { quantos: number; valor: number | null }> } | null;
  gerando: boolean;
  // Por que a última tentativa de montar o retrato falhou inteira.
  erro: string | null;
}

const esperar = (ms: number) => new Promise((r) => setTimeout(r, ms));
const centavos = (v: number) => Math.round((v + 1e-9) * 100) / 100;

async function emGrupos<T, R>(itens: T[], limite: number, fn: (item: T) => Promise<R>): Promise<R[]> {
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

async function autorizacao(lojaId: number) {
  return { Authorization: `Bearer ${await getValidAccessToken(lojaId)}` };
}

// Recusa passageira do Mercado Livre (409 "internal capacity", 429, 5xx, queda
// de rede): repete com espera crescente.
async function lerComRepeticao<T>(url: string, headers: Record<string, string>, params: Record<string, unknown>): Promise<T> {
  for (let tentativa = 0; ; tentativa++) {
    try {
      return (await axios.get<T>(url, { headers, params })).data;
    } catch (err) {
      const status = axios.isAxiosError(err) ? err.response?.status : undefined;
      const passageiro = status === 409 || status === 429 || (status !== undefined && status >= 500) || (axios.isAxiosError(err) && !err.response);
      if (!passageiro || tentativa >= 4) throw err;
      await esperar(1500 * (tentativa + 1));
    }
  }
}

// --- Reputação ---------------------------------------------------------------

async function lerReputacao(lojaId: number, mlUserId: number | string): Promise<ReputacaoDoRaioX> {
  const headers = await autorizacao(lojaId);
  interface Medida {
    rate?: number;
    value?: number;
    completed?: number;
    // Conta com a reputação protegida: rate e value vêm zerados e o número de
    // verdade fica aqui (medido na Catedral em 30/12/2026: 0 contra 24).
    excluded?: { real_rate?: number; real_value?: number };
  }
  const conta = await lerComRepeticao<{
    seller_reputation?: {
      level_id?: string | null;
      power_seller_status?: string | null;
      metrics?: { sales?: Medida; claims?: Medida; delayed_handling_time?: Medida; cancellations?: Medida };
    };
  }>(`${ML_API}/users/${mlUserId}`, headers, {});
  const rep = conta.seller_reputation ?? {};
  const medida = (m: Medida | undefined) => ({ taxa: m?.excluded?.real_rate ?? m?.rate ?? 0, quantas: m?.excluded?.real_value ?? m?.value ?? 0 });

  // As duas leituras de perguntas são um extra: se falharem, a reputação sai sem elas.
  let perguntasSemResposta: number | null = null;
  let tempoDeRespostaMin: number | null = null;
  try {
    const p = await lerComRepeticao<{ total?: number }>(`${ML_API}/questions/search`, headers, {
      seller_id: mlUserId,
      status: "UNANSWERED",
      api_version: 4,
      limit: 1,
    });
    perguntasSemResposta = p.total ?? 0;
  } catch {
    // fica null
  }
  try {
    const t = await lerComRepeticao<{ total?: { response_time?: number } }>(`${ML_API}/users/${mlUserId}/questions/response_time`, headers, {});
    tempoDeRespostaMin = t.total?.response_time ?? null;
  } catch {
    // fica null
  }

  return {
    nivel: rep.level_id ?? null,
    medalha: rep.power_seller_status ?? null,
    vendas60: rep.metrics?.sales?.completed ?? 0,
    reclamacoes: medida(rep.metrics?.claims),
    atrasos: medida(rep.metrics?.delayed_handling_time),
    cancelamentos: medida(rep.metrics?.cancellations),
    perguntasSemResposta,
    tempoDeRespostaMin,
  };
}

// --- Vendas (do que a Curva ABC já guarda; nenhuma consulta ao Mercado Livre) ---

interface VendasPorAnuncio {
  unidades30: number;
  faturamento30: number;
  faturamento90: number;
}

async function lerVendas(lojaId: number, hoje: string): Promise<{ resumo: VendasDoRaioX; porAnuncio: Map<string, VendasPorAnuncio> }> {
  const ate = somarDias(hoje, -1);
  const de = somarDias(hoje, -30);
  const anteriorDe = somarDias(hoje, -60);
  const noventa = somarDias(hoje, -90);
  const [totais, lidos, porItem] = await Promise.all([
    pool.query<{ fat: string | null; margem: string | null; fcc: string | null; un: string | null; fat_ant: string | null; un_ant: string | null }>(
      `SELECT SUM(faturamento) FILTER (WHERE dia >= $2) AS fat,
              SUM(margem) FILTER (WHERE dia >= $2) AS margem,
              SUM(faturamento_com_custo) FILTER (WHERE dia >= $2) AS fcc,
              SUM(unidades) FILTER (WHERE dia >= $2) AS un,
              SUM(faturamento) FILTER (WHERE dia < $2) AS fat_ant,
              SUM(unidades) FILTER (WHERE dia < $2) AS un_ant
       FROM curva_abc_vendas_dia
       WHERE loja_id = $1 AND dia BETWEEN $3 AND $4`,
      [lojaId, de, anteriorDe, ate]
    ),
    pool.query<{ atual: string; anterior: string }>(
      `SELECT COUNT(*) FILTER (WHERE dia >= $2) AS atual, COUNT(*) FILTER (WHERE dia < $2) AS anterior
       FROM curva_abc_dias_lidos
       WHERE loja_id = $1 AND dia BETWEEN $3 AND $4`,
      [lojaId, de, anteriorDe, ate]
    ),
    pool.query<{ item_id: string; un30: string | null; fat30: string | null; fat90: string | null }>(
      `SELECT item_id,
              SUM(unidades) FILTER (WHERE dia >= $2) AS un30,
              SUM(faturamento) FILTER (WHERE dia >= $2) AS fat30,
              SUM(faturamento) AS fat90
       FROM curva_abc_vendas_dia
       WHERE loja_id = $1 AND dia BETWEEN $3 AND $4
       GROUP BY item_id`,
      [lojaId, de, noventa, ate]
    ),
  ]);
  const t = totais.rows[0];
  const porAnuncio = new Map<string, VendasPorAnuncio>();
  for (const r of porItem.rows) {
    porAnuncio.set(r.item_id, { unidades30: Number(r.un30 ?? 0), faturamento30: Number(r.fat30 ?? 0), faturamento90: Number(r.fat90 ?? 0) });
  }
  return {
    resumo: {
      de,
      ate,
      faturamento: Number(t?.fat ?? 0),
      margem: Number(t?.margem ?? 0),
      faturamentoComCusto: Number(t?.fcc ?? 0),
      unidades: Number(t?.un ?? 0),
      faturamentoAnterior: Number(t?.fat_ant ?? 0),
      unidadesAnterior: Number(t?.un_ant ?? 0),
      diasLidos: Number(lidos.rows[0]?.atual ?? 0),
      diasLidosAnterior: Number(lidos.rows[0]?.anterior ?? 0),
    },
    porAnuncio,
  };
}

// --- Promoções no ar: o preço em que cada anúncio está vendendo --------------
//
// O preço do anúncio não diz se ele está em promoção (ver "Editar anúncio — aba
// Preço" no CLAUDE.md): por isso a lista de quem está em cada promoção no ar,
// de qualquer tipo. O que fica de fora é o desconto individual, que não aparece
// nessa lista: anúncio com desconto individual e o preço ainda no cheio entra
// aqui como "sem promoção".

interface PromocaoDoAnuncio {
  preco: number;
  tipo: string;
  nome: string;
}

async function lerPromocoes(lojaId: number, mlUserId: number | string): Promise<{ porAnuncio: Map<string, PromocaoDoAnuncio>; semLeitura: string[] }> {
  const headers = await autorizacao(lojaId);
  const lista = await lerComRepeticao<{ results?: Array<{ id?: string; type: string; status: string; name?: string }> }>(
    `${ML_API}/seller-promotions/users/${mlUserId}`,
    headers,
    { app_version: "v2" }
  );
  const noAr = (lista.results ?? []).filter((p) => p.status === "started" && p.id);
  const porAnuncio = new Map<string, PromocaoDoAnuncio>();
  const semLeitura: string[] = [];
  await emGrupos(noAr, 3, async (promo) => {
    try {
      let searchAfter: string | undefined;
      for (let pagina = 0; pagina < 1000; pagina++) {
        const data = await lerComRepeticao<{ results?: Array<{ id: string; price?: number }>; paging?: { searchAfter?: string } }>(
          `${ML_API}/seller-promotions/promotions/${promo.id}/items`,
          headers,
          { promotion_type: promo.type, status: "started", app_version: "v2", limit: 50, ...(searchAfter ? { search_after: searchAfter } : {}) }
        );
        const resultados = data.results ?? [];
        for (const r of resultados) {
          if (typeof r.price !== "number" || r.price <= 0) continue;
          const atual = porAnuncio.get(r.id);
          // Em mais de uma promoção, vale o menor preço (é o que o comprador vê).
          if (!atual || r.price < atual.preco) porAnuncio.set(r.id, { preco: r.price, tipo: promo.type, nome: promo.name ?? promo.type });
        }
        searchAfter = data.paging?.searchAfter;
        if (!searchAfter || resultados.length === 0) break;
      }
    } catch {
      semLeitura.push(promo.name ?? promo.type);
    }
  });
  return { porAnuncio, semLeitura };
}

// --- Anúncios ativos -----------------------------------------------------------

const CAMPOS_DO_ATIVO = "id,title,price,original_price,permalink,status,listing_type_id,seller_custom_field,attributes,variations";

interface AtivoLido {
  id: string;
  title: string;
  price: number | null;
  original_price?: number | null;
  permalink?: string;
  status?: string;
  listing_type_id?: string;
  seller_custom_field?: string | null;
  attributes?: MlAttribute[];
  variations?: Array<{ seller_custom_field?: string | null; attributes?: MlAttribute[] }>;
}

// Lotes de 20, cinco por vez; o lote que falhar é relido um a um (ver "O lote
// /items?ids= volta 403" no CLAUDE.md). include_attributes=all é o que traz o
// SKU das cores de dentro.
async function lerAtivos(lojaId: number, ids: string[]): Promise<Map<string, AtivoLido>> {
  const headers = await autorizacao(lojaId);
  const lidos = new Map<string, AtivoLido>();
  const lotes: string[][] = [];
  for (let i = 0; i < ids.length; i += 20) lotes.push(ids.slice(i, i + 20));
  const sobras: string[] = [];
  await emGrupos(lotes, 5, async (lote) => {
    try {
      const { data } = await axios.get<Array<{ code: number; body: AtivoLido }>>(`${ML_API}/items`, {
        headers,
        params: { ids: lote.join(","), attributes: CAMPOS_DO_ATIVO, include_attributes: "all" },
      });
      data.forEach((e) => {
        if (e.code === 200) lidos.set(e.body.id, e.body);
      });
    } catch {
      // cai na releitura um a um
    }
    sobras.push(...lote.filter((id) => !lidos.has(id)));
  });
  await emGrupos(sobras, 5, async (id) => {
    try {
      const { data } = await axios.get<AtivoLido>(`${ML_API}/items/${id}`, {
        headers,
        params: { attributes: CAMPOS_DO_ATIVO, include_attributes: "all" },
      });
      lidos.set(id, data);
    } catch {
      // não respondeu: fica de fora da conta (aparece em "lidos" menor que "ativos")
    }
  });
  return lidos;
}

function skusDoAnuncio(item: AtivoLido): string[] {
  const doItem = extrairSkuDoItem(item);
  if (doItem) return [doItem];
  return [...new Set((item.variations ?? []).map((v) => extrairSkuDoItem(v)).filter((s): s is string => Boolean(s)))];
}

type Tabela = Map<string, { classico: number; premium: number }>;

type NaTabela =
  | { situacao: "sem_sku" | "fora_da_planilha" | "cores_diferentes" | "outro_tipo"; faltando?: string[] }
  | { situacao: "ok"; preco: number; classico: number | null; premium: boolean };

// Preço de tabela do anúncio pro tipo dele (Clássico ou Premium). Em anúncio
// com as cores dentro, só vale se todas as cores têm o mesmo preço de tabela.
function precoNaTabela(item: AtivoLido, skus: string[], tabela: Tabela): NaTabela {
  const tipo = item.listing_type_id === "gold_pro" ? "premium" : item.listing_type_id === "gold_special" ? "classico" : null;
  if (!tipo) return { situacao: "outro_tipo" };
  if (skus.length === 0) return { situacao: "sem_sku" };
  const precos = new Set<number>();
  const classicos = new Set<number>();
  const faltando: string[] = [];
  for (const sku of skus) {
    const linha = tabela.get(normalizarSku(sku));
    if (!linha || !(linha[tipo] > 0)) {
      faltando.push(sku);
      continue;
    }
    precos.add(linha[tipo]);
    if (linha.classico > 0) classicos.add(linha.classico);
  }
  if (faltando.length > 0) return { situacao: "fora_da_planilha", faltando };
  if (precos.size !== 1) return { situacao: "cores_diferentes" };
  return { situacao: "ok", preco: [...precos][0], classico: classicos.size === 1 ? [...classicos][0] : null, premium: tipo === "premium" };
}

const mostrarSku = (skus: string[]) => (skus.length === 0 ? null : skus.length === 1 ? skus[0] : `${skus[0]} (+${skus.length - 1})`);

function maiores(exemplos: ExemploDoRaioX[]): ExemploDoRaioX[] {
  return exemplos
    .sort((a, b) => (b.valor ?? 0) - (a.valor ?? 0) || b.unidades30 - a.unidades30)
    .slice(0, EXEMPLOS_POR_ACAO);
}

// --- O retrato de uma loja -----------------------------------------------------

async function montarRetrato(lojaId: number): Promise<RetratoDaLoja> {
  const inicio = Date.now();
  const loja = (await listLojas()).find((l) => l.id === lojaId);
  if (!loja || loja.ml_user_id === null) throw new Error("Essa loja não tem conta do Mercado Livre conectada.");
  const mlUserId = loja.ml_user_id;
  // Falha logo aqui se o acesso da loja ao Mercado Livre caiu: sem isso cada
  // parte falharia sozinha e sairia um retrato vazio com cara de "tudo certo".
  await autorizacao(lojaId);

  const hoje = dataISOBR(new Date());
  const falhas: string[] = [];
  const acoes: AcaoDoRaioX[] = [];
  const parte = async <T>(nome: string, fn: () => Promise<T>): Promise<T | null> => {
    try {
      return await fn();
    } catch (err) {
      console.error(`Raio-x (${loja.nome}): não consegui ler ${nome}:`, err instanceof Error ? err.message : err);
      falhas.push(nome);
      return null;
    }
  };

  const reputacao = await parte("a reputação", () => lerReputacao(lojaId, mlUserId));
  const vendas = await parte("as vendas", () => lerVendas(lojaId, hoje));
  const venda = (itemId: string): VendasPorAnuncio => vendas?.porAnuncio.get(itemId) ?? { unidades30: 0, faturamento30: 0, faturamento90: 0 };
  // "Vendia por mês": a média dos últimos 90 dias.
  const porMes = (ids: string[]) => centavos(ids.reduce((s, id) => s + venda(id).faturamento90, 0) / 3);

  // ---- Parados ----
  let anuncios: AnunciosDoRaioX | null = null;
  const parados = await parte("os anúncios parados", async () => {
    const resumo = await resumoDaRevisao(lojaId);
    const paraRevisar = await buscarCodigos(lojaId, mlUserId, { status: "pending" });
    const porPreco = await listarPausadosPorPreco(lojaId);
    const semEstoque = await listarSemEstoque(lojaId);
    return { resumo, paraRevisar, porPreco, semEstoque };
  });

  // ---- Ativos, promoções e preço ----
  let preco: PrecoDoRaioX | null = null;
  let totalDeAtivos: number | null = null;
  await parte("os preços dos anúncios ativos", async () => {
    const [ids, promocoes, produtos] = await Promise.all([
      listarItensAtivos(lojaId, mlUserId as number),
      lerPromocoes(lojaId, mlUserId),
      listarProdutos(),
    ]);
    totalDeAtivos = ids.length;
    const tabela: Tabela = new Map(produtos.map((p) => [normalizarSku(p.sku), { classico: p.precoClassico, premium: p.precoPremium }]));
    const itens = await lerAtivos(lojaId, ids);
    if (promocoes.semLeitura.length > 0) falhas.push(`${promocoes.semLeitura.length} promoção(ões) no ar`);

    const conta: PrecoDoRaioX = {
      lidos: itens.size,
      comparados: 0,
      naTabela: 0,
      acima: 0,
      abaixo: 0,
      abaixoEmCampanhaDoMl: 0,
      premiumNoPrecoDeClassico: 0,
      semPromocao: 0,
      semPromocaoAcima: 0,
      semSku: 0,
      foraDaPlanilha: 0,
      skusForaDaPlanilha: 0,
      coresComPrecosDiferentes: 0,
    };
    const abaixo: ExemploDoRaioX[] = [];
    const abaixoNoMl: ExemploDoRaioX[] = [];
    const semPromocaoAcima: ExemploDoRaioX[] = [];
    const foraDaPlanilha: ExemploDoRaioX[] = [];
    const skusFaltando = new Set<string>();
    let perda = 0;
    let abaixoEmCampanhaPropria = 0;
    let semPromocaoAcimaQueVendem = 0;

    for (const item of itens.values()) {
      if (item.status && item.status !== "active") continue;
      const skus = skusDoAnuncio(item);
      const promo = promocoes.porAnuncio.get(item.id);
      const riscado = typeof item.original_price === "number" && item.price !== null && item.original_price > item.price;
      const emPromocao = Boolean(promo) || riscado;
      const vendendoA = promo && (item.price === null || promo.preco < item.price) ? promo.preco : item.price;
      if (!emPromocao) conta.semPromocao++;

      const tab = precoNaTabela(item, skus, tabela);
      const v = venda(item.id);
      const base = { itemId: item.id, titulo: item.title, link: item.permalink ?? null, sku: mostrarSku(skus), unidades30: v.unidades30 };

      if (tab.situacao === "sem_sku") {
        conta.semSku++;
        continue;
      }
      if (tab.situacao === "fora_da_planilha") {
        conta.foraDaPlanilha++;
        (tab.faltando ?? []).forEach((s) => skusFaltando.add(normalizarSku(s)));
        foraDaPlanilha.push({ ...base, sku: tab.faltando?.[0] ?? base.sku, preco: vendendoA, tabela: null, valor: v.faturamento30, nota: null });
        continue;
      }
      if (tab.situacao === "cores_diferentes") {
        conta.coresComPrecosDiferentes++;
        continue;
      }
      if (tab.situacao !== "ok" || vendendoA === null) continue;

      conta.comparados++;
      if (vendendoA < tab.preco * (1 - TOLERANCIA)) {
        // Premium vendendo no preço que a tabela dá pro Clássico.
        const noClassico =
          tab.premium && tab.classico !== null && tab.preco > tab.classico * (1 + TOLERANCIA) && Math.abs(vendendoA - tab.classico) <= tab.classico * TOLERANCIA;
        if (noClassico) conta.premiumNoPrecoDeClassico++;
        const falta = centavos((tab.preco - vendendoA) * v.unidades30);
        const exemplo: ExemploDoRaioX = {
          ...base,
          preco: vendendoA,
          tabela: tab.preco,
          valor: falta,
          nota: noClassico
            ? "Premium no preço de Clássico"
            : // Menos de 60% da tabela costuma ser SKU errado no anúncio (lata menor com o SKU da maior), não desconto.
              vendendoA < tab.preco * 0.6
              ? "Diferença grande: confira se o SKU do anúncio está certo"
              : promo
                ? promo.nome
                : riscado
                  ? "Com desconto no anúncio"
                  : "Sem promoção",
        };
        if (promo && promo.tipo !== PROMOCAO_DA_LOJA) {
          conta.abaixoEmCampanhaDoMl++;
          abaixoNoMl.push(exemplo);
        } else {
          conta.abaixo++;
          perda += falta;
          if (promo) abaixoEmCampanhaPropria++;
          abaixo.push(exemplo);
        }
      } else if (vendendoA > tab.preco * (1 + TOLERANCIA)) {
        conta.acima++;
        if (!emPromocao) {
          conta.semPromocaoAcima++;
          if (v.unidades30 > 0) semPromocaoAcimaQueVendem++;
          semPromocaoAcima.push({ ...base, preco: vendendoA, tabela: tab.preco, valor: v.faturamento90, nota: null });
        }
      } else {
        conta.naTabela++;
      }
    }
    conta.skusForaDaPlanilha = skusFaltando.size;
    preco = conta;

    if (conta.abaixo > 0) {
      acoes.push({
        chave: "abaixo_da_tabela",
        titulo: "Vendendo abaixo da tabela",
        quantos: conta.abaixo,
        valor: centavos(perda),
        valorRotulo: "a menos em 30 dias, pela quantidade que vendeu",
        explicacao:
          [
            conta.premiumNoPrecoDeClassico > 0 ? `${conta.premiumNoPrecoDeClassico} são Premium no preço de Clássico` : null,
            abaixoEmCampanhaPropria > 0 ? `${abaixoEmCampanhaPropria} estão assim dentro de campanha própria (acerta na Central de Promoções)` : null,
            conta.abaixo - abaixoEmCampanhaPropria > 0 ? `${conta.abaixo - abaixoEmCampanhaPropria} estão assim no preço do anúncio (acerta no Editar anúncio, aba Preço)` : null,
          ]
            .filter(Boolean)
            .join("; ") + ".",
        destino: abaixoEmCampanhaPropria >= conta.abaixo - abaixoEmCampanhaPropria ? "central_promocoes" : "editar_anuncio",
        semSolucao: null,
        exemplos: maiores(abaixo),
      });
    }
    if (conta.abaixoEmCampanhaDoMl > 0) {
      acoes.push({
        chave: "abaixo_em_campanha_do_ml",
        titulo: "Abaixo da tabela em campanha do Mercado Livre",
        quantos: conta.abaixoEmCampanhaDoMl,
        valor: null,
        valorRotulo: null,
        explicacao: "São ofertas e campanhas do próprio Mercado Livre (12.12, relâmpago...). Pode ser de propósito, e em algumas ele paga parte do desconto. Confira se era pra estar.",
        destino: null,
        semSolucao: "Só conferir",
        exemplos: maiores(abaixoNoMl),
      });
    }
    if (conta.semPromocaoAcima > 0) {
      acoes.push({
        chave: "sem_promocao_acima",
        titulo: "Ativos sem promoção, com o preço acima da tabela",
        quantos: conta.semPromocaoAcima,
        valor: null,
        valorRotulo: null,
        explicacao: `Estão vendendo no preço cheio, que é mais alto que a tabela. ${semPromocaoAcimaQueVendem} deles venderam nos últimos 30 dias. Desconto individual não entra nessa leitura: quem tem pode aparecer aqui.`,
        destino: "central_promocoes",
        semSolucao: null,
        exemplos: maiores(semPromocaoAcima),
      });
    }
    if (conta.foraDaPlanilha + conta.semSku > 0) {
      const semCusto = vendas ? centavos(vendas.resumo.faturamento - vendas.resumo.faturamentoComCusto) : null;
      acoes.push({
        chave: "sem_tabela",
        titulo: "Ativos sem preço e sem custo na Tabela de Preços",
        quantos: conta.foraDaPlanilha + conta.semSku,
        valor: semCusto !== null && semCusto > 0 ? semCusto : null,
        valorRotulo: "vendidos na loja em 30 dias sem custo conhecido",
        explicacao: `${conta.foraDaPlanilha} com SKU que não está na planilha (${conta.skusForaDaPlanilha} SKUs diferentes) e ${conta.semSku} sem SKU. Sem isso não dá pra saber a margem deles.`,
        destino: "editar_anuncio",
        semSolucao: null,
        exemplos: maiores(foraDaPlanilha),
      });
    }
  });

  if (parados) {
    const { resumo, paraRevisar, porPreco, semEstoque } = parados;
    const outras = porPreco.outrosMotivos.reduce((s, m) => s + m.quantos, 0);
    anuncios = {
      ativos: totalDeAtivos ?? 0,
      pausados: resumo.pausados,
      paraRevisar: paraRevisar.length,
      semEstoque: semEstoque.length,
      semEstoqueFull: semEstoque.filter((l) => l.full).length,
      porPreco: porPreco.linhas.length,
      outrasPenalidades: outras,
    };
    if (porPreco.semLeitura > 0) falhas.push(`o motivo da pausa de ${porPreco.semLeitura} anúncio(s)`);

    const deRevisao = (linhas: typeof semEstoque): ExemploDoRaioX[] =>
      maiores(
        linhas.map((l) => ({
          itemId: l.itemId,
          titulo: l.titulo,
          link: l.link,
          sku: l.sku,
          preco: l.preco,
          tabela: l.precoTabela,
          unidades30: venda(l.itemId).unidades30,
          valor: centavos(venda(l.itemId).faturamento90 / 3),
          nota: l.full ? "Full: repõe enviando mercadoria" : l.pausadoPelaLoja ? "Também pausado pela loja" : null,
        }))
      );

    if (semEstoque.length > 0) {
      acoes.push({
        chave: "sem_estoque",
        titulo: "Pausados por falta de estoque",
        quantos: semEstoque.length,
        valor: porMes(semEstoque.map((l) => l.itemId)),
        valorRotulo: "por mês era o que vendiam (média de 90 dias)",
        explicacao: anuncios.semEstoqueFull > 0 ? `${anuncios.semEstoqueFull} são do Full e só voltam enviando mercadoria.` : null,
        destino: "revisar_anuncios",
        semSolucao: null,
        exemplos: deRevisao(semEstoque),
      });
    }
    if (porPreco.linhas.length > 0) {
      acoes.push({
        chave: "preco_atipico",
        titulo: "Pausados por preço atípico",
        quantos: porPreco.linhas.length,
        valor: porMes(porPreco.linhas.map((l) => l.itemId)),
        valorRotulo: "por mês era o que vendiam (média de 90 dias)",
        explicacao: "O Mercado Livre pausou depois de uma mudança brusca de preço. Reativar não muda o preço.",
        destino: "revisar_anuncios",
        semSolucao: null,
        exemplos: deRevisao(porPreco.linhas),
      });
    }
    if (paraRevisar.length > 0) {
      // Desses só se tem o código: o título vem do que a Curva ABC guarda, e só
      // de quem já vendeu.
      const comVenda = paraRevisar.filter((id) => venda(id).faturamento90 > 0);
      const { rows } = await pool
        .query<{ item_id: string; titulo: string }>("SELECT item_id, titulo FROM curva_abc_itens WHERE loja_id = $1 AND item_id = ANY($2)", [lojaId, comVenda])
        .catch(() => ({ rows: [] as Array<{ item_id: string; titulo: string }> }));
      const tituloDe = new Map(rows.map((r) => [r.item_id, r.titulo]));
      acoes.push({
        chave: "para_revisar",
        titulo: "Inativos para revisar (catálogo sugerido e outros)",
        quantos: paraRevisar.length,
        valor: porMes(paraRevisar),
        valorRotulo: "por mês era o que vendiam (média de 90 dias)",
        explicacao: `${comVenda.length} deles venderam nos últimos 90 dias. O painel não resolve esses: o Mercado Livre não dá comando pra isso.`,
        destino: null,
        semSolucao: "Só pelo site do Mercado Livre",
        exemplos: maiores(
          comVenda.map((id) => ({
            itemId: id,
            titulo: tituloDe.get(id) ?? id,
            link: null,
            sku: null,
            preco: null,
            tabela: null,
            unidades30: venda(id).unidades30,
            valor: centavos(venda(id).faturamento90 / 3),
            nota: null,
          }))
        ),
      });
    }
    if (outras > 0) {
      acoes.push({
        chave: "outras_penalidades",
        titulo: "Pausados pelo Mercado Livre por outro motivo",
        quantos: outras,
        valor: null,
        valorRotulo: null,
        explicacao: porPreco.outrosMotivos.map((m) => `${m.quantos}: ${m.motivo.replace(/\.$/, "")}`).join("; ") + ".",
        destino: null,
        semSolucao: "Só pelo site do Mercado Livre",
        exemplos: [],
      });
    }
  } else if (totalDeAtivos !== null) {
    anuncios = { ativos: totalDeAtivos, pausados: 0, paraRevisar: 0, semEstoque: 0, semEstoqueFull: 0, porPreco: 0, outrasPenalidades: 0 };
  }

  // ---- Ads ----
  let ads: AdsDoRaioX | null = null;
  if (vendas) {
    await parte("o gasto com Ads", async () => {
      const resultado = await obterAdsCurvaAbc(lojaId, undefined, vendas.resumo.de, vendas.resumo.ate);
      if (resultado.lojasComFalha.length > 0) throw new Error("a consulta de Ads falhou");
      const semVenda = resultado.anuncios.filter((a) => a.gasto > 0 && venda(a.itemId).unidades30 === 0);
      ads = {
        gasto: centavos(resultado.anuncios.reduce((s, a) => s + a.gasto, 0)),
        receita: centavos(resultado.anuncios.reduce((s, a) => s + a.receitaAds, 0)),
        anunciando: resultado.anuncios.filter((a) => a.ativo).length,
        gastoSemVenda: centavos(semVenda.reduce((s, a) => s + a.gasto, 0)),
        anunciosSemVenda: semVenda.length,
      };
      if (semVenda.length > 0) {
        acoes.push({
          chave: "ads_sem_venda",
          titulo: "Ads gasto em anúncio que não vendeu",
          quantos: semVenda.length,
          valor: ads.gastoSemVenda,
          valorRotulo: "gastos em 30 dias sem nenhuma venda do anúncio",
          explicacao: "Conta venda de qualquer origem, não só a que veio do Ads. Campanha excluída não aparece nessa leitura.",
          destino: "curva_abc",
          semSolucao: null,
          exemplos: maiores(
            semVenda.map((a) => ({
              itemId: a.itemId,
              titulo: a.titulo,
              link: null,
              sku: null,
              preco: null,
              tabela: null,
              unidades30: 0,
              valor: centavos(a.gasto),
              nota: a.ativo ? "Anunciando agora" : "Não está anunciando agora",
            }))
          ),
        });
      }
    });
  }

  if (reputacao?.perguntasSemResposta) {
    acoes.push({
      chave: "perguntas",
      titulo: "Perguntas sem resposta",
      quantos: reputacao.perguntasSemResposta,
      valor: null,
      valorRotulo: null,
      explicacao: null,
      destino: "perguntas",
      semSolucao: null,
      exemplos: [],
    });
  }

  // O que custa mais dinheiro primeiro; o que não tem valor vai depois, pelo tamanho.
  acoes.sort((a, b) => (b.valor ?? -1) - (a.valor ?? -1) || b.quantos - a.quantos);

  return {
    lojaId,
    lojaNome: loja.nome,
    dia: hoje,
    geradoEm: new Date().toISOString(),
    segundos: Math.round((Date.now() - inicio) / 1000),
    falhas,
    reputacao,
    vendas: vendas?.resumo ?? null,
    anuncios,
    preco,
    ads,
    acoes,
  };
}

// --- Guardar, ler e a fila -----------------------------------------------------

const gerando = new Set<number>();
const erros = new Map<number, string>();
let fila: Promise<void> = Promise.resolve();

async function gerarEGuardar(lojaId: number): Promise<void> {
  const retrato = await montarRetrato(lojaId);
  await pool.query(
    `INSERT INTO raio_x_retratos (loja_id, dia, dados, gerado_em)
     VALUES ($1, $2, $3, now())
     ON CONFLICT (loja_id, dia) DO UPDATE SET dados = EXCLUDED.dados, gerado_em = now()`,
    [lojaId, retrato.dia, JSON.stringify(retrato)]
  );
  await pool.query("DELETE FROM raio_x_retratos WHERE dia < CURRENT_DATE - $1::int", [DIAS_GUARDADOS]);
}

// Põe a loja na fila pra montar o retrato. Uma loja por vez; pedir de novo
// enquanto ela está na fila não faz nada.
export function pedirRetrato(lojaId: number): void {
  if (!LOJAS_RAIO_X.includes(lojaId) || gerando.has(lojaId)) return;
  gerando.add(lojaId);
  fila = fila
    .then(() => gerarEGuardar(lojaId))
    .then(
      () => {
        erros.delete(lojaId);
      },
      (err) => {
        console.error(`Raio-x: falha ao montar o retrato da loja ${lojaId}:`, err);
        erros.set(lojaId, err instanceof Error ? err.message : "Não consegui montar o retrato.");
      }
    )
    .finally(() => {
      gerando.delete(lojaId);
    });
}

export async function lerRaioX(): Promise<LojaNoRaioX[]> {
  const lojas = (await listLojas()).filter((l) => LOJAS_RAIO_X.includes(l.id));
  const { rows } = await pool.query<{ loja_id: number; dia: string; dados: RetratoDaLoja }>(
    `SELECT loja_id, to_char(dia, 'YYYY-MM-DD') AS dia, dados
     FROM raio_x_retratos
     WHERE loja_id = ANY($1::int[]) AND dia >= CURRENT_DATE - 9
     ORDER BY loja_id, dia DESC`,
    [lojas.map((l) => l.id)]
  );
  return lojas.map((loja) => {
    const daLoja = rows.filter((r) => r.loja_id === loja.id);
    const atual = daLoja[0] ?? null;
    // O mais antigo dentro dos 7 dias antes do retrato atual.
    const antigos = atual ? daLoja.filter((r) => r.dia < atual.dia && r.dia >= somarDias(atual.dia, -7)) : [];
    const anterior = antigos[antigos.length - 1] ?? null;
    return {
      lojaId: loja.id,
      lojaNome: loja.nome,
      retrato: atual?.dados ?? null,
      anterior: anterior
        ? {
            dia: anterior.dia,
            acoes: Object.fromEntries((anterior.dados.acoes ?? []).map((a) => [a.chave, { quantos: a.quantos, valor: a.valor }])),
          }
        : null,
      gerando: gerando.has(loja.id),
      erro: erros.get(loja.id) ?? null,
    };
  });
}

// Uma vez por dia, de madrugada em diante (a partir das 3h de São Paulo), monta
// o retrato de cada loja que ainda não tem o de hoje. Confere de hora em hora,
// e a primeira conferência é 10 minutos depois de o servidor subir: um deploy
// no meio do dia não refaz o que já foi montado hoje.
const HORA_DE_COMECAR = 3;

async function conferirRetratosDoDia(): Promise<void> {
  const hora = Number(new Intl.DateTimeFormat("en-US", { timeZone: "America/Sao_Paulo", hour: "numeric", hourCycle: "h23" }).format(new Date()));
  if (hora < HORA_DE_COMECAR) return;
  const hoje = dataISOBR(new Date());
  const { rows } = await pool.query<{ loja_id: number }>("SELECT loja_id FROM raio_x_retratos WHERE dia = $1", [hoje]);
  const prontas = new Set(rows.map((r) => r.loja_id));
  const lojas = (await listLojas()).filter((l) => LOJAS_RAIO_X.includes(l.id) && l.ml_user_id !== null);
  for (const loja of lojas) if (!prontas.has(loja.id)) pedirRetrato(loja.id);
}

export function iniciarRaioX(): void {
  const conferir = () => conferirRetratosDoDia().catch((err) => console.error("Raio-x: falha ao conferir os retratos do dia:", err));
  setTimeout(conferir, 10 * 60 * 1000);
  setInterval(conferir, 60 * 60 * 1000);
}
