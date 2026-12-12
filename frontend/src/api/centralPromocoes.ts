const API_BASE = import.meta.env.VITE_API_BASE_URL ?? "http://localhost:4000";

export interface CampanhaDaCentral {
  promotionId: string;
  nome: string;
  // "started" (rodando) ou "pending" (programada)
  status: string;
  inicio: string | null;
  fim: string | null;
  // entra na renovação automática do painel
  acompanhada: boolean;
}

export type Situacao = "na_campanha" | "programado" | "pode_entrar" | "fora";

export interface LinhaDaCentral {
  itemId: string;
  titulo: string;
  foto: string | null;
  link: string | null;
  sku: string | null;
  situacao: Situacao;
  motivo: string | null;
  precoCheio: number | null;
  // Preço da Tabela de Preços pro tipo do anúncio; nulo se o SKU não está nela.
  precoTabela: number | null;
  precoPromocional: number | null;
  precoMinimo: number | null;
  precoMaximo: number | null;
  precoSugerido: number | null;
}

export interface MargemDaCentral {
  itemId: string;
  preco: number;
  custo: number | null;
  taxaMl: number | null;
  frete: number;
  imposto: number;
  margem: number | null;
  percentual: number | null;
}

export interface ResultadoDaCentral {
  itemId: string;
  ok: boolean;
  acao: string;
  erro: string | null;
  linha: LinhaDaCentral | null;
}

export interface HistoricoDaCentral {
  id: number;
  lojaNome: string;
  campanhaNome: string | null;
  itemId: string;
  titulo: string | null;
  acao: string;
  precoCheio: number | null;
  precoAntes: number | null;
  precoDepois: number | null;
  usuarioNome: string | null;
  criadoEm: string;
}

async function tratar<T>(res: Response): Promise<T> {
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new Error(data?.error ?? `Erro ${res.status}`);
  }
  return res.json();
}

function enviar<T>(caminho: string, corpo: unknown): Promise<T> {
  return fetch(`${API_BASE}/api/central-promocoes${caminho}`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(corpo),
  }).then((res) => tratar<T>(res));
}

export async function fetchCampanhas(lojaId: number): Promise<CampanhaDaCentral[]> {
  return tratar(await fetch(`${API_BASE}/api/central-promocoes/campanhas?lojaId=${lojaId}`, { credentials: "include" }));
}

export async function fetchItensDaCampanha(lojaId: number, promotionId: string): Promise<LinhaDaCentral[]> {
  const params = new URLSearchParams({ lojaId: String(lojaId), promotionId });
  return tratar(await fetch(`${API_BASE}/api/central-promocoes/itens?${params}`, { credentials: "include" }));
}

export function procurarAnuncios(
  lojaId: number,
  promotionId: string,
  busca: { codigos?: string; sku?: string; texto?: string }
): Promise<{ linhas: LinhaDaCentral[]; cortou: boolean; limite: number; total: number }> {
  return enviar("/procurar", { lojaId, promotionId, ...busca });
}

// Põe o servidor pra ler o SKU dos anúncios da loja enquanto a pessoa digita.
// Se falhar não tem problema: a busca faz a mesma leitura.
export function aquecerSkus(lojaId: number): void {
  void fetch(`${API_BASE}/api/central-promocoes/skus/aquecer?lojaId=${lojaId}`, { credentials: "include" }).catch(() => undefined);
}

export function fetchMargens(lojaId: number, itens: { itemId: string; preco: number }[]): Promise<MargemDaCentral[]> {
  return enviar("/margens", { lojaId, itens });
}

export function aplicarPrecos(
  lojaId: number,
  promotionId: string,
  itens: { itemId: string; preco: number }[]
): Promise<ResultadoDaCentral[]> {
  return enviar("/aplicar", { lojaId, promotionId, itens });
}

export function tirarDaCampanha(lojaId: number, promotionId: string, itemIds: string[]): Promise<ResultadoDaCentral[]> {
  return enviar("/tirar", { lojaId, promotionId, itens: itemIds.map((itemId) => ({ itemId })) });
}

export interface PaginaDeFora {
  // Quantos anúncios ativos da loja estão fora da campanha agora.
  total: number;
  // Quantos ativos não aparecem na lista por já estarem em outra campanha da loja.
  emOutraCampanha: number;
  // Quantas páginas a lista tem no servidor (pra saber quando parar de pedir).
  paginas: number;
  pagina: number;
  porPagina: number;
  linhas: LinhaDaCentral[];
}

// Anúncios ativos da loja que não estão na campanha, uma página por vez (dos
// mais vendidos pros menos). "refazer" monta a lista de novo no servidor.
export async function fetchForaDaCampanha(lojaId: number, promotionId: string, pagina: number, refazer = false): Promise<PaginaDeFora> {
  const params = new URLSearchParams({ lojaId: String(lojaId), promotionId, pagina: String(pagina) });
  if (refazer) params.set("refazer", "1");
  return tratar(await fetch(`${API_BASE}/api/central-promocoes/fora?${params}`, { credentials: "include" }));
}

export async function fetchHistoricoDaCentral(): Promise<HistoricoDaCentral[]> {
  return tratar(await fetch(`${API_BASE}/api/central-promocoes/historico`, { credentials: "include" }));
}
