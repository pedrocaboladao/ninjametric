import { pool } from "../db/pool";
import {
  listarPromocoesDaConta,
  type PromocaoDaContaMl,
  type CampanhaPropriaMl,
  type CampanhaExpirandoDaLoja,
} from "./mercadoLivreApi";

// A lista de promoções da conta que o Mercado Livre devolve
// (/seller-promotions/users/{id}) não é confiável: medido em 31/12/2026, ela
// trazia só as campanhas próprias criadas naquele dia. Hangar e Maringá Full
// vinham com total 0, sem erro, com campanhas no ar (abertas pelo código, as
// campanhas respondiam normal, com os anúncios e os preços); Catedral, Inga e
// Perpétua só mostravam as renovadas em 31/12, e não as de 20/12 que ainda
// rodavam. Com a lista vazia a Central de Promoções abria como se a loja não
// tivesse campanha, e o Raio-x e o "Abrir espaço" contavam todo mundo como
// fora de promoção.
//
// Por isso a lista do Mercado Livre é completada com as campanhas que o painel
// acompanha (promocoes_campanhas), cuja situação é conferida uma a uma, pelo
// código, a cada 4h (sincronizarStatusCampanhas). Campanha criada direto no
// site do Mercado Livre e nunca aberta pelo painel continua dependendo da
// lista dele.
export async function promocoesDaConta(lojaId: number, mlUserId: number | string): Promise<PromocaoDaContaMl[]> {
  const doMercadoLivre = await listarPromocoesDaConta(lojaId, mlUserId);
  const jaVieram = new Set(doMercadoLivre.map((p) => p.id).filter(Boolean));
  const { rows } = await pool.query<{ promotion_id: string; nome: string; status: string; data_inicio: string; data_fim: string }>(
    `SELECT DISTINCT ON (promotion_id)
            promotion_id, nome, status, data_inicio::text AS data_inicio, data_fim::text AS data_fim
     FROM promocoes_campanhas
     WHERE loja_id = $1
       AND status IN ('started', 'pending')
       AND data_fim >= (now() AT TIME ZONE 'America/Sao_Paulo')::date
     ORDER BY promotion_id, id DESC`,
    [lojaId]
  );
  const doPainel: PromocaoDaContaMl[] = rows
    .filter((r) => !jaVieram.has(r.promotion_id))
    .map((r) => ({
      id: r.promotion_id,
      type: "SELLER_CAMPAIGN",
      status: r.status,
      name: r.nome,
      start_date: `${r.data_inicio}T00:00:00`,
      finish_date: `${r.data_fim}T00:00:00`,
    }));
  return [...doMercadoLivre, ...doPainel];
}

// Campanhas próprias (SELLER_CAMPAIGN) da loja que estão rodando ou programadas.
export async function campanhasPropriasDaLoja(lojaId: number, mlUserId: number | string): Promise<CampanhaPropriaMl[]> {
  return (await promocoesDaConta(lojaId, mlUserId))
    .filter((p) => p.type === "SELLER_CAMPAIGN" && (p.status === "started" || p.status === "pending") && p.id)
    .map((p) => ({
      promotionId: p.id as string,
      nome: p.name ?? "Campanha própria",
      status: p.status,
      inicio: p.start_date ?? null,
      fim: p.finish_date ?? null,
    }));
}

// A campanha própria em andamento que vence mais cedo.
export async function campanhaPropriaQueVencePrimeiro(lojaId: number, mlUserId: number | string): Promise<CampanhaExpirandoDaLoja | null> {
  let maisProxima: CampanhaExpirandoDaLoja | null = null;
  for (const p of await promocoesDaConta(lojaId, mlUserId)) {
    if (p.type !== "SELLER_CAMPAIGN" || p.status !== "started" || !p.finish_date || !p.id) continue;
    if (!maisProxima || p.finish_date < maisProxima.finishDate) {
      maisProxima = { promotionId: p.id, nome: p.name ?? "Campanha própria", finishDate: p.finish_date };
    }
  }
  return maisProxima;
}
