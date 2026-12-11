import { pool } from "../db/pool";
import { lojaDoMercadoLivre, descobrirItemId, lerItem, nomeDaVariacao } from "./editarAnuncioService";
import { substituirFotosDoItem, enviarFoto, getAtributosDaCategoria, MlItemFull, MlCategoryAttribute } from "./mercadoLivreItems";
import { anunciosDasOutrasCores, nomeDaCor } from "./editarTextosService";

// Editor de fotos: troca, tira, junta e reordena as fotos de um anúncio que já
// está no ar, pela API oficial. Regras que o módulo segue: só grava quando uma
// pessoa confirma; manda só as fotos (preço, estoque, título e SKU não vão no
// pedido); recusa se o anúncio mudou desde que a tela abriu; confere no
// Mercado Livre depois de gravar; e guarda as fotos de antes em
// anuncio_fotos_historico pra dar pra voltar.

// Fotos por lista (o anúncio inteiro, ou cada variação).
export const MAX_FOTOS_POR_LISTA = 12;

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
  // anúncio de catálogo: o comprador vê as fotos da página do catálogo
  catalogo: boolean;
  // cada cor é um anúncio separado (modelo de família)
  familia: boolean;
  // nome desta cor dentro da família ("Branco", "Cinza · Fosco"); null fora de família
  cor: string | null;
  // retrato das fotos na hora da leitura; volta no pedido de alteração pra
  // recusar a gravação se o anúncio mudou nesse meio tempo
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

function assinaturaDe(fotos: string[], variacoes: Array<{ id: number; fotos: string[] }>): string {
  return `${fotos.join(",")}|${variacoes.map((v) => `${v.id}:${v.fotos.join(",")}`).join(";")}`;
}

function montar(lojaId: number, lojaNome: string, item: MlItemFull): AnuncioComFotos {
  const fotos = (item.pictures ?? []).map((p) => ({ id: p.id, url: p.secure_url ?? p.url }));
  const existentes = new Set(fotos.map((f) => f.id));
  const variacoes = (item.variations ?? []).map((v) => {
    const proprias = (v.picture_ids ?? []).filter((id) => existentes.has(id));
    return {
      id: v.id,
      nome: nomeDaVariacao(v),
      // variação sem foto ligada mostra todas as do anúncio
      fotos: proprias.length > 0 ? proprias : fotos.map((f) => f.id),
    };
  });
  return {
    lojaId,
    lojaNome,
    itemId: item.id,
    titulo: item.title,
    preco: item.price,
    status: item.status ?? "",
    link: item.permalink,
    catalogo: Boolean(item.catalog_listing),
    familia: Boolean(item.family_id),
    cor: null,
    fotos,
    variacoes,
    assinatura: assinaturaDe(
      fotos.map((f) => f.id),
      variacoes
    ),
  };
}

export async function buscarFotos(lojaId: number, entrada: string): Promise<AnuncioComFotos> {
  const loja = await lojaDoMercadoLivre(lojaId);
  const itemId = await descobrirItemId(lojaId, loja.ml_user_id as number, entrada);
  return montar(lojaId, loja.nome, await lerItem(lojaId, itemId));
}

