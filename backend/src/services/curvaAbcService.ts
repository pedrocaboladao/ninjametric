import { pool } from "../db/pool";
import { listLojas } from "./tokenStore";
import { listarVendasFinanceiras, normalizarSku } from "./financeiroService";
import { getAdvertiserId, getAnunciosAds, getCampanhasAds, getEstadoDosItens, comRetentativa } from "./mercadoLivreApi";
import { dataISOBR } from "./dateUtils";

// Curva ABC das vendas do Mercado Livre. O número de cada venda (faturamento e
// margem) é o mesmo do Financeiro — vem de listarVendasFinanceiras —, só que
// guardado por dia numa tabela local (curva_abc_vendas_dia). A classificação
// A/B/C é feita na tela, porque muda com o critério, o agrupamento e os cortes
// que o dono escolhe; aqui só sai a soma por anúncio e SKU no período pedido
// e no período anterior de mesmo tamanho (pra tendência).

// Quanto histórico manter. 180 dias cobrem a comparação "90 dias contra os 90
// anteriores", que é o maior período que a tela oferece.
export const DIAS_HISTORICO = 180;
// Toda rodada regrava os últimos dias: venda recente ainda cancela e o frete
// de um envio novo demora a fechar. Uma vez por dia a revisão é mais longa.
const DIAS_REVISAO_CURTA = 3;
const DIAS_REVISAO_LONGA = 10;
const INTERVALO_MS = 3 * 60 * 60 * 1000;
const ATRASO_PRIMEIRA_RODADA_MS = 6 * 60 * 1000;
// Tamanho máximo de cada busca de histórico (uma loja por vez).
const DIAS_POR_BUSCA = 7;
const PAUSA_ENTRE_BUSCAS_MS = 2000;

const pausa = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Datas "AAAA-MM-DD" no calendário de São Paulo.
function hojeBR(): string {
  return dataISOBR(new Date());
}

export function somarDias(dia: string, n: number): string {
  const [a, m, d] = dia.split("-").map(Number);
  const data = new Date(Date.UTC(a, m - 1, d));
  data.setUTCDate(data.getUTCDate() + n);
  return data.toISOString().slice(0, 10);
}

function diasEntre(de: string, ate: string): number {
  return Math.round((Date.parse(`${ate}T00:00:00Z`) - Date.parse(`${de}T00:00:00Z`)) / 86_400_000) + 1;
}

// --- Gravação (segundo plano) ---

interface Acumulado {
  dia: string;
  itemId: string;
  sku: string;
  unidades: number;
  vendas: number;
  faturamento: number;
  margem: number;
  faturamentoComCusto: number;
}

