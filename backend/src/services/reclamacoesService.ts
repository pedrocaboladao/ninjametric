import axios from "axios";
import { getValidAccessToken, listLojas } from "./tokenStore";
import { comRetentativa } from "./mercadoLivreApi";

// Reclamações do Mercado Livre — etapa 1: SÓ LEITURA. Lista as reclamações de
// uma loja com prazo, motivo, o que o Mercado Livre espera da loja e se a
// reclamação pesa na reputação. Nada daqui responde comprador, devolve
// dinheiro nem abre mediação: isso é das etapas seguintes, sempre no clique.
//
// Em teste: as 4 lojas do dono e só o login dele (começou só na Catedral). Pra abrir pra
// mais lojas ou mais gente é nestas duas constantes (e em podeVerReclamacoes,
// no frontend).
export const DONO_DAS_RECLAMACOES = "pedroca";
export const LOJAS_RECLAMACOES = [1, 2, 3, 4];

// A documentação do Mercado Livre recusa leitura automática (403), então os
// caminhos e os nomes de campo abaixo vêm do que se conhece da API e dos
// trechos que a busca mostrou — NÃO de uma resposta de verdade. Por isso tudo
// aqui é lido com tolerância (campo que faltar vira null, leitura auxiliar que
// falhar vira aviso) e o detalhe devolve também a resposta crua, pra conferir
// na primeira leitura de verdade.
const ML = "https://api.mercadolibre.com";
const BASE = `${ML}/post-purchase/v1/claims`;
const POR_PAGINA = 30;
const MAXIMO_NA_LISTA = 300;
const JUNTOS = 4;

interface MlAcao {
  action?: string;
  mandatory?: boolean;
  due_date?: string | null;
}

interface MlJogador {
  role?: string;
  type?: string;
  user_id?: number | string;
  available_actions?: MlAcao[];
}

interface MlClaim {
  id?: number | string;
  resource?: string;
  resource_id?: number | string;
  status?: string;
  type?: string;
  stage?: string;
  reason_id?: string;
  fulfilled?: boolean;
  quantity_type?: string;
  players?: MlJogador[];
  resolution?: { reason?: string; date_created?: string; benefited?: string[]; closed_by?: string } | null;
  date_created?: string;
  last_updated?: string;
  related_entities?: string[];
}

export type Situacao = "abertas" | "fechadas";

export interface AcaoDaLoja {
  codigo: string;
  nome: string;
  obrigatoria: boolean;
  prazo: string | null;
}

export interface Reputacao {
  // affected | not_affected | not_applies, como o Mercado Livre devolve.
  situacao: string | null;
  // true = ainda dá pra evitar o impacto resolvendo dentro do prazo.
  daPraEvitar: boolean | null;
  prazo: string | null;
}

export interface ProdutoDaVenda {
  itemId: string | null;
  titulo: string;
  sku: string | null;
  quantidade: number;
  precoUnitario: number | null;
}

export interface Reclamacao {
  id: string;
  tipo: string | null;
  tipoNome: string;
  etapa: string | null;
  etapaNome: string;
  situacao: string | null;
  motivoCodigo: string | null;
  motivo: string;
  recurso: string | null;
  recursoId: string | null;
  abertaEm: string | null;
  atualizadaEm: string | null;
  temDevolucao: boolean;
  acoes: AcaoDaLoja[];
  // O prazo mais próximo entre as ações obrigatórias (senão, entre todas); quando
  // as ações vêm sem prazo (o comum, medido), o prazo do resumo da reclamação.
  prazo: string | null;
  // De quem o Mercado Livre está esperando o próximo passo: respondent (a loja),
  // complainant (o comprador) ou mediator (o próprio Mercado Livre).
  vez: string | null;
  vezNome: string | null;
  // Em que pé está e qual foi o problema, nas palavras do Mercado Livre.
  resumo: string | null;
  resumoDetalhe: string | null;
  problema: string | null;
  reputacao: Reputacao | null;
  comprador: string | null;
  totalDaVenda: number | null;
  produtos: ProdutoDaVenda[];
  // Como a reclamação terminou (só nas fechadas).
  desfecho: string | null;
  // Leituras auxiliares que falharam nesta reclamação.
  avisos: string[];
}

