import { pool } from "../db/pool";
import { conferirPlanilhaVendas, type LinhaPlanilha } from "./fabricaVendasPlanilhaService";
import { listarProdutos } from "./fabricaProdutosService";

// Transforma a planilha conferida em pedidos.
//
// A conferência já disse o que está pronto e o que tem problema. Aqui só entra
// o que está pronto: linha sem produto, sem cliente ou sem data não vira pedido
// nenhum. O operador cadastra o que falta e sobe de novo — a linha que já
// entrou é reconhecida e não duplica.
//
// As linhas viram UM pedido por cliente e data. Um pedido por linha encheria a
// tela de pedidos de uma linha só, e é a mesma compra: a loja levou cinco
// produtos num dia, isso é um pedido de cinco itens.

export interface ResultadoImportacao {
  pedidosCriados: number;
  itensLancados: number;
  valorLancado: number;
  puladas: number;
  // o que impediu cada linha pulada, agrupado pra não virar uma lista de 200
  motivos: Record<string, number>;
  // Origem diferente já ocupando o mesmo período — nada foi lançado.
  //
  // Agosto de 2026 entrou duas vezes: primeiro por planilha, depois pelo Bling.
  // A dedução de linha repetida é por origem (canal + documento + sku), então
  // uma venda que entrou como planilha passa de novo como Bling sem nenhum
  // aviso. Deu R$ 529.525,65 de faturamento que nunca existiu.
  conflitoDeOrigem: string[];
}

interface Grupo {
  clienteId: number;
  data: string;
  linhas: LinhaPlanilha[];
}

