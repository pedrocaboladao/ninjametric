import { Router, Request, Response } from "express";
import {
  SITUACOES,
  MAXIMO_DETALHES,
  MAXIMO_POR_PEDIDO,
  Situacao,
  listarCodigos,
  detalharAnuncios,
  vendasDaLoja,
  excluirAnuncios,
  listarHistoricoExclusoes,
} from "../services/excluirAnunciosService";

export const excluirAnunciosRouter = Router();

// Exclusão não tem volta, então a regra é mais dura que a das outras telas: cada
// um só exclui nas lojas MARCADAS no cadastro dele (as que cuida) — ser admin ou
// ter "todas as lojas" não basta. Só o dono pode em qualquer loja.
const DONO = "pedroca";

function lojasDeExclusao(usuario: { username: string; lojas: number[] }): number[] | undefined {
  return usuario.username === DONO ? undefined : usuario.lojas;
}

function lerLoja(req: Request, res: Response, valor: unknown): number | null {
  const lojaId = Number(valor);
  if (!Number.isInteger(lojaId)) {
    res.status(400).json({ error: "Escolha a loja." });
    return null;
  }
  const permitidas = lojasDeExclusao(req.usuario!);
  if (permitidas && !permitidas.includes(lojaId)) {
    res.status(403).json({ error: "Você só pode excluir anúncios das lojas marcadas no seu cadastro." });
    return null;
  }
  return lojaId;
}

function lerCodigos(req: Request, res: Response, maximo: number): string[] | null {
  const ids = Array.isArray(req.body?.ids) ? [...new Set(req.body.ids as unknown[])] : [];
  const validos = ids.filter((id): id is string => typeof id === "string" && /^MLB\d+$/.test(id));
  if (validos.length === 0 || validos.length !== ids.length || validos.length > maximo) {
    res.status(400).json({ error: `Envie de 1 a ${maximo} códigos MLB válidos.` });
    return null;
  }
  return validos;
}

function falhou(res: Response, err: unknown, padrao: string) {
  console.error(padrao, err);
  res.status(400).json({ error: err instanceof Error ? err.message : padrao });
}

excluirAnunciosRouter.get("/codigos", async (req, res) => {
  const lojaId = lerLoja(req, res, req.query.lojaId);
  if (lojaId === null) return;
  const situacao = req.query.situacao as Situacao;
  if (!SITUACOES.includes(situacao)) {
    res.status(400).json({ error: "Situação inválida." });
    return;
  }
  const sku = typeof req.query.sku === "string" && req.query.sku.trim() ? req.query.sku.trim() : null;
  try {
    res.json(await listarCodigos(lojaId, situacao, sku));
  } catch (err) {
    falhou(res, err, "Falha ao listar os anúncios.");
  }
});

excluirAnunciosRouter.post("/detalhes", async (req, res) => {
  const lojaId = lerLoja(req, res, req.body?.lojaId);
  if (lojaId === null) return;
  const ids = lerCodigos(req, res, MAXIMO_DETALHES);
  if (!ids) return;
  try {
    res.json(await detalharAnuncios(lojaId, ids));
  } catch (err) {
    falhou(res, err, "Falha ao ler os anúncios.");
  }
});

// Última venda de cada anúncio da loja no histórico que o painel guarda, pra o
// filtro "sem venda há X meses". Só leitura do banco.
excluirAnunciosRouter.get("/vendas", async (req, res) => {
  const lojaId = lerLoja(req, res, req.query.lojaId);
  if (lojaId === null) return;
  try {
    res.json(await vendasDaLoja(lojaId));
  } catch (err) {
    falhou(res, err, "Falha ao ler as vendas da loja.");
  }
});

excluirAnunciosRouter.post("/excluir", async (req, res) => {
  const lojaId = lerLoja(req, res, req.body?.lojaId);
  if (lojaId === null) return;
  if (req.body?.confirmacao !== "EXCLUIR") {
    res.status(400).json({ error: "Falta a confirmação." });
    return;
  }
  const ids = lerCodigos(req, res, MAXIMO_POR_PEDIDO);
  if (!ids) return;
  try {
    res.json(await excluirAnuncios(req.usuario!, lojaId, ids));
  } catch (err) {
    falhou(res, err, "Falha ao excluir.");
  }
});

excluirAnunciosRouter.get("/historico", async (req, res) => {
  try {
    res.json(await listarHistoricoExclusoes(lojasDeExclusao(req.usuario!)));
  } catch (err) {
    falhou(res, err, "Falha ao carregar o histórico.");
  }
});