// O anúncio buscado e, quando ele é uma cor de família, TODAS as outras cores
// junto (cada cor é um anúncio, com as próprias fotos). O buscado vem primeiro.
// A tela grava cor por cor pelo mesmo alterarFotos, então as travas de cada
// anúncio (assinatura, conferência, histórico) continuam valendo uma a uma.
//
// Família que não dá pra listar não derruba a tela: abre só a cor buscada, com
// um aviso — trocar foto de uma cor não desmonta a família (foto não entra na
// conta que junta as cores).
export async function buscarFamiliaDeFotos(
  lojaId: number,
  entrada: string
): Promise<{ anuncios: AnuncioComFotos[]; aviso: string | null }> {
  const loja = await lojaDoMercadoLivre(lojaId);
  const itemId = await descobrirItemId(lojaId, loja.ml_user_id as number, entrada);
  const item = await lerItem(lojaId, itemId);
  const principal = montar(lojaId, loja.nome, item);
  if (!item.family_name) return { anuncios: [principal], aviso: null };

  let definicoes: MlCategoryAttribute[] = [];
  try {
    definicoes = await getAtributosDaCategoria(item.category_id);
  } catch {
    // sem as definições, a cor aparece pelo código do anúncio
  }
  const corDe = (i: MlItemFull) => nomeDaCor(i.attributes ?? [], definicoes, i.id);
  principal.cor = corDe(item);

  let outros: string[];
  try {
    outros = await anunciosDasOutrasCores(lojaId, loja.ml_user_id as number, item);
  } catch (err) {
    console.error(`Editor de fotos: não consegui listar a família de ${itemId}:`, err);
    return {
      anuncios: [principal],
      aviso: "Não consegui listar as outras cores dessa família agora. Abri só a cor buscada; busque de novo pra tentar trazer todas.",
    };
  }

  const cores: AnuncioComFotos[] = [];
  let falhas = 0;
  for (let i = 0; i < outros.length; i += 5) {
    await Promise.all(
      outros.slice(i, i + 5).map(async (id) => {
        try {
          const lido = await lerItem(lojaId, id);
          cores.push({ ...montar(lojaId, loja.nome, lido), cor: corDe(lido) });
        } catch {
          falhas++;
        }
      })
    );
  }
  cores.sort((a, b) => (a.cor ?? a.itemId).localeCompare(b.cor ?? b.itemId, "pt-BR"));
  return {
    anuncios: [principal, ...cores],
    aviso: falhas > 0 ? `${falhas} ${falhas === 1 ? "cor da família não pôde ser lida e ficou" : "cores da família não puderam ser lidas e ficaram"} de fora da tela.` : null,
  };
}

// Foto do computador: vai pro Mercado Livre na conta da loja, sem ligar a
// anúncio nenhum, e volta o id (que entra no pedido de alteração) e o endereço
// (que a tela mostra).
export async function enviarFotoDoEditor(
  lojaId: number,
  arquivo: { buffer: Buffer; mimetype: string; nome: string }
): Promise<FotoDoAnuncio> {
  await lojaDoMercadoLivre(lojaId);
  return enviarFoto(lojaId, arquivo);
}

function lerLista(valor: unknown, onde: string): string[] {
  if (!Array.isArray(valor) || valor.length === 0) {
    throw new Error(`Deixe pelo menos uma foto ${onde}.`);
  }
  if (valor.length > MAX_FOTOS_POR_LISTA) {
    throw new Error(`Só cabem ${MAX_FOTOS_POR_LISTA} fotos ${onde}.`);
  }
  const ids: string[] = [];
  for (const v of valor) {
    if (typeof v !== "string" || !/^[A-Za-z0-9_-]{5,80}$/.test(v)) {
      throw new Error("Uma das fotos não foi reconhecida. Busque o anúncio de novo.");
    }
    if (!ids.includes(v)) ids.push(v);
  }
  return ids;
}