export async function importarPlanilhaVendas(
  texto: string,
  origem: string
): Promise<ResultadoImportacao> {
  const conf = await conferirPlanilhaVendas(texto, origem);

  // Recusa antes de escrever qualquer coisa: o mesmo período já lançado por
  // outra fonte quase certamente é a mesma venda com outro rótulo. Melhor parar
  // e obrigar alguém a escolher a fonte do que somar dois faturamentos.
  const datas = conf.linhas.map((l) => l.data).filter((d): d is string => Boolean(d)).sort();
  const marca = `Importado de planilha (${origem})`;
  const conflitoDeOrigem: string[] = [];
  if (datas.length) {
    const { rows } = await pool.query<{ observacao: string | null }>(
      `SELECT DISTINCT observacao FROM fabrica_pedidos
        WHERE data BETWEEN $1::date AND $2::date
          AND observacao IS NOT NULL
          AND observacao LIKE 'Importado de planilha (%'
          AND observacao <> $3`,
      [datas[0], datas[datas.length - 1], marca]
    );
    for (const r of rows) if (r.observacao) conflitoDeOrigem.push(r.observacao);
  }
  if (conflitoDeOrigem.length) {
    return {
      pedidosCriados: 0,
      itensLancados: 0,
      valorLancado: 0,
      puladas: conf.linhas.length,
      motivos: { "período já lançado por outra fonte": conf.linhas.length },
      conflitoDeOrigem,
    };
  }

  const motivos: Record<string, number> = {};
  const prontas: LinhaPlanilha[] = [];
  for (const l of conf.linhas) {
    if (l.jaImportada) {
      motivos["já importada antes"] = (motivos["já importada antes"] ?? 0) + 1;
      continue;
    }
    if (l.problema || l.produtoId === null || l.clienteId === null || !l.data) {
      const m = l.problema ?? "faltando dado";
      motivos[m] = (motivos[m] ?? 0) + 1;
      continue;
    }
    prontas.push(l);
  }

  // agrupa por cliente e dia: a loja que levou cinco produtos numa terça fez um
  // pedido de cinco itens, não cinco pedidos
  const grupos = new Map<string, Grupo>();
  for (const l of prontas) {
    const chave = `${l.clienteId}|${l.data}`;
    const g = grupos.get(chave) ?? { clienteId: l.clienteId!, data: l.data!, linhas: [] };
    g.linhas.push(l);
    grupos.set(chave, g);
  }

  let pedidosCriados = 0;
  let itensLancados = 0;
  let valorLancado = 0;

  // Custo do produto no momento da venda.
  //
  // Sem isto o item nascia com custo zero e a margem do dia ia a 100% ate
  // alguem rodar "preencher custo faltante" a mao. Nao era caso raro: era todo
  // pedido que o sync criava. Em 02/09/2026 foram 200 itens de uma vez, e em
  // 31/08 foram 604 — o mes ia fechar com lucro que nao existe.
  //
  // O custo e gravado no item de proposito, e nao recalculado na leitura: uma
  // venda que aconteceu e um fato. Recalcular a margem de um pedido antigo com
  // o custo de hoje reescreveria o historico.
  const custoPorProduto = new Map((await listarProdutos()).map((p) => [p.id, Number(p.custo) || 0]));

  const cliente = await pool.connect();
  try {
    await cliente.query("BEGIN");
    for (const g of grupos.values()) {
      const { rows } = await cliente.query<{ id: number }>(
        `INSERT INTO fabrica_pedidos (cliente_id, data, status, observacao)
         VALUES ($1, $2::date, 'ABERTO', $3) RETURNING id`,
        [g.clienteId, g.data, `Importado de planilha (${origem})`]
      );
      const pedidoId = rows[0].id;
      pedidosCriados++;

      for (const l of g.linhas) {
        await cliente.query(
          `INSERT INTO fabrica_pedido_itens (pedido_id, produto_id, quantidade, preco_unitario, custo_unitario)
           VALUES ($1, $2, $3, $4, $5)`,
          [
            pedidoId,
            l.produtoId,
            l.quantidade,
            l.precoUnitario,
            (l.produtoId !== null ? custoPorProduto.get(l.produtoId) : 0) ?? 0,
          ]
        );
        itensLancados++;
        valorLancado += l.total;

        // marca como importada só quando há documento: sem número de pedido não
        // dá pra reconhecer a mesma venda numa segunda subida, e inventar uma
        // chave faria a próxima importação pular linha que nunca entrou
        if (l.documento) {
          await cliente.query(
            `INSERT INTO fabrica_venda_importada
               (origem, documento, sku, cliente_id, quantidade, valor, data_venda, pedido_id)
             VALUES ($1, $2, $3, $4, $5, $6, $7::date, $8)
             ON CONFLICT DO NOTHING`,
            [origem, l.documento, l.sku, l.clienteId, l.quantidade, l.total, l.data, pedidoId]
          );
        }
      }
    }
    await cliente.query("COMMIT");
  } catch (err) {
    await cliente.query("ROLLBACK");
    throw err;
  } finally {
    cliente.release();
  }

  return {
    pedidosCriados,
    itensLancados,
    valorLancado: Number(valorLancado.toFixed(2)),
    puladas: conf.linhas.length - prontas.length,
    motivos,
    conflitoDeOrigem: [],
  };
}

// SKUs que apareceram na planilha e não estão cadastrados.
//
// É o alerta que o Hudson pediu: em vez de a linha sumir com "SKU não
// cadastrado" e alguém ter que caçar qual era, a tela lista os que faltam com o
// que a planilha sabe deles, pra cadastrar na hora e subir de novo.
export interface SkuFaltando {
  sku: string;
  linhas: number;
  quantidade: number;
  valor: number;
  precoUnitario: number;
  clientes: string[];
}

// Os nomes que vieram do ERP e não casaram com cliente nenhum. É o par do
// skusFaltando: sem cliente a linha também não vira pedido, e antes disso o
// operador só via "cliente não cadastrado" repetido mil vezes sem saber quantos
// nomes diferentes estavam por trás.
export interface ClienteFaltando {
  nome: string;
  linhas: number;
  valor: number;
  // o nome casou com mais de um cliente: não é cadastro que falta, é escolha
  ambiguo: boolean;
  documentos: string[];
}

