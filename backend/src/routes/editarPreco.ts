import { Router, Request, Response } from "express";
import { temAcessoLoja, lojasEfetivas } from "../services/usuariosService";
import {
  MAXIMO_NA_CONFERENCIA,
  MAXIMO_POR_GRAVACAO,
  MAXIMO_NO_ESPACO,
  lerPreco,
  listarForaDePromocao,
  conferirEspaco,
  conferirPrecos,
  trocarPrecos,
  trocarPrecosDasCores,
  type PedidoDeCor,
  tirarDescontoIndividual,
  margensNoPreco,
  listarHistoricoDePrecos,
  type PedidoDePreco,
} from "../services/editarPrecoService";

// Aba "Preço" da tela Editar anúncio. Montado dentro de editarAnuncioRouter (em
// /api/editar-anuncio/precos). Aberto a todo usuário logado, como as outras
// abas (pedido do dono, 12/2026): o que vale é a loja, conferida em cada rota
// (lojaPermitida), então cada um só troca preço nas lojas a que tem acesso.
export const editarPrecoRouter = Router();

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

// Lista de { itemId, preco } vinda da tela: só entra o que tem código MLB e
// número. Devolve null (e já responde) se algo vier torto.
function lerLinhas(req: Request, res: Response, maximo: number): Array<{ itemId: string; preco: number }> | null {
  const brutas: unknown[] = Array.isArray(req.body?.linhas) ? req.body.linhas : [];
  if (brutas.length === 0 || brutas.length > maximo) {
    res.status(400).json({ error: `Envie de 1 a ${maximo} anúncios por vez.` });
    return null;
  }
  const linhas: Array<{ itemId: string; preco: number }> = [];
  for (const bruta of brutas) {
    const l = bruta as { itemId?: unknown; preco?: unknown };
    if (typeof l?.itemId !== "string" || !/^MLB\d+$/.test(l.itemId) || typeof l.preco !== "number") {
      res.status(400).json({ error: "Lista inválida: cada linha precisa do código MLB e do preço." });
      return null;
    }
    linhas.push({ itemId: l.itemId, preco: l.preco });
  }
  return linhas;
}

editarPrecoRouter.get("/", async (req, res) => {
  const lojaId = lojaPermitida(req, res, req.query.lojaId);
  if (lojaId === null) return;
  const anuncio = typeof req.query.anuncio === "string" ? req.query.anuncio : "";
  if (!anuncio.trim()) {
    res.status(400).json({ error: "Informe o código ou o link do anúncio." });
    return;
  }
  try {
    res.json(await lerPreco(lojaId, anuncio));
  } catch (err) {
    falhou(res, err, "Falha ao ler o preço do anúncio.");
  }
});

editarPrecoRouter.get("/historico", async (req, res) => {
  try {
    res.json(await listarHistoricoDePrecos(lojasEfetivas(req.usuario!)));
  } catch (err) {
    falhou(res, err, "Falha ao carregar o histórico.");
  }
});

// "Abrir espaço pra promoção": os anúncios ativos da loja que não estão em
// nenhuma promoção no ar (só os códigos). Só leitura.
editarPrecoRouter.get("/espaco", async (req, res) => {
  const lojaId = lojaPermitida(req, res, req.query.lojaId);
  if (lojaId === null) return;
  try {
    res.json(await listarForaDePromocao(lojaId));
  } catch (err) {
    falhou(res, err, "Falha ao listar os anúncios fora de promoção.");
  }
});

// De cada anúncio pedido, se o preço cheio precisa subir pra caber o preço da
// tabela como promocional. Só leitura.
editarPrecoRouter.post("/espaco/conferir", async (req, res) => {
  const lojaId = lojaPermitida(req, res, req.body?.lojaId);
  if (lojaId === null) return;
  const ids: unknown[] = Array.isArray(req.body?.ids) ? req.body.ids : [];
  if (ids.length === 0 || ids.length > MAXIMO_NO_ESPACO || !ids.every((id) => typeof id === "string" && /^MLB\d+$/.test(id))) {
    res.status(400).json({ error: `Envie de 1 a ${MAXIMO_NO_ESPACO} códigos de anúncio por vez.` });
    return;
  }
  try {
    res.json(await conferirEspaco(lojaId, ids as string[]));
  } catch (err) {
    falhou(res, err, "Falha ao conferir os anúncios.");
  }
});

