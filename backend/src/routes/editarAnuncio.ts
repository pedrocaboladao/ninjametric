import { Router, Request, Response } from "express";
import { temAcessoLoja, lojasEfetivas } from "../services/usuariosService";
import { buscarAnuncio, alterarSku, custoDoSku, listarHistoricoSku } from "../services/editarAnuncioService";

export const editarAnuncioRouter = Router();

// Por enquanto o módulo é só de quem o dono liberou pelo nome (pedido dele):
// nem outro admin entra. A mesma lista está em podeEditarAnuncio
// (frontend/src/constants/modulos.ts) — mudar nas duas.
const USUARIOS_LIBERADOS = ["pedroca", "hudson"];

editarAnuncioRouter.use((req, res, next) => {
  if (!req.usuario || !USUARIOS_LIBERADOS.includes(req.usuario.username)) {
    res.status(403).json({ error: "Módulo disponível apenas para quem o dono liberou." });
    return;
  }
  next();
});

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

editarAnuncioRouter.get("/", async (req, res) => {
  const lojaId = lojaPermitida(req, res, req.query.lojaId);
  if (lojaId === null) return;
  const anuncio = typeof req.query.anuncio === "string" ? req.query.anuncio : "";
  if (!anuncio.trim()) {
    res.status(400).json({ error: "Informe o código ou o link do anúncio." });
    return;
  }
  try {
    res.json(await buscarAnuncio(lojaId, anuncio));
  } catch (err) {
    falhou(res, err, "Falha ao buscar o anúncio.");
  }
});

editarAnuncioRouter.get("/custo", async (req, res) => {
  const sku = typeof req.query.sku === "string" ? req.query.sku.trim() : "";
  try {
    res.json({ custo: sku ? await custoDoSku(sku) : null });
  } catch (err) {
    falhou(res, err, "Falha ao consultar a planilha de custos.");
  }
});

editarAnuncioRouter.put("/sku", async (req, res) => {
  const lojaId = lojaPermitida(req, res, req.body?.lojaId);
  if (lojaId === null) return;
  const itemId = typeof req.body?.itemId === "string" ? req.body.itemId : "";
  try {
    res.json(
      await alterarSku(req.usuario!, lojaId, itemId, {
        sku: req.body?.sku,
        variacoes: Array.isArray(req.body?.variacoes) ? req.body.variacoes : undefined,
      })
    );
  } catch (err) {
    falhou(res, err, "Falha ao alterar o SKU.");
  }
});

editarAnuncioRouter.get("/historico", async (req, res) => {
  try {
    res.json(await listarHistoricoSku(lojasEfetivas(req.usuario!)));
  } catch (err) {
    falhou(res, err, "Falha ao carregar o histórico.");
  }
});
