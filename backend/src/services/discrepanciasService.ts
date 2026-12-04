import { pool } from "../db/pool";
import { listLojas } from "./tokenStore";
import {
  extrairItemIdDaUrl,
  extrairCatalogoDaUrl,
  getItemFullComToken,
  resolverItemIdPorUserProduct,
  extrairSkuDoItem,
  type MlItemFull,
  type IdentificadorAnuncio,
} from "./mercadoLivreItems";
import { listarVendasFinanceiras, normalizarSku } from "./financeiroService";
import { listarProdutos } from "./produtosService";
import { listarAnunciosDeCatalogoAtivos } from "./mercadoLivreApi";

// Mesmo padrão de "tentar o token de cada loja até achar a dona" já usado
// (duplicado, não exportado) em clonarAnuncioService.ts e
// agenteImagensAnuncioService.ts — reimplementado aqui pelo mesmo motivo dos
// dois: não arriscar mexer num módulo já testado só pra compartilhar uma
// função pequena. Como bônus, quem tem o token que funciona É a loja dona —
// não precisa de nenhuma outra lógica pra "achar a loja".
async function encontrarLojaDoAnuncio(identificador: IdentificadorAnuncio): Promise<{ lojaId: number; item: MlItemFull }> {
  const lojas = (await listLojas()).filter((l) => l.ml_user_id !== null);

  for (const loja of lojas) {
    try {
      if (identificador.tipo === "user_product") {
        const itemId = await resolverItemIdPorUserProduct(loja.id, loja.ml_user_id as number, identificador.id);
        if (!itemId) continue;
        return { lojaId: loja.id, item: await getItemFullComToken(loja.id, itemId) };
      }
      return { lojaId: loja.id, item: await getItemFullComToken(loja.id, identificador.id) };
    } catch {
      // não é dessa loja, tenta a próxima
    }
  }

  throw new Error("Esse anúncio não pertence a nenhuma das nossas lojas — confira o link.");
}

// ---------------------------------------------------------------------------
// Link de página de catálogo
//
// Quem abre um anúncio de catálogo como comprador cai em
// "mercadolivre.com.br/<nome>/p/MLB123", e é esse link que a pessoa cola. O
// código ali é o da PÁGINA, dividida por todos os vendedores — não é de
// anúncio nenhum, então a busca "de quem é esse MLB" nunca achava dono e a
// tela respondia que o anúncio não era nosso. Achado com a Imperium Collor,
// que tem bastante anúncio em catálogo: até então nenhuma discrepância tinha
// sido cadastrada por link de catálogo, de loja nenhuma.
//
// O Mercado Livre não diz quem vende numa página: /products/{id}/items dá 403
// (PolicyAgent), /products/{id} vem com buy_box_winner nulo e o filtro
// catalog_product_id em /users/{id}/items/search é ignorado (devolve a loja
// inteira). O caminho que sobra é o inverso: listar os anúncios de catálogo
// de cada loja nossa (são poucos) e ver quais apontam pra página do link.
// ---------------------------------------------------------------------------

export interface OpcaoDeLoja {
  lojaId: number;
  lojaNome: string;
  mlb: string;
  preco: number;
  // "Clássico" / "Premium", pra separar dois anúncios da mesma loja na mesma página
  tipo: string | null;
}

// A página de catálogo tem anúncio de mais de uma loja nossa e o link não diz
// qual a pessoa estava vendo. A rota devolve as opções e a tela pergunta.
export class EscolhaDeLojaNecessaria extends Error {
  opcoes: OpcaoDeLoja[];
  constructor(opcoes: OpcaoDeLoja[]) {
    super("Essa página de catálogo tem anúncio de mais de uma loja nossa. Escolha de qual é a discrepância.");
    this.opcoes = opcoes;
  }
}

const TTL_CATALOGO_MS = 15 * 60 * 1000;
const NOME_TIPO_ANUNCIO: Record<string, string> = { gold_special: "Clássico", gold_pro: "Premium" };

type AnuncioDeCatalogo = Omit<OpcaoDeLoja, "lojaId" | "lojaNome">;
const cacheCatalogoPorLoja = new Map<number, { em: number; porPagina: Map<string, AnuncioDeCatalogo[]> }>();

