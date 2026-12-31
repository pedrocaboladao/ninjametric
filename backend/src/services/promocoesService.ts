import axios from "axios";
import { pool } from "../db/pool";
import { listLojas } from "./tokenStore";
import {
  criarCampanhaVendedor,
  adicionarItemCampanha,
  removerItemCampanha,
  obterDetalhesCampanha,
  getItemsBasicInfo,
  listarItensAtivos,
  consultarPromocoesDoItem,
  type MlItemCampanha,
} from "./mercadoLivreApi";
import { getItemFullComToken } from "./mercadoLivreItems";
import { normalizarSku } from "./financeiroService";
import { dataISOBR } from "./dateUtils";
import { campanhaPropriaQueVencePrimeiro } from "./promocoesDaContaService";

export interface ResultadoItemCampanha {
  itemId: string;
  ok: boolean;
  erro?: string;
  precoOriginal?: number;
  dealPrice?: number;
}

export interface ResultadoCriarCampanha {
  campanhaId: number;
  promotionId: string;
  nome: string;
  itens: ResultadoItemCampanha[];
  emAndamento?: boolean;
  itensTotal?: number;
}

// Anúncio que não entrou na campanha. percentual e falhasSeguidas existem pra
// renovação seguinte tentar de novo (ver itensParaRenovar); passageiro marca
// falha do lado do Mercado Livre ("tente mais tarde"), que ganha uma
// repescagem ainda na mesma campanha. Registros antigos só têm itemId e erro.
export interface FalhaItem {
  itemId: string;
  erro: string;
  percentual?: number;
  // Preço promocional exato que o anúncio tinha (ver precoDaRenovacao).
  precoAlvo?: number;
  falhasSeguidas?: number;
  passageiro?: boolean;
}

export interface CampanhaItem {
  itemId: string;
  titulo: string | null;
  precoOriginal: number;
  dealPrice: number;
}

export interface Campanha {
  id: number;
  lojaId: number;
  lojaNome: string;
  promotionId: string;
  nome: string;
  percentualDesconto: number;
  dataInicio: string;
  dataFim: string;
  status: string;
  campanhaAnteriorId: number | null;
  processamento: string;
  itensTotal: number;
  itensProcessados: number;
  itensOk: number;
  falhasItens: FalhaItem[];
  erroProcessamento: string | null;
  // Falha da renovação automática (null se nunca falhou ou se já renovou).
  erroRenovacao: string | null;
  renovacaoTentadaEm: string | null;
  itens: CampanhaItem[];
}

// O Mercado Livre aceita campanha própria a partir de 5% (medido: campanhas
// criadas direto lá rodando com 5% a 6% de desconto). Aqui já foi 10, o que
// zerava na renovação toda campanha com desconto menor que isso.
const PERCENTUAL_MINIMO = 5;
const PERCENTUAL_MAXIMO = 70;
const TOLERANCIA_PERCENTUAL = 0.05;

// Devolve o percentual a usar, ou null se está fora do que o ML aceita. Na
// renovação o percentual é refeito a partir de dois preços arredondados em
// centavos, então "10%" volta como 9,9999...: sem a folga, o anúncio era
// recusado aqui mesmo, com a mensagem "Percentual (10.0%) fora da faixa".
function percentualAceito(percentual: number): number | null {
  if (!Number.isFinite(percentual)) return null;
  const p = Math.round(percentual * 100) / 100;
  if (p < PERCENTUAL_MINIMO - TOLERANCIA_PERCENTUAL || p > PERCENTUAL_MAXIMO + TOLERANCIA_PERCENTUAL) return null;
  return Math.min(PERCENTUAL_MAXIMO, Math.max(PERCENTUAL_MINIMO, p));
}
const DIAS_CAMPANHA = 13; // hoje + 13 = 14 dias corridos, dentro do limite do ML

function arredondarCentavos(valor: number): number {
  return Math.round((valor + 1e-9) * 100) / 100;
}

