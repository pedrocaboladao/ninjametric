import { Router, Request, Response } from "express";
import {
  listarCampanhas,
  criarCampanha,
  recriarCampanha,
  registrarCampanhaExistente,
  iniciarDescobertaCampanhas,
  obterProgressoDescoberta,
  excluirCampanha,
  limparCampanhas,
  buscarAnunciosAtivosPorSku,
  adicionarItensNaPromocaoGeral,
  type ResultadoCriarCampanha,
} from "../services/promocoesService";
import {
  iniciarBuscaOportunidades,
  obterProgressoBuscaOportunidades,
  listarOportunidades,
  aprovarOportunidade,
  aprovarVariasOportunidades,
  rejeitarOportunidade,
  limparOportunidades,
  compararComVendaReal,
  simularMargem,
  sairDaPromocao,
} from "../services/promocoesOportunidadesService";
import { temAcessoLoja, lojasEfetivas } from "../services/usuariosService";
import { listLojas } from "../services/tokenStore";
import { DONO_DAS_LOJAS, LOJAS_DO_DONO } from "../middleware/lojasDoDono";

export const promocoesRouter = Router();

function erro(res: Response, err: unknown, fallback: string) {
  console.error(fallback, err);
  const mensagem = err instanceof Error ? err.message : fallback;
  res.status(400).json({ error: mensagem });
}

// Mesmo padrão duplicado por arquivo do resto do sistema.
async function resolverLojaFiltro(
  req: Request,
  res: Response
): Promise<{ lojaId?: number; lojasPermitidas?: number[] } | null> {
  const filtro = resolverLojaFiltroBase(req, res);
  if (!filtro) return null;

  // Regra do dono (middleware/lojasDoDono.ts): nas 4 lojas dele só ele muda.
  // Os pedidos daqui nem sempre dizem a loja ("todas", "minhas" ou só o id da
  // campanha), então quem muda (tudo que não é GET, fora as buscas que só leem)
  // tem as lojas do dono tiradas do alcance: uma campanha delas dá "sem acesso".
  const soLeitura = req.method === "GET" || /^\/(descobrir|oportunidades\/buscar)$/.test(req.path);
  if (soLeitura || req.usuario!.username === DONO_DAS_LOJAS) return filtro;
  const alcance = filtro.lojasPermitidas ?? (await listLojas()).map((l) => l.id);
  return { ...filtro, lojasPermitidas: alcance.filter((id) => !LOJAS_DO_DONO.includes(id)) };
}

function resolverLojaFiltroBase(req: Request, res: Response): { lojaId?: number; lojasPermitidas?: number[] } | null {
  const lojaIdParam = req.query.lojaId;
  const usuario = req.usuario!;

  if (lojaIdParam === "minhas") {
    return { lojaId: undefined, lojasPermitidas: usuario.lojas };
  }

  const lojaId =
    typeof lojaIdParam === "string" && Number.isInteger(Number(lojaIdParam)) ? Number(lojaIdParam) : undefined;

  if (lojaId !== undefined && !temAcessoLoja(usuario, lojaId)) {
    res.status(403).json({ error: "Você não tem acesso a essa loja." });
    return null;
  }

  return { lojaId, lojasPermitidas: lojasEfetivas(usuario) };
}

// Descoberta automática: varre anúncio por anúncio de cada loja procurando
// campanha já ativa (ver promocoesService.iniciarDescobertaCampanhas) — é
// lenta de propósito (concorrência baixa), por isso roda em segundo plano;
// a rota só dispara e devolve na hora, o front consulta o progresso à parte.
promocoesRouter.post("/descobrir", async (req, res) => {
  const filtro = await resolverLojaFiltro(req, res);
  if (!filtro) return;
  try {
    await iniciarDescobertaCampanhas(filtro.lojaId, filtro.lojasPermitidas);
    res.json({ iniciado: true });
  } catch (err) {
    erro(res, err, "Falha ao iniciar descoberta.");
  }
});

promocoesRouter.get("/descobrir/status", async (_req, res) => {
  res.json(obterProgressoDescoberta());
});

promocoesRouter.get("/", async (req, res) => {
  const filtro = await resolverLojaFiltro(req, res);
  if (!filtro) return;
  try {
    res.json({ campanhas: await listarCampanhas(filtro.lojaId, filtro.lojasPermitidas) });
  } catch (err) {
    erro(res, err, "Falha ao carregar campanhas.");
  }
});

