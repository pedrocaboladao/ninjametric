import { pool } from "../db/pool";
import { listLojas } from "./tokenStore";
import {
  getAdvertiserId,
  buscarAdvertiserId,
  getCampanhasAds,
  getDiarioAds,
  MlCampanhaAds,
  comRetentativa,
} from "./mercadoLivreApi";
import { janelaHoje, chaveJanelaDoDia, dataISOBR } from "./dateUtils";

export interface CampanhaAds {
  lojaId: number;
  lojaNome: string;
  campanhaId: number;
  nome: string;
  status: string;
  orcamento: number;
  acosMeta: number;
  // Meta capturada no snapshot mais antigo dentro do período consultado —
  // só vem preenchida quando é diferente da meta atual (acosMeta), pra
  // avisar que a meta mudou em algum momento durante o período em vez de
  // mostrar sempre a meta "de agora" como se tivesse valido o período todo.
  acosMetaAnterior: number | null;
  cliques: number;
  impressoes: number;
  custo: number;
  cpc: number;
  vendasDiretas: number;
  vendasIndiretas: number;
  vendasTotais: number;
  // Pedidos que o Mercado Livre credita à campanha (diretos + indiretos).
  pedidos: number;
  acos: number;
}

function mapearCampanha(
  lojaId: number,
  lojaNome: string,
  c: MlCampanhaAds,
  acosMetaAnterior: number | null
): CampanhaAds {
  return {
    lojaId,
    lojaNome,
    campanhaId: c.id,
    nome: c.name,
    status: c.status,
    orcamento: c.budget,
    acosMeta: c.acos_target,
    acosMetaAnterior: acosMetaAnterior !== null && acosMetaAnterior !== c.acos_target ? acosMetaAnterior : null,
    cliques: c.metrics.clicks,
    impressoes: c.metrics.prints,
    custo: c.metrics.cost,
    cpc: c.metrics.cpc,
    vendasDiretas: c.metrics.direct_amount,
    vendasIndiretas: c.metrics.indirect_amount,
    vendasTotais: c.metrics.total_amount,
    pedidos: (c.metrics.direct_items_quantity ?? 0) + (c.metrics.indirect_items_quantity ?? 0),
    acos: c.metrics.acos,
  };
}

// Busca, pra cada campanha, a meta capturada no snapshot MAIS ANTIGO dentro
// do período consultado — representa a meta que estava valendo no começo
// da janela. Comparado com a meta atual (que a API sempre devolve "de
// agora"), dá pra perceber quando o usuário mudou a meta no meio do
// período, em vez de aplicar retroativamente a meta atual pro período
// inteiro (foi exatamente essa confusão que gerou uma análise errada antes
// dessa feature existir).
async function obterMetaAntigaPorCampanha(
  lojaIds: number[],
  dataInicio: string,
  dataFim: string
): Promise<Map<string, number>> {
  if (lojaIds.length === 0) return new Map();
  const { rows } = await pool.query<{ loja_id: number; campanha_id: string; acos_meta: string | null }>(
    `SELECT DISTINCT ON (loja_id, campanha_id) loja_id, campanha_id, acos_meta
     FROM ads_gasto_diario
     WHERE loja_id = ANY($1) AND data BETWEEN $2 AND $3 AND acos_meta IS NOT NULL
     ORDER BY loja_id, campanha_id, data ASC`,
    [lojaIds, dataInicio, dataFim]
  );
  const mapa = new Map<string, number>();
  for (const r of rows) {
    mapa.set(`${r.loja_id}-${r.campanha_id}`, Number(r.acos_meta));
  }
  return mapa;
}

