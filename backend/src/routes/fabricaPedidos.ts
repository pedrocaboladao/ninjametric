import multer from "multer";
import { planilhaParaTexto } from "../services/fabricaPlanilhaArquivoService";
import { Router, Request, Response } from "express";
import { conferirVendasMl } from "../services/fabricaVendasMlService";
import { idadeDoSaldo } from "../services/fabricaIdadeService";
import {
  conferirContasReceber,
  criarContaReceber,
  listarReceberBling,
  atualizarContaReceber,
  baixarContaReceber,
  lerContaReceberCru,
} from "../services/blingContasService";
import { contatoIdPorDocumento } from "../services/blingContatosService";
import { listarClientes } from "../services/fabricaClientesService";
import { conferirPlanilhaVendas } from "../services/fabricaVendasPlanilhaService";
import {
  listarApelidos,
  criarApelido,
  excluirApelido,
} from "../services/fabricaClienteApelidosService";
import {
  listarApelidosSku,
  criarApelidoSku,
  excluirApelidoSku,
} from "../services/fabricaProdutoApelidosService";
import {
  importarPlanilhaVendas,
  moverVendaImportada,
  removerVendaImportada,
  skusFaltando,
  clientesFaltando,
} from "../services/fabricaImportarVendasService";
import {
  listarPedidos,
  obterPedido,
  criarPedido,
  atualizarPedido,
  definirStatus,
  excluirPedido,
  statusValido,
  type PedidoEntrada,
  type ItemEntrada,
  type StatusPedido,
  contarPedidos,
  preencherCustoFaltante,
  refazerPeriodo,
} from "../services/fabricaPedidosService";
import {
  listarContaCorrente,
  extratoDoCliente,
  contarPagamentos,
  excluirFechamento,
  gravarFechamento,
  listarFechamentos,
  listarPagamentos,
  montarFechamento,
  proximoPeriodo,
  registrarPagamento,
  excluirPagamento,
  marcarAntecipacao,
  alocarPorAntiguidade,
  vendasPorClienteNoPeriodo,
} from "../services/fabricaPagamentosService";
import {
  listarDevolucoes,
  registrarDevolucao,
  marcarNotaCancelada,
  excluirDevolucao,
  notasPendentes,
  CONDICOES,
  registrarRessarcimento,
  definirCredito,
  consolidadoRessarcimento,
  STATUS_RESSARCIMENTO,
  type CondicaoDevolucao,
  type StatusRessarcimento,
} from "../services/fabricaDevolucoesService";

export const fabricaPedidosRouter = Router();

function erro(res: Response, err: unknown, padrao: string) {
  console.error("[fabrica-pedidos]", err);
  res.status(400).json({ error: err instanceof Error && err.message ? err.message : padrao });
}

function lerEntrada(req: Request): PedidoEntrada | string {
  const b = req.body ?? {};
  const clienteId = Number(b.clienteId);
  if (!Number.isInteger(clienteId) || clienteId <= 0) return "Escolha o cliente.";
  if (!Array.isArray(b.itens) || !b.itens.length) return "O pedido precisa de pelo menos um item.";

  const itens: ItemEntrada[] = [];
  for (const bruto of b.itens) {
    const produtoId = Number(bruto?.produtoId);
    if (!Number.isInteger(produtoId) || produtoId <= 0) return "Item sem produto.";
    const quantidade = Number(bruto?.quantidade);
    if (!Number.isFinite(quantidade) || quantidade <= 0) return "Quantidade deve ser maior que zero.";
    // preço vazio significa "usa o do cadastro", não "de graça"
    const bruto_preco = bruto?.precoUnitario;
    const precoUnitario =
      bruto_preco === null || bruto_preco === undefined || bruto_preco === ""
        ? null
        : Number(bruto_preco);
    if (precoUnitario !== null && (!Number.isFinite(precoUnitario) || precoUnitario < 0)) {
      return "Preço unitário inválido.";
    }
    itens.push({ produtoId, quantidade, precoUnitario });
  }

  const status: StatusPedido = statusValido(b.status) ? b.status : "ABERTO";
  return {
    clienteId,
    data: typeof b.data === "string" && b.data ? b.data : null,
    status,
    observacao: typeof b.observacao === "string" && b.observacao.trim() ? b.observacao.trim() : null,
    itens,
  };
}

fabricaPedidosRouter.get("/", async (req, res) => {
  const clienteId = Number(req.query.clienteId);
  const status = req.query.status;
  const limite = Number(req.query.limite);
  const filtro = {
    clienteId: Number.isInteger(clienteId) && clienteId > 0 ? clienteId : undefined,
    status: statusValido(status) ? status : undefined,
    de: typeof req.query.de === "string" && req.query.de ? req.query.de : undefined,
    ate: typeof req.query.ate === "string" && req.query.ate ? req.query.ate : undefined,
    limite: Number.isInteger(limite) && limite > 0 ? limite : undefined,
  };
  try {
    // o total vem junto pra tela poder dizer "mostrando 200 de 334" em vez de
    // deixar quem conta na tela achar que sumiu pedido
    const [pedidos, total] = await Promise.all([listarPedidos(filtro), contarPedidos(filtro)]);
    res.json({ pedidos, total });
  } catch (err) {
    erro(res, err, "Falha ao carregar pedidos.");
  }
});

// Conta corrente e pagamentos vivem aqui porque sao a mesma tela e a mesma
// pessoa: quem lanca o pedido e quem fecha na terca e recebe o PIX.
// Idade do saldo: ha quanto tempo cada loja esta devendo. Fica antes de
// "/conta-corrente/:clienteId" nao por acaso — uma rota com parametro casaria
// com "idade-do-saldo" e devolveria "id invalido".
fabricaPedidosRouter.get("/idade-do-saldo", async (_req, res) => {
  try {
    res.json(await idadeDoSaldo());
  } catch (err) {
    erro(res, err, "Falha ao calcular a idade do saldo.");
  }
});