// Busca as vendas de uma loja no intervalo e regrava esses dias por inteiro.
async function gravarPeriodo(lojaId: number, de: string, ate: string): Promise<void> {
  const { vendas, lojasComFalha } = await listarVendasFinanceiras(lojaId, undefined, de, ate, false, false);
  // Se a busca falhou, não grava nada: marcar o dia como lido com zero venda
  // faria um buraco parecer "dia sem venda" pra sempre.
  if (lojasComFalha.length > 0) throw new Error(`o Mercado Livre não devolveu os pedidos da loja ${lojaId}`);

  const acumulado = new Map<string, Acumulado>();
  const itens = new Map<string, { titulo: string; thumbnail: string | null }>();
  for (const v of vendas) {
    const dia = dataISOBR(new Date(v.dataCriacao));
    if (dia < de || dia > ate) continue;
    const sku = v.sku ? normalizarSku(v.sku).trim().toUpperCase() : "";
    const chave = `${dia}|${v.itemId}|${sku}`;
    const a = acumulado.get(chave) ?? { dia, itemId: v.itemId, sku, unidades: 0, vendas: 0, faturamento: 0, margem: 0, faturamentoComCusto: 0 };
    a.unidades += v.quantidade;
    a.vendas += 1;
    a.faturamento += v.receitaTotal;
    if (v.margemContribuicao !== null) {
      a.margem += v.margemContribuicao;
      a.faturamentoComCusto += v.receitaTotal;
    }
    acumulado.set(chave, a);
    if (!itens.has(v.itemId)) itens.set(v.itemId, { titulo: v.titulo, thumbnail: v.thumbnail });
  }

  const linhas = Array.from(acumulado.values());
  const cliente = await pool.connect();
  try {
    await cliente.query("BEGIN");
    await cliente.query("DELETE FROM curva_abc_vendas_dia WHERE loja_id = $1 AND dia BETWEEN $2 AND $3", [lojaId, de, ate]);
    if (linhas.length > 0) {
      await cliente.query(
        `INSERT INTO curva_abc_vendas_dia
           (loja_id, dia, item_id, sku, unidades, vendas, faturamento, margem, faturamento_com_custo)
         SELECT $1, t.dia::date, t.item_id, t.sku, t.unidades, t.vendas, t.faturamento, t.margem, t.faturamento_com_custo
         FROM unnest($2::text[], $3::text[], $4::text[], $5::int[], $6::int[], $7::numeric[], $8::numeric[], $9::numeric[])
           AS t(dia, item_id, sku, unidades, vendas, faturamento, margem, faturamento_com_custo)`,
        [
          lojaId,
          linhas.map((l) => l.dia),
          linhas.map((l) => l.itemId),
          linhas.map((l) => l.sku),
          linhas.map((l) => l.unidades),
          linhas.map((l) => l.vendas),
          linhas.map((l) => l.faturamento.toFixed(2)),
          linhas.map((l) => l.margem.toFixed(2)),
          linhas.map((l) => l.faturamentoComCusto.toFixed(2)),
        ]
      );
    }
    if (itens.size > 0) {
      const ids = Array.from(itens.keys());
      await cliente.query(
        `INSERT INTO curva_abc_itens (loja_id, item_id, titulo, thumbnail)
         SELECT $1, t.item_id, t.titulo, t.thumbnail
         FROM unnest($2::text[], $3::text[], $4::text[]) AS t(item_id, titulo, thumbnail)
         ON CONFLICT (loja_id, item_id) DO UPDATE
           SET titulo = EXCLUDED.titulo, thumbnail = COALESCE(EXCLUDED.thumbnail, curva_abc_itens.thumbnail), atualizado_em = now()`,
        [lojaId, ids, ids.map((id) => itens.get(id)!.titulo), ids.map((id) => itens.get(id)!.thumbnail)]
      );
    }
    await cliente.query(
      `INSERT INTO curva_abc_dias_lidos (loja_id, dia)
       SELECT $1, d::date FROM generate_series($2::date, $3::date, interval '1 day') AS d
       ON CONFLICT (loja_id, dia) DO UPDATE SET lido_em = now()`,
      [lojaId, de, ate]
    );
    await cliente.query("COMMIT");
  } catch (err) {
    await cliente.query("ROLLBACK");
    throw err;
  } finally {
    cliente.release();
  }
}

async function lojasDoMercadoLivre(): Promise<{ id: number; nome: string }[]> {
  return (await listLojas()).filter((l) => l.ml_user_id !== null).map((l) => ({ id: l.id, nome: l.nome }));
}

async function revisarDiasRecentes(dias: number): Promise<void> {
  const hoje = hojeBR();
  for (const loja of await lojasDoMercadoLivre()) {
    try {
      await gravarPeriodo(loja.id, somarDias(hoje, -(dias - 1)), hoje);
    } catch (err) {
      console.error(`Curva ABC: falha ao revisar os últimos ${dias} dias de ${loja.nome}:`, err);
    }
    await pausa(PAUSA_ENTRE_BUSCAS_MS);
  }
}

let preenchendoHistorico = false;

export function historicoEmAndamento(): boolean {
  return preenchendoHistorico;
}

