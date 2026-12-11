const API_BASE = import.meta.env.VITE_API_BASE_URL ?? "http://localhost:4000";
const BASE = `${API_BASE}/api/raio-x`;

export type DestinoDoRaioX = "revisar_anuncios" | "central_promocoes" | "editar_anuncio" | "curva_abc" | "perguntas";

export interface ExemploDoRaioX {
  itemId: string;
  titulo: string;
  link: string | null;
  sku: string | null;
  // Preço em que o anúncio está vendendo agora (o promocional, se tiver).
  preco: number | null;
  tabela: number | null;
  unidades30: number;
  valor: number | null;
  nota: string | null;
}

export interface AcaoDoRaioX {
  chave: string;
  titulo: string;
  quantos: number;
  valor: number | null;
  valorRotulo: string | null;
  explicacao: string | null;
  destino: DestinoDoRaioX | null;
  semSolucao: string | null;
  exemplos: ExemploDoRaioX[];
}

interface Medida {
  taxa: number;
  quantas: number;
}

export interface ReputacaoDoRaioX {
  nivel: string | null;
  medalha: string | null;
  vendas60: number;
  reclamacoes: Medida;
  atrasos: Medida;
  cancelamentos: Medida;
  perguntasSemResposta: number | null;
  tempoDeRespostaMin: number | null;
}

export interface VendasDoRaioX {
  de: string;
  ate: string;
  faturamento: number;
  margem: number;
  faturamentoComCusto: number;
  unidades: number;
  faturamentoAnterior: number;
  unidadesAnterior: number;
  diasLidos: number;
  diasLidosAnterior: number;
}

export interface AnunciosDoRaioX {
  ativos: number;
  pausados: number;
  paraRevisar: number;
  semEstoque: number;
  semEstoqueFull: number;
  porPreco: number;
  outrasPenalidades: number;
}

export interface PrecoDoRaioX {
  lidos: number;
  comparados: number;
  naTabela: number;
  acima: number;
  abaixo: number;
  abaixoEmCampanhaDoMl: number;
  premiumNoPrecoDeClassico: number;
  semPromocao: number;
  semPromocaoAcima: number;
  semSku: number;
  foraDaPlanilha: number;
  skusForaDaPlanilha: number;
  coresComPrecosDiferentes: number;
}

export interface AdsDoRaioX {
  gasto: number;
  receita: number;
  anunciando: number;
  gastoSemVenda: number;
  anunciosSemVenda: number;
}

export interface RetratoDaLoja {
  lojaId: number;
  lojaNome: string;
  dia: string;
  geradoEm: string;
  segundos: number;
  falhas: string[];
  reputacao: ReputacaoDoRaioX | null;
  vendas: VendasDoRaioX | null;
  anuncios: AnunciosDoRaioX | null;
  preco: PrecoDoRaioX | null;
  ads: AdsDoRaioX | null;
  acoes: AcaoDoRaioX[];
}

export interface LojaNoRaioX {
  lojaId: number;
  lojaNome: string;
  retrato: RetratoDaLoja | null;
  anterior: { dia: string; acoes: Record<string, { quantos: number; valor: number | null }> } | null;
  gerando: boolean;
  erro: string | null;
}

async function tratar<T>(res: Response): Promise<T> {
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new Error(data?.error ?? `Erro ${res.status}`);
  }
  return res.json();
}

export async function fetchRaioX(): Promise<LojaNoRaioX[]> {
  const data = await tratar<{ lojas: LojaNoRaioX[] }>(await fetch(BASE, { credentials: "include" }));
  return data.lojas;
}

// Põe a loja (ou as quatro) na fila pra montar o retrato de novo. Responde na hora.
export async function pedirRetrato(lojaId: number | "todas"): Promise<void> {
  await tratar(
    await fetch(`${BASE}/atualizar`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ lojaId }),
    })
  );
}
