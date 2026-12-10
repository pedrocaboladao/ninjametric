import { Router, Request, Response } from "express";
import { temAcessoLoja, lojasEfetivas } from "../services/usuariosService";
import { lerTextos, gravarTextos, listarHistoricoDeTextos, type PedidoDeTextos } from "../services/editarTextosService";

// Abas Título, Descrição e Ficha técnica da tela Editar anúncio. Montado dentro
// de editarAnuncioRouter (em /api/editar-anuncio/textos), depois da trava de
// quem pode usar o módulo: a lista de usuários liberados vale aqui também.
export const editarTextosRouter = Router();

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

editarTextosRouter.get("/", async (req, res) => {
  const lojaId = lojaPermitida(req, res, req.query.lojaId);
  if (lojaId === null) return;
  const anuncio = typeof req.query.anuncio === "string" ? req.query.anuncio : "";
  if (!anuncio.trim()) {
    res.status(400).json({ error: "Informe o código ou o link do anúncio." });
    return;
  }
  try {
    res.json(await lerTextos(lojaId, anuncio));
  } catch (err) {
    falhou(res, err, "Falha ao ler o anúncio.");
  }
});

editarTextosRouter.get("/historico", async (req, res) => {
  try {
    res.json(await listarHistoricoDeTextos(lojasEfetivas(req.usuario!)));
  } catch (err) {
    falhou(res, err, "Falha ao carregar o histórico.");
  }
});

function texto(valor: unknown): string | undefined {
  return typeof valor === "string" ? valor : undefined;
}

editarTextosRouter.put("/", async (req, res) => {
  const lojaId = lojaPermitida(req, res, req.body?.lojaId);
  if (lojaId === null) return;
  const itemId = typeof req.body?.itemId === "string" ? req.body.itemId.trim() : "";
  const campo = req.body?.campo;
  if (campo !== "titulo" && campo !== "descricao" && campo !== "ficha") {
    res.status(400).json({ error: "Escolha o que alterar: título, descrição ou ficha." });
    return;
  }

  const fichaBruta: unknown[] = Array.isArray(req.body?.ficha) ? req.body.ficha : [];
  if (fichaBruta.length > 100) {
    res.status(400).json({ error: "Campos demais na ficha." });
    return;
  }
  const ficha: Array<{ id: string; valor: string }> = [];
  for (const bruto of fichaBruta) {
    const c = bruto as { id?: unknown; valor?: unknown };
    if (typeof c?.id !== "string" || !/^[A-Z0-9_]{2,60}$/.test(c.id) || typeof c.valor !== "string") {
      res.status(400).json({ error: "Ficha inválida: cada campo precisa de código e valor." });
      return;
    }
    ficha.push({ id: c.id, valor: c.valor });
  }

  const baseBruta = (req.body?.base ?? {}) as { titulo?: unknown; descricao?: unknown; ficha?: unknown };
  const baseFicha: Record<string, string | null> = {};
  if (baseBruta.ficha && typeof baseBruta.ficha === "object") {
    for (const [id, valor] of Object.entries(baseBruta.ficha as Record<string, unknown>)) {
      if (typeof valor === "string" || valor === null) baseFicha[id] = valor;
    }
  }

  const pedido: PedidoDeTextos = {
    campo,
    titulo: texto(req.body?.titulo),
    descricao: texto(req.body?.descricao),
    ficha,
    base: { titulo: texto(baseBruta.titulo), descricao: texto(baseBruta.descricao), ficha: baseFicha },
    todasAsCores: req.body?.todasAsCores === true,
  };

  try {
    res.json(await gravarTextos(req.usuario!, lojaId, itemId, pedido));
  } catch (err) {
    falhou(res, err, "Falha ao alterar o anúncio.");
  }
});
