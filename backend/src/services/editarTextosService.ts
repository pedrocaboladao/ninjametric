import axios from "axios";
import { randomUUID } from "crypto";
import { pool } from "../db/pool";
import { getValidAccessToken } from "./tokenStore";
import {
  getAtributosDaCategoria,
  lerFamiliaEFicha,
  listarFamiliaUserProducts,
  resolverItemIdPorUserProduct,
  atualizarFichaDoItem,
  trocarDescricaoDoItem,
  trocarTituloDoItem,
  setItemDescription,
  MlItemFull,
  MlAttribute,
  MlCategoryAttribute,
} from "./mercadoLivreItems";
import { lojaDoMercadoLivre, descobrirItemId, lerItem } from "./editarAnuncioService";

// Abas "Título", "Descrição" e "Ficha técnica" da tela Editar anúncio.
//
// As rotas de conteúdo que já existiam (GET/PUT /api/editar-anuncio/conteudo,
// em editarAnuncioService.ts) continuam como estão, pra quem roda por script.
// Aqui fica o que a TELA precisa a mais: o que cada campo da ficha aceita, as
// outras cores da família, o histórico do antes e depois e as travas.
//
// O que não é óbvio:
// - Na família (cada cor é um anúncio), quem junta as cores é o Mercado Livre:
//   mesmo nome de família e mesmo valor nos campos PARENT_PK. Trocar o título ou
//   um desses campos em UMA cor só a tira da família. Por isso essas duas trocas
//   vão sempre em todas as cores, e a cor aberta na tela vai primeiro: se o
//   Mercado Livre recusar nela, as outras não são tocadas.
// - Campo CHILD_PK (cor, acabamento...) é o que diferencia uma cor da outra:
//   muda só no anúncio aberto, nunca é copiado pras outras cores.
// - Tudo é relido depois de gravar: o Mercado Livre às vezes aceita o pedido e
//   ignora o campo.

const ML_API_BASE = "https://api.mercadolibre.com";
const LIMITE_TITULO_PADRAO = 60;
const LIMITE_DESCRICAO_PADRAO = 50000;
const LIMITE_VALOR_FICHA = 255;
// Fora da ficha da tela: o SKU tem aba própria e o código de barras tem regra
// própria no Mercado Livre (o clonador é quem lida com ele).
const CAMPOS_FORA_DA_FICHA = new Set(["SELLER_SKU", "GTIN"]);

export type PapelDoCampo = "define_familia" | "identifica_cor" | "da_cor" | "geral";
export type TipoDoCampo = "lista" | "sim_nao" | "texto" | "numero" | "numero_unidade";

export interface CampoDaFicha {
  id: string;
  nome: string;
  // Como está no anúncio agora (vários valores vêm separados por vírgula).
  valor: string | null;
  tipo: TipoDoCampo;
  // Valores que a categoria aceita (lista fechada) ou sugere (texto livre).
  opcoes: string[];
  unidades: string[];
  variosValores: boolean;
  obrigatorio: boolean;
  papel: PapelDoCampo;
}

export interface CorDaFamilia {
  itemId: string;
  cor: string;
  status: string | null;
  atual: boolean;
}

export interface TextosDoAnuncio {
  lojaId: number;
  lojaNome: string;
  itemId: string;
  foto: string | null;
  status: string | null;
  vendidos: number;
  // O texto que se edita: na família é o nome da família (o Mercado Livre monta
  // o título de cada cor a partir dele); fora dela é o título do anúncio.
  titulo: string;
  // O título como aparece no anúncio aberto.
  tituloNoAr: string;
  emFamilia: boolean;
  catalogo: boolean;
  limiteTitulo: number;
  descricao: string;
  limiteDescricao: number;
  ficha: CampoDaFicha[];
  // Todas as cores da família, a aberta incluída. Fora de família, só ela.
  familia: CorDaFamilia[];
}

export type CampoEditado = "titulo" | "descricao" | "ficha";

export interface PedidoDeTextos {
  campo: CampoEditado;
  titulo?: string;
  descricao?: string;
  ficha?: Array<{ id: string; valor: string }>;
  // O que a tela tinha na frente quando a pessoa editou. Se o anúncio mudou
  // nesse meio tempo, a gravação é recusada em vez de passar por cima.
  base?: { titulo?: string; descricao?: string; ficha?: Record<string, string | null> };
  // Descrição e campos gerais da ficha: copiar também pras outras cores.
  todasAsCores?: boolean;
}