export function clientesFaltando(linhas: LinhaPlanilha[]): ClienteFaltando[] {
  const mapa = new Map<string, ClienteFaltando>();
  for (const l of linhas) {
    if (l.clienteId !== null || !l.cliente) continue;
    const c = mapa.get(l.cliente) ?? {
      nome: l.cliente,
      linhas: 0,
      valor: 0,
      ambiguo: false,
      documentos: [],
    };
    c.linhas++;
    c.valor += l.total;
    if (l.problema?.includes("ambíguo")) c.ambiguo = true;
    // os primeiros pedidos servem de conferência: dá pra abrir no ERP e ver
    // que é a loja mesmo antes de ligar o apelido
    if (l.documento && c.documentos.length < 3 && !c.documentos.includes(l.documento)) {
      c.documentos.push(l.documento);
    }
    mapa.set(l.cliente, c);
  }
  return [...mapa.values()].sort((a, b) => b.valor - a.valor);
}

export function skusFaltando(linhas: LinhaPlanilha[]): SkuFaltando[] {
  const mapa = new Map<string, SkuFaltando>();
  for (const l of linhas) {
    if (l.produtoId !== null || !l.sku) continue;
    const s = mapa.get(l.sku) ?? {
      sku: l.sku,
      linhas: 0,
      quantidade: 0,
      valor: 0,
      precoUnitario: 0,
      clientes: [],
    };
    s.linhas++;
    s.quantidade += l.quantidade;
    s.valor += l.total;
    if (l.cliente && !s.clientes.includes(l.cliente)) s.clientes.push(l.cliente);
    mapa.set(l.sku, s);
  }
  // o preço sai do que a planilha cobrou, não de um chute: é o valor que a loja
  // pagou de verdade, e serve de sugestão na hora de cadastrar
  for (const s of mapa.values()) {
    s.precoUnitario = s.quantidade > 0 ? Number((s.valor / s.quantidade).toFixed(2)) : 0;
  }
  return [...mapa.values()].sort((a, b) => b.valor - a.valor);
}

export interface VendaMovida {
  simulacao: boolean;
  documento: string;
  linhas: number;
  valor: number;
  clienteAntes: number | null;
  clienteDepois: number;
  pedidoAntes: number | null;
  pedidoDepois: number | null;
  pedidoAntesApagado: boolean;
  motivo?: string;
}

/**
 * Passa uma venda importada do Bling (um numero de pedido) para outro cliente.
 *
 * Par de `trocarContatoDoPedido`, do caso da Catedral (12/2026): depois que o
 * pedido troca de contato no Bling, o site precisa acompanhar, e reimportar nao
 * resolve — a importacao pula a linha que ja entrou (`documento|sku`).
 *
 * A importacao junta num pedido do site todas as vendas do mesmo cliente no
 * mesmo dia, e o item nao guarda o numero do Bling. Por isso cada linha de
 * `fabrica_venda_importada` e casada com um item do pedido antigo pelo produto,
 * quantidade e valor, e o item MUDA de pedido — nao e apagado e recriado: o
 * custo gravado na venda e um fato e nao pode ser recalculado com o de hoje.
 * O destino e o pedido importado do Bling do novo cliente no mesmo dia (criado
 * se nao existir), e o pedido antigo que ficar vazio e apagado.
 *
 * Tudo numa transacao: ou a venda inteira muda de cliente, ou nada muda.
 */
