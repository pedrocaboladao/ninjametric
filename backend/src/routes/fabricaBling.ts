import {
  semearCustos,
  lancarPedidos,
  estornarPedido,
  pedidosLancados,
} from "../services/blingCmvService";
import { Router, Request, Response } from "express";
import crypto from "crypto";
import { pool } from "../db/pool";
import {
  configurado,
  desconectar,
  guardarToken,
  status,
  trocarCodigo,
  urlDeAutorizacao,
} from "../services/blingAuth";
import {
  buscarVendas,
  listarPedidos as listarPedidosBling,
  paraTexto,
  pedidoCru,
  criarPedidoVenda,
  ajustarPrecoDoPedido,
  trocarContatoDoPedido,
  removerItemDoPedido,
} from "../services/blingPedidosService";
import {
  puxarContatos,
  sincronizarContatos,
  criarFornecedorBling,
  renomearContatoBling,
  atualizarContatoBling,
} from "../services/blingContatosService";
import {
  rodadaEmAndamento,
  rodarEGuardar,
  ultimaRodadaAutomatica,
  historicoAutomatico,
  ultimoDiaComSucesso,
} from "../services/fabricaSincAutomaticaService";
import { espelharContasDoBling } from "../services/fabricaEspelhoService";
import {
  padronizarCodigos,
  listarProdutos as listarProdutosBling,
  conferirContraSite,
  criarNoErpOqueFalta,
  gravarGtin,
  gravarPreco,
  gravarNome,
  trocarPaiDaVariacao,
  soltarDoPai,
  definirSituacaoProdutos,
  lerCustos,
  gravarCusto,
  criarCustoPelaRelacao,
  criarVariacoes,
  lancarEstoque,
  pedidoPorNumero,
  estoqueDoPedido,
  listarDepositos,
  saldoDoProduto,
  produtoCru,
  recadastrarNoBling,
} from "../services/blingProdutosService";
import { lerBlocosOuro } from "../services/fabricaProdutosService";
import multer from "multer";
import { conferirPlanilhaVendas } from "../services/fabricaVendasPlanilhaService";
import { skusFaltando, clientesFaltando } from "../services/fabricaImportarVendasService";

import {
  listarCaixasBling,
  recategorizarCaixas,
} from "../services/blingContasService";
import {
  conferirContasPagar,
  listarContasBling,
  listarReceberBling,
  baixarContaPagar,
  procurarContatos,
  espiarContas,
  contasDoFornecedor,
  conferirPedidos,
  listarCategoriasBling,
  classificarContasBling,
  criarContaBling,
} from "../services/blingContasService";

export const fabricaBlingRouter = Router();
// Callback fica num router próprio, separado do admin-gated acima — mesmo
// bug encontrado ao vivo no callback da Shopee (routes/shopee.ts): montar
// isso em "/api/fabrica-bling/callback" usando o MESMO fabricaBlingRouter
// (que internamente tem sua própria rota "/callback") exigiria
// "/api/fabrica-bling/callback/callback" pra bater — a URL real que o
// Bling chama nunca dava match nesse mount, caía direto no app.use
// seguinte com requireAuth e voltava "Não autenticado" pro navegador de
// quem estava autorizando (sem cookie de sessão nosso).
export const fabricaBlingCallbackRouter = Router();

// O state liga o retorno do Bling à sessão que começou a autorização. Fica em
// memória de propósito: vale um minuto — o code do Bling expira nesse tempo —
// e guardar em banco algo que morre em 60 segundos não paga o custo.
const estados = new Map<string, number>();

function limparEstados(): void {
  const agora = Date.now();
  for (const [k, t] of estados) if (agora - t > 10 * 60 * 1000) estados.delete(k);
}

function erro(res: Response, err: unknown, padrao: string) {
  console.error("[fabrica-bling]", err);
  res.status(400).json({ error: err instanceof Error ? err.message : padrao });
}

// Conferencia de contas a pagar: so le, dos dois lados. O acerto e decisao do
// Hudson — numero que vira custo nao se corrige sozinho.
fabricaBlingRouter.get("/pedidos/conferir", async (req, res) => {
  const DIA = /^\d{4}-\d{2}-\d{2}$/;
  const de = DIA.test(String(req.query.de ?? "")) ? String(req.query.de) : null;
  const ate = DIA.test(String(req.query.ate ?? "")) ? String(req.query.ate) : null;
  if (!de || !ate) return res.status(400).json({ error: "Informe de e ate (AAAA-MM-DD)." });
  try {
    res.json(await conferirPedidos(de, ate));
  } catch (err) {
    console.error("[bling-pedidos-conferir]", err);
    res.status(400).json({ error: err instanceof Error ? err.message : "Falha ao conferir." });
  }
});

fabricaBlingRouter.get("/contas/por-fornecedor", async (req, res) => {
  const termo = String(req.query.termo ?? "").trim();
  if (termo.length < 3) return res.status(400).json({ error: "Termo curto demais." });
  try {
    res.json(await contasDoFornecedor(termo));
  } catch (err) {
    console.error("[bling-contas-fornecedor]", err);
    res.status(400).json({ error: err instanceof Error ? err.message : "Falha ao buscar." });
  }
});

fabricaBlingRouter.get("/contas/espiar", async (_req, res) => {
  try {
    res.json(await espiarContas());
  } catch (err) {
    console.error("[bling-contas-espiar]", err);
    res.status(400).json({ error: err instanceof Error ? err.message : "Falha ao espiar." });
  }
});

fabricaBlingRouter.get("/contas/categorias", async (_req, res) => {
  try {
    res.json({ categorias: await listarCategoriasBling() });
  } catch (err) {
    console.error("[bling-categorias]", err);
    res.status(400).json({ error: err instanceof Error ? err.message : "Falha ao listar." });
  }
});

// Lancamentos de caixa do periodo, crus. E deles que sai o DRE do Bling.
fabricaBlingRouter.get("/caixas/listar", async (req, res) => {
  const d = (v: unknown) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v ?? "")) ? String(v) : "");
  const de = d(req.query.de);
  const ate = d(req.query.ate);
  if (!de || !ate) return res.status(400).json({ error: "Informe de e ate (aaaa-mm-dd)." });
  try {
    res.json({ lancamentos: await listarCaixasBling(de, ate) });
  } catch (err) {
    console.error("[bling-caixas-listar]", err);
    res.status(400).json({ error: err instanceof Error ? err.message : "Falha ao listar." });
  }
});

// Troca a categoria de lancamentos de caixa. Lista explicita, como nas contas.
fabricaBlingRouter.post("/caixas/classificar", async (req, res) => {
  const bruto = Array.isArray((req.body ?? {}).itens) ? (req.body ?? {}).itens : [];
  const itens = bruto
    .map((i: { id?: unknown; categoriaId?: unknown }) => ({
      id: Number(i?.id),
      categoriaId: Number(i?.categoriaId),
    }))
    .filter(
      (i: { id: number; categoriaId: number }) =>
        Number.isInteger(i.id) && i.id > 0 && Number.isInteger(i.categoriaId) && i.categoriaId > 0
    );
  if (!itens.length) return res.status(400).json({ error: "Informe itens com id e categoriaId." });
  if (itens.length > 200) return res.status(400).json({ error: "No maximo 200 por vez." });
  try {
    const r = await recategorizarCaixas(itens);
    res.json({ total: r.length, ok: r.filter((x) => x.ok).length, falhas: r.filter((x) => !x.ok) });
  } catch (err) {
    console.error("[bling-caixas-classificar]", err);
    res.status(400).json({ error: err instanceof Error ? err.message : "Falha ao classificar." });
  }
});

// Grava categoria em conta a pagar do Bling. Lista explicita, sem "todas":
// escrever no ERP em lote as cegas e o tipo de coisa que nao tem desfazer.
fabricaBlingRouter.post("/contas/classificar", async (req, res) => {
  const bruto = Array.isArray((req.body ?? {}).itens) ? (req.body ?? {}).itens : [];
  const numero = (v: unknown) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : undefined);
  const itens = bruto
    .map(
      (i: {
        blingId?: unknown;
        categoriaId?: unknown;
        contatoId?: unknown;
        valor?: unknown;
        competencia?: unknown;
        vencimento?: unknown;
        numeroDocumento?: unknown;
      }) => ({
        blingId: Number(i?.blingId),
        categoriaId: numero(i?.categoriaId),
        contatoId: numero(i?.contatoId),
        valor: numero(i?.valor),
        competencia: /^\d{4}-\d{2}-\d{2}$/.test(String(i?.competencia ?? ""))
          ? String(i?.competencia)
          : undefined,
        vencimento: /^\d{4}-\d{2}-\d{2}$/.test(String(i?.vencimento ?? ""))
          ? String(i?.vencimento)
          : undefined,
        numeroDocumento:
          typeof i?.numeroDocumento === "string" && i.numeroDocumento.trim()
            ? i.numeroDocumento.trim()
            : undefined,
      })
    )
    // Basta um campo pra mexer. Exigir `categoriaId` sempre obrigava a
    // reenviar a categoria que ja estava certa so pra corrigir um valor — e
    // reenviar categoria e justamente onde se erra por descuido.
    .filter(
      (i: {
        blingId: number;
        categoriaId?: number;
        contatoId?: number;
        valor?: number;
        competencia?: string;
        vencimento?: string;
        numeroDocumento?: string;
      }) =>
        Number.isInteger(i.blingId) &&
        i.blingId > 0 &&
        (i.categoriaId !== undefined ||
          i.contatoId !== undefined ||
          i.valor !== undefined ||
          i.competencia !== undefined ||
          i.vencimento !== undefined ||
          i.numeroDocumento !== undefined)
    );
  if (!itens.length)
    return res
      .status(400)
      .json({ error: "Informe itens com blingId e ao menos categoriaId, contatoId ou valor." });
  if (itens.length > 500) return res.status(400).json({ error: "No maximo 500 por vez." });
  try {
    const r = await classificarContasBling(itens);
    res.json({ total: r.length, ok: r.filter((x) => x.ok).length, falhas: r.filter((x) => !x.ok) });
  } catch (err) {
    console.error("[bling-classificar]", err);
    res.status(400).json({ error: err instanceof Error ? err.message : "Falha ao classificar." });
  }
});