// Preenche os dias que faltam nos últimos DIAS_HISTORICO, do mais recente pro
// mais antigo e passando por todas as lojas a cada passo — assim os últimos 30
// dias ficam prontos pra todas antes de qualquer uma ir buscar o mês passado.
async function preencherHistorico(): Promise<void> {
  if (preenchendoHistorico) return;
  preenchendoHistorico = true;
  try {
    const hoje = hojeBR();
    const inicio = somarDias(hoje, -(DIAS_HISTORICO - 1));
    const lojas = await lojasDoMercadoLivre();
    const { rows } = await pool.query<{ loja_id: number; dia: string }>(
      `SELECT l.id AS loja_id, to_char(d, 'YYYY-MM-DD') AS dia
       FROM unnest($1::int[]) AS l(id)
       CROSS JOIN generate_series($2::date, $3::date, interval '1 day') AS d
       LEFT JOIN curva_abc_dias_lidos lidos ON lidos.loja_id = l.id AND lidos.dia = d::date
       WHERE lidos.dia IS NULL
       ORDER BY d DESC`,
      [lojas.map((l) => l.id), inicio, hoje]
    );

    // Junta os dias que faltam de cada loja em buscas de até DIAS_POR_BUSCA
    // dias seguidos.
    const buscas: { lojaId: number; de: string; ate: string }[] = [];
    const aberta = new Map<number, { de: string; ate: string }>();
    for (const r of rows) {
      const atual = aberta.get(r.loja_id);
      if (atual && somarDias(atual.de, -1) === r.dia && diasEntre(r.dia, atual.ate) <= DIAS_POR_BUSCA) {
        atual.de = r.dia;
      } else {
        if (atual) buscas.push({ lojaId: r.loja_id, ...atual });
        aberta.set(r.loja_id, { de: r.dia, ate: r.dia });
      }
    }
    for (const [lojaId, b] of aberta) buscas.push({ lojaId, ...b });
    buscas.sort((a, b) => (a.ate < b.ate ? 1 : a.ate > b.ate ? -1 : a.lojaId - b.lojaId));

    if (buscas.length > 0) console.log(`Curva ABC: ${buscas.length} busca(s) de histórico pendente(s).`);
    // Loja que falhou uma vez (token vencido, por exemplo) falharia em todas
    // as buscas dela: pula o resto e tenta de novo na próxima rodada.
    const comFalha = new Set<number>();
    for (const b of buscas) {
      if (comFalha.has(b.lojaId)) continue;
      try {
        await gravarPeriodo(b.lojaId, b.de, b.ate);
      } catch (err) {
        comFalha.add(b.lojaId);
        console.error(`Curva ABC: falha ao buscar o histórico da loja ${b.lojaId} (${b.de} a ${b.ate}):`, err);
      }
      await pausa(PAUSA_ENTRE_BUSCAS_MS);
    }
    if (buscas.length > 0) console.log("Curva ABC: histórico atualizado.");
  } finally {
    preenchendoHistorico = false;
  }
}

// Retrato de cada anúncio: código da família, se está com preço promocional
// agora e o status dele. A família não muda, mas promoção entra e sai — por
// isso a rodada refaz todos (soNovos = false). soNovos = true só completa
// quem ainda não tem retrato nenhum. Anúncio que o Mercado Livre não devolveu
// fica como estava e é tentado de novo na próxima rodada.
async function atualizarEstadoDosAnuncios(lojaId: number, soNovos: boolean): Promise<void> {
  const { rows } = await pool.query<{ item_id: string }>(
    `SELECT item_id FROM curva_abc_itens
     WHERE loja_id = $1 AND atualizado_em > now() - interval '${DIAS_HISTORICO + 20} days'
       ${soNovos ? "AND estado_em IS NULL" : ""}`,
    [lojaId]
  );
  if (rows.length === 0) return;
  const estados = await getEstadoDosItens(
    lojaId,
    rows.map((r) => r.item_id)
  );
  if (estados.size === 0) return;
  const ids = Array.from(estados.keys());
  const de = (campo: (e: NonNullable<ReturnType<typeof estados.get>>) => unknown) => ids.map((id) => campo(estados.get(id)!));
  await pool.query(
    `UPDATE curva_abc_itens i
     SET familia_id = t.familia_id, familia_verificada = true, preco = t.preco, preco_cheio = t.preco_cheio,
         em_promocao = (t.preco_cheio IS NOT NULL AND t.preco IS NOT NULL AND t.preco_cheio > t.preco),
         status_anuncio = t.status, estado_em = now()
     FROM unnest($2::text[], $3::text[], $4::numeric[], $5::numeric[], $6::text[])
       AS t(item_id, familia_id, preco, preco_cheio, status)
     WHERE i.loja_id = $1 AND i.item_id = t.item_id`,
    [lojaId, ids, de((e) => e.familiaId), de((e) => e.preco), de((e) => e.precoCheio), de((e) => e.status)]
  );
}

