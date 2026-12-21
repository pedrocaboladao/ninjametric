import Anthropic from "@anthropic-ai/sdk";
import { env } from "../config/env";
import { pool } from "../db/pool";
import { listarOportunidades } from "./agenteOportunidadesService";

const MODELO_IA = "claude-sonnet-5";

let clienteAnthropic: Anthropic | null | undefined;
function obterClienteAnthropic(): Anthropic | null {
  if (clienteAnthropic === undefined) {
    clienteAnthropic = env.anthropicApiKey ? new Anthropic({ apiKey: env.anthropicApiKey }) : null;
  }
  return clienteAnthropic;
}

interface EntradaAgente {
  agente: string;
  lojaNome: string | null;
  texto: string;
}

// Grupos de lojas do plano do dia — dividido em 2 chamadas de 2 lojas cada
// em vez de 1 chamada com as 4 juntas: com as 4 misturadas, a IA prioriza
// entre um volume maior de conteúdo e acaba deixando lojas de fora do texto
// final mesmo tendo dado pra analisar (mesma lição de diluição do Analista
// de Ads, mas em par em vez de 1 a 1, já que aqui faz sentido comparar
// prioridade entre duas lojas ao mesmo tempo). IDs confirmados em
// agenteOportunidadesService.ts: Hangar=1, Catedral Impermeabilizantes=2,
// Inga Collors=3, Perpétua=4.
const GRUPO_A = { lojaIds: [3, 4], nomes: "Inga Collors e Perpétua" };
const GRUPO_B = { lojaIds: [1, 2], nomes: "Hangar e Catedral Impermeabilizantes" };

// Últimas 24h de cada tabela de pensamento, filtrado pro par de lojas do
// grupo — já são resumos por loja feitos pelos outros agentes, não dado
// bruto.
async function buscarPensamentosDasUltimas24h(
  tabela: string,
  agente: string,
  lojaIds: number[]
): Promise<EntradaAgente[]> {
  const { rows } = await pool.query<{ pensamento: string; loja_nome: string | null }>(
    `SELECT p.pensamento, l.nome AS loja_nome
     FROM ${tabela} p
     LEFT JOIN lojas l ON l.id = p.loja_id
     WHERE p.criado_em > now() - interval '24 hours' AND p.loja_id = ANY($1::int[])
     ORDER BY p.criado_em ASC`,
    [lojaIds]
  );
  return rows.map((r) => ({ agente, lojaNome: r.loja_nome, texto: r.pensamento }));
}

// O Agente de Catálogo grava, a cada captura, a lista INTEIRA dos anúncios de
// catálogo que estão perdendo a página. Depois das entradas em massa nos
// catálogos (13 e 14/12/2026) cada registro passou de 100 mil letras, e eram 7
// por loja em 24h: o plano mandava pra IA perto de 900 mil letras por loja.
// Medido em 21/12/2026: cada rodada custava de US$ 2 a 3 e, quando o texto
// passava do limite do modelo, falhava calada (dias com pico e dias sem plano).
// Os registros de um dia são quase a mesma lista, então vale só o mais recente
// de cada loja, e só o começo dele: a lista sai ordenada pela margem que sobra,
// o que mais importa vem primeiro.
const MAXIMO_LETRAS_CATALOGO_POR_LOJA = 12000;

async function buscarCatalogoMaisRecente(lojaIds: number[]): Promise<EntradaAgente[]> {
  const { rows } = await pool.query<{ pensamento: string; loja_nome: string | null }>(
    `SELECT DISTINCT ON (p.loja_id) p.pensamento, l.nome AS loja_nome
     FROM agente_catalogo_pensamentos p
     LEFT JOIN lojas l ON l.id = p.loja_id
     WHERE p.criado_em > now() - interval '24 hours' AND p.loja_id = ANY($1::int[])
     ORDER BY p.loja_id, p.criado_em DESC`,
    [lojaIds]
  );
  return rows.map((r) => ({
    agente: "Catálogo",
    lojaNome: r.loja_nome,
    texto:
      r.pensamento.length > MAXIMO_LETRAS_CATALOGO_POR_LOJA
        ? `${r.pensamento.slice(0, MAXIMO_LETRAS_CATALOGO_POR_LOJA)} [...] (lista cortada aqui: o registro completo é bem maior; os primeiros são os que deixam mais margem)`
        : r.pensamento,
  }));
}

function construirTextoEntradas(entradas: EntradaAgente[]): string {
  return entradas.map((e) => `[${e.agente}${e.lojaNome ? ` · ${e.lojaNome}` : ""}]\n${e.texto}`).join("\n\n");
}