function dataISO(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

// O Mercado Livre não aceita duas promoções com o mesmo nome na mesma loja.
// Erro tipado pra renovação poder tentar de novo com outro nome em vez de
// repetir o mesmo nome até o dia virar.
export class ErroNomeJaExiste extends Error {}

export interface ItemComPercentual {
  itemId: string;
  percentual: number;
  // Preço promocional exato a repetir (só a renovação preenche). Vale em vez do
  // percentual enquanto continuar aceito pelo Mercado Livre; senão cai no percentual.
  precoAlvo?: number;
  // Em quantas renovações seguidas esse anúncio já ficou de fora (0 = entrou
  // na última ou é novo). Só a renovação preenche.
  falhasSeguidas?: number;
}

// Cria a campanha no Mercado Livre e adiciona cada item, um por um — um
// item pode falhar por não ser elegível (reputação, condição, exposição
// paga) sem travar os outros; o resultado devolve sucesso/erro por item
// pra tela mostrar exatamente o que colou. Só grava no banco os itens que
// entraram de fato — a campanha em si é gravada mesmo com falhas parciais,
// já que ela existe de verdade no Mercado Livre a partir da criação.
//
// Percentual é POR ITEM, não um único pra todos — importante pra recriar
// (ver recriarCampanha) uma campanha descoberta automaticamente, onde cada
// anúncio pode ter tido um % de desconto diferente no Mercado Livre; achatar
// tudo num percentual médio mudaria o preço real de itens que tinham um
// desconto bem diferente da média (ticket alto com % baixo vs ticket baixo
// com % alto, por exemplo).
export async function criarCampanha(
  lojaId: number,
  nome: string,
  itens: ItemComPercentual[],
  // Campanha que esta substitui — só vem preenchida numa renovação (ver
  // recriarCampanha). É por ela que o processamento acha a promoção antiga
  // pra desbloquear item travado (ver tentarAdicionarComDesbloqueio).
  campanhaAnteriorId: number | null = null
): Promise<ResultadoCriarCampanha> {
  if (itens.length === 0) {
    throw new Error("Informe ao menos um item.");
  }

  const hoje = new Date();
  const fim = new Date(hoje.getTime() + DIAS_CAMPANHA * 24 * 60 * 60 * 1000);
  const dataInicio = dataISO(hoje);
  const dataFim = dataISO(fim);

  let campanhaMl;
  try {
    campanhaMl = await criarCampanhaVendedor(lojaId, nome, dataInicio, dataFim);
  } catch (err) {
    if (axios.isAxiosError(err)) {
      const status = err.response?.status;
      const corpo = err.response?.data as
        | { message?: string; cause?: Array<{ code?: string; message?: string; description?: string }> }
        | undefined;
      // "message" sozinho às vezes vem cortado/incompleto (achado ao vivo:
      // "seller_proposition_title: may only be characters long", sem o
      // número do limite) — "cause" costuma ter o detalhe real por trás.
      // Mostra os dois, sem escolher um só e arriscar perder informação.
      const detalhes = [corpo?.message, ...(corpo?.cause ?? []).map((c) => c.message ?? c.description ?? c.code)]
        .filter(Boolean)
        .join(" | ");
      // 403 aqui costuma ser a mesma pegadinha de permissão já documentada em
      // getPromocaoStatus (mercadoLivreApi.ts): "Preços e promoções" precisa
      // estar habilitada no app E a conta reautorizada depois disso — mudar
      // a permissão não atualiza tokens já emitidos.
      if (status === 400 && /already exists/i.test(detalhes)) {
        throw new ErroNomeJaExiste(
          `Falha ao criar campanha no Mercado Livre (HTTP 400: ${detalhes}) — nome enviado: "${nome}" (${nome.length} caracteres).`
        );
      }
      if (status === 403) {
        throw new Error(
          `Mercado Livre recusou (403${detalhes ? `: ${detalhes}` : ""}) — provavelmente a permissão "Preços e promoções" não está habilitada/reautorizada pra essa loja no app do Mercado Livre.`
        );
      }
      throw new Error(
        `Falha ao criar campanha no Mercado Livre (HTTP ${status}${detalhes ? `: ${detalhes}` : ""}) — nome enviado: "${nome}" (${nome.length} caracteres).`
      );
    }
    throw err;
  }

  // percentual_desconto da campanha é só um valor representativo pra
  // exibição na lista (média do que foi aplicado de fato) — o preço real de
  // cada item usa o percentual individual dele, guardado em promocoes_itens.
  const percentualMedio =
    itens.length > 0 ? itens.reduce((s, i) => s + i.percentual, 0) / itens.length : 0;

  const { rows } = await pool.query<{ id: number }>(
    `INSERT INTO promocoes_campanhas
       (loja_id, promotion_id, nome, percentual_desconto, data_inicio, data_fim, status, campanha_anterior_id,
        processamento, itens_total)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'em_andamento', $9)
     RETURNING id`,
    [lojaId, campanhaMl.id, nome, percentualMedio, dataInicio, dataFim, campanhaMl.status, campanhaAnteriorId, itens.length]
  );
  const campanhaId = rows[0].id;

  // Adicionar item a item leva minutos numa campanha grande — passa de longe
  // do limite de espera do proxy, então roda em segundo plano e a tela acompanha
  // pelo progresso gravado na própria linha da campanha. A lista vai pra fila
  // no banco antes de começar, pra sobreviver a um reinício do servidor.
  await enfileirarItens(campanhaId, itens);
  iniciarProcessamento(campanhaId);

  return { campanhaId, promotionId: campanhaMl.id, nome, itens: [], emAndamento: true, itensTotal: itens.length };
}

const ITENS_EM_PARALELO = 4;
const TAMANHO_LOTE_FILA = 200;
// Em quantas renovações seguidas um anúncio pode ficar de fora antes de a
// renovação desistir dele (anúncio encerrado, por exemplo, falharia pra sempre).
const MAX_FALHAS_SEGUIDAS = 4;
// Esperas antes de repetir uma chamada que o Mercado Livre recusou por motivo
// passageiro. Quem ainda falha depois delas ganha uma repescagem no fim da fila.
const ESPERAS_NOVA_TENTATIVA_MS = [2_000, 6_000, 15_000];
const ESPERA_REPESCAGEM_MS = 60_000;

function esperar(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

interface ItemPendente {
  itemId: string;
  percentual: number;
  precoAlvo: number | null;
  falhasSeguidas: number;
}

// Preço que a renovação grava pra um anúncio. REGRA DO DONO (21/12/2026): quem
// já estava na promoção volta com o MESMO preço promocional, não com o mesmo
// percentual (que mudava o preço sempre que o preço cheio mudava). Só cai no
// percentual quando o preço fixo não serve mais: anúncio sem preço alvo (entrou
// antes dessa regra) ou preço cheio de agora que deixa o alvo fora do que o
// Mercado Livre aceita (menos de 5% ou mais de 70% de desconto).
export function precoDaRenovacao(
  precoCheioAgora: number,
  precoAlvo: number | null | undefined,
  percentual: number
): { dealPrice: number; percentual: number; fixo: boolean } | null {
  if (typeof precoAlvo === "number" && Number.isFinite(precoAlvo) && precoAlvo > 0 && precoCheioAgora > 0) {
    const alvo = arredondarCentavos(precoAlvo);
    const pctDoAlvo = percentualAceito((1 - alvo / precoCheioAgora) * 100);
    if (alvo < precoCheioAgora && pctDoAlvo !== null) {
      return { dealPrice: alvo, percentual: arredondarCentavos((1 - alvo / precoCheioAgora) * 100), fixo: true };
    }
  }
  const p = percentualAceito(percentual);
  if (p === null) return null;
  return { dealPrice: arredondarCentavos(precoCheioAgora * (1 - p / 100)), percentual: p, fixo: false };
}

// Fila do que falta processar em cada campanha (promocoes_itens_pendentes).
// Existe pra criação sobreviver a um reinício do servidor: antes a lista de
// anúncios vivia só na memória, e um deploy no meio fazia a campanha perder
// tudo que ainda não tinha sido processado (a Hangar perdeu ~575 anúncios
// assim em 19/10/2026) — e a renovação seguinte copiava só o que tinha entrado.
async function enfileirarItens(campanhaId: number, itens: ItemComPercentual[]): Promise<void> {
  const porItem = new Map<string, ItemComPercentual>();
  for (const item of itens) porItem.set(item.itemId, item);
  const unicos = Array.from(porItem.values());
  if (unicos.length === 0) return;
  // Percentual absurdo (preço mudou e o cálculo deu negativo, por exemplo)
  // entra na fila mesmo assim e é recusado com o motivo na hora de processar;
  // o limite aqui é só pra caber na coluna.
  const caber = (p: number) => (Number.isFinite(p) ? Math.max(-9999, Math.min(9999, p)) : 0);
  await pool.query(
    `INSERT INTO promocoes_itens_pendentes (campanha_id, item_id, percentual, falhas_seguidas, preco_alvo)
     SELECT $1, t.item_id, t.percentual, t.falhas, t.preco_alvo
     FROM unnest($2::text[], $3::numeric[], $4::int[], $5::numeric[]) AS t(item_id, percentual, falhas, preco_alvo)
     ON CONFLICT (campanha_id, item_id) DO UPDATE
       SET percentual = EXCLUDED.percentual, falhas_seguidas = EXCLUDED.falhas_seguidas,
           preco_alvo = EXCLUDED.preco_alvo`,
    [
      campanhaId,
      unicos.map((i) => i.itemId),
      unicos.map((i) => caber(i.percentual)),
      unicos.map((i) => i.falhasSeguidas ?? 0),
      unicos.map((i) => (typeof i.precoAlvo === "number" && i.precoAlvo > 0 ? i.precoAlvo : null)),
    ]
  );
}

async function lerFila(campanhaId: number): Promise<ItemPendente[]> {
  const { rows } = await pool.query<{
    item_id: string;
    percentual: string;
    preco_alvo: string | null;
    falhas_seguidas: number;
  }>(
    `SELECT item_id, percentual, preco_alvo, falhas_seguidas FROM promocoes_itens_pendentes
     WHERE campanha_id = $1 ORDER BY item_id LIMIT $2`,
    [campanhaId, TAMANHO_LOTE_FILA]
  );
  return rows.map((r) => ({
    itemId: r.item_id,
    percentual: Number(r.percentual),
    precoAlvo: r.preco_alvo === null ? null : Number(r.preco_alvo),
    falhasSeguidas: r.falhas_seguidas,
  }));
}

// Devolve pra fila quem falhou por motivo passageiro do Mercado Livre, pra uma
// segunda rodada depois de uma pausa. Só chamada com a fila vazia (ninguém
// mais está gravando falha nessa campanha nesse momento).
async function devolverFalhasPassageirasPraFila(campanhaId: number): Promise<number> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query<{ falhas_itens: FalhaItem[] }>(
      "SELECT falhas_itens FROM promocoes_campanhas WHERE id = $1 FOR UPDATE",
      [campanhaId]
    );
    const falhas = rows[0]?.falhas_itens ?? [];
    const voltam = falhas.filter((f) => f.passageiro === true && typeof f.percentual === "number");
    if (voltam.length === 0) {
      await client.query("ROLLBACK");
      return 0;
    }
    const ficam = falhas.filter((f) => !voltam.includes(f));
    await client.query(
      `UPDATE promocoes_campanhas
       SET falhas_itens = $2::jsonb, itens_processados = GREATEST(itens_processados - $3, 0)
       WHERE id = $1`,
      [campanhaId, JSON.stringify(ficam), voltam.length]
    );
    await client.query(
      `INSERT INTO promocoes_itens_pendentes (campanha_id, item_id, percentual, falhas_seguidas, preco_alvo)
       SELECT $1, t.item_id, t.percentual, t.falhas, t.preco_alvo
       FROM unnest($2::text[], $3::numeric[], $4::int[], $5::numeric[]) AS t(item_id, percentual, falhas, preco_alvo)
       ON CONFLICT (campanha_id, item_id) DO NOTHING`,
      [
        campanhaId,
        voltam.map((f) => f.itemId),
        voltam.map((f) => f.percentual as number),
        // A falha que está sendo desfeita não conta: se falhar de novo, volta a somar.
        voltam.map((f) => Math.max(0, (f.falhasSeguidas ?? 1) - 1)),
        voltam.map((f) => (typeof f.precoAlvo === "number" ? f.precoAlvo : null)),
      ]
    );
    await client.query("COMMIT");
    return voltam.length;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

// Campanhas com a fila sendo processada agora NESTE servidor. Evita duas
// rodadas da mesma campanha ao mesmo tempo (retomada automática + alguém
// adicionando itens pela tela, por exemplo): a que já está rodando pega os
// itens novos sozinha, porque relê a fila do banco até ela esvaziar.
const campanhasEmProcessamento = new Set<number>();

function iniciarProcessamento(campanhaId: number): void {
  processarFilaDaCampanha(campanhaId).catch((err) => {
    console.error(`Falha no processamento da campanha ${campanhaId}:`, err);
  });
}

async function processarFilaDaCampanha(campanhaId: number): Promise<void> {
  if (campanhasEmProcessamento.has(campanhaId)) return;
  campanhasEmProcessamento.add(campanhaId);
  try {
    const { rows } = await pool.query<{ loja_id: number; promotion_id: string; promotion_id_antiga: string | null }>(
      `SELECT c.loja_id, c.promotion_id, a.promotion_id AS promotion_id_antiga
       FROM promocoes_campanhas c
       LEFT JOIN promocoes_campanhas a ON a.id = c.campanha_anterior_id
       WHERE c.id = $1`,
      [campanhaId]
    );
    if (rows.length === 0) return;
    const { loja_id: lojaId, promotion_id: promotionId, promotion_id_antiga: antiga } = rows[0];
    // Placeholder de campanha registrada manualmente sem ID real (ver
    // registrarCampanhaExistente) — não existe no Mercado Livre, não adianta
    // tentar desbloquear item nela.
    const promotionIdAntiga = antiga && !antiga.startsWith("EXTERNA-") ? antiga : null;

    await pool.query(
      "UPDATE promocoes_campanhas SET processamento = 'em_andamento', erro_processamento = NULL WHERE id = $1",
      [campanhaId]
    );

    let repescou = false;
    for (;;) {
      const lote = await lerFila(campanhaId);
      if (lote.length === 0) {
        if (repescou) break;
        repescou = true;
        if ((await devolverFalhasPassageirasPraFila(campanhaId)) === 0) break;
        await esperar(ESPERA_REPESCAGEM_MS);
        continue;
      }
      const precos = await getItemsBasicInfo(
        lojaId,
        lote.map((i) => i.itemId)
      );
      for (let i = 0; i < lote.length; i += ITENS_EM_PARALELO) {
        await Promise.all(
          lote
            .slice(i, i + ITENS_EM_PARALELO)
            .map((item) => processarUmItemCampanha(campanhaId, lojaId, promotionId, item, precos, promotionIdAntiga))
        );
      }
    }
    await pool.query("UPDATE promocoes_campanhas SET processamento = 'concluido' WHERE id = $1", [campanhaId]);
  } catch (err) {
    // O que não foi processado continua na fila: o ciclo de 4h retoma sozinho
    // (ver retomarCampanhasComFila).
    const mensagem = err instanceof Error ? err.message : "Erro desconhecido.";
    await pool
      .query("UPDATE promocoes_campanhas SET processamento = 'erro', erro_processamento = $2 WHERE id = $1", [
        campanhaId,
        mensagem,
      ])
      .catch(() => undefined);
  } finally {
    campanhasEmProcessamento.delete(campanhaId);
  }
}

function mensagemErro(err: unknown): string {
  const resposta = (err as { response?: { data?: { message?: string } } })?.response;
  if (resposta?.data?.message) return resposta.data.message;
  if (axios.isAxiosError(err) && !err.response) return "Sem resposta do Mercado Livre (falha de conexão).";
  return "Falha ao adicionar item — provavelmente não elegível (reputação, condição ou exposição do anúncio).";
}

// Recusas que são do momento do Mercado Livre, não do anúncio: vale repetir.
// As mensagens são as que apareceram de verdade nas campanhas (centenas de
// anúncios ficaram de fora por elas, sem nenhuma segunda tentativa).
function ehErroPassageiro(err: unknown): boolean {
  const status = (err as { response?: { status?: number } })?.response?.status;
  if (axios.isAxiosError(err) && !err.response) return true;
  if (status === 429 || (status !== undefined && status >= 500)) return true;
  return /capacity constraint|something went wrong|REST_CLIENT_ERROR|SIBLING_CREATION_IN_PROCESS|too many requests/i.test(
    mensagemErro(err)
  );
}

// Adiciona o item repetindo a chamada quando a recusa é passageira. Devolve
// null se entrou, ou o último erro.
async function adicionarInsistindo(
  lojaId: number,
  itemId: string,
  promotionId: string,
  dealPrice: number
): Promise<{ erro: unknown } | null> {
  for (let tentativa = 0; ; tentativa++) {
    try {
      await adicionarItemCampanha(lojaId, itemId, promotionId, "SELLER_CAMPAIGN", dealPrice);
      return null;
    } catch (err) {
      if (!ehErroPassageiro(err) || tentativa >= ESPERAS_NOVA_TENTATIVA_MS.length) return { erro: err };
      await esperar(ESPERAS_NOVA_TENTATIVA_MS[tentativa]);
    }
  }
}

// "Locked"/"LockedEntityException" é o Mercado Livre recusando o item porque
// ele ainda está preso numa promoção antiga ativa (achado ao vivo renovando
// campanha 2 dias antes dela vencer, com a antiga ainda rodando). Em vez de
// desistir do item, tira ele da campanha antiga (libera o cadeado) e tenta
// de novo uma vez — só nesse caso específico; qualquer outro motivo de falha
// (revisão, percentual fora da faixa) não mexe na campanha antiga.
function ehErroDeTravamento(mensagem: string): boolean {
  return /locked/i.test(mensagem);
}

async function tentarAdicionarComDesbloqueio(
  lojaId: number,
  itemId: string,
  promotionId: string,
  dealPrice: number,
  promotionIdAntiga: string | null
): Promise<{ falha: string | null; passageiro: boolean }> {
  const primeira = await adicionarInsistindo(lojaId, itemId, promotionId, dealPrice);
  if (primeira === null) return { falha: null, passageiro: false };

  const mensagem = mensagemErro(primeira.erro);
  if (!promotionIdAntiga || !ehErroDeTravamento(mensagem)) {
    return { falha: mensagem, passageiro: ehErroPassageiro(primeira.erro) };
  }
  try {
    await removerItemCampanha(lojaId, itemId, promotionIdAntiga, "SELLER_CAMPAIGN");
  } catch {
    // Segue tentando mesmo sem conseguir tirar da antiga — ela pode já ter
    // vencido ou o item já ter saído sozinho nesse meio tempo.
  }
  const segunda = await adicionarInsistindo(lojaId, itemId, promotionId, dealPrice);
  if (segunda === null) return { falha: null, passageiro: false };
  return { falha: mensagemErro(segunda.erro), passageiro: ehErroPassageiro(segunda.erro) };
}

// getItemsBasicInfo perde anúncios quando o lote dele dá 403 (ver CLAUDE.md):
// antes de dar o anúncio como "não encontrado", lê ele sozinho.
async function lerAnuncioSozinho(lojaId: number, itemId: string): Promise<{ price: number; title?: string } | undefined> {
  try {
    const item = await getItemFullComToken(lojaId, itemId);
    return { price: item.price, title: item.title };
  } catch {
    return undefined;
  }
}

// Processa um item da fila e tira ele de lá, tenha entrado ou não — é isso
// que garante que a fila sempre anda. Quem não entra fica em falhas_itens com
// o percentual, pra repescagem e pra renovação seguinte tentarem de novo.
async function processarUmItemCampanha(
  campanhaId: number,
  lojaId: number,
  promotionId: string,
  item: ItemPendente,
  precos: Map<string, { price: number; title?: string }>,
  promotionIdAntiga: string | null = null
): Promise<void> {
  const { itemId } = item;
  const info = precos.get(itemId) ?? (await lerAnuncioSozinho(lojaId, itemId));
  // Preço fixo da campanha anterior quando ainda vale; senão, o percentual.
  const preco = info ? precoDaRenovacao(info.price, item.precoAlvo, item.percentual) : null;
  const percentual = preco?.percentual ?? null;
  let falha: string | null = null;
  let passageiro = false;
  let dealPrice = 0;
  if (!info) {
    falha = "Anúncio não encontrado.";
  } else if (preco === null) {
    // Item fora da faixa aceita pelo ML não trava o lote inteiro — fica de
    // fora só ele, com o motivo explicado.
    falha =
      typeof item.precoAlvo === "number"
        ? `O preço R$ ${item.precoAlvo.toFixed(2)} não cabe mais: com o preço cheio de agora (R$ ${info.price.toFixed(2)}) o desconto fica fora do que o ML aceita (${PERCENTUAL_MINIMO}-${PERCENTUAL_MAXIMO}%).`
        : `Percentual (${item.percentual.toFixed(1)}%) fora da faixa aceita pelo ML (${PERCENTUAL_MINIMO}-${PERCENTUAL_MAXIMO}%).`;
  } else {
    dealPrice = preco.dealPrice;
    if (typeof item.precoAlvo === "number" && !preco.fixo) {
      console.warn(
        `Promoções: ${itemId} não repete o preço R$ ${item.precoAlvo.toFixed(2)} (preço cheio agora R$ ${info.price.toFixed(2)}), usou o percentual.`
      );
    }
    const resultado = await tentarAdicionarComDesbloqueio(lojaId, itemId, promotionId, dealPrice, promotionIdAntiga);
    falha = resultado.falha;
    passageiro = resultado.passageiro;
  }

  if (falha === null && info && percentual !== null) {
    await pool.query(
      `INSERT INTO promocoes_itens (campanha_id, item_id, titulo, preco_original, deal_price, percentual)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [campanhaId, itemId, info.title ?? null, info.price, dealPrice, percentual]
    );
    await pool.query(
      "UPDATE promocoes_campanhas SET itens_processados = itens_processados + 1, itens_ok = itens_ok + 1 WHERE id = $1",
      [campanhaId]
    );
  } else {
    const registro: FalhaItem = {
      itemId,
      erro: falha ?? "Falha ao adicionar item.",
      percentual: item.percentual,
      ...(typeof item.precoAlvo === "number" ? { precoAlvo: item.precoAlvo } : {}),
      falhasSeguidas: item.falhasSeguidas + 1,
      ...(passageiro ? { passageiro: true } : {}),
    };
    await pool.query(
      `UPDATE promocoes_campanhas
       SET itens_processados = itens_processados + 1,
           falhas_itens = falhas_itens || $2::jsonb
       WHERE id = $1`,
      [campanhaId, JSON.stringify([registro])]
    );
  }
  await pool.query("DELETE FROM promocoes_itens_pendentes WHERE campanha_id = $1 AND item_id = $2", [campanhaId, itemId]);
}

// Quem entra na renovação de uma campanha. Antes era só quem tinha entrado na
// anterior: qualquer falha, mesmo de um minuto, tirava o anúncio de todas as
// renovações seguintes, e a promoção só encolhia (Hangar: 801 anúncios em
// setembro, 112 em dezembro de 2026). Agora entram também:
//   - quem ficou na fila sem ser processado (campanha que parou no meio);
//   - quem falhou na anterior, até MAX_FALHAS_SEGUIDAS renovações seguidas.
// O percentual de quem falhou vem do registro da falha ou, nos registros
// antigos (sem percentual), da última campanha da corrente em que ele entrou.
async function itensParaRenovar(campanhaAntigaId: number, statusAntiga: string): Promise<ItemComPercentual[]> {
  const itens = new Map<string, ItemComPercentual>();

  const { rows: entraram } = await pool.query<{
    item_id: string;
    preco_original: string;
    deal_price: string;
    percentual: string | null;
  }>("SELECT item_id, preco_original, deal_price, percentual FROM promocoes_itens WHERE campanha_id = $1", [
    campanhaAntigaId,
  ]);
  const percentualDoRegistro = (r: { preco_original: string; deal_price: string; percentual: string | null }) => {
    if (r.percentual !== null) return Number(r.percentual);
    const precoOriginal = Number(r.preco_original);
    return precoOriginal > 0 ? (1 - Number(r.deal_price) / precoOriginal) * 100 : 0;
  };
  for (const r of entraram) {
    itens.set(r.item_id, {
      itemId: r.item_id,
      percentual: percentualDoRegistro(r),
      precoAlvo: Number(r.deal_price),
      falhasSeguidas: 0,
    });
  }

  // Campanha apagada no Mercado Livre continua renovando como sempre renovou
  // (só com quem estava nela): trazer de volta quem tinha ficado de fora de
  // uma promoção que alguém apagou seria ampliar por conta própria.
  if (statusAntiga === "deleted") return Array.from(itens.values());

  const { rows: naFila } = await pool.query<{
    item_id: string;
    percentual: string;
    preco_alvo: string | null;
    falhas_seguidas: number;
  }>(
    "SELECT item_id, percentual, preco_alvo, falhas_seguidas FROM promocoes_itens_pendentes WHERE campanha_id = $1",
    [campanhaAntigaId]
  );
  for (const r of naFila) {
    if (itens.has(r.item_id)) continue;
    itens.set(r.item_id, {
      itemId: r.item_id,
      percentual: Number(r.percentual),
      ...(r.preco_alvo !== null ? { precoAlvo: Number(r.preco_alvo) } : {}),
      falhasSeguidas: r.falhas_seguidas,
    });
  }

  const { rows: campanha } = await pool.query<{ falhas_itens: FalhaItem[] }>(
    "SELECT falhas_itens FROM promocoes_campanhas WHERE id = $1",
    [campanhaAntigaId]
  );
  const semPercentual: string[] = [];
  for (const f of campanha[0]?.falhas_itens ?? []) {
    if (itens.has(f.itemId)) continue;
    const falhasSeguidas = f.falhasSeguidas ?? 1;
    if (falhasSeguidas >= MAX_FALHAS_SEGUIDAS) continue;
    if (typeof f.percentual === "number") {
      itens.set(f.itemId, {
        itemId: f.itemId,
        percentual: f.percentual,
        ...(typeof f.precoAlvo === "number" ? { precoAlvo: f.precoAlvo } : {}),
        falhasSeguidas,
      });
    } else {
      semPercentual.push(f.itemId);
    }
  }

  if (semPercentual.length > 0) {
    const { rows: daCorrente } = await pool.query<{
      item_id: string;
      preco_original: string;
      deal_price: string;
      percentual: string | null;
    }>(
      `WITH RECURSIVE corrente AS (
         SELECT id, campanha_anterior_id, 0 AS nivel FROM promocoes_campanhas WHERE id = $1
         UNION ALL
         SELECT c.id, c.campanha_anterior_id, corrente.nivel + 1
         FROM promocoes_campanhas c
         JOIN corrente ON c.id = corrente.campanha_anterior_id
         WHERE corrente.nivel < 40
       )
       SELECT DISTINCT ON (i.item_id) i.item_id, i.preco_original, i.deal_price, i.percentual
       FROM corrente
       JOIN promocoes_itens i ON i.campanha_id = corrente.id
       WHERE i.item_id = ANY($2)
       ORDER BY i.item_id, corrente.nivel ASC`,
      [campanhaAntigaId, semPercentual]
    );
    for (const r of daCorrente) {
      if (itens.has(r.item_id)) continue;
      itens.set(r.item_id, {
        itemId: r.item_id,
        percentual: percentualDoRegistro(r),
        precoAlvo: Number(r.deal_price),
        falhasSeguidas: 1,
      });
    }
  }

  return Array.from(itens.values());
}

export interface AnuncioEncontradoPorSku {
  itemId: string;
  titulo: string;
  preco: number;
}

// Varre os anúncios ATIVOS da loja (mesmo escaneamento usado pela descoberta
// automática, ver listarItensAtivos) e filtra pelo SKU normalizado — mesmo
// critério do Financeiro (normalizarSku), pra bater SKU digitado com
// grafia/maiúscula diferente da cadastrada no anúncio. Em loja grande
// (Catedral passa de mil anúncios ativos) isso pode levar alguns segundos:
// aceitável porque é sob demanda, pra uma loja só, não as 16 do grupo.
export async function buscarAnunciosAtivosPorSku(lojaId: number, sku: string): Promise<AnuncioEncontradoPorSku[]> {
  const loja = (await listLojas()).find((l) => l.id === lojaId);
  if (!loja || loja.ml_user_id === null) {
    throw new Error("Essa loja não tem conta do Mercado Livre conectada.");
  }

  const skuNorm = normalizarSku(sku);
  const itemIds = await listarItensAtivos(lojaId, loja.ml_user_id);
  const info = await getItemsBasicInfo(lojaId, itemIds);

  const encontrados: AnuncioEncontradoPorSku[] = [];
  for (const item of info.values()) {
    if (!item.seller_custom_field) continue;
    if (normalizarSku(item.seller_custom_field) !== skuNorm) continue;
    encontrados.push({ itemId: item.id, titulo: item.title, preco: item.price });
  }
  return encontrados;
}

// Acrescenta itens na campanha PRÓPRIA já em andamento da loja (a "Promoção
// Geral" que aparece no resumo da Agenda, ver campanhaPropriaQueVencePrimeiro) — NÃO
// cria uma campanha nova. Se já rastreamos essa campanha localmente (achada
// antes pela descoberta automática, ou por uma adição anterior por aqui),
// soma os itens nela; senão, começa a rastrear agora. Reaproveita
// processarItensCampanha (mesmo processamento em segundo plano + progresso
// da criação normal), só pulando a etapa de criar a campanha no ML.
export async function adicionarItensNaPromocaoGeral(
  lojaId: number,
  itens: ItemComPercentual[]
): Promise<ResultadoCriarCampanha> {
  if (itens.length === 0) {
    throw new Error("Selecione ao menos um anúncio.");
  }

  const loja = (await listLojas()).find((l) => l.id === lojaId);
  if (!loja || loja.ml_user_id === null) {
    throw new Error("Essa loja não tem conta do Mercado Livre conectada.");
  }

  const ativa = await campanhaPropriaQueVencePrimeiro(lojaId, loja.ml_user_id);
  if (!ativa) {
    throw new Error(
      "Essa loja não tem uma Promoção Geral em andamento agora no Mercado Livre — crie uma campanha primeiro."
    );
  }

  const { rows: existentes } = await pool.query<{ id: number }>(
    "SELECT id FROM promocoes_campanhas WHERE loja_id = $1 AND promotion_id = $2",
    [lojaId, ativa.promotionId]
  );

  let campanhaId: number;
  if (existentes.length > 0) {
    campanhaId = existentes[0].id;
    await pool.query(
      "UPDATE promocoes_campanhas SET itens_total = itens_total + $2, processamento = 'em_andamento' WHERE id = $1",
      [campanhaId, itens.length]
    );
  } else {
    const percentualMedio = itens.reduce((s, i) => s + i.percentual, 0) / itens.length;
    const { rows } = await pool.query<{ id: number }>(
      `INSERT INTO promocoes_campanhas
         (loja_id, promotion_id, nome, percentual_desconto, data_inicio, data_fim, status, processamento, itens_total)
       VALUES ($1, $2, $3, $4, $5, $6, 'started', 'em_andamento', $7)
       RETURNING id`,
      [lojaId, ativa.promotionId, ativa.nome, percentualMedio, dataISO(new Date()), ativa.finishDate.slice(0, 10), itens.length]
    );
    campanhaId = rows[0].id;
  }

  await enfileirarItens(campanhaId, itens);
  iniciarProcessamento(campanhaId);

  return { campanhaId, promotionId: ativa.promotionId, nome: ativa.nome, itens: [], emAndamento: true, itensTotal: itens.length };
}

export interface RegistroExistente {
  lojaId: number;
  nome: string;
  percentualDesconto: number;
  itemIds: string[];
  dataFim: string; // YYYY-MM-DD
  promotionId?: string;
}

// Registra uma campanha que JÁ EXISTE no Mercado Livre (criada direto por
// lá, antes desse módulo existir) — não cria nada novo, não chama nenhum
// endpoint de escrita do ML. Só lê o preço atual de cada item (leitura,
// sem risco) pra guardar um registro consistente, e grava no banco como
// se já estivesse rodando (status "started"). A partir daqui ela passa a
// aparecer na lista e pode ser recriada normalmente quando vencer.
export async function registrarCampanhaExistente(reg: RegistroExistente): Promise<ResultadoCriarCampanha> {
  if (reg.percentualDesconto < PERCENTUAL_MINIMO || reg.percentualDesconto > PERCENTUAL_MAXIMO) {
    throw new Error(`Percentual precisa ficar entre ${PERCENTUAL_MINIMO}% e ${PERCENTUAL_MAXIMO}%.`);
  }
  if (reg.itemIds.length === 0) {
    throw new Error("Informe ao menos um item.");
  }

  const promotionId = reg.promotionId?.trim() || `EXTERNA-${Date.now()}-${Math.floor(Math.random() * 10000)}`;
  const precos = await getItemsBasicInfo(reg.lojaId, reg.itemIds);
  const itensResultado: ResultadoItemCampanha[] = [];

  for (const itemId of reg.itemIds) {
    const info = precos.get(itemId);
    if (!info) {
      itensResultado.push({ itemId, ok: false, erro: "Anúncio não encontrado." });
      continue;
    }
    const dealPrice = arredondarCentavos(info.price * (1 - reg.percentualDesconto / 100));
    itensResultado.push({ itemId, ok: true, precoOriginal: info.price, dealPrice });
  }

  const { rows } = await pool.query<{ id: number }>(
    `INSERT INTO promocoes_campanhas
       (loja_id, promotion_id, nome, percentual_desconto, data_inicio, data_fim, status)
     VALUES ($1, $2, $3, $4, $5, $6, 'started')
     RETURNING id`,
    [reg.lojaId, promotionId, reg.nome, reg.percentualDesconto, dataISO(new Date()), reg.dataFim]
  );
  const campanhaId = rows[0].id;

  for (const item of itensResultado) {
    if (!item.ok || item.precoOriginal === undefined || item.dealPrice === undefined) continue;
    const info = precos.get(item.itemId);
    await pool.query(
      `INSERT INTO promocoes_itens (campanha_id, item_id, titulo, preco_original, deal_price)
       VALUES ($1, $2, $3, $4, $5)`,
      [campanhaId, item.itemId, info?.title ?? null, item.precoOriginal, item.dealPrice]
    );
  }

  return { campanhaId, promotionId, nome: reg.nome, itens: itensResultado };
}

// Lê a campanha antiga do banco e recria com o mesmo nome (+ sufixo de
// data, pra não bater no erro "name already exists" do Mercado Livre),
// mesmos itens — preço recalculado do zero em cima do preço ATUAL de cada
// item, não repete o preço antigo (pode estar desatualizado se o produto
// mudou de preço nesse meio tempo).
//
// Quem entra na campanha nova: ver itensParaRenovar (os que estavam na
// antiga MAIS os que ficaram de fora dela e ainda merecem nova tentativa).
//
// O percentual usado é o de CADA ITEM individualmente (o gravado quando ele
// entrou, ou calculado do preco_original/deal_price nos registros antigos),
// não a média da campanha — campanhas descobertas automaticamente no Mercado Livre podem
// ter % bem diferente por item (ticket alto com % baixo, ticket baixo com
// % alto), e achatar tudo numa média mudaria o desconto real de cada um.
export async function recriarCampanha(campanhaAntigaId: number): Promise<ResultadoCriarCampanha> {
  const { rows } = await pool.query<{
    loja_id: number;
    nome: string;
    status: string;
  }>("SELECT loja_id, nome, status FROM promocoes_campanhas WHERE id = $1", [campanhaAntigaId]);
  if (rows.length === 0) throw new Error("Campanha não encontrada.");

  const itens = await itensParaRenovar(campanhaAntigaId, rows[0].status);
  if (itens.length === 0) throw new Error("Essa campanha não tem itens registrados pra recriar.");

  // "/" no sufixo já causou "Invalid name" (HTTP 400) numa campanha real -
  // ML parece não aceitar barra no nome da promoção. Usa "-" em vez de "/".
  //
  // ML tem um limite de caracteres pro nome (campo seller_proposition_
  // title), mas a mensagem de erro vem cortada e nunca diz o número real
  // ("may only be characters long", sem o número — bug deles, não nosso).
  // Achado ao vivo: nome de 22 caracteres (sem sufixo) já tinha sido
  // aceito antes (é o nome que ficou salvo dessa campanha), e 30
  // caracteres (com o sufixo antigo " (DD-MM)") foi recusado. Sufixo mais
  // compacto (" DDMM", sem parênteses) + trunca o nome base pra manter o
  // total dentro do que já sabemos que funciona (≤22), em vez de arriscar
  // um número no meio que a gente não testou de verdade.
  const MAX_NOME_CAMPANHA = 22;
  const sufixo = ` ${dataISO(new Date()).split("-").reverse().slice(0, 2).join("")}`;
  // Tira o sufixo de data da renovação anterior (" DDMM", com letra opcional) antes de
  // truncar, senão o nome vai perdendo caracteres a cada renovação.
  const nomeSemSufixo = rows[0].nome.replace(/ \d{4}[B-F]?$/, "");

  // Não duplica: se esta campanha já tem uma renovação viva (em andamento, ou
  // concluída com itens), recriar de novo criaria uma promoção repetida.
  const { rows: filhas } = await pool.query<{ id: number; nome: string }>(
    `SELECT id, nome FROM promocoes_campanhas
     WHERE campanha_anterior_id = $1
       AND (processamento = 'em_andamento' OR (processamento = 'concluido' AND itens_ok > 0))
     LIMIT 1`,
    [campanhaAntigaId]
  );
  if (filhas.length > 0) {
    throw new Error(
      `Esta campanha já foi renovada: "${filhas[0].nome}" (id ${filhas[0].id}). Confira essa antes de recriar de novo.`
    );
  }

  // Nome já usado no Mercado Livre (ex.: tentativa anterior que criou lá mas
  // não chegou a gravar aqui, ou promoção criada na mão): tenta de novo com
  // uma letra no fim do sufixo (B, C, D...), sempre dentro do limite de
  // caracteres. Letra e não "/", que o ML recusa.
  const LETRAS = ["", "B", "C", "D", "E", "F"];
  let ultimoErro: unknown = null;
  for (const letra of LETRAS) {
    const sufixoTentativa = sufixo + letra;
    const base = nomeSemSufixo.slice(0, Math.max(0, MAX_NOME_CAMPANHA - sufixoTentativa.length)).trimEnd();
    try {
      const resultado = await criarCampanha(rows[0].loja_id, base + sufixoTentativa, itens, campanhaAntigaId);
      await pool.query("UPDATE promocoes_campanhas SET erro_renovacao = NULL WHERE id = $1", [campanhaAntigaId]);
      return resultado;
    } catch (err) {
      if (!(err instanceof ErroNomeJaExiste)) throw err;
      ultimoErro = err;
    }
  }
  throw ultimoErro;
}

export async function listarCampanhas(lojaIdFiltro?: number, lojasPermitidas?: number[]): Promise<Campanha[]> {
  const lojas = (await listLojas()).filter(
    (l) => (lojaIdFiltro === undefined || l.id === lojaIdFiltro) && (lojasPermitidas === undefined || lojasPermitidas.includes(l.id))
  );
  const lojaIds = lojas.map((l) => l.id);
  if (lojaIds.length === 0) return [];

  const { rows } = await pool.query<{
    id: number;
    loja_id: number;
    loja_nome: string;
    promotion_id: string;
    nome: string;
    percentual_desconto: string;
    data_inicio: string;
    data_fim: string;
    status: string;
    campanha_anterior_id: number | null;
    processamento: string;
    itens_total: number;
    itens_processados: number;
    itens_ok: number;
    falhas_itens: { itemId: string; erro: string }[];
    erro_processamento: string | null;
    erro_renovacao: string | null;
    renovacao_tentada_em: string | null;
  }>(
    `SELECT c.id, c.loja_id, l.nome AS loja_nome, c.promotion_id, c.nome, c.percentual_desconto,
            c.data_inicio::text AS data_inicio, c.data_fim::text AS data_fim, c.status, c.campanha_anterior_id,
            c.processamento, c.itens_total, c.itens_processados, c.itens_ok, c.falhas_itens, c.erro_processamento,
            c.erro_renovacao, c.renovacao_tentada_em::text AS renovacao_tentada_em
     FROM promocoes_campanhas c
     JOIN lojas l ON l.id = c.loja_id
     WHERE c.loja_id = ANY($1)
     ORDER BY c.data_fim ASC`,
    [lojaIds]
  );

  const itensPorCampanha = new Map<number, CampanhaItem[]>();
  if (rows.length > 0) {
    const { rows: itensRows } = await pool.query<{
      campanha_id: number;
      item_id: string;
      titulo: string | null;
      preco_original: string;
      deal_price: string;
    }>(
      "SELECT campanha_id, item_id, titulo, preco_original, deal_price FROM promocoes_itens WHERE campanha_id = ANY($1)",
      [rows.map((r) => r.id)]
    );
    for (const r of itensRows) {
      if (!itensPorCampanha.has(r.campanha_id)) itensPorCampanha.set(r.campanha_id, []);
      itensPorCampanha.get(r.campanha_id)!.push({
        itemId: r.item_id,
        titulo: r.titulo,
        precoOriginal: Number(r.preco_original),
        dealPrice: Number(r.deal_price),
      });
    }
  }

  return rows.map((r) => ({
    id: r.id,
    lojaId: r.loja_id,
    lojaNome: r.loja_nome,
    promotionId: r.promotion_id,
    nome: r.nome,
    percentualDesconto: Number(r.percentual_desconto),
    dataInicio: r.data_inicio,
    dataFim: r.data_fim,
    status: r.status,
    campanhaAnteriorId: r.campanha_anterior_id,
    processamento: r.processamento,
    itensTotal: r.itens_total,
    itensProcessados: r.itens_processados,
    itensOk: r.itens_ok,
    falhasItens: r.falhas_itens,
    erroProcessamento: r.erro_processamento,
    erroRenovacao: r.erro_renovacao,
    renovacaoTentadaEm: r.renovacao_tentada_em,
    itens: itensPorCampanha.get(r.id) ?? [],
  }));
}

// Apaga só o rastreamento no painel (promocoes_itens some junto via ON
// DELETE CASCADE) — não mexe em nada real no Mercado Livre. Útil pra
// limpar registros incompletos de testes/bugs já corrigidos antes de
// rodar a descoberta de novo.
export async function excluirCampanha(id: number, lojaIdFiltro?: number, lojasPermitidas?: number[]): Promise<void> {
  const lojas = (await listLojas()).filter(
    (l) => (lojaIdFiltro === undefined || l.id === lojaIdFiltro) && (lojasPermitidas === undefined || lojasPermitidas.includes(l.id))
  );
  const lojaIds = lojas.map((l) => l.id);
  // campanha_anterior_id é auto-referenciada (corrente de renovações) — se
  // uma campanha mais nova aponta pra essa, apagar direto bate na foreign
  // key. Desfaz essa referência antes (a campanha nova só perde o "elo com
  // a anterior", continua existindo normalmente).
  await pool.query("UPDATE promocoes_campanhas SET campanha_anterior_id = NULL WHERE campanha_anterior_id = $1", [id]);
  const { rowCount } = await pool.query("DELETE FROM promocoes_campanhas WHERE id = $1 AND loja_id = ANY($2)", [id, lojaIds]);
  if (rowCount === 0) {
    throw new Error("Campanha não encontrada ou sem acesso.");
  }
}

// Limpa todo o rastreamento (respeitando o filtro de loja de quem pediu) —
// mesma observação: só apaga registros do painel, não toca no Mercado Livre.
export async function limparCampanhas(lojaIdFiltro?: number, lojasPermitidas?: number[]): Promise<number> {
  const lojas = (await listLojas()).filter(
    (l) => (lojaIdFiltro === undefined || l.id === lojaIdFiltro) && (lojasPermitidas === undefined || lojasPermitidas.includes(l.id))
  );
  const lojaIds = lojas.map((l) => l.id);
  if (lojaIds.length === 0) return 0;
  // Mesmo motivo do excluirCampanha: desfaz referências de campanha_anterior_id
  // que apontam pra qualquer linha dentro do escopo sendo apagado (inclui
  // campanhas de FORA do escopo que apontem pra uma de dentro, senão a
  // foreign key bloqueia o delete de qualquer jeito).
  await pool.query(
    "UPDATE promocoes_campanhas SET campanha_anterior_id = NULL WHERE campanha_anterior_id IN (SELECT id FROM promocoes_campanhas WHERE loja_id = ANY($1))",
    [lojaIds]
  );
  const { rowCount } = await pool.query("DELETE FROM promocoes_campanhas WHERE loja_id = ANY($1)", [lojaIds]);
  return rowCount ?? 0;
}

// Job periódico (mesmo padrão de iniciarSnapshotAds em adsService.ts):
// mantém o status de cada campanha ainda não "finished" atualizado, sem
// depender de uma consulta ao vivo toda vez que a tela carrega.
export async function sincronizarStatusCampanhas(): Promise<void> {
  // Campanhas registradas manualmente sem ID real (ver registrarCampanhaExistente)
  // ganham um promotion_id placeholder "EXTERNA-..." — não existe no Mercado
  // Livre, consultar isso só geraria erro toda vez sem necessidade.
  const { rows } = await pool.query<{ id: number; loja_id: number; promotion_id: string }>(
    "SELECT id, loja_id, promotion_id FROM promocoes_campanhas WHERE status != 'finished' AND promotion_id NOT LIKE 'EXTERNA-%'"
  );
  for (const r of rows) {
    try {
      const detalhes = await obterDetalhesCampanha(r.loja_id, r.promotion_id);
      await pool.query("UPDATE promocoes_campanhas SET status = $2, atualizado_em = now() WHERE id = $1", [
        r.id,
        detalhes.status,
      ]);
    } catch (err) {
      console.error(`Erro ao sincronizar status da campanha ${r.id}:`, err);
    }
  }
}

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

export interface ProgressoDescoberta {
  emAndamento: boolean;
  lojaAtual: string | null;
  itensVerificados: number;
  totalItens: number;
  campanhasEncontradas: number;
  campanhasCompletadas: number;
  itensComErro: number;
  candidatosDescartados: number;
  amostraErro: string | null;
  // Diagnóstico temporário: histórico (não só o último) da contagem por
  // status de cada campanha processada — amostraErro sozinho sobrescrevia
  // a cada campanha nova, escondendo o dado de campanhas anteriores da
  // mesma varredura (ex.: loja com várias campanhas). Remover quando
  // resolvido.
  diagnosticos: string[];
  erro: string | null;
}

let progressoDescoberta: ProgressoDescoberta = {
  emAndamento: false,
  lojaAtual: null,
  itensVerificados: 0,
  totalItens: 0,
  campanhasEncontradas: 0,
  campanhasCompletadas: 0,
  itensComErro: 0,
  candidatosDescartados: 0,
  amostraErro: null,
  diagnosticos: [],
  erro: null,
};

export function obterProgressoDescoberta(): ProgressoDescoberta {
  return progressoDescoberta;
}

// Concorrência bem baixa (2) e sequencial entre lojas (não roda várias
// lojas ao mesmo tempo) — de propósito mais conservador que o resto do
// sistema, porque aqui o volume é "todo anúncio ativo de cada loja", que
// pode ser bem maior do que qualquer outra busca já feita no painel. Já
// tomamos um 429 (rate limit) com um volume bem menor no DRE antes.
const CONCORRENCIA_DESCOBERTA = 2;

async function descobrirCampanhasNaLoja(lojaId: number, lojaNome: string, mlUserId: number): Promise<void> {
  progressoDescoberta.lojaAtual = lojaNome;
  const itemIds = await listarItensAtivos(lojaId, mlUserId);
  progressoDescoberta.totalItens += itemIds.length;

  // Itens de cada campanha, montados a partir do scan item-a-item abaixo
  // (que já roda pra achar a campanha) em vez do endpoint de listagem por
  // campanha — ver comentário em mercadoLivreApi.ts sobre por que esse
  // endpoint foi abandonado (paginação por offset pouco confiável).
  const itensPorPromotion = new Map<string, { itemId: string; dealPrice: number }[]>();
  // Diagnóstico temporário: todo status visto por promotion_id, não só
  // "started" — pra descobrir o texto exato que o Mercado Livre usa pro
  // item "PROGRAMADA" (já entrou na campanha, mas só assume quando a
  // promoção melhor que está rodando agora nesse item terminar). Dono
  // confirmou que isso deve contar como "da campanha" também, não só
  // "started" — falta só o nome certo do status pra somar direito.
  const statusPorPromotion = new Map<string, Record<string, number>>();
  await comConcorrenciaLimitada(itemIds, CONCORRENCIA_DESCOBERTA, async (itemId) => {
    try {
      const promocoes = await consultarPromocoesDoItem(lojaId, itemId);
      for (const p of promocoes) {
        if (!p.promotionId) continue;
        const contagem = statusPorPromotion.get(p.promotionId) ?? {};
        contagem[p.status] = (contagem[p.status] ?? 0) + 1;
        statusPorPromotion.set(p.promotionId, contagem);

        // Não filtramos por p.type aqui: o valor exato que o ML devolve pra
        // SELLER_CAMPAIGN não foi confirmado contra uma resposta real (só
        // documentação), e getPromocaoStatus (já em produção há tempos, ver
        // mercadoLivreApi.ts) confia só em status === "started" pra esse
        // mesmo endpoint. Falsos positivos (outro tipo de promoção) não
        // registram: obterDetalhesCampanha pede promotion_type=SELLER_CAMPAIGN
        // e falha/pula silenciosamente (catch abaixo) se não bater.
        if (p.status === "started" && p.dealPrice !== null) {
          const lista = itensPorPromotion.get(p.promotionId) ?? [];
          lista.push({ itemId, dealPrice: p.dealPrice });
          itensPorPromotion.set(p.promotionId, lista);
        }
      }
    } catch (err) {
      // item pontual falhou — segue o scan, não trava por causa de um
      // anúncio, mas guardamos uma amostra do erro (ex.: 403
      // PA_UNAUTHORIZED_RESULT_FROM_POLICIES — permissão "Preços e
      // promoções" não habilitada/reautorizada nessa loja, ver
      // getPromocaoStatus em mercadoLivreApi.ts) senão "0 encontradas"
      // fica indistinguível de "deu erro em tudo silenciosamente".
      progressoDescoberta.itensComErro++;
      if (axios.isAxiosError(err)) {
        progressoDescoberta.amostraErro = `HTTP ${err.response?.status}: ${
          (err.response?.data as { message?: string })?.message ?? err.message
        }`;
      } else {
        progressoDescoberta.amostraErro = err instanceof Error ? err.message : "Erro desconhecido";
      }
    } finally {
      progressoDescoberta.itensVerificados++;
    }
  });

  for (const [promotionId, itensDaCampanha] of itensPorPromotion) {
    const jaRastreada = await pool.query<{ id: number; qtd_itens: string }>(
      `SELECT c.id, COUNT(i.id) AS qtd_itens
       FROM promocoes_campanhas c LEFT JOIN promocoes_itens i ON i.campanha_id = c.id
       WHERE c.promotion_id = $1 GROUP BY c.id`,
      [promotionId]
    );
    // Já rastreada E já tem itens: nada a fazer. Já rastreada mas com 0
    // itens: não pula — tenta completar de novo (pode ter sido um erro de
    // leitura antigo, ver diagnóstico abaixo), sem duplicar a campanha.
    const campanhaExistenteId = jaRastreada.rows.length > 0 ? jaRastreada.rows[0].id : null;
    if (campanhaExistenteId !== null && Number(jaRastreada.rows[0].qtd_itens) > 0) continue;

    try {
      // Preço original vem de getItemsBasicInfo (1 chamada em lote pra até
      // itensDaCampanha.length itens, não 1 por item) — o preço promocional
      // (dealPrice) já foi capturado no scan item-a-item acima.
      const [detalhes, infoItens] = await Promise.all([
        obterDetalhesCampanha(lojaId, promotionId),
        getItemsBasicInfo(lojaId, itensDaCampanha.map((i) => i.itemId)),
      ]);

      const itensCampanha: MlItemCampanha[] = itensDaCampanha.flatMap((i) => {
        const info = infoItens.get(i.itemId);
        if (!info) return [];
        return [{ itemId: i.itemId, status: "started", price: i.dealPrice, originalPrice: info.price }];
      });

      const statusDaCampanha = statusPorPromotion.get(promotionId) ?? {};

      progressoDescoberta.diagnosticos.push(
        `[${promotionId} / ${detalhes.name}] itens_com_started=${itensDaCampanha.length} com_preco_original=${itensCampanha.length} status_vistos=${JSON.stringify(statusDaCampanha)} itens_ativos_na_loja=${itemIds.length}`
      );

      if (itensCampanha.length === 0 && campanhaExistenteId !== null) {
        continue; // já registrada, só faltavam os itens — sem novidade, segue
      }

      let campanhaId = campanhaExistenteId;
      if (campanhaId === null) {
        const { rows } = await pool.query<{ id: number }>(
          `INSERT INTO promocoes_campanhas (loja_id, promotion_id, nome, percentual_desconto, data_inicio, data_fim, status)
           VALUES ($1, $2, $3, $4, $5::text::date, $6::text::date, $7)
           RETURNING id`,
          [
            lojaId,
            promotionId,
            detalhes.name,
            // percentual médio dos itens da campanha (cada item pode ter %
            // levemente diferente, arredondado pelo preço) — guardamos um
            // valor representativo pra exibição, não afeta o recálculo na
            // hora de recriar (que usa o preço atual de novo).
            itensCampanha.length > 0
              ? itensCampanha.reduce((s, it) => s + (1 - it.price / it.originalPrice) * 100, 0) / itensCampanha.length
              : 0,
            detalhes.start_date.slice(0, 10),
            detalhes.finish_date.slice(0, 10),
            detalhes.status,
          ]
        );
        campanhaId = rows[0].id;
      }

      for (const it of itensCampanha) {
        await pool.query(
          `INSERT INTO promocoes_itens (campanha_id, item_id, titulo, preco_original, deal_price) VALUES ($1, $2, $3, $4, $5)`,
          [campanhaId, it.itemId, null, it.originalPrice, it.price]
        );
      }
      if (campanhaExistenteId === null) {
        progressoDescoberta.campanhasEncontradas++;
      } else if (itensCampanha.length > 0) {
        progressoDescoberta.campanhasCompletadas++;
      }
    } catch (err) {
      // Candidato tinha status "started" em consultarPromocoesDoItem, mas
      // obterDetalhesCampanha (que exige promotion_type=SELLER_CAMPAIGN)
      // rejeitou — normalmente porque é outro tipo de promoção do ML
      // (oferta do dia, preço mínimo garantido, etc.), não uma campanha do
      // vendedor. Contamos em vez de só logar no servidor, pra dar pra ver
      // pela tela se é isso que está zerando a descoberta.
      progressoDescoberta.candidatosDescartados++;
      if (axios.isAxiosError(err)) {
        progressoDescoberta.amostraErro = `Descartado ${promotionId} — HTTP ${err.response?.status}: ${
          (err.response?.data as { message?: string })?.message ?? err.message
        }`;
      } else {
        progressoDescoberta.amostraErro = `Descartado ${promotionId} — ${err instanceof Error ? err.message : "erro desconhecido"}`;
      }
      console.error(`Erro ao registrar campanha descoberta ${promotionId}:`, err);
    }
  }
}

// Varre todo anúncio ativo de cada loja perguntando "você está em alguma
// campanha?" — não tem outro jeito de descobrir campanhas que já existem
// no Mercado Livre (criadas antes desse módulo, direto por lá), porque
// não existe endpoint de "listar minhas campanhas". Roda uma loja de cada
// vez (não em paralelo entre lojas) com concorrência baixa dentro de cada
// uma — ver CONCORRENCIA_DESCOBERTA.
export async function iniciarDescobertaCampanhas(lojaIdFiltro?: number, lojasPermitidas?: number[]): Promise<void> {
  if (progressoDescoberta.emAndamento) {
    throw new Error("Já tem uma descoberta em andamento.");
  }
  progressoDescoberta = {
    emAndamento: true,
    lojaAtual: null,
    itensVerificados: 0,
    totalItens: 0,
    campanhasEncontradas: 0,
    campanhasCompletadas: 0,
    itensComErro: 0,
    candidatosDescartados: 0,
    amostraErro: null,
    diagnosticos: [],
    erro: null,
  };

  const lojas = (await listLojas()).filter(
    (l) =>
      l.ml_user_id !== null &&
      (lojaIdFiltro === undefined || l.id === lojaIdFiltro) &&
      (lojasPermitidas === undefined || lojasPermitidas.includes(l.id))
  );

  (async () => {
    // Cada loja isolada na própria tentativa — uma loja com erro (token
    // vencido, API fora do ar, etc.) não pode derrubar a varredura das
    // outras. Achado ao vivo: um 500 numa única loja travava a descoberta
    // logo na segunda loja, deixando o resto do grupo nunca verificado.
    for (const loja of lojas) {
      try {
        await descobrirCampanhasNaLoja(loja.id, loja.nome, loja.ml_user_id as number);
      } catch (err) {
        const mensagem = err instanceof Error ? err.message : "Falha desconhecida.";
        progressoDescoberta.diagnosticos.push(`${loja.nome}: falhou — ${mensagem}`);
        console.error(`Falha na descoberta da loja ${loja.nome}:`, err);
      }
    }
    progressoDescoberta.emAndamento = false;
    progressoDescoberta.lojaAtual = null;
  })();
}

// Chamada uma vez quando o servidor sobe (deploy = reinício). Campanha que
// estava sendo montada continua de onde parou, pela fila gravada no banco.
export async function retomarCampanhasInterrompidas(): Promise<void> {
  // Em andamento e sem fila: começou antes de a fila existir, então não dá
  // pra saber o que faltava. Fica marcada como antes.
  await pool.query(
    `UPDATE promocoes_campanhas c
     SET processamento = 'erro',
         erro_processamento = 'Interrompida por reinício do servidor. Itens já adicionados continuam na campanha.'
     WHERE c.processamento = 'em_andamento'
       AND NOT EXISTS (SELECT 1 FROM promocoes_itens_pendentes p WHERE p.campanha_id = c.id)`
  );
  await retomarCampanhasComFila();
}

// Retoma toda campanha com itens na fila que não esteja sendo processada
// agora — depois de um reinício ou de uma falha no meio (token, banco). Roda
// também a cada ciclo de 4h.
async function retomarCampanhasComFila(): Promise<void> {
  const hoje = dataISOBR(new Date());
  const { rows } = await pool.query<{ id: number; viva: boolean }>(
    `SELECT c.id, (c.status NOT IN ('finished', 'deleted') AND c.data_fim >= $1::date) AS viva
     FROM promocoes_campanhas c
     WHERE EXISTS (SELECT 1 FROM promocoes_itens_pendentes p WHERE p.campanha_id = c.id)`,
    [hoje]
  );
  for (const r of rows) {
    if (campanhasEmProcessamento.has(r.id)) continue;
    if (r.viva) {
      // Marca já, antes de a renovação automática (que roda logo depois, no
      // mesmo ciclo) olhar pra ela: campanha sendo retomada não é renovada.
      await pool.query("UPDATE promocoes_campanhas SET processamento = 'em_andamento' WHERE id = $1", [r.id]);
      iniciarProcessamento(r.id);
      continue;
    }
    // Campanha que já acabou: não adianta mais adicionar. A fila fica
    // guardada — a renovação usa ela pra saber quem faltou entrar.
    await pool.query(
      `UPDATE promocoes_campanhas
       SET processamento = 'erro',
           erro_processamento = 'A campanha terminou antes de todos os itens serem processados.'
       WHERE id = $1 AND processamento = 'em_andamento'`,
      [r.id]
    );
  }
}

// Dias de antecedência pra renovar sozinho, antes da promoção acabar de
// verdade — pedido explícito do dono pra parar de deixar passar e ficar
// sem promoção ativa até notar manualmente.
const DIAS_ANTES_DE_RENOVAR_AUTOMATICO = 2;

// Renova automaticamente a Promoção Geral de TODAS as lojas do grupo
// conectadas ao Mercado Livre (não só as 4 pessoais do dono — pedido
// explícito pra cobrir todas as contas do sistema) quando falta pouco pra
// acabar. Reaproveita o recriarCampanha já usado pelo botão manual — mesma
// lógica, mesmos itens, preço recalculado na hora, e agora com a tentativa
// de desbloqueio (ver tentarAdicionarComDesbloqueio) pra item que ainda
// estiver preso na campanha antiga.
//
// Guarda contra renovar a mesma campanha duas vezes: só entra quem ainda não
// tem uma campanha mais nova apontando pra ela (campanha_anterior_id) — se a
// criação falhar, não sobra linha nenhuma e a campanha tenta de novo sozinha
// no próximo ciclo (4h).
async function renovarCampanhasProximasDoFim(): Promise<void> {
  const hoje = dataISOBR(new Date());
  const lojaIds = (await listLojas()).filter((l) => l.ml_user_id !== null).map((l) => l.id);
  if (lojaIds.length === 0) return;

  const { rows } = await pool.query<{ id: number; loja_id: number; nome: string; data_fim: string }>(
    `SELECT c.id, c.loja_id, c.nome, c.data_fim::text AS data_fim
     FROM promocoes_campanhas c
     WHERE c.loja_id = ANY($1)
       AND c.status != 'finished'
       -- 'erro' com a campanha ainda de pé também renova: senão uma criação
       -- que parou pela metade deixava a loja sem promoção quando ela vencia.
       AND (c.processamento = 'concluido' OR (c.processamento = 'erro' AND c.data_fim >= $2::date))
       AND c.data_fim <= ($2::date + $3::int)
       AND NOT EXISTS (SELECT 1 FROM promocoes_campanhas seguinte WHERE seguinte.campanha_anterior_id = c.id)`,
    [lojaIds, hoje, DIAS_ANTES_DE_RENOVAR_AUTOMATICO]
  );
  for (const r of rows) {
    try {
      await recriarCampanha(r.id);
      console.log(`Promoção "${r.nome}" (loja ${r.loja_id}) renovada automaticamente — vencia em ${r.data_fim}.`);
    } catch (err) {
      console.error(`Falha ao renovar automaticamente a campanha ${r.id} (${r.nome}):`, err);
      // Fica visível no card da campanha — antes só ia pro log do servidor.
      await pool
        .query("UPDATE promocoes_campanhas SET erro_renovacao = $2, renovacao_tentada_em = now() WHERE id = $1", [
          r.id,
          err instanceof Error ? err.message : "Erro desconhecido.",
        ])
        .catch(() => undefined);
    }
  }
}

export function iniciarSincronizacaoPromocoes(): void {
  async function ciclo() {
    try {
      await sincronizarStatusCampanhas();
    } catch (err) {
      console.error("Erro na sincronização de promoções:", err);
    }
    try {
      await retomarCampanhasComFila();
    } catch (err) {
      console.error("Erro ao retomar campanhas com itens na fila:", err);
    }
    try {
      await renovarCampanhasProximasDoFim();
    } catch (err) {
      console.error("Erro na renovação automática de promoções:", err);
    }
  }
  ciclo();
  setInterval(ciclo, 4 * 60 * 60 * 1000);
}