export interface ListaDeReclamacoes {
  total: number;
  reclamacoes: Reclamacao[];
  // true quando a loja tem mais reclamações do que a lista traz.
  cortada: boolean;
  // Aviso sobre a própria lista (ex.: não deu pra ler as fechadas mais recentes).
  nota: string | null;
}

const TIPOS: Record<string, string> = {
  mediations: "Reclamação",
  return: "Devolução",
  returns: "Devolução",
  fulfillment: "Reclamação (Full)",
  ml_case: "Cancelamento pelo Mercado Livre",
  cancel_sale: "Cancelamento pela loja",
  cancel_purchase: "Cancelamento pelo comprador",
  change: "Troca",
  service: "Serviço",
};

const ETAPAS: Record<string, string> = {
  claim: "Com o comprador",
  dispute: "Em mediação (o Mercado Livre decide)",
  recontact: "Comprador voltou a reclamar",
  stale: "Parada",
  none: "Sem etapa",
};

const ACOES: Record<string, string> = {
  send_message_to_complainant: "Responder ao comprador",
  send_message_to_mediator: "Responder ao mediador",
  refund: "Devolver o dinheiro",
  allow_return: "Aceitar a devolução",
  allow_return_label: "Aceitar a devolução (gera etiqueta)",
  allow_partial_refund: "Oferecer reembolso parcial",
  open_dispute: "Pedir a mediação do Mercado Livre",
  send_potential_shipping: "Informar a data de envio",
  add_shipping_evidence: "Enviar comprovante de envio",
  send_tracking_number: "Informar o rastreio",
  send_attachments: "Enviar anexo",
  return_review: "Conferir o produto devolvido",
  return_review_ok: "Confirmar que a devolução chegou certa",
  return_review_fail: "Avisar problema na devolução",
};

// Como a reclamação terminou e o que cada lado pediu: os códigos mais comuns em
// palavras; o que não estiver aqui aparece como veio.
const DESFECHOS: Record<string, string> = {
  payment_refunded: "Dinheiro devolvido ao comprador",
  seller_asked_to_close_claim: "Encerrada a pedido da loja",
  worked_out_with_seller: "Resolvida entre comprador e loja",
  coverage_decision: "Decisão do Mercado Livre",
  no_bpp: "Sem cobertura do Mercado Livre",
  return_expired: "O prazo da devolução venceu",
  other: "Outro motivo",
  item_returned: "Produto devolvido",
  opened_claim_by_mistake: "Aberta por engano",
  respondent_timeout: "A loja não respondeu no prazo",
  complainant_timeout: "O comprador não respondeu no prazo",
  product_delivered: "Produto entregue",
  partial_refunded: "Reembolso parcial",
};

const PEDIDOS: Record<string, string> = {
  refund: "Devolução do dinheiro",
  partial_refund: "Reembolso parcial",
  product: "Receber o produto",
  return_product: "Devolver o produto",
  change_product: "Trocar o produto",
};

const VEZ: Record<string, string> = {
  respondent: "Loja",
  complainant: "Comprador",
  mediator: "Mercado Livre",
};

const QUEM: Record<string, string> = {
  complainant: "comprador",
  respondent: "loja",
  mediator: "Mercado Livre",
};

// O começo do código do motivo diz o assunto, quando o nome não pôde ser lido.
const MOTIVO_PELO_COMECO: Array<[string, string]> = [
  ["PNR", "Produto não recebido"],
  ["PDD", "Produto diferente ou com defeito"],
  ["CS", "Compra cancelada"],
];

function texto(v: unknown): string | null {
  if (typeof v === "string") return v.trim() || null;
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  return null;
}

function numero(v: unknown): number | null {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
}

export function nomeDaAcao(codigo: string): string {
  return ACOES[codigo] ?? codigo.replace(/_/g, " ");
}

export function motivoPeloCodigo(codigo: string | null): string {
  if (!codigo) return "Motivo não informado";
  const achado = MOTIVO_PELO_COMECO.find(([comeco]) => codigo.toUpperCase().startsWith(comeco));
  return achado ? achado[1] : `Motivo ${codigo}`;
}