async function catalogoDaLoja(lojaId: number, mlUserId: number, ignorarCache: boolean): Promise<Map<string, AnuncioDeCatalogo[]>> {
  const guardado = cacheCatalogoPorLoja.get(lojaId);
  if (!ignorarCache && guardado && Date.now() - guardado.em < TTL_CATALOGO_MS) return guardado.porPagina;

  const itens = await listarAnunciosDeCatalogoAtivos(lojaId, mlUserId);
  const porPagina = new Map<string, AnuncioDeCatalogo[]>();
  for (const item of itens) {
    if (!item.catalog_product_id) continue;
    const lista = porPagina.get(item.catalog_product_id) ?? [];
    lista.push({
      mlb: item.id,
      preco: item.price,
      tipo: item.listing_type_id ? NOME_TIPO_ANUNCIO[item.listing_type_id] ?? null : null,
    });
    porPagina.set(item.catalog_product_id, lista);
  }
  cacheCatalogoPorLoja.set(lojaId, { em: Date.now(), porPagina });
  return porPagina;
}

async function anunciosNossosNaPagina(produtoId: string, ignorarCache = false): Promise<OpcaoDeLoja[]> {
  const lojas = (await listLojas()).filter((l) => l.ml_user_id !== null);
  let usouCache = false;
  const porLoja = await Promise.all(
    lojas.map(async (loja): Promise<OpcaoDeLoja[]> => {
      try {
        const guardado = cacheCatalogoPorLoja.get(loja.id);
        if (!ignorarCache && guardado && Date.now() - guardado.em < TTL_CATALOGO_MS) usouCache = true;
        const porPagina = await catalogoDaLoja(loja.id, loja.ml_user_id as number, ignorarCache);
        return (porPagina.get(produtoId) ?? []).map((a) => ({ lojaId: loja.id, lojaNome: loja.nome, ...a }));
      } catch (err) {
        // loja com token vencido não pode derrubar a busca nas outras
        console.error(`Discrepâncias: falha ao ler o catálogo da loja ${loja.id}:`, err);
        return [];
      }
    })
  );
  // A mesma loja às vezes tem vários anúncios iguais na mesma página (mesmo
  // preço e tipo). Pra discrepância de preço tanto faz qual deles — fica um só,
  // senão a tela perguntaria entre opções idênticas.
  const vistos = new Set<string>();
  const achados = porLoja
    .flat()
    .sort((a, b) => a.preco - b.preco || a.lojaId - b.lojaId || a.mlb.localeCompare(b.mlb))
    .filter((a) => {
      const chave = `${a.lojaId}|${a.preco}|${a.tipo}`;
      if (vistos.has(chave)) return false;
      vistos.add(chave);
      return true;
    });
  // Anúncio que entrou em catálogo depois da última leitura: relê uma vez
  // antes de dizer que não é nosso.
  if (achados.length === 0 && usouCache) return anunciosNossosNaPagina(produtoId, true);
  return achados;
}

// null quando nenhuma loja nossa vende nessa página.
async function localizarPelaPagina(produtoId: string): Promise<{ lojaId: number; item: MlItemFull } | null> {
  const opcoes = await anunciosNossosNaPagina(produtoId);
  if (opcoes.length === 0) return null;
  if (opcoes.length > 1) throw new EscolhaDeLojaNecessaria(opcoes);
  return { lojaId: opcoes[0].lojaId, item: await getItemFullComToken(opcoes[0].lojaId, opcoes[0].mlb) };
}

export interface EscolhaDeAnuncio {
  lojaId: number;
  mlb: string;
}

async function localizarAnuncio(link: string, escolha?: EscolhaDeAnuncio): Promise<{ lojaId: number; item: MlItemFull }> {
  // Resposta da pergunta "de qual loja?". O token de uma loja só lê anúncio
  // dela mesma, então não tem como a escolha apontar pra anúncio de fora.
  if (escolha) {
    try {
      return { lojaId: escolha.lojaId, item: await getItemFullComToken(escolha.lojaId, escolha.mlb) };
    } catch {
      throw new Error("Não consegui abrir o anúncio escolhido. Cole o link de novo e tente outra vez.");
    }
  }

  const catalogo = await extrairCatalogoDaUrl(link);
  if (catalogo) {
    if (catalogo.itemIdNoLink) {
      try {
        return await encontrarLojaDoAnuncio({ tipo: "item", id: catalogo.itemIdNoLink });
      } catch {
        // o anúncio em destaque no link é de concorrente; segue pela página
      }
    }
    const achado = await localizarPelaPagina(catalogo.produtoId);
    if (achado) return achado;
    throw new Error(
      "Esse link é de uma página de catálogo do Mercado Livre e nenhuma das nossas lojas tem anúncio ativo nela — confira o link."
    );
  }

  const identificador = await extrairItemIdDaUrl(link);
  try {
    return await encontrarLojaDoAnuncio(identificador);
  } catch (err) {
    // Código de página de catálogo colado sem o "/p/" (só o MLB, por exemplo)
    // parece código de anúncio e não acha dono: tenta como página antes de recusar.
    if (identificador.tipo !== "item") throw err;
    const achado = await localizarPelaPagina(identificador.id);
    if (!achado) throw err;
    return achado;
  }
}