async function atualizarEstadoDeTodasAsLojas(soNovos: boolean): Promise<void> {
  for (const loja of await lojasDoMercadoLivre()) {
    try {
      await atualizarEstadoDosAnuncios(loja.id, soNovos);
    } catch (err) {
      console.error(`Curva ABC: falha ao atualizar o estado dos anúncios de ${loja.nome}:`, err);
    }
  }
}

let rodando = false;
let ultimaRevisaoLonga = 0;

// Uma rodada completa: regrava os dias recentes de todas as lojas e depois
// preenche o que falta do histórico.
export async function executarRodadaCurvaAbc(): Promise<void> {
  if (rodando) return;
  rodando = true;
  try {
    // O estado dos anúncios vem primeiro: é rápido, e "está em promoção agora"
    // não pode ficar esperando a revisão das vendas.
    await atualizarEstadoDeTodasAsLojas(false);
    const longa = Date.now() - ultimaRevisaoLonga > 24 * 60 * 60 * 1000;
    await revisarDiasRecentes(longa ? DIAS_REVISAO_LONGA : DIAS_REVISAO_CURTA);
    if (longa) ultimaRevisaoLonga = Date.now();
    // Depois de cada etapa, só os anúncios que acabaram de aparecer: o
    // histórico pode levar horas, e eles não precisam esperar a próxima rodada.
    await atualizarEstadoDeTodasAsLojas(true);
    await preencherHistorico();
    await atualizarEstadoDeTodasAsLojas(true);
  } catch (err) {
    console.error("Curva ABC: falha na rodada:", err);
  } finally {
    rodando = false;
  }
}

export function iniciarCurvaAbc(): void {
  // Espera os outros agendadores do index.ts passarem a rajada de subida.
  setTimeout(executarRodadaCurvaAbc, ATRASO_PRIMEIRA_RODADA_MS);
  setInterval(executarRodadaCurvaAbc, INTERVALO_MS);
}

// --- Leitura pra tela ---

export interface LinhaCurvaAbc {
  lojaId: number;
  lojaNome: string;
  itemId: string;
  sku: string | null;
  titulo: string;
  thumbnail: string | null;
  // Código da família do anúncio no Mercado Livre (liga as cores do mesmo
  // produto). null = sem família ou ainda não consultado.
  familiaId: string | null;
  // Retrato do anúncio na última rodada (a cada 3h). emPromocao = está com
  // preço promocional agora (preço cheio riscado); null = ainda não consultado.
  emPromocao: boolean | null;
  precoAtual: number | null;
  precoCheio: number | null;
  statusAnuncio: string | null;
  unidades: number;
  vendas: number;
  faturamento: number;
  margem: number;
  faturamentoComCusto: number;
  unidadesAnterior: number;
  faturamentoAnterior: number;
  // Último dia com venda dentro dos dois períodos (atual + anterior).
  ultimaVenda: string;
}

export interface CoberturaLoja {
  lojaId: number;
  lojaNome: string;
  diasLidos: number;
  diasLidosAnterior: number;
}

export interface ResultadoCurvaAbc {
  periodo: { de: string; ate: string; dias: number };
  anterior: { de: string; ate: string };
  linhas: LinhaCurvaAbc[];
  // Quantos dias de cada loja já estão gravados no período e no anterior — a
  // tela avisa quando o histórico ainda está incompleto.
  cobertura: CoberturaLoja[];
  historicoEmAndamento: boolean;
}