// Abate do mais velho pro mais novo. Calculado, nunca gravado — o total sai da
// conta corrente e por isso nao tem como divergir dela.
fabricaPedidosRouter.get("/alocacao/:paganteId", async (req, res) => {
  const id = Number(req.params.paganteId);
  if (!Number.isInteger(id)) return res.status(400).json({ error: "Id invalido." });
  try {
    res.json(await alocarPorAntiguidade(id));
  } catch (err) {
    erro(res, err, "Falha ao montar o abatimento.");
  }
});

fabricaPedidosRouter.get("/conta-corrente", async (_req, res) => {
  try {
    res.json({ contas: await listarContaCorrente() });
  } catch (err) {
    erro(res, err, "Falha ao carregar a conta corrente.");
  }
});

fabricaPedidosRouter.get("/conta-corrente/:clienteId", async (req, res) => {
  const clienteId = Number(req.params.clienteId);
  if (!Number.isInteger(clienteId)) return res.status(400).json({ error: "Id invalido." });
  try {
    res.json({ extrato: await extratoDoCliente(clienteId) });
  } catch (err) {
    erro(res, err, "Falha ao carregar o extrato.");
  }
});

// O fechamento do ciclo: proposto, gravado e listado.
//
// Vem antes do "/:id" — mesma armadilha de sempre.
fabricaPedidosRouter.get("/fechamentos", async (_req, res) => {
  try {
    const [historico, periodo] = await Promise.all([listarFechamentos(), proximoPeriodo()]);
    res.json({ fechamentos: historico, proximo: periodo });
  } catch (err) {
    erro(res, err, "Falha ao carregar os fechamentos.");
  }
});

// Lanca a VENDA do mes como titulo a receber no Bling, um por loja.
//
// E o unico jeito honesto de a receita aparecer no DRE do Bling: ele nao olha
// pedido — nem em aberto nem atendido, testado em 23/09/2026 — e so conta
// receita de nota fiscal ou de titulo a receber com categoria de grupo Receita.
//
// O titulo do fechamento NAO serve pra isso: ele e o saldo a cobrar, que
// carrega compra de meses anteriores. Usa-lo como receita contaria a mesma
// venda duas vezes.
//
// Nasce em simulacao: so grava com `simular: false`.
// Job de modulo: o lote leva minutos por causa do limite do contas a receber,
// e o navegador solta a conexao antes do fim. Quando isso aconteceu em
// 23/09/2026, os 23 titulos nasceram e os ids se perderam — sem eles nao dava
// pra dar baixa, e a cobranca ficou dobrada ate serem excluidos a mao.
let receitaJob: {
  estado: "rodando" | "pronto" | "erro";
  feitos: number;
  total: number;
  erro: string | null;
  resultado: unknown;
} | null = null;

fabricaPedidosRouter.get("/titulos/receita-job", (_req, res) => {
  res.json(receitaJob ?? { estado: "nenhuma" });
});

fabricaPedidosRouter.post("/titulos/receita", (req, res) => {
  if (receitaJob && receitaJob.estado === "rodando") {
    return res.status(409).json({ error: "Já tem um lançamento de receita rodando.", ...receitaJob });
  }
  const b = req.body ?? {};
  const de = String(b.de ?? "");
  const ate = String(b.ate ?? "");
  const categoriaId = Number(b.categoriaId);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(de) || !/^\d{4}-\d{2}-\d{2}$/.test(ate)) {
    return res.status(400).json({ error: "Informe o período como AAAA-MM-DD." });
  }
  if (!Number.isInteger(categoriaId) || categoriaId <= 0) {
    return res.status(400).json({ error: "Informe a categoria de receita do Bling." });
  }
  const simular = b.simular !== false;
  // Baixar junto e o que mantem a cobranca limpa: o titulo cumpre o papel no
  // DRE e some do "a receber". A baixa pela API registra recebimento de R$ 0,00
  // e nao movimenta caixa — pela tela ela lancaria dinheiro que nao entrou.
  const baixar = b.baixar === true;

  const job = {
    estado: "rodando" as const, feitos: 0, total: 0,
    erro: null as string | null, resultado: null as unknown,
  };
  receitaJob = job;

  void (async () => {
    try {
      const vendas = await vendasPorClienteNoPeriodo(de, ate);
      const comId = await comContato(
        vendas.map((v) => ({
          clienteId: v.clienteId,
          clienteNome: v.clienteNome,
          previsto: v.total,
          emAberto: 0,
        }))
      );
      job.total = comId.length;

      const respirar = (ms: number) => new Promise((r) => setTimeout(r, ms));
      const limitou = (e: unknown) => {
        const t = e instanceof Error ? e.message : String(e);
        return t.includes("time_limit") || t.includes("Aguarde alguns instantes");
      };
      const marca = `RECEITA ${de} a ${ate}`;
      const linhas: Array<{
        loja: string; valor: number; ok: boolean;
        id?: number; baixado?: boolean; erro?: string;
      }> = [];

      for (const v of comId) {
        const valor = Number(v.previsto.toFixed(2));
        job.feitos = linhas.length;
        if (!v.contatoId) {
          linhas.push({ loja: v.clienteNome, valor, ok: false, erro: "sem contato no Bling" });
          continue;
        }
        if (simular) {
          linhas.push({ loja: v.clienteNome, valor, ok: true });
          continue;
        }
        let criado: { id: number } | null = null;
        let ultimo: unknown;
        for (const espera of [0, 15000, 30000, 60000]) {
          if (espera) await respirar(espera);
          try {
            criado = await criarContaReceber({
              contatoId: v.contatoId,
              valor,
              vencimento: ate,
              historico: `${marca} - ${v.clienteNome}`,
              categoriaId,
            });
            break;
          } catch (err) {
            ultimo = err;
            if (!limitou(err)) break;
          }
        }
        if (!criado) {
          linhas.push({
            loja: v.clienteNome, valor, ok: false,
            erro: ultimo instanceof Error ? ultimo.message : "falhou",
          });
          continue;
        }
        let baixado = false;
        let erroBaixa: string | undefined;
        if (baixar) {
          try {
            await baixarContaReceber(criado.id, valor, ate);
            baixado = true;
          } catch (err) {
            erroBaixa = err instanceof Error ? err.message : "falha na baixa";
          }
        }
        linhas.push({
          loja: v.clienteNome, valor, ok: true, id: criado.id,
          baixado, erro: erroBaixa,
        });
      }

      receitaJob = {
        estado: "pronto", feitos: linhas.length, total: linhas.length, erro: null,
        resultado: {
          de, ate, simular, baixar, categoriaId,
          criados: linhas.filter((l) => l.ok).length,
          baixados: linhas.filter((l) => l.baixado).length,
          total: linhas.filter((l) => l.ok).reduce((s, l) => s + l.valor, 0),
          linhas,
        },
      };
    } catch (err) {
      console.error("[fabrica-pedidos] receita", err);
      receitaJob = {
        estado: "erro", feitos: job.feitos, total: job.total,
        erro: err instanceof Error ? err.message : "falha", resultado: null,
      };
    }
  })();

  res.status(202).json({ estado: "rodando", simular, baixar });
});