// Cria conta a pagar no Bling. Aceita uma lista porque compra parcelada e
// folha recorrente vem em bloco, e uma chamada por mes desperdicaria o teto
// de 3 requisicoes por segundo.
// Cria fornecedor no Bling. Procura pelo documento antes: contato duplicado
// não se apaga sem perder o histórico preso nele.
fabricaBlingRouter.put("/contatos/:id/nome", async (req, res) => {
  const id = Number(req.params.id);
  const nome = String((req.body ?? {}).nome ?? "");
  try {
    await renomearContatoBling(id, nome);
    res.json({ ok: true, id, nome: nome.trim() });
  } catch (err) {
    erro(res, err, "Falha ao renomear o contato.");
  }
});

// Completa o cadastro de um contato que ja existe. Nasceu pro CPF que o extrato
// do Sicoob mascara: o contato entra sem documento e ganha o numero quando o
// fornecedor manda.
fabricaBlingRouter.put("/contatos/:id", async (req, res) => {
  const id = Number(req.params.id);
  const b = req.body ?? {};
  const texto = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
  try {
    await atualizarContatoBling(id, {
      nome: texto(b.nome),
      documento: texto(b.documento),
      telefone: texto(b.telefone),
      email: texto(b.email),
      ie: texto(b.ie),
      logradouro: texto(b.logradouro),
      numero: texto(b.numero),
      complemento: texto(b.complemento),
      bairro: texto(b.bairro),
      cep: texto(b.cep),
      cidade: texto(b.cidade),
      uf: texto(b.uf),
    });
    res.json({ ok: true, id });
  } catch (err) {
    erro(res, err, "Falha ao atualizar o contato.");
  }
});

fabricaBlingRouter.post("/contatos/criar", async (req, res) => {
  const bruto = Array.isArray((req.body ?? {}).contatos) ? (req.body ?? {}).contatos : [];
  if (!bruto.length) return res.status(400).json({ error: "Informe contatos." });
  if (bruto.length > 30) return res.status(400).json({ error: "No máximo 30 por vez." });
  const feitos: Array<{ nome: string; ok: boolean; id?: number; criado?: boolean; erro?: string }> =
    [];
  for (const c of bruto) {
    const nome = String(c?.nome ?? "");
    try {
      const r = await criarFornecedorBling({
        nome,
        documento: String(c?.documento ?? ""),
        // passa o booleano como veio: `false` explicito importa quando nao ha
        // documento, porque ai e ele que decide entre pessoa fisica e juridica.
        pessoaFisica: typeof c?.pessoaFisica === "boolean" ? c.pessoaFisica : undefined,
        ie: typeof c?.ie === "string" ? c.ie : undefined,
        email: typeof c?.email === "string" ? c.email : undefined,
        telefone: typeof c?.telefone === "string" ? c.telefone : undefined,
        logradouro: typeof c?.logradouro === "string" ? c.logradouro : undefined,
        numero: typeof c?.numero === "string" ? c.numero : undefined,
        bairro: typeof c?.bairro === "string" ? c.bairro : undefined,
        cep: typeof c?.cep === "string" ? c.cep : undefined,
        cidade: typeof c?.cidade === "string" ? c.cidade : undefined,
        uf: typeof c?.uf === "string" ? c.uf : undefined,
      });
      feitos.push({ nome, ok: true, id: r.id, criado: r.criado });
    } catch (err) {
      feitos.push({ nome, ok: false, erro: err instanceof Error ? err.message : "falhou" });
    }
  }
  res.json({ total: feitos.length, ok: feitos.filter((x) => x.ok).length, contatos: feitos });
});

fabricaBlingRouter.post("/contas/criar", async (req, res) => {
  const bruto = Array.isArray((req.body ?? {}).contas) ? (req.body ?? {}).contas : [];
  if (!bruto.length) return res.status(400).json({ error: "Informe contas." });
  if (bruto.length > 60) return res.status(400).json({ error: "No máximo 60 por vez." });
  const criadas: Array<{ ok: boolean; id?: number; erro?: string; vencimento: string }> = [];
  for (const c of bruto) {
    try {
      const r = await criarContaBling({
        contatoId: Number(c?.contatoId),
        categoriaId: Number(c?.categoriaId),
        valor: Number(c?.valor),
        vencimento: String(c?.vencimento ?? ""),
        historico: typeof c?.historico === "string" ? c.historico : undefined,
        numeroDocumento: typeof c?.numeroDocumento === "string" ? c.numeroDocumento : undefined,
      });
      criadas.push({ ok: true, id: r.id, vencimento: String(c?.vencimento ?? "") });
    } catch (err) {
      criadas.push({
        ok: false,
        erro: err instanceof Error ? err.message : "falhou",
        vencimento: String(c?.vencimento ?? ""),
      });
    }
  }
  res.json({ total: criadas.length, ok: criadas.filter((x) => x.ok).length, criadas });
});

// Lista crua das contas a pagar do Bling num periodo. Sem pareamento: serve
// pra perguntar "essa conta existe la?" sem depender de quem casou com quem.
// Da baixa TOTAL numa conta a pagar do Bling. So total — ver o comentario do
// servico: o endpoint irmao, do lado de receber, ignora valor parcial e quita
// o titulo inteiro.
fabricaBlingRouter.post("/contas/:id/baixar", async (req, res) => {
  const id = Number(req.params.id);
  const data = String((req.body ?? {}).data ?? "");
  try {
    res.json({ ok: true, id, ...(await baixarContaPagar(id, data)) });
  } catch (err) {
    erro(res, err, "Falha ao dar baixa na conta.");
  }
});

// O que as lojas ainda devem no ERP, titulo por titulo.
//
// Faltava uma leitura simples disso. A conferencia de fechamento compara uma
// linha por loja contra o previsto do site, o que responde "o total bate?" —
// mas nao responde "o que exatamente continua aberto?". Sao perguntas
// diferentes, e a segunda e a que decide o que dar baixa.
//
// **Quem diz se o titulo esta aberto e a SITUACAO, nao o saldo.** O Bling so
// manda `saldo` as vezes; onde ele falta, `saldo ?? valor` devolve a face do
// titulo e um titulo ja quitado aparece com a divida inteira em aberto. Foi
// assim que, em 27/10/2026, 201 titulos pagos somaram R$ 13 milhoes de falsa
// divida e quase viraram 201 baixas indevidas — so nao viraram porque a trava
// de `baixarContaReceber` conferiu o saldo real antes de gravar.
//
// Entao: `aberto` vem da situacao (1 = em aberto) e `saldo` so e preenchido
// quando o Bling realmente mandou. Quando nao mandou, vem null — nulo e
// honesto, numero inventado nao e.
//
// A rota abre cada titulo um a um, por isso e lenta e nao serve pra tela.
fabricaBlingRouter.get("/contas/receber/listar", async (req, res) => {
  const de = String(req.query.de ?? "");
  const ate = String(req.query.ate ?? "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(de) || !/^\d{4}-\d{2}-\d{2}$/.test(ate)) {
    return res.status(400).json({ error: "Informe de e ate no formato AAAA-MM-DD." });
  }
  try {
    const contas = await listarReceberBling(de, ate);
    const linhas = contas.map((c) => ({
      id: c.id,
      contatoId: c.contato?.id ?? null,
      contato: c.contato?.nome ?? "",
      vencimento: c.vencimento,
      valor: Number(c.valor ?? 0),
      // null quando o Bling nao mandou: nunca cair na face do titulo
      saldo: c.saldo === undefined || c.saldo === null ? null : Number(c.saldo),
      situacao: c.situacao,
      // 1 = em aberto, 3 = PARCIALMENTE recebido — e o 3 tambem e divida viva.
      // Visto em 31/10/2026: uma baixa parcial de R$ 9.500 num titulo de
      // R$ 11.627,11 levou a situacao de 1 para 3, e os R$ 2.127,11 que
      // sobraram sumiam desta rota, que so olhava o 1. Baixa parcial so se faz
      // pela tela do Bling, entao situacao 3 so aparece aqui — nunca sai de uma
      // chamada nossa.
      aberto: Number(c.situacao) === 1 || Number(c.situacao) === 3,
      historico: c.historico ?? "",
      numeroDocumento: c.numeroDocumento ?? "",
    }));
    const abertos = linhas.filter((l) => l.aberto);
    // Parcialmente recebido sem saldo conhecido nao pode entrar pela face: a
    // face e a divida ANTES da baixa, e somar ela devolveria de volta o que ja
    // foi pago. Fica fora da soma e e contado a parte, pra quem le saber que o
    // total e um piso — numero honesto com aviso, nao numero inventado.
    const semSaldo = abertos.filter(
      (l) => Number(l.situacao) === 3 && l.saldo === null
    );
    res.json({
      de,
      ate,
      total: linhas.length,
      abertos: abertos.length,
      // soma so do que esta em aberto, e pelo saldo quando ele existe
      emAberto: Number(
        abertos
          .filter((l) => !semSaldo.includes(l))
          .reduce((s, l) => s + (l.saldo ?? l.valor), 0)
          .toFixed(2)
      ),
      // > 0 significa que `emAberto` esta incompleto, e por quais titulos
      parciaisSemSaldo: semSaldo.map((l) => ({
        id: l.id,
        contato: l.contato,
        valorDeFace: l.valor,
      })),
      linhas,
    });
  } catch (err) {
    console.error("[bling-receber-listar]", err);
    res.status(400).json({ error: err instanceof Error ? err.message : "Falha ao listar." });
  }
});

