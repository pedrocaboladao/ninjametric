const API_BASE = import.meta.env.VITE_API_BASE_URL ?? "http://localhost:4000";

export interface FotoDoAnuncio {
  id: string;
  url: string;
}

export interface VariacaoComFotos {
  id: number;
  nome: string;
  // ids das fotos que essa variação mostra, na ordem
  fotos: string[];
}

export interface EstadoDasFotos {
  fotos: FotoDoAnuncio[];
  variacoes: VariacaoComFotos[];
}

export interface AnuncioComFotos extends EstadoDasFotos {
  lojaId: number;
  lojaNome: string;
  itemId: string;
  titulo: string;
  preco: number;
  status: string;
  link: string;
  catalogo: boolean;
  familia: boolean;
  // nome desta cor dentro da família; null fora de família
  cor: string | null;
  assinatura: string;
}

export interface HistoricoFotos {
  id: number;
  lojaId: number;
  lojaNome: string;
  itemId: string;
  titulo: string | null;
  usuarioNome: string | null;
  criadoEm: string;
  antes: EstadoDasFotos;
  depois: EstadoDasFotos;
}

async function tratar<T>(res: Response): Promise<T> {
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new Error(data?.error ?? `Erro ${res.status}`);
  }
  return res.json();
}

export async function buscarFotos(lojaId: number, anuncio: string): Promise<AnuncioComFotos> {
  const params = new URLSearchParams({ lojaId: String(lojaId), anuncio });
  return tratar(await fetch(`${API_BASE}/api/editor-fotos?${params}`, { credentials: "include" }));
}

// O anúncio buscado (primeiro da lista) e, se ele é uma cor de família, as outras cores.
export async function buscarFamiliaDeFotos(lojaId: number, anuncio: string): Promise<{ anuncios: AnuncioComFotos[]; aviso: string | null }> {
  const params = new URLSearchParams({ lojaId: String(lojaId), anuncio });
  return tratar(await fetch(`${API_BASE}/api/editor-fotos/familia?${params}`, { credentials: "include" }));
}

export async function enviarFotoDoAnuncio(lojaId: number, arquivo: File): Promise<FotoDoAnuncio> {
  const corpo = new FormData();
  corpo.append("lojaId", String(lojaId));
  corpo.append("foto", arquivo);
  return tratar(await fetch(`${API_BASE}/api/editor-fotos/upload`, { method: "POST", credentials: "include", body: corpo }));
}

export async function alterarFotos(corpo: {
  lojaId: number;
  itemId: string;
  assinatura: string;
  fotos?: string[];
  variacoes?: { id: number; fotos: string[] }[];
}): Promise<{ anuncio: AnuncioComFotos; aviso: string | null }> {
  return tratar(
    await fetch(`${API_BASE}/api/editor-fotos`, {
      method: "PUT",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(corpo),
    })
  );
}

export async function fetchHistoricoFotos(): Promise<HistoricoFotos[]> {
  return tratar(await fetch(`${API_BASE}/api/editor-fotos/historico`, { credentials: "include" }));
}
