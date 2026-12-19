import type { DetalheCampanhaControleAds, MetaControleAds, PainelControleAds, PlanoDeAcaoControleAds, StatusPlanoControleAds } from "../types/controleAds";

const API_BASE = import.meta.env.VITE_API_BASE_URL ?? "http://localhost:4000";

async function tratarResposta<T>(res: Response): Promise<T> {
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new Error(data?.error ?? `Erro ${res.status}`);
  }
  return res.json();
}

export async function fetchPainelControleAds(inicio: string, fim: string, atualizar = false): Promise<PainelControleAds> {
  const params = new URLSearchParams({ inicio, fim });
  if (atualizar) params.set("atualizar", "1");
  const res = await fetch(`${API_BASE}/api/controle-ads?${params}`, { credentials: "include" });
  return tratarResposta<PainelControleAds>(res);
}

export async function fetchDetalheCampanhaControleAds(
  lojaId: number,
  campanhaId: number,
  inicio: string,
  fim: string
): Promise<DetalheCampanhaControleAds> {
  const params = new URLSearchParams({ inicio, fim });
  const res = await fetch(`${API_BASE}/api/controle-ads/campanhas/${lojaId}/${campanhaId}?${params}`, { credentials: "include" });
  return tratarResposta<DetalheCampanhaControleAds>(res);
}

export async function fetchStatusPlanoControleAds(): Promise<StatusPlanoControleAds> {
  const res = await fetch(`${API_BASE}/api/controle-ads/plano-de-acao/status`, { credentials: "include" });
  return tratarResposta<StatusPlanoControleAds>(res);
}

export async function gerarPlanoDeAcaoControleAds(
  inicio: string,
  fim: string,
  lojaId?: number
): Promise<PlanoDeAcaoControleAds> {
  const res = await fetch(`${API_BASE}/api/controle-ads/plano-de-acao`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ inicio, fim, lojaId }),
  });
  return tratarResposta<PlanoDeAcaoControleAds>(res);
}

export async function salvarMetaControleAds(lojaId: number, meta: MetaControleAds): Promise<void> {
  const res = await fetch(`${API_BASE}/api/controle-ads/metas/${lojaId}`, {
    method: "PUT",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(meta),
  });
  await tratarResposta<{ ok: true }>(res);
}
