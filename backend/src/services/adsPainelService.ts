import { pool } from "../db/pool";
import { listLojas } from "./tokenStore";
import { listarCampanhasAdsComFalhas, type CampanhaAds } from "./adsService";
import { listarVendasFinanceiras } from "./financeiroService";
import { dataISOBR } from "./dateUtils";
import { listarUsuarios } from "./usuariosService";
import {
  buscarAdvertiserId,
  comRetentativa,
  getAnunciosAds,
  getDiarioAds,
  getDisputaCampanhaAds,
  type MlDiaAds,
} from "./mercadoLivreApi";

// As 4 lojas do dono (mesmos ids de agendaService.ts). Cada usuário vê só as
// lojas vinculadas a ele; quem não tem vínculo próprio mas é admin (ou tem
// "todas as lojas") cai neste conjunto, em vez de abrir as 16+ lojas do grupo.
export const LOJAS_DO_DONO = [1, 2, 3, 4];

// Lojas que este usuário enxerga no painel de Ads (ids ordenados).
export function lojasDoPainel(usuario: { admin: boolean; todasLojas: boolean; lojas: number[] }): number[] {
  const proprias = usuario.lojas;
  if (proprias.length > 0) return [...proprias].sort((a, b) => a - b);
  return usuario.admin || usuario.todasLojas ? [...LOJAS_DO_DONO] : [];
}

// Classificação pela MARGEM PÓS ADS: (margem de contribuição − gasto com Ads)
// ÷ faturamento. Padrão quando a loja não tem meta própria: motor a partir de
// 10%, atenção de 0% a 10%, sangria abaixo de 0%.
export const MARGEM_MOTOR_PADRAO = 10;
export const MARGEM_ATENCAO_PADRAO = 0;

// O Mercado Livre só devolve métrica de Ads dos últimos 90 dias.
export const DIAS_MAXIMOS_ADS = 90;

// Campanha que gastou menos que isso é ruído (teste, lance mínimo) e fica
// fora da lista de campanhas.
const GASTO_MINIMO_LISTA = 5;

// Com menos que isso (%) de venda com custo cadastrado, a margem da loja não é
// estimada: fica em branco.
const COBERTURA_MINIMA_CUSTO = 70;

// Com menos dias que isso não sai conselho: venda de Ads é creditada com atraso
// e um dia ruim não diz nada sobre a campanha.
const DIAS_MINIMOS_CONSELHO = 3;

export type NivelAds = "motor" | "atencao" | "sangria" | "sem_dados";

export interface MetaLoja {
  motorMinimo: number;
  atencaoMinimo: number;
}

export interface DiaAds {
  data: string;
  gasto: number;
  // Venda que o ML atribui aos anúncios nesse dia.
  receitaAds: number;
  faturamento: number;
}

interface Indicadores {
  gasto: number;
  faturamento: number;
  receitaAtribuida: number;
  roas: number | null;
  lucroAposAds: number | null;
  margemPosAds: number | null;
}

export interface ContaAds extends Indicadores {
  lojaId: number;
  lojaNome: string;
  nivel: NivelAds;
  meta: MetaLoja;
  metaPadrao: boolean;
  // Gasto de anúncios que não gerou nenhuma venda atribuída.
  gastoSemVenda: number;
  // As três vendas dos produtos anunciados: direta (clicou no anúncio e comprou
  // o produto), indireta (clicou e comprou outro produto da loja) e orgânica
  // (comprou o produto sem clicar em anúncio). Direta + indireta = receitaAtribuida.
  // A orgânica sai dos pedidos da loja, cada anúncio contado uma vez.
  vendaDireta: number;
  vendaIndireta: number;
  vendaOrganica: number;
  // Vendas do período sem custo de produto cadastrado, e os SKUs delas.
  vendasSemCusto: number;
  skusSemCusto: string[];
  // % do faturamento que tem custo cadastrado. Abaixo de 100, a margem das
  // vendas sem custo é estimada pela média da loja: uma venda sem custo entre
  // mil não pode apagar a margem da loja inteira (era o que acontecia: em 7 dias
  // as 4 lojas apareciam "sem custo" por causa de 2 a 5 vendas cada).
  coberturaCusto: number;
  // ROAS mínimo pra não dar prejuízo, a partir da margem bruta da loja.
  roasEquilibrio: number | null;
  // Tudo zerado quando não há comparação (período em andamento, fora dos 90 dias
  // ou leitura que falhou). Não vira null: a tela antiga, ainda guardada em
  // algum navegador, lê direto daqui e ficava em branco.
  anterior: Indicadores;
  diario: DiaAds[];
}

export type TipoAcao = "pausar" | "corrigir" | "crescer" | "manter" | "aguardar" | "parada";

export interface AcaoSugerida {
  tipo: TipoAcao;
  titulo: string;
  motivo: string;
}

export interface CampanhaRanking {
  lojaId: number;
  lojaNome: string;
  campanhaId: number;
  nome: string;
  status: string;
  gasto: number;
  // Receita que o ML atribui à campanha (diretas + indiretas).
  receita: number;
  cliques: number;
  pedidos: number | null;
  roas: number | null;
  // Objetivo e orçamento diário configurados AGORA no Mercado Livre.
  roasObjetivo: number | null;
  orcamento: number | null;
  // ROAS em que a campanha empata, pela margem dos produtos DELA.
  roasMinimo: number | null;
  // Margem pós Ads da campanha, calculada item a item.
  lucroAposAds: number | null;
  margemPosAds: number | null;
  // true quando mais de 30% da receita usa a margem média da loja, por falta da
  // margem do próprio anúncio.
  margemEstimada: boolean;
  // O mesmo lucro contando TUDO que os produtos da campanha venderam no período,
  // com e sem anúncio (é a conta da Gestão de Ads). O Mercado Livre entrega as
  // duas vendas separadas e o ROAS objetivo só enxerga a do anúncio; por isso
  // lucroAposAds é o número principal e este é a conferência antes de pausar.
  // Anúncio que trocou de campanha no período conta nas duas.
  vendaTotal: number;
  lucroTotal: number | null;
  // Quanto da venda total veio do anúncio, em %.
  parteDoAnuncio: number | null;
  // vendaDireta + vendaIndireta = receita; + vendaOrganica = vendaTotal.
  vendaDireta: number;
  vendaIndireta: number;
  vendaOrganica: number;
  nivel: NivelAds;
  acao: AcaoSugerida;
  anterior: { gasto: number; receita: number; roas: number | null } | null;
}