export async function obterCurvaAbc(
  lojaIdFiltro: number | undefined,
  lojasPermitidas: number[] | undefined,
  de: string,
  ate: string
): Promise<ResultadoCurvaAbc> {
  const lojas = (await lojasDoMercadoLivre()).filter(
    (l) => (lojaIdFiltro === undefined || l.id === lojaIdFiltro) && (lojasPermitidas === undefined || lojasPermitidas.includes(l.id))
  );
  const ids = lojas.map((l) => l.id);
  const dias = diasEntre(de, ate);
  const anteriorAte = somarDias(de, -1);
  const anteriorDe = somarDias(de, -dias);

  const [{ rows }, { rows: lidos }] = await Promise.all([
    pool.query<{
      loja_id: number;
      item_id: string;
      sku: string;
      titulo: string | null;
      thumbnail: string | null;
      familia_id: string | null;
      em_promocao: boolean | null;
      preco: string | null;
      preco_cheio: string | null;
      status_anuncio: string | null;
      unidades: string;
      vendas: string;
      faturamento: string;
      margem: string;
      faturamento_com_custo: string;
      unidades_anterior: string;
      faturamento_anterior: string;
      ultima_venda: string;
    }>(
      `SELECT v.loja_id, v.item_id, v.sku, i.titulo, i.thumbnail, i.familia_id,
              i.em_promocao, i.preco, i.preco_cheio, i.status_anuncio,
              COALESCE(SUM(v.unidades) FILTER (WHERE v.dia >= $3), 0) AS unidades,
              COALESCE(SUM(v.vendas) FILTER (WHERE v.dia >= $3), 0) AS vendas,
              COALESCE(SUM(v.faturamento) FILTER (WHERE v.dia >= $3), 0) AS faturamento,
              COALESCE(SUM(v.margem) FILTER (WHERE v.dia >= $3), 0) AS margem,
              COALESCE(SUM(v.faturamento_com_custo) FILTER (WHERE v.dia >= $3), 0) AS faturamento_com_custo,
              COALESCE(SUM(v.unidades) FILTER (WHERE v.dia < $3), 0) AS unidades_anterior,
              COALESCE(SUM(v.faturamento) FILTER (WHERE v.dia < $3), 0) AS faturamento_anterior,
              to_char(MAX(v.dia), 'YYYY-MM-DD') AS ultima_venda
       FROM curva_abc_vendas_dia v
       LEFT JOIN curva_abc_itens i ON i.loja_id = v.loja_id AND i.item_id = v.item_id
       WHERE v.loja_id = ANY($1::int[]) AND v.dia BETWEEN $2 AND $4
       GROUP BY v.loja_id, v.item_id, v.sku, i.titulo, i.thumbnail, i.familia_id,
                i.em_promocao, i.preco, i.preco_cheio, i.status_anuncio`,
      [ids, anteriorDe, de, ate]
    ),
    pool.query<{ loja_id: number; atual: string; anterior: string }>(
      `SELECT loja_id,
              COUNT(*) FILTER (WHERE dia >= $3) AS atual,
              COUNT(*) FILTER (WHERE dia < $3) AS anterior
       FROM curva_abc_dias_lidos
       WHERE loja_id = ANY($1::int[]) AND dia BETWEEN $2 AND $4
       GROUP BY loja_id`,
      [ids, anteriorDe, de, ate]
    ),
  ]);

  const nomePorLoja = new Map(lojas.map((l) => [l.id, l.nome]));
  const lidosPorLoja = new Map(lidos.map((l) => [l.loja_id, l]));

  return {
    periodo: { de, ate, dias },
    anterior: { de: anteriorDe, ate: anteriorAte },
    linhas: rows.map((r) => ({
      lojaId: r.loja_id,
      lojaNome: nomePorLoja.get(r.loja_id) ?? "",
      itemId: r.item_id,
      sku: r.sku || null,
      titulo: r.titulo ?? r.item_id,
      thumbnail: r.thumbnail,
      familiaId: r.familia_id,
      emPromocao: r.em_promocao,
      precoAtual: r.preco === null ? null : Number(r.preco),
      precoCheio: r.preco_cheio === null ? null : Number(r.preco_cheio),
      statusAnuncio: r.status_anuncio,
      unidades: Number(r.unidades),
      vendas: Number(r.vendas),
      faturamento: Number(r.faturamento),
      margem: Number(r.margem),
      faturamentoComCusto: Number(r.faturamento_com_custo),
      unidadesAnterior: Number(r.unidades_anterior),
      faturamentoAnterior: Number(r.faturamento_anterior),
      ultimaVenda: r.ultima_venda,
    })),
    cobertura: lojas.map((l) => ({
      lojaId: l.id,
      lojaNome: l.nome,
      diasLidos: Number(lidosPorLoja.get(l.id)?.atual ?? 0),
      diasLidosAnterior: Number(lidosPorLoja.get(l.id)?.anterior ?? 0),
    })),
    historicoEmAndamento: preenchendoHistorico,
  };
}