// Lanca a receita de UMA loja, no mesmo formato do lote.
//
// Existe porque o lote nao sabe pular quem ja tem titulo: `listarReceberBling`
// nao alcanca os titulos recem-criados (a paginacao esbarra no contas a receber
// da Fabrica Loja), entao rodar `titulos/receita` de novo num mes ja lancado
// duplicaria as outras 22 lojas. Foi assim que Lux Collor e Carlos Vinicius
// nasceram em duplicata em 23/09/2026.
//
// O caso que pede isto e a loja que ficou de fora por nao ter contato no ERP e
// so depois ganhou o documento — Maiky Mendes e Ricardo Gomes Tavares, cujo CPF
// entrou no site em 23/09/2026. Sem esta rota, a unica saida seria criar pela
// tela do Bling, e a baixa pela tela lanca dinheiro que nao entrou no banco.
//
// O valor nao se digita: sai de `vendasPorClienteNoPeriodo`, a mesma fonte da
// receita do DRE do site. Numero batido a mao aqui viraria divergencia silenciosa.
fabricaPedidosRouter.post("/titulos/receita-uma", async (req, res) => {
  const b = req.body ?? {};
  const de = String(b.de ?? "");
  const ate = String(b.ate ?? "");
  const clienteId = Number(b.clienteId);
  const categoriaId = Number(b.categoriaId);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(de) || !/^\d{4}-\d{2}-\d{2}$/.test(ate)) {
    return res.status(400).json({ error: "Informe o período como AAAA-MM-DD." });
  }
  if (!Number.isInteger(clienteId) || clienteId <= 0) {
    return res.status(400).json({ error: "Informe a loja." });
  }
  if (!Number.isInteger(categoriaId) || categoriaId <= 0) {
    return res.status(400).json({ error: "Informe a categoria de receita do Bling." });
  }
  const simular = b.simular !== false;
  const baixar = b.baixar === true;

  try {
    const vendas = await vendasPorClienteNoPeriodo(de, ate);
    const venda = vendas.find((v) => v.clienteId === clienteId);
    if (!venda) {
      return res.status(404).json({ error: "Esta loja não tem venda no período." });
    }
    const [linha] = await comContato([
      {
        clienteId: venda.clienteId,
        clienteNome: venda.clienteNome,
        previsto: venda.total,
        emAberto: 0,
      },
    ]);
    const valor = Number(venda.total.toFixed(2));
    if (!linha.contatoId) {
      return res.status(400).json({
        error: `${venda.clienteNome} não tem contato no Bling — falta o documento.`,
      });
    }
    if (simular) {
      return res.json({ simulado: true, loja: venda.clienteNome, valor, contatoId: linha.contatoId });
    }

    const criado = await criarContaReceber({
      contatoId: linha.contatoId,
      valor,
      vencimento: ate,
      historico: `RECEITA ${de} a ${ate} - ${venda.clienteNome}`,
      categoriaId,
    });
    // A baixa e obrigatoria, nao opcional: sem ela o "a receber" do Bling soma a
    // cobranca com a receita e a tela de cobranca mostra o dobro. Pela API ela
    // registra R$ 0,00 e nao movimenta caixa — conferido em 23/09/2026.
    let baixado = false;
    let erroBaixa: string | undefined;
    if (baixar) {
      try {
        await baixarContaReceber(criado.id, valor, ate);
        baixado = true;
      } catch (err) {
        erroBaixa = err instanceof Error ? err.message : "falha na baixa";
      }
    }
    res.json({ loja: venda.clienteNome, valor, id: criado.id, baixado, erro: erroBaixa });
  } catch (err) {
    erro(res, err, "Falha ao lançar a receita da loja.");
  }
});

// Sem gravar: mostra como o ciclo ficaria, pra conferir antes de congelar.
fabricaPedidosRouter.get("/fechamentos/previa", async (req, res) => {
  const de = String(req.query.de ?? "");
  const ate = String(req.query.ate ?? "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(de) || !/^\d{4}-\d{2}-\d{2}$/.test(ate)) {
    return res.status(400).json({ error: "Informe o período como AAAA-MM-DD." });
  }
  try {
    res.json(await montarFechamento(de, ate));
  } catch (err) {
    erro(res, err, "Falha ao montar o fechamento.");
  }
});

// Baixa um titulo a receber, um so, com o valor que se manda.
//
// Existe pra testar o comportamento do Bling num titulo pequeno antes de
// aplicar nos grandes — foi o que faltou em 04/09/2026, quando a primeira
// tentativa de baixa quitou R$ 1.597.464,97 de sete titulos de uma vez.
fabricaPedidosRouter.post("/titulos/:blingId/baixar", async (req, res) => {
  const blingId = Number(req.params.blingId);
  const valor = Number((req.body ?? {}).valor);
  const data = String((req.body ?? {}).data ?? "");
  if (!Number.isInteger(blingId) || blingId <= 0)
    return res.status(400).json({ error: "Id do título inválido." });
  try {
    res.json(await baixarContaReceber(blingId, valor, data));
  } catch (err) {
    erro(res, err, "Falha ao baixar o título.");
  }
});