const FERRAMENTA_ITENS: Anthropic.Tool = {
  name: "listar_itens_do_plano",
  description: "Lista os itens de ação concretos e marcáveis do plano do dia, extraídos da análise.",
  input_schema: {
    type: "object",
    properties: {
      itens: {
        type: "array",
        description: "Uma ação curta e concreta por item, ordenada por prioridade (mais urgente primeiro).",
        items: { type: "string" },
      },
    },
    required: ["itens"],
  },
};

async function inserirPensamentoComItens(pensamento: string, itens: string[]): Promise<void> {
  const { rows } = await pool.query<{ id: number }>(
    "INSERT INTO agente_plano_diario (pensamento) VALUES ($1) RETURNING id",
    [pensamento]
  );
  const planoId = rows[0].id;
  for (const descricao of itens) {
    await pool.query("INSERT INTO agente_plano_diario_itens (plano_id, descricao) VALUES ($1, $2)", [
      planoId,
      descricao,
    ]);
  }
}

// Uma chamada por par de lojas (Inga Collors e Perpétua; Hangar e Catedral
// Impermeabilizantes), só quando alguém pede na tela — cruza os
// últimos 24h dos outros agentes DAQUELE PAR (ver comentário em
// GRUPO_A/GRUPO_B: com as 4 lojas numa chamada só, a IA às vezes
// deixava lojas de fora do texto final mesmo tendo dado pra analisar).
async function gerarPlanoDiarioIA(grupo: { lojaIds: number[]; nomes: string }, incluirOportunidades: boolean): Promise<void> {
  const client = obterClienteAnthropic();
  if (!client) return;

  const [ads, conversao, catalogo, oportunidades] = await Promise.all([
    buscarPensamentosDasUltimas24h("agente_ads_pensamentos", "Ads", grupo.lojaIds),
    buscarPensamentosDasUltimas24h("agente_conversao_pensamentos", "Conversão", grupo.lojaIds),
    buscarCatalogoMaisRecente(grupo.lojaIds),
    incluirOportunidades ? listarOportunidades() : Promise.resolve([]),
  ]);

  const entradas = [...ads, ...conversao, ...catalogo];

  if (entradas.length === 0 && oportunidades.length === 0) {
    await inserirPensamentoComItens(
      `Nenhum agente registrou nada sobre ${grupo.nomes} nas últimas 24h — sem material suficiente pra montar o plano dessas lojas agora.`,
      []
    );
    return;
  }

  const textoAgentes = construirTextoEntradas(entradas) || "(nenhum registro de Ads/Conversão/Catálogo nas últimas 24h)";
  const textoOportunidades =
    oportunidades.length > 0
      ? oportunidades.map((o) => `[Oportunidades] SKU ${o.sku} — "${o.titulo}": ${o.contexto}`).join("\n\n")
      : "(nenhuma oportunidade em aberto agora)";

  const resposta = await client.messages.create({
    model: MODELO_IA,
    max_tokens: 2000,
    system: `Você é um consultor de operações experiente, especializado num grupo de lojas de tinta e material de construção que vendem no Mercado Livre. Nesta chamada você foca só em 2 das 4 lojas pessoais do dono: ${grupo.nomes}.

Você recebe tudo que os agentes especializados (Analista de Ads, Agente de Conversão, Agente de Catálogo${incluirOportunidades ? ", Agente de Oportunidades" : ""}) registraram nas últimas 24h sobre ${grupo.nomes}, já analisado e resumido por loja, e monta o PLANO DO DIA dessas 2 lojas — cruzando as duas, não uma por vez.

Regras:
- Priorize entre TUDO que recebeu, comparando urgência e tamanho real do impacto — não é só listar tudo em ordem, é decidir o que realmente vale a atenção do dono hoje primeiro.
- Corte repetição: se dois agentes falaram do mesmo problema (ex: o mesmo anúncio aparece em Ads e Conversão), junte num ponto só.
- Ignore o que já parece resolvido ou for só ruído (valores pequenos, sem impacto real).
- Diga sempre de qual loja é cada ponto.
- Cite números reais quando disponíveis — não generalize.
- Primeiro escreva o texto corrido normal explicando o raciocínio (sem introdução nem despedida). Depois, sempre chame a ferramenta "listar_itens_do_plano" com os mesmos pontos como itens curtos e concretos, um por ação — é isso que vira checklist marcável pro dono. Chame a ferramenta mesmo que a lista venha vazia.`,
    messages: [
      {
        role: "user",
        content: `Registros dos agentes nas últimas 24h sobre ${grupo.nomes}:\n\n${textoAgentes}\n\nOportunidades em aberto agora:\n\n${textoOportunidades}\n\nMonte o plano do dia dessas lojas.`,
      },
    ],
    tools: [FERRAMENTA_ITENS],
    tool_choice: { type: "auto" },
  });

  console.log(`Agente de Plano do Dia (IA, ${grupo.nomes}): ${resposta.usage.input_tokens} tokens de entrada, ${resposta.usage.output_tokens} de saída.`);

  const pensamento = resposta.content
    .filter((b): b is Anthropic.TextBlock => b.type === "text")
    .map((b) => b.text)
    .filter((t) => t.trim().length > 0)
    .join("\n\n");

  const blocoFerramenta = resposta.content.find((b): b is Anthropic.ToolUseBlock => b.type === "tool_use");
  const itensRaw = blocoFerramenta ? (blocoFerramenta.input as { itens?: unknown }).itens : undefined;
  const itens: string[] = Array.isArray(itensRaw) ? itensRaw.filter((i): i is string => typeof i === "string") : [];

  if (pensamento) {
    await inserirPensamentoComItens(pensamento, itens);
  }
}