fabricaBlingRouter.get("/contas/listar", async (req, res) => {
  const de = String(req.query.de ?? "");
  const ate = String(req.query.ate ?? "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(de) || !/^\d{4}-\d{2}-\d{2}$/.test(ate)) {
    return res.status(400).json({ error: "Informe de e ate no formato AAAA-MM-DD." });
  }
  try {
    const contas = await listarContasBling(de, ate);
    res.json({ de, ate, total: contas.length, contas });
  } catch (err) {
    console.error("[bling-listar]", err);
    res.status(400).json({ error: err instanceof Error ? err.message : "Falha ao listar." });
  }
});

// Espelha as contas a pagar do Bling pro site. Nasce em simulacao: sem
// `aplicar: true` o endpoint so devolve o plano e nao escreve nada. E a mesma
// ergonomia de `/pedidos/criar`, e aqui importa mais, porque um espelho que
// erra o pareamento duplica contas a pagar.
fabricaBlingRouter.post("/contas/espelhar", async (req, res) => {
  const de = String(req.body?.de ?? "");
  const ate = String(req.body?.ate ?? "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(de) || !/^\d{4}-\d{2}-\d{2}$/.test(ate)) {
    return res.status(400).json({ error: "Informe de e ate no formato AAAA-MM-DD." });
  }
  try {
    const espelho = await espelharContasDoBling(de, ate, req.body?.aplicar !== true);
    res.json({
      ...espelho,
      resumo: {
        novas: espelho.novas.length,
        adotadas: espelho.adotadas.length,
        divergentes: espelho.divergentes.length,
        paraRevisar: espelho.paraRevisar.length,
        orfasDoSite: espelho.orfasDoSite.length,
      },
    });
  } catch (err) {
    console.error("[bling-espelhar]", err);
    res.status(400).json({ error: err instanceof Error ? err.message : "Falha ao espelhar." });
  }
});

fabricaBlingRouter.get("/contas/conferir", async (req, res) => {
  // Literal, nao `new RegExp("...")`: dentro de string o \d vira só "d", e o
  // padrao virava ^d{4}-d{2}-d{2}$ — que nunca casa com uma data de verdade.
  // Toda data pedida caía no padrao, e a conferencia respondia sobre julho
  // enquanto a tela pedia agosto. Erro que nao da erro: o numero vem, so nao e
  // do periodo que voce pediu.
  const d = (v: unknown, padrao: string) =>
    /^\d{4}-\d{2}-\d{2}$/.test(String(v ?? "")) ? String(v) : padrao;
  const hoje = new Date().toISOString().slice(0, 10);
  try {
    res.json(await conferirContasPagar(d(req.query.de, "2026-07-01"), d(req.query.ate, hoje)));
  } catch (err) {
    console.error("[bling-contas]", err);
    res.status(400).json({
      error: err instanceof Error && err.message ? err.message : "Falha ao conferir as contas.",
    });
  }
});

fabricaBlingRouter.get("/contatos/procurar", async (req, res) => {
  const termo = String(req.query.termo ?? "").trim();
  if (termo.length < 3) return res.status(400).json({ error: "Termo curto demais." });
  try {
    res.json({ contatos: await procurarContatos(termo) });
  } catch (err) {
    console.error("[bling-contatos-procurar]", err);
    res.status(400).json({
      error: err instanceof Error && err.message ? err.message : "Falha ao procurar.",
    });
  }
});

fabricaBlingRouter.get("/status", async (_req, res) => {
  try {
    res.json(await status());
  } catch (err) {
    erro(res, err, "Falha ao consultar o status.");
  }
});

// Devolve a URL em vez de redirecionar: quem chama é a tela por fetch, e um
// 302 numa chamada XHR não abre janela nenhuma.
fabricaBlingRouter.get("/autorizar", (_req, res) => {
  try {
    if (!configurado()) {
      return res.status(400).json({
        error:
          "Falta configurar BLING_CLIENT_ID, BLING_CLIENT_SECRET e BLING_REDIRECT_URI no servidor.",
      });
    }
    limparEstados();
    const state = crypto.randomBytes(16).toString("hex");
    estados.set(state, Date.now());
    res.json({ url: urlDeAutorizacao(state) });
  } catch (err) {
    erro(res, err, "Falha ao montar a autorização.");
  }
});

// O Bling manda o navegador de volta pra cá. Responde HTML, não JSON: quem
// está lendo é uma janela aberta, não um fetch.
fabricaBlingCallbackRouter.get("/", async (req: Request, res: Response) => {
  const code = typeof req.query.code === "string" ? req.query.code : "";
  const state = typeof req.query.state === "string" ? req.query.state : "";
  const pagina = (titulo: string, texto: string) =>
    `<!doctype html><meta charset="utf-8"><title>${titulo}</title>` +
    `<body style="font-family:system-ui;background:#111;color:#eee;padding:40px">` +
    `<h2>${titulo}</h2><p>${texto}</p>` +
    `<p style="opacity:.6">Pode fechar esta janela.</p></body>`;

  if (!code || !estados.has(state)) {
    return res
      .status(400)
      .send(pagina("Autorização não reconhecida", "Comece de novo pela tela de integração."));
  }
  estados.delete(state);
  try {
    await guardarToken(await trocarCodigo(code));
    res.send(pagina("Bling conectado", "A sincronização de vendas já pode ser usada."));
  } catch (err) {
    console.error("[fabrica-bling] callback", err);
    const motivo =
      err instanceof Error ? err.message : "Erro desconhecido ao trocar o código.";
    res
      .status(400)
      .send(
        pagina(
          "Não deu para conectar",
          `<code style="opacity:.85">${motivo.replace(/[<>]/g, "")}</code>` +
            "<br><br>O código do Bling vale um minuto — se demorou, autorize de novo."
        )
      );
  }
});

fabricaBlingRouter.delete("/conexao", async (_req, res) => {
  try {
    await desconectar();
    res.json({ ok: true });
  } catch (err) {
    erro(res, err, "Falha ao desconectar.");
  }
});

// Puxar um mês de vendas leva mais de dez minutos: são uns dois mil pedidos e o
// Bling só deixa passar três chamadas por segundo. Nenhuma requisição HTTP
// sobrevive a isso — o proxy corta antes. Então a sincronização roda solta no
// servidor e a tela pergunta como está indo.
//
// Uma de cada vez, guardada em memória: são dois usuários, o trabalho é do mês
// inteiro e duas sincronizações ao mesmo tempo só dividiriam a cota do Bling
// pela metade.

interface Sincronizacao {
  id: string;
  de: string;
  ate: string;
  estado: "listando" | "puxando" | "pronto" | "erro";
  feitos: number;
  total: number;
  iniciadoEm: number;
  terminadoEm: number | null;
  resultado: Record<string, unknown> | null;
  erro: string | null;
}

let sinc: Sincronizacao | null = null;

// Guarda em banco a cada mudanca de estado.
//
// So a memoria nao servia: todo deploy reinicia o backend e apaga o job, e com
// ele a lista de SKU faltando e de cliente nao reconhecido — que e o aviso que
// decide se a venda entra ou fica de fora. Em 04/09/2026 foram seis deploys num
// dia e o resultado de um sync de R$ 153.285,02 sumiu antes de ser lido.
//
// Falha ao gravar nao derruba a sincronizacao: perder o registro e ruim, perder
// a importacao e pior.
async function guardar(job: Sincronizacao): Promise<void> {
  try {
    await pool.query(
      `INSERT INTO fabrica_sincronizacoes
         (id, de, ate, estado, feitos, total, iniciado_em, terminado_em, resultado, erro)
       VALUES ($1, $2::date, $3::date, $4, $5, $6, to_timestamp($7 / 1000.0),
               CASE WHEN $8::bigint IS NULL THEN NULL ELSE to_timestamp($8 / 1000.0) END,
               $9::jsonb, $10)
       ON CONFLICT (id) DO UPDATE SET
         estado = EXCLUDED.estado, feitos = EXCLUDED.feitos, total = EXCLUDED.total,
         terminado_em = EXCLUDED.terminado_em, resultado = EXCLUDED.resultado,
         erro = EXCLUDED.erro`,
      [
        job.id, job.de, job.ate, job.estado, job.feitos, job.total,
        job.iniciadoEm, job.terminadoEm,
        job.resultado ? JSON.stringify(job.resultado) : null,
        job.erro,
      ]
    );
  } catch (err) {
    console.error("[fabrica-bling] gravar sincronizacao", err);
  }
}