// Corrige o VALOR de um titulo a receber, um so.
//
// Existe porque a unica forma de mexer no valor era o `espelhar-bling`, e ele
// reescreve o titulo inteiro com o previsto do fechamento — que inclui divida
// carregada e credito em conta. Em 29/10/2026 a previa desse espelho queria
// levar o titulo da Hangar de R$ 171.221,87 para R$ 886.600,44 e o da Catedral
// para um valor negativo. Pra ajustar centavos de uma correcao de preco isso
// nao serve.
//
// `atualizarContaReceber` ja manda so os campos documentados e confere lendo
// de volta; aqui so falta a porta.
// Le um titulo a receber do Bling cru, com as baixas (borderos). So leitura.
fabricaPedidosRouter.get("/titulos/:blingId/cru", async (req, res) => {
  const blingId = Number(req.params.blingId);
  if (!Number.isInteger(blingId) || blingId <= 0)
    return res.status(400).json({ error: "Id do título inválido." });
  try {
    res.json(await lerContaReceberCru(blingId));
  } catch (err) {
    erro(res, err, "Falha ao ler o título.");
  }
});

// Cria UM titulo a receber avulso, com o valor que se manda.
//
// Existe pro acerto de 14/12/2026: as vendas da Catedral Ferramentas estavam
// nos titulos diarios da Catedral Impermeabilizantes e precisavam de titulo
// proprio, um por dia, com o mesmo valor que saiu do titulo da Imper. O
// `receita-uma` nao serve: ele soma as vendas do periodo inteiro da loja.
// Nasce em simulacao; grava com `simular:false`. A categoria, quando vem, e
// conferida lendo de volta (`criarContaReceber`).
fabricaPedidosRouter.post("/titulos/avulso", async (req, res) => {
  const b = req.body ?? {};
  const contatoId = Number(b.contatoId);
  const valor = Number(b.valor);
  const vencimento = String(b.vencimento ?? "");
  const historico = typeof b.historico === "string" ? b.historico.trim() : "";
  const categoriaId = Number(b.categoriaId ?? 0);
  if (!Number.isInteger(contatoId) || contatoId <= 0)
    return res.status(400).json({ error: "Informe o contato do Bling." });
  if (!Number.isFinite(valor) || valor <= 0) return res.status(400).json({ error: "Valor inválido." });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(vencimento))
    return res.status(400).json({ error: "Vencimento como AAAA-MM-DD." });
  if (!historico) return res.status(400).json({ error: "Informe o histórico." });
  const dados = {
    contatoId,
    valor: Number(valor.toFixed(2)),
    vencimento,
    historico,
    categoriaId: Number.isInteger(categoriaId) && categoriaId > 0 ? categoriaId : undefined,
  };
  if (b.simular !== false) return res.json({ simulado: true, ...dados });
  try {
    const criado = await criarContaReceber(dados);
    res.json({ simulado: false, id: criado.id, ...dados });
  } catch (err) {
    erro(res, err, "Falha ao criar o título.");
  }
});

fabricaPedidosRouter.put("/titulos/:blingId/valor", async (req, res) => {
  const blingId = Number(req.params.blingId);
  const valor = Number((req.body ?? {}).valor);
  if (!Number.isInteger(blingId) || blingId <= 0)
    return res.status(400).json({ error: "Id do título inválido." });
  if (!Number.isFinite(valor) || valor <= 0)
    return res.status(400).json({ error: "Valor inválido." });
  try {
    res.json({ blingId, valor, ...(await atualizarContaReceber(blingId, valor)) });
  } catch (err) {
    erro(res, err, "Falha ao corrigir o valor do título.");
  }
});

// Resolve o contato do Bling de cada loja pelo CNPJ, uma vez so.
//
// E a chave que liga os dois lados: a conferencia procura o titulo por contato
// e a criacao cria por contato. Resolver aqui, junto, garante que os dois usem
// exatamente o mesmo id — foi a divergencia entre eles que gerou titulo
// duplicado em 04/09/2026.
type LinhaDoSite = {
  clienteId: number;
  clienteNome: string;
  previsto: number;
  emAberto: number;
};

async function comContato(
  linhas: LinhaDoSite[]
): Promise<Array<LinhaDoSite & { contatoId: number | null }>> {
  const clientes = await listarClientes();
  const docPorId = new Map(clientes.map((c) => [c.id, c.cnpj ?? ""]));
  const saida = [];
  for (const l of linhas) {
    let contatoId: number | null = null;
    try {
      contatoId = await contatoIdPorDocumento(docPorId.get(l.clienteId) ?? "");
    } catch {
      contatoId = null;
    }
    saida.push({ ...l, contatoId });
  }
  return saida;
}

// Confere o fechamento contra os titulos a receber do Bling.
//
// Mora aqui, e nao no router do Bling, pelo mesmo motivo da conferencia de
// contas a pagar: quem le e a tela de cobranca, e um usuario sem
// `fabrica_pedidos` nao tem o que fazer com esta resposta.
fabricaPedidosRouter.get("/fechamentos/conferir-bling", async (req, res) => {
  const de = String(req.query.de ?? "");
  const ate = String(req.query.ate ?? "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(de) || !/^\d{4}-\d{2}-\d{2}$/.test(ate)) {
    return res.status(400).json({ error: "Informe o período como AAAA-MM-DD." });
  }
  try {
    const f = await montarFechamento(de, ate);
    res.json(await conferirContasReceber(de, ate, await comContato(f.linhas), f.id));
  } catch (err) {
    erro(res, err, "Falha ao conferir contra o Bling.");
  }
});

