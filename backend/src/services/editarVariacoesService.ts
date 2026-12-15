import { pool } from "../db/pool";
import { definirSkusDasVariacoes, adicionarVariacaoNoItem, extrairSkuDoItem, MlItemFull } from "./mercadoLivreItems";
import { lojaDoMercadoLivre, lerItem, nomeDaVariacao, buscarAnuncio, custoDoSku, AnuncioEditavel } from "./editarAnuncioService";
import { normalizarSku } from "./financeiroService";

// Aba SKU do Editar anúncio: tirar cores (variações) de dentro de um anúncio.
// Nasceu em 15/12/2026, a pedido do Hudson: anúncio da Lumiere vendendo cor
// que não existe na Tabela de Preços (Brilhacor 3,6L Platina, Branco, Gelo e
// Laranja). Antes disso o painel não tinha como tirar uma cor; só dava pra
// excluir o anúncio inteiro.
//
// Como o Mercado Livre tira uma variação: PUT /items/{id} com a lista de
// variações SEM ela. As que ficam vão só com o id e não mudam (é o mesmo
// pedido que a troca de SKU por cor já faz, ver alterarSku). Não tem volta: se
// a cor for posta de novo, nasce como variação nova, com outro id e sem o
// histórico de vendas dela. Por isso:
// - a tela manda a lista de variações que ela via (base) e o servidor recusa
//   se o anúncio mudou no meio;
// - o anúncio não pode ficar sem cor nenhuma;
// - a variação inteira (como o Mercado Livre devolveu) vai pra
//   anuncio_variacoes_historico ANTES do pedido, pra saber o que existia;
// - depois do pedido o anúncio é relido, e só conta como tirada a cor que
//   sumiu de verdade.

type Variacao = MlItemFull["variations"][number];

export interface ResultadoTirarVariacoes {
  anuncio: AnuncioEditavel;
  tiradas: { id: number; nome: string; sku: string | null }[];
}

export interface HistoricoVariacao {
  id: number;
  lojaNome: string;
  itemId: string;
  titulo: string | null;
  variacaoId: string;
  nome: string | null;
  sku: string | null;
  estoque: number | null;
  vendidas: number | null;
  resultado: string;
  erro: string | null;
  usuarioNome: string | null;
  criadoEm: string;
}

function lerIds(valor: unknown, campo: string): number[] {
  if (!Array.isArray(valor) || valor.length === 0) throw new Error(`Faltou ${campo}.`);
  const ids = valor.map((v) => Number(v));
  if (ids.some((n) => !Number.isSafeInteger(n) || n <= 0)) throw new Error(`${campo} com código inválido.`);
  if (new Set(ids).size !== ids.length) throw new Error(`${campo} com código repetido.`);
  return ids;
}

function mesmaLista(a: number[], b: number[]): boolean {
  if (a.length !== b.length) return false;
  const x = [...a].sort((p, q) => p - q);
  const y = [...b].sort((p, q) => p - q);
  return x.every((v, i) => v === y[i]);
}

