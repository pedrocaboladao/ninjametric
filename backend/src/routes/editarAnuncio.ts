import { Router, Request, Response, NextFunction } from "express";
import { temAcessoLoja, lojasEfetivas } from "../services/usuariosService";
import {
  buscarAnuncio,
  alterarSku,
  custoDoSku,
  listarHistoricoSku,
  lerConteudo,
  alterarConteudo,
  aplicarPrecoComPromocao,
  aplicarPrecoNovo,
  tirarDescontoProprio,
  retratoDePrecos,
} from "../services/editarAnuncioService";
import { conferirSkusEmLote, trocarSkusEmLote } from "../services/editarSkuLoteService";
import { conferirPesos, corrigirPesos } from "../services/editarPesoService";
import { tirarVariacoes, adicionarVariacao, listarHistoricoVariacoes } from "../services/editarVariacoesService";
import { conferirEstoques, mudarEstoques, listarHistoricoDeEstoque } from "../services/editarEstoqueService";
import { editarTextosRouter } from "./editarTextos";
import { editarPrecoRouter } from "./editarPreco";

export const editarAnuncioRouter = Router();

// Duas portas diferentes neste arquivo:
//
// - A TELA (SKU, título, descrição, ficha e preço) é aberta a todo usuário
//   logado desde 12/2026, por pedido do dono. O que vale é a loja: cada rota
//   confere temAcessoLoja, então cada um só mexe nos anúncios das lojas a que
//   tem acesso. Tudo que a tela grava pede confirmação e deixa histórico.
// - Os COMANDOS DE SCRIPT (/conteudo, /preco-promocao, /preco, /desconto,
//   /retrato) não têm tela, não deixam histórico e três deles mudam preço.
//   Esses continuam só pra quem o dono liberou pelo nome (soLiberados): nem
//   outro admin entra.
//
// REGRA DO SERVIDOR (10/12/2026) — NÃO CRIE MAIS COMANDO DESTE TIPO AQUI.
// Mudança em anúncio é pela tela do Impetrus Vision, com confirmação e
// histórico. Cada comando novo é uma publicação em produção, e na de 10/12 às
// 12h o servidor inteiro ficou fora do ar por pelo menos 15 minutos. Se falta
// tela pro que você precisa, crie a tela e alinhe com os sócios antes de
// publicar. Ver "Regra do servidor" no CLAUDE.md.
const USUARIOS_LIBERADOS = ["pedroca", "hudson"];

function soLiberados(req: Request, res: Response, next: NextFunction) {
  if (!req.usuario || !USUARIOS_LIBERADOS.includes(req.usuario.username)) {
    res.status(403).json({ error: "Comando disponível apenas para quem o dono liberou." });
    return;
  }
  next();
}

// Abas Título, Descrição e Ficha técnica da tela (routes/editarTextos.ts).
editarAnuncioRouter.use("/textos", editarTextosRouter);

// Aba Preço da tela (routes/editarPreco.ts). Aberta como as outras abas: o
// dono pediu que cada um troque o preço nas lojas a que tem acesso.
editarAnuncioRouter.use("/precos", editarPrecoRouter);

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

// Aba SKU, modo "Vários de uma vez". Conferir é só leitura.
editarAnuncioRouter.post("/sku/lote/conferir", async (req, res) => {
  const lojaId = lojaPermitida(req, res, req.body?.lojaId);
  if (lojaId === null) return;
  try {
    res.json(await conferirSkusEmLote(lojaId, req.body?.linhas));
  } catch (err) {
    falhou(res, err, "Falha ao conferir os SKUs.");
  }
});

editarAnuncioRouter.put("/sku/lote", async (req, res) => {
  const lojaId = lojaPermitida(req, res, req.body?.lojaId);
  if (lojaId === null) return;
  if (req.body?.confirmacao !== "TROCAR") {
    res.status(400).json({ error: "Falta a confirmação." });
    return;
  }
  try {
    res.json(await trocarSkusEmLote(req.usuario!, lojaId, req.body?.linhas));
  } catch (err) {
    falhou(res, err, "Falha ao trocar os SKUs.");
  }
});

// Aba SKU, modo "Peso da embalagem". Conferir é só leitura.
editarAnuncioRouter.post("/peso/conferir", async (req, res) => {
  const lojaId = lojaPermitida(req, res, req.body?.lojaId);
  if (lojaId === null) return;
  try {
    res.json(await conferirPesos(lojaId, req.body?.itens));
  } catch (err) {
    falhou(res, err, "Falha ao conferir o peso.");
  }
});

editarAnuncioRouter.put("/peso", async (req, res) => {
  const lojaId = lojaPermitida(req, res, req.body?.lojaId);
  if (lojaId === null) return;
  if (req.body?.confirmacao !== "CORRIGIR") {
    res.status(400).json({ error: "Falta a confirmação." });
    return;
  }
  try {
    res.json(await corrigirPesos(req.usuario!, lojaId, req.body?.itens));
  } catch (err) {
    falhou(res, err, "Falha ao corrigir o peso.");
  }
});

editarAnuncioRouter.get("/historico", async (req, res) => {
  try {
    res.json(await listarHistoricoSku(lojasEfetivas(req.usuario!)));
  } catch (err) {
    falhou(res, err, "Falha ao carregar o histórico.");
  }
});