// Cache curto — mesma lógica do Financeiro: janela de 15 min, com opção de
// forçar (botão "Atualizar" na tela).
//
// O cache é POR LOJA (e período), e leitura que falhou não fica guardada como
// "loja sem campanha". Antes o resultado do conjunto inteiro era guardado por
// 15 min mesmo quando o Mercado Livre tinha falhado pra uma das lojas: a loja
// aparecia zerada na Gestão de Ads e o Diretor de Ads respondia, com toda a
// confiança, que ela não estava gastando nada — e repetir a pergunta não
// adiantava até os 15 min passarem (09/12/2026, Hangar). A falha fica só
// 1 min, pra uma tela aberta não martelar o Mercado Livre a cada clique.
const CACHE_TTL_MS = 15 * 60 * 1000;
const CACHE_FALHA_TTL_MS = 60 * 1000;
interface EntradaCacheLoja {
  campanhas: CampanhaAds[];
  falhou: boolean;
  expiraEm: number;
}
const cachePorLoja = new Map<string, EntradaCacheLoja>();

function limparCacheVencido(): void {
  if (cachePorLoja.size < 2000) return;
  const agora = Date.now();
  for (const [chave, entrada] of cachePorLoja) {
    if (entrada.expiraEm <= agora) cachePorLoja.delete(chave);
  }
}

export interface LojaComFalhaAds {
  id: number;
  nome: string;
}

export interface CampanhasAdsComFalhas {
  campanhas: CampanhaAds[];
  // Lojas em que a leitura no Mercado Livre falhou agora. As campanhas delas
  // NÃO estão em "campanhas": quem mostra o resultado precisa dizer que a
  // leitura falhou, em vez de tratar como gasto zero.
  lojasComFalha: LojaComFalhaAds[];
}

export async function listarCampanhasAdsComFalhas(
  lojaIdFiltro?: number,
  lojasPermitidas?: number[],
  dataInicio?: string,
  dataFim?: string,
  forcarAtualizacao = false
): Promise<CampanhasAdsComFalhas> {
  const lojas = (await listLojas()).filter(
    (l) =>
      l.ml_user_id !== null &&
      (lojaIdFiltro === undefined || l.id === lojaIdFiltro) &&
      (lojasPermitidas === undefined || lojasPermitidas.includes(l.id))
  );

  const hoje = new Date().toISOString().slice(0, 10);
  const seteDiasAtras = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const dateFrom = dataInicio ?? seteDiasAtras;
  const dateTo = dataFim ?? hoje;
  const chave = (lojaId: number) => `${lojaId}|${dateFrom}|${dateTo}`;

  const agora = Date.now();
  const aBuscar = lojas.filter((l) => {
    const guardado = cachePorLoja.get(chave(l.id));
    return forcarAtualizacao || !guardado || guardado.expiraEm <= agora;
  });

  if (aBuscar.length > 0) {
    const metaAnteriorPorCampanha = await obterMetaAntigaPorCampanha(
      aBuscar.map((l) => l.id),
      dateFrom,
      dateTo
    );

    await Promise.all(
      aBuscar.map(async (loja) => {
        try {
          const advertiserId = await buscarAdvertiserId(loja.id);
          const campanhas =
            advertiserId === null
              ? []
              : (await comRetentativa(() => getCampanhasAds(loja.id, advertiserId, dateFrom, dateTo))).map((c) =>
                  mapearCampanha(loja.id, loja.nome, c, metaAnteriorPorCampanha.get(`${loja.id}-${c.id}`) ?? null)
                );
          cachePorLoja.set(chave(loja.id), { campanhas, falhou: false, expiraEm: Date.now() + CACHE_TTL_MS });
        } catch (err) {
          // Já tentou de novo (comRetentativa). A loja segue sem campanhas
          // nesta resposta, mas marcada como falha — e não como "sem gasto".
          console.error(`Erro ao buscar campanhas de Ads da loja ${loja.id} (${loja.nome}) após retentativa:`, err);
          cachePorLoja.set(chave(loja.id), { campanhas: [], falhou: true, expiraEm: Date.now() + CACHE_FALHA_TTL_MS });
        }
      })
    );
    limparCacheVencido();
  }

  const campanhas: CampanhaAds[] = [];
  const lojasComFalha: LojaComFalhaAds[] = [];
  for (const loja of lojas) {
    const guardado = cachePorLoja.get(chave(loja.id));
    if (!guardado) continue;
    if (guardado.falhou) lojasComFalha.push({ id: loja.id, nome: loja.nome });
    else campanhas.push(...guardado.campanhas);
  }
  return { campanhas, lojasComFalha };
}

