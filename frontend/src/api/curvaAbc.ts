import type { ResultadoCurvaAbc } from "../types/curvaAbc";

const API_BASE = import.meta.env.VITE_API_BASE_URL ?? "http://localhost:4000";

export async function fetchCurvaAbc(
  lojaFiltro: number | "todas" | "minhas",
  dataInicio: string,
  dataFim: string
): Promise<ResultadoCurvaAbc> {
  const params = new URLSearchParams({ dataInicio, dataFim });
  if (lojaFiltro !== "todas") params.set("lojaId", String(lojaFiltro));
  const res = await fetch(`${API_BASE}/api/curva-abc?${params}`, { credentials: "include" });
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new Error(data?.error ?? `Erro ${res.status}`);
  }
  return res.json();
}