// --- Ads por anúncio: gasto do período e se está anunciando agora ---
// Diferente das vendas, o Ads é consultado ao vivo (com cache): o Mercado
// Livre devolve os números já somados pro intervalo pedido, e guardar dia a
// dia e somar depois dá diferença contra o número oficial (ver o comentário de
// calcularGastoAdsPorLoja em adsService.ts). Por isso tem rota própria — a
// tela mostra a curva na hora e encaixa o Ads quando ele chega.
// Limitação conhecida: campanha EXCLUÍDA some dessa consulta, então o gasto
// dela não aparece aqui.

export interface AdsDoAnuncio {
  lojaId: number;
  lojaNome: string;
  itemId: string;
  titulo: string;
  gasto: number;
  // Vendas que o próprio Mercado Livre atribui ao anúncio pago (diretas + indiretas).
  receitaAds: number;
  cliques: number;
  impressoes: number;
  // Anunciando agora: o anúncio está ativo dentro de uma campanha ativa. Os
  // outros estados do ML (idle = fora de campanha, hold = parado, paused) e
  // anúncio ativo em campanha pausada contam como "não está anunciando".
  ativo: boolean;
  // Campanhas ativas em que ele está anunciando (normalmente uma).
  campanhas: string[];
}

export interface ResultadoAdsCurvaAbc {
  // familiaId e emPromocao vêm do retrato gravado do anúncio (curva_abc_itens).
  anuncios: Array<AdsDoAnuncio & { familiaId: string | null; emPromocao: boolean | null }>;
  // Lojas em que a consulta de Ads falhou — o gasto delas ficou de fora.
  lojasComFalha: string[];
}

const CACHE_ADS_TTL_MS = 30 * 60 * 1000;
const cacheAds = new Map<string, { anuncios: AdsDoAnuncio[]; expiraEm: number }>();