// Só as campanhas, pra quem não distingue "falhou" de "vazio" (telas e somas
// que já existiam). Quem responde ao dono com base nisso usa a versão acima.
export async function listarCampanhasAds(
  lojaIdFiltro?: number,
  lojasPermitidas?: number[],
  dataInicio?: string,
  dataFim?: string,
  forcarAtualizacao = false
): Promise<CampanhaAds[]> {
  const { campanhas } = await listarCampanhasAdsComFalhas(
    lojaIdFiltro,
    lojasPermitidas,
    dataInicio,
    dataFim,
    forcarAtualizacao
  );
  return campanhas;
}

// ===== Diagnóstico de esgotamento de orçamento =====
//
// A API de Ads só dá métricas POR DIA (não existe granularidade por hora),
// mas dá pra detectar o efeito prático que o dono sente ("o Ads rende menos
// à tarde"): campanha com orçamento DIÁRIO que esgota cedo some do leilão
// pelo resto do dia. Comparando o gasto de cada dia com o orçamento diário
// da campanha, dia em que o gasto encosta no orçamento (>= 90%) = dia em
// que a campanha quase certamente parou antes da meia-noite.
//
// Busca as métricas dia a dia AO VIVO (uma chamada por dia por loja) em vez
// de usar o retrato salvo (ads_gasto_diario), porque o retrato tem uma
// imprecisão sistemática de ~9% (documentada em obterGastoAdsHistorico) que
// bagunçaria exatamente a comparação com o teto do orçamento. Dias passados
// não mudam, então o resultado fica em cache por 6h.

export interface DiagnosticoOrcamento {
  lojaId: number;
  lojaNome: string;
  campanhaId: number;
  nome: string;
  orcamento: number;
  acosMeta: number;
  // ACOS agregado dos dias analisados (custo/vendas) — null sem venda.
  acosPeriodo: number | null;
  diasAnalisados: number;
  diasEsgotados: number;
  utilizacaoMedia: number;
  custoTotal: number;
  vendasTotais: number;
}

const LIMIAR_DIA_ESGOTADO = 0.9;
const DIAS_DIAGNOSTICO = 14;
const CACHE_DIAGNOSTICO_TTL_MS = 6 * 60 * 60 * 1000;
const cacheDiagnostico = new Map<string, { data: DiagnosticoOrcamento[]; expiraEm: number }>();

async function comConcorrenciaLimitada<T, R>(itens: T[], limite: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const resultados: R[] = new Array(itens.length);
  let indice = 0;
  async function worker() {
    while (indice < itens.length) {
      const i = indice++;
      resultados[i] = await fn(itens[i]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limite, itens.length) }, worker));
  return resultados;
}