async function rodarSincronizacao(job: Sincronizacao): Promise<void> {
  try {
    const r = await buscarVendas(job.de, job.ate, (feitos, total) => {
      job.estado = "puxando";
      job.feitos = feitos;
      job.total = total;
    });
    const texto = paraTexto(r.itens);
    const conf = await conferirPlanilhaVendas(texto, "BLING");
    job.resultado = {
      pedidos: r.pedidos,
      itensLidos: r.itens.length,
      falhas: r.falhas,
      texto,
      ...conf,
      skusFaltando: skusFaltando(conf.linhas),
      clientesFaltando: clientesFaltando(conf.linhas),
    };
    job.estado = "pronto";
    job.terminadoEm = Date.now();
    await guardar(job);
  } catch (err) {
    console.error("[fabrica-bling] sincronizar", err);
    job.erro = err instanceof Error ? err.message : "Falha ao sincronizar com o Bling.";
    job.estado = "erro";
    job.terminadoEm = Date.now();
    await guardar(job);
  } finally {
    job.terminadoEm = Date.now();
  }
}

// O que a tela precisa saber sem carregar o resultado inteiro junto.
function resumo(j: Sincronizacao) {
  return {
    id: j.id,
    de: j.de,
    ate: j.ate,
    estado: j.estado,
    feitos: j.feitos,
    total: j.total,
    erro: j.erro,
  };
}

fabricaBlingRouter.post("/sincronizar", (req, res) => {
  const b = req.body ?? {};
  const de = typeof b.dataInicial === "string" ? b.dataInicial : "";
  const ate = typeof b.dataFinal === "string" ? b.dataFinal : "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(de) || !/^\d{4}-\d{2}-\d{2}$/.test(ate)) {
    return res.status(400).json({ error: "Informe o período no formato aaaa-mm-dd." });
  }
  if (sinc && (sinc.estado === "listando" || sinc.estado === "puxando")) {
    return res.status(409).json({
      error: `Já tem uma sincronização rodando (${sinc.de} a ${sinc.ate}). Espere terminar.`,
      ...resumo(sinc),
    });
  }
  const job: Sincronizacao = {
    id: crypto.randomBytes(8).toString("hex"),
    de,
    ate,
    estado: "listando",
    feitos: 0,
    total: 0,
    iniciadoEm: Date.now(),
    terminadoEm: null,
    resultado: null,
    erro: null,
  };
  sinc = job;
  void guardar(job);
  // solta de propósito: quem acompanha é o GET abaixo
  void rodarSincronizacao(job);
  res.status(202).json(resumo(job));
});

// Como está indo. Quando termina, vem o resultado inteiro junto — a mesma
// conferência que a importação por arquivo devolve.
fabricaBlingRouter.get("/sincronizacao", async (_req, res) => {
  // A da memoria manda enquanto existe: ela tem o progresso ao vivo. Sem ela,
  // busca a ultima do banco — que e o caso depois de um deploy.
  if (sinc) return res.json({ ...resumo(sinc), resultado: sinc.resultado });
  try {
    const { rows } = await pool.query(
      `SELECT id, to_char(de,'YYYY-MM-DD') AS de, to_char(ate,'YYYY-MM-DD') AS ate,
              estado, feitos, total, erro, resultado,
              to_char(iniciado_em,'YYYY-MM-DD"T"HH24:MI:SSOF') AS "iniciadoEm",
              to_char(terminado_em,'YYYY-MM-DD"T"HH24:MI:SSOF') AS "terminadoEm"
         FROM fabrica_sincronizacoes
        ORDER BY iniciado_em DESC
        LIMIT 1`
    );
    if (!rows[0]) return res.json({ estado: "nenhuma" });
    res.json({ ...rows[0], daMemoria: false });
  } catch (err) {
    erro(res, err, "Falha ao ler a sincronização.");
  }
});