// O que a loja pode fazer agora nesta reclamação. A loja é quem responde
// (respondent); `ml_user_id` chega do banco como texto (BIGINT), por isso a
// comparação é sempre por Number().
export function acoesDaLoja(claim: MlClaim, mlUserId: number | null): AcaoDaLoja[] {
  const jogadores = Array.isArray(claim.players) ? claim.players : [];
  const daLoja =
    jogadores.find((j) => mlUserId !== null && Number(j.user_id) === mlUserId) ?? jogadores.find((j) => j.role === "respondent");
  const brutas = Array.isArray(daLoja?.available_actions) ? daLoja!.available_actions! : [];
  return brutas
    .filter((a): a is MlAcao & { action: string } => typeof a?.action === "string")
    .map((a) => ({
      codigo: a.action,
      nome: nomeDaAcao(a.action),
      obrigatoria: a.mandatory === true,
      prazo: texto(a.due_date),
    }));
}

export function prazoMaisProximo(acoes: AcaoDaLoja[]): string | null {
  const comPrazo = acoes.filter((a) => a.prazo && !Number.isNaN(Date.parse(a.prazo)));
  const obrigatorias = comPrazo.filter((a) => a.obrigatoria);
  const base = obrigatorias.length > 0 ? obrigatorias : comPrazo;
  if (base.length === 0) return null;
  return base.map((a) => a.prazo!).sort((x, y) => Date.parse(x) - Date.parse(y))[0];
}

export function ehDaLoja(claim: MlClaim, mlUserId: number | null): boolean {
  if (mlUserId === null) return false;
  return (Array.isArray(claim.players) ? claim.players : []).some((j) => Number(j.user_id) === mlUserId);
}

function desfechoDe(claim: MlClaim): string | null {
  const r = claim.resolution;
  if (!r) return null;
  const motivo = texto(r.reason);
  const partes = [
    motivo ? DESFECHOS[motivo] ?? motivo.replace(/_/g, " ") : null,
    Array.isArray(r.benefited) && r.benefited.length > 0 ? `a favor de: ${r.benefited.map((b) => QUEM[b] ?? b).join(", ")}` : null,
  ];
  return partes.filter(Boolean).join(" · ") || null;
}

// Monta a linha da tela só com o que veio na própria reclamação; motivo,
// reputação e venda entram depois, cada um na sua leitura.
export function resumir(claim: MlClaim, mlUserId: number | null): Reclamacao {
  const acoes = acoesDaLoja(claim, mlUserId);
  const tipo = texto(claim.type);
  const etapa = texto(claim.stage);
  const motivoCodigo = texto(claim.reason_id);
  return {
    id: texto(claim.id) ?? "",
    tipo,
    tipoNome: tipo ? TIPOS[tipo] ?? tipo : "—",
    etapa,
    etapaNome: etapa ? ETAPAS[etapa] ?? etapa : "—",
    situacao: texto(claim.status),
    motivoCodigo,
    motivo: motivoPeloCodigo(motivoCodigo),
    recurso: texto(claim.resource),
    recursoId: texto(claim.resource_id),
    abertaEm: texto(claim.date_created),
    atualizadaEm: texto(claim.last_updated),
    temDevolucao: Array.isArray(claim.related_entities) && claim.related_entities.includes("return"),
    acoes,
    prazo: prazoMaisProximo(acoes),
    vez: null,
    vezNome: null,
    resumo: null,
    resumoDetalhe: null,
    problema: null,
    reputacao: null,
    comprador: null,
    totalDaVenda: null,
    produtos: [],
    desfecho: desfechoDe(claim),
    avisos: [],
  };
}

function mensagemDoMl(err: unknown): string {
  if (axios.isAxiosError(err)) {
    const corpo = err.response?.data as { message?: unknown; error?: unknown } | undefined;
    const dito = texto(corpo?.message) ?? texto(corpo?.error);
    const status = err.response?.status;
    if (status) return dito ? `${status}: ${dito}` : `erro ${status}`;
    return err.message;
  }
  return err instanceof Error ? err.message : "erro desconhecido";
}

async function ler<T>(lojaId: number, url: string, params?: Record<string, unknown>): Promise<T> {
  const accessToken = await getValidAccessToken(lojaId);
  const { data } = await comRetentativa(() =>
    axios.get<T>(url, { headers: { Authorization: `Bearer ${accessToken}` }, params, timeout: 20000 })
  );
  return data;
}

async function lojaDoTeste(lojaId: number): Promise<number | null> {
  if (!LOJAS_RECLAMACOES.includes(lojaId)) throw new Error("As reclamações ainda estão em teste e não incluem essa loja.");
  const loja = (await listLojas()).find((l) => l.id === lojaId);
  if (!loja) throw new Error("Loja não encontrada.");
  return loja.ml_user_id === null ? null : Number(loja.ml_user_id);
}

