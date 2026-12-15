const API_BASE = import.meta.env.VITE_API_BASE_URL ?? "http://localhost:4000";

export interface VariacaoEditavel {
  id: number;
  nome: string;
  sku: string | null;
  custo: number | null;
  estoque: number | null;
  vendidas: number | null;
  combinacao: { id: string; nome: string; valor: string }[];
}

export interface HistoricoVariacao {
  id: number;
  lojaNome: string;
  itemId: string;
  titulo: string | null;
  variacaoId: string;
  nome: string | null;
  sku: string | null;
  estoque: number | null;
  vendidas: number | null;
  resultado: string;
  erro: string | null;
  usuarioNome: string | null;
  criadoEm: string;
}

export interface AnuncioEditavel {
  lojaId: number;
  lojaNome: string;
  itemId: string;
  titulo: string;
  foto: string | null;
  preco: number;
  sku: string | null;
  custo: number | null;
  variacoes: VariacaoEditavel[];
}

export interface HistoricoSku {
  id: number;
  lojaNome: string;
  itemId: string;
  variacaoId: string | null;
  skuAntigo: string | null;
  skuNovo: string;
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

export async function buscarAnuncio(lojaId: number, anuncio: string): Promise<AnuncioEditavel> {
  const params = new URLSearchParams({ lojaId: String(lojaId), anuncio });
  return tratar(await fetch(`${API_BASE}/api/editar-anuncio?${params}`, { credentials: "include" }));
}

export async function consultarCusto(sku: string): Promise<number | null> {
  const params = new URLSearchParams({ sku });
  const r = await tratar<{ custo: number | null }>(
    await fetch(`${API_BASE}/api/editar-anuncio/custo?${params}`, { credentials: "include" })
  );
  return r.custo;
}

export async function alterarSku(corpo: {
  lojaId: number;
  itemId: string;
  sku?: string;
  variacoes?: { id: number; sku: string }[];
}): Promise<AnuncioEditavel> {
  return tratar(
    await fetch(`${API_BASE}/api/editar-anuncio/sku`, {
      method: "PUT",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(corpo),
    })
  );
}

export interface SkuConferido {
  itemId: string;
  titulo: string | null;
  tipo: string | null;
  preco: number | null;
  skuHoje: string | null;
  skuNovo: string;
  precoTabela: number | null;
  custo: number | null;
  foraDaPlanilha: boolean;
  semMudanca: boolean;
  problema: string | null;
}

export interface SkuTrocado {
  itemId: string;
  ok: boolean;
  erro: string | null;
}

export async function conferirSkus(lojaId: number, linhas: { itemId: string; skuNovo: string }[]): Promise<SkuConferido[]> {
  return tratar(
    await fetch(`${API_BASE}/api/editar-anuncio/sku/lote/conferir`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ lojaId, linhas }),
    })
  );
}

export async function trocarSkus(
  lojaId: number,
  linhas: { itemId: string; skuHoje: string | null; skuNovo: string }[]
): Promise<SkuTrocado[]> {
  return tratar(
    await fetch(`${API_BASE}/api/editar-anuncio/sku/lote`, {
      method: "PUT",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ lojaId, linhas, confirmacao: "TROCAR" }),
    })
  );
}

export type SituacaoDoPeso = "certo" | "acima" | "abaixo" | "sem_peso" | "litro_pesado" | "sem_regra" | "nao_da";

export interface PesoConferidoNoAnuncio {
  itemId: string;
  titulo: string | null;
  sku: string | null;
  situacao: SituacaoDoPeso;
  pesoDoSkuGramas: number | null;
  pesoAtualGramas: number | null;
  medidasAtuais: string | null;
  novo: { pesoGramas: number; medidas: string } | null;
  problema: string | null;
}

export async function conferirPesos(lojaId: number, itens: string[]): Promise<PesoConferidoNoAnuncio[]> {
  return tratar(
    await fetch(`${API_BASE}/api/editar-anuncio/peso/conferir`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ lojaId, itens }),
    })
  );
}

export async function corrigirPesos(
  lojaId: number,
  itens: { itemId: string; pesoVisto: number | null }[]
): Promise<{ itemId: string; ok: boolean; erro: string | null }[]> {
  return tratar(
    await fetch(`${API_BASE}/api/editar-anuncio/peso`, {
      method: "PUT",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ lojaId, itens, confirmacao: "CORRIGIR" }),
    })
  );
}

// Tira cores de dentro do anúncio. Não tem volta. "base" é a lista de cores
// que a tela mostrava: o servidor recusa se o anúncio mudou no meio.
export async function tirarCores(corpo: {
  lojaId: number;
  itemId: string;
  variacaoIds: number[];
  base: number[];
}): Promise<{ anuncio: AnuncioEditavel; tiradas: { id: number; nome: string; sku: string | null }[] }> {
  return tratar(
    await fetch(`${API_BASE}/api/editar-anuncio/variacoes/tirar`, {
      method: "PUT",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...corpo, confirmacao: "TIRAR" }),
    })
  );
}

// Põe uma cor nova no anúncio, copiando preço, estoque e fotos da cor "modelo".
export async function adicionarCor(corpo: {
  lojaId: number;
  itemId: string;
  modeloId: number;
  combinacao: Record<string, string>;
  sku: string;
  base: number[];
}): Promise<{ anuncio: AnuncioEditavel; adicionada: { id: number; nome: string; sku: string } }> {
  return tratar(
    await fetch(`${API_BASE}/api/editar-anuncio/variacoes/adicionar`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...corpo, confirmacao: "ADICIONAR" }),
    })
  );
}

export async function fetchHistoricoVariacoes(): Promise<HistoricoVariacao[]> {
  return tratar(await fetch(`${API_BASE}/api/editar-anuncio/variacoes/historico`, { credentials: "include" }));
}

export async function fetchHistoricoSku(): Promise<HistoricoSku[]> {
  return tratar(await fetch(`${API_BASE}/api/editar-anuncio/historico`, { credentials: "include" }));
}