export interface Discrepancia {
  id: number;
  usuarioId: number | null;
  usuarioNome: string | null;
  lojaId: number | null;
  lojaNome: string | null;
  link: string;
  mlb: string;
  sku: string | null;
  titulo: string | null;
  preco: number | null;
  criadoEm: string;
  resposta: string | null;
}

interface LinhaDiscrepancia {
  id: number;
  usuario_id: number | null;
  usuario_nome: string | null;
  loja_id: number | null;
  loja_nome: string | null;
  link: string;
  mlb: string;
  sku: string | null;
  titulo: string | null;
  preco: string | null;
  criado_em: string;
  resposta: string | null;
}

function linhaParaDiscrepancia(r: LinhaDiscrepancia): Discrepancia {
  return {
    id: r.id,
    usuarioId: r.usuario_id,
    usuarioNome: r.usuario_nome,
    lojaId: r.loja_id,
    lojaNome: r.loja_nome,
    link: r.link,
    mlb: r.mlb,
    sku: r.sku,
    titulo: r.titulo,
    preco: r.preco !== null ? Number(r.preco) : null,
    criadoEm: r.criado_em,
    resposta: r.resposta,
  };
}

const SELECT_BASE = `
  SELECT d.id, d.usuario_id, u.nome AS usuario_nome, d.loja_id, l.nome AS loja_nome,
         d.link, d.mlb, d.sku, d.titulo, d.preco, d.criado_em, d.resposta
  FROM discrepancias d
  LEFT JOIN usuarios u ON u.id = d.usuario_id
  LEFT JOIN lojas l ON l.id = d.loja_id
`;

// Anúncio com variações (cor/tamanho) não tem SELLER_SKU no nível do item —
// cada variação tem o seu. Sem esse fallback, todo anúncio com variação
// salvava sku=null mesmo tendo preço cadastrado normalmente (achado ao vivo
// comparando com vendas reais: a margem batia usando o SKU da venda, mas o
// preço oficial não achava nada porque nunca tinha um SKU pra procurar).
// Não sabemos qual variação exata o usuário viu como discrepante (o link
// não carrega isso), então usa a primeira variação como aproximação — não é
// perfeito, mas é muito melhor que sku=null pra toda a família de cores.
function extrairSkuComFallback(item: MlItemFull): string | null {
  return extrairSkuDoItem(item) ?? (item.variations?.[0] ? extrairSkuDoItem(item.variations[0]) ?? null : null);
}

export async function registrarDiscrepancia(
  usuarioId: number,
  link: string,
  escolha?: EscolhaDeAnuncio
): Promise<Discrepancia> {
  const { lojaId, item } = await localizarAnuncio(link, escolha);
  const sku = extrairSkuComFallback(item);

  const { rows } = await pool.query<{ id: number }>(
    `INSERT INTO discrepancias (usuario_id, loja_id, link, mlb, sku, titulo, preco)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING id`,
    [usuarioId, lojaId, link, item.id, sku, item.title, item.price]
  );

  const { rows: linhas } = await pool.query<LinhaDiscrepancia>(`${SELECT_BASE} WHERE d.id = $1`, [rows[0].id]);
  return linhaParaDiscrepancia(linhas[0]);
}

// Correção pontual pras linhas já cadastradas antes do fallback de variação
// existir (ver extrairSkuComFallback) — já sabemos a loja de cada uma, não
// precisa procurar em todas. Rodar uma vez e remover depois.
export async function recalcularSkusFaltantes(): Promise<{ corrigidas: number; falhas: number }> {
  const { rows } = await pool.query<{ id: number; loja_id: number; mlb: string }>(
    "SELECT id, loja_id, mlb FROM discrepancias WHERE sku IS NULL AND loja_id IS NOT NULL"
  );

  let corrigidas = 0;
  let falhas = 0;
  for (const r of rows) {
    try {
      const item = await getItemFullComToken(r.loja_id, r.mlb);
      const sku = extrairSkuComFallback(item);
      if (sku !== null) {
        await pool.query("UPDATE discrepancias SET sku = $1 WHERE id = $2", [sku, r.id]);
        corrigidas++;
      }
    } catch (err) {
      console.error(`recalcularSkusFaltantes: falha na discrepância ${r.id}:`, err);
      falhas++;
    }
  }
  return { corrigidas, falhas };
}