export async function alterarFotos(
  usuario: { id: number; nome: string },
  lojaId: number,
  itemId: string,
  pedido: { assinatura?: unknown; fotos?: unknown; variacoes?: unknown }
): Promise<{ anuncio: AnuncioComFotos; aviso: string | null }> {
  const loja = await lojaDoMercadoLivre(lojaId);
  if (!/^MLB\d+$/.test(itemId)) throw new Error("Código de anúncio inválido.");

  // Relê na hora de gravar: a lista enviada SUBSTITUI a do anúncio, então
  // gravar em cima de um anúncio que mudou apagaria o que mudou.
  const item = await lerItem(lojaId, itemId);
  const antes = montar(lojaId, loja.nome, item);
  if (pedido.assinatura !== antes.assinatura) {
    throw new Error(
      "As fotos desse anúncio mudaram no Mercado Livre depois que você abriu a tela. Busque o anúncio de novo e refaça a alteração."
    );
  }
  if (antes.status === "closed") {
    throw new Error("Esse anúncio está encerrado, e o Mercado Livre não aceita alteração em anúncio encerrado.");
  }

  let fotosDoAnuncio: string[];
  let fotosPorVariacao: Array<{ id: number; fotos: string[] }> = [];

  if (antes.variacoes.length > 0) {
    if (Array.isArray(pedido.variacoes)) {
      const pedidas = pedido.variacoes as Array<{ id?: unknown; fotos?: unknown }>;
      // TODAS as variações entram no pedido: o Mercado Livre apaga do anúncio
      // a variação que não for enviada.
      fotosPorVariacao = antes.variacoes.map((v) => {
        const pedida = pedidas.find((p) => Number(p?.id) === v.id);
        if (!pedida) throw new Error("Faltou uma das variações do anúncio. Busque o anúncio de novo.");
        return { id: v.id, fotos: lerLista(pedida.fotos, `na variação ${v.nome}`) };
      });
      if (pedidas.length !== antes.variacoes.length) {
        throw new Error("Uma das variações não existe mais nesse anúncio. Busque o anúncio de novo.");
      }
    } else {
      const lista = lerLista(pedido.fotos, "no anúncio");
      fotosPorVariacao = antes.variacoes.map((v) => ({ id: v.id, fotos: lista }));
    }
    // As fotos do anúncio são a soma das variações, sem repetir, na ordem.
    fotosDoAnuncio = [];
    for (const v of fotosPorVariacao) {
      for (const id of v.fotos) {
        if (!fotosDoAnuncio.includes(id)) fotosDoAnuncio.push(id);
      }
    }
  } else {
    fotosDoAnuncio = lerLista(pedido.fotos, "no anúncio");
  }

  if (assinaturaDe(fotosDoAnuncio, fotosPorVariacao) === antes.assinatura) {
    throw new Error("Nenhuma foto foi alterada.");
  }

  await substituirFotosDoItem(
    lojaId,
    itemId,
    fotosDoAnuncio,
    fotosPorVariacao.length > 0 ? fotosPorVariacao.map((v) => ({ id: v.id, picture_ids: v.fotos })) : undefined
  );

  // Confere se mudou de verdade: o Mercado Livre às vezes aceita a chamada e
  // ignora o campo.
  const depois = montar(lojaId, loja.nome, await lerItem(lojaId, itemId));
  if (depois.assinatura === antes.assinatura) {
    throw new Error("O Mercado Livre recebeu o pedido, mas as fotos ainda não mudaram. Confira o anúncio em alguns minutos.");
  }

  await pool.query(
    `INSERT INTO anuncio_fotos_historico (loja_id, item_id, titulo, antes, depois, usuario_id, usuario_nome)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [
      lojaId,
      itemId,
      antes.titulo,
      JSON.stringify({ fotos: antes.fotos, variacoes: antes.variacoes }),
      JSON.stringify({ fotos: depois.fotos, variacoes: depois.variacoes }),
      usuario.id,
      usuario.nome,
    ]
  );

  const saiuComoPedido = depois.assinatura === assinaturaDe(fotosDoAnuncio, fotosPorVariacao);
  return {
    anuncio: depois,
    aviso: saiuComoPedido
      ? null
      : "O Mercado Livre gravou, mas a lista final ficou diferente da que você montou. Confira as fotos abaixo.",
  };
}

export async function listarHistoricoFotos(lojasPermitidas?: number[]): Promise<HistoricoFotos[]> {
  const { rows } = await pool.query<{
    id: number;
    loja_id: number;
    loja_nome: string;
    item_id: string;
    titulo: string | null;
    usuario_nome: string | null;
    criado_em: Date;
    antes: EstadoDasFotos;
    depois: EstadoDasFotos;
  }>(
    `SELECT h.id, h.loja_id, l.nome AS loja_nome, h.item_id, h.titulo, h.usuario_nome, h.criado_em, h.antes, h.depois
     FROM anuncio_fotos_historico h
     JOIN lojas l ON l.id = h.loja_id
     WHERE $1::int[] IS NULL OR h.loja_id = ANY($1)
     ORDER BY h.id DESC
     LIMIT 30`,
    [lojasPermitidas ?? null]
  );
  return rows.map((r) => ({
    id: r.id,
    lojaId: r.loja_id,
    lojaNome: r.loja_nome,
    itemId: r.item_id,
    titulo: r.titulo,
    usuarioNome: r.usuario_nome,
    criadoEm: new Date(r.criado_em).toISOString(),
    antes: r.antes,
    depois: r.depois,
  }));
}
