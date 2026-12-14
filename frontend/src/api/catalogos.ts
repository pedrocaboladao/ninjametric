const API_BASE = import.meta.env.VITE_API_BASE_URL ?? "http://localhost:4000";
const BASE = `${API_BASE}/api/catalogos`;

export type TipoDeAnuncio = "gold_special" | "gold_pro";

export interface LojaNoMapa {
  lojaId: number;
  nome: string;
  anuncios: number;
  paginas: number;
  // Bateu no teto da busca do Mercado Livre: pode ter mais anúncios de catálogo.
  noTeto: boolean;
  erro: string | null;
}

export interface EstadoDoMapa {
  montando: { feitas: number; total: number } | null;
  erro: string | null;
  montadoEm: string | null;
  segundos: number | null;
  paginas: number;
  lojas: LojaNoMapa[];
}

export interface LojaNaPagina {
  lojaId: number;
  nome: string;
  itemId: string;
  preco: number;
  tipo: string;
  vendidos: number;
}

export interface PaginaQueFalta {
  produtoId: string;
  link: string;
  titulo: string | null;
  foto: string | null;
  sku: string | null;
  tabelaClassico: number | null;
  tabelaPremium: number | null;
  custo: number | null;
  pesoGramas: number | null;
  vendidos: number;
  lojas: LojaNaPagina[];
  modelo: { lojaId: number; itemId: string; tipo: string; estoque: number | null; categoria: string | null; comVariacoes: boolean };
  // Quem está ganhando a página agora; null = não deu pra ler.
  disputa: { vencedorItemId: string | null; vencedorPreco: number | null; vencedorLoja: string | null; precoParaGanhar: number | null } | null;
  // A última tentativa que não deu certo nessa página. "bloqueio" = o Mercado Livre não deixa essa loja nela.
  ultimaRecusa: { texto: string; quando: string; bloqueio: boolean } | null;
  erro: string | null;
}

// Uma página da lista inteira, só com o necessário pra entrada em massa.
export interface PaginaDoLote {
  produtoId: string;
  modeloLojaId: number;
  modeloItemId: string;
  tipo: TipoDeAnuncio;
  sku: string | null;
  tabelaClassico: number;
  vendidos: number;
  // O Mercado Livre já recusou essa loja nessa página (punição): o lote pula.
  bloqueada: boolean;
}

export interface EntradaConferida {
  id: number;
  lojaId: number;
  lojaNome: string;
  produtoId: string;
  itemId: string;
  titulo: string | null;
  sku: string | null;
  tipo: string | null;
  criadoEm: string;
  status: string | null;
  estoque: number | null;
  precoCheio: number | null;
  precoDoComprador: number | null;
  emPromocao: boolean;
  custo: number | null;
  taxaMl: number | null;
  frete: number | null;
  imposto: number | null;
  margem: number | null;
  percentual: number | null;
  disputa: { status: string; precoParaGanhar: number | null; vencedorPreco: number | null; vencedorLoja: string | null } | null;
  erro: string | null;
}

export interface ConferenciaDasEntradas {
  linhas: EntradaConferida[];
  resumo: { total: number; comLucro: number; comPrejuizo: number; semConta: number; ganhando: number; foraDoAr: number };
}

export interface ListaDoQueFalta {
  doGrupo: number;
  daLoja: number;
  // Páginas que faltam mas ficam fora da lista: o produto não está na Tabela de Preços.
  semTabela: number;
  // Páginas tiradas da lista porque uma das lojas deixadas de fora já vende nelas.
  comLojaDeFora: number;
  total: number;
  pagina: number;
  paginas: number;
  porPagina: number;
  linhas: PaginaQueFalta[];
}

export interface MargemDaEntrada {
  preco: number;
  custo: number | null;
  taxaMl: number | null;
  frete: number;
  imposto: number;
  margem: number | null;
  percentual: number | null;
  // Peso da embalagem com que o anúncio novo vai nascer quando o SKU diz o peso; null = vai o do anúncio copiado.
  pesoPeloSkuGramas: number | null;
}

export interface ResultadoDaEntrada {
  itemId: string;
  link: string;
  entrouNaCampanha: boolean;
  avisos: string[];
}

export interface EntradaNoHistorico {
  id: number;
  lojaId: number;
  lojaNome: string;
  produtoId: string;
  itemId: string | null;
  titulo: string | null;
  sku: string | null;
  tipo: string | null;
  precoCheio: number | null;
  precoPromocional: number | null;
  entrouNaCampanha: boolean;
  estoque: number | null;
  resultado: string;
  detalhe: string | null;
  usuarioNome: string | null;
  criadoEm: string;
}