async function emLevas<T>(itens: T[], fazer: (item: T) => Promise<void>): Promise<void> {
  let proximo = 0;
  const trabalhar = async () => {
    while (proximo < itens.length) {
      const item = itens[proximo++];
      await fazer(item);
    }
  };
  await Promise.all(Array.from({ length: Math.min(JUNTOS, itens.length) }, trabalhar));
}

// Nome do motivo, guardado na memória: são poucas dezenas de códigos e não
// mudam. Falha não é guardada, pra tentar de novo na próxima leitura.
const motivos = new Map<string, string>();

async function nomeDoMotivo(lojaId: number, codigo: string): Promise<string | null> {
  const guardado = motivos.get(codigo);
  if (guardado) return guardado;
  const data = await ler<{ name?: unknown; detail?: unknown }>(lojaId, `${BASE}/reasons/${encodeURIComponent(codigo)}`);
  // `detail` é a frase; `name` costuma ser um código em inglês (not_received),
  // que só serve quando vem escrito como frase.
  const curto = texto(data?.name);
  const nome = texto(data?.detail) ?? (curto && /\s/.test(curto) ? curto : null);
  if (nome) motivos.set(codigo, nome);
  return nome;
}

export function paraReputacao(data: { affects_reputation?: unknown; has_incentive?: unknown; due_date?: unknown } | null): Reputacao | null {
  if (!data || typeof data !== "object") return null;
  return {
    situacao: texto(data.affects_reputation),
    daPraEvitar: typeof data.has_incentive === "boolean" ? data.has_incentive : null,
    prazo: texto(data.due_date),
  };
}

interface MlPedido {
  total_amount?: unknown;
  buyer?: { nickname?: unknown };
  order_items?: Array<{
    item?: { id?: unknown; title?: unknown; seller_sku?: unknown };
    quantity?: unknown;
    unit_price?: unknown;
  }>;
}

export function produtosDoPedido(pedido: MlPedido | null): ProdutoDaVenda[] {
  const itens = Array.isArray(pedido?.order_items) ? pedido!.order_items! : [];
  return itens.map((i) => ({
    itemId: texto(i.item?.id),
    titulo: texto(i.item?.title) ?? "(sem título)",
    sku: texto(i.item?.seller_sku),
    quantidade: numero(i.quantity) ?? 1,
    precoUnitario: numero(i.unit_price),
  }));
}

// Completa a linha com motivo, reputação e venda. Cada leitura que falha vira
// aviso na linha; nenhuma derruba a lista.
async function completar(lojaId: number, r: Reclamacao): Promise<void> {
  const tarefas: Array<Promise<void>> = [];

  if (r.motivoCodigo) {
    tarefas.push(
      nomeDoMotivo(lojaId, r.motivoCodigo)
        .then((nome) => {
          if (nome) r.motivo = nome;
        })
        .catch((err) => {
          r.avisos.push(`Não li o nome do motivo (${mensagemDoMl(err)}).`);
        })
    );
  }

  // Quem já chegou com a reputação lida (a aba das afetadas) não lê de novo.
  if (!r.reputacao) {
    tarefas.push(
      ler<Record<string, unknown>>(lojaId, `${BASE}/${r.id}/affects-reputation`)
        .then((data) => {
          r.reputacao = paraReputacao(data);
        })
        .catch((err) => {
          r.avisos.push(`Não li se afeta a reputação (${mensagemDoMl(err)}).`);
        })
    );
  }

  // O resumo diz de quem é a vez e o prazo. Medido na Catedral em 30/12/2026:
  // as ações da loja vêm quase sempre vazias ou sem prazo, e é aqui que está.
  tarefas.push(
    ler<Record<string, unknown>>(lojaId, `${BASE}/${r.id}/detail`)
      .then((d) => {
        r.resumo = texto(d?.title);
        r.resumoDetalhe = texto(d?.description);
        r.problema = texto(d?.problem);
        r.vez = texto(d?.action_responsible);
        r.vezNome = r.vez ? VEZ[r.vez] ?? r.vez : null;
        if (!r.prazo) r.prazo = texto(d?.due_date);
      })
      .catch((err) => {
        r.avisos.push(`Não li o resumo da reclamação (${mensagemDoMl(err)}).`);
      })
  );

  if (r.recurso === "order" && r.recursoId) {
    tarefas.push(
      ler<MlPedido>(lojaId, `${ML}/orders/${r.recursoId}`)
        .then((pedido) => {
          r.comprador = texto(pedido?.buyer?.nickname);
          r.totalDaVenda = numero(pedido?.total_amount);
          r.produtos = produtosDoPedido(pedido);
        })
        .catch((err) => {
          r.avisos.push(`Não li a venda (${mensagemDoMl(err)}).`);
        })
    );
  }

  await Promise.all(tarefas);
}

