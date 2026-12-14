import { Router, Request, Response } from "express";
import { temAcessoLoja, lojasEfetivas } from "../services/usuariosService";
import {
  MAXIMO_POR_PEDIDO,
  MAXIMO_NA_RELACAO,
  detalharModerados,
  resumoDaRevisao,
  listarPausadosPorPreco,
  listarSemEstoque,
  reativarPorPreco,
  reporEstoque,
  listarHistoricoDeRevisao,
} from "../services/revisarAnunciosService";

// Revisar anúncios. Aberta a quem tem loja marcada (montada só com requireAuth
// em index.ts, como o Editar anúncio); aqui se confere a loja de cada pedido.
export const revisarAnunciosRouter = Router();

function lojaPermitida(req: Request, res: Response, valor: unknown): number | null {
  const lojaId = Number(valor);
  if (!Number.isInteger(lojaId)) {
    res.status(400).json({ error: "Escolha a loja." });
    return null;
  }
  if (!temAcessoLoja(req.usuario!, lojaId)) {
    res.status(403).json({ error: "Você não tem acesso a essa loja." });
    return null;
  }
  return lojaId;
}

function falhou(res: Response, err: unknown, padrao: string) {
  console.error(padrao, err);
  res.status(400).json({ error: err instanceof Error ? err.message : padrao });
}

// Lê a lista de itens de um pedido de gravação: de 1 a MAXIMO_POR_PEDIDO, cada
// um com um código MLB e um número no campo pedido.
function lerItens(req: Request, res: Response, campo: "preco" | "quantidade"): Array<{ itemId: string; valor: number }> | null {
  const bruto = Array.isArray(req.body?.itens) ? (req.body.itens as unknown[]) : [];
  const itens = bruto
    .map((v) => (v && typeof v === "object" ? (v as Record<string, unknown>) : {}))
    .map((v) => ({ itemId: typeof v.itemId === "string" ? v.itemId : "", valor: Number(v[campo]) }));
  const validos = itens.filter((i) => /^MLB\d+$/.test(i.itemId) && Number.isFinite(i.valor) && i.valor > 0);
  if (validos.length === 0 || validos.length !== itens.length || validos.length > MAXIMO_POR_PEDIDO) {
    res.status(400).json({ error: `Envie de 1 a ${MAXIMO_POR_PEDIDO} anúncios válidos por vez.` });
    return null;
  }
  if (new Set(validos.map((i) => i.itemId)).size !== validos.length) {
    res.status(400).json({ error: "O mesmo anúncio veio mais de uma vez no pedido." });
    return null;
  }
  return validos;
}

revisarAnunciosRouter.get("/resumo", async (req, res) => {
  const lojaId = lojaPermitida(req, res, req.query.lojaId);
  if (lojaId === null) return;
  try {
    res.json(await resumoDaRevisao(lojaId));
  } catch (err) {
    falhou(res, err, "Falha ao contar os anúncios parados.");
  }
});

revisarAnunciosRouter.get("/preco", async (req, res) => {
  const lojaId = lojaPermitida(req, res, req.query.lojaId);
  if (lojaId === null) return;
  try {
    res.json(await listarPausadosPorPreco(lojaId));
  } catch (err) {
    falhou(res, err, "Falha ao listar os anúncios pausados por preço.");
  }
});

// Dados dos pausados por outro motivo (ex.: política de envio). Só leitura;
// é POST só por causa do tamanho da lista de códigos.
revisarAnunciosRouter.post("/moderados", async (req, res) => {
  const lojaId = lojaPermitida(req, res, req.body?.lojaId);
  if (lojaId === null) return;
  const ids: unknown[] = Array.isArray(req.body?.ids) ? req.body.ids : [];
  if (ids.length === 0 || ids.length > MAXIMO_NA_RELACAO || !ids.every((id) => typeof id === "string" && /^MLB\d+$/.test(id))) {
    res.status(400).json({ error: `Envie de 1 a ${MAXIMO_NA_RELACAO} códigos de anúncio por vez.` });
    return;
  }
  try {
    res.json(await detalharModerados(lojaId, ids as string[]));
  } catch (err) {
    falhou(res, err, "Falha ao ler os anúncios.");
  }
});

revisarAnunciosRouter.get("/estoque", async (req, res) => {
  const lojaId = lojaPermitida(req, res, req.query.lojaId);
  if (lojaId === null) return;
  try {
    res.json(await listarSemEstoque(lojaId));
  } catch (err) {
    falhou(res, err, "Falha ao listar os anúncios sem estoque.");
  }
});

revisarAnunciosRouter.post("/preco/reativar", async (req, res) => {
  const lojaId = lojaPermitida(req, res, req.body?.lojaId);
  if (lojaId === null) return;
  const itens = lerItens(req, res, "preco");
  if (!itens) return;
  try {
    res.json(
      await reativarPorPreco(
        req.usuario!,
        lojaId,
        itens.map((i) => ({ itemId: i.itemId, preco: i.valor }))
      )
    );
  } catch (err) {
    falhou(res, err, "Falha ao reativar os anúncios.");
  }
});

revisarAnunciosRouter.post("/estoque/repor", async (req, res) => {
  const lojaId = lojaPermitida(req, res, req.body?.lojaId);
  if (lojaId === null) return;
  const itens = lerItens(req, res, "quantidade");
  if (!itens) return;
  try {
    res.json(
      await reporEstoque(
        req.usuario!,
        lojaId,
        itens.map((i) => ({ itemId: i.itemId, quantidade: i.valor }))
      )
    );
  } catch (err) {
    falhou(res, err, "Falha ao repor o estoque.");
  }
});

revisarAnunciosRouter.get("/historico", async (req, res) => {
  try {
    res.json(await listarHistoricoDeRevisao(lojasEfetivas(req.usuario!)));
  } catch (err) {
    falhou(res, err, "Falha ao carregar o histórico.");
  }
});