export async function tirarVariacoes(
  usuario: { id: number; nome: string },
  lojaId: number,
  itemId: string,
  corpo: { variacaoIds?: unknown; base?: unknown }
): Promise<ResultadoTirarVariacoes> {
  await lojaDoMercadoLivre(lojaId);
  if (!/^MLB\d+$/.test(itemId)) throw new Error("Código de anúncio inválido.");
  const aTirar = lerIds(corpo.variacaoIds, "a lista de cores pra tirar");
  const base = lerIds(corpo.base, "a lista de cores que a tela mostrava");

  // Relê na hora: o anúncio pode ter mudado desde que a tela abriu.
  const item = await lerItem(lojaId, itemId);
  const variacoes: Variacao[] = item.variations ?? [];
  if (variacoes.length === 0) throw new Error("Esse anúncio não tem cores dentro.");
  if (!mesmaLista(variacoes.map((v) => v.id), base)) {
    throw new Error("As cores desse anúncio mudaram desde que a tela abriu. Busque o anúncio de novo.");
  }
  const sai = variacoes.filter((v) => aTirar.includes(v.id));
  if (sai.length !== aTirar.length) throw new Error("Uma das cores marcadas não existe mais nesse anúncio. Busque de novo.");
  const fica = variacoes.filter((v) => !aTirar.includes(v.id));
  if (fica.length === 0) throw new Error("O anúncio não pode ficar sem nenhuma cor. Pra tirar todas, exclua o anúncio.");

  // Retrato antes de qualquer mudança. Se não der pra guardar, não tira.
  const linhas: number[] = [];
  for (const v of sai) {
    const { rows } = await pool.query<{ id: number }>(
      `INSERT INTO anuncio_variacoes_historico
         (loja_id, item_id, titulo, variacao_id, nome, sku, estoque, vendidas, retrato, resultado, usuario_id, usuario_nome)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'pedido', $10, $11)
       RETURNING id`,
      [
        lojaId,
        itemId,
        item.title,
        v.id,
        nomeDaVariacao(v),
        extrairSkuDoItem(v) ?? null,
        v.available_quantity ?? null,
        v.sold_quantity ?? null,
        JSON.stringify(v),
        usuario.id,
        usuario.nome,
      ]
    );
    linhas.push(rows[0].id);
  }

  const marcar = (resultado: string, erro: string | null, ids = linhas) =>
    pool.query(`UPDATE anuncio_variacoes_historico SET resultado = $1, erro = $2 WHERE id = ANY($3)`, [resultado, erro, ids]);

  try {
    await definirSkusDasVariacoes(
      lojaId,
      itemId,
      fica.map((v) => ({ id: v.id })),
      "O Mercado Livre não aceitou tirar as cores"
    );
  } catch (err) {
    await marcar("recusado", err instanceof Error ? err.message : String(err));
    throw err;
  }

  // Confere: só conta como tirada a cor que sumiu do anúncio.
  const depois = await lerItem(lojaId, itemId);
  const restantes = new Set((depois.variations ?? []).map((v) => v.id));
  const tiradas = sai.filter((v) => !restantes.has(v.id));
  const naoSairam = sai.filter((v) => restantes.has(v.id));
  const idDaLinha = (v: Variacao) => linhas[sai.indexOf(v)];
  if (tiradas.length > 0) await marcar("tirada", null, tiradas.map(idDaLinha));
  if (naoSairam.length > 0) {
    const msg = "O Mercado Livre recebeu o pedido, mas a cor continua no anúncio.";
    await marcar("nao_saiu", msg, naoSairam.map(idDaLinha));
    throw new Error(`${msg} Ainda está lá: ${naoSairam.map(nomeDaVariacao).join(", ")}. Confira em alguns minutos.`);
  }

  return {
    anuncio: await buscarAnuncio(lojaId, itemId),
    tiradas: tiradas.map((v) => ({ id: v.id, nome: nomeDaVariacao(v), sku: extrairSkuDoItem(v) ?? null })),
  };
}

// ---------------------------------------------------------------------------
// Adicionar uma cor (15/12/2026, pedido do Hudson: o Brilhacor 3,6L da Lumiere
// ficou sem o Vermelho óxido, que está na Tabela). A cor nova copia de uma
// cor que já existe no anúncio (o "modelo"): preço, estoque e fotos. Só muda
// a combinação (ex.: Acabamento · Cor) e o SKU. Regras:
// - o SKU novo tem que estar na Tabela de Preços (custo conhecido);
// - a combinação não pode repetir a de outra cor, nem o SKU;
// - como no tirar, a tela manda a lista de cores que via (base);
// - o pedido leva as cores que já existem só com o id (ficam intactas) e a
//   nova inteira; depois o anúncio é relido e só conta se a cor apareceu.

export interface ResultadoAdicionarVariacao {
  anuncio: AnuncioEditavel;
  adicionada: { id: number; nome: string; sku: string };
}

