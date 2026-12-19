const API_BASE = import.meta.env.VITE_API_BASE_URL ?? "http://localhost:4000";

// Aba Preço da tela Editar anúncio. Espelha os tipos de
// backend/src/services/editarPrecoService.ts.

export type TipoDeAnuncio = "classico" | "premium" | "outro";

export interface Margem {
  itemId: string;
  preco: number;
  custo: number | null;
  taxaMl: number | null;
  frete: number;
  imposto: number;
  margem: number | null;
  percentual: number | null;
}

export interface PromocaoAtiva {
  tipo: string;
  nome: string | null;
  precoFinal: number | null;
}

export interface CorComPreco {
  itemId: string;
  cor: string;
  status: string | null;
  precoCheio: number;
  emPromocao: boolean;
  atual: boolean;
}

export interface PrecoDoAnuncio {
  lojaId: number;
  lojaNome: string;
  itemId: string;
  titulo: string;
  foto: string | null;
  status: string | null;
  sku: string | null;
  tipo: TipoDeAnuncio;
  // Preço do anúncio sem promoção.
  precoCheio: number;
  // O que o cliente paga agora.
  precoFinal: number;
  promocoes: PromocaoAtiva[];
  temDescontoIndividual: boolean;
  precoTabela: number | null;
  margem: Margem | null;
  podeTrocar: boolean;
  motivoBloqueio: string | null;
  familia: CorComPreco[];
  cores: CorDoAnuncio[];
}

export interface LinhaConferida {
  itemId: string;
  titulo: string;
  sku: string | null;
  status: string | null;
  precoCheio: number | null;
  precoNovo: number;
  precoTabela: number | null;
  margem: Margem | null;
  problema: string | null;
  mudancaGrande: boolean;
  semMudanca: boolean;
}

export interface ResultadoDoPreco {
  itemId: string;
  ok: boolean;
  semMudanca?: boolean;
  precoAntes?: number;
  precoDepois?: number;
  aviso?: string;
  erro?: string;
}

export interface HistoricoDePreco {
  id: number;
  lojaId: number;
  lojaNome: string;
  itemId: string;
  titulo: string | null;
  acao: "preco" | "tirou_desconto";
  precoAntes: number | null;
  precoDepois: number | null;
  loteId: string | null;
  usuarioNome: string | null;
  criadoEm: string;
}

export interface PedidoDePreco {
  itemId: string;
  precoHoje: number;
  precoNovo: number;
  confirmouMudancaGrande?: boolean;
}

// Modo "Abrir espaço pra promoção": os ativos da loja fora de promoção.
export interface ForaDePromocao {
  ids: string[];
  vendidos: Record<string, number>;
  ativos: number;
  emPromocao: number;
  promocoesSemLeitura: string[];
}

export type SituacaoDoEspaco = "subir" | "tem_espaco" | "sem_tabela" | "cores_dentro" | "outro_desconto" | "nao_lido";

export interface LinhaDoEspaco {
  itemId: string;
  titulo: string;
  sku: string | null;
  tipo: TipoDeAnuncio;
  precoCheio: number | null;
  precoTabela: number | null;
  situacao: SituacaoDoEspaco;
  motivo: string | null;
}

// O servidor confere no máximo isto por pedido; a tela manda em levas.
export const LEVA_DA_CONFERENCIA = 40;
export const LEVA_DA_GRAVACAO = 10;
export const LEVA_DO_ESPACO = 50;

async function tratar<T>(res: Response): Promise<T> {
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new Error(data?.error ?? `Erro ${res.status}`);
  }
  return res.json();
}

function enviar(metodo: string, caminho: string, corpo: unknown): Promise<Response> {
  return fetch(`${API_BASE}/api/editar-anuncio/precos${caminho}`, {
    method: metodo,
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(corpo),
  });
}

export async function lerPreco(lojaId: number, anuncio: string): Promise<PrecoDoAnuncio> {
  const params = new URLSearchParams({ lojaId: String(lojaId), anuncio });
  return tratar(await fetch(`${API_BASE}/api/editar-anuncio/precos?${params}`, { credentials: "include" }));
}

export async function margensNoPreco(lojaId: number, linhas: { itemId: string; preco: number }[]): Promise<Margem[]> {
  return tratar(await enviar("POST", "/margens", { lojaId, linhas }));
}

export async function conferirPrecos(lojaId: number, linhas: { itemId: string; preco: number }[]): Promise<LinhaConferida[]> {
  return tratar(await enviar("POST", "/conferir", { lojaId, linhas }));
}

// "loteId": o mesmo em todas as levas de uma operação, pra ela aparecer
// inteira no histórico.
export async function trocarPrecos(lojaId: number, itens: PedidoDePreco[], loteId: string): Promise<ResultadoDoPreco[]> {
  return tratar(await enviar("PUT", "", { lojaId, itens, loteId }));
}

export async function tirarDesconto(
  lojaId: number,
  itemId: string,
  precoCheio: number
): Promise<{ aviso: string | null; anuncio: PrecoDoAnuncio | null }> {
  return tratar(await enviar("DELETE", "/desconto", { lojaId, itemId, precoCheio }));
}

export async function fetchForaDePromocao(lojaId: number): Promise<ForaDePromocao> {
  const params = new URLSearchParams({ lojaId: String(lojaId) });
  return tratar(await fetch(`${API_BASE}/api/editar-anuncio/precos/espaco?${params}`, { credentials: "include" }));
}

export async function conferirEspaco(lojaId: number, ids: string[]): Promise<LinhaDoEspaco[]> {
  return tratar(await enviar("POST", "/espaco/conferir", { lojaId, ids }));
}

export async function fetchHistoricoDePrecos(): Promise<HistoricoDePreco[]> {
  return tratar(await fetch(`${API_BASE}/api/editar-anuncio/precos/historico`, { credentials: "include" }));
}

// Cores do anúncio (variações dentro dele) e a troca de preço por cor.
export interface CorDoAnuncio {
  variationId: number;
  cor: string;
  sku: string | null;
  precoCheio: number;
  precoTabela: number | null;
}

export interface PedidoDeCor {
  variationId: number;
  precoHoje: number;
  precoNovo: number;
  confirmouMudancaGrande?: boolean;
}

export interface ResultadoDaCor {
  variationId: number;
  ok: boolean;
  semMudanca?: boolean;
  precoAntes?: number;
  precoDepois?: number;
  erro?: string;
  aviso?: string;
}

export async function trocarPrecosDasCores(
  lojaId: number,
  itemId: string,
  cores: PedidoDeCor[],
  loteId: string
): Promise<ResultadoDaCor[]> {
  return tratar(await enviar("PUT", "/cores", { lojaId, itemId, cores, loteId }));
}