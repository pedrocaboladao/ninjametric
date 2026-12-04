import { Router, Response } from "express";
import {
  listarDiscrepancias,
  registrarDiscrepancia,
  excluirDiscrepancia,
  buscarRankingDiscrepancias,
  responderDiscrepancia,
  buscarUltimasVendas,
  buscarPrecoOficial,
  recalcularSkusFaltantes,
  listarDiscrepanciasCorrigidas,
  EscolhaDeLojaNecessaria,
  type EscolhaDeAnuncio,
} from "../services/discrepanciasService";

export const discrepanciasRouter = Router();

function erro(res: Response, err: unknown, fallback: string) {
  console.error(fallback, err);
  const mensagem = err instanceof Error ? err.message : fallback;
  res.status(400).json({ error: mensagem });
}

discrepanciasRouter.get("/", async (_req, res) => {
  try {
    res.json({ discrepancias: await listarDiscrepancias() });
  } catch (err) {
    erro(res, err, "Falha ao carregar discrepâncias.");
  }
});

discrepanciasRouter.get("/ranking", async (_req, res) => {
  try {
    res.json(await buscarRankingDiscrepancias());
  } catch (err) {
    erro(res, err, "Falha ao carregar o ranking.");
  }
});

discrepanciasRouter.get("/corrigidas", async (_req, res) => {
  try {
    res.json({ corrigidas: await listarDiscrepanciasCorrigidas() });
  } catch (err) {
    erro(res, err, "Falha ao carregar o histórico de corrigidos.");
  }
});

discrepanciasRouter.post("/", async (req, res) => {
  const { link, escolha } = req.body ?? {};
  if (typeof link !== "string" || !link.trim()) {
    res.status(400).json({ error: "Cole o link do anúncio." });
    return;
  }
  // Só vem quando a tela perguntou "de qual loja?" (link de página de
  // catálogo com anúncio de mais de uma loja nossa).
  let escolhido: EscolhaDeAnuncio | undefined;
  if (escolha !== undefined && escolha !== null) {
    if (!Number.isInteger(escolha.lojaId) || typeof escolha.mlb !== "string" || !/^MLB\d+$/.test(escolha.mlb)) {
      res.status(400).json({ error: "Escolha de loja inválida." });
      return;
    }
    escolhido = { lojaId: escolha.lojaId, mlb: escolha.mlb };
  }
  try {
    const discrepancia = await registrarDiscrepancia(req.usuario!.id, link.trim(), escolhido);
    res.json({ discrepancia });
  } catch (err) {
    if (err instanceof EscolhaDeLojaNecessaria) {
      res.status(409).json({ error: err.message, opcoes: err.opcoes });
      return;
    }
    erro(res, err, "Falha ao registrar a discrepância.");
  }
});

// Também devolve o preço oficial (SKU master, mesma planilha do Financeiro)
// junto — o frontend já busca isso uma vez por card, não vale fazer duas
// chamadas separadas pra informação que aparece junto na tela.
discrepanciasRouter.get("/ultimas-vendas", async (req, res) => {
  const lojaId = Number(req.query.lojaId);
  const mlb = typeof req.query.mlb === "string" ? req.query.mlb : "";
  const sku = typeof req.query.sku === "string" ? req.query.sku : null;
  if (!Number.isInteger(lojaId) || !mlb) {
    res.status(400).json({ error: "Informe ?lojaId=&mlb=" });
    return;
  }
  try {
    const [resultadoVendas, precoOficial] = await Promise.all([
      buscarUltimasVendas(lojaId, mlb),
      buscarPrecoOficial(sku),
    ]);
    res.json({ ...resultadoVendas, precoOficial });
  } catch (err) {
    erro(res, err, "Falha ao buscar as últimas vendas.");
  }
});

discrepanciasRouter.patch("/:id/resposta", async (req, res) => {
  const id = Number(req.params.id);
  const { resposta } = req.body ?? {};
  if (!Number.isInteger(id) || typeof resposta !== "string") {
    res.status(400).json({ error: "Parâmetros inválidos." });
    return;
  }
  try {
    await responderDiscrepancia(id, resposta.trim());
    res.json({ ok: true });
  } catch (err) {
    erro(res, err, "Falha ao salvar a resposta.");
  }
});

// Temporária — corrige de uma vez as linhas cadastradas antes do fallback
// de SKU por variação existir. GET de propósito (mesmo escrevendo no banco):
// só pra dar pra disparar colando o link no navegador, sem precisar de
// ferramenta nenhuma. Rodar uma vez e remover depois.
discrepanciasRouter.get("/recalcular-skus", async (_req, res) => {
  try {
    res.json(await recalcularSkusFaltantes());
  } catch (err) {
    erro(res, err, "Falha ao recalcular SKUs.");
  }
});

discrepanciasRouter.delete("/:id", async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) {
    res.status(400).json({ error: "Parâmetros inválidos." });
    return;
  }
  try {
    await excluirDiscrepancia(id, req.usuario!.id, req.usuario!.admin);
    res.json({ ok: true });
  } catch (err) {
    erro(res, err, "Falha ao excluir.");
  }
});