export interface PedidoDeEntrada {
  lojaId: number;
  produtoId: string;
  modeloLojaId: number;
  modeloItemId: string;
  tipo: TipoDeAnuncio;
  precoCheio: number;
  estoque: number;
  promotionId: string | null;
  precoPromocional: number | null;
  confirmouMargemNegativa: boolean;
}

async function tratar<T>(res: Response): Promise<T> {
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new Error(data?.error ?? `Erro ${res.status}`);
  }
  return res.json();
}

function postar(corpo: unknown): RequestInit {
  return { method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify(corpo) };
}

export async function fetchMapa(): Promise<EstadoDoMapa> {
  return tratar(await fetch(`${BASE}/mapa`, { credentials: "include" }));
}

export async function atualizarMapa(): Promise<EstadoDoMapa> {
  return tratar(await fetch(`${BASE}/mapa/atualizar`, postar({})));
}

export async function fetchOQueFalta(lojaId: number, pagina: number, busca: string, lojasDeFora: number[]): Promise<ListaDoQueFalta> {
  const params = new URLSearchParams({ lojaId: String(lojaId), pagina: String(pagina), busca, fora: lojasDeFora.join(",") });
  return tratar(await fetch(`${BASE}/faltando?${params}`, { credentials: "include" }));
}

export async function fetchTudoQueFalta(lojaId: number, lojasDeFora: number[]): Promise<{ total: number; itens: PaginaDoLote[] }> {
  return tratar(await fetch(`${BASE}/faltando/todas?lojaId=${lojaId}&fora=${lojasDeFora.join(",")}`, { credentials: "include" }));
}

export async function fetchConferencia(lojaId: number | ""): Promise<ConferenciaDasEntradas> {
  return tratar(await fetch(`${BASE}/conferencia?lojaId=${lojaId}`, { credentials: "include" }));
}

export async function fetchPrevia(pedido: {
  lojaId: number;
  produtoId: string;
  modeloLojaId: number;
  modeloItemId: string;
  tipo: TipoDeAnuncio;
  preco: number;
}): Promise<MargemDaEntrada> {
  return tratar(await fetch(`${BASE}/previa`, postar(pedido)));
}

export async function entrarNoCatalogo(pedido: PedidoDeEntrada): Promise<ResultadoDaEntrada> {
  return tratar(await fetch(`${BASE}/entrar`, postar({ ...pedido, confirmacao: "ENTRAR" })));
}

export interface PendenciasDasEntradas {
  // Anúncio criado que o painel anotou como falha.
  pelaMetade: number;
  // Anúncio criado que não entrou na campanha pedida: à venda pelo preço cheio.
  foraDaCampanha: number;
}

export interface LevaNaCampanha {
  feitos: Array<{ itemId: string; ok: boolean; erro: string | null }>;
  ultimoId: number;
  restam: number;
}

export async function fetchPendencias(lojaId: number): Promise<PendenciasDasEntradas> {
  return tratar(await fetch(`${BASE}/pendencias?lojaId=${lojaId}`, { credentials: "include" }));
}

export async function reconhecerPelaMetade(
  lojaId: number
): Promise<{ reconhecidas: number; naoAchadas: number; adotadas: number; pendencias: PendenciasDasEntradas }> {
  return tratar(await fetch(`${BASE}/pendencias/reconhecer`, postar({ lojaId })));
}

export async function colocarNaCampanha(lojaId: number, depoisDe: number): Promise<LevaNaCampanha> {
  return tratar(await fetch(`${BASE}/pendencias/campanha`, postar({ lojaId, depoisDe, confirmacao: "CAMPANHA" })));
}

export interface PesoConferido {
  entradaId: number;
  itemId: string;
  sku: string | null;
  situacao: "certo" | "errado" | "sem_peso_no_sku" | "nao_li";
  pesoDoSkuGramas: number | null;
  pesoAtualGramas: number | null;
  medidasAtuais: string | null;
  // Pra onde vai, se errado; null = ninguém do grupo tem o cadastro certo.
  novo: { pesoGramas: number; medidas: string } | null;
}

export interface PesoCorrigido {
  entradaId: number;
  itemId: string | null;
  ok: boolean;
  acao: string;
  erro: string | null;
}

export async function fetchPesos(lojaId: number, depoisDe: number): Promise<{ linhas: PesoConferido[]; ultimoId: number; restam: number }> {
  return tratar(await fetch(`${BASE}/pesos?lojaId=${lojaId}&depoisDe=${depoisDe}`, { credentials: "include" }));
}

export async function corrigirPesos(lojaId: number, entradas: number[]): Promise<PesoCorrigido[]> {
  return tratar(await fetch(`${BASE}/pesos/corrigir`, postar({ lojaId, entradas, confirmacao: "CORRIGIR" })));
}

export async function fetchHistoricoDeEntradas(): Promise<EntradaNoHistorico[]> {
  return tratar(await fetch(`${BASE}/historico`, { credentials: "include" }));
}