function ordenar(lista: Reclamacao[], situacao: Situacao): Reclamacao[] {
  const instante = (v: string | null, vazio: number) => (v && !Number.isNaN(Date.parse(v)) ? Date.parse(v) : vazio);
  if (situacao === "abertas") {
    // Prazo mais apertado primeiro; sem prazo vai pro fim, mais nova primeiro.
    return [...lista].sort(
      (a, b) =>
        instante(a.prazo, Number.MAX_SAFE_INTEGER) - instante(b.prazo, Number.MAX_SAFE_INTEGER) ||
        instante(b.abertaEm, 0) - instante(a.abertaEm, 0)
    );
  }
  return [...lista].sort((a, b) => instante(b.atualizadaEm, 0) - instante(a.atualizadaEm, 0));
}

export async function listarReclamacoes(lojaId: number, situacao: Situacao): Promise<ListaDeReclamacoes> {
  const mlUserId = await lojaDoTeste(lojaId);
  const status = situacao === "abertas" ? "opened" : "closed";
  // As fechadas são muitas e só servem de consulta: uma página basta.
  const teto = situacao === "abertas" ? MAXIMO_NA_LISTA : POR_PAGINA;

  const claims: MlClaim[] = [];
  let total = 0;
  for (let offset = 0; offset < teto; offset += POR_PAGINA) {
    let pagina: { paging?: { total?: unknown }; data?: unknown };
    try {
      pagina = await ler(lojaId, `${BASE}/search`, { status, offset, limit: POR_PAGINA });
    } catch (err) {
      if (axios.isAxiosError(err) && err.response?.status === 403) {
        throw new Error(
          `O Mercado Livre recusou a leitura das reclamações dessa loja (${mensagemDoMl(err)}). Pode ser permissão do aplicativo ou o tipo de conta da loja.`
        );
      }
      throw new Error(`Não consegui ler as reclamações no Mercado Livre (${mensagemDoMl(err)}).`);
    }
    const lote = Array.isArray(pagina?.data) ? (pagina.data as MlClaim[]) : [];
    total = numero(pagina?.paging?.total) ?? Math.max(total, claims.length + lote.length);
    claims.push(...lote);
    if (lote.length < POR_PAGINA || claims.length >= total) break;
  }

  // A busca devolve as mais ANTIGAS primeiro (medido na Catedral em 30/12/2026:
  // 6.080 fechadas, e a primeira página era de 2020 a 2022). Como o parâmetro de
  // ordem não é conhecido, as últimas fechadas são a última página.
  let nota: string | null = null;
  if (situacao === "fechadas" && total > claims.length) {
    try {
      const ultima = await ler<{ data?: unknown }>(lojaId, `${BASE}/search`, { status, offset: total - POR_PAGINA, limit: POR_PAGINA });
      const lote = Array.isArray(ultima?.data) ? (ultima.data as MlClaim[]) : [];
      if (lote.length > 0) claims.splice(0, claims.length, ...lote);
      else nota = "O Mercado Livre não devolveu as fechadas mais recentes; estas são as mais antigas.";
    } catch (err) {
      nota = `Não consegui ler as fechadas mais recentes (${mensagemDoMl(err)}); estas são as mais antigas.`;
    }
  }

  const reclamacoes = claims.map((c) => resumir(c, mlUserId)).filter((r) => r.id);
  // Nas fechadas a reputação é o que mais interessa: diz se a venda ficou pesando.
  await emLevas(reclamacoes, (r) => completar(lojaId, r));
  return { total, reclamacoes: ordenar(reclamacoes, situacao), cortada: total > claims.length, nota };
}