async function adsDaLoja(loja: { id: number; nome: string }, de: string, ate: string): Promise<AdsDoAnuncio[]> {
  const chave = `${loja.id}|${de}|${ate}`;
  const emCache = cacheAds.get(chave);
  if (emCache && emCache.expiraEm > Date.now()) return emCache.anuncios;

  const advertiserId = await getAdvertiserId(loja.id);
  // Loja que nunca abriu o Product Ads: não é falha, só não tem Ads.
  const [linhas, campanhas] =
    advertiserId === null
      ? [[], []]
      : await Promise.all([
          comRetentativa(() => getAnunciosAds(loja.id, advertiserId, de, ate)),
          comRetentativa(() => getCampanhasAds(loja.id, advertiserId, de, ate)),
        ]);
  const campanhaPorId = new Map(campanhas.map((c) => [c.id, c]));

  // O mesmo anúncio pode vir em mais de uma linha (campanhas diferentes).
  const porItem = new Map<string, AdsDoAnuncio>();
  for (const a of linhas) {
    const atual = porItem.get(a.item_id) ?? {
      lojaId: loja.id,
      lojaNome: loja.nome,
      itemId: a.item_id,
      titulo: a.title,
      gasto: 0,
      receitaAds: 0,
      cliques: 0,
      impressoes: 0,
      ativo: false,
      campanhas: [],
    };
    atual.gasto += a.metrics?.cost ?? 0;
    atual.receitaAds += a.metrics?.total_amount ?? 0;
    atual.cliques += a.metrics?.clicks ?? 0;
    atual.impressoes += a.metrics?.prints ?? 0;
    const campanha = campanhaPorId.get(a.campaign_id);
    if (a.status === "active" && campanha?.status === "active") {
      atual.ativo = true;
      if (!atual.campanhas.includes(campanha.name)) atual.campanhas.push(campanha.name);
    }
    porItem.set(a.item_id, atual);
  }
  // A consulta devolve TODOS os anúncios da conta, a maioria fora de campanha
  // e sem gasto: só interessa quem gastou no período ou está anunciando agora.
  const anuncios = Array.from(porItem.values()).filter((a) => a.gasto > 0 || a.ativo);

  // Anúncio que gastou Ads mas nunca vendeu no histórico ainda não está na
  // tabela de itens: entra aqui pra também ganhar família e sinal de promoção.
  // A busca desse retrato roda solta — quem pediu o Ads não espera por ela, o
  // dado aparece na próxima vez que a tela carregar.
  const comGasto = anuncios.filter((a) => a.gasto > 0);
  if (comGasto.length > 0) {
    await pool.query(
      `INSERT INTO curva_abc_itens (loja_id, item_id, titulo)
       SELECT $1, t.item_id, t.titulo FROM unnest($2::text[], $3::text[]) AS t(item_id, titulo)
       ON CONFLICT (loja_id, item_id) DO UPDATE SET atualizado_em = now()`,
      [loja.id, comGasto.map((a) => a.itemId), comGasto.map((a) => a.titulo)]
    );
    atualizarEstadoDosAnuncios(loja.id, true).catch((err) =>
      console.error(`Curva ABC: falha ao atualizar o estado dos anúncios de ${loja.nome}:`, err)
    );
  }

  // O cache não apaga sozinho: aproveita a gravação pra tirar o que venceu.
  for (const [k, v] of cacheAds) {
    if (v.expiraEm <= Date.now()) cacheAds.delete(k);
  }
  cacheAds.set(chave, { anuncios, expiraEm: Date.now() + CACHE_ADS_TTL_MS });
  return anuncios;
}

export async function obterAdsCurvaAbc(
  lojaIdFiltro: number | undefined,
  lojasPermitidas: number[] | undefined,
  de: string,
  ate: string
): Promise<ResultadoAdsCurvaAbc> {
  const lojas = (await lojasDoMercadoLivre()).filter(
    (l) => (lojaIdFiltro === undefined || l.id === lojaIdFiltro) && (lojasPermitidas === undefined || lojasPermitidas.includes(l.id))
  );
  const anuncios: AdsDoAnuncio[] = [];
  const lojasComFalha: string[] = [];
  // Algumas lojas por vez: cada uma é uma consulta paginada no Mercado Livre
  // (medido: ~6s por loja com ~500 anúncios em campanha).
  let proxima = 0;
  await Promise.all(
    Array.from({ length: Math.min(6, lojas.length) }, async () => {
      while (proxima < lojas.length) {
        const loja = lojas[proxima++];
        try {
          anuncios.push(...(await adsDaLoja(loja, de, ate)));
        } catch (err) {
          console.error(`Curva ABC: falha ao buscar o Ads de ${loja.nome}:`, err);
          lojasComFalha.push(loja.nome);
        }
      }
    })
  );
  // O retrato do anúncio é lido do banco a cada resposta (não fica no cache do
  // Ads): ele pode ter chegado depois que o gasto foi guardado.
  const { rows } = await pool.query<{ loja_id: number; item_id: string; familia_id: string | null; em_promocao: boolean | null }>(
    "SELECT loja_id, item_id, familia_id, em_promocao FROM curva_abc_itens WHERE loja_id = ANY($1::int[]) AND estado_em IS NOT NULL",
    [lojas.map((l) => l.id)]
  );
  const retratoPorItem = new Map(rows.map((r) => [`${r.loja_id}:${r.item_id}`, r]));
  return {
    anuncios: anuncios.map((a) => {
      const retrato = retratoPorItem.get(`${a.lojaId}:${a.itemId}`);
      return { ...a, familiaId: retrato?.familia_id ?? null, emPromocao: retrato?.em_promocao ?? null };
    }),
    lojasComFalha,
  };
}