// Lanca no Bling o titulo das lojas que ainda nao tem.
//
// So cria o que falta: rodar duas vezes nao duplica, porque a conferencia
// roda antes e diz quem ja tem titulo. E uma loja sem contato no ERP nao
// derruba as outras — ela volta na lista de falhas com o motivo.
fabricaPedidosRouter.post("/fechamentos/espelhar-bling", async (req, res) => {
  const b = req.body ?? {};
  const de = String(b.de ?? "");
  const ate = String(b.ate ?? "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(de) || !/^\d{4}-\d{2}-\d{2}$/.test(ate)) {
    return res.status(400).json({ error: "Informe o período como AAAA-MM-DD." });
  }
  try {
    const f = await montarFechamento(de, ate);
    const linhas = await comContato(f.linhas);
    const conf = await conferirContasReceber(de, ate, linhas, f.id);
    const contatoPorCliente = new Map(linhas.map((l) => [l.clienteId, l.contatoId]));

    const feitos: Array<{
      loja: string;
      ok: boolean;
      id?: number;
      erro?: string;
      acao?: "criado" | "atualizado" | "baixado";
      valor?: number;
    }> = [];
    // O Bling tem um limite proprio pra conta a receber, alem do teto de 3
    // chamadas por segundo: criar varias em sequencia devolve 400 com
    // `time_limit` no namespace CONTAS_RECEBER e a mensagem "aguarde alguns
    // instantes". Em 04/09/2026 isso deixou passar 4 de 21.
    //
    // Cinco segundos entre uma e outra resolve. Vinte lojas levam cerca de dois
    // minutos, o que e aceitavel numa rotina que roda uma vez por mes — e muito
    // melhor do que metade dos titulos faltando sem ninguem perceber.
    const respirar = (ms: number) => new Promise((r) => setTimeout(r, ms));

    // O limite do Bling nao e so espacamento: mesmo com 5 segundos entre uma e
    // outra ele recusa em lote, com `time_limit` no namespace CONTAS_RECEBER.
    // Em 04/09/2026 foram quatro execucoes manuais pra criar 19 titulos.
    //
    // Como o fechamento mensal roda por tarefa agendada, sem ninguem lendo a
    // resposta, a insistencia tem que estar aqui: espera crescente ate o Bling
    // deixar. Quatro tentativas cobrem folgado o que se viu na pratica.
    const limitou = (e: unknown) => {
      const t = e instanceof Error ? e.message : String(e);
      return t.includes("time_limit") || t.includes("Aguarde alguns instantes");
    };
    const criarInsistindo = async (dados: Parameters<typeof criarContaReceber>[0]) => {
      const esperas = [0, 15000, 30000, 60000];
      let ultimo: unknown;
      for (const espera of esperas) {
        if (espera) await respirar(espera);
        try {
          return await criarContaReceber(dados);
        } catch (err) {
          ultimo = err;
          if (!limitou(err)) throw err;
        }
      }
      throw ultimo;
    };

    let primeira = true;
    for (const l of conf.linhas) {
      if (l.clienteId === null) continue;

      // Titulo que ja existe com valor diferente: atualiza em vez de pular.
      // Sem isto ele ficava com o valor do dia em que nasceu, e a compra que
      // veio depois nunca chegava ao ERP.
      if (l.tituloBling !== null) {
        if (!l.blingId) continue;
        try {
          // primeiro o valor, se a loja comprou depois de o titulo nascer
          if (Math.abs(l.tituloBling - l.previstoSite) > 0.02) {
            if (!primeira) await respirar(5000);
            primeira = false;
            await atualizarContaReceber(l.blingId, l.previstoSite);
            feitos.push({
              loja: l.loja, ok: true, id: l.blingId,
              acao: "atualizado", valor: l.previstoSite,
            });
          }

          // A BAIXA NAO ENTRA AQUI, e nao e esquecimento.
          //
          // Em 04/09/2026 esta funcao dava baixa sozinha e o Bling, em vez de
          // baixar a parte pedida, registrou recebimento de R$ 0,00 e quitou o
          // titulo inteiro — R$ 1.597.464,97 em sete lojas, que sumiram da
          // lista de contas a receber como se estivessem pagas.
          //
          // O espelho roda por tarefa agendada, sem ninguem lendo a resposta.
          // Enquanto nao houver teste provando que o Bling aceita baixa
          // parcial, a baixa fica so na rota manual de um titulo so
          // (`POST /titulos/:blingId/baixar`), onde alguem ve o resultado.
        } catch (err) {
          feitos.push({
            loja: l.loja,
            ok: false,
            erro: err instanceof Error ? err.message : "falhou",
          });
        }
        continue;
      }

      if (l.previstoSite <= 0) continue;
      try {
        if (!primeira) await respirar(5000);
        primeira = false;
        const contatoId = contatoPorCliente.get(l.clienteId);
        if (!contatoId) throw new Error("loja sem contato no Bling (falta o CNPJ ou o cadastro)");
        const r = await criarInsistindo({
          contatoId,
          valor: l.previstoSite,
          vencimento: ate,
          historico: `FECHAMENTO ${de} a ${ate} - ${l.loja}`,
        });
        feitos.push({ loja: l.loja, ok: true, id: r.id, acao: "criado" });
      } catch (err) {
        feitos.push({
          loja: l.loja,
          ok: false,
          erro: err instanceof Error ? err.message : "falhou",
        });
      }
    }
    res.json({
      total: feitos.length,
      ok: feitos.filter((x) => x.ok).length,
      criados: feitos.filter((x) => x.ok && x.acao === "criado").length,
      atualizados: feitos.filter((x) => x.ok && x.acao === "atualizado").length,
      feitos,
    });
  } catch (err) {
    erro(res, err, "Falha ao espelhar o fechamento no Bling.");
  }
});

