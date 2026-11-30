import type { ResultadoAdsCurvaAbc, ResultadoCurvaAbc } from "../types/curvaAbc";

const API_BASE = import.meta.env.VITE_API_BASE_URL ?? "http://localhost:4000";

async function buscar<T>(caminho: string, lojaFiltro: number | "todas" | "minhas", dataInicio: string, dataFim: string): Promise<T> {
  const params = new URLSearchParams({ dataInicio, dataFim });
  if (lojaFiltro !== "todas") params.set("lojaId", String(lojaFiltro));
  const res = await fetch(`${API_BASE}${caminho}?${params}`, { credentials: "include" });
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new Error(data?.error ?? `Erro ${res.status}`);
  }
  return res.json();
}

export function fetchCurvaAbc(lojaFiltro: number | "todas" | "minhas", dataInicio: string, dataFim: string): Promise<ResultadoCurvaAbc> {
  return buscar("/api/curva-abc", lojaFiltro, dataInicio, dataFim);
}

// Gasto de Ads por anúncio no mesmo período. Consulta o Mercado Livre ao
// vivo, então pode demorar — a tela não espera por ela pra mostrar a curva.
export function fetchAdsCurvaAbc(lojaFiltro: number | "todas" | "minhas", dataInicio: string, dataFim: string): Promise<ResultadoAdsCurvaAbc> {
  return buscar("/api/curva-abc/ads", lojaFiltro, dataInicio, dataFim);
}
