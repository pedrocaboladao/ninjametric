const API_BASE = import.meta.env.VITE_API_BASE_URL ?? "http://localhost:4000";

export interface LinhaDeEstoque {
  // null = anúncio sem cores dentro (o estoque é do anúncio).
  variacaoId: number | null;
  nome: string | null;
  sku: string | null;
  estoque: number;
  vendidas: number | null;
}

export interface EstoqueConferido {
  itemId: string;
  titulo: string | null;
  status: string | null;
  pausadoSemEstoque: boolean;
  catalogo: boolean;
  linhas: LinhaDeEstoque[];
  dividemEstoque: string[];
  problema: string | null;
}

export interface EstoqueMudado {
  itemId: string;
  ok: boolean;
  erro: string | null;
  aviso: string | null;
  status: string | null;
  linhas: { variacaoId: number | null; estoque: number }[];
}

export interface HistoricoDeEstoque {
  id: number;
  lojaId: number;
  lojaNome: string;
  itemId: string;
  titulo: string | null;
  variacaoId: number | null;
  nome: string | null;
  sku: string | null;
  estoqueAntes: number;
  estoquePedido: number;
  estoqueDepois: number | null;
  resultado: string;
  erro: string | null;
  loteId: string | null;
  usuarioNome: string | null;
  criadoEm: string;
}

export interface PedidoDeEstoque {
  itemId: string;
  linhas: { variacaoId: number | null; estoqueVisto: number; estoqueNovo: number }[];
}

async function tratar<T>(res: Response): Promise<T> {
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new Error(data?.error ?? `Erro ${res.status}`);
  }
  return res.json();
}

// Só leitura: mostra o estoque de hoje de cada anúncio (e de cada cor de dentro).
export async function conferirEstoques(lojaId: number, itens: string[]): Promise<EstoqueConferido[]> {
  return tratar(
    await fetch(`${API_BASE}/api/editar-anuncio/estoque/conferir`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ lojaId, itens }),
    })
  );
}

export async function mudarEstoques(lojaId: number, pedidos: PedidoDeEstoque[], loteId: string): Promise<EstoqueMudado[]> {
  return tratar(
    await fetch(`${API_BASE}/api/editar-anuncio/estoque`, {
      method: "PUT",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ lojaId, pedidos, loteId, confirmacao: "MUDAR" }),
    })
  );
}

export async function fetchHistoricoDeEstoque(): Promise<HistoricoDeEstoque[]> {
  return tratar(await fetch(`${API_BASE}/api/editar-anuncio/estoque/historico`, { credentials: "include" }));
}
