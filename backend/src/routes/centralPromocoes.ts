import { Router, Request, Response } from "express";
import { temAcessoLoja, lojasEfetivas } from "../services/usuariosService";
import {
  listarCampanhasDaLoja,
  conferirListaDaLoja,
  abrirCampanha,
  procurarAnuncios,
  aquecerSkusDaLoja,
  listarForaDaCampanha,
  calcularMargens,
  aplicarPrecos,
  tirarDaCampanha,
  listarHistoricoDaCentral,
} from "../services/centralPromocoesService";

// Central de Promoções. Aberta a todo usuário logado (montada só com
// requireAuth em index.ts); aqui se confere a loja de cada pedido.
export const centralPromocoesRouter = Router();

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

centralPromocoesRouter.get("/campanhas", async (req, res) => {
  const lojaId = lojaPermitida(req, res, req.query.lojaId);
  if (lojaId === null) return;
  try {
    // ?cru=1 (só admin): a lista de promoções como o Mercado Livre devolve,
    // resumida. Só leitura; serve pra conferir por que uma campanha não aparece.
    if (req.query.cru === "1" && req.usuario!.admin) {
      res.json(await conferirListaDaLoja(lojaId));
      return;
    }
    res.json(await listarCampanhasDaLoja(lojaId));
  } catch (err) {
    falhou(res, err, "Falha ao listar as campanhas da loja.");
  }
});

centralPromocoesRouter.get("/itens", async (req, res) => {
  const lojaId = lojaPermitida(req, res, req.query.lojaId);
  if (lojaId === null) return;
  try {
    res.json(await abrirCampanha(lojaId, req.query.promotionId));
  } catch (err) {
    falhou(res, err, "Falha ao ler os anúncios da campanha.");
  }
});

// Anúncios ativos da loja que NÃO estão na campanha, uma página por vez (dos
// mais vendidos pros menos). Só leitura. ?refazer=1 monta a lista de novo.
centralPromocoesRouter.get("/fora", async (req, res) => {
  const lojaId = lojaPermitida(req, res, req.query.lojaId);
  if (lojaId === null) return;
  try {
    res.json(await listarForaDaCampanha(lojaId, req.query.promotionId, req.query.pagina, req.query.refazer === "1"));
  } catch (err) {
    falhou(res, err, "Falha ao listar os anúncios que estão fora da campanha.");
  }
});

// Começa a ler o SKU dos anúncios ativos da loja (pra busca pelo começo do
// SKU), sem esperar terminar. Só leitura.
centralPromocoesRouter.get("/skus/aquecer", async (req, res) => {
  const lojaId = lojaPermitida(req, res, req.query.lojaId);
  if (lojaId === null) return;
  try {
    res.json(await aquecerSkusDaLoja(lojaId));
  } catch (err) {
    falhou(res, err, "Falha ao ler os SKUs da loja.");
  }
});

centralPromocoesRouter.post("/procurar", async (req, res) => {
  const lojaId = lojaPermitida(req, res, req.body?.lojaId);
  if (lojaId === null) return;
  try {
    res.json(
      await procurarAnuncios(lojaId, req.body?.promotionId, {
        codigos: req.body?.codigos,
        sku: req.body?.sku,
        texto: req.body?.texto,
      })
    );
  } catch (err) {
    falhou(res, err, "Falha ao procurar os anúncios.");
  }
});

centralPromocoesRouter.post("/margens", async (req, res) => {
  const lojaId = lojaPermitida(req, res, req.body?.lojaId);
  if (lojaId === null) return;
  try {
    const itens = Array.isArray(req.body?.itens) ? req.body.itens : [];
    res.json(
      await calcularMargens(
        lojaId,
        itens.map((i: { itemId?: unknown; preco?: unknown }) => ({ itemId: String(i?.itemId ?? ""), preco: Number(i?.preco) }))
      )
    );
  } catch (err) {
    falhou(res, err, "Falha ao calcular a margem.");
  }
});

centralPromocoesRouter.post("/aplicar", async (req, res) => {
  const lojaId = lojaPermitida(req, res, req.body?.lojaId);
  if (lojaId === null) return;
  try {
    res.json(await aplicarPrecos(req.usuario!, lojaId, req.body?.promotionId, req.body?.itens));
  } catch (err) {
    falhou(res, err, "Falha ao gravar os preços promocionais.");
  }
});

centralPromocoesRouter.post("/tirar", async (req, res) => {
  const lojaId = lojaPermitida(req, res, req.body?.lojaId);
  if (lojaId === null) return;
  try {
    res.json(await tirarDaCampanha(req.usuario!, lojaId, req.body?.promotionId, req.body?.itens));
  } catch (err) {
    falhou(res, err, "Falha ao tirar os anúncios da campanha.");
  }
});

centralPromocoesRouter.get("/historico", async (req, res) => {
  try {
    res.json(await listarHistoricoDaCentral(lojasEfetivas(req.usuario!)));
  } catch (err) {
    falhou(res, err, "Falha ao carregar o histórico.");
  }
});