// Aba SKU: tirar cores de dentro de um anúncio (editarVariacoesService.ts).
// Não tem volta, por isso pede a palavra TIRAR e a lista de cores que a tela via.
editarAnuncioRouter.put("/variacoes/tirar", async (req, res) => {
  const lojaId = lojaPermitida(req, res, req.body?.lojaId);
  if (lojaId === null) return;
  if (req.body?.confirmacao !== "TIRAR") {
    res.status(400).json({ error: "Falta a confirmação." });
    return;
  }
  const itemId = typeof req.body?.itemId === "string" ? req.body.itemId : "";
  try {
    res.json(
      await tirarVariacoes(req.usuario!, lojaId, itemId, { variacaoIds: req.body?.variacaoIds, base: req.body?.base })
    );
  } catch (err) {
    falhou(res, err, "Falha ao tirar as cores.");
  }
});

// Aba SKU: adicionar uma cor copiando preço, estoque e fotos de outra.
editarAnuncioRouter.post("/variacoes/adicionar", async (req, res) => {
  const lojaId = lojaPermitida(req, res, req.body?.lojaId);
  if (lojaId === null) return;
  if (req.body?.confirmacao !== "ADICIONAR") {
    res.status(400).json({ error: "Falta a confirmação." });
    return;
  }
  const itemId = typeof req.body?.itemId === "string" ? req.body.itemId : "";
  try {
    res.json(
      await adicionarVariacao(req.usuario!, lojaId, itemId, {
        modeloId: req.body?.modeloId,
        combinacao: req.body?.combinacao,
        sku: req.body?.sku,
        base: req.body?.base,
      })
    );
  } catch (err) {
    falhou(res, err, "Falha ao adicionar a cor.");
  }
});

editarAnuncioRouter.get("/variacoes/historico", async (req, res) => {
  try {
    res.json(await listarHistoricoVariacoes(lojasEfetivas(req.usuario!)));
  } catch (err) {
    falhou(res, err, "Falha ao carregar o histórico.");
  }
});

// Aba Estoque (editarEstoqueService.ts): um anúncio ou vários, e cor por cor em
// anúncio com as cores dentro. Conferir é só leitura.
editarAnuncioRouter.post("/estoque/conferir", async (req, res) => {
  const lojaId = lojaPermitida(req, res, req.body?.lojaId);
  if (lojaId === null) return;
  try {
    res.json(await conferirEstoques(lojaId, req.body?.itens));
  } catch (err) {
    falhou(res, err, "Falha ao conferir o estoque.");
  }
});

editarAnuncioRouter.put("/estoque", async (req, res) => {
  const lojaId = lojaPermitida(req, res, req.body?.lojaId);
  if (lojaId === null) return;
  if (req.body?.confirmacao !== "MUDAR") {
    res.status(400).json({ error: "Falta a confirmação." });
    return;
  }
  try {
    res.json(await mudarEstoques(req.usuario!, lojaId, req.body?.pedidos, req.body?.loteId));
  } catch (err) {
    falhou(res, err, "Falha ao mudar o estoque.");
  }
});

editarAnuncioRouter.get("/estoque/historico", async (req, res) => {
  try {
    res.json(await listarHistoricoDeEstoque(lojasEfetivas(req.usuario!)));
  } catch (err) {
    falhou(res, err, "Falha ao carregar o histórico.");
  }
});

// Descrição e ficha de um anúncio que já está no ar (usado no lançamento do
// Padrão Impetrus). Sem tela ainda: só a API, pros mesmos usuários liberados.
editarAnuncioRouter.get("/conteudo", soLiberados, async (req, res) => {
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

editarAnuncioRouter.put("/conteudo", soLiberados, async (req, res) => {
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
editarAnuncioRouter.put("/preco-promocao", soLiberados, async (req, res) => {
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

// Só o preço cheio, sem promoção (ver aplicarPrecoNovo). Um anúncio por pedido.
editarAnuncioRouter.put("/preco", soLiberados, async (req, res) => {
  const lojaId = lojaPermitida(req, res, req.body?.lojaId);
  if (lojaId === null) return;
  const itemId = typeof req.body?.itemId === "string" ? req.body.itemId.trim() : "";
  try {
    res.json(
      await aplicarPrecoNovo(lojaId, itemId, {
        precoHoje: Number(req.body?.precoHoje),
        precoNovo: Number(req.body?.precoNovo),
      })
    );
  } catch (err) {
    falhou(res, err, "Falha ao trocar o preço.");
  }
});

// Tira o desconto próprio do anúncio (ver tirarDescontoProprio). Um por pedido.
editarAnuncioRouter.delete("/desconto", soLiberados, async (req, res) => {
  const lojaId = lojaPermitida(req, res, req.body?.lojaId);
  if (lojaId === null) return;
  const itemId = typeof req.body?.itemId === "string" ? req.body.itemId.trim() : "";
  try {
    res.json(await tirarDescontoProprio(lojaId, itemId, Number(req.body?.precoCheio)));
  } catch (err) {
    falhou(res, err, "Falha ao tirar o desconto.");
  }
});

// Retrato de preço e promoção dos anúncios ativos (só leitura, ver
// retratoDePrecos). ?refazer=1 começa um novo; sem ele devolve o que já tem.
// Enquanto roda, devolve só o andamento; os itens vêm quando fica pronto.
editarAnuncioRouter.get("/retrato", soLiberados, async (req, res) => {
  const lojaId = lojaPermitida(req, res, req.query.lojaId);
  if (lojaId === null) return;
  try {
    const r = await retratoDePrecos(lojaId, req.query.refazer === "1");
    res.json(r.estado === "pronto" ? r : { ...r, itens: undefined });
  } catch (err) {
    falhou(res, err, "Falha ao montar o retrato.");
  }
});
