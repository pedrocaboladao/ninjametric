const API_BASE = import.meta.env.VITE_API_BASE_URL ?? "http://localhost:4000";
const BASE = `${API_BASE}/api/reclamacoes`;

export type Situacao = "abertas" | "fechadas";

// As abas da tela: as duas situações e a lista das que pesam na reputação.
export type Aba = Situacao | "afetadas";

export interface VendasAfetadas {
  oficial: { quantas: number | null; taxa: number | null; periodo: string | null; quantasReais: number | null; taxaReal: number | null; protegidaAte: string | null } | null;
  reclamacoes: Reclamacao[];
  conferidas: number;
  desde: string;
  completa: boolean;
  avisos: string[];
}

export interface AcaoDaLoja {
  codigo: string;
  nome: string;
  obrigatoria: boolean;
  prazo: string | null;
}

export interface Reputacao {
  situacao: string | null;
  daPraEvitar: boolean | null;
  prazo: string | null;
}

export interface ProdutoDaVenda {
  itemId: string | null;
  titulo: string;
  sku: string | null;
  quantidade: number;
  precoUnitario: number | null;
}

export interface Reclamacao {
  id: string;
  tipo: string | null;
  tipoNome: string;
  etapa: string | null;
  etapaNome: string;
  situacao: string | null;
  motivoCodigo: string | null;
  motivo: string;
  recurso: string | null;
  recursoId: string | null;
  abertaEm: string | null;
  atualizadaEm: string | null;
  temDevolucao: boolean;
  acoes: AcaoDaLoja[];
  prazo: string | null;
  // respondent = a loja, complainant = o comprador, mediator = o Mercado Livre.
  vez: string | null;
  vezNome: string | null;
  resumo: string | null;
  resumoDetalhe: string | null;
  problema: string | null;
  reputacao: Reputacao | null;
  comprador: string | null;
  totalDaVenda: number | null;
  produtos: ProdutoDaVenda[];
  desfecho: string | null;
  avisos: string[];
}

export interface ListaDeReclamacoes {
  total: number;
  reclamacoes: Reclamacao[];
  cortada: boolean;
  nota: string | null;
}

export interface Mensagem {
  de: string;
  para: string | null;
  texto: string;
  em: string | null;
  etapa: string | null;
  anexos: string[];
}

export interface DetalheDaReclamacao {
  reclamacao: Reclamacao;
  titulo: string | null;
  descricao: string | null;
  devolucao: { situacao: string; dinheiro: string | null } | null;
  mensagens: Mensagem[];
  solucoesPedidas: Array<{ quem: string; pedido: string; situacao: string | null }>;
  avisos: string[];
  cru: Record<string, unknown>;
}

async function tratar<T>(res: Response): Promise<T> {
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new Error(data?.error ?? `Erro ${res.status}`);
  }
  return res.json();
}

// As lojas que estão no teste das reclamações (ids).
export async function fetchLojasDasReclamacoes(): Promise<number[]> {
  const data = await tratar<{ lojas: number[] }>(await fetch(`${BASE}/lojas`, { credentials: "include" }));
  return data.lojas;
}

export async function fetchReclamacoes(lojaId: number, situacao: Situacao): Promise<ListaDeReclamacoes> {
  return tratar(await fetch(`${BASE}?lojaId=${lojaId}&situacao=${situacao}`, { credentials: "include" }));
}

export async function fetchReclamacao(lojaId: number, id: string): Promise<DetalheDaReclamacao> {
  return tratar(await fetch(`${BASE}/${encodeURIComponent(id)}?lojaId=${lojaId}`, { credentials: "include" }));
}

// Vendas dos últimos 60 dias que pesam na reputação, abertas e fechadas.
export async function fetchAfetadas(lojaId: number): Promise<VendasAfetadas> {
  return tratar(await fetch(`${BASE}/afetadas?lojaId=${lojaId}`, { credentials: "include" }));
}