async function rodar(nome: string, fn: () => Promise<void>): Promise<void> {
  if (!obterClienteAnthropic()) {
    console.error(`Agente de Plano do Dia (${nome}): ANTHROPIC_API_KEY não configurada — rodada pulada.`);
    return;
  }
  try {
    await fn();
    console.log(`Agente de Plano do Dia (${nome}): rodada concluída.`);
  } catch (err) {
    console.error(`Agente de Plano do Dia (${nome}): falha na rodada:`, err);
    await pool
      .query("INSERT INTO agente_plano_diario (pensamento) VALUES ($1)", [
        `Não consegui montar o ${nome} agora (falha ao buscar os dados ou ao analisar). Clique em "Verificar agora" pra tentar de novo.`,
      ])
      .catch((erroInsert) => console.error("Agente de Plano do Dia: falha ao registrar o aviso de erro:", erroInsert));
  }
}

export interface ItemPlanoDiario {
  id: number;
  descricao: string;
  concluido: boolean;
  concluidoEm: string | null;
}

export interface PlanoDiario {
  id: number;
  pensamento: string;
  criadoEm: string;
  itens: ItemPlanoDiario[];
}

export async function listarPlanoDiario(limite = 10): Promise<PlanoDiario[]> {
  const { rows: planos } = await pool.query<{ id: number; pensamento: string; criado_em: string }>(
    "SELECT id, pensamento, criado_em FROM agente_plano_diario ORDER BY criado_em DESC LIMIT $1",
    [limite]
  );
  if (planos.length === 0) return [];

  const { rows: itens } = await pool.query<{
    id: number;
    plano_id: number;
    descricao: string;
    concluido: boolean;
    concluido_em: string | null;
  }>(
    `SELECT id, plano_id, descricao, concluido, concluido_em
     FROM agente_plano_diario_itens
     WHERE plano_id = ANY($1::int[])
     ORDER BY id ASC`,
    [planos.map((p) => p.id)]
  );

  const itensPorPlano = new Map<number, ItemPlanoDiario[]>();
  for (const i of itens) {
    if (!itensPorPlano.has(i.plano_id)) itensPorPlano.set(i.plano_id, []);
    itensPorPlano.get(i.plano_id)!.push({
      id: i.id,
      descricao: i.descricao,
      concluido: i.concluido,
      concluidoEm: i.concluido_em,
    });
  }

  return planos.map((p) => ({
    id: p.id,
    pensamento: p.pensamento,
    criadoEm: p.criado_em,
    itens: itensPorPlano.get(p.id) ?? [],
  }));
}

export async function marcarItemPlano(id: number, concluido: boolean): Promise<void> {
  const { rowCount } = await pool.query(
    "UPDATE agente_plano_diario_itens SET concluido = $1, concluido_em = CASE WHEN $1 THEN now() ELSE NULL END WHERE id = $2",
    [concluido, id]
  );
  if (!rowCount) {
    throw new Error("Item do plano não encontrado.");
  }
}

// Até 21/12/2026 o plano rodava sozinho às 8h e às 10h15, com uma cobrança às
// 18h. O dono pediu pra rodar só quando ele solicitar (não estava mais lendo, e
// era o maior gasto de IA do painel). O agendamento das 10h15 ainda tinha um
// defeito: disparava de novo a cada reinício do servidor depois desse horário,
// ou seja, a cada publicação. Se um dia voltar a rodar sozinho, não repetir isso.

// Botão "Verificar agora" — dispara o plano do dia dos 2 grupos na hora. É o
// único jeito de o plano rodar.
export async function verificarPlanoDiarioAgora(): Promise<void> {
  await rodar(`plano do dia (${GRUPO_A.nomes})`, () => gerarPlanoDiarioIA(GRUPO_A, true));
  await rodar(`plano do dia (${GRUPO_B.nomes})`, () => gerarPlanoDiarioIA(GRUPO_B, false));
}