fabricaPedidosRouter.post("/fechamentos", async (req, res) => {
  const b = req.body ?? {};
  const de = String(b.de ?? "");
  const ate = String(b.ate ?? "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(de) || !/^\d{4}-\d{2}-\d{2}$/.test(ate)) {
    return res.status(400).json({ error: "Informe o período como AAAA-MM-DD." });
  }
  if (de > ate) return res.status(400).json({ error: "A data inicial é depois da final." });
  try {
    const obs = typeof b.observacao === "string" && b.observacao.trim() ? b.observacao.trim() : null;
    res.status(201).json(await gravarFechamento(de, ate, obs));
  } catch (err) {
    erro(res, err, "Falha ao gravar o fechamento.");
  }
});

fabricaPedidosRouter.delete("/fechamentos/:id", async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "Id inválido." });
  try {
    await excluirFechamento(id);
    res.json({ ok: true });
  } catch (err) {
    erro(res, err, "Falha ao excluir o fechamento.");
  }
});

fabricaPedidosRouter.get("/pagamentos", async (req, res) => {
  const limite = Number(req.query.limite);
  try {
    // o total vem junto: sem ele quem soma na tela soma errado e nao descobre
    const [pagamentos, resumo] = await Promise.all([
      listarPagamentos(Number.isInteger(limite) && limite > 0 ? limite : undefined),
      contarPagamentos(),
    ]);
    res.json({ pagamentos, total: resumo.total, valorTotal: resumo.valor });
  } catch (err) {
    erro(res, err, "Falha ao carregar pagamentos.");
  }
});

fabricaPedidosRouter.post("/pagamentos", async (req, res) => {
  const b = req.body ?? {};
  const clienteId = Number(b.clienteId);
  if (!Number.isInteger(clienteId)) return res.status(400).json({ error: "Escolha a loja." });
  const valor = Number(b.valor);
  if (!Number.isFinite(valor) || valor <= 0) {
    return res.status(400).json({ error: "Valor invalido." });
  }
  const data = typeof b.data === "string" && b.data ? b.data : null;
  const observacao =
    typeof b.observacao === "string" && b.observacao.trim() ? b.observacao.trim() : null;
  try {
    res.status(201).json(await registrarPagamento(clienteId, valor, data, observacao));
  } catch (err) {
    erro(res, err, "Falha ao registrar o pagamento.");
  }
});

fabricaPedidosRouter.put("/pagamentos/:id/antecipacao", async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ error: "Id invalido." });
  try {
    await marcarAntecipacao(id, (req.body ?? {}).antecipacao !== false);
    res.status(204).end();
  } catch (err) {
    erro(res, err, "Falha ao marcar o adiantamento.");
  }
});

fabricaPedidosRouter.delete("/pagamentos/:id", async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ error: "Id invalido." });
  try {
    await excluirPagamento(id);
    res.status(204).end();
  } catch (err) {
    erro(res, err, "Falha ao excluir o pagamento.");
  }
});

// Devolucao vive aqui: e o caminho de volta da mesma venda, e quem recebe o
// produto no balcao e quem lanca o pedido.
fabricaPedidosRouter.get("/devolucoes", async (req, res) => {
  const clienteId = Number(req.query.clienteId);
  const condicao = req.query.condicao;
  try {
    const [devolucoes, pendentes] = await Promise.all([
      listarDevolucoes({
        clienteId: Number.isInteger(clienteId) && clienteId > 0 ? clienteId : undefined,
        condicao: CONDICOES.includes(condicao as CondicaoDevolucao)
          ? (condicao as CondicaoDevolucao)
          : undefined,
      }),
      notasPendentes(),
    ]);
    res.json({
      devolucoes,
      notasPendentes: pendentes,
      consolidado: await consolidadoRessarcimento(),
    });
  } catch (err) {
    erro(res, err, "Falha ao carregar devolucoes.");
  }
});

fabricaPedidosRouter.post("/devolucoes", async (req, res) => {
  const b = req.body ?? {};
  const texto = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
  const condicao: CondicaoDevolucao = CONDICOES.includes(b.condicao) ? b.condicao : "BOM";
  const credito =
    b.credito === undefined || b.credito === null || b.credito === "" ? null : Number(b.credito);
  if (credito !== null && (!Number.isFinite(credito) || credito < 0)) {
    return res.status(400).json({ error: "Credito invalido." });
  }
  try {
    res.status(201).json(
      await registrarDevolucao({
        clienteId: Number(b.clienteId),
        produtoId: Number(b.produtoId),
        data: typeof b.data === "string" && b.data ? b.data : null,
        quantidade: Number(b.quantidade),
        condicao,
        credito,
        notaFiscal: texto(b.notaFiscal),
        recebidoPor: texto(b.recebidoPor),
        observacao: texto(b.observacao),
      })
    );
  } catch (err) {
    erro(res, err, "Falha ao registrar a devolucao.");
  }
});

fabricaPedidosRouter.put("/devolucoes/:id/nota", async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ error: "Id invalido." });
  try {
    await marcarNotaCancelada(id, req.body?.notaCancelada !== false);
    res.status(204).end();
  } catch (err) {
    erro(res, err, "Falha ao marcar a nota.");
  }
});

fabricaPedidosRouter.put("/devolucoes/:id/ressarcimento", async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ error: "Id invalido." });
  const b = req.body ?? {};
  if (!STATUS_RESSARCIMENTO.includes(b.status)) {
    return res.status(400).json({ error: "Status invalido." });
  }
  const valor = Number(b.valor);
  if (!Number.isFinite(valor) || valor < 0) {
    return res.status(400).json({ error: "Valor invalido." });
  }
  const texto = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
  try {
    await registrarRessarcimento(
      id,
      b.status as StatusRessarcimento,
      valor,
      typeof b.data === "string" && b.data ? b.data : null,
      texto(b.protocolo)
    );
    res.status(204).end();
  } catch (err) {
    erro(res, err, "Falha ao registrar o ressarcimento.");
  }
});