export interface ResultadoDaCor {
  itemId: string;
  cor: string;
  ok: boolean;
  // Já estava com o valor pedido: nada foi enviado pra esse anúncio.
  semMudanca?: boolean;
  // "ok" com aviso = o Mercado Livre aceitou, mas a releitura não bateu.
  aviso?: string;
  erro?: string;
}

export interface HistoricoDeTextos {
  id: number;
  lojaId: number;
  lojaNome: string;
  itemId: string;
  campo: CampoEditado;
  antes: unknown;
  depois: unknown;
  loteId: string | null;
  usuarioNome: string | null;
  criadoEm: string;
}

type DefinicaoDoCampo = MlCategoryAttribute & { allowed_units?: Array<{ id?: string; name?: string }> };

async function emGrupos<T, R>(itens: T[], limite: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const saida: R[] = new Array(itens.length);
  let proximo = 0;
  async function trabalhador() {
    while (proximo < itens.length) {
      const i = proximo++;
      saida[i] = await fn(itens[i]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limite, itens.length) }, trabalhador));
  return saida;
}

function mensagem(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function igualSemFrescura(a: string | null, b: string | null): boolean {
  const limpar = (v: string | null) =>
    (v ?? "")
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .toLowerCase()
      .replace(/\s*,\s*/g, ",")
      .replace(/\s+/g, " ")
      .trim();
  return limpar(a) === limpar(b);
}

function limparDescricao(texto: string): string {
  return texto.replace(/\r\n?/g, "\n").trim();
}

// Diferente de getItemDescriptionComToken, que devolve "" em qualquer falha:
// aqui uma leitura que falhou não pode parecer "anúncio sem descrição", porque
// a tela mostraria a caixa vazia e a pessoa gravaria por cima sem ver o texto.
async function lerDescricao(lojaId: number, itemId: string): Promise<string> {
  const accessToken = await getValidAccessToken(lojaId);
  try {
    const { data } = await axios.get<{ plain_text?: string }>(`${ML_API_BASE}/items/${itemId}/description`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    return limparDescricao(data.plain_text ?? "");
  } catch (err) {
    if (axios.isAxiosError(err) && err.response?.status === 404) return "";
    throw new Error(`Não consegui ler a descrição do anúncio ${itemId} no Mercado Livre. Tente de novo.`);
  }
}

const cacheLimites = new Map<string, { titulo: number; descricao: number }>();

async function limitesDaCategoria(categoryId: string): Promise<{ titulo: number; descricao: number }> {
  const emCache = cacheLimites.get(categoryId);
  if (emCache) return emCache;
  try {
    const { data } = await axios.get<{ settings?: { max_title_length?: number; max_description_length?: number } }>(
      `${ML_API_BASE}/categories/${categoryId}`
    );
    const limites = {
      titulo: data.settings?.max_title_length || LIMITE_TITULO_PADRAO,
      descricao: data.settings?.max_description_length || LIMITE_DESCRICAO_PADRAO,
    };
    cacheLimites.set(categoryId, limites);
    return limites;
  } catch {
    // Sem a categoria, vale o limite conhecido — o Mercado Livre confere de novo.
    return { titulo: LIMITE_TITULO_PADRAO, descricao: LIMITE_DESCRICAO_PADRAO };
  }
}

function valorDoCampo(a: MlAttribute | undefined): string | null {
  if (!a) return null;
  const nomes = (a.values ?? []).map((v) => v.name).filter((n): n is string => Boolean(n));
  if (nomes.length > 1) return nomes.join(", ");
  return a.value_name ?? nomes[0] ?? null;
}

function tipoDoCampo(d: DefinicaoDoCampo): TipoDoCampo {
  if (d.value_type === "list") return "lista";
  if (d.value_type === "boolean") return "sim_nao";
  if (d.value_type === "number_unit") return "numero_unidade";
  if (d.value_type === "number") return "numero";
  return "texto";
}

function papelDoCampo(d: DefinicaoDoCampo): PapelDoCampo {
  if (d.hierarchy === "PARENT_PK") return "define_familia";
  if (d.hierarchy === "CHILD_PK") return "identifica_cor";
  if (d.hierarchy === "CHILD_DEPENDENT") return "da_cor";
  return "geral";
}

// Campos da ficha que a tela mostra: os que o Mercado Livre mostra ao vendedor
// (nem escondidos, nem só de leitura). Em anúncio com as variações dentro, os
// campos que moram em cada variação (cor e afins) ficam de fora: mexer neles é
// mexer nas variações, que não é assunto desta tela.
function definicoesEditaveis(item: MlItemFull, definicoes: DefinicaoDoCampo[]): DefinicaoDoCampo[] {
  const variacoes = item.variations ?? [];
  const dasVariacoes = new Set(variacoes.flatMap((v) => (v.attribute_combinations ?? []).map((a) => a.id)));
  return definicoes.filter((d) => {
    const tags = d.tags ?? {};
    if (tags.hidden || tags.read_only || CAMPOS_FORA_DA_FICHA.has(d.id)) return false;
    if (variacoes.length > 0 && (dasVariacoes.has(d.id) || tags.variation_attribute || tags.allow_variations)) return false;
    return true;
  });
}

function montarFicha(item: MlItemFull, definicoes: DefinicaoDoCampo[]): CampoDaFicha[] {
  const doAnuncio = new Map((item.attributes ?? []).map((a) => [a.id, a]));
  return definicoesEditaveis(item, definicoes).map((d) => ({
    id: d.id,
    nome: d.name,
    valor: valorDoCampo(doAnuncio.get(d.id)),
    tipo: tipoDoCampo(d),
    opcoes: (d.values ?? []).map((v) => v.name),
    unidades: (d.allowed_units ?? []).map((u) => u.name ?? u.id ?? "").filter(Boolean),
    variosValores: Boolean(d.tags?.multivalued),
    obrigatorio: Boolean(d.tags?.required),
    papel: papelDoCampo(d),
  }));
}

// Nome da cor pra mostrar na tela: os campos que diferenciam uma cor da outra
// (CHILD_PK), juntos. Em tintas costuma ser "Cor · Acabamento".
export function nomeDaCor(atributos: MlAttribute[], definicoes: MlCategoryAttribute[], reserva: string): string {
  const queDiferenciam = new Set(definicoes.filter((d) => d.hierarchy === "CHILD_PK").map((d) => d.id));
  const partes = atributos
    .filter((a) => queDiferenciam.has(a.id))
    .map((a) => valorDoCampo(a))
    .filter((v): v is string => Boolean(v));
  return partes.length > 0 ? partes.join(" · ") : reserva;
}

interface CorLida extends CorDaFamilia {
  atributos: MlAttribute[];
  nomeDaFamilia: string | null;
  titulo: string;
}

async function lerCor(lojaId: number, itemId: string, definicoes: DefinicaoDoCampo[], atual: boolean): Promise<CorLida> {
  const accessToken = await getValidAccessToken(lojaId);
  const { data } = await axios.get<{
    id: string;
    status?: string;
    title?: string;
    family_name?: string | null;
    attributes?: MlAttribute[];
  }>(`${ML_API_BASE}/items/${itemId}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
    params: { attributes: "id,status,title,family_name,attributes" },
  });
  const atributos = data.attributes ?? [];
  return {
    itemId: data.id,
    cor: nomeDaCor(atributos, definicoes, data.id),
    status: data.status ?? null,
    atual,
    atributos,
    nomeDaFamilia: data.family_name ?? null,
    titulo: data.title ?? "",
  };
}

// Todas as cores da família do anúncio (ele incluído, sempre primeiro). Lança
// erro se a família não puder ser lida: quem troca título ou campo que define a
// família precisa de TODAS as cores, senão separa as que ficaram de fora.
async function lerCoresDaFamilia(
  lojaId: number,
  mlUserId: number,
  item: MlItemFull,
  definicoes: DefinicaoDoCampo[]
): Promise<CorLida[]> {
  const propria: CorLida = {
    itemId: item.id,
    cor: nomeDaCor(item.attributes ?? [], definicoes, item.id),
    status: item.status ?? null,
    atual: true,
    atributos: item.attributes ?? [],
    nomeDaFamilia: item.family_name ?? null,
    titulo: item.title,
  };
  if (!item.family_name) return [propria];

  const outras = await emGrupos(await anunciosDasOutrasCores(lojaId, mlUserId, item), 6, (itemId) =>
    lerCor(lojaId, itemId, definicoes, false)
  );
  return [propria, ...outras];
}

// Código (MLB) do anúncio de cada OUTRA cor da família, um por cor (o ativo,
// quando a cor tem mais de um). Vazio fora de família. Também usado pela aba
// Preço (editarPrecoService.ts). Lança erro se a família não puder ser lida.
export async function anunciosDasOutrasCores(lojaId: number, mlUserId: number, item: MlItemFull): Promise<string[]> {
  if (!item.family_name) return [];
  // O código da família tem 16 dígitos: lido como texto, não como número.
  const { familiaId } = await lerFamiliaEFicha(lojaId, item.id);
  if (!familiaId) return [];
  const cores = await listarFamiliaUserProducts(lojaId, item.site_id, familiaId as unknown as number);
  const ids = await emGrupos(
    cores.filter((c) => c !== item.user_product_id),
    6,
    (userProductId) => resolverItemIdPorUserProduct(lojaId, mlUserId, userProductId)
  );
  return Array.from(new Set(ids.filter((id): id is string => Boolean(id) && id !== item.id)));
}

function resumoDaCor(c: CorLida): CorDaFamilia {
  return { itemId: c.itemId, cor: c.cor, status: c.status, atual: c.atual };
}

export async function lerTextos(lojaId: number, entrada: string): Promise<TextosDoAnuncio> {
  const loja = await lojaDoMercadoLivre(lojaId);
  const itemId = await descobrirItemId(lojaId, loja.ml_user_id as number, entrada);
  const item = await lerItem(lojaId, itemId);
  const [descricao, definicoes, limites] = await Promise.all([
    lerDescricao(lojaId, itemId),
    getAtributosDaCategoria(item.category_id) as Promise<DefinicaoDoCampo[]>,
    limitesDaCategoria(item.category_id),
  ]);

  // Na leitura, família que não deu pra listar não derruba a tela: abre só com
  // a cor buscada. Na gravação a lista é exigida de novo (ver gravarTextos).
  let familia: CorDaFamilia[];
  try {
    familia = (await lerCoresDaFamilia(lojaId, loja.ml_user_id as number, item, definicoes)).map(resumoDaCor);
  } catch (err) {
    console.error(`Editar anúncio: não consegui listar a família de ${itemId}:`, mensagem(err));
    familia = [{ itemId, cor: nomeDaCor(item.attributes ?? [], definicoes, itemId), status: item.status ?? null, atual: true }];
  }

  const emFamilia = Boolean(item.family_name);
  return {
    lojaId,
    lojaNome: loja.nome,
    itemId,
    foto: item.pictures?.[0]?.secure_url ?? null,
    status: item.status ?? null,
    vendidos: Number((item as { sold_quantity?: number }).sold_quantity ?? 0),
    titulo: emFamilia ? (item.family_name as string) : item.title,
    tituloNoAr: item.title,
    emFamilia,
    catalogo: Boolean(item.catalog_listing),
    limiteTitulo: limites.titulo,
    descricao,
    limiteDescricao: limites.descricao,
    ficha: montarFicha(item, definicoes),
    familia,
  };
}

async function registrar(
  usuario: { id: number; nome: string },
  lojaId: number,
  itemId: string,
  campo: CampoEditado,
  antes: unknown,
  depois: unknown,
  loteId: string
): Promise<void> {
  await pool.query(
    `INSERT INTO anuncio_conteudo_historico (loja_id, item_id, campo, antes, depois, lote_id, usuario_id, usuario_nome)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [lojaId, itemId, campo, JSON.stringify(antes), JSON.stringify(depois), loteId, usuario.id, usuario.nome]
  );
}

const MUDOU_NO_MEIO = "O anúncio mudou no Mercado Livre desde que você abriu a tela. Busque o anúncio de novo antes de gravar.";

interface CampoParaGravar {
  definicao: DefinicaoDoCampo;
  valor: string;
  atributo: MlAttribute;
}

// Confere cada campo pedido contra o que a categoria aceita e monta o pedido
// no formato do Mercado Livre.
function prepararCamposDaFicha(
  pedidos: Array<{ id: string; valor: string }>,
  editaveis: DefinicaoDoCampo[]
): CampoParaGravar[] {
  const porId = new Map(editaveis.map((d) => [d.id, d]));
  const vistos = new Set<string>();
  return pedidos.map((p) => {
    const definicao = porId.get(p.id);
    if (!definicao) throw new Error(`O campo ${p.id} não pode ser alterado por aqui nesse anúncio.`);
    if (vistos.has(p.id)) throw new Error(`O campo "${definicao.name}" veio repetido.`);
    vistos.add(p.id);
    const valor = (p.valor ?? "").replace(/\s+/g, " ").trim();
    if (!valor) throw new Error(`O campo "${definicao.name}" não pode ficar vazio.`);
    if (valor.length > LIMITE_VALOR_FICHA) throw new Error(`O valor de "${definicao.name}" passa de ${LIMITE_VALOR_FICHA} caracteres.`);

    const opcoes = definicao.values ?? [];
    const acharOpcao = (texto: string) => opcoes.find((o) => igualSemFrescura(o.name, texto));
    const tipo = tipoDoCampo(definicao);

    if (definicao.tags?.multivalued) {
      const partes = valor.split(",").map((t) => t.trim()).filter(Boolean);
      if (tipo === "lista") {
        const fora = partes.filter((t) => !acharOpcao(t));
        if (fora.length > 0) {
          throw new Error(`"${fora.join(", ")}" não é um valor aceito em "${definicao.name}". Aceitos: ${opcoes.map((o) => o.name).join(", ")}.`);
        }
      }
      const values = partes.map((t) => {
        const opcao = acharOpcao(t);
        return opcao ? { id: opcao.id, name: opcao.name } : { name: t };
      });
      return { definicao, valor: values.map((v) => v.name).join(", "), atributo: { id: definicao.id, values } };
    }

    if (tipo === "lista" || tipo === "sim_nao") {
      const opcao = acharOpcao(valor);
      if (!opcao) {
        throw new Error(`"${valor}" não é um valor aceito em "${definicao.name}". Aceitos: ${opcoes.map((o) => o.name).join(", ")}.`);
      }
      return { definicao, valor: opcao.name, atributo: { id: definicao.id, value_id: opcao.id, value_name: opcao.name } };
    }
    return { definicao, valor, atributo: { id: definicao.id, value_name: valor } };
  });
}

// Grava e devolve o resultado cor a cor. Nunca lança erro por causa de UMA cor:
// o erro dela vira linha no resultado, pra tela mostrar quem entrou e quem não.
export async function gravarTextos(
  usuario: { id: number; nome: string },
  lojaId: number,
  itemId: string,
  pedido: PedidoDeTextos
): Promise<{ resultados: ResultadoDaCor[]; anuncio: TextosDoAnuncio }> {
  const loja = await lojaDoMercadoLivre(lojaId);
  if (!/^MLB\d+$/.test(itemId)) throw new Error("Código de anúncio inválido.");

  // Relê na hora de gravar: é daqui que sai o "antes" do histórico.
  const item = await lerItem(lojaId, itemId);
  const definicoes = (await getAtributosDaCategoria(item.category_id)) as DefinicaoDoCampo[];
  const emFamilia = Boolean(item.family_name);
  const loteId = randomUUID();
  const todas = () => lerCoresDaFamilia(lojaId, loja.ml_user_id as number, item, definicoes);
  const soEsta = async (): Promise<CorLida[]> => [
    {
      itemId,
      cor: nomeDaCor(item.attributes ?? [], definicoes, itemId),
      status: item.status ?? null,
      atual: true,
      atributos: item.attributes ?? [],
      nomeDaFamilia: item.family_name ?? null,
      titulo: item.title,
    },
  ];

  let resultados: ResultadoDaCor[];

  if (pedido.campo === "titulo") {
    const novo = (pedido.titulo ?? "").replace(/\s+/g, " ").trim();
    const limite = (await limitesDaCategoria(item.category_id)).titulo;
    if (!novo) throw new Error("O título não pode ficar vazio.");
    if (novo.length > limite) throw new Error(`O título passa de ${limite} caracteres (tem ${novo.length}).`);
    if (item.catalog_listing) {
      throw new Error("Esse anúncio é de catálogo: o título vem da página do produto no Mercado Livre e não pode ser trocado.");
    }
    const atual = emFamilia ? (item.family_name as string) : item.title;
    if (pedido.base?.titulo !== undefined && pedido.base.titulo !== atual) throw new Error(MUDOU_NO_MEIO);

    const cores = emFamilia ? await todas() : await soEsta();
    const tituloDe = (c: CorLida) => (emFamilia ? c.nomeDaFamilia : c.titulo);
    if (cores.every((c) => tituloDe(c) === novo)) {
      throw new Error(emFamilia ? "Todas as cores já estão com esse nome." : "O título novo é igual ao atual.");
    }

    const trocar = async (c: CorLida): Promise<ResultadoDaCor> => {
      const antes = tituloDe(c);
      if (antes === novo) return { itemId: c.itemId, cor: c.cor, ok: true, semMudanca: true };
      try {
        await trocarTituloDoItem(lojaId, c.itemId, novo, emFamilia);
        await registrar(usuario, lojaId, c.itemId, "titulo", { texto: antes }, { texto: novo }, loteId);
        const depois = await lerCor(lojaId, c.itemId, definicoes, c.atual);
        if (tituloDe(depois) !== novo) {
          return { itemId: c.itemId, cor: c.cor, ok: true, aviso: `o Mercado Livre aceitou, mas o título ainda aparece como "${tituloDe(depois) ?? ""}"` };
        }
        return { itemId: c.itemId, cor: c.cor, ok: true };
      } catch (err) {
        return { itemId: c.itemId, cor: c.cor, ok: false, erro: mensagem(err) };
      }
    };

    // A cor aberta vai sozinha na frente. Se o Mercado Livre recusar nela (por
    // exemplo, anúncio que já vendeu), as outras não são tocadas: trocar só
    // parte das cores é o que separa a família.
    const primeira = await trocar(cores[0]);
    resultados = primeira.ok
      ? [primeira, ...(await emGrupos(cores.slice(1), 3, trocar))]
      : [primeira, ...cores.slice(1).map((c) => ({ itemId: c.itemId, cor: c.cor, ok: false, erro: "não foi alterada: a primeira cor foi recusada" }))];
  } else if (pedido.campo === "descricao") {
    const nova = limparDescricao(pedido.descricao ?? "");
    const limite = (await limitesDaCategoria(item.category_id)).descricao;
    if (!nova) throw new Error("A descrição não pode ficar vazia.");
    if (nova.length > limite) throw new Error(`A descrição passa de ${limite} caracteres (tem ${nova.length}).`);
    const atual = await lerDescricao(lojaId, itemId);
    if (pedido.base?.descricao !== undefined && limparDescricao(pedido.base.descricao) !== atual) throw new Error(MUDOU_NO_MEIO);

    const cores = emFamilia && pedido.todasAsCores ? await todas() : await soEsta();
    if (cores.length === 1 && atual === nova) throw new Error("A descrição nova é igual à atual.");

    resultados = await emGrupos(cores, 3, async (c): Promise<ResultadoDaCor> => {
      try {
        const antes = c.atual ? atual : await lerDescricao(lojaId, c.itemId);
        if (antes === nova) return { itemId: c.itemId, cor: c.cor, ok: true, semMudanca: true };
        // Anúncio que nunca teve descrição recebe a primeira por outro caminho.
        if (antes) await trocarDescricaoDoItem(lojaId, c.itemId, nova);
        else await setItemDescription(lojaId, c.itemId, nova);
        await registrar(usuario, lojaId, c.itemId, "descricao", { texto: antes }, { texto: nova }, loteId);
        const depois = await lerDescricao(lojaId, c.itemId);
        if (depois !== nova) {
          return { itemId: c.itemId, cor: c.cor, ok: true, aviso: "o Mercado Livre aceitou, mas a descrição lida depois não é idêntica à enviada" };
        }
        return { itemId: c.itemId, cor: c.cor, ok: true };
      } catch (err) {
        return { itemId: c.itemId, cor: c.cor, ok: false, erro: mensagem(err) };
      }
    });
  } else if (pedido.campo === "ficha") {
    const campos = prepararCamposDaFicha(pedido.ficha ?? [], definicoesEditaveis(item, definicoes));
    if (campos.length === 0) throw new Error("Nenhum campo da ficha foi alterado.");
    const valorAtual = (atributos: MlAttribute[], id: string) => valorDoCampo(atributos.find((a) => a.id === id));
    for (const c of campos) {
      const base = pedido.base?.ficha?.[c.definicao.id];
      if (base !== undefined && !igualSemFrescura(base, valorAtual(item.attributes ?? [], c.definicao.id))) {
        throw new Error(MUDOU_NO_MEIO);
      }
    }

    // O que vai pras outras cores: sempre os campos que definem a família; os
    // gerais só se a pessoa pediu; os da própria cor, nunca.
    const paraAsOutras = emFamilia
      ? campos.filter((c) => {
          const papel = papelDoCampo(c.definicao);
          return papel === "define_familia" || (papel === "geral" && Boolean(pedido.todasAsCores));
        })
      : [];
    const mexeNaFamilia = paraAsOutras.some((c) => papelDoCampo(c.definicao) === "define_familia");
    const cores = paraAsOutras.length > 0 ? await todas() : await soEsta();

    const trocar = async (c: CorLida): Promise<ResultadoDaCor> => {
      const lista = (c.atual ? campos : paraAsOutras).filter(
        (campo) => !igualSemFrescura(valorAtual(c.atributos, campo.definicao.id), campo.valor)
      );
      if (lista.length === 0) return { itemId: c.itemId, cor: c.cor, ok: true, semMudanca: true };
      try {
        await atualizarFichaDoItem(lojaId, c.itemId, lista.map((campo) => campo.atributo));
        await registrar(
          usuario,
          lojaId,
          c.itemId,
          "ficha",
          { campos: lista.map((campo) => ({ id: campo.definicao.id, nome: campo.definicao.name, valor: valorAtual(c.atributos, campo.definicao.id) })) },
          { campos: lista.map((campo) => ({ id: campo.definicao.id, nome: campo.definicao.name, valor: campo.valor })) },
          loteId
        );
        const depois = await lerCor(lojaId, c.itemId, definicoes, c.atual);
        const naoPegou = lista.filter((campo) => !igualSemFrescura(valorAtual(depois.atributos, campo.definicao.id), campo.valor));
        if (naoPegou.length > 0) {
          const detalhe = naoPegou
            .map((campo) => `${campo.definicao.name} ficou "${valorAtual(depois.atributos, campo.definicao.id) ?? "vazio"}"`)
            .join("; ");
          return { itemId: c.itemId, cor: c.cor, ok: true, aviso: `o Mercado Livre aceitou, mas ${detalhe}` };
        }
        return { itemId: c.itemId, cor: c.cor, ok: true };
      } catch (err) {
        return { itemId: c.itemId, cor: c.cor, ok: false, erro: mensagem(err) };
      }
    };

    const primeira = await trocar(cores[0]);
    if (!primeira.ok && mexeNaFamilia) {
      resultados = [primeira, ...cores.slice(1).map((c) => ({ itemId: c.itemId, cor: c.cor, ok: false, erro: "não foi alterada: a primeira cor foi recusada" }))];
    } else {
      resultados = [primeira, ...(await emGrupos(cores.slice(1), 3, trocar))];
    }
  } else {
    throw new Error("Escolha o que alterar: título, descrição ou ficha.");
  }

  return { resultados, anuncio: await lerTextos(lojaId, itemId) };
}

export async function listarHistoricoDeTextos(lojasPermitidas?: number[]): Promise<HistoricoDeTextos[]> {
  const { rows } = await pool.query<{
    id: number;
    loja_id: number;
    loja_nome: string;
    item_id: string;
    campo: CampoEditado;
    antes: unknown;
    depois: unknown;
    lote_id: string | null;
    usuario_nome: string | null;
    criado_em: Date;
  }>(
    `SELECT h.id, h.loja_id, l.nome AS loja_nome, h.item_id, h.campo, h.antes, h.depois, h.lote_id, h.usuario_nome, h.criado_em
     FROM anuncio_conteudo_historico h
     JOIN lojas l ON l.id = h.loja_id
     WHERE $1::int[] IS NULL OR h.loja_id = ANY($1)
     ORDER BY h.id DESC
     LIMIT 80`,
    [lojasPermitidas ?? null]
  );
  return rows.map((r) => ({
    id: r.id,
    lojaId: r.loja_id,
    lojaNome: r.loja_nome,
    itemId: r.item_id,
    campo: r.campo,
    antes: r.antes,
    depois: r.depois,
    loteId: r.lote_id,
    usuarioNome: r.usuario_nome,
    criadoEm: new Date(r.criado_em).toISOString(),
  }));
}