// Só apaga o rastreamento no painel — não mexe em nada real no Mercado
// Livre. Usado pra limpar registros de teste/bugs já corrigidos.
promocoesRouter.delete("/", async (req, res) => {
  const filtro = await resolverLojaFiltro(req, res);
  if (!filtro) return;
  try {
    const apagadas = await limparCampanhas(filtro.lojaId, filtro.lojasPermitidas);
    res.json({ apagadas });
  } catch (err) {
    erro(res, err, "Falha ao limpar campanhas.");
  }
});

// Precisa vir ANTES de "/:id" abaixo — senão Express casa "/oportunidades"
// com aquela rota primeiro (id="oportunidades", 400 antes de chegar aqui).
promocoesRouter.delete("/oportunidades", async (req, res) => {
  const filtro = await resolverLojaFiltro(req, res);
  if (!filtro) return;
  try {
    const apagadas = await limparOportunidades(filtro.lojaId, filtro.lojasPermitidas);
    res.json({ apagadas });
  } catch (err) {
    erro(res, err, "Falha ao limpar oportunidades.");
  }
});

promocoesRouter.delete("/:id", async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) {
    res.status(400).json({ error: "Parâmetros inválidos." });
    return;
  }
  const filtro = await resolverLojaFiltro(req, res);
  if (!filtro) return;
  try {
    await excluirCampanha(id, filtro.lojaId, filtro.lojasPermitidas);
    res.json({ ok: true });
  } catch (err) {
    erro(res, err, "Falha ao excluir campanha.");
  }
});

promocoesRouter.post("/", async (req, res) => {
  const { lojaId, nome, percentual, itemIds } = req.body ?? {};
  const lojaIdNum = Number(lojaId);
  const percentualNum = Number(percentual);
  if (!Number.isInteger(lojaIdNum)) {
    res.status(400).json({ error: "Informe a loja." });
    return;
  }
  if (!temAcessoLoja(req.usuario!, lojaIdNum)) {
    res.status(403).json({ error: "Você não tem acesso a essa loja." });
    return;
  }
  if (typeof nome !== "string" || !nome.trim()) {
    res.status(400).json({ error: "Informe o nome da campanha." });
    return;
  }
  if (!Number.isFinite(percentualNum)) {
    res.status(400).json({ error: "Percentual inválido." });
    return;
  }
  if (!Array.isArray(itemIds) || itemIds.some((id) => typeof id !== "string")) {
    res.status(400).json({ error: "Lista de itens inválida." });
    return;
  }
  try {
    const itens = itemIds.map((itemId: string) => ({ itemId, percentual: percentualNum }));
    res.json(await criarCampanha(lojaIdNum, nome.trim(), itens));
  } catch (err) {
    erro(res, err, "Falha ao criar campanha.");
  }
});

// Ferramenta "promoção por SKU": busca os anúncios ativos da loja que batem
// com o SKU digitado — pra escolher quais entram na Promoção Geral sem
// precisar catar MLB um por um.
promocoesRouter.get("/buscar-por-sku", async (req, res) => {
  const lojaIdNum = Number(req.query.lojaId);
  const sku = typeof req.query.sku === "string" ? req.query.sku.trim() : "";
  if (!Number.isInteger(lojaIdNum)) {
    res.status(400).json({ error: "Informe a loja." });
    return;
  }
  if (!temAcessoLoja(req.usuario!, lojaIdNum)) {
    res.status(403).json({ error: "Você não tem acesso a essa loja." });
    return;
  }
  if (!sku) {
    res.status(400).json({ error: "Informe o SKU." });
    return;
  }
  try {
    res.json({ anuncios: await buscarAnunciosAtivosPorSku(lojaIdNum, sku) });
  } catch (err) {
    erro(res, err, "Falha ao buscar anúncios pelo SKU.");
  }
});