fabricaPedidosRouter.put("/devolucoes/:id/credito", async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ error: "Id invalido." });
  const credito = Number(req.body?.credito);
  if (!Number.isFinite(credito) || credito < 0) {
    return res.status(400).json({ error: "Credito invalido." });
  }
  try {
    await definirCredito(id, credito);
    res.status(204).end();
  } catch (err) {
    erro(res, err, "Falha ao salvar o credito.");
  }
});

fabricaPedidosRouter.delete("/devolucoes/:id", async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ error: "Id invalido." });
  try {
    await excluirDevolucao(id);
    res.status(204).end();
  } catch (err) {
    erro(res, err, "Falha ao excluir a devolucao.");
  }
});

// Conferência das vendas do Mercado Livre antes de virarem pedido.
//
// Só lê e agrupa: nada é lançado aqui. As lojas trabalham com estoque zero, e a
// expedição fica no mesmo galpão — então a venda no ML é a retirada do estoque
// da fábrica, e o que a API sabe é o que o Hudson hoje digita à mão.
fabricaPedidosRouter.get("/vendas-ml", async (req, res) => {
  const de = typeof req.query.de === "string" ? req.query.de : "";
  const ate = typeof req.query.ate === "string" ? req.query.ate : "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(de) || !/^\d{4}-\d{2}-\d{2}$/.test(ate)) {
    return res.status(400).json({ error: "Informe o período (de e até)." });
  }
  try {
    res.json(await conferirVendasMl(de, ate));
  } catch (err) {
    erro(res, err, "Falha ao buscar as vendas do Mercado Livre.");
  }
});

// Fica antes do GET "/:id" de propósito: registrada depois, o Express lê
// "apelidos" como id de pedido e devolve "Id inválido".
// Apelido de cliente: como o ERP escreve o nome dele.
//
// Mora neste router, e não no de clientes, porque quem cria apelido é quem está
// importando venda e vê o nome que não casou — exigir a permissão de cadastro
// de clientes pra isso travaria a importação na mão de quem só importa.
fabricaPedidosRouter.get("/apelidos", async (_req, res) => {
  try {
    res.json(await listarApelidos());
  } catch (err) {
    erro(res, err, "Falha ao listar os apelidos.");
  }
});

fabricaPedidosRouter.post("/apelidos", async (req, res) => {
  const b = req.body ?? {};
  const clienteId = Number(b.clienteId);
  if (!Number.isFinite(clienteId) || clienteId <= 0) {
    return res.status(400).json({ error: "Escolha o cliente." });
  }
  try {
    res.status(201).json(await criarApelido(clienteId, String(b.apelido ?? "")));
  } catch (err) {
    erro(res, err, "Falha ao gravar o apelido.");
  }
});

fabricaPedidosRouter.delete("/apelidos/:id", async (req, res) => {
  try {
    await excluirApelido(Number(req.params.id));
    res.json({ ok: true });
  } catch (err) {
    erro(res, err, "Falha ao apagar o apelido.");
  }
});

// Apelido de SKU: como o ERP escreve o código do produto.
//
// Fica junto do apelido de cliente e pela mesma razão — quem cria é quem está
// importando venda e vê o código que não casou.
//
// Tem que vir antes do "/:id" logo abaixo: senão o Express casa "apelidos-sku"
// com o parâmetro e devolve "Id inválido". Mesma armadilha do "exportar" e do
// "idade-do-saldo".
fabricaPedidosRouter.get("/apelidos-sku", async (_req, res) => {
  try {
    res.json(await listarApelidosSku());
  } catch (err) {
    erro(res, err, "Falha ao listar os apelidos de SKU.");
  }
});

fabricaPedidosRouter.post("/apelidos-sku", async (req, res) => {
  const b = req.body ?? {};
  const produtoId = Number(b.produtoId);
  if (!Number.isFinite(produtoId) || produtoId <= 0) {
    return res.status(400).json({ error: "Escolha o produto." });
  }
  try {
    res.status(201).json(await criarApelidoSku(produtoId, String(b.apelido ?? "")));
  } catch (err) {
    erro(res, err, "Falha ao gravar o apelido de SKU.");
  }
});

fabricaPedidosRouter.delete("/apelidos-sku/:id", async (req, res) => {
  try {
    await excluirApelidoSku(Number(req.params.id));
    res.json({ ok: true });
  } catch (err) {
    erro(res, err, "Falha ao apagar o apelido de SKU.");
  }
});

// Antes do "/:id" logo abaixo: senão o Express casa "custo-faltante" com o
// parâmetro e devolve "Id inválido". Mesma armadilha do "exportar", do
// "idade-do-saldo" e do "apelidos-sku".
// Apaga os pedidos do periodo pra ele ser refeito por uma fonte so. Tambem
// antes do "/:id".
fabricaPedidosRouter.post("/refazer-periodo", async (req, res) => {
  const b = req.body ?? {};
  const de = String(b.de ?? "");
  const ate = String(b.ate ?? "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(de) || !/^\d{4}-\d{2}-\d{2}$/.test(ate)) {
    return res.status(400).json({ error: "Informe o período como AAAA-MM-DD." });
  }
  try {
    res.json(await refazerPeriodo(de, ate, b.simular !== false));
  } catch (err) {
    erro(res, err, "Falha ao limpar o período.");
  }
});

fabricaPedidosRouter.post("/custo-faltante", async (req, res) => {
  const b = req.body ?? {};
  const de = String(b.de ?? "");
  const ate = String(b.ate ?? "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(de) || !/^\d{4}-\d{2}-\d{2}$/.test(ate)) {
    return res.status(400).json({ error: "Informe o período como AAAA-MM-DD." });
  }
  try {
    res.json(await preencherCustoFaltante(de, ate, b.simular !== false));
  } catch (err) {
    erro(res, err, "Falha ao preencher o custo dos pedidos.");
  }
});