export async function moverVendaImportada(
  documento: string,
  clienteId: number,
  simulacao = true,
  origem = "BLING"
): Promise<VendaMovida> {
  const doc = documento.trim();
  if (!doc) throw new Error("Informe o numero do pedido.");
  if (!Number.isInteger(clienteId) || clienteId <= 0) throw new Error("Cliente invalido.");

  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    const { rows: vendas } = await db.query<{
      id: number; cliente_id: number | null; pedido_id: number | null; data_venda: string;
      sku: string | null; quantidade: string; valor: string;
    }>(
      `SELECT id, cliente_id, pedido_id, data_venda::text AS data_venda, sku, quantidade, valor
         FROM fabrica_venda_importada
        WHERE origem = $1 AND documento = $2
        ORDER BY id
        FOR UPDATE`,
      [origem, doc]
    );
    if (!vendas.length) throw new Error(`O pedido ${doc} nao esta no site.`);
    const cli = await db.query("SELECT 1 FROM fabrica_clientes WHERE id = $1", [clienteId]);
    if (!cli.rowCount) throw new Error(`Cliente ${clienteId} nao existe no site.`);

    const pedidos = [...new Set(vendas.map((v) => v.pedido_id))];
    const datas = [...new Set(vendas.map((v) => v.data_venda))];
    if (pedidos.length !== 1 || pedidos[0] === null || datas.length !== 1) {
      throw new Error(`O pedido ${doc} esta espalhado em ${pedidos.length} pedidos do site; mexer a mao.`);
    }
    const pedidoAntes = pedidos[0];
    const valor = Number(vendas.reduce((s, v) => s + Number(v.valor), 0).toFixed(2));
    const resposta: VendaMovida = {
      simulacao, documento: doc, linhas: vendas.length, valor,
      clienteAntes: vendas[0].cliente_id, clienteDepois: clienteId,
      pedidoAntes, pedidoDepois: null, pedidoAntesApagado: false,
    };
    if (vendas.every((v) => v.cliente_id === clienteId)) {
      resposta.pedidoDepois = pedidoAntes;
      resposta.motivo = "A venda ja esta nesse cliente.";
      await db.query("ROLLBACK");
      return resposta;
    }

    // casa cada linha importada com um item do pedido antigo
    const { rows: itens } = await db.query<{
      id: number; quantidade: string; preco_unitario: string; sku: string;
    }>(
      `SELECT i.id, i.quantidade, i.preco_unitario, p.sku
         FROM fabrica_pedido_itens i JOIN fabrica_produtos p ON p.id = i.produto_id
        WHERE i.pedido_id = $1
        ORDER BY i.id`,
      [pedidoAntes]
    );
    const norm = (s: string | null) => (s ?? "").toUpperCase().replace(/[^A-Z0-9.]/g, "");
    const usados = new Set<number>();
    const casados: number[] = [];
    for (const v of vendas) {
      const q = Number(v.quantidade);
      const val = Number(v.valor);
      const bate = (i: (typeof itens)[number]) =>
        !usados.has(i.id) &&
        Math.abs(Number(i.quantidade) - q) < 0.0005 &&
        Math.abs(Number(i.preco_unitario) * q - val) <= 0.05;
      const achado = itens.find((i) => bate(i) && norm(i.sku) === norm(v.sku)) ?? itens.find(bate);
      if (!achado) {
        throw new Error(`Nao achei no pedido ${pedidoAntes} do site o item ${v.sku} x${q} (R$ ${val}) da venda ${doc}.`);
      }
      usados.add(achado.id);
      casados.push(achado.id);
    }

    const { rows: alvo } = await db.query<{ id: number }>(
      `SELECT id FROM fabrica_pedidos
        WHERE cliente_id = $1 AND data = $2::date AND observacao = $3
        ORDER BY id LIMIT 1`,
      [clienteId, datas[0], `Importado de planilha (${origem})`]
    );
    resposta.pedidoAntesApagado = casados.length === itens.length;
    if (simulacao) {
      resposta.pedidoDepois = alvo[0]?.id ?? null;
      await db.query("ROLLBACK");
      return resposta;
    }

    let destino = alvo[0]?.id;
    if (!destino) {
      const { rows } = await db.query<{ id: number }>(
        `INSERT INTO fabrica_pedidos (cliente_id, data, status, observacao)
         SELECT $1, data, status, observacao FROM fabrica_pedidos WHERE id = $2
         RETURNING id`,
        [clienteId, pedidoAntes]
      );
      destino = rows[0].id;
    }
    await db.query("UPDATE fabrica_pedido_itens SET pedido_id = $1 WHERE id = ANY($2::int[])", [destino, casados]);
    await db.query(
      "UPDATE fabrica_venda_importada SET cliente_id = $1, pedido_id = $2 WHERE id = ANY($3::int[])",
      [clienteId, destino, vendas.map((v) => v.id)]
    );
    if (resposta.pedidoAntesApagado) {
      // as outras vendas do dia ja sairam: o pedido antigo ficou sem item nenhum
      const resto = await db.query(
        "SELECT 1 FROM fabrica_venda_importada WHERE pedido_id = $1 LIMIT 1",
        [pedidoAntes]
      );
      if (!resto.rowCount) await db.query("DELETE FROM fabrica_pedidos WHERE id = $1", [pedidoAntes]);
      else resposta.pedidoAntesApagado = false;
    }
    resposta.pedidoDepois = destino;
    await db.query("COMMIT");
    return resposta;
  } catch (err) {
    await db.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    db.release();
  }
}

