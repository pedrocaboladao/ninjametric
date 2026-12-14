const API_BASE = import.meta.env.VITE_API_BASE_URL ?? "http://localhost:4000";
const BASE = `${API_BASE}/api/revisar-anuncios`;

export interface LinhaDeRevisao {
  itemId: string;
  titulo: string;
  foto: string | null;
  link: string | null;
  sku: string | null;
  preco: number | null;
  // Preço da Tabela de Preços pro tipo do anúncio; null se o SKU não está nela.
  precoTabela: number | null;
  estoque: number;
  vendidos: number;
  // Estoque no Full: não se repõe por aqui.
  full: boolean;
  pausadoPelaLoja: boolean;
  // Quantas cores o anúncio tem dentro (0 = nenhuma).
  variacoes: number;
  moderadoEm: string | null;
  ultimaTroca: { precoAntes: number | null; precoDepois: number | null; usuarioNome: string | null; criadoEm: string } | null;
}

export interface ListaPorPreco {
  linhas: LinhaDeRevisao[];
  outrosMotivos: { motivo: string; quantos: number; ids: string[] }[];
  semLeitura: number;
}

export interface ResumoDaRevisao {
  inativosParaRevisar: number;
  pausadosComPenalidade: number;
  pausados: number;
}

export interface ResultadoDaRevisao {
  itemId: string;
  ok: boolean;
  aviso: string | null;
  erro: string | null;
}

export interface HistoricoDeRevisao {
  id: number;
  lojaNome: string;
  itemId: string;
  titulo: string | null;
  acao: string;
  detalhe: string | null;
  resultado: string;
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
  return { method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify(corpo) };
}

export async function fetchResumoDaRevisao(lojaId: number): Promise<ResumoDaRevisao> {
  return tratar(await fetch(`${BASE}/resumo?lojaId=${lojaId}`, { credentials: "include" }));
}

export async function fetchPausadosPorPreco(lojaId: number): Promise<ListaPorPreco> {
  return tratar(await fetch(`${BASE}/preco?lojaId=${lojaId}`, { credentials: "include" }));
}

export async function fetchModerados(lojaId: number, ids: string[]): Promise<LinhaDeRevisao[]> {
  return tratar(await fetch(`${BASE}/moderados`, postar({ lojaId, ids })));
}

export async function fetchSemEstoque(lojaId: number): Promise<LinhaDeRevisao[]> {
  return tratar(await fetch(`${BASE}/estoque?lojaId=${lojaId}`, { credentials: "include" }));
}

export async function reativarPorPreco(lojaId: number, itens: { itemId: string; preco: number }[]): Promise<ResultadoDaRevisao[]> {
  return tratar(await fetch(`${BASE}/preco/reativar`, postar({ lojaId, itens })));
}

export async function reporEstoque(lojaId: number, itens: { itemId: string; quantidade: number }[]): Promise<ResultadoDaRevisao[]> {
  return tratar(await fetch(`${BASE}/estoque/repor`, postar({ lojaId, itens })));
}

export async function fetchHistoricoDeRevisao(): Promise<HistoricoDeRevisao[]> {
  return tratar(await fetch(`${BASE}/historico`, { credentials: "include" }));
}
