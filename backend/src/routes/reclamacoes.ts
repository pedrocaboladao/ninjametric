import { Router, Request, Response } from "express";
import {
  DONO_DAS_RECLAMACOES,
  LOJAS_RECLAMACOES,
  lerReclamacao,
  listarAfetadas,
  listarReclamacoes,
  type Situacao,
} from "../services/reclamacoesService";

// Reclamações do Mercado Livre, etapa 1: só leitura (só GET). Em teste, só o
// dono: a tela mostra comprador e conversa. Pra liberar pra mais gente é aqui e
// em podeVerReclamacoes (frontend).
export const reclamacoesRouter = Router();

reclamacoesRouter.use((req, res, next) => {
  if (req.usuario?.username !== DONO_DAS_RECLAMACOES) {
    res.status(403).json({ error: "As reclamações ainda estão em teste." });
    return;
  }
  next();
});

function falhou(res: Response, err: unknown, padrao: string) {
  console.error(padrao, err);
  res.status(400).json({ error: err instanceof Error ? err.message : padrao });
}

function lojaDoPedido(req: Request, res: Response): number | null {
  const lojaId = Number(req.query.lojaId);
  if (!Number.isInteger(lojaId) || !LOJAS_RECLAMACOES.includes(lojaId)) {
    res.status(400).json({ error: "As reclamações ainda estão em teste e não incluem essa loja." });
    return null;
  }
  return lojaId;
}

reclamacoesRouter.get("/lojas", (_req, res) => {
  res.json({ lojas: LOJAS_RECLAMACOES });
});

reclamacoesRouter.get("/", async (req, res) => {
  const lojaId = lojaDoPedido(req, res);
  if (lojaId === null) return;
  const situacao: Situacao = req.query.situacao === "fechadas" ? "fechadas" : "abertas";
  try {
    res.json(await listarReclamacoes(lojaId, situacao));
  } catch (err) {
    falhou(res, err, "Falha ao listar as reclamações.");
  }
});

// As vendas dos últimos 60 dias que estão pesando na reputação (abertas e
// fechadas) e o número oficial do Mercado Livre. Antes de "/:id".
reclamacoesRouter.get("/afetadas", async (req, res) => {
  const lojaId = lojaDoPedido(req, res);
  if (lojaId === null) return;
  try {
    res.json(await listarAfetadas(lojaId));
  } catch (err) {
    falhou(res, err, "Falha ao listar as vendas afetadas.");
  }
});

reclamacoesRouter.get("/:id", async (req, res) => {
  const lojaId = lojaDoPedido(req, res);
  if (lojaId === null) return;
  try {
    res.json(await lerReclamacao(lojaId, String(req.params.id)));
  } catch (err) {
    falhou(res, err, "Falha ao ler a reclamação.");
  }
});
