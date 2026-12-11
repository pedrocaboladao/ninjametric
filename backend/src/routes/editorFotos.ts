import { Router, Request, Response } from "express";
import multer from "multer";
import { temAcessoLoja, lojasEfetivas } from "../services/usuariosService";
import {
  buscarFotos,
  buscarFamiliaDeFotos,
  alterarFotos,
  enviarFotoDoEditor,
  listarHistoricoFotos,
} from "../services/editorFotosService";

// Editor de fotos: aberto a todo usuário logado (pedido do dono), então não há
// permissão de módulo aqui. O que vale é a loja: cada pedido confere se a
// pessoa tem acesso à loja do anúncio.
export const editorFotosRouter = Router();

const TAMANHO_MAXIMO_FOTO = 10 * 1024 * 1024;
const FORMATOS_DE_FOTO = ["image/jpeg", "image/png", "image/webp"];
const uploadFoto = multer({ storage: multer.memoryStorage(), limits: { fileSize: TAMANHO_MAXIMO_FOTO, files: 1 } });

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

editorFotosRouter.get("/", async (req, res) => {
  const lojaId = lojaPermitida(req, res, req.query.lojaId);
  if (lojaId === null) return;
  const anuncio = typeof req.query.anuncio === "string" ? req.query.anuncio : "";
  if (!anuncio.trim()) {
    res.status(400).json({ error: "Informe o código ou o link do anúncio." });
    return;
  }
  try {
    res.json(await buscarFotos(lojaId, anuncio));
  } catch (err) {
    falhou(res, err, "Falha ao buscar o anúncio.");
  }
});

// O anúncio e, se ele é uma cor de família, as outras cores junto. Só leitura.
editorFotosRouter.get("/familia", async (req, res) => {
  const lojaId = lojaPermitida(req, res, req.query.lojaId);
  if (lojaId === null) return;
  const anuncio = typeof req.query.anuncio === "string" ? req.query.anuncio : "";
  if (!anuncio.trim()) {
    res.status(400).json({ error: "Informe o código ou o link do anúncio." });
    return;
  }
  try {
    res.json(await buscarFamiliaDeFotos(lojaId, anuncio));
  } catch (err) {
    falhou(res, err, "Falha ao buscar o anúncio.");
  }
});

// Foto escolhida no computador. Nenhum anúncio é alterado aqui: a foto só
// fica guardada na conta da loja até a pessoa confirmar a alteração.
editorFotosRouter.post(
  "/upload",
  (req, res, next) => {
    uploadFoto.single("foto")(req, res, (err: unknown) => {
      if (err) {
        const grandeDemais = err instanceof multer.MulterError && err.code === "LIMIT_FILE_SIZE";
        res.status(400).json({
          error: grandeDemais
            ? "A foto passa de 10 MB, que é o máximo que o Mercado Livre aceita."
            : "Não deu pra ler a foto enviada.",
        });
        return;
      }
      next();
    });
  },
  async (req, res) => {
    const lojaId = lojaPermitida(req, res, req.body?.lojaId);
    if (lojaId === null) return;
    if (!req.file) {
      res.status(400).json({ error: "Envie a foto." });
      return;
    }
    if (!FORMATOS_DE_FOTO.includes(req.file.mimetype)) {
      res.status(400).json({ error: "Formato não aceito. Envie a foto em JPG, PNG ou WEBP." });
      return;
    }
    try {
      res.json(
        await enviarFotoDoEditor(lojaId, {
          buffer: req.file.buffer,
          mimetype: req.file.mimetype,
          nome: req.file.originalname || "foto",
        })
      );
    } catch (err) {
      falhou(res, err, "Falha ao enviar a foto.");
    }
  }
);

editorFotosRouter.put("/", async (req, res) => {
  const lojaId = lojaPermitida(req, res, req.body?.lojaId);
  if (lojaId === null) return;
  const itemId = typeof req.body?.itemId === "string" ? req.body.itemId : "";
  try {
    res.json(
      await alterarFotos(req.usuario!, lojaId, itemId, {
        assinatura: req.body?.assinatura,
        fotos: req.body?.fotos,
        variacoes: req.body?.variacoes,
      })
    );
  } catch (err) {
    falhou(res, err, "Falha ao alterar as fotos.");
  }
});

editorFotosRouter.get("/historico", async (req, res) => {
  try {
    res.json(await listarHistoricoFotos(lojasEfetivas(req.usuario!)));
  } catch (err) {
    falhou(res, err, "Falha ao carregar o histórico.");
  }
});
