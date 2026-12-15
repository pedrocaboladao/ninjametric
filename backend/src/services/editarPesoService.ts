import { pool } from "../db/pool";
import { atualizarFichaDoItem, extrairSkuDoItem, MlItemFull } from "./mercadoLivreItems";
import { lerItem, lojaDoMercadoLivre } from "./editarAnuncioService";
import { pesoDoSkuEmGramas, embalagemDoAnuncio, acharEmbalagemNoGrupo, numeroDoAtributo, medidasDe } from "./catalogosService";

// Peso da embalagem pelo SKU em qualquer anúncio (aba SKU do Editar anúncio,
// modo "Peso da embalagem"). Pedido do dono em 15/12/2026, pra acabar com a
// margem negativa que vem de frete calculado com peso errado. Mesma regra do
// módulo Catálogos: o peso do SKU (18KG = 18 kg; litro conta como quilo) e o
// cadastro certo é o mais comum no grupo entre os que batem (97% a 120%).
//
// Medido nas 4 lojas do dono nesse dia: 10.640 anúncios com peso fora do SKU,
// 9.177 ABAIXO (ex.: RESIFLEX-45KG com ~20 kg) e 1.292 ACIMA. Os dois lados
// são tratados diferente na tela:
// - acima: infla o frete estimado e a margem fica negativa. É o caso que se
//   corrige por padrão. Em SKU de LITRO, acima de até 2x pode ser o peso de
//   verdade (tinta pesa mais que água: RECICLADA-18L com 23 a 26,7 kg), então
//   só conta como errado acima do dobro.
// - abaixo: corrigir sobe o frete e baixa a margem. Só com caixinha própria.

const MAXIMO_POR_CONFERENCIA = 50;
const MAXIMO_POR_GRAVACAO = 5;

export type SituacaoDoPeso = "certo" | "acima" | "abaixo" | "sem_peso" | "litro_pesado" | "sem_regra" | "nao_da";

export interface PesoConferidoNoAnuncio {
  itemId: string;
  titulo: string | null;
  sku: string | null;
  situacao: SituacaoDoPeso;
  pesoDoSkuGramas: number | null;
  pesoAtualGramas: number | null;
  medidasAtuais: string | null;
  // Pra onde vai; null = ninguém do grupo tem o cadastro certo pra esse SKU.
  novo: { pesoGramas: number; medidas: string } | null;
  problema: string | null;
}

function ehLitro(sku: string): boolean {
  return /\d(?:L|LT|LTS|LITROS?)(?:-|$)/i.test(sku);
}

function situacaoDe(item: MlItemFull, sku: string | null): { situacao: SituacaoDoPeso; gramas: number | null } {
  if ((item.variations ?? []).length > 0) return { situacao: "nao_da", gramas: null };
  const gramas = pesoDoSkuEmGramas(sku);
  if (gramas === null || !sku) return { situacao: "sem_regra", gramas: null };
  if (embalagemDoAnuncio(item, 0, gramas)) return { situacao: "certo", gramas };
  const atual = numeroDoAtributo(item.attributes ?? [], "SELLER_PACKAGE_WEIGHT");
  if (atual === null) return { situacao: "sem_peso", gramas };
  if (atual < gramas) return { situacao: "abaixo", gramas };
  if (ehLitro(sku) && atual <= gramas * 2) return { situacao: "litro_pesado", gramas };
  return { situacao: "acima", gramas };
}

function lerIds(valor: unknown, maximo: number): string[] {
  if (!Array.isArray(valor) || valor.length === 0) throw new Error("Nenhum anúncio na lista.");
  if (valor.length > maximo) throw new Error(`No máximo ${maximo} anúncios por pedido.`);
  const ids = [...new Set(valor.map((v) => (typeof v === "string" ? v.trim().toUpperCase() : "")))];
  if (ids.some((id) => !/^MLB\d+$/.test(id))) throw new Error("Código de anúncio inválido.");
  return ids;
}