export async function diagnosticarEsgotamentoOrcamento(
  lojaIdFiltro?: number,
  lojasPermitidas?: number[]
): Promise<DiagnosticoOrcamento[]> {
  const lojas = (await listLojas()).filter(
    (l) =>
      l.ml_user_id !== null &&
      (lojaIdFiltro === undefined || l.id === lojaIdFiltro) &&
      (lojasPermitidas === undefined || lojasPermitidas.includes(l.id))
  );

  const hoje = dataISOBR(new Date());
  const chaveCache = `${lojas
    .map((l) => l.id)
    .sort((a, b) => a - b)
    .join(",")}|${hoje}`;
  const emCache = cacheDiagnostico.get(chaveCache);
  if (emCache && emCache.expiraEm > Date.now()) {
    return emCache.data;
  }

  // Últimos 14 dias COMPLETOS (ontem pra trás) — hoje fica de fora porque o
  // dia ainda não acabou: gasto parcial baixo pareceria "não esgotou".
  const dias: string[] = [];
  for (let i = DIAS_DIAGNOSTICO; i >= 1; i--) {
    dias.push(dataISOBR(new Date(Date.now() - i * 24 * 60 * 60 * 1000)));
  }

  interface Acumulado {
    lojaId: number;
    lojaNome: string;
    campanhaId: number;
    nome: string;
    orcamento: number;
    acosMeta: number;
    status: string;
    custosPorDia: number[];
    vendasTotais: number;
  }
  const porCampanha = new Map<string, Acumulado>();

  for (const loja of lojas) {
    const advertiserId = await getAdvertiserId(loja.id).catch(() => null);
    if (advertiserId === null) continue;

    const porDia = await comConcorrenciaLimitada(dias, 4, (dia) =>
      getCampanhasAds(loja.id, advertiserId, dia, dia).catch((): MlCampanhaAds[] => [])
    );

    porDia.forEach((campanhasDoDia) => {
      for (const c of campanhasDoDia) {
        if (c.metrics.cost <= 0) continue;
        const chave = `${loja.id}-${c.id}`;
        const atual = porCampanha.get(chave) ?? {
          lojaId: loja.id,
          lojaNome: loja.nome,
          campanhaId: c.id,
          nome: c.name,
          orcamento: c.budget,
          acosMeta: c.acos_target,
          status: c.status,
          custosPorDia: [],
          vendasTotais: 0,
        };
        atual.custosPorDia.push(c.metrics.cost);
        atual.vendasTotais += c.metrics.total_amount;
        // budget/status/nome são a configuração ATUAL (a API devolve sempre
        // "de agora", igual em qualquer dia consultado) — sobrescreve tanto
        // faz, fica o mais recente.
        atual.orcamento = c.budget;
        atual.acosMeta = c.acos_target;
        atual.status = c.status;
        atual.nome = c.name;
        porCampanha.set(chave, atual);
      }
    });
  }

  const resultado: DiagnosticoOrcamento[] = [];
  for (const a of porCampanha.values()) {
    // Só campanha ativa com orçamento e amostra mínima — 3 dias com gasto já
    // separam "esgota sempre" de ruído de um dia atípico.
    if (a.status !== "active" || a.orcamento <= 0 || a.custosPorDia.length < 3) continue;

    const diasEsgotados = a.custosPorDia.filter((c) => c >= a.orcamento * LIMIAR_DIA_ESGOTADO).length;
    const utilizacaoMedia =
      (a.custosPorDia.reduce((s, c) => s + c / a.orcamento, 0) / a.custosPorDia.length) * 100;
    const custoTotal = a.custosPorDia.reduce((s, c) => s + c, 0);

    resultado.push({
      lojaId: a.lojaId,
      lojaNome: a.lojaNome,
      campanhaId: a.campanhaId,
      nome: a.nome,
      orcamento: a.orcamento,
      acosMeta: a.acosMeta,
      acosPeriodo: a.vendasTotais > 0 ? (custoTotal / a.vendasTotais) * 100 : null,
      diasAnalisados: a.custosPorDia.length,
      diasEsgotados,
      utilizacaoMedia,
      custoTotal,
      vendasTotais: a.vendasTotais,
    });
  }

  resultado.sort(
    (x, y) => y.diasEsgotados / y.diasAnalisados - x.diasEsgotados / x.diasAnalisados || y.utilizacaoMedia - x.utilizacaoMedia
  );

  cacheDiagnostico.set(chaveCache, { data: resultado, expiraEm: Date.now() + CACHE_DIAGNOSTICO_TTL_MS });
  return resultado;
}

