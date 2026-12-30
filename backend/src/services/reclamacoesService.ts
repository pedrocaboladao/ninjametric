import axios from "axios";
import { getValidAccessToken, listLojas } from "./tokenStore";
import { comRetentativa } from "./mercadoLivreApi";

// Reclamações do Mercado Livre — etapa 1: SÓ LEITURA. Lista as reclamações de
// uma loja com prazo, motivo, o que o Mercado Livre espera da loja e se a
// reclamação pesa na reputação. Nada daqui responde comprador, devolve
// dinheiro nem abre mediação: isso é das etapas seguintes, sempre no clique.
//
// Em teste, como a Expedição: uma loja só e só o login do dono. Pra abrir pra
// mais lojas ou mais gente é nestas duas constantes (e em podeVerReclamacoes,
// no frontend).
export const DONO_DAS_RECLAMACOES = "pedroca";
export const LOJAS_RECLAMACOES = [4];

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
  // O prazo mais próximo entre as ações obrigatórias (senão, entre todas).
  prazo: string | null;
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
}

const TIPOS: Record<string, string> = {
  mediations: "Reclamação",
  return: "Devolução",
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

  {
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

  const reclamacoes = claims.map((c) => resumir(c, mlUserId)).filter((r) => r.id);
  // Nas fechadas a reputação é o que mais interessa: diz se a venda ficou pesando.
  await emLevas(reclamacoes, (r) => completar(lojaId, r));
  return { total, reclamacoes: ordenar(reclamacoes, situacao), cortada: total > claims.length };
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
        texto: texto(m.message) ?? "",
        em: texto(m.date_created) ?? texto(m.message_date),
        etapa: texto(m.stage),
        anexos,
      };
    })
    .sort((a, b) => (a.em && b.em ? Date.parse(a.em) - Date.parse(b.em) : 0));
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

  const [detalhe, mensagens, solucoes] = await Promise.all([
    auxiliar<Record<string, unknown>>("detalhe", `${BASE}/${claimId}/detail`, "o resumo da reclamação"),
    auxiliar<unknown>("mensagens", `${BASE}/${claimId}/messages`, "as mensagens"),
    auxiliar<unknown>("solucoes", `${BASE}/${claimId}/expected-resolutions`, "as soluções pedidas"),
    reclamacao.temDevolucao
      ? auxiliar<unknown>("devolucao", `${ML}/post-purchase/v2/claims/${claimId}/returns`, "a devolução")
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
    titulo: texto(detalhe?.title),
    descricao: texto(detalhe?.description) ?? texto(detalhe?.problem),
    mensagens: paraMensagens(mensagens),
    solucoesPedidas,
    avisos: [...reclamacao.avisos, ...avisos],
    cru,
  };
}