// Acrescenta os itens escolhidos na campanha própria já em andamento da loja
// (a "Promoção Geral") — não cria campanha nova, ver adicionarItensNaPromocaoGeral.
promocoesRouter.post("/geral/adicionar", async (req, res) => {
  const { lojaId, percentual, itemIds } = req.body ?? {};
  const lojaIdNum = Number(lojaId);
  const percentualNum = Number(percentual);
  if (!Number.isInteger(lojaIdNum)) {
    res.status(400).json({ error: "Informe a loja." });
    return;
  }
  if (!temAcessoLoja(req.usuario!, lojaIdNum)) {
    res.status(403).json({ error: "Você não tem acesso a essa loja." });
    return;
  }
  if (!Number.isFinite(percentualNum)) {
    res.status(400).json({ error: "Percentual inválido." });
    return;
  }
  if (!Array.isArray(itemIds) || itemIds.length === 0 || itemIds.some((id) => typeof id !== "string")) {
    res.status(400).json({ error: "Selecione ao menos um anúncio." });
    return;
  }
  try {
    const itens = itemIds.map((itemId: string) => ({ itemId, percentual: percentualNum }));
    res.json(await adicionarItensNaPromocaoGeral(lojaIdNum, itens));
  } catch (err) {
    erro(res, err, "Falha ao adicionar itens na Promoção Geral.");
  }
});

const DATA_REGEX = /^\d{4}-\d{2}-\d{2}$/;

// Registra em lote campanhas que já existem no Mercado Livre — não cria
// nada novo, não escreve nada no ML, só ensina o painel sobre elas (ver
// registrarCampanhaExistente). Best-effort: uma linha com erro não trava
// as outras, o resultado devolve sucesso/erro por linha.
promocoesRouter.post("/registrar", async (req, res) => {
  const { registros } = req.body ?? {};
  if (!Array.isArray(registros) || registros.length === 0) {
    res.status(400).json({ error: "Nenhum registro enviado." });
    return;
  }

  const resultados: { linha: number; ok: boolean; erro?: string; resultado?: ResultadoCriarCampanha }[] = [];

  for (let i = 0; i < registros.length; i++) {
    const r = registros[i] ?? {};
    const lojaIdNum = Number(r.lojaId);
    const percentualNum = Number(r.percentual);

    if (!Number.isInteger(lojaIdNum) || !temAcessoLoja(req.usuario!, lojaIdNum)) {
      resultados.push({ linha: i + 1, ok: false, erro: "Loja inválida ou sem acesso." });
      continue;
    }
    if (typeof r.nome !== "string" || !r.nome.trim()) {
      resultados.push({ linha: i + 1, ok: false, erro: "Nome da campanha faltando." });
      continue;
    }
    if (!Number.isFinite(percentualNum)) {
      resultados.push({ linha: i + 1, ok: false, erro: "Percentual inválido." });
      continue;
    }
    if (typeof r.dataFim !== "string" || !DATA_REGEX.test(r.dataFim)) {
      resultados.push({ linha: i + 1, ok: false, erro: "Data de vencimento inválida (use AAAA-MM-DD)." });
      continue;
    }
    if (!Array.isArray(r.itemIds) || r.itemIds.length === 0 || r.itemIds.some((id: unknown) => typeof id !== "string")) {
      resultados.push({ linha: i + 1, ok: false, erro: "Lista de itens inválida." });
      continue;
    }

    try {
      const resultado = await registrarCampanhaExistente({
        lojaId: lojaIdNum,
        nome: r.nome.trim(),
        percentualDesconto: percentualNum,
        itemIds: r.itemIds,
        dataFim: r.dataFim,
        promotionId: typeof r.promotionId === "string" ? r.promotionId : undefined,
      });
      resultados.push({ linha: i + 1, ok: true, resultado });
    } catch (err) {
      resultados.push({ linha: i + 1, ok: false, erro: err instanceof Error ? err.message : "Falha ao registrar." });
    }
  }

  res.json({ resultados });
});

promocoesRouter.post("/:id/recriar", async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) {
    res.status(400).json({ error: "Parâmetros inválidos." });
    return;
  }
  try {
    res.json(await recriarCampanha(id));
  } catch (err) {
    erro(res, err, "Falha ao recriar campanha.");
  }
});

// Oportunidades: promoções que o próprio Mercado Livre sugere (SMART/DEAL/
// PRICE_DISCOUNT candidatas) com margem calculada no cenário conservador —
// ver promocoesOportunidadesService. Nunca entra sozinho: "aprovar" é a
// única rota que chama o Mercado Livre de verdade.
promocoesRouter.post("/oportunidades/buscar", async (req, res) => {
  const filtro = await resolverLojaFiltro(req, res);
  if (!filtro) return;
  try {
    await iniciarBuscaOportunidades(filtro.lojaId, filtro.lojasPermitidas);
    res.json({ iniciado: true });
  } catch (err) {
    erro(res, err, "Falha ao iniciar busca de oportunidades.");
  }
});