async function emParalelo<T, R>(itens: T[], limite: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const saida: R[] = new Array(itens.length);
  let proximo = 0;
  await Promise.all(
    Array.from({ length: Math.min(limite, itens.length) }, async () => {
      while (proximo < itens.length) {
        const i = proximo++;
        saida[i] = await fn(itens[i]);
      }
    })
  );
  return saida;
}

export async function conferirPesos(lojaId: number, bruto: unknown): Promise<PesoConferidoNoAnuncio[]> {
  const ids = lerIds(bruto, MAXIMO_POR_CONFERENCIA);
  await lojaDoMercadoLivre(lojaId);
  return emParalelo(ids, 4, async (itemId): Promise<PesoConferidoNoAnuncio> => {
    const base: PesoConferidoNoAnuncio = {
      itemId,
      titulo: null,
      sku: null,
      situacao: "nao_da",
      pesoDoSkuGramas: null,
      pesoAtualGramas: null,
      medidasAtuais: null,
      novo: null,
      problema: null,
    };
    try {
      const item = await lerItem(lojaId, itemId);
      const sku = extrairSkuDoItem(item) ?? null;
      const { situacao, gramas } = situacaoDe(item, sku);
      const linha: PesoConferidoNoAnuncio = {
        ...base,
        titulo: item.title,
        sku,
        situacao,
        pesoDoSkuGramas: gramas,
        pesoAtualGramas: numeroDoAtributo(item.attributes ?? [], "SELLER_PACKAGE_WEIGHT"),
        medidasAtuais: medidasDe(item.attributes ?? []),
        problema: situacao === "nao_da" ? "Tem as cores dentro do anúncio: o peso de cada cor não é corrigido por aqui." : null,
      };
      if (item.status === "closed") return { ...linha, situacao: "nao_da", problema: "O anúncio está encerrado." };
      if ((situacao === "acima" || situacao === "abaixo" || situacao === "sem_peso") && sku && gramas) {
        const nova = await acharEmbalagemNoGrupo(sku, gramas);
        linha.novo = nova ? { pesoGramas: nova.pesoGramas, medidas: `${nova.altura} x ${nova.largura} x ${nova.comprimento}` } : null;
      }
      return linha;
    } catch (err) {
      return { ...base, problema: err instanceof Error ? err.message.slice(0, 200) : "Não consegui ler o anúncio." };
    }
  });
}

export interface PesoCorrigidoNoAnuncio {
  itemId: string;
  ok: boolean;
  erro: string | null;
}