export async function adicionarVariacao(
  usuario: { id: number; nome: string },
  lojaId: number,
  itemId: string,
  corpo: { modeloId?: unknown; combinacao?: unknown; sku?: unknown; base?: unknown }
): Promise<ResultadoAdicionarVariacao> {
  await lojaDoMercadoLivre(lojaId);
  if (!/^MLB\d+$/.test(itemId)) throw new Error("Código de anúncio inválido.");
  const base = lerIds(corpo.base, "a lista de cores que a tela mostrava");
  const sku = typeof corpo.sku === "string" ? corpo.sku.trim() : "";
  if (!sku || sku.length > 100 || /[\r\n\t]/.test(sku)) throw new Error("Informe o SKU da cor nova.");
  if ((await custoDoSku(sku)) === null) throw new Error(`O SKU ${sku} não está na Tabela de Preços.`);
  const pedida = (typeof corpo.combinacao === "object" && corpo.combinacao !== null ? corpo.combinacao : {}) as Record<string, unknown>;

  const item = await lerItem(lojaId, itemId);
  const variacoes: Variacao[] = item.variations ?? [];
  if (variacoes.length === 0) throw new Error("Esse anúncio não tem cores dentro.");
  if (!mesmaLista(variacoes.map((v) => v.id), base)) {
    throw new Error("As cores desse anúncio mudaram desde que a tela abriu. Busque o anúncio de novo.");
  }
  const modelo = variacoes.find((v) => v.id === Number(corpo.modeloId));
  if (!modelo) throw new Error("Escolha de qual cor copiar preço, estoque e fotos.");

  const combinacao = (modelo.attribute_combinations ?? []).map((a) => {
    const valor = typeof pedida[a.id] === "string" ? (pedida[a.id] as string).trim() : "";
    if (!valor) throw new Error(`Preencha ${a.name ?? a.id}.`);
    return { id: a.id, name: a.name, value_name: valor };
  });
  const chave = (c: { id: string; value_name?: string | null }[]) =>
    c.map((a) => `${a.id}=${(a.value_name ?? "").trim().toLowerCase()}`).sort().join("|");
  if (variacoes.some((v) => chave(v.attribute_combinations ?? []) === chave(combinacao))) {
    throw new Error("Já existe uma cor com essa combinação nesse anúncio.");
  }
  if (variacoes.some((v) => normalizarSku(extrairSkuDoItem(v) ?? "") === normalizarSku(sku))) {
    throw new Error(`Já existe uma cor com o SKU ${sku} nesse anúncio.`);
  }

  const nova = {
    attribute_combinations: combinacao.map((a) => ({ id: a.id, value_name: a.value_name })),
    price: modelo.price,
    available_quantity: modelo.available_quantity,
    picture_ids: modelo.picture_ids ?? [],
    attributes: [{ id: "SELLER_SKU", value_name: sku }],
  };
  const nome = combinacao.map((a) => a.value_name).join(" · ");
  const { rows } = await pool.query<{ id: number }>(
    `INSERT INTO anuncio_variacoes_historico
       (loja_id, item_id, titulo, variacao_id, nome, sku, estoque, vendidas, retrato, resultado, usuario_id, usuario_nome)
     VALUES ($1, $2, $3, 0, $4, $5, $6, 0, $7, 'adicionar', $8, $9)
     RETURNING id`,
    [lojaId, itemId, item.title, nome, sku, nova.available_quantity, JSON.stringify({ ...nova, copiadaDe: modelo.id }), usuario.id, usuario.nome]
  );
  const linha = rows[0].id;
  const marcar = (resultado: string, erro: string | null, variacaoId = 0) =>
    pool.query(`UPDATE anuncio_variacoes_historico SET resultado = $1, erro = $2, variacao_id = $3 WHERE id = $4`, [
      resultado,
      erro,
      variacaoId,
      linha,
    ]);

  try {
    await adicionarVariacaoNoItem(lojaId, itemId, variacoes.map((v) => v.id), nova);
  } catch (err) {
    await marcar("recusado", err instanceof Error ? err.message : String(err));
    throw err;
  }

  const depois = await lerItem(lojaId, itemId);
  const criada = (depois.variations ?? []).find(
    (v) => !variacoes.some((x) => x.id === v.id) && normalizarSku(extrairSkuDoItem(v) ?? "") === normalizarSku(sku)
  );
  if (!criada) {
    const msg = "O Mercado Livre recebeu o pedido, mas a cor nova não apareceu no anúncio.";
    await marcar("nao_entrou", msg);
    throw new Error(`${msg} Confira em alguns minutos.`);
  }
  await marcar("adicionada", null, criada.id);
  return { anuncio: await buscarAnuncio(lojaId, itemId), adicionada: { id: criada.id, nome: nomeDaVariacao(criada), sku } };
}

export async function listarHistoricoVariacoes(lojasPermitidas?: number[]): Promise<HistoricoVariacao[]> {
  const { rows } = await pool.query<{
    id: number;
    loja_nome: string;
    item_id: string;
    titulo: string | null;
    variacao_id: string;
    nome: string | null;
    sku: string | null;
    estoque: number | null;
    vendidas: number | null;
    resultado: string;
    erro: string | null;
    usuario_nome: string | null;
    criado_em: Date;
  }>(
    `SELECT h.id, l.nome AS loja_nome, h.item_id, h.titulo, h.variacao_id, h.nome, h.sku, h.estoque, h.vendidas,
            h.resultado, h.erro, h.usuario_nome, h.criado_em
     FROM anuncio_variacoes_historico h
     JOIN lojas l ON l.id = h.loja_id
     WHERE $1::int[] IS NULL OR h.loja_id = ANY($1)
     ORDER BY h.id DESC
     LIMIT 50`,
    [lojasPermitidas ?? null]
  );
  return rows.map((r) => ({
    id: r.id,
    lojaNome: r.loja_nome,
    itemId: r.item_id,
    titulo: r.titulo,
    variacaoId: r.variacao_id,
    nome: r.nome,
    sku: r.sku,
    estoque: r.estoque,
    vendidas: r.vendidas,
    resultado: r.resultado,
    erro: r.erro,
    usuarioNome: r.usuario_nome,
    criadoEm: r.criado_em.toISOString(),
  }));
}