fabricaPedidosRouter.get("/:id", async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ error: "Id inválido." });
  try {
    const pedido = await obterPedido(id);
    if (!pedido) return res.status(404).json({ error: "Pedido não encontrado." });
    res.json({ pedido });
  } catch (err) {
    erro(res, err, "Falha ao carregar pedido.");
  }
});

fabricaPedidosRouter.post("/", async (req, res) => {
  const entrada = lerEntrada(req);
  if (typeof entrada === "string") return res.status(400).json({ error: entrada });
  try {
    res.status(201).json(await criarPedido(entrada));
  } catch (err) {
    erro(res, err, "Falha ao criar pedido.");
  }
});

fabricaPedidosRouter.put("/:id", async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ error: "Id inválido." });
  const entrada = lerEntrada(req);
  if (typeof entrada === "string") return res.status(400).json({ error: entrada });
  try {
    await atualizarPedido(id, entrada);
    res.status(204).end();
  } catch (err) {
    erro(res, err, "Falha ao salvar pedido.");
  }
});

// Trocar o status é uma rota separada de propósito: marcar como entregue não
// pode reprecificar o pedido nem mexer nos itens.
fabricaPedidosRouter.put("/:id/status", async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ error: "Id inválido." });
  const status = req.body?.status;
  if (!statusValido(status)) return res.status(400).json({ error: "Status inválido." });
  try {
    await definirStatus(id, status);
    res.status(204).end();
  } catch (err) {
    erro(res, err, "Falha ao mudar o status.");
  }
});

fabricaPedidosRouter.delete("/:id", async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ error: "Id inválido." });
  try {
    await excluirPedido(id);
    res.status(204).end();
  } catch (err) {
    erro(res, err, "Falha ao excluir pedido.");
  }
});

// Sobe a planilha como arquivo em vez de texto colado.
//
// Converte e devolve o texto — quem confere e quem importa continuam sendo as
// mesmas rotas. Duas mil linhas coladas na tela travam o navegador, e o
// fechamento de um mes passa disso.
const uploadPlanilha = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 20 * 1024 * 1024 },
});

fabricaPedidosRouter.post(
  "/vendas-planilha/arquivo",
  uploadPlanilha.single("arquivo"),
  async (req, res) => {
    if (!req.file) return res.status(400).json({ error: "Envie o arquivo." });
    try {
      const texto = await planilhaParaTexto(req.file.buffer, req.file.originalname);
      const origem =
        typeof req.body?.origem === "string" && req.body.origem.trim()
          ? req.body.origem.trim().toUpperCase()
          : "SHOPEE";
      const conf = await conferirPlanilhaVendas(texto, origem);
      res.json({
        ...conf,
        skusFaltando: skusFaltando(conf.linhas),
        clientesFaltando: clientesFaltando(conf.linhas),
        texto,
      });
    } catch (err) {
      erro(res, err, "Falha ao ler o arquivo.");
    }
  }
);

// Confere uma planilha de vendas de outro canal antes de virar pedido.
//
// A API do Mercado Livre enxerga 65% do que a fábrica vende; o resto é Shopee e
// venda direta. Só lê e classifica: nada é lançado aqui.
fabricaPedidosRouter.post("/vendas-planilha", async (req, res) => {
  const texto = typeof req.body?.texto === "string" ? req.body.texto : "";
  const origem = typeof req.body?.origem === "string" && req.body.origem.trim()
    ? req.body.origem.trim().toUpperCase()
    : "SHOPEE";
  if (!texto.trim()) return res.status(400).json({ error: "Cole as linhas da planilha." });
  try {
    const conf = await conferirPlanilhaVendas(texto, origem);
    // os SKUs que faltam vem junto da conferencia: sem isso o operador ve
    // "SKU nao cadastrado" espalhado por 200 linhas e tem que cacar quais sao
    res.json({
      ...conf,
      skusFaltando: skusFaltando(conf.linhas),
      clientesFaltando: clientesFaltando(conf.linhas),
    });
  } catch (err) {
    erro(res, err, "Falha ao ler a planilha.");
  }
});

// Lanca de verdade o que a conferencia marcou como pronto. Linha com problema
// nao entra: o operador cadastra o que falta e sobe de novo, e o que ja entrou
// e reconhecido pelo numero do pedido e nao duplica.
// Passa a venda de um pedido do Bling (pelo numero) para outro cliente do site,
// levando os itens com o custo gravado. Par de POST /fabrica-bling/pedidos/:id/contato.
// Nasce em simulacao; grava com `simular: false`.
// Tira do site uma linha de venda espelhada que saiu do pedido do Bling. Simula por padrao.
fabricaPedidosRouter.post("/vendas-importadas/:documento/remover", async (req, res) => {
  const b = req.body ?? {};
  try {
    res.json(await removerVendaImportada(String(req.params.documento), String(b.sku ?? ""), b.simular !== false));
  } catch (err) {
    erro(res, err, "Falha ao tirar a venda do site.");
  }
});

fabricaPedidosRouter.post("/vendas-importadas/:documento/cliente", async (req, res) => {
  const clienteId = Number((req.body ?? {}).clienteId);
  if (!Number.isInteger(clienteId) || clienteId <= 0) {
    return res.status(400).json({ error: "Informe o clienteId do site." });
  }
  try {
    res.json(await moverVendaImportada(String(req.params.documento), clienteId, (req.body ?? {}).simular !== false));
  } catch (err) {
    erro(res, err, "Falha ao mover a venda de cliente.");
  }
});

fabricaPedidosRouter.post("/vendas-planilha/importar", async (req, res) => {
  const texto = typeof req.body?.texto === "string" ? req.body.texto : "";
  const origem =
    typeof req.body?.origem === "string" && req.body.origem.trim()
      ? req.body.origem.trim().toUpperCase()
      : "SHOPEE";
  if (!texto.trim()) return res.status(400).json({ error: "Cole as linhas da planilha." });
  try {
    res.json(await importarPlanilhaVendas(texto, origem));
  } catch (err) {
    erro(res, err, "Falha ao importar a planilha.");
  }
});