const esperar = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Corrige até 5 anúncios. Cada um é relido na hora: só troca se o cadastro de
// hoje ainda é o que a tela mostrou (peso atual), e só conta como corrigido se
// o peso ficou o do SKU. O histórico vai pra catalogo_pesos_historico (a mesma
// tabela da correção do módulo Catálogos).
export async function corrigirPesos(usuario: { id: number; nome: string }, lojaId: number, bruto: unknown): Promise<PesoCorrigidoNoAnuncio[]> {
  if (!Array.isArray(bruto) || bruto.length === 0) throw new Error("Nenhum anúncio na lista.");
  if (bruto.length > MAXIMO_POR_GRAVACAO) throw new Error(`No máximo ${MAXIMO_POR_GRAVACAO} anúncios por pedido.`);
  const pedidos = bruto.map((v) => ({
    itemId: typeof v?.itemId === "string" ? v.itemId.trim().toUpperCase() : "",
    pesoVisto: Number.isFinite(Number(v?.pesoVisto)) ? Number(v.pesoVisto) : null,
  }));
  if (pedidos.some((p) => !/^MLB\d+$/.test(p.itemId))) throw new Error("Código de anúncio inválido.");
  const loja = await lojaDoMercadoLivre(lojaId);

  const anotar = async (itemId: string, sku: string | null, antes: string, depois: string, resultado: string, detalhe: string | null) => {
    try {
      await pool.query(
        `INSERT INTO catalogo_pesos_historico (loja_id, item_id, sku, antes, depois, resultado, detalhe, usuario_id, usuario_nome)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [lojaId, itemId, sku, antes, depois, resultado, detalhe ?? "Editar anúncio, peso da embalagem", usuario.id, usuario.nome]
      );
    } catch (err) {
      console.error("Editar anúncio: não consegui gravar o histórico do peso:", err);
    }
  };
  const emTexto = (pesoGramas: number | null, medidas: string | null) => `${pesoGramas ?? "sem peso"} g | ${medidas ?? "sem medidas"}`;

  return emParalelo(pedidos, 2, async ({ itemId, pesoVisto }): Promise<PesoCorrigidoNoAnuncio> => {
    const falha = (erro: string): PesoCorrigidoNoAnuncio => ({ itemId, ok: false, erro });
    try {
      const item = await lerItem(lojaId, itemId);
      if (Number((item as { seller_id?: number | string }).seller_id) !== Number(loja.ml_user_id)) return falha("O anúncio não é dessa loja.");
      if (item.status === "closed") return falha("O anúncio está encerrado.");
      const sku = extrairSkuDoItem(item) ?? null;
      const { situacao, gramas } = situacaoDe(item, sku);
      if (situacao === "certo") return { itemId, ok: true, erro: null };
      if (situacao !== "acima" && situacao !== "abaixo" && situacao !== "sem_peso") return falha("Esse anúncio não entra na correção pelo SKU.");
      const atual = numeroDoAtributo(item.attributes ?? [], "SELLER_PACKAGE_WEIGHT");
      if ((atual ?? null) !== pesoVisto) return falha("O peso mudou desde a conferência. Confira de novo.");
      const nova = await acharEmbalagemNoGrupo(sku as string, gramas as number);
      if (!nova) return falha("Nenhum anúncio do grupo com esse SKU tem peso e medidas batendo com o SKU.");
      const antes = emTexto(atual, medidasDe(item.attributes ?? []));
      const trocar = async (): Promise<string | null> => {
        try {
          await atualizarFichaDoItem(lojaId, itemId, [
            { id: "SELLER_PACKAGE_WEIGHT", value_name: nova.peso },
            { id: "SELLER_PACKAGE_HEIGHT", value_name: nova.altura },
            { id: "SELLER_PACKAGE_WIDTH", value_name: nova.largura },
            { id: "SELLER_PACKAGE_LENGTH", value_name: nova.comprimento },
          ]);
          return null;
        } catch (err) {
          await esperar(2500);
          return err instanceof Error ? err.message : "O Mercado Livre recusou a troca.";
        }
      };
      // O que vale é o que ficou gravado (ver corrigirPesosDosCriados).
      let erro = await trocar();
      let relido = await lerItem(lojaId, itemId);
      if (erro && !embalagemDoAnuncio(relido, lojaId, gramas as number)) {
        erro = await trocar();
        relido = await lerItem(lojaId, itemId);
      }
      const ficou = emTexto(numeroDoAtributo(relido.attributes ?? [], "SELLER_PACKAGE_WEIGHT"), medidasDe(relido.attributes ?? []));
      if (embalagemDoAnuncio(relido, lojaId, gramas as number)) {
        await anotar(itemId, sku, antes, ficou, "corrigido", erro ? "Editar anúncio: o Mercado Livre respondeu com erro, mas a troca ficou gravada." : null);
        return { itemId, ok: true, erro: null };
      }
      await anotar(itemId, sku, antes, ficou, erro ? "falhou" : "nao_mudou", (erro ?? "Aceitou o pedido, mas o peso não ficou o do SKU.").slice(0, 600));
      return falha((erro ?? "O Mercado Livre aceitou o pedido, mas o peso não mudou.").slice(0, 300));
    } catch (err) {
      return falha(err instanceof Error ? err.message.slice(0, 300) : "Falha ao corrigir o peso.");
    }
  });
}