// Captura o gasto de hoje de cada campanha (de todas as lojas autorizadas) e
// guarda no banco — chamado periodicamente (ver iniciarSnapshotAds). O
// Mercado Livre "esquece" o gasto de campanhas excluídas na API de
// campanhas; guardando aqui antes disso acontecer, o histórico sobrevive.
//
// Captura também o dia de ontem: a última captura do dia é às 20h, então o que
// era gasto das 20h à meia-noite nunca entrava no retrato. Medido em 17/12/2026,
// faltavam de 20% a 35% do gasto de cada loja (na Hangar, R$ 16,6 mil guardados
// contra R$ 23,2 mil de verdade em 7 dias).
export async function capturarGastoAdsDoDia(): Promise<void> {
  const hoje = janelaHoje().agora.slice(0, 10);
  const ontem = new Date(Date.parse(`${hoje}T00:00:00Z`) - 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const lojas = (await listLojas()).filter((l) => l.ml_user_id !== null);

  for (const loja of lojas) {
    try {
      const advertiserId = await getAdvertiserId(loja.id);
      if (advertiserId === null) continue;
      // Em ontem a meta guardada não muda: a API só devolve a meta de agora.
      for (const dia of [ontem, hoje]) {
        const campanhas = await getCampanhasAds(loja.id, advertiserId, dia, dia);
        for (const c of campanhas) {
          await pool.query(
            `INSERT INTO ads_gasto_diario (loja_id, campanha_id, data, nome, custo, acos_meta, atualizado_em)
             VALUES ($1, $2, $3, $4, $5, $6, now())
             ON CONFLICT (loja_id, campanha_id, data) DO UPDATE
               SET custo = $5, nome = $4, atualizado_em = now(),
                   acos_meta = CASE WHEN $7 THEN $6 ELSE ads_gasto_diario.acos_meta END`,
            [loja.id, c.id, dia, c.name, c.metrics.cost, c.acos_target, dia === hoje]
          );
        }
      }
    } catch (err) {
      console.error(`Erro ao capturar snapshot de ads da loja ${loja.id}:`, err);
    }
    // Separado do retrato por campanha: uma falha aqui não desfaz o de cima.
    try {
      await guardarGastoDaLojaPorDia(loja.id, somarDias(hoje, -(DIAS_REGRAVADOS - 1)), hoje);
    } catch (err) {
      console.error(`Erro ao guardar o gasto de Ads por dia da loja ${loja.id}:`, err);
    }
  }
}

// ---------------------------------------------------------------------------
// Gasto de Ads pela soma dos anúncios (regra nova, de INICIO_GASTO_PELOS_ANUNCIOS
// em diante)
// ---------------------------------------------------------------------------

// A lista de campanhas não traz o que gastaram os anúncios que já saíram de
// campanha: no próprio dia o número bate, e vai encolhendo com o passar dos
// dias (medido em 17/12/2026 nas 4 lojas do dono: hoje e ontem iguais, 7 dias
// faltando R$ 1.144,81, 30 dias da Catedral faltando R$ 3.752). A soma dos
// anúncios (getDiarioAds) pega tudo.
//
// O dono pediu a correção SÓ DAQUI PRA FRENTE, sem mexer nos números que ele
// já tinha visto: dia anterior a esta data continua pela conta antiga (lista
// de campanhas + retrato); desta data em diante vale a soma dos anúncios.
// Período que atravessa a data soma as duas partes. Não mude esta data pra
// trás sem ele pedir: muda o lucro do Financeiro e do DRE do período.
export const INICIO_GASTO_PELOS_ANUNCIOS = "2026-12-17";

// O Mercado Livre só devolve métrica de Ads dos últimos 90 dias (pedido mais
// antigo é recusado inteiro), por isso o total de cada dia fica guardado em
// ads_gasto_loja_dia: é o que o DRE usa quando o mês sai dessa janela.
const DIAS_COM_METRICA_NO_ML = 90;
// Cada captura regrava os últimos dias, pra cobrir servidor parado e acerto
// tardio do Mercado Livre. É um pedido só por loja.
const DIAS_REGRAVADOS = 7;
// O total por dia foi conferido com a soma dos anúncios em 7 e em 30 dias;
// período maior vai em pedaços desse tamanho.
const DIAS_POR_PEDIDO_DIARIO = 30;

function somarDias(iso: string, n: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

// Total gasto pela loja em cada dia do período, direto do Mercado Livre.
async function lerGastoDaLojaPorDia(lojaId: number, advertiserId: number, de: string, ate: string): Promise<Map<string, number>> {
  const porDia = new Map<string, number>();
  for (let inicio = de; inicio <= ate; inicio = somarDias(inicio, DIAS_POR_PEDIDO_DIARIO)) {
    const ultimo = somarDias(inicio, DIAS_POR_PEDIDO_DIARIO - 1);
    const fim = ultimo < ate ? ultimo : ate;
    const dias = await comRetentativa(() => getDiarioAds(lojaId, advertiserId, inicio, fim));
    for (const d of dias) {
      const dia = String(d.date).slice(0, 10);
      porDia.set(dia, (porDia.get(dia) ?? 0) + Number(d.cost ?? 0));
    }
  }
  return porDia;
}

async function guardarGastoDaLojaPorDia(lojaId: number, de: string, ate: string): Promise<void> {
  const advertiserId = await buscarAdvertiserId(lojaId);
  if (advertiserId === null) return;
  const porDia = await lerGastoDaLojaPorDia(lojaId, advertiserId, de, ate);
  for (const [dia, custo] of porDia) {
    // Nunca guarda menos do que já tinha: se o Mercado Livre "esquecer" um
    // gasto depois, o que foi visto antes continua valendo.
    await pool.query(
      `INSERT INTO ads_gasto_loja_dia (loja_id, data, custo, atualizado_em)
       VALUES ($1, $2, $3, now())
       ON CONFLICT (loja_id, data) DO UPDATE
         SET custo = GREATEST(ads_gasto_loja_dia.custo, EXCLUDED.custo), atualizado_em = now()`,
      [lojaId, dia, custo.toFixed(2)]
    );
  }
}

interface EntradaGastoPorDia {
  porDia: Map<string, number>;
  expiraEm: number;
}
const cacheGastoPorDia = new Map<string, EntradaGastoPorDia>();

// Gasto de cada loja no período, pela soma dos anúncios. Por dia vale o maior
// entre o que o Mercado Livre responde agora e o que está guardado. Loja cuja
// leitura falhou fica só com o guardado (e o erro vai pro log), como a conta
// antiga já fazia com loja que não respondia.
async function gastoPelosAnunciosPorLoja(
  lojaIds: number[],
  de: string,
  ate: string,
  forcarAtualizacao: boolean
): Promise<Map<number, number>> {
  const porLoja = new Map<number, number>();
  if (lojaIds.length === 0 || de > ate) return porLoja;

  const guardado = new Map<number, Map<string, number>>();
  const { rows } = await pool.query<{ loja_id: number; dia: string; custo: string }>(
    `SELECT loja_id, data::text AS dia, custo FROM ads_gasto_loja_dia
     WHERE loja_id = ANY($1) AND data BETWEEN $2 AND $3`,
    [lojaIds, de, ate]
  );
  for (const r of rows) {
    if (!guardado.has(r.loja_id)) guardado.set(r.loja_id, new Map());
    guardado.get(r.loja_id)!.set(r.dia, Number(r.custo));
  }

  // O que dá pra perguntar ao Mercado Livre: nada no futuro, nada além de 90 dias.
  const hoje = janelaHoje().agora.slice(0, 10);
  const maisAntigo = somarDias(hoje, -(DIAS_COM_METRICA_NO_ML - 1));
  const deVivo = de > maisAntigo ? de : maisAntigo;
  const ateVivo = ate < hoje ? ate : hoje;

  const fila = [...lojaIds];
  async function trabalhar(): Promise<void> {
    for (let lojaId = fila.shift(); lojaId !== undefined; lojaId = fila.shift()) {
      let aoVivo = new Map<string, number>();
      if (deVivo <= ateVivo) {
        const chave = `${lojaId}|${deVivo}|${ateVivo}`;
        const emCache = cacheGastoPorDia.get(chave);
        if (!forcarAtualizacao && emCache && emCache.expiraEm > Date.now()) {
          aoVivo = emCache.porDia;
        } else {
          try {
            const advertiserId = await buscarAdvertiserId(lojaId);
            // Loja que nunca abriu o Product Ads: não é falha, só não tem gasto.
            if (advertiserId !== null) aoVivo = await lerGastoDaLojaPorDia(lojaId, advertiserId, deVivo, ateVivo);
            cacheGastoPorDia.set(chave, { porDia: aoVivo, expiraEm: Date.now() + CACHE_TTL_MS });
          } catch (err) {
            console.error(
              `Erro ao ler o gasto de Ads por dia da loja ${lojaId} (${deVivo} a ${ateVivo}); usando só o guardado:`,
              err instanceof Error ? err.message : err
            );
          }
        }
      }
      const doBanco = guardado.get(lojaId) ?? new Map<string, number>();
      let total = 0;
      for (const dia of new Set([...aoVivo.keys(), ...doBanco.keys()])) {
        if (dia < de || dia > ate) continue;
        total += Math.max(aoVivo.get(dia) ?? 0, doBanco.get(dia) ?? 0);
      }
      porLoja.set(lojaId, total);
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, lojaIds.length) }, () => trabalhar()));

  if (cacheGastoPorDia.size > 2000) {
    const agora = Date.now();
    for (const [chave, entrada] of cacheGastoPorDia) {
      if (entrada.expiraEm <= agora) cacheGastoPorDia.delete(chave);
    }
  }
  return porLoja;
}