export interface VendaRemovida {
  simulacao: boolean;
  documento: string;
  sku: string;
  quantidade: number;
  valor: number;
  pedidoId: number | null;
  itemApagado: number | null;
  pedidoApagado: boolean;
  motivo?: string;
}

/**
 * Tira do site uma linha de venda espelhada do Bling, quando ela saiu do
 * pedido do Bling (venda duplicada). So a linha inteira, nunca parte dela: a
 * linha importada e o item do pedido do site somem juntos, na mesma
 * transacao. Se o pedido do site ficar vazio, e apagado.
 */
export async function removerVendaImportada(
  documento: string,
  sku: string,
  simulacao = true,
  origem = "BLING"
): Promise<VendaRemovida> {
  const doc = documento.trim();
  const norm = (s: string | null) => (s ?? "").toUpperCase().replace(/[^A-Z0-9.]/g, "");
  if (!doc || !sku.trim()) throw new Error("Informe o pedido e o SKU.");

  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    const { rows } = await db.query<{
      id: number; pedido_id: number | null; sku: string | null; quantidade: string; valor: string;
    }>(
      `SELECT id, pedido_id, sku, quantidade, valor FROM fabrica_venda_importada
        WHERE origem = $1 AND documento = $2 FOR UPDATE`,
      [origem, doc]
    );
    const linhas = rows.filter((r) => norm(r.sku) === norm(sku));
    if (linhas.length !== 1)
      throw new Error(`A venda ${doc} tem ${linhas.length} linhas do SKU ${sku} no site; mexer a mao.`);
    const v = linhas[0];
    const q = Number(v.quantidade);
    const val = Number(v.valor);
    const resposta: VendaRemovida = {
      simulacao, documento: doc, sku, quantidade: q, valor: val,
      pedidoId: v.pedido_id, itemApagado: null, pedidoApagado: false,
    };
    if (v.pedido_id === null) throw new Error("A linha nao esta ligada a pedido do site.");

    const { rows: itens } = await db.query<{ id: number; quantidade: string; preco_unitario: string; sku: string }>(
      `SELECT i.id, i.quantidade, i.preco_unitario, p.sku
         FROM fabrica_pedido_itens i JOIN fabrica_produtos p ON p.id = i.produto_id
        WHERE i.pedido_id = $1 ORDER BY i.id`,
      [v.pedido_id]
    );
    const achado = itens.find(
      (i) => norm(i.sku) === norm(sku) &&
        Math.abs(Number(i.quantidade) - q) < 0.0005 &&
        Math.abs(Number(i.preco_unitario) * q - val) <= 0.05
    );
    if (!achado) throw new Error(`Nao achei no pedido ${v.pedido_id} do site o item ${sku} x${q}.`);
    resposta.itemApagado = achado.id;
    resposta.pedidoApagado = itens.length === 1;
    if (simulacao) {
      await db.query("ROLLBACK");
      return resposta;
    }
    await db.query("DELETE FROM fabrica_pedido_itens WHERE id = $1", [achado.id]);
    await db.query("DELETE FROM fabrica_venda_importada WHERE id = $1", [v.id]);
    if (resposta.pedidoApagado) {
      const resto = await db.query("SELECT 1 FROM fabrica_venda_importada WHERE pedido_id = $1 LIMIT 1", [v.pedido_id]);
      if (!resto.rowCount) await db.query("DELETE FROM fabrica_pedidos WHERE id = $1", [v.pedido_id]);
      else resposta.pedidoApagado = false;
    }
    await db.query("COMMIT");
    return resposta;
  } catch (err) {
    await db.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    db.release();
  }
}