export interface LojaSemLeitura {
  lojaId: number;
  lojaNome: string;
  motivo: string;
}

export interface PainelAds {
  inicio: string;
  fim: string;
  anterior: { inicio: string; fim: string };
  // true quando o período termina hoje: dia pela metade não se compara com dia inteiro.
  emAndamento: boolean;
  contas: ContaAds[];
  campanhas: CampanhaRanking[];
  // Lojas que o Mercado Livre não deixou ler agora. Ficam de fora das contas, em
  // vez de aparecerem zeradas ou de derrubarem o painel das outras.
  lojasSemLeitura: LojaSemLeitura[];
}

interface LojaPainel {
  id: number;
  nome: string;
}

export function addDias(iso: string, n: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function diasEntre(inicio: string, fim: string): string[] {
  const dias: string[] = [];
  for (let d = inicio; d <= fim; d = addDias(d, 1)) dias.push(d);
  return dias;
}

export const hojeBR = () => dataISOBR(new Date());
// O "+ 0" tira o zero negativo: prejuízo de centavos aparecia como "-0,0%".
const arred1 = (n: number) => Math.round(n * 10) / 10 + 0;
const arred2 = (n: number) => Math.round(n * 100) / 100 + 0;
const reais = (n: number) => n.toLocaleString("pt-BR", { style: "currency", currency: "BRL", maximumFractionDigits: 0 });
const vezes = (n: number) => `${n.toLocaleString("pt-BR", { maximumFractionDigits: 1 })}x`;

function roasDe(receita: number, gasto: number): number | null {
  return gasto > 0 ? arred2(receita / gasto) : null;
}

function nivelDaMargem(gasto: number, receita: number, margem: number | null, meta: MetaLoja): NivelAds {
  if (gasto === 0 && receita === 0) return "sem_dados";
  // Gastou e não vendeu nada: não tem margem pra calcular, mas é sangria certa.
  if (receita === 0) return "sangria";
  if (margem === null) return "sem_dados";
  if (margem >= meta.motorMinimo) return "motor";
  if (margem >= meta.atencaoMinimo) return "atencao";
  return "sangria";
}

function metaOuPadrao(metas: Map<number, MetaLoja>, lojaId: number): MetaLoja {
  return metas.get(lojaId) ?? { motorMinimo: MARGEM_MOTOR_PADRAO, atencaoMinimo: MARGEM_ATENCAO_PADRAO };
}

export async function listarMetas(): Promise<Map<number, MetaLoja>> {
  const { rows } = await pool.query<{ loja_id: number; motor_minimo: string; atencao_minimo: string }>(
    "SELECT loja_id, motor_minimo, atencao_minimo FROM controle_ads_metas"
  );
  return new Map(
    rows.map((r) => [r.loja_id, { motorMinimo: Number(r.motor_minimo), atencaoMinimo: Number(r.atencao_minimo) }])
  );
}

export async function salvarMeta(lojaId: number, motorMinimo: number, atencaoMinimo: number): Promise<void> {
  if (!(motorMinimo > atencaoMinimo && motorMinimo <= 100 && atencaoMinimo >= -100)) {
    throw new Error("A margem mínima de motor precisa ser maior que a de atenção (que pode ser negativa), e no máximo 100%.");
  }
  await pool.query(
    `INSERT INTO controle_ads_metas (loja_id, motor_minimo, atencao_minimo, atualizado_em)
     VALUES ($1, $2, $3, now())
     ON CONFLICT (loja_id) DO UPDATE SET motor_minimo = $2, atencao_minimo = $3, atualizado_em = now()`,
    [lojaId, motorMinimo, atencaoMinimo]
  );
  // O painel pronto já vem classificado: sem isto, a meta nova só aparecia
  // quando o cache vencesse.
  cachePainel.clear();
}

// ===== Leitura do Mercado Ads =====

interface AnuncioLido {
  itemId: string;
  campanhaId: number;
  titulo: string;
  status: string;
  thumbnail: string | null;
  link: string | null;
  cliques: number;
  gasto: number;
  receita: number;
  // A parte da receita de quem clicou no anúncio e comprou ESTE produto. O resto
  // (receita - direta) é a indireta: clicou e comprou outro produto da loja.
  direta: number;
  unidades: number;
}

interface AdsDaLoja {
  anuncios: AnuncioLido[];
  diario: MlDiaAds[];
}

// Só guarda anúncio que gastou ou vendeu: a lista crua tem de 4 a 7 mil por loja.
// Período que já fechou muda pouco (venda creditada depois), então dura mais.
const CACHE_ADS_MS = 15 * 60 * 1000;
const CACHE_ADS_FECHADO_MS = 3 * 60 * 60 * 1000;
const cacheAds = new Map<string, { data: AdsDaLoja; expiraEm: number }>();

async function adsDaLoja(lojaId: number, inicio: string, fim: string, forcar: boolean): Promise<AdsDaLoja> {
  const chave = `${lojaId}|${inicio}|${fim}`;
  const emCache = cacheAds.get(chave);
  if (!forcar && emCache && emCache.expiraEm > Date.now()) return emCache.data;

  // buscarAdvertiserId lança erro quando a consulta falha; com a versão que
  // devolve null, uma falha passageira virava "loja sem gasto" por 15 min.
  const advertiserId = await buscarAdvertiserId(lojaId);
  let data: AdsDaLoja = { anuncios: [], diario: [] };
  if (advertiserId !== null) {
    const crus = await comRetentativa(() => getAnunciosAds(lojaId, advertiserId, inicio, fim));
    const diario = await comRetentativa(() => getDiarioAds(lojaId, advertiserId, inicio, fim));
    data = {
      anuncios: crus
        .filter((a) => a.metrics.cost > 0 || a.metrics.total_amount > 0)
        .map((a) => ({
          itemId: a.item_id,
          campanhaId: a.campaign_id,
          titulo: a.title,
          status: a.status,
          thumbnail: a.thumbnail ? a.thumbnail.replace(/^http:/, "https:") : null,
          link: a.permalink ?? null,
          cliques: a.metrics.clicks,
          gasto: a.metrics.cost,
          receita: a.metrics.total_amount,
          direta: Math.min(a.metrics.direct_amount ?? 0, a.metrics.total_amount),
          unidades: a.metrics.units_quantity ?? 0,
        })),
      diario,
    };
  }
  const agora = Date.now();
  for (const [k, v] of cacheAds) if (v.expiraEm <= agora) cacheAds.delete(k);
  const validade = fim < addDias(hojeBR(), -3) ? CACHE_ADS_FECHADO_MS : CACHE_ADS_MS;
  cacheAds.set(chave, { data, expiraEm: agora + validade });
  return data;
}

// ===== Vendas e margem =====

interface SomaItem {
  // Tudo que o anúncio vendeu no período, veio ou não de Ads.
  faturamento: number;
  margem: number;
  comCusto: number;
}

interface VendasDaLoja {
  porItem: Map<string, SomaItem>;
  porDia: Map<string, number>;
  faturamento: number;
  margem: number;
  comCusto: number;
  vendasSemCusto: number;
  skusSemCusto: Set<string>;
}

const vendasVazias = (): VendasDaLoja => ({
  porItem: new Map(),
  porDia: new Map(),
  faturamento: 0,
  margem: 0,
  comCusto: 0,
  vendasSemCusto: 0,
  skusSemCusto: new Set(),
});

function somarVenda(
  v: VendasDaLoja,
  venda: { dia: string; itemId: string; sku: string; faturamento: number; margem: number; comCusto: number; semCusto: number }
): void {
  const item = v.porItem.get(venda.itemId) ?? { faturamento: 0, margem: 0, comCusto: 0 };
  item.faturamento += venda.faturamento;
  item.margem += venda.margem;
  item.comCusto += venda.comCusto;
  v.porItem.set(venda.itemId, item);
  v.porDia.set(venda.dia, (v.porDia.get(venda.dia) ?? 0) + venda.faturamento);
  v.faturamento += venda.faturamento;
  v.margem += venda.margem;
  v.comCusto += venda.comCusto;
  if (venda.semCusto > 0) {
    v.vendasSemCusto += venda.semCusto;
    v.skusSemCusto.add(venda.sku || `anúncio ${venda.itemId}`);
  }
}

// As vendas de dia fechado já estão somadas no banco pela Curva ABC (mesmos
// números do Financeiro, ver curvaAbcService.ts). Só o que ela ainda não leu por
// inteiro vem ao vivo: hoje e, de madrugada, ontem. Ler tudo ao vivo levava mais
// de 30 segundos em 7 dias.
async function vendasPorLoja(
  lojaIds: number[],
  inicio: string,
  fim: string,
  forcar: boolean
): Promise<{ vendas: Map<number, VendasDaLoja>; falhas: Set<number> }> {
  const vendas = new Map(lojaIds.map((id) => [id, vendasVazias()]));
  const falhas = new Set<number>();

  // Dia só conta como fechado se foi lido depois da meia-noite dele.
  const { rows: lidos } = await pool.query<{ loja_id: number; dia: string }>(
    `SELECT loja_id, to_char(dia, 'YYYY-MM-DD') AS dia FROM curva_abc_dias_lidos
     WHERE loja_id = ANY($1) AND dia BETWEEN $2 AND $3
       AND lido_em >= ((dia + 1)::timestamp AT TIME ZONE 'America/Sao_Paulo')`,
    [lojaIds, inicio, fim]
  );
  const prontos = new Set(lidos.map((r) => `${r.loja_id}|${r.dia}`));
  const aoVivoDesde = diasEntre(inicio, fim).find((dia) => lojaIds.some((id) => !prontos.has(`${id}|${dia}`))) ?? null;

  if (aoVivoDesde !== inicio) {
    const { rows } = await pool.query<{
      loja_id: number;
      dia: string;
      item_id: string;
      sku: string;
      vendas: number;
      faturamento: string;
      margem: string;
      com_custo: string;
    }>(
      `SELECT loja_id, to_char(dia, 'YYYY-MM-DD') AS dia, item_id, sku, vendas, faturamento, margem,
              faturamento_com_custo AS com_custo
       FROM curva_abc_vendas_dia
       WHERE loja_id = ANY($1) AND dia BETWEEN $2 AND $3`,
      [lojaIds, inicio, aoVivoDesde === null ? fim : addDias(aoVivoDesde, -1)]
    );
    for (const r of rows) {
      const faturamento = Number(r.faturamento);
      const comCusto = Number(r.com_custo);
      somarVenda(vendas.get(r.loja_id)!, {
        dia: r.dia,
        itemId: r.item_id,
        sku: r.sku,
        faturamento,
        margem: Number(r.margem),
        comCusto,
        semCusto: faturamento - comCusto > 0.01 ? (comCusto > 0 ? 1 : r.vendas) : 0,
      });
    }
  }

  if (aoVivoDesde !== null) {
    const { vendas: recentes, lojasComFalha } = await listarVendasFinanceiras(undefined, lojaIds, aoVivoDesde, fim, forcar);
    for (const l of lojasComFalha) falhas.add(l.lojaId);
    for (const r of recentes) {
      const semCusto = r.margemContribuicao === null;
      somarVenda(vendas.get(r.lojaId)!, {
        dia: dataISOBR(new Date(r.dataCriacao)),
        itemId: r.itemId,
        sku: r.sku ?? "",
        faturamento: r.receitaTotal,
        margem: r.margemContribuicao ?? 0,
        comCusto: semCusto ? 0 : r.receitaTotal,
        semCusto: semCusto ? 1 : 0,
      });
    }
  }
  return { vendas, falhas };
}

// Margem de cada anúncio nos últimos 90 dias. O Mercado Livre credita ao anúncio
// venda que não aparece no período (clicou num dia e comprou depois, ou levou
// outro produto da loja); sem isto, a campanha inteira ficava "sem custo" mesmo
// com o custo cadastrado (36 de 114 campanhas em 7 dias, um terço do gasto).
async function margemHistorica(lojaIds: number[], fim: string): Promise<Map<string, number>> {
  const { rows } = await pool.query<{ loja_id: number; item_id: string; fracao: string }>(
    `SELECT loja_id, item_id, SUM(margem) / SUM(faturamento_com_custo) AS fracao
     FROM curva_abc_vendas_dia
     WHERE loja_id = ANY($1) AND dia BETWEEN $2 AND $3
     GROUP BY loja_id, item_id
     HAVING SUM(faturamento_com_custo) > 0`,
    [lojaIds, addDias(fim, -89), fim]
  );
  return new Map(rows.map((r) => [`${r.loja_id}|${r.item_id}`, Number(r.fracao)]));
}

// Fração de margem (antes do Ads) de um anúncio: vendas do período, senão os
// últimos 90 dias, senão a média da loja (aí conta como estimada).
function margemDoAnuncio(
  lojaId: number,
  itemId: string,
  vendas: VendasDaLoja,
  historico: Map<string, number>,
  fracaoLoja: number | null
): { fracao: number | null; estimada: boolean } {
  const doPeriodo = vendas.porItem.get(itemId);
  if (doPeriodo && doPeriodo.comCusto > 0) return { fracao: doPeriodo.margem / doPeriodo.comCusto, estimada: false };
  const antiga = historico.get(`${lojaId}|${itemId}`);
  if (antiga !== undefined) return { fracao: antiga, estimada: false };
  return { fracao: fracaoLoja, estimada: true };
}

// ===== O que fazer com cada campanha =====

// Regra fixa, sem IA: sai na hora, de graça, e dá o mesmo conselho pros mesmos
// números. O Product Ads só tem dois botões, orçamento diário e ROAS objetivo
// (não existe lance), então toda sugestão é em cima deles.
export function sugerirAcao(c: Omit<CampanhaRanking, "acao" | "anterior">, meta: MetaLoja, dias: number): AcaoSugerida {
  if (c.status === "fora_de_campanha") {
    return { tipo: "parada", titulo: "Já saiu", motivo: "Anúncios que já foram retirados de campanha. O gasto é do passado." };
  }
  if (c.status !== "active") return { tipo: "parada", titulo: "Pausada", motivo: "Não está gastando agora." };
  if (dias < DIAS_MINIMOS_CONSELHO) {
    return { tipo: "aguardar", titulo: "Ver em 7 dias", motivo: "Período curto demais pra decidir: a venda do anúncio demora a ser creditada." };
  }

  const { gasto, receita, roas, roasMinimo: minimo, roasObjetivo: objetivo, orcamento } = c;
  if (receita === 0) {
    if (gasto < 50 && c.cliques < 40) {
      return { tipo: "aguardar", titulo: "Esperar", motivo: `Só ${c.cliques} cliques até agora: cedo pra decidir.` };
    }
    return { tipo: "pausar", titulo: "Pausar", motivo: `${c.cliques} cliques, ${reais(gasto)} gastos e nenhuma venda.` };
  }
  if (roas === null || c.margemPosAds === null) {
    return { tipo: "aguardar", titulo: "Cadastrar custo", motivo: "Sem custo na Tabela de Preços não dá pra saber se dá lucro." };
  }
  if (minimo === null) {
    return { tipo: "pausar", titulo: "Pausar e rever o preço", motivo: "Os produtos já dão prejuízo antes do Ads: preço, custo ou frete não fecham." };
  }

  // Objetivo que deixa uma folga sobre o empate, de meio em meio ponto.
  const seguro = Math.ceil(minimo * 1.15 * 2) / 2;
  if (c.margemPosAds < 0) {
    if (gasto < 50) return { tipo: "aguardar", titulo: "Esperar", motivo: `Gastou só ${reais(gasto)}: cedo pra decidir.` };
    // Se os produtos dão lucro contando a venda sem anúncio, aperta antes de pausar.
    const produtosDaoLucro = c.lucroTotal !== null && c.lucroTotal > 0;
    if (roas < minimo * 0.4 && !produtosDaoLucro) {
      return { tipo: "pausar", titulo: "Pausar", motivo: `ROAS ${vezes(roas)}, muito longe dos ${vezes(minimo)} que empatam.` };
    }
    if (objetivo === null || objetivo < seguro) {
      return {
        tipo: "corrigir",
        titulo: `Subir o ROAS objetivo para ${vezes(seguro)}`,
        motivo:
          objetivo === null
            ? `Está em ${vezes(roas)} e precisa de ${vezes(minimo)} pra empatar.`
            : objetivo < minimo
              ? `O objetivo está em ${vezes(objetivo)}, abaixo dos ${vezes(minimo)} que empatam: do jeito que está, ela busca prejuízo.`
              : `O objetivo de ${vezes(objetivo)} quase não tem folga sobre os ${vezes(minimo)} que empatam.`,
      };
    }
    return {
      tipo: "corrigir",
      titulo: "Tirar os anúncios ruins",
      motivo: `O objetivo (${vezes(objetivo)}) está certo, mas ela só faz ${vezes(roas)} e empata em ${vezes(minimo)}. Abra e veja quais gastam sem vender.`,
    };
  }
  if (c.margemPosAds >= meta.motorMinimo) {
    if (gasto < 20) return { tipo: "aguardar", titulo: "Esperar", motivo: "Dá lucro, mas gastou pouco pra ter certeza." };
    const usoDoOrcamento = orcamento ? gasto / dias / orcamento : 0;
    if (orcamento && usoDoOrcamento >= 0.8) {
      return {
        tipo: "crescer",
        titulo: `Subir o orçamento para ${reais(orcamento * 1.3)}/dia`,
        motivo: `Dá lucro e usa ${Math.round(usoDoOrcamento * 100)}% do orçamento de ${reais(orcamento)}.`,
      };
    }
    if (objetivo !== null) {
      // Baixa 15% por vez, sem chegar perto do empate.
      const novo = Math.max(Math.round(objetivo * 0.85 * 2) / 2, Math.ceil(minimo * 1.3 * 2) / 2);
      if (novo <= objetivo - 0.5) {
        return {
          tipo: "crescer",
          titulo: `Baixar o ROAS objetivo para ${vezes(novo)}`,
          motivo: `Dá lucro e sobra orçamento. Com o objetivo em ${vezes(objetivo)} ela aparece menos do que poderia (empata em ${vezes(minimo)}).`,
        };
      }
    }
    return { tipo: "manter", titulo: "Manter", motivo: "Dá lucro acima da meta." };
  }
  return { tipo: "manter", titulo: "Manter", motivo: `Dá lucro, mas pouco: empata em ${vezes(minimo)} e faz ${vezes(roas)}.` };
}

// ===== Montagem =====

interface PeriodoCalculado {
  contas: ContaAds[];
  campanhas: CampanhaRanking[];
  lojasSemLeitura: LojaSemLeitura[];
}

const MOTIVO_SEM_RESPOSTA = "o Mercado Livre não respondeu";

async function calcularPeriodo(
  inicio: string,
  fim: string,
  lojas: LojaPainel[],
  metas: Map<number, MetaLoja>,
  forcar: boolean
): Promise<PeriodoCalculado> {
  const ids = lojas.map((l) => l.id);
  const semLeitura = new Map<number, string>();
  const ads = new Map<number, AdsDaLoja>();

  const [{ vendas, falhas }, { campanhas: listaCampanhas, lojasComFalha }, historico] = await Promise.all([
    vendasPorLoja(ids, inicio, fim, forcar),
    listarCampanhasAdsComFalhas(undefined, ids, inicio, fim, forcar),
    margemHistorica(ids, fim),
    Promise.all(
      lojas.map(async (l) => {
        try {
          ads.set(l.id, await adsDaLoja(l.id, inicio, fim, forcar));
        } catch (err) {
          console.error(`Controle de Ads: falha ao ler os anúncios da loja ${l.id} (${l.nome}):`, err instanceof Error ? err.message : err);
          const status = (err as { response?: { status?: number } })?.response?.status;
          semLeitura.set(l.id, status === 429 ? "o Mercado Livre pediu pra esperar (muitas consultas seguidas)" : MOTIVO_SEM_RESPOSTA);
        }
      })
    ),
  ]);
  for (const id of [...falhas, ...lojasComFalha.map((l) => l.id)]) {
    if (!semLeitura.has(id)) semLeitura.set(id, MOTIVO_SEM_RESPOSTA);
  }

  const configCampanha = new Map<string, CampanhaAds>(listaCampanhas.map((c) => [`${c.lojaId}|${c.campanhaId}`, c]));
  const dias = diasEntre(inicio, fim);
  const contas: ContaAds[] = [];
  const campanhas: CampanhaRanking[] = [];

  for (const loja of lojas) {
    if (semLeitura.has(loja.id)) continue;
    const meta = metaOuPadrao(metas, loja.id);
    const v = vendas.get(loja.id)!;
    const { anuncios, diario } = ads.get(loja.id)!;

    // A soma dos anúncios é o gasto completo: a lista de campanhas não traz o que
    // gastaram os anúncios que já saíram de campanha (na Catedral, R$ 10 mil em 30 dias).
    const gasto = anuncios.reduce((s, a) => s + a.gasto, 0);
    const receitaAtribuida = anuncios.reduce((s, a) => s + a.receita, 0);

    const fracaoLoja = v.comCusto > 0 ? v.margem / v.comCusto : null;
    const cobertura = v.faturamento > 0 ? (v.comCusto / v.faturamento) * 100 : 100;
    const margemBruta = fracaoLoja !== null && cobertura >= COBERTURA_MINIMA_CUSTO ? fracaoLoja * v.faturamento : null;
    const lucroAposAds = margemBruta === null ? null : arred2(margemBruta - gasto);
    const margemPosAds = lucroAposAds === null || v.faturamento <= 0 ? null : arred1((lucroAposAds / v.faturamento) * 100);

    const porCampanha = new Map<
      number,
      {
        gasto: number;
        receita: number;
        direta: number;
        cliques: number;
        margem: number;
        estimada: number;
        semMargem: boolean;
        itens: Set<string>;
        vendaProdutos: number;
        margemProdutos: number;
        semMargemTotal: boolean;
      }
    >();
    for (const a of anuncios) {
      const c = porCampanha.get(a.campanhaId) ?? {
        gasto: 0,
        receita: 0,
        direta: 0,
        cliques: 0,
        margem: 0,
        estimada: 0,
        semMargem: false,
        itens: new Set<string>(),
        vendaProdutos: 0,
        margemProdutos: 0,
        semMargemTotal: false,
      };
      // Venda total do produto (com e sem anúncio), uma vez por anúncio: a API de
      // Ads pode trazer mais de uma linha pro mesmo anúncio na mesma campanha.
      if (!c.itens.has(a.itemId)) {
        c.itens.add(a.itemId);
        const doItem = v.porItem.get(a.itemId);
        if (doItem && doItem.faturamento > 0) {
          c.vendaProdutos += doItem.faturamento;
          c.margemProdutos += doItem.margem;
          // Venda sem custo cadastrado entra pela margem do próprio anúncio (ou da loja).
          const semCusto = doItem.faturamento - doItem.comCusto;
          if (semCusto > 0.01) {
            const { fracao } = margemDoAnuncio(loja.id, a.itemId, v, historico, fracaoLoja);
            if (fracao === null) c.semMargemTotal = true;
            else c.margemProdutos += semCusto * fracao;
          }
        }
      }
      c.gasto += a.gasto;
      c.receita += a.receita;
      c.direta += a.direta;
      c.cliques += a.cliques;
      if (a.receita > 0) {
        const { fracao, estimada } = margemDoAnuncio(loja.id, a.itemId, v, historico, fracaoLoja);
        if (fracao === null) c.semMargem = true;
        else c.margem += a.receita * fracao;
        if (estimada) c.estimada += a.receita;
      }
      porCampanha.set(a.campanhaId, c);
    }
    for (const [campanhaId, c] of porCampanha) {
      if (c.gasto < GASTO_MINIMO_LISTA) continue;
      const config = configCampanha.get(`${loja.id}|${campanhaId}`);
      const lucro = c.semMargem ? null : c.margem - c.gasto;
      const margem = lucro === null || c.receita <= 0 ? null : (lucro / c.receita) * 100;
      // O Mercado Livre credita ao anúncio venda que não está no período (clicou
      // num dia, comprou depois) ou de outro produto: o total nunca fica abaixo
      // do que veio do anúncio.
      const vendaTotal = Math.max(c.vendaProdutos, c.receita);
      const lucroTotal = c.semMargem || c.semMargemTotal ? null : Math.max(c.margemProdutos, c.margem) - c.gasto;
      // Sem venda não há margem da campanha: o empate é estimado pela loja.
      let roasMinimo: number | null = null;
      if (c.receita === 0) roasMinimo = fracaoLoja !== null && fracaoLoja > 0 ? arred2(1 / fracaoLoja) : null;
      else if (!c.semMargem && c.margem > 0) roasMinimo = arred2(c.receita / c.margem);
      const base = {
        lojaId: loja.id,
        lojaNome: loja.nome,
        campanhaId,
        nome: config?.nome ?? "Anúncios já retirados de campanha",
        status: config?.status ?? "fora_de_campanha",
        gasto: arred2(c.gasto),
        receita: arred2(c.receita),
        cliques: c.cliques,
        pedidos: config?.pedidos ?? null,
        roas: roasDe(c.receita, c.gasto),
        roasObjetivo: config && config.acosMeta > 0 ? arred1(100 / config.acosMeta) : null,
        orcamento: config && config.orcamento > 0 ? config.orcamento : null,
        roasMinimo,
        lucroAposAds: lucro === null ? null : arred2(lucro),
        margemPosAds: margem === null ? null : arred1(margem),
        margemEstimada: c.receita > 0 && c.estimada / c.receita > 0.3,
        vendaTotal: arred2(vendaTotal),
        lucroTotal: lucroTotal === null ? null : arred2(lucroTotal),
        parteDoAnuncio: vendaTotal > 0 ? Math.round((c.receita / vendaTotal) * 100) : null,
        vendaDireta: arred2(c.direta),
        vendaIndireta: arred2(c.receita - c.direta),
        vendaOrganica: arred2(vendaTotal - c.receita),
        nivel: nivelDaMargem(c.gasto, c.receita, margem, meta),
      };
      campanhas.push({ ...base, acao: sugerirAcao(base, meta, dias.length), anterior: null });
    }

    // As três vendas da loja. Cada anúncio conta uma vez, mesmo que tenha passado
    // por duas campanhas no período (somar as campanhas contaria em dobro).
    const diretaDaLoja = anuncios.reduce((s, a) => s + a.direta, 0);
    let vendaDosAnunciados = 0;
    for (const itemId of new Set(anuncios.map((a) => a.itemId))) vendaDosAnunciados += v.porItem.get(itemId)?.faturamento ?? 0;

    const adsPorDia = new Map(diario.map((d) => [d.date, d]));
    contas.push({
      lojaId: loja.id,
      lojaNome: loja.nome,
      gasto: arred2(gasto),
      faturamento: arred2(v.faturamento),
      receitaAtribuida: arred2(receitaAtribuida),
      roas: roasDe(receitaAtribuida, gasto),
      lucroAposAds,
      margemPosAds,
      nivel: nivelDaMargem(gasto, v.faturamento, margemPosAds, meta),
      meta,
      metaPadrao: !metas.has(loja.id),
      gastoSemVenda: arred2(anuncios.reduce((s, a) => s + (a.receita === 0 ? a.gasto : 0), 0)),
      vendaDireta: arred2(diretaDaLoja),
      vendaIndireta: arred2(receitaAtribuida - diretaDaLoja),
      vendaOrganica: arred2(Math.max(0, vendaDosAnunciados - receitaAtribuida)),
      vendasSemCusto: v.vendasSemCusto,
      skusSemCusto: [...v.skusSemCusto].slice(0, 30),
      coberturaCusto: arred1(cobertura),
      roasEquilibrio: fracaoLoja !== null && fracaoLoja > 0 ? arred2(1 / fracaoLoja) : null,
      anterior: { gasto: 0, faturamento: 0, receitaAtribuida: 0, roas: null, lucroAposAds: null, margemPosAds: null },
      diario: dias.map((d) => ({
        data: d,
        gasto: arred2(adsPorDia.get(d)?.cost ?? 0),
        receitaAds: arred2(adsPorDia.get(d)?.total_amount ?? 0),
        faturamento: arred2(v.porDia.get(d) ?? 0),
      })),
    });
  }

  return {
    contas,
    campanhas,
    lojasSemLeitura: lojas
      .filter((l) => semLeitura.has(l.id))
      .map((l) => ({ lojaId: l.id, lojaNome: l.nome, motivo: semLeitura.get(l.id)! })),
  };
}

async function montarPainelAds(inicio: string, fim: string, lojaIds: number[], forcar: boolean): Promise<PainelAds> {
  const lojas: LojaPainel[] = (await listLojas())
    .filter((l) => l.ml_user_id !== null && lojaIds.includes(l.id))
    .map((l) => ({ id: l.id, nome: l.nome }));
  const metas = await listarMetas();

  // Período anterior de mesmo tamanho, logo antes do atual.
  const n = diasEntre(inicio, fim).length;
  const anteriorInicio = addDias(inicio, -n);
  const anteriorFim = addDias(inicio, -1);

  // Um depois do outro: os dois juntos dobravam as consultas no mesmo instante e
  // o Mercado Livre recusava (429).
  const atual = await calcularPeriodo(inicio, fim, lojas, metas, forcar);
  const emAndamento = fim >= hojeBR();
  let anterior: PeriodoCalculado | null = null;
  if (!emAndamento && anteriorInicio >= addDias(hojeBR(), -(DIAS_MAXIMOS_ADS - 1))) {
    // A comparação é um extra: se falhar, o painel sai sem ela.
    anterior = await calcularPeriodo(anteriorInicio, anteriorFim, lojas, metas, false).catch((err) => {
      console.error("Controle de Ads: falha ao ler o período anterior:", err instanceof Error ? err.message : err);
      return null;
    });
  }

  const contas = atual.contas.map((conta): ContaAds => {
    const ant = anterior?.contas.find((c) => c.lojaId === conta.lojaId);
    if (!ant) return conta;
    const { gasto, faturamento, receitaAtribuida, roas, lucroAposAds, margemPosAds } = ant;
    return { ...conta, anterior: { gasto, faturamento, receitaAtribuida, roas, lucroAposAds, margemPosAds } };
  });
  const campanhasAntes = new Map((anterior?.campanhas ?? []).map((c) => [`${c.lojaId}|${c.campanhaId}`, c]));
  const campanhas = atual.campanhas.map((c): CampanhaRanking => {
    const ant = campanhasAntes.get(`${c.lojaId}|${c.campanhaId}`);
    return ant ? { ...c, anterior: { gasto: ant.gasto, receita: ant.receita, roas: ant.roas } } : c;
  });

  const ordem: Record<NivelAds, number> = { sangria: 0, atencao: 1, motor: 2, sem_dados: 3 };
  contas.sort((a, b) => ordem[a.nivel] - ordem[b.nivel] || b.gasto - a.gasto);

  return {
    inicio,
    fim,
    anterior: { inicio: anteriorInicio, fim: anteriorFim },
    emAndamento,
    contas,
    campanhas,
    lojasSemLeitura: atual.lojasSemLeitura,
  };
}

// Cache do painel montado. O pré-aquecimento regrava antes de vencer, pra toda
// carga comum vir pronta. Painel com loja que não respondeu dura pouco, pra tela
// se recuperar sozinha.
const INTERVALO_AQUECIMENTO_MS = 8 * 60 * 1000;
const CACHE_PAINEL_MS = 12 * 60 * 1000;
const CACHE_PAINEL_COM_FALHA_MS = 60 * 1000;
const cachePainel = new Map<string, { data: PainelAds; expiraEm: number }>();
// Duas pessoas (ou a tela e o pré-aquecimento) pedindo o mesmo painel esperam a
// mesma conta, em vez de dobrar as consultas.
const emMontagem = new Map<string, Promise<PainelAds>>();

const chaveDoPainel = (inicio: string, fim: string, lojaIds: number[]) =>
  `${inicio}|${fim}|${[...lojaIds].sort((a, b) => a - b).join(",")}`;

async function renovarPainel(inicio: string, fim: string, lojaIds: number[], forcar: boolean): Promise<PainelAds> {
  const chave = chaveDoPainel(inicio, fim, lojaIds);
  const chaveMontagem = `${chave}|${forcar}`;
  const andando = emMontagem.get(chaveMontagem);
  if (andando) return andando;

  const montagem = montarPainelAds(inicio, fim, lojaIds, forcar)
    .then((data) => {
      const agora = Date.now();
      for (const [k, v] of cachePainel) if (v.expiraEm <= agora) cachePainel.delete(k);
      const validade = data.lojasSemLeitura.length > 0 ? CACHE_PAINEL_COM_FALHA_MS : CACHE_PAINEL_MS;
      cachePainel.set(chave, { data, expiraEm: agora + validade });
      return data;
    })
    .finally(() => emMontagem.delete(chaveMontagem));
  emMontagem.set(chaveMontagem, montagem);
  return montagem;
}

export async function obterPainelAds(inicio: string, fim: string, lojaIds: number[], forcar = false): Promise<PainelAds> {
  if (!forcar) {
    const emCache = cachePainel.get(chaveDoPainel(inicio, fim, lojaIds));
    if (emCache && emCache.expiraEm > Date.now()) return emCache.data;
  }
  return renovarPainel(inicio, fim, lojaIds, forcar);
}

// ===== Dentro de uma campanha =====

export interface AnuncioDaCampanha {
  itemId: string;
  titulo: string;
  status: string;
  thumbnail: string | null;
  link: string | null;
  cliques: number;
  unidades: number;
  gasto: number;
  receita: number;
  roas: number | null;
  roasMinimo: number | null;
  lucroAposAds: number | null;
  margemEstimada: boolean;
}

export interface DetalheCampanhaAds {
  anuncios: AnuncioDaCampanha[];
  totalAnuncios: number;
  // Em % das vezes em que a campanha podia aparecer. Null quando o ML não informa.
  disputa: {
    aparece: number;
    perdePorOrcamento: number;
    perdePorPosicao: number;
    roasDoMercado: number | null;
  } | null;
}

const MAXIMO_ANUNCIOS_DETALHE = 100;

// `lojaIds` são as lojas do painel: pedir as vendas pro mesmo conjunto reaproveita
// o que a tela acabou de ler, em vez de buscar tudo de novo só desta loja.
export async function obterDetalheCampanha(
  lojaIds: number[],
  lojaId: number,
  campanhaId: number,
  inicio: string,
  fim: string
): Promise<DetalheCampanhaAds> {
  const [{ anuncios }, { vendas }, historico, metricas] = await Promise.all([
    adsDaLoja(lojaId, inicio, fim, false),
    vendasPorLoja(lojaIds, inicio, fim, false),
    margemHistorica([lojaId], fim),
    getDisputaCampanhaAds(lojaId, campanhaId, inicio, fim).catch(() => null),
  ]);
  const v = vendas.get(lojaId) ?? vendasVazias();
  const fracaoLoja = v.comCusto > 0 ? v.margem / v.comCusto : null;
  const daCampanha = anuncios.filter((a) => a.campanhaId === campanhaId).sort((a, b) => b.gasto - a.gasto);
  const pct = (n: number | undefined) => Math.round((n ?? 0) * 100);

  return {
    totalAnuncios: daCampanha.length,
    anuncios: daCampanha.slice(0, MAXIMO_ANUNCIOS_DETALHE).map((a) => {
      const { fracao, estimada } = margemDoAnuncio(lojaId, a.itemId, v, historico, fracaoLoja);
      return {
        itemId: a.itemId,
        titulo: a.titulo,
        status: a.status,
        thumbnail: a.thumbnail,
        link: a.link,
        cliques: a.cliques,
        unidades: a.unidades,
        gasto: arred2(a.gasto),
        receita: arred2(a.receita),
        roas: roasDe(a.receita, a.gasto),
        roasMinimo: fracao !== null && fracao > 0 ? arred2(1 / fracao) : null,
        lucroAposAds: a.receita === 0 ? arred2(-a.gasto) : fracao === null ? null : arred2(a.receita * fracao - a.gasto),
        margemEstimada: estimada && a.receita > 0,
      };
    }),
    disputa:
      metricas && metricas.impression_share !== undefined
        ? {
            aparece: pct(metricas.impression_share),
            perdePorOrcamento: pct(metricas.lost_impression_share_by_budget),
            perdePorPosicao: pct(metricas.lost_impression_share_by_ad_rank),
            roasDoMercado: metricas.acos_benchmark ? arred1(100 / metricas.acos_benchmark) : null,
          }
        : null,
  };
}

// Deixa prontos em segundo plano os períodos que a tela mais abre, pro conjunto
// do dono e pra cada conjunto de lojas de quem tem acesso. O padrão da tela são
// os 7 dias que já fecharam: "hoje" engana em Ads, porque o gasto aparece na hora
// e a venda demora a ser creditada.
export function iniciarPrewarmControleAds(): void {
  let rodando = false;
  async function aquecer() {
    if (rodando) return;
    rodando = true;
    try {
      const conjuntos = new Map<string, number[]>();
      conjuntos.set(LOJAS_DO_DONO.join(","), LOJAS_DO_DONO);
      for (const u of await listarUsuarios()) {
        if (!u.admin && !u.permissoes.includes("controle_ads")) continue;
        const lojasU = lojasDoPainel(u);
        if (lojasU.length > 0) conjuntos.set(lojasU.join(","), lojasU);
      }
      const hoje = hojeBR();
      for (const lojasU of conjuntos.values()) {
        await renovarPainel(addDias(hoje, -7), addDias(hoje, -1), lojasU, false);
        await renovarPainel(hoje, hoje, lojasU, false);
      }
    } catch (err) {
      console.error("Falha ao pré-aquecer o Controle de Ads:", err instanceof Error ? err.message : err);
    } finally {
      rodando = false;
    }
  }
  aquecer();
  setInterval(aquecer, INTERVALO_AQUECIMENTO_MS);
}
