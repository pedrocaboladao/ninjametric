import type {
  Discrepancia,
  RankingDiscrepancias,
  UltimasVendasResposta,
  DiscrepanciaCorrigida,
  OpcaoDeLoja,
} from "../types/discrepancias";

const API_BASE = import.meta.env.VITE_API_BASE_URL ?? "http://localhost:4000";

async function tratarResposta<T>(res: Response): Promise<T> {
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new Error(data?.error ?? `Erro ${res.status}`);
  }
  return res.json();
}

export async function fetchDiscrepancias(): Promise<Discrepancia[]> {
  const res = await fetch(`${API_BASE}/api/discrepancias`, { credentials: "include" });
  const data = await tratarResposta<{ discrepancias: Discrepancia[] }>(res);
  return data.discrepancias;
}

// O link é de uma página de catálogo com anúncio de mais de uma loja nossa:
// o servidor devolve as opções em vez de adivinhar.
export class EscolhaDeLojaNecessaria extends Error {
  opcoes: OpcaoDeLoja[];
  constructor(mensagem: string, opcoes: OpcaoDeLoja[]) {
    super(mensagem);
    this.opcoes = opcoes;
  }
}

export async function criarDiscrepancia(
  link: string,
  escolha?: { lojaId: number; mlb: string }
): Promise<Discrepancia> {
  const res = await fetch(`${API_BASE}/api/discrepancias`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "include",
    body: JSON.stringify(escolha ? { link, escolha } : { link }),
  });
  if (res.status === 409) {
    const data = await res.json().catch(() => null);
    if (Array.isArray(data?.opcoes)) {
      throw new EscolhaDeLojaNecessaria(data.error ?? "Escolha a loja.", data.opcoes);
    }
    throw new Error(data?.error ?? "Erro 409");
  }
  const data = await tratarResposta<{ discrepancia: Discrepancia }>(res);
  return data.discrepancia;
}

export async function excluirDiscrepancia(id: number): Promise<void> {
  const res = await fetch(`${API_BASE}/api/discrepancias/${id}`, { method: "DELETE", credentials: "include" });
  await tratarResposta(res);
}

export async function fetchRankingDiscrepancias(): Promise<RankingDiscrepancias> {
  const res = await fetch(`${API_BASE}/api/discrepancias/ranking`, { credentials: "include" });
  return tratarResposta<RankingDiscrepancias>(res);
}

export async function fetchUltimasVendas(lojaId: number, mlb: string, sku: string | null): Promise<UltimasVendasResposta> {
  const params = new URLSearchParams({ lojaId: String(lojaId), mlb });
  if (sku) params.set("sku", sku);
  const res = await fetch(`${API_BASE}/api/discrepancias/ultimas-vendas?${params}`, { credentials: "include" });
  return tratarResposta<UltimasVendasResposta>(res);
}

export async function fetchDiscrepanciasCorrigidas(): Promise<DiscrepanciaCorrigida[]> {
  const res = await fetch(`${API_BASE}/api/discrepancias/corrigidas`, { credentials: "include" });
  const data = await tratarResposta<{ corrigidas: DiscrepanciaCorrigida[] }>(res);
  return data.corrigidas;
}

export async function salvarRespostaDiscrepancia(id: number, resposta: string): Promise<void> {
  const res = await fetch(`${API_BASE}/api/discrepancias/${id}/resposta`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    credentials: "include",
    body: JSON.stringify({ resposta }),
  });
  await tratarResposta(res);
}
