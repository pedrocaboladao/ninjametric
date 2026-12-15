import { pool } from "../db/pool";
import { listarProdutos } from "./produtosService";
import { normalizarSku } from "./financeiroService";
import { definirSkuDoItem, extrairSkuDoItem, MlItemFull } from "./mercadoLivreItems";
import { lerItem, lojaDoMercadoLivre } from "./editarAnuncioService";

// Troca de SKU em vários anúncios de uma vez (aba SKU do Editar anúncio, modo
// "Vários de uma vez"). Nasceu em 15/12/2026, quando a linha RESIFLEXSTANDARD
// virou RESIFLEXSELADOR e uns 1.800 anúncios das quatro lojas ficaram com SKU
// que não existe na Tabela de Preços.
//
// Segue as regras da troca de um só: nada muda sem confirmação na tela, só o SKU
// vai no pedido, cada anúncio é relido depois e cada troca fica em
// anuncio_sku_historico. Aqui ainda: o pedido leva o SKU que a pessoa viu na
// conferência, e quem mudou no meio é recusado. Anúncio com as cores dentro
// (variações) fica de fora: cada cor tem o próprio SKU.

const MAXIMO_POR_CONFERENCIA = 50;
const MAXIMO_POR_GRAVACAO = 10;
const EM_PARALELO = 5;

export interface SkuConferido {
  itemId: string;
  titulo: string | null;
  tipo: string | null;
  preco: number | null;
  skuHoje: string | null;
  skuNovo: string;
  // Preço de tabela e custo do SKU NOVO, pro tipo do anúncio.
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

function lerLinhas(valor: unknown, maximo: number): Array<{ itemId: string; skuNovo: string; skuHoje: string | null }> {
  if (!Array.isArray(valor) || valor.length === 0) throw new Error("Nenhum anúncio na lista.");
  if (valor.length > maximo) throw new Error(`No máximo ${maximo} anúncios por pedido.`);
  const vistos = new Set<string>();
  return valor.map((v) => {
    const itemId = typeof v?.itemId === "string" ? v.itemId.trim().toUpperCase() : "";
    const skuNovo = typeof v?.skuNovo === "string" ? v.skuNovo.trim() : "";
    if (!/^MLB\d+$/.test(itemId)) throw new Error("Código de anúncio inválido.");
    if (!skuNovo || skuNovo.length > 100 || /\s/.test(skuNovo)) throw new Error(`SKU novo inválido em ${itemId}.`);
    if (vistos.has(itemId)) throw new Error(`${itemId} aparece duas vezes na lista.`);
    vistos.add(itemId);
    return { itemId, skuNovo, skuHoje: typeof v?.skuHoje === "string" ? v.skuHoje : null };
  });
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

function porQueNaoDa(item: MlItemFull): string | null {
  if (item.status === "closed") return "O anúncio está encerrado.";
  if ((item.variations ?? []).length > 0) return "Tem as cores dentro do anúncio (cada uma com o seu SKU): troque pela busca de um anúncio só.";
  return null;
}

export async function conferirSkusEmLote(lojaId: number, bruto: unknown): Promise<SkuConferido[]> {
  const linhas = lerLinhas(bruto, MAXIMO_POR_CONFERENCIA);
  await lojaDoMercadoLivre(lojaId);
  const tabela = new Map((await listarProdutos()).map((p) => [normalizarSku(p.sku), p]));
  return emParalelo(linhas, EM_PARALELO, async ({ itemId, skuNovo }): Promise<SkuConferido> => {
    const produto = tabela.get(normalizarSku(skuNovo));
    const base: SkuConferido = {
      itemId,
      titulo: null,
      tipo: null,
      preco: null,
      skuHoje: null,
      skuNovo,
      precoTabela: null,
      custo: produto?.custo ?? null,
      foraDaPlanilha: !produto,
      semMudanca: false,
      problema: null,
    };
    try {
      const item = await lerItem(lojaId, itemId);
      const skuHoje = extrairSkuDoItem(item) ?? null;
      return {
        ...base,
        titulo: item.title,
        tipo: item.listing_type_id,
        preco: item.price,
        skuHoje,
        precoTabela: (item.listing_type_id === "gold_pro" ? produto?.precoPremium : produto?.precoClassico) || null,
        semMudanca: skuHoje === skuNovo,
        problema: porQueNaoDa(item),
      };
    } catch (err) {
      return { ...base, problema: err instanceof Error ? err.message.slice(0, 200) : "Não consegui ler o anúncio." };
    }
  });
}

const esperar = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function trocarSkusEmLote(usuario: { id: number; nome: string }, lojaId: number, bruto: unknown): Promise<SkuTrocado[]> {
  const linhas = lerLinhas(bruto, MAXIMO_POR_GRAVACAO);
  await lojaDoMercadoLivre(lojaId);
  return emParalelo(linhas, EM_PARALELO, async ({ itemId, skuNovo, skuHoje }): Promise<SkuTrocado> => {
    try {
      const item = await lerItem(lojaId, itemId);
      const problema = porQueNaoDa(item);
      if (problema) return { itemId, ok: false, erro: problema };
      const antigo = extrairSkuDoItem(item) ?? null;
      if (antigo === skuNovo) return { itemId, ok: true, erro: null };
      if (antigo !== skuHoje) return { itemId, ok: false, erro: `O SKU mudou desde a conferência (agora é ${antigo ?? "vazio"}). Confira de novo.` };

      // O que vale é o que ficou gravado: o Mercado Livre às vezes responde com
      // erro interno e a troca foi feita, e às vezes aceita e demora a mostrar.
      let erro: string | null = null;
      try {
        await definirSkuDoItem(lojaId, itemId, skuNovo, "O Mercado Livre não aceitou o SKU novo");
      } catch (err) {
        erro = err instanceof Error ? err.message : "O Mercado Livre não aceitou o SKU novo.";
      }
      let ficou = extrairSkuDoItem(await lerItem(lojaId, itemId)) ?? null;
      if (ficou !== skuNovo) {
        await esperar(2500);
        ficou = extrairSkuDoItem(await lerItem(lojaId, itemId)) ?? null;
      }
      // Pedido aceito também entra no histórico, mesmo se a leitura ainda mostra
      // o antigo: a troca pode aparecer depois.
      if (ficou === skuNovo || erro === null) {
        await pool.query(
          `INSERT INTO anuncio_sku_historico (loja_id, item_id, variacao_id, sku_antigo, sku_novo, usuario_id, usuario_nome)
           VALUES ($1, $2, NULL, $3, $4, $5, $6)`,
          [lojaId, itemId, antigo, skuNovo, usuario.id, usuario.nome]
        );
      }
      if (ficou === skuNovo) return { itemId, ok: true, erro: null };
      return { itemId, ok: false, erro: erro?.slice(0, 300) ?? "O Mercado Livre recebeu o pedido, mas o SKU ainda não mudou. Confira em alguns minutos." };
    } catch (err) {
      return { itemId, ok: false, erro: err instanceof Error ? err.message.slice(0, 300) : "Falha ao trocar o SKU." };
    }
  });
}