export interface Mensagem {
  de: string;
  para: string | null;
  texto: string;
  em: string | null;
  etapa: string | null;
  anexos: string[];
}

const PAPEIS: Record<string, string> = {
  complainant: "Comprador",
  respondent: "Loja",
  mediator: "Mercado Livre",
};

export function paraMensagens(data: unknown): Mensagem[] {
  const lista = Array.isArray(data) ? data : Array.isArray((data as { messages?: unknown })?.messages) ? (data as { messages: unknown[] }).messages : [];
  return (lista as Array<Record<string, unknown>>)
    .map((m) => {
      const de = texto(m.sender_role) ?? "";
      const para = texto(m.receiver_role);
      const anexos = Array.isArray(m.attachments)
        ? (m.attachments as Array<Record<string, unknown>>).map((a) => texto(a.original_filename) ?? texto(a.filename) ?? "anexo")
        : [];
      return {
        de: PAPEIS[de] ?? (de || "—"),
        para: para ? PAPEIS[para] ?? para : null,
        texto: (texto(m.message) ?? "").replace(/\*\*/g, ""),
        em: texto(m.date_created) ?? texto(m.message_date),
        etapa: texto(m.stage),
        anexos,
      };
    })
    .sort((a, b) => (a.em && b.em ? Date.parse(a.em) - Date.parse(b.em) : 0));
}

export interface Devolucao {
  situacao: string;
  dinheiro: string | null;
}

const DEVOLUCAO: Record<string, string> = {
  pending: "Devolução ainda não começou",
  label_generated: "Etiqueta gerada, o comprador ainda não postou",
  shipped: "Produto a caminho da loja",
  delivered: "Produto entregue na loja",
  not_delivered: "A devolução não foi entregue",
  cancelled: "Devolução cancelada",
  expired: "O prazo da devolução venceu",
  failed: "A devolução falhou",
};

const DINHEIRO: Record<string, string> = {
  retained: "Dinheiro retido até a devolução andar",
  refunded: "Dinheiro já devolvido ao comprador",
  available: "Dinheiro liberado pra loja",
};

export function paraDevolucao(data: Record<string, unknown> | null): Devolucao | null {
  const situacao = texto(data?.status);
  if (!situacao) return null;
  const dinheiro = texto(data?.status_money);
  return {
    situacao: DEVOLUCAO[situacao] ?? situacao.replace(/_/g, " "),
    dinheiro: dinheiro ? DINHEIRO[dinheiro] ?? dinheiro.replace(/_/g, " ") : null,
  };
}

function pedidoEmPalavras(codigo: string | null): string {
  if (!codigo) return "—";
  return PEDIDOS[codigo] ?? codigo.replace(/_/g, " ");
}

export interface DetalheDaReclamacao {
  reclamacao: Reclamacao;
  // O resumo em palavras que o próprio Mercado Livre dá da reclamação.
  titulo: string | null;
  descricao: string | null;
  devolucao: Devolucao | null;
  mensagens: Mensagem[];
  // O que cada lado pediu como solução, como o Mercado Livre devolve.
  solucoesPedidas: Array<{ quem: string; pedido: string; situacao: string | null }>;
  avisos: string[];
  // As respostas como vieram, pra conferir o formato na primeira leitura real.
  cru: Record<string, unknown>;
}

