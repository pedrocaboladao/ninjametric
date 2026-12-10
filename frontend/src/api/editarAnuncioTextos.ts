const API_BASE = import.meta.env.VITE_API_BASE_URL ?? "http://localhost:4000";

// Abas Título, Descrição e Ficha técnica da tela Editar anúncio. Espelha os
// tipos de backend/src/services/editarTextosService.ts.

export type PapelDoCampo = "define_familia" | "identifica_cor" | "da_cor" | "geral";
export type TipoDoCampo = "lista" | "sim_nao" | "texto" | "numero" | "numero_unidade";
export type CampoEditado = "titulo" | "descricao" | "ficha";

export interface CampoDaFicha {
  id: string;
  nome: string;
  valor: string | null;
  tipo: TipoDoCampo;
  opcoes: string[];
  unidades: string[];
  variosValores: boolean;
  obrigatorio: boolean;
  papel: PapelDoCampo;
}

export interface CorDaFamilia {
  itemId: string;
  cor: string;
  status: string | null;
  atual: boolean;
}

export interface TextosDoAnuncio {
  lojaId: number;
  lojaNome: string;
  itemId: string;
  foto: string | null;
  status: string | null;
  vendidos: number;
  // Na família é o nome da família; fora dela, o título do anúncio.
  titulo: string;
  tituloNoAr: string;
  emFamilia: boolean;
  catalogo: boolean;
  limiteTitulo: number;
  descricao: string;
  limiteDescricao: number;
  ficha: CampoDaFicha[];
  familia: CorDaFamilia[];
}

export interface ResultadoDaCor {
  itemId: string;
  cor: string;
  ok: boolean;
  // Já estava com o valor pedido: nada foi enviado pra esse anúncio.
  semMudanca?: boolean;
  // O Mercado Livre aceitou, mas a conferência depois de gravar não bateu.
  aviso?: string;
  erro?: string;
}

export interface CampoNoHistorico {
  id: string;
  nome: string;
  valor: string | null;
}

export interface HistoricoDeTextos {
  id: number;
  lojaId: number;
  lojaNome: string;
  itemId: string;
  campo: CampoEditado;
  antes: { texto?: string | null; campos?: CampoNoHistorico[] };
  depois: { texto?: string | null; campos?: CampoNoHistorico[] };
  loteId: string | null;
  usuarioNome: string | null;
  criadoEm: string;
}

export interface PedidoDeTextos {
  lojaId: number;
  itemId: string;
  campo: CampoEditado;
  titulo?: string;
  descricao?: string;
  ficha?: { id: string; valor: string }[];
  // O que estava na tela quando a pessoa editou: se o anúncio mudou no meio,
  // o servidor recusa em vez de gravar por cima.
  base?: { titulo?: string; descricao?: string; ficha?: Record<string, string | null> };
  todasAsCores?: boolean;
}

async function tratar<T>(res: Response): Promise<T> {
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new Error(data?.error ?? `Erro ${res.status}`);
  }
  return res.json();
}

export async function lerTextos(lojaId: number, anuncio: string): Promise<TextosDoAnuncio> {
  const params = new URLSearchParams({ lojaId: String(lojaId), anuncio });
  return tratar(await fetch(`${API_BASE}/api/editar-anuncio/textos?${params}`, { credentials: "include" }));
}

export async function gravarTextos(pedido: PedidoDeTextos): Promise<{ resultados: ResultadoDaCor[]; anuncio: TextosDoAnuncio }> {
  return tratar(
    await fetch(`${API_BASE}/api/editar-anuncio/textos`, {
      method: "PUT",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(pedido),
    })
  );
}

export async function fetchHistoricoDeTextos(): Promise<HistoricoDeTextos[]> {
  return tratar(await fetch(`${API_BASE}/api/editar-anuncio/textos/historico`, { credentials: "include" }));
}
