import { Router, Request, Response } from "express";
import { temAcessoLoja, lojasEfetivas } from "../services/usuariosService";
import {
  buscarAnuncio,
  alterarSku,
  custoDoSku,
  listarHistoricoSku,
  lerConteudo,
  alterarConteudo,
  aplicarPrecoComPromocao,
  retratoDePrecos,
} from "../services/editarAnuncioService";
import { editarTextosRouter } from "./editarTextos";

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

// Abas Título, Descrição e Ficha técnica da tela (routes/editarTextos.ts).
// Fica depois da trava acima de propósito: vale a mesma lista de liberados.
editarAnuncioRouter.use("/textos", editarTextosRouter);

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

// Descrição e ficha de um anúncio que já está no ar (usado no lançamento do
// Padrão Impetrus). Sem tela ainda: só a API, pros mesmos usuários liberados.
editarAnuncioRouter.get("/conteudo", async (req, res) => {
  const lojaId = lojaPermitida(req, res, req.query.lojaId);
  if (lojaId === null) return;
  const anuncio = typeof req.query.anuncio === "string" ? req.query.anuncio : "";
  if (!anuncio.trim()) {
    res.status(400).json({ error: "Informe o código ou o link do anúncio." });
    return;
  }
  try {
    res.json(await lerConteudo(lojaId, anuncio));
  } catch (err) {
    falhou(res, err, "Falha ao ler o anúncio.");
  }
});

editarAnuncioRouter.put("/conteudo", async (req, res) => {
  const lojaId = lojaPermitida(req, res, req.body?.lojaId);
  if (lojaId === null) return;
  const itemId = typeof req.body?.itemId === "string" ? req.body.itemId : "";
  const descricao = typeof req.body?.descricao === "string" ? req.body.descricao.trim() : "";
  const titulo = typeof req.body?.titulo === "string" ? req.body.titulo.trim() : "";
  if (titulo.length > 60) {
    res.status(400).json({ error: "O título passa de 60 caracteres." });
    return;
  }
  if (descricao.length > 50000) {
    res.status(400).json({ error: "A descrição passa de 50 mil caracteres." });
    return;
  }
  const brutos: unknown[] = Array.isArray(req.body?.atributos) ? req.body.atributos : [];
  const atributos = brutos.map((a) => a as { id?: unknown; value_name?: unknown });
  if (
    atributos.length > 100 ||
    atributos.some((a) => typeof a.id !== "string" || !/^[A-Z0-9_]{2,60}$/.test(a.id) || typeof a.value_name !== "string" || !a.value_name.trim() || a.value_name.length > 255)
  ) {
    res.status(400).json({ error: "Ficha inválida: cada campo precisa de id e value_name." });
    return;
  }
  try {
    res.json(
      await alterarConteudo(lojaId, itemId, {
        titulo: titulo || undefined,
        descricao: descricao || undefined,
        atributos: atributos.map((a) => ({ id: a.id as string, value_name: (a.value_name as string).trim() })),
      })
    );
  } catch (err) {
    falhou(res, err, "Falha ao alterar o anúncio.");
  }
});

// Preço cheio novo + "Desconto por porcentagem" no mesmo pedido (ver
// aplicarPrecoComPromocao). Um anúncio por pedido: quem roda em lote chama
// em sequência e lê o resultado de cada um.
editarAnuncioRouter.put("/preco-promocao", async (req, res) => {
  const lojaId = lojaPermitida(req, res, req.body?.lojaId);
  if (lojaId === null) return;
  const itemId = typeof req.body?.itemId === "string" ? req.body.itemId.trim() : "";
  try {
    res.json(
      await aplicarPrecoComPromocao(lojaId, itemId, {
        precoHoje: Number(req.body?.precoHoje),
        precoCheio: Number(req.body?.precoCheio),
        precoFinal: Number(req.body?.precoFinal),
        dataFim: typeof req.body?.dataFim === "string" ? req.body.dataFim : "",
      })
    );
  } catch (err) {
    falhou(res, err, "Falha ao aplicar preço e promoção.");
  }
});

// Retrato de preço e promoção dos anúncios ativos (só leitura, ver
// retratoDePrecos). ?refazer=1 começa um novo; sem ele devolve o que já tem.
// Enquanto roda, devolve só o andamento; os itens vêm quando fica pronto.
editarAnuncioRouter.get("/retrato", async (req, res) => {
  const lojaId = lojaPermitida(req, res, req.query.lojaId);
  if (lojaId === null) return;
  try {
    const r = await retratoDePrecos(lojaId, req.query.refazer === "1");
    res.json(r.estado === "pronto" ? r : { ...r, itens: undefined });
  } catch (err) {
    falhou(res, err, "Falha ao montar o retrato.");
  }
});