export async function lerReclamacao(lojaId: number, claimId: string): Promise<DetalheDaReclamacao> {
  const mlUserId = await lojaDoTeste(lojaId);
  if (!/^\d+$/.test(claimId)) throw new Error("Código de reclamação inválido.");

  let claim: MlClaim;
  try {
    claim = await ler<MlClaim>(lojaId, `${BASE}/${claimId}`);
  } catch (err) {
    throw new Error(`Não consegui ler essa reclamação no Mercado Livre (${mensagemDoMl(err)}).`);
  }
  if (!ehDaLoja(claim, mlUserId)) throw new Error("Essa reclamação não é dessa loja.");

  const reclamacao = resumir(claim, mlUserId);
  const avisos: string[] = [];
  const cru: Record<string, unknown> = { reclamacao: claim };

  const auxiliar = async <T>(nome: string, url: string, oQue: string): Promise<T | null> => {
    try {
      const data = await ler<T>(lojaId, url);
      cru[nome] = data;
      return data;
    } catch (err) {
      avisos.push(`Não li ${oQue} (${mensagemDoMl(err)}).`);
      cru[nome] = { falhou: mensagemDoMl(err) };
      return null;
    }
  };

  const [mensagens, solucoes, devolucao] = await Promise.all([
    auxiliar<unknown>("mensagens", `${BASE}/${claimId}/messages`, "as mensagens"),
    auxiliar<unknown>("solucoes", `${BASE}/${claimId}/expected-resolutions`, "as soluções pedidas"),
    reclamacao.temDevolucao
      ? auxiliar<Record<string, unknown>>("devolucao", `${ML}/post-purchase/v2/claims/${claimId}/returns`, "a devolução")
      : Promise.resolve(null),
    completar(lojaId, reclamacao),
  ]);
  cru.reputacao = reclamacao.reputacao;

  const solucoesPedidas = (Array.isArray(solucoes) ? (solucoes as Array<Record<string, unknown>>) : []).map((s) => {
    const quem = texto(s.player_role) ?? "";
    return {
      quem: PAPEIS[quem] ?? (quem || "—"),
      pedido: pedidoEmPalavras(texto(s.expected_resolution)),
      situacao: texto(s.status),
    };
  });

  return {
    reclamacao,
    titulo: reclamacao.resumo,
    descricao: reclamacao.resumoDetalhe,
    devolucao: paraDevolucao(devolucao),
    mensagens: paraMensagens(mensagens),
    solucoesPedidas,
    avisos: [...reclamacao.avisos, ...avisos],
    cru,
  };
}

// ---------------------------------------------------------------------------
// Vendas que estão pesando na reputação. O Mercado Livre conta as vendas dos
// últimos 60 dias que tiveram reclamação (abertas E fechadas): é o número da
// tela de reputação dele ("São 24 das suas vendas"), bem maior que o de
// abertas. Aqui a lista é montada reclamação por reclamação, pra dar pra pedir
// a análise de cada uma.

const DIAS_DA_REPUTACAO = 60;
// A conta do Mercado Livre é pela data da venda e a reclamação nasce depois:
// lê um pouco além dos 60 dias pra não perder ninguém na beirada.
const DIAS_DE_FOLGA = 20;
const PAGINAS_DE_FECHADAS = 15;

export interface VendasAfetadas {
  // O número oficial, da reputação da conta (`/users/{id}`).
  // `quantasReais`/`taxaReal` vêm de `excluded.real_value`/`real_rate`, quando o
  // Mercado Livre devolve o número zerado e guarda o de verdade ali.
  oficial: {
    quantas: number | null;
    taxa: number | null;
    periodo: string | null;
    quantasReais: number | null;
    taxaReal: number | null;
    // Reputação protegida: até essa data o Mercado Livre não conta as reclamações
    // (mostra zero); quando acaba, passa a valer o número de verdade.
    protegidaAte: string | null;
  } | null;
  // A reputação da conta como veio, pra conferir com a tela do Mercado Livre.
  oficialCru: unknown;
  // Como ficaram todas as reclamações conferidas: affected, not_affected...
  porSituacao: Record<string, number>;
  reclamacoes: Reclamacao[];
  // Quantas reclamações do período foram conferidas, e desde quando.
  conferidas: number;
  desde: string;
  // false quando a leitura parou antes de chegar ao começo do período.
  completa: boolean;
  avisos: string[];
}

async function paginaDeReclamacoes(lojaId: number, status: string, offset: number): Promise<{ total: number | null; lote: MlClaim[] }> {
  const pagina = await ler<{ paging?: { total?: unknown }; data?: unknown }>(lojaId, `${BASE}/search`, { status, offset, limit: POR_PAGINA });
  return { total: numero(pagina?.paging?.total), lote: Array.isArray(pagina?.data) ? (pagina.data as MlClaim[]) : [] };
}