promocoesRouter.get("/oportunidades/buscar/status", async (_req, res) => {
  res.json(obterProgressoBuscaOportunidades());
});

// Precisa vir ANTES de "/:id" (linha ~93) — senão Express casa
// "/oportunidades" com aquela rota primeiro (id="oportunidades", 400 antes
// de chegar aqui).
promocoesRouter.get("/oportunidades", async (req, res) => {
  const filtro = await resolverLojaFiltro(req, res);
  if (!filtro) return;
  try {
    res.json({ oportunidades: await listarOportunidades(filtro.lojaId, filtro.lojasPermitidas) });
  } catch (err) {
    erro(res, err, "Falha ao carregar oportunidades.");
  }
});

promocoesRouter.post("/oportunidades/aprovar-varias", async (req, res) => {
  const { ids } = req.body ?? {};
  if (!Array.isArray(ids) || ids.length === 0 || ids.some((id: unknown) => !Number.isInteger(id))) {
    res.status(400).json({ error: "Lista de ids inválida." });
    return;
  }
  const filtro = await resolverLojaFiltro(req, res);
  if (!filtro) return;
  try {
    const resultados = await aprovarVariasOportunidades(ids, filtro.lojaId, filtro.lojasPermitidas);
    res.json({ resultados });
  } catch (err) {
    erro(res, err, "Falha ao aprovar oportunidades selecionadas.");
  }
});

promocoesRouter.post("/oportunidades/:id/aprovar", async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) {
    res.status(400).json({ error: "Parâmetros inválidos." });
    return;
  }
  const { preco } = req.body ?? {};
  const precoNum = preco === undefined ? undefined : Number(preco);
  if (precoNum !== undefined && !Number.isFinite(precoNum)) {
    res.status(400).json({ error: "Preço inválido." });
    return;
  }
  const filtro = await resolverLojaFiltro(req, res);
  if (!filtro) return;
  try {
    await aprovarOportunidade(id, filtro.lojaId, filtro.lojasPermitidas, precoNum);
    res.json({ ok: true });
  } catch (err) {
    erro(res, err, "Falha ao aprovar oportunidade.");
  }
});

// Simulação sem gravar nada nem chamar o Mercado Livre pra escrever — só
// consulta a taxa do ML pro preço digitado (getTaxaMlParaPreco), usada
// enquanto o usuário edita o preço promocional na tela.
promocoesRouter.get("/oportunidades/:id/simular", async (req, res) => {
  const id = Number(req.params.id);
  const preco = Number(req.query.preco);
  if (!Number.isInteger(id) || !Number.isFinite(preco)) {
    res.status(400).json({ error: "Informe um preço válido." });
    return;
  }
  const filtro = await resolverLojaFiltro(req, res);
  if (!filtro) return;
  try {
    res.json(await simularMargem(id, preco, filtro.lojaId, filtro.lojasPermitidas));
  } catch (err) {
    erro(res, err, "Falha ao simular margem.");
  }
});

promocoesRouter.post("/oportunidades/:id/sair", async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) {
    res.status(400).json({ error: "Parâmetros inválidos." });
    return;
  }
  const filtro = await resolverLojaFiltro(req, res);
  if (!filtro) return;
  try {
    await sairDaPromocao(id, filtro.lojaId, filtro.lojasPermitidas);
    res.json({ ok: true });
  } catch (err) {
    erro(res, err, "Falha ao sair da promoção.");
  }
});

promocoesRouter.get("/oportunidades/:id/comparar", async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) {
    res.status(400).json({ error: "Parâmetros inválidos." });
    return;
  }
  const filtro = await resolverLojaFiltro(req, res);
  if (!filtro) return;
  try {
    res.json(await compararComVendaReal(id, filtro.lojaId, filtro.lojasPermitidas));
  } catch (err) {
    erro(res, err, "Falha ao comparar com venda real.");
  }
});

promocoesRouter.post("/oportunidades/:id/rejeitar", async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) {
    res.status(400).json({ error: "Parâmetros inválidos." });
    return;
  }
  const filtro = await resolverLojaFiltro(req, res);
  if (!filtro) return;
  try {
    await rejeitarOportunidade(id, filtro.lojaId, filtro.lojasPermitidas);
    res.json({ ok: true });
  } catch (err) {
    erro(res, err, "Falha ao rejeitar oportunidade.");
  }
});