// Margem estimada num preço digitado. Só leitura.
editarPrecoRouter.post("/margens", async (req, res) => {
  const lojaId = lojaPermitida(req, res, req.body?.lojaId);
  if (lojaId === null) return;
  const linhas = lerLinhas(req, res, MAXIMO_NA_CONFERENCIA);
  if (!linhas) return;
  try {
    res.json(await margensNoPreco(lojaId, linhas));
  } catch (err) {
    falhou(res, err, "Falha ao calcular a margem.");
  }
});

// Confere o lote sem gravar nada.
editarPrecoRouter.post("/conferir", async (req, res) => {
  const lojaId = lojaPermitida(req, res, req.body?.lojaId);
  if (lojaId === null) return;
  const linhas = lerLinhas(req, res, MAXIMO_NA_CONFERENCIA);
  if (!linhas) return;
  try {
    res.json(await conferirPrecos(lojaId, linhas));
  } catch (err) {
    falhou(res, err, "Falha ao conferir os anúncios.");
  }
});

editarPrecoRouter.put("/", async (req, res) => {
  const lojaId = lojaPermitida(req, res, req.body?.lojaId);
  if (lojaId === null) return;
  const brutos: unknown[] = Array.isArray(req.body?.itens) ? req.body.itens : [];
  if (brutos.length === 0 || brutos.length > MAXIMO_POR_GRAVACAO) {
    res.status(400).json({ error: `Envie de 1 a ${MAXIMO_POR_GRAVACAO} anúncios por vez.` });
    return;
  }
  const pedidos: PedidoDePreco[] = [];
  for (const bruto of brutos) {
    const p = bruto as { itemId?: unknown; precoHoje?: unknown; precoNovo?: unknown; confirmouMudancaGrande?: unknown };
    if (typeof p?.itemId !== "string" || typeof p.precoHoje !== "number" || typeof p.precoNovo !== "number") {
      res.status(400).json({ error: "Pedido inválido: cada anúncio precisa do código, do preço de hoje e do preço novo." });
      return;
    }
    pedidos.push({
      itemId: p.itemId.trim(),
      precoHoje: p.precoHoje,
      precoNovo: p.precoNovo,
      confirmouMudancaGrande: p.confirmouMudancaGrande === true,
    });
  }
  try {
    res.json(await trocarPrecos(req.usuario!, lojaId, pedidos, typeof req.body?.loteId === "string" ? req.body.loteId : undefined));
  } catch (err) {
    falhou(res, err, "Falha ao trocar o preço.");
  }
});

editarPrecoRouter.delete("/desconto", async (req, res) => {
  const lojaId = lojaPermitida(req, res, req.body?.lojaId);
  if (lojaId === null) return;
  const itemId = typeof req.body?.itemId === "string" ? req.body.itemId.trim() : "";
  try {
    res.json(await tirarDescontoIndividual(req.usuario!, lojaId, itemId, Number(req.body?.precoCheio)));
  } catch (err) {
    falhou(res, err, "Falha ao tirar o desconto.");
  }
});

// Troca o preço de cores (anúncio com variações dentro). Um anúncio por vez:
// { lojaId, itemId, cores: [{ variationId, precoHoje, precoNovo, confirmouMudancaGrande? }], loteId? }
editarPrecoRouter.put("/cores", async (req: Request, res: Response) => {
  const lojaId = lojaPermitida(req, res, req.body?.lojaId);
  if (lojaId === null) return;
  const itemId = typeof req.body?.itemId === "string" ? req.body.itemId.trim() : "";
  const brutas: unknown[] = Array.isArray(req.body?.cores) ? req.body.cores : [];
  const cores: PedidoDeCor[] = [];
  for (const bruta of brutas) {
    const c = bruta as { variationId?: unknown; precoHoje?: unknown; precoNovo?: unknown; confirmouMudancaGrande?: unknown };
    if (typeof c?.variationId !== "number" || typeof c.precoHoje !== "number" || typeof c.precoNovo !== "number") {
      res.status(400).json({ error: "Lista de cores invalida: cada cor precisa do codigo, do preco visto e do preco novo." });
      return;
    }
    cores.push({
      variationId: c.variationId,
      precoHoje: c.precoHoje,
      precoNovo: c.precoNovo,
      confirmouMudancaGrande: c.confirmouMudancaGrande === true,
    });
  }
  try {
    res.json(
      await trocarPrecosDasCores(
        req.usuario!,
        lojaId,
        itemId,
        cores,
        typeof req.body?.loteId === "string" ? req.body.loteId : undefined
      )
    );
  } catch (err) {
    falhou(res, err, "Falha ao trocar o preço das cores.");
  }
});