import type { PreviewAnuncio, ResultadoClone } from "../types/clonarAnuncio";
import type { Loja } from "./lojas";

const API_BASE = import.meta.env.VITE_API_BASE_URL ?? "http://localhost:4000";

async function tratarErro(res: Response): Promise<never> {
  const data = await res.json().catch(() => null);
  throw new Error(data?.error ?? `Erro ${res.status}`);
}

export async function fetchLojas(): Promise<Loja[]> {
  const res = await fetch(`${API_BASE}/api/clonar-anuncio/lojas`, { credentials: "include" });
  if (!res.ok) return tratarErro(res);
  const data = await res.json();
  return data.lojas;
}

export async function buscarPreview(url: string, lojaDestinoId: number): Promise<PreviewAnuncio> {
  const res = await fetch(`${API_BASE}/api/clonar-anuncio/preview`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "include",
    body: JSON.stringify({ url, lojaDestinoId }),
  });
  if (!res.ok) return tratarErro(res);
  return res.json();
}

export interface PublicarParams {
  url: string;
  lojaDestinoId: number;
  titulos: string[];
  listingType: string;
  ativarFlex: boolean;
  imagensPersonalizadas?: string[];
  imagensPorVariacao?: Record<number, string[]>;
  vincularCatalogo?: boolean;
  // Só vão quando o preço foi alterado na tela; sem eles o clone sai com o
  // preço do original.
  preco?: number;
  precosPorVariacao?: Record<number, number>;
}

export async function publicarClone(params: PublicarParams): Promise<ResultadoClone[]> {
  const res = await fetch(`${API_BASE}/api/clonar-anuncio/publicar`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "include",
    body: JSON.stringify(params),
  });
  if (!res.ok) return tratarErro(res);
  const data = await res.json();
  return data.resultados;
}