// As ultimas sincronizacoes, pra achar um aviso que passou batido.
fabricaBlingRouter.get("/sincronizacoes", async (_req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT id, to_char(de,'YYYY-MM-DD') AS de, to_char(ate,'YYYY-MM-DD') AS ate,
              estado, feitos, total, erro,
              to_char(iniciado_em,'YYYY-MM-DD"T"HH24:MI:SSOF') AS "iniciadoEm",
              resultado -> 'skusFaltando' AS "skusFaltando",
              resultado -> 'clientesFaltando' AS "clientesFaltando",
              resultado -> 'pedidos' AS pedidos
         FROM fabrica_sincronizacoes
        ORDER BY iniciado_em DESC
        LIMIT 30`
    );
    res.json({ sincronizacoes: rows });
  } catch (err) {
    erro(res, err, "Falha ao listar as sincronizações.");
  }
});

// Espelha o cadastro de cliente daqui no contato do Bling — IE, e-mail,
// telefone e endereço. Casa por CNPJ, que é o que não muda de grafia.
//
// Nasce em simulação: `simular: false` no corpo é o que grava. Escrever no ERP
// mexe em cadastro que emite nota, e ver a lista antes custa uma chamada.
fabricaBlingRouter.post("/contatos/sincronizar", async (req, res) => {
  const b = req.body ?? {};
  const simulacao = b.simular !== false;
  // `criar: true` cadastra no Bling o cliente que não existe lá. Fica de fora
  // por padrão: cliente sem contato costuma ser nome escrito diferente, e
  // cadastrar em cima disso cria a duplicata em vez de resolver.
  const criar = b.criar === true;
  try {
    res.json(await sincronizarContatos(simulacao, criar));
  } catch (err) {
    erro(res, err, "Falha ao sincronizar os contatos do Bling.");
  }
});

// Padroniza o código do produto no Bling pelo código do site.
//
// Nasce em simulação, igual à sincronia de contato: código de produto é o que
// liga a venda ao cadastro, e trocar errado quebra o histórico dos dois lados.
// O contrario do sincronizar: preenche daqui o que o ERP sabe e o cadastro nao.
// So mexe em campo vazio — o que ja tem valor aqui sai na lista como divergente
// e fica pra decisao de quem manda a nota.
// Como foi a ultima rodada automatica. A tela mostra isso pra ninguem descobrir
// tres dias depois que a maquina parou de lancar.
// Devolve um pedido do Bling como ele vem, pra dar pra ver que campos existem
// de verdade em vez de confiar na documentacao. So leitura.
// Aceita o id interno do Bling ou o numero do pedido — que e o que aparece na
// tela dele e o unico que alguem tem na mao. Com numero, precisa da data pra
// achar o id sem varrer o historico inteiro.
fabricaBlingRouter.get("/pedido-cru/:id", async (req, res) => {
  let id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: "Id inválido." });
  }
  const data = typeof req.query.data === "string" ? req.query.data : "";
  try {
    if (/^\d{4}-\d{2}-\d{2}$/.test(data)) {
      const doDia = await listarPedidosBling(data, data);
      const achado = doDia.find((p) => String(p.numero) === String(req.params.id));
      if (!achado) {
        return res.status(404).json({
          error: `Não achei o pedido ${req.params.id} em ${data}.`,
          numeros: doDia.map((p) => p.numero),
        });
      }
      id = achado.id;
    }
    res.json(await pedidoCru(id));
  } catch (err) {
    erro(res, err, "Falha ao ler o pedido no Bling.");
  }
});

// Como anda a sincronização automática.
//
// `ultima` vive em memória e some a cada deploy, então sozinha ela nunca
// provou nada: dizia "nunca rodou" tanto pra quem rodou às 6h quanto pra quem
// passou o dia em branco. O histórico vem do banco, e é dele que sai `atrasada`
// — o aviso que faltava.
fabricaBlingRouter.get("/automatica", async (_req, res) => {
  try {
    const [historico, ultimoSucesso] = await Promise.all([
      historicoAutomatico(14),
      ultimoDiaComSucesso(),
    ]);
    const hoje = new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/Sao_Paulo",
    }).format(new Date());
    const dias =
      ultimoSucesso === null
        ? null
        : Math.round(
            (Date.parse(`${hoje}T00:00:00Z`) - Date.parse(`${ultimoSucesso}T00:00:00Z`)) / 86400000
          );
    res.json({
      rodando: rodadaEmAndamento(),
      ultima: ultimaRodadaAutomatica(),
      historico,
      ultimoSucesso,
      diasSemRodar: dias,
      // nunca rodou, ou o último sucesso não é de hoje
      atrasada: dias === null || dias > 0,
    });
  } catch (err) {
    erro(res, err, "Falha ao ler o histórico da sincronização.");
  }
});

// Dispara a rodada automatica agora, sem esperar a manha seguinte.
fabricaBlingRouter.post("/automatica", async (_req, res) => {
  try {
    res.json(await rodarEGuardar());
  } catch (err) {
    erro(res, err, "Falha na sincronização automática.");
  }
});

fabricaBlingRouter.post("/contatos/puxar", async (req, res) => {
  const b = req.body ?? {};
  try {
    res.json(await puxarContatos(b.simular !== false));
  } catch (err) {
    erro(res, err, "Falha ao puxar os contatos do Bling.");
  }
});

fabricaBlingRouter.post("/produtos/padronizar", async (req, res) => {
  const b = req.body ?? {};
  const pares = Array.isArray(b.pares) ? b.pares : [];
  if (!pares.length) {
    return res.status(400).json({ error: "Mande os pares { de, para } ou { id, para }." });
  }
  if (pares.length > 500) {
    return res.status(400).json({ error: "No máximo 500 códigos por vez." });
  }
  try {
    res.json(await padronizarCodigos(pares, b.simular !== false));
  } catch (err) {
    erro(res, err, "Falha ao padronizar os códigos.");
  }
});

// O catalogo inteiro do ERP, pra conferir contra o site e contra o SKU MASTER.
// Roda solto igual a sincronizacao de vendas: sao ~6 mil produtos a 3 chamadas
// por segundo.
let catalogoBling: {
  estado: "rodando" | "pronto" | "erro";
  lidos: number;
  erro: string | null;
  produtos: unknown[] | null;
} | null = null;

fabricaBlingRouter.post("/produtos/catalogo", (req, res) => {
  if (catalogoBling && catalogoBling.estado === "rodando") {
    return res.status(409).json({ error: "Já tem uma leitura rodando.", ...catalogoBling });
  }
  const job = {
    estado: "rodando" as const,
    lidos: 0,
    erro: null as string | null,
    produtos: null as unknown[] | null,
  };
  catalogoBling = job;
  void (async () => {
    try {
      const b = req.body ?? {};
      const filtros = Array.isArray(b.filtros) ? b.filtros : undefined;
      const lista = await listarProdutosBling((n) => {
        job.lidos = n;
      }, filtros);
      catalogoBling = { estado: "pronto", lidos: lista.length, erro: null, produtos: lista };
    } catch (err) {
      console.error("[fabrica-bling] catalogo", err);
      catalogoBling = {
        estado: "erro",
        lidos: job.lidos,
        erro: err instanceof Error ? err.message : "falha ao ler o catálogo",
        produtos: null,
      };
    }
  })();
  res.status(202).json({ estado: "rodando" });
});

// Le o custo de alguns SKUs no ERP. E do `precoCusto` do cadastro que o Bling
// tira o CMV do DRE — o item do pedido so leva o preco de venda. Sem custo no
// produto, o DRE de la mostra venda sem custo.
fabricaBlingRouter.get("/produtos/custo", async (req, res) => {
  const skus = String(req.query.skus ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 40);
  if (!skus.length) return res.status(400).json({ error: "Informe skus separados por vírgula." });
  try {
    res.json({ produtos: await lerCustos(skus) });
  } catch (err) {
    erro(res, err, "Falha ao ler o custo no ERP.");
  }
});

fabricaBlingRouter.get("/produtos/catalogo", (_req, res) => {
  if (!catalogoBling) return res.json({ estado: "nenhuma" });
  res.json(catalogoBling);
});

// A conferencia do que ja foi lido: ERP contra site, so as divergencias.
fabricaBlingRouter.get("/produtos/conferir", async (_req, res) => {
  if (!catalogoBling || catalogoBling.estado !== "pronto" || !catalogoBling.produtos) {
    return res.status(400).json({
      error: "Leia o catálogo do ERP primeiro (POST /produtos/catalogo).",
    });
  }
  try {
    res.json(await conferirContraSite(catalogoBling.produtos as never[]));
  } catch (err) {
    erro(res, err, "Falha ao conferir o catálogo.");
  }
});

// Cadastra no ERP o que existe no site e nao la. Roda solto: sao milhares de
// produtos a 3 chamadas por segundo.
//
// `simular: true` (o padrao) so lista. `limite` corta a lista — serve pra
// mandar cinco primeiro e conferir no Bling antes de soltar o resto.
let criacaoErp: {
  estado: "rodando" | "pronto" | "erro";
  feitos: number;
  total: number;
  erro: string | null;
  resultado: unknown | null;
} | null = null;

fabricaBlingRouter.post("/produtos/criar-faltantes", (req, res) => {
  if (criacaoErp && criacaoErp.estado === "rodando") {
    return res.status(409).json({ error: "Já tem um cadastro rodando.", ...criacaoErp });
  }
  if (!catalogoBling || catalogoBling.estado !== "pronto" || !catalogoBling.produtos) {
    return res.status(400).json({
      error: "Leia o catálogo do ERP primeiro (POST /produtos/catalogo).",
    });
  }
  const b = req.body ?? {};
  const simulacao = b.simular !== false;
  const limite = Number.isFinite(Number(b.limite)) ? Number(b.limite) : 0;
  // `inativos: true` traz tambem o que esta inativo no site — e eles nascem
  // inativos no Bling, nao ativos
  const inativos = b.inativos === true;
  // lista opcional: cadastra so esses SKUs em vez de tudo que falta
  const skus = Array.isArray(b.skus)
    ? b.skus.map((x: unknown) => String(x ?? "").trim()).filter(Boolean)
    : undefined;
  const job = {
    estado: "rodando" as const,
    feitos: 0,
    total: 0,
    erro: null as string | null,
    resultado: null as unknown,
  };
  criacaoErp = job;
  const produtos = catalogoBling.produtos as never[];
  void (async () => {
    try {
      const r = await criarNoErpOqueFalta(
        produtos,
        simulacao,
        limite,
        inativos,
        (f, t) => {
          job.feitos = f;
          job.total = t;
        },
        skus
      );
      criacaoErp = {
        estado: "pronto", feitos: r.linhas.length, total: r.linhas.length,
        erro: null, resultado: r,
      };
    } catch (err) {
      console.error("[fabrica-bling] criar", err);
      criacaoErp = {
        estado: "erro", feitos: job.feitos, total: job.total,
        erro: err instanceof Error ? err.message : "falha ao cadastrar", resultado: null,
      };
    }
  })();
  res.status(202).json({ estado: "rodando", simulacao });
});

fabricaBlingRouter.get("/produtos/criar-faltantes", (_req, res) => {
  if (!criacaoErp) return res.json({ estado: "nenhuma" });
  res.json(criacaoErp);
});

// Grava o codigo de barras nos produtos do ERP. Roda solto: cada SKU custa tres
// chamadas — procurar, ler e devolver.
let gtinJob: {
  estado: "rodando" | "pronto" | "erro";
  feitos: number;
  total: number;
  erro: string | null;
  resultado: unknown | null;
} | null = null;

let precoJob: { estado: string; feitos: number; total: number; erro: string | null; resultado: unknown } | null =
  null;

fabricaBlingRouter.post("/produtos/preco", (req, res) => {
  if (precoJob && precoJob.estado === "rodando") {
    return res.status(409).json({ error: "Já tem uma gravação de preço rodando.", ...precoJob });
  }
  const b = req.body ?? {};
  const pares = Array.isArray(b.pares)
    ? b.pares
        .map((p: { sku?: unknown; preco?: unknown }) => ({
          sku: String(p.sku ?? "").trim(),
          preco: Number(p.preco),
        }))
        .filter((p: { sku: string; preco: number }) => p.sku && Number.isFinite(p.preco) && p.preco > 0)
    : [];
  if (!pares.length) {
    return res.status(400).json({ error: "Mande os pares { sku, preco }." });
  }
  const simulacao = b.simular !== false;
  const job = {
    estado: "rodando" as const, feitos: 0, total: pares.length,
    erro: null as string | null, resultado: null as unknown,
  };
  precoJob = job;
  void (async () => {
    try {
      const r = await gravarPreco(pares, simulacao, (f, t) => {
        job.feitos = f;
        job.total = t;
      });
      precoJob = { estado: "pronto", feitos: r.linhas.length, total: r.linhas.length,
        erro: null, resultado: r };
    } catch (err) {
      console.error("[fabrica-bling] preco", err);
      precoJob = { estado: "erro", feitos: job.feitos, total: job.total,
        erro: err instanceof Error ? err.message : "falha", resultado: null };
    }
  })();
  res.status(202).json({ estado: "rodando", total: pares.length });
});

fabricaBlingRouter.get("/produtos/preco", (_req, res) => {
  res.json(precoJob ?? { estado: "nenhuma" });
});

// Grava o custo no cadastro do ERP — a fonte do CMV do DRE de la. Custa quatro
// chamadas por SKU (procurar, ler, gravar, reler), entao roda solto como o preco.
let custoJob: { estado: string; feitos: number; total: number; erro: string | null; resultado: unknown } | null =
  null;

// Nome do produto no ERP. Sincrono: a padronizacao de nome anda em punhado,
// nao em carga de mil igual preco e custo.
fabricaBlingRouter.post("/produtos/nome", async (req, res) => {
  const b = req.body ?? {};
  const pares = Array.isArray(b.pares)
    ? b.pares
        .map((p: { sku?: unknown; nome?: unknown; custo?: unknown }) => ({
          sku: String(p.sku ?? "").trim(),
          nome: String(p.nome ?? "").trim(),
          ...(Number.isFinite(Number(p.custo)) ? { custo: Number(p.custo) } : {}),
        }))
        .filter((p: { sku: string; nome: string }) => p.sku && p.nome)
    : [];
  if (!pares.length) return res.status(400).json({ error: "Mande os pares { sku, nome }." });
  if (pares.length > 100) return res.status(400).json({ error: "No máximo 100 por vez." });
  try {
    res.json(await gravarNome(pares, b.simular !== false));
  } catch (err) {
    erro(res, err, "Falha ao gravar o nome.");
  }
});

fabricaBlingRouter.post("/produtos/custo", (req, res) => {
  if (custoJob && custoJob.estado === "rodando") {
    return res.status(409).json({ error: "Já tem uma gravação de custo rodando.", ...custoJob });
  }
  const b = req.body ?? {};
  const pares = Array.isArray(b.pares)
    ? b.pares
        .map((p: { sku?: unknown; custo?: unknown }) => ({
          sku: String(p.sku ?? "").trim(),
          custo: Number(p.custo),
        }))
        // custo zero nao se grava: zero e exatamente o que ja esta la, e
        // mandar zero gastaria quatro chamadas pra nao mudar nada
        .filter((p: { sku: string; custo: number }) => p.sku && Number.isFinite(p.custo) && p.custo > 0)
    : [];
  if (!pares.length) {
    return res.status(400).json({ error: "Mande os pares { sku, custo }." });
  }
  const simulacao = b.simular !== false;
  const job = {
    estado: "rodando" as const, feitos: 0, total: pares.length,
    erro: null as string | null, resultado: null as unknown,
  };
  custoJob = job;
  void (async () => {
    try {
      const r = await gravarCusto(pares, simulacao, (f, t) => {
        job.feitos = f;
        job.total = t;
      });
      custoJob = { estado: "pronto", feitos: r.linhas.length, total: r.linhas.length,
        erro: null, resultado: r };
    } catch (err) {
      console.error("[fabrica-bling] custo", err);
      custoJob = { estado: "erro", feitos: job.feitos, total: job.total,
        erro: err instanceof Error ? err.message : "falha", resultado: null };
    }
  })();
  res.status(202).json({ estado: "rodando", total: pares.length, simulacao });
});

// Diagnostico: o produto inteiro do ERP. Serve pra descobrir onde o Bling
// guarda cada campo — foi assim que se viu que o custo nao esta onde parecia.
// Cria a relacao produto<->fornecedor ja com o custo, um SKU por vez.
//
// Existe porque `produtos/custo` so atualiza relacao que ja existe, e os
// produtos fabricados nao tem nenhuma. Um por vez de proposito: e teste de
// mecanismo, nao carga — a carga so depois de provar que o CMV do DRE le
// este campo, o que exige nota fiscal emitida.
// Solta uma variacao do pai. Um SKU por chamada, igual ao trocar-pai.
fabricaBlingRouter.post("/produtos/soltar-pai", async (req, res) => {
  const b = req.body ?? {};
  const sku = String(b.sku ?? "").trim();
  if (!sku) return res.status(400).json({ error: "Informe o sku." });
  try {
    res.json(await soltarDoPai(sku, b.simular !== false, b.virarSimples === true));
  } catch (err) {
    erro(res, err, "Falha ao soltar a variação do pai.");
  }
});

// Troca o pai de uma variacao. Um SKU por chamada, de proposito: isso mexe na
// arvore do ERP e em 09/10/2026 um engano com pai derrubou 121 cores.
fabricaBlingRouter.post("/produtos/trocar-pai", async (req, res) => {
  const b = req.body ?? {};
  const sku = String(b.sku ?? "").trim();
  const pai = String(b.pai ?? "").trim();
  if (!sku || !pai) return res.status(400).json({ error: "Informe sku e pai." });
  try {
    res.json(await trocarPaiDaVariacao(sku, pai, b.simular !== false, b.anexar === true));
  } catch (err) {
    erro(res, err, "Falha ao trocar o pai da variação.");
  }
});

fabricaBlingRouter.post("/produtos/custo-relacao", async (req, res) => {
  const b = req.body ?? {};
  const sku = typeof b.sku === "string" ? b.sku.trim() : "";
  const custo = Number(b.custo);
  if (!sku) return res.status(400).json({ error: "Informe o sku." });
  if (!Number.isFinite(custo) || custo <= 0) return res.status(400).json({ error: "Custo inválido." });
  const contatoId = Number.isInteger(Number(b.contatoId)) ? Number(b.contatoId) : undefined;
  try {
    res.json(await criarCustoPelaRelacao(sku, custo, b.simular !== false, contatoId));
  } catch (err) {
    erro(res, err, "Falha ao criar a relação de custo.");
  }
});

fabricaBlingRouter.get("/pedidos/por-numero/:numero", async (req, res) => {
  const n = Number(req.params.numero);
  if (!Number.isInteger(n) || n <= 0) return res.status(400).json({ error: "Número inválido." });
  try { res.json(await pedidoPorNumero(n)); }
  catch (err) { erro(res, err, "Falha ao achar o pedido."); }
});

// Corrige o preco unitario de itens de um pedido ja lancado.
//
// `simular: true` e o padrao, como em todo lugar que escreve no Bling: a
// primeira chamada mostra de quanto pra quanto cada linha vai, e so a segunda
// grava. O id aqui e o do Bling, nao o numero do pedido — pegue em
// `/pedidos/por-numero/:numero`.
fabricaBlingRouter.post("/pedidos/:id/precos", async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "Id inválido." });
  const b = req.body ?? {};
  const ajustes = Array.isArray(b.ajustes)
    ? b.ajustes
        .map((a: { codigo?: unknown; valor?: unknown }) => ({
          codigo: String(a.codigo ?? "").trim(),
          valor: Number(a.valor),
        }))
        .filter((a: { codigo: string; valor: number }) => a.codigo && Number.isFinite(a.valor))
    : [];
  if (!ajustes.length) return res.status(400).json({ error: "Mande os ajustes { codigo, valor }." });
  try {
    res.json(await ajustarPrecoDoPedido(id, ajustes, b.simular !== false));
  } catch (err) {
    erro(res, err, "Falha ao ajustar o preço do pedido.");
  }
});

// Troca o cliente de um pedido ja lancado (mesma data, mesmos itens). Nasce em
// simulacao; grava com `simular: false`. O id e o do Bling, nao o numero.
fabricaBlingRouter.post("/pedidos/:id/contato", async (req, res) => {
  const id = Number(req.params.id);
  const contatoId = Number((req.body ?? {}).contatoId);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "Id inválido." });
  if (!Number.isInteger(contatoId) || contatoId <= 0) {
    return res.status(400).json({ error: "Informe o contatoId do Bling." });
  }
  try {
    res.json(await trocarContatoDoPedido(id, contatoId, (req.body ?? {}).simular !== false));
  } catch (err) {
    erro(res, err, "Falha ao trocar o cliente do pedido.");
  }
});

// Lanca ou estorna a saida de estoque de um pedido. E dessa saida que sai o CMV.
// Tira uma quantidade de um item do pedido (venda duplicada). Simula por padrao.
// O id e o do Bling. Estoque a parte: estornar antes, lancar depois.
fabricaBlingRouter.post("/pedidos/:id/remover-item", async (req, res) => {
  const id = Number(req.params.id);
  const b = req.body ?? {};
  try {
    res.json(await removerItemDoPedido(id, String(b.codigo ?? ""), Number(b.quantidade), b.simular !== false));
  } catch (err) { erro(res, err, "Falha ao tirar o item do pedido."); }
});

fabricaBlingRouter.post("/pedidos/:id/estoque", async (req, res) => {
  const id = Number(req.params.id);
  const acao = (req.body ?? {}).acao === "estornar" ? "estornar" : "lancar";
  const dep = Number((req.body ?? {}).depositoId);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "Id inválido." });
  try {
    res.json(await estoqueDoPedido(id, acao, Number.isInteger(dep) && dep > 0 ? dep : undefined));
  } catch (err) { erro(res, err, "Falha ao mexer no estoque do pedido."); }
});

// A carga do CMV: semear custo e lancar o estoque dos pedidos.
//
// Job de modulo porque demora — 4.780 produtos no teto de 3 chamadas por
// segundo do Bling passam de vinte minutos, e o navegador solta a conexao
// antes. Mesmo desenho do job de receita.
let cmvJob: {
  etapa: "semeando" | "lancando";
  estado: "rodando" | "pronto" | "erro";
  feitos: number;
  total: number;
  erro: string | null;
  resultado: unknown;
} | null = null;

fabricaBlingRouter.get("/cmv/job", (_req, res) => {
  res.json(cmvJob ?? { estado: "nenhuma" });
});

// Um balanco de quantidade zero por produto, so pra carimbar o custo. Produto
// sem isso entra no CMV ZERADO e nada avisa.
fabricaBlingRouter.post("/cmv/semear", (req, res) => {
  if (cmvJob && cmvJob.estado === "rodando") {
    return res.status(409).json({ error: "Já tem uma carga rodando.", ...cmvJob });
  }
  const b = req.body ?? {};
  const bruto = Array.isArray(b.pares) ? b.pares : [];
  const pares = bruto
    .map((x: { sku?: unknown; custo?: unknown }) => ({
      sku: String(x?.sku ?? "").trim(),
      custo: Number(x?.custo),
    }))
    .filter((x: { sku: string; custo: number }) => x.sku && Number.isFinite(x.custo));
  if (!pares.length) return res.status(400).json({ error: "Informe pares {sku, custo}." });
  const simular = b.simular !== false;

  const job = {
    etapa: "semeando" as const, estado: "rodando" as const,
    feitos: 0, total: pares.length, erro: null as string | null, resultado: null as unknown,
  };
  cmvJob = job;
  void (async () => {
    try {
      const r = await semearCustos(pares, simular, (f) => { job.feitos = f; });
      cmvJob = { ...job, estado: "pronto", resultado: {
        simulacao: r.simulacao,
        ok: r.linhas.filter((l) => l.ok).length,
        falhas: r.linhas.filter((l) => !l.ok).slice(0, 60),
        totalFalhas: r.linhas.filter((l) => !l.ok).length,
      } };
    } catch (err) {
      cmvJob = { ...job, estado: "erro",
        erro: err instanceof Error ? err.message : "falha ao semear", resultado: null };
    }
  })();
  res.status(202).json({ estado: "rodando", etapa: "semeando", total: pares.length, simular });
});

// A saida com origem. Pula o que ja foi lancado — lancar duas vezes DOBRA o CMV.
fabricaBlingRouter.post("/cmv/pedidos", (req, res) => {
  if (cmvJob && cmvJob.estado === "rodando") {
    return res.status(409).json({ error: "Já tem uma carga rodando.", ...cmvJob });
  }
  const b = req.body ?? {};
  const de = String(b.de ?? "");
  const ate = String(b.ate ?? "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(de) || !/^\d{4}-\d{2}-\d{2}$/.test(ate)) {
    return res.status(400).json({ error: "Informe o período como AAAA-MM-DD." });
  }
  const simular = b.simular !== false;

  const job = {
    etapa: "lancando" as const, estado: "rodando" as const,
    feitos: 0, total: 0, erro: null as string | null, resultado: null as unknown,
  };
  cmvJob = job;
  void (async () => {
    try {
      const r = await lancarPedidos(de, ate, simular, (f, t) => { job.feitos = f; job.total = t; });
      cmvJob = { ...job, estado: "pronto", total: r.total, resultado: {
        simulacao: r.simulacao,
        total: r.total,
        lancados: r.linhas.filter((l) => l.situacao === "lancado").length,
        jaEstavam: r.linhas.filter((l) => l.situacao === "ja estava").length,
        erros: r.linhas.filter((l) => l.situacao === "erro").slice(0, 60),
        totalErros: r.linhas.filter((l) => l.situacao === "erro").length,
      } };
    } catch (err) {
      cmvJob = { ...job, estado: "erro",
        erro: err instanceof Error ? err.message : "falha ao lançar", resultado: null };
    }
  })();
  res.status(202).json({ estado: "rodando", etapa: "lancando", de, ate, simular });
});

// Os pedidos do Bling no periodo, crus. Serve pra saber DE QUEM sao antes de
// lancar estoque em cima deles: o site agrupa por cliente e dia, entao 330
// pedidos no site podem ser mais de mil no Bling, e e preciso ver se todos sao
// das lojas da fabrica.
// Cria um pedido de venda no Bling a partir da lista que a loja mandou.
//
// Nasce em simulacao: `simular: false` no corpo e o que grava. Pedido criado
// errado nao se apaga pela API — sobra pro Hudson na tela, e ainda arrasta o
// CMV junto quando a saida de estoque rodar.
//
// O valor **nao se inventa**: vem da planilha master (coluna VALOR DE CUSTO, o
// preco que a loja paga). Quem monta a lista confere antes de mandar.
fabricaBlingRouter.post("/pedidos/criar", async (req, res) => {
  const b = req.body ?? {};
  const contatoId = Number(b.contatoId);
  const data = String(b.data ?? "");
  const bruto = Array.isArray(b.itens) ? b.itens : [];
  if (!Number.isInteger(contatoId) || contatoId <= 0) {
    return res.status(400).json({ error: "Informe o contato do Bling." });
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(data)) {
    return res.status(400).json({ error: "Informe a data como AAAA-MM-DD." });
  }
  type ItemBruto = {
    codigo: string;
    quantidade: number;
    valor: number;
    descricao?: string;
  };
  const itens: ItemBruto[] = bruto.map((i: Record<string, unknown>) => ({
    codigo: String(i?.codigo ?? "").trim(),
    quantidade: Number(i?.quantidade),
    valor: Number(i?.valor),
    descricao: typeof i?.descricao === "string" ? i.descricao : undefined,
  }));
  if (!itens.length) return res.status(400).json({ error: "Pedido sem itens." });
  const ruim = itens.find(
    (i: ItemBruto) => !i.codigo || !(i.quantidade > 0) || !(i.valor > 0)
  );
  if (ruim) {
    return res
      .status(400)
      .json({ error: `Item invalido: ${ruim.codigo || "(sem codigo)"}.` });
  }
  const total = Number(
    itens.reduce((s: number, i: ItemBruto) => s + i.quantidade * i.valor, 0).toFixed(2)
  );
  if (b.simular !== false) {
    return res.json({ simulacao: true, contatoId, data, itens, total });
  }
  try {
    const r = await criarPedidoVenda({
      contatoId,
      data,
      itens,
      numeroLoja: typeof b.numeroLoja === "string" ? b.numeroLoja : undefined,
      observacoes: typeof b.observacoes === "string" ? b.observacoes : undefined,
    });
    res.json({ simulacao: false, esperado: total, ...r });
  } catch (err) {
    erro(res, err, "Falha ao criar o pedido no Bling.");
  }
});

fabricaBlingRouter.get("/pedidos/listar", async (req, res) => {
  const de = String(req.query.de ?? "");
  const ate = String(req.query.ate ?? "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(de) || !/^\d{4}-\d{2}-\d{2}$/.test(ate)) {
    return res.status(400).json({ error: "Informe o período como AAAA-MM-DD." });
  }
  try {
    const pedidos = await listarPedidosBling(de, ate);
    const porCliente = new Map<string, { cliente: string; pedidos: number; total: number }>();
    for (const p of pedidos) {
      const k = p.cliente || "(sem nome)";
      const a = porCliente.get(k) ?? { cliente: k, pedidos: 0, total: 0 };
      a.pedidos += 1;
      a.total += Number(p.total || 0);
      porCliente.set(k, a);
    }
    const foraDoPeriodo = pedidos.filter((p) => p.data < de || p.data > ate).length;
    res.json({
      de, ate, total: pedidos.length, foraDoPeriodo,
      clientes: [...porCliente.values()].sort((a, b) => b.pedidos - a.pedidos),
    });
  } catch (err) {
    erro(res, err, "Falha ao listar os pedidos.");
  }
});

fabricaBlingRouter.get("/cmv/lancados", async (req, res) => {
  const de = String(req.query.de ?? "");
  const ate = String(req.query.ate ?? "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(de) || !/^\d{4}-\d{2}-\d{2}$/.test(ate)) {
    return res.status(400).json({ error: "Informe o período como AAAA-MM-DD." });
  }
  try { res.json({ pedidos: await pedidosLancados(de, ate) }); }
  catch (err) { erro(res, err, "Falha ao listar o que foi lançado."); }
});

fabricaBlingRouter.post("/cmv/estornar/:id", async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "Id inválido." });
  try { res.json(await estornarPedido(id)); }
  catch (err) { erro(res, err, "Falha ao estornar."); }
});

fabricaBlingRouter.get("/estoque/depositos", async (_req, res) => {
  try { res.json(await listarDepositos()); }
  catch (err) { erro(res, err, "Falha ao listar depósitos."); }
});

fabricaBlingRouter.get("/estoque/saldo/:sku", async (req, res) => {
  try { res.json(await saldoDoProduto(String(req.params.sku))); }
  catch (err) { erro(res, err, "Falha ao ler o saldo."); }
});

// Lanca movimentacao de estoque. E daqui que o DRE tira o CMV — ver o
// comentario de `lancarEstoque`. Nasce em simulacao.
fabricaBlingRouter.post("/estoque/lancar", async (req, res) => {
  const b = req.body ?? {};
  const sku = typeof b.sku === "string" ? b.sku.trim() : "";
  const op = b.operacao === "E" || b.operacao === "S" || b.operacao === "B" ? b.operacao : null;
  const qtd = Number(b.quantidade);
  if (!sku) return res.status(400).json({ error: "Informe o sku." });
  if (!op) return res.status(400).json({ error: "operacao deve ser B, E ou S." });
  if (!Number.isFinite(qtd)) return res.status(400).json({ error: "Quantidade inválida." });
  try {
    res.json(await lancarEstoque({
      sku, operacao: op, quantidade: qtd,
      preco: Number.isFinite(Number(b.preco)) ? Number(b.preco) : undefined,
      custo: Number.isFinite(Number(b.custo)) ? Number(b.custo) : undefined,
      depositoId: Number.isInteger(Number(b.depositoId)) ? Number(b.depositoId) : undefined,
      observacoes: typeof b.observacoes === "string" ? b.observacoes : undefined,
      simulacao: b.simular !== false,
    }));
  } catch (err) { erro(res, err, "Falha ao lançar estoque."); }
});

fabricaBlingRouter.get("/produtos/cru/:sku", async (req, res) => {
  try {
    res.json(await produtoCru(String(req.params.sku)));
  } catch (err) {
    erro(res, err, "Falha ao ler o produto no ERP.");
  }
});

fabricaBlingRouter.get("/produtos/custo-job", (_req, res) => {
  res.json(custoJob ?? { estado: "nenhuma" });
});

fabricaBlingRouter.post("/produtos/gtin", (req, res) => {
  if (gtinJob && gtinJob.estado === "rodando") {
    return res.status(409).json({ error: "Já tem uma gravação rodando.", ...gtinJob });
  }
  const b = req.body ?? {};
  const pares = Array.isArray(b.pares)
    ? b.pares
        .map((p: { sku?: unknown; gtin?: unknown }) => ({
          sku: String(p.sku ?? "").trim(),
          gtin: String(p.gtin ?? "").replace(/\D/g, ""),
        }))
        .filter((p: { sku: string; gtin: string }) => p.sku && p.gtin.length >= 8)
    : [];
  if (!pares.length) {
    return res.status(400).json({ error: "Mande os pares { sku, gtin }." });
  }
  const simulacao = b.simular !== false;
  const job = {
    estado: "rodando" as const, feitos: 0, total: pares.length,
    erro: null as string | null, resultado: null as unknown,
  };
  gtinJob = job;
  void (async () => {
    try {
      const r = await gravarGtin(pares, simulacao, (f, t) => {
        job.feitos = f;
        job.total = t;
      });
      gtinJob = { estado: "pronto", feitos: r.linhas.length, total: r.linhas.length,
        erro: null, resultado: r };
    } catch (err) {
      console.error("[fabrica-bling] gtin", err);
      gtinJob = { estado: "erro", feitos: job.feitos, total: job.total,
        erro: err instanceof Error ? err.message : "falha", resultado: null };
    }
  })();
  res.status(202).json({ estado: "rodando", total: pares.length, simulacao });
});

fabricaBlingRouter.get("/produtos/gtin", (_req, res) => {
  if (!gtinJob) return res.json({ estado: "nenhuma" });
  res.json(gtinJob);
});

// Inativa produto no ERP. Inativa, nunca exclui.
let inativarJob: {
  estado: "rodando" | "pronto" | "erro";
  feitos: number;
  total: number;
  erro: string | null;
  resultado: unknown | null;
} | null = null;

fabricaBlingRouter.post("/produtos/inativar", (req, res) => {
  if (inativarJob && inativarJob.estado === "rodando") {
    return res.status(409).json({ error: "Já tem uma inativação rodando.", ...inativarJob });
  }
  const b = req.body ?? {};
  const skus = Array.isArray(b.skus)
    ? b.skus.map((x: unknown) => String(x ?? "").trim()).filter(Boolean)
    : [];
  if (!skus.length) return res.status(400).json({ error: "Mande a lista de skus." });
  // "A" reativa. Cor nova aparece na venda antes de existir no cadastro, e o
  // codigo que foi inativado por nao ter par precisa de caminho de volta.
  const situacao: "A" | "I" = b.situacao === "A" ? "A" : "I";
  const simulacao = b.simular !== false;
  const job = {
    estado: "rodando" as const, feitos: 0, total: skus.length,
    erro: null as string | null, resultado: null as unknown,
  };
  inativarJob = job;
  void (async () => {
    try {
      const r = await definirSituacaoProdutos(skus, situacao, simulacao, (f, t) => {
        job.feitos = f;
        job.total = t;
      });
      inativarJob = { estado: "pronto", feitos: r.linhas.length, total: r.linhas.length,
        erro: null, resultado: r };
    } catch (err) {
      console.error("[fabrica-bling] inativar", err);
      inativarJob = { estado: "erro", feitos: job.feitos, total: job.total,
        erro: err instanceof Error ? err.message : "falha", resultado: null };
    }
  })();
  res.status(202).json({ estado: "rodando", total: skus.length, simulacao });
});

fabricaBlingRouter.get("/produtos/inativar", (_req, res) => {
  if (!inativarJob) return res.json({ estado: "nenhuma" });
  res.json(inativarJob);
});

// Cria variacoes de cor sob um produto pai no ERP. Existe porque
// `criar-faltantes` so sabe fazer produto simples, e familia+cor da fabrica
// (TELHAFLEX-30KG-50M, RESIFLEX-30KG-50M) precisa nascer como variacao: quem
// vende e a filha, o pai so agrupa. O custo entra depois, por
// `produtos/custo-relacao` — criar e custear na mesma chamada esconderia qual
// dos dois falhou.
fabricaBlingRouter.post("/produtos/variacoes", async (req, res) => {
  const b = req.body ?? {};
  const pai = String(b.pai ?? "").trim();
  const cores = Array.isArray(b.cores) ? b.cores : [];
  if (!pai) return res.status(400).json({ error: "Informe o código do produto pai." });
  if (!cores.length) return res.status(400).json({ error: "Informe as cores." });
  const lista = cores
    .map((c: Record<string, unknown>) => ({
      cor: String(c.cor ?? "").trim(),
      codigo: String(c.codigo ?? "").trim(),
      preco: Number(c.preco) || 0,
    }))
    .filter((c: { cor: string; codigo: string }) => c.cor && c.codigo);
  if (!lista.length) return res.status(400).json({ error: "Nenhuma cor válida." });
  try {
    const nomePai = b.nomePai ? String(b.nomePai) : undefined;
    res.json(await criarVariacoes(pai, lista, b.simular !== false, nomePai));
  } catch (err) {
    erro(res, err, "Falha ao criar as variações no ERP.");
  }
});

// Recadastro do ERP pela planilha ouro: o bloco vira pai, as linhas dele viram
// variações. `abas` roda só as abas pedidas, que é como dá pra testar um bloco
// antes de soltar os 5.742. Roda em segundo plano porque são horas de chamada.
const uploadBling = multer({ storage: multer.memoryStorage(), limits: { fileSize: 30 * 1024 * 1024 } });

let recadBling: {
  estado: "rodando" | "pronto" | "erro";
  feitos: number;
  total: number;
  erro: string | null;
  resultado: unknown;
} | null = null;

fabricaBlingRouter.post(
  "/produtos/recadastrar",
  uploadBling.single("arquivo"),
  async (req, res) => {
    if (recadBling?.estado === "rodando") {
      return res.status(409).json({ error: "Já tem um recadastro rodando.", ...recadBling });
    }
    const arquivo = (req as Request & { file?: { buffer: Buffer } }).file;
    if (!arquivo) return res.status(400).json({ error: "Mande a planilha no campo 'arquivo'." });
    const simulacao = String(req.body?.simular ?? "") !== "false";
    // O custo so cabe numa relacao produto<->fornecedor, e criar uma exige um
    // contato de verdade. O Hudson escolheu o REVCOLLOR pra todos: "depois eu
    // ajusto".
    const fornecedorId = Number(req.body?.fornecedor ?? 0) || 0;
    const abas = String(req.body?.abas ?? "")
      .split(",")
      .map((x) => x.trim().toUpperCase())
      .filter(Boolean);
    try {
      let blocos = await lerBlocosOuro(arquivo.buffer);
      if (abas.length) blocos = blocos.filter((b) => abas.includes(b.aba.trim().toUpperCase()));
      if (!blocos.length) return res.status(400).json({ error: "Nenhum bloco pra cadastrar." });

      const job = { estado: "rodando" as const, feitos: 0, total: blocos.length, erro: null as string | null, resultado: null as unknown };
      recadBling = job;
      void (async () => {
        try {
          const r = await recadastrarNoBling(blocos, simulacao, fornecedorId, (f, t) => {
            job.feitos = f;
            job.total = t;
          });
          recadBling = { estado: "pronto", feitos: r.blocos, total: r.blocos, erro: null, resultado: r };
        } catch (err) {
          console.error("[fabrica-bling] recadastrar", err);
          recadBling = {
            estado: "erro", feitos: job.feitos, total: job.total,
            erro: err instanceof Error ? err.message : "falha no recadastro", resultado: null,
          };
        }
      })();
      res.status(202).json({ estado: "rodando", simulacao, blocos: blocos.length });
    } catch (err) {
      erro(res, err, "Falha ao ler a planilha pro recadastro do ERP.");
    }
  }
);

fabricaBlingRouter.get("/produtos/recadastrar", (_req, res) => {
  if (!recadBling) return res.json({ estado: "nenhuma" });
  res.json(recadBling);
});