// Ao vivo é a fonte de verdade — confirmado bater exato com o Mercado Livre
// (total e por campanha; ver histórico de investigação de 11/08/2026). A
// soma dia a dia do retrato salvo (ads_gasto_diario) tinha uma imprecisão
// sistemática de ~9% mesmo em dias sem nenhum problema de captura — por
// isso não soma mais o retrato direto. O retrato agora só serve pra
// recuperar o gasto de campanhas que foram EXCLUÍDAS e por isso sumiram da
// busca ao vivo (o Mercado Livre "esquece" campanha excluída ao consultar
// ao vivo) — reaproveita listarCampanhasAds (mesma busca+cache da tela de
// Gestão de Ads) em vez de duplicar a chamada à API.
async function calcularGastoAdsPorLoja(
  lojaIdFiltro?: number,
  lojasPermitidas?: number[],
  dataInicio?: string,
  dataFim?: string,
  forcarAtualizacao = false
): Promise<Map<number, number>> {
  const lojas = (await listLojas()).filter(
    (l) =>
      l.ml_user_id !== null &&
      (lojaIdFiltro === undefined || l.id === lojaIdFiltro) &&
      (lojasPermitidas === undefined || lojasPermitidas.includes(l.id))
  );
  const porLoja = new Map<number, number>();
  if (lojas.length === 0) return porLoja;

  const hoje = janelaHoje().agora.slice(0, 10);
  const seteDiasAtras = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const dataInicioReal = dataInicio ?? seteDiasAtras;
  const dataFimReal = dataFim ?? hoje;
  const lojaIds = lojas.map((l) => l.id);

  // Dias anteriores à regra nova: a conta de sempre (ver INICIO_GASTO_PELOS_ANUNCIOS).
  if (dataInicioReal < INICIO_GASTO_PELOS_ANUNCIOS) {
    const vesperaDoCorte = somarDias(INICIO_GASTO_PELOS_ANUNCIOS, -1);
    const fimAntigo = dataFimReal < vesperaDoCorte ? dataFimReal : vesperaDoCorte;

    const campanhasAoVivo = await listarCampanhasAds(
      lojaIdFiltro,
      lojasPermitidas,
      dataInicioReal,
      fimAntigo,
      forcarAtualizacao
    );
    for (const c of campanhasAoVivo) {
      porLoja.set(c.lojaId, (porLoja.get(c.lojaId) ?? 0) + c.custo);
    }

    const idsAoVivoPorLoja = new Map<number, Set<number>>();
    for (const c of campanhasAoVivo) {
      if (!idsAoVivoPorLoja.has(c.lojaId)) idsAoVivoPorLoja.set(c.lojaId, new Set());
      idsAoVivoPorLoja.get(c.lojaId)!.add(c.campanhaId);
    }

    const { rows } = await pool.query<{ loja_id: number; campanha_id: string; soma: string }>(
      `SELECT loja_id, campanha_id, SUM(custo) AS soma FROM ads_gasto_diario
       WHERE loja_id = ANY($1) AND data BETWEEN $2 AND $3
       GROUP BY loja_id, campanha_id`,
      [lojaIds, dataInicioReal, fimAntigo]
    );
    for (const r of rows) {
      const idsDaLoja = idsAoVivoPorLoja.get(r.loja_id) ?? new Set<number>();
      if (!idsDaLoja.has(Number(r.campanha_id))) {
        porLoja.set(r.loja_id, (porLoja.get(r.loja_id) ?? 0) + Number(r.soma));
      }
    }
  }

  // Da regra nova em diante: a soma dos anúncios.
  if (dataFimReal >= INICIO_GASTO_PELOS_ANUNCIOS) {
    const inicioNovo = dataInicioReal > INICIO_GASTO_PELOS_ANUNCIOS ? dataInicioReal : INICIO_GASTO_PELOS_ANUNCIOS;
    const novo = await gastoPelosAnunciosPorLoja(lojaIds, inicioNovo, dataFimReal, forcarAtualizacao);
    for (const [lojaId, custo] of novo) {
      if (custo !== 0) porLoja.set(lojaId, (porLoja.get(lojaId) ?? 0) + custo);
    }
  }

  return porLoja;
}