export async function listarDiscrepancias(): Promise<Discrepancia[]> {
  const { rows } = await pool.query<LinhaDiscrepancia>(`${SELECT_BASE} ORDER BY d.criado_em DESC`);
  return rows.map(linhaParaDiscrepancia);
}

// Toda exclusão vira "corrigido" — na prática é assim que o módulo é usado:
// quem exclui já resolveu o preço na loja, não fica reabrindo o caso depois
// (confirmado com o dono). Grava uma cópia em discrepancias_corrigidas ANTES
// de apagar, numa transação — se um dia precisar separar "corrigido de
// verdade" de "cadastro errado/duplicado", é aqui que entra essa distinção.
export async function excluirDiscrepancia(id: number, usuarioId: number, ehAdmin: boolean): Promise<void> {
  const condicao = ehAdmin ? "id = $1" : "id = $1 AND usuario_id = $2";
  const params = ehAdmin ? [id] : [id, usuarioId];

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query<{
      mlb: string;
      sku: string | null;
      titulo: string | null;
      link: string;
      loja_id: number | null;
      preco: string | null;
    }>(`SELECT mlb, sku, titulo, link, loja_id, preco FROM discrepancias WHERE ${condicao}`, params);
    if (rows.length === 0) {
      throw new Error("Discrepância não encontrada ou sem permissão pra excluir essa aqui.");
    }
    const d = rows[0];
    await client.query(
      `INSERT INTO discrepancias_corrigidas (mlb, sku, titulo, link, loja_id, preco, usuario_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [d.mlb, d.sku, d.titulo, d.link, d.loja_id, d.preco, usuarioId]
    );
    await client.query(`DELETE FROM discrepancias WHERE ${condicao}`, params);
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

export interface DiscrepanciaCorrigida {
  id: number;
  mlb: string;
  sku: string | null;
  titulo: string | null;
  link: string;
  lojaId: number | null;
  lojaNome: string | null;
  preco: number | null;
  usuarioNome: string | null;
  corrigidoEm: string;
}

interface LinhaDiscrepanciaCorrigida {
  id: number;
  mlb: string;
  sku: string | null;
  titulo: string | null;
  link: string;
  loja_id: number | null;
  loja_nome: string | null;
  preco: string | null;
  usuario_nome: string | null;
  corrigido_em: string;
}

export async function listarDiscrepanciasCorrigidas(): Promise<DiscrepanciaCorrigida[]> {
  const { rows } = await pool.query<LinhaDiscrepanciaCorrigida>(
    `SELECT c.id, c.mlb, c.sku, c.titulo, c.link, c.loja_id, l.nome AS loja_nome, c.preco, u.nome AS usuario_nome, c.corrigido_em
     FROM discrepancias_corrigidas c
     LEFT JOIN lojas l ON l.id = c.loja_id
     LEFT JOIN usuarios u ON u.id = c.usuario_id
     ORDER BY c.corrigido_em DESC`
  );
  return rows.map((r) => ({
    id: r.id,
    mlb: r.mlb,
    sku: r.sku,
    titulo: r.titulo,
    link: r.link,
    lojaId: r.loja_id,
    lojaNome: r.loja_nome,
    preco: r.preco !== null ? Number(r.preco) : null,
    usuarioNome: r.usuario_nome,
    corrigidoEm: r.corrigido_em,
  }));
}

// Sem restrição de dono — mesmo espírito aberto do resto do módulo. É a
// loja apontada quem deveria responder, mas não temos como checar "esse
// usuário representa essa loja" no sistema hoje.
export async function responderDiscrepancia(id: number, resposta: string): Promise<void> {
  const { rowCount } = await pool.query("UPDATE discrepancias SET resposta = $1 WHERE id = $2", [resposta, id]);
  if (rowCount === 0) {
    throw new Error("Discrepância não encontrada.");
  }
}

export interface VendaRecente {
  margemPercentual: number | null;
  dataVenda: string;
  valorUnitario: number;
}

const DIAS_JANELA_MARGEM = 90;
const DIAS_JANELA_CONTAGEM = 30;
const MAX_VENDAS_RECENTES = 3;

export interface ResultadoUltimasVendas {
  vendas: VendaRecente[];
  totalUltimos30Dias: number;
}

// Reaproveita listarVendasFinanceiras (financeiroService.ts) em vez de
// duplicar a fórmula de margem — mesma fonte usada no Feed de vendas,
// inclusive o cache de 15min por loja+janela (então várias discrepâncias da
// mesma loja reaproveitam a mesma busca depois da primeira). Não guarda
// nada no banco — é buscado ao vivo, igual o resto do Financeiro nunca
// guarda margem, sempre recalcula. Janela de 90 dias cobre o "últimas
// vendas" (item de giro mais lento); a contagem de 30 dias é só um corte
// dentro desse mesmo resultado, sem precisar de uma busca à parte.
export async function buscarUltimasVendas(lojaId: number, mlb: string): Promise<ResultadoUltimasVendas> {
  const hoje = new Date();
  const inicio = new Date(hoje.getTime() - DIAS_JANELA_MARGEM * 24 * 60 * 60 * 1000);
  const corte30Dias = new Date(hoje.getTime() - DIAS_JANELA_CONTAGEM * 24 * 60 * 60 * 1000);
  const dataInicio = inicio.toISOString().slice(0, 10);
  const dataFim = hoje.toISOString().slice(0, 10);

  const { vendas } = await listarVendasFinanceiras(lojaId, undefined, dataInicio, dataFim);
  const vendasDoItem = vendas
    .filter((v) => v.itemId === mlb)
    .sort((a, b) => new Date(b.dataCriacao).getTime() - new Date(a.dataCriacao).getTime());

  return {
    vendas: vendasDoItem
      .slice(0, MAX_VENDAS_RECENTES)
      .map((v) => ({ margemPercentual: v.margemPercentual, dataVenda: v.dataCriacao, valorUnitario: v.valorUnitario })),
    totalUltimos30Dias: vendasDoItem.filter((v) => new Date(v.dataCriacao).getTime() >= corte30Dias.getTime()).length,
  };
}

export interface PrecoOficial {
  classico: number;
  premium: number;
  shopee: number;
}

// Preço "combinado" oficial vem da mesma planilha de produtos usada no
// Financeiro (custo) — mesmo SKU master, mesma normalização (acento/
// maiúsculas) já usada lá, pra bater com o SKU real do anúncio.
export async function buscarPrecoOficial(sku: string | null): Promise<PrecoOficial | null> {
  if (!sku) return null;
  const produtos = await listarProdutos();
  const produto = produtos.find((p) => normalizarSku(p.sku) === normalizarSku(sku));
  if (!produto) return null;
  return { classico: produto.precoClassico, premium: produto.precoPremium, shopee: produto.precoShopee };
}

export interface RankingUsuarioDiscrepancias {
  usuarioId: number;
  nome: string;
  quantidade: number;
}

export interface LojaMaisDiscrepante {
  lojaId: number;
  nome: string;
  quantidade: number;
}

export interface RankingDiscrepancias {
  usuarios: RankingUsuarioDiscrepancias[];
  lojaMaisDiscrepante: LojaMaisDiscrepante | null;
}

export async function buscarRankingDiscrepancias(): Promise<RankingDiscrepancias> {
  const { rows: usuariosRows } = await pool.query<{ usuario_id: number; nome: string; quantidade: string }>(
    `SELECT u.id AS usuario_id, u.nome, COUNT(*) AS quantidade
     FROM discrepancias d
     JOIN usuarios u ON u.id = d.usuario_id
     GROUP BY u.id, u.nome
     ORDER BY quantidade DESC
     LIMIT 3`
  );

  const { rows: lojaRows } = await pool.query<{ loja_id: number; nome: string; quantidade: string }>(
    `SELECT l.id AS loja_id, l.nome, COUNT(*) AS quantidade
     FROM discrepancias d
     JOIN lojas l ON l.id = d.loja_id
     GROUP BY l.id, l.nome
     ORDER BY quantidade DESC
     LIMIT 1`
  );

  return {
    usuarios: usuariosRows.map((r) => ({ usuarioId: r.usuario_id, nome: r.nome, quantidade: Number(r.quantidade) })),
    lojaMaisDiscrepante:
      lojaRows.length > 0
        ? { lojaId: lojaRows[0].loja_id, nome: lojaRows[0].nome, quantidade: Number(lojaRows[0].quantidade) }
        : null,
  };
}