export async function listarAfetadas(lojaId: number): Promise<VendasAfetadas> {
  const mlUserId = await lojaDoTeste(lojaId);
  const corte = Date.now() - (DIAS_DA_REPUTACAO + DIAS_DE_FOLGA) * 24 * 60 * 60 * 1000;
  const avisos: string[] = [];
  let completa = true;

  let oficial: VendasAfetadas["oficial"] = null;
  let oficialCru: unknown = null;
  if (mlUserId !== null) {
    try {
      const conta = await ler<{
        seller_reputation?: {
          protection_end_date?: unknown;
          metrics?: { claims?: { rate?: unknown; value?: unknown; period?: unknown; excluded?: { real_value?: unknown; real_rate?: unknown } } };
        };
      }>(
        lojaId,
        `${ML}/users/${mlUserId}`
      );
      const m = conta?.seller_reputation?.metrics?.claims;
      oficialCru = conta?.seller_reputation ?? null;
      if (m) {
        oficial = {
          quantas: numero(m.value),
          taxa: numero(m.rate),
          periodo: texto(m.period),
          quantasReais: numero(m.excluded?.real_value),
          taxaReal: numero(m.excluded?.real_rate),
          protegidaAte: texto(conta?.seller_reputation?.protection_end_date),
        };
      }
    } catch (err) {
      avisos.push(`Não li o número oficial da reputação (${mensagemDoMl(err)}).`);
    }
  }

  const claims: MlClaim[] = [];
  try {
    // Abertas: todas (são poucas).
    for (let offset = 0; offset < MAXIMO_NA_LISTA; offset += POR_PAGINA) {
      const { total, lote } = await paginaDeReclamacoes(lojaId, "opened", offset);
      claims.push(...lote);
      if (lote.length < POR_PAGINA || (total !== null && offset + lote.length >= total)) break;
    }

    // Fechadas: a busca devolve as mais antigas primeiro, então anda de trás pra
    // frente a partir da última página, até passar do começo do período.
    const primeira = await paginaDeReclamacoes(lojaId, "closed", 0);
    const total = primeira.total ?? primeira.lote.length;
    let fim = total;
    let paginas = 0;
    while (fim > 0) {
      if (paginas >= PAGINAS_DE_FECHADAS) {
        completa = false;
        avisos.push("A loja tem reclamações demais no período: a lista pode estar incompleta.");
        break;
      }
      const offset = Math.max(0, fim - POR_PAGINA);
      const lote = offset === 0 ? primeira.lote.slice(0, fim) : (await paginaDeReclamacoes(lojaId, "closed", offset)).lote;
      paginas++;
      if (lote.length === 0) break;
      const doPeriodo = lote.filter((c) => {
        const criada = Date.parse(String(c.date_created ?? ""));
        return Number.isNaN(criada) || criada >= corte;
      });
      claims.push(...doPeriodo);
      // Página inteira fora do período: daqui pra trás é tudo mais antigo.
      if (doPeriodo.length === 0) break;
      fim = offset;
    }
  } catch (err) {
    if (axios.isAxiosError(err) && err.response?.status === 403) {
      throw new Error(`O Mercado Livre recusou a leitura das reclamações dessa loja (${mensagemDoMl(err)}).`);
    }
    throw new Error(`Não consegui ler as reclamações no Mercado Livre (${mensagemDoMl(err)}).`);
  }

  const vistas = new Set<string>();
  const candidatas = claims
    .map((c) => resumir(c, mlUserId))
    .filter((r) => r.id && !vistas.has(r.id) && vistas.add(r.id));

  // Primeiro só a reputação de cada uma (uma leitura); o resto (venda, motivo,
  // resumo) só de quem pesa.
  let semLeitura = 0;
  await emLevas(candidatas, async (r) => {
    try {
      r.reputacao = paraReputacao(await ler<Record<string, unknown>>(lojaId, `${BASE}/${r.id}/affects-reputation`));
    } catch {
      semLeitura++;
    }
  });
  if (semLeitura > 0) avisos.push(`Em ${semLeitura} reclamações não deu pra ler se pesam na reputação.`);

  const porSituacao: Record<string, number> = {};
  for (const r of candidatas) {
    const chave = `${r.situacao === "opened" ? "aberta" : "fechada"}: ${r.reputacao?.situacao ?? "não lida"}`;
    porSituacao[chave] = (porSituacao[chave] ?? 0) + 1;
  }

  const afetadas = candidatas.filter((r) => r.reputacao?.situacao === "affected");
  await emLevas(afetadas, (r) => completar(lojaId, r));
  afetadas.sort((a, b) => Date.parse(b.abertaEm ?? "") - Date.parse(a.abertaEm ?? ""));

  return { oficial, oficialCru, porSituacao, reclamacoes: afetadas, conferidas: candidatas.length, desde: new Date(corte).toISOString(), completa, avisos };
}
