import { pool } from "../db/pool";

// Aba "Anúncios por conta" da Agenda: uma lista que o dono escreve à mão
// ("Resiflex 18 kg") e vai ticando em quais contas aquele anúncio já foi
// feito. É um controle manual de propósito — não lê nada do Mercado Livre,
// porque "feito" aqui é o julgamento dele (anúncio no padrão, com as fotos
// certas etc.), não só "existe um MLB com esse nome".
//
// As contas são fixas, as 4 lojas originais, na ordem que ele pediu. Pra
// entrar outra conta basta acrescentar aqui: a tela desenha uma coluna por
// item desta lista e o banco aceita qualquer loja.
export const CONTAS_DOS_ANUNCIOS: ReadonlyArray<{ lojaId: number; nome: string }> = [
  { lojaId: 2, nome: "Catedral" },
  { lojaId: 1, nome: "Hangar" },
  { lojaId: 4, nome: "Perpétua" },
  { lojaId: 3, nome: "Inga Collors" },
];

const LIMITE_NOME = 200;
const LIMITE_OBSERVACAO = 500;

export interface AnuncioPorConta {
  id: number;
  nome: string;
  observacao: string | null;
  // lojaId das contas em que está marcado como feito
  feitos: number[];
  criadoEm: string;
}

export interface QuadroAnunciosPorConta {
  contas: ReadonlyArray<{ lojaId: number; nome: string }>;
  anuncios: AnuncioPorConta[];
}

function contaValida(lojaId: number): boolean {
  return CONTAS_DOS_ANUNCIOS.some((c) => c.lojaId === lojaId);
}

export async function listarAnunciosPorConta(): Promise<QuadroAnunciosPorConta> {
  const { rows } = await pool.query<{
    id: number;
    nome: string;
    observacao: string | null;
    feitos: number[] | null;
    criado_em: string;
  }>(
    `SELECT a.id, a.nome, a.observacao, a.criado_em,
            (SELECT array_agg(f.loja_id) FROM agenda_anuncios_contas_feitos f WHERE f.anuncio_id = a.id) AS feitos
     FROM agenda_anuncios_contas a
     ORDER BY a.criado_em DESC, a.id DESC`
  );
  return {
    contas: CONTAS_DOS_ANUNCIOS,
    anuncios: rows.map((r) => ({
      id: r.id,
      nome: r.nome,
      observacao: r.observacao,
      // marcação de uma conta que saiu da lista fica guardada, mas não conta
      feitos: (r.feitos ?? []).filter(contaValida),
      criadoEm: r.criado_em,
    })),
  };
}

// Mesmo nome escrito de novo (maiúscula/minúscula e espaço nas pontas não
// contam) quase sempre é distração — duas linhas iguais fariam o dono ticar
// numa e conferir na outra.
async function recusarNomeRepetido(nome: string, ignorarId?: number): Promise<void> {
  const { rows } = await pool.query<{ id: number }>(
    "SELECT id FROM agenda_anuncios_contas WHERE lower(nome) = lower($1) AND id <> $2 LIMIT 1",
    [nome, ignorarId ?? 0]
  );
  if (rows.length > 0) throw new Error("Já existe um anúncio com esse nome na lista.");
}

function limparNome(nome: string): string {
  const limpo = nome.trim().replace(/\s+/g, " ");
  if (!limpo) throw new Error("Escreva o nome do anúncio.");
  if (limpo.length > LIMITE_NOME) throw new Error(`O nome pode ter até ${LIMITE_NOME} caracteres.`);
  return limpo;
}

export async function criarAnuncioPorConta(usuarioId: number, nome: string): Promise<void> {
  const limpo = limparNome(nome);
  await recusarNomeRepetido(limpo);
  await pool.query("INSERT INTO agenda_anuncios_contas (nome, usuario_id) VALUES ($1, $2)", [limpo, usuarioId]);
}

export async function atualizarAnuncioPorConta(
  id: number,
  dados: { nome?: string; observacao?: string | null }
): Promise<void> {
  if (dados.nome !== undefined) {
    const limpo = limparNome(dados.nome);
    await recusarNomeRepetido(limpo, id);
    const { rowCount } = await pool.query("UPDATE agenda_anuncios_contas SET nome = $1 WHERE id = $2", [limpo, id]);
    if (rowCount === 0) throw new Error("Anúncio não encontrado.");
  }
  if (dados.observacao !== undefined) {
    const texto = (dados.observacao ?? "").trim();
    if (texto.length > LIMITE_OBSERVACAO) {
      throw new Error(`A observação pode ter até ${LIMITE_OBSERVACAO} caracteres.`);
    }
    const { rowCount } = await pool.query("UPDATE agenda_anuncios_contas SET observacao = $1 WHERE id = $2", [
      texto || null,
      id,
    ]);
    if (rowCount === 0) throw new Error("Anúncio não encontrado.");
  }
}

export async function excluirAnuncioPorConta(id: number): Promise<void> {
  const { rowCount } = await pool.query("DELETE FROM agenda_anuncios_contas WHERE id = $1", [id]);
  if (rowCount === 0) throw new Error("Anúncio não encontrado.");
}

export async function marcarAnuncioNaConta(
  id: number,
  lojaId: number,
  feito: boolean,
  usuarioId: number
): Promise<void> {
  if (!contaValida(lojaId)) throw new Error("Essa conta não faz parte da lista.");
  if (!feito) {
    await pool.query("DELETE FROM agenda_anuncios_contas_feitos WHERE anuncio_id = $1 AND loja_id = $2", [id, lojaId]);
    return;
  }
  const { rows } = await pool.query("SELECT 1 FROM agenda_anuncios_contas WHERE id = $1", [id]);
  if (rows.length === 0) throw new Error("Anúncio não encontrado.");
  await pool.query(
    `INSERT INTO agenda_anuncios_contas_feitos (anuncio_id, loja_id, usuario_id)
     VALUES ($1, $2, $3)
     ON CONFLICT (anuncio_id, loja_id) DO NOTHING`,
    [id, lojaId, usuarioId]
  );
}
