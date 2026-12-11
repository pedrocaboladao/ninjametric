const API_BASE = import.meta.env.VITE_API_BASE_URL ?? "http://localhost:4000";
const BASE = `${API_BASE}/api/excluir-anuncios`;

export type Situacao = "active" | "paused" | "closed" | "inactive";

export interface LinhaExclusao {
  itemId: string;
  titulo: string;
  sku: string | null;
  preco: number | null;
  situacao: string;
  excluido: boolean;
  vendidos: number;
  estoque: number;
  foto: string | null;
  link: string | null;
  envio: "mercado_envios" | "a_combinar" | "outro";
  motivoPausa: "falta_estoque" | "pelo_vendedor" | null;
  // AAAA-MM-DD
  criadoEm: string | null;
  // null = sem SKU, ou a planilha não pôde ser lida
  naTabela: boolean | null;
}

export interface VendasDaLoja {
  hoje: string;
  // Desde que dia o histórico de vendas dessa loja está completo; null = não dá pra usar.
  coberturaDesde: string | null;
  porAnuncio: Record<string, { ultima: string; unidades: number }>;
}

export interface ResultadoExclusao {
  itemId: string;
  ok: boolean;
  erro: string | null;
}

export interface HistoricoExclusao {
  id: number;
  lojaNome: string;
  itemId: string;
  titulo: string | null;
  sku: string | null;
  resultado: string;
  erro: string | null;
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

function postar(corpo: unknown): RequestInit {
  return {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(corpo),
  };
}

export async function fetchCodigos(lojaId: number, situacao: Situacao, sku: string): Promise<string[]> {
  const params = new URLSearchParams({ lojaId: String(lojaId), situacao });
  if (sku.trim()) params.set("sku", sku.trim());
  const r = await tratar<{ ids: string[] }>(await fetch(`${BASE}/codigos?${params}`, { credentials: "include" }));
  return r.ids;
}

export async function fetchDetalhes(lojaId: number, ids: string[]): Promise<LinhaExclusao[]> {
  return tratar(await fetch(`${BASE}/detalhes`, postar({ lojaId, ids })));
}

export async function fetchVendasDaLoja(lojaId: number): Promise<VendasDaLoja> {
  return tratar(await fetch(`${BASE}/vendas?lojaId=${lojaId}`, { credentials: "include" }));
}

export async function excluirLote(lojaId: number, ids: string[]): Promise<ResultadoExclusao[]> {
  return tratar(await fetch(`${BASE}/excluir`, postar({ lojaId, ids, confirmacao: "EXCLUIR" })));
}

export async function fetchHistoricoExclusoes(): Promise<HistoricoExclusao[]> {
  return tratar(await fetch(`${BASE}/historico`, { credentials: "include" }));
}