export async function obterGastoAdsHistorico(
  lojaIdFiltro?: number,
  lojasPermitidas?: number[],
  dataInicio?: string,
  dataFim?: string
): Promise<number> {
  const porLoja = await calcularGastoAdsPorLoja(lojaIdFiltro, lojasPermitidas, dataInicio, dataFim);
  let total = 0;
  for (const v of porLoja.values()) total += v;
  return total;
}

// Mesmo cálculo de obterGastoAdsHistorico, sem somar no fim — usado pelo
// relatório de Ponto de Equilíbrio por loja (financeiroService.ts), que
// precisa do gasto individual de cada uma, não só o total combinado.
export async function obterGastoAdsHistoricoPorLoja(
  lojaIdFiltro?: number,
  lojasPermitidas?: number[],
  dataInicio?: string,
  dataFim?: string,
  forcarAtualizacao = false
): Promise<Map<number, number>> {
  return calcularGastoAdsPorLoja(lojaIdFiltro, lojasPermitidas, dataInicio, dataFim, forcarAtualizacao);
}

const HORARIOS_SNAPSHOT_ADS = [0, 4, 8, 12, 16, 20];
const INTERVALO_VERIFICACAO_MS = 5 * 60 * 1000;

let ultimaJanelaCapturada: string | null = null;

// Roda em segundo plano desde a inicialização do servidor — a cada 4h,
// captura o gasto do dia de cada campanha (ver capturarGastoAdsDoDia). Isso
// limita a janela de risco de perder o histórico de uma campanha excluída a
// "algumas horas", em vez de "pra sempre" (que era o caso antes, já que só
// olhávamos a API ao vivo, sem guardar nada).
export function iniciarSnapshotAds(): void {
  async function verificar() {
    const janelaAtual = chaveJanelaDoDia(HORARIOS_SNAPSHOT_ADS);
    if (janelaAtual !== ultimaJanelaCapturada) {
      ultimaJanelaCapturada = janelaAtual;
      await capturarGastoAdsDoDia();
      console.log("Snapshot de gasto de Ads concluído.");
    }
  }

  verificar();
  setInterval(verificar, INTERVALO_VERIFICACAO_MS);
}
