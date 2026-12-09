import { Router } from "express";
import multer from "multer";
import { montarPreview, publicarClone, enviarFotoDoClone, MAX_FOTOS } from "../services/clonarAnuncioService";
import { temAcessoLojaParaClonagem, lojasEfetivasParaClonagem } from "../services/usuariosService";
import { listLojas } from "../services/tokenStore";
import {
  extrairItemIdDaUrl,
  getItemFullComToken,
  resolverItemIdPorUserProduct,
  listarFamiliaUserProducts,
} from "../services/mercadoLivreItems";
import axios from "axios";
import { consultarPromocoesDoItem } from "../services/mercadoLivreApi";
import { getValidAccessToken } from "../services/tokenStore";

export const clonarAnuncioRouter = Router();

// Limite do próprio Mercado Livre pra uma foto.
const TAMANHO_MAXIMO_FOTO = 10 * 1024 * 1024;
const FORMATOS_DE_FOTO = ["image/jpeg", "image/png", "image/webp"];
const uploadFoto = multer({ storage: multer.memoryStorage(), limits: { fileSize: TAMANHO_MAXIMO_FOTO, files: 1 } });

// Lista de fotos vinda da tela: endereços http(s), sem repetição, no máximo
// MAX_FOTOS. Devolve null quando o que veio não é isso.
function lerListaDeFotos(valor: unknown): string[] | null {
  if (!Array.isArray(valor) || valor.length === 0 || valor.length > MAX_FOTOS) return null;
  const fotos: string[] = [];
  for (const item of valor) {
    if (typeof item !== "string") return null;
    const url = item.trim();
    if (!/^https?:\/\/\S+$/i.test(url) || url.length > 2000) return null;
    if (!fotos.includes(url)) fotos.push(url);
  }
  return fotos;
}

// Lista de lojas disponíveis como destino do clone — usa a regra específica de
// clonagem (temAcessoLojaParaClonagem), que pode ser mais ampla que a lista
// geral de "lojas com acesso" usada pelo Dashboard/Perguntas.
clonarAnuncioRouter.get("/lojas", async (req, res) => {
  try {
    const usuario = req.usuario!;
    const lojas = (await listLojas()).filter(
      (l) => l.ml_user_id !== null && temAcessoLojaParaClonagem(usuario, l.id)
    );
    res.json({ lojas: lojas.map((l) => ({ id: l.id, nome: l.nome })) });
  } catch (err) {
    console.error("Erro ao listar lojas para clonagem:", err);
    res.status(500).json({ error: "Falha ao listar lojas." });
  }
});

// Diagnóstico temporário — pra investigar por que anúncio de catálogo dá
// "não pertence a nenhuma das suas lojas" mesmo quando a loja dona tem
// clonagem normal funcionando. encontrarLojaDonaEItem (privada, não
// exportada) engole qualquer erro por loja silenciosamente — aqui testamos
// TODAS as lojas com token e devolvemos o erro real de cada uma, sem
// esconder nada. Remover depois.
clonarAnuncioRouter.get("/item-diag", async (req, res) => {
  const url = typeof req.query.url === "string" ? req.query.url : "";
  if (!url) {
    res.status(400).json({ error: "Informe ?url=<link ou MLB do anúncio>" });
    return;
  }
  try {
    const identificador = await extrairItemIdDaUrl(url);
    const lojas = (await listLojas()).filter((l) => l.ml_user_id !== null);
    const resultados = await Promise.all(
      lojas.map(async (loja) => {
        try {
          let itemId = identificador.id;
          if (identificador.tipo === "user_product") {
            const resolvido = await resolverItemIdPorUserProduct(loja.id, loja.ml_user_id as number, identificador.id);
            if (!resolvido) return { lojaId: loja.id, lojaNome: loja.nome, ok: false, erro: "user_product não resolveu pra essa loja" };
            itemId = resolvido;
          }
          const item = await getItemFullComToken(loja.id, itemId);
          return {
            lojaId: loja.id,
            lojaNome: loja.nome,
            ok: true,
            titulo: item.title,
            catalogListing: item.catalog_listing ?? null,
            catalogProductId: item.catalog_product_id ?? null,
          };
        } catch (err: any) {
          return {
            lojaId: loja.id,
            lojaNome: loja.nome,
            ok: false,
            status: err?.response?.status ?? null,
            erro: err?.response?.data?.message ?? err?.message ?? String(err),
          };
        }
      })
    );
    res.json({ identificador, resultados });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : "Falha no diagnóstico." });
  }
});

// Diagnóstico temporário — dump do item + promoções configuradas nele, pra
// entender de onde vem o desconto Pix mostrado na página pública (preço
// promocional base + % de Pix específico, cada um configurado separado).
// Remover depois.
clonarAnuncioRouter.get("/promo-diag", async (req, res) => {
  let lojaId = Number(req.query.lojaId);
  const itemId = typeof req.query.itemId === "string" ? req.query.itemId : "";
  if (!itemId) {
    res.status(400).json({ error: "Informe ?itemId= (lojaId é opcional — sem ele, tenta achar a loja dona)" });
    return;
  }
  try {
    const lojas = (await listLojas()).filter((l) => l.ml_user_id !== null);

    if (!Number.isInteger(lojaId)) {
      let achou = false;
      for (const loja of lojas) {
        try {
          await getItemFullComToken(loja.id, itemId);
          lojaId = loja.id;
          achou = true;
          break;
        } catch {
          // não é dessa loja, tenta a próxima
        }
      }
      if (!achou) {
        res.status(400).json({ error: "Esse item não pertence a nenhuma loja com token cadastrado." });
        return;
      }
    }

    const [item, promocoes] = await Promise.all([
      getItemFullComToken(lojaId, itemId),
      consultarPromocoesDoItem(lojaId, itemId),
    ]);

    // Se o item faz parte de uma família (User Product — cada "cor" é um
    // anúncio/item separado), compara a promoção com as cores irmãs pra
    // entender por que só uma delas mostra o desconto.
    let familia: unknown = null;
    if (item.family_id) {
      try {
        const loja = lojas.find((l) => l.id === lojaId)!;
        const userProductIds = await listarFamiliaUserProducts(lojaId, item.site_id, item.family_id);
        familia = await Promise.all(
          userProductIds.map(async (upId) => {
            const irmaoItemId = await resolverItemIdPorUserProduct(lojaId, loja.ml_user_id as number, upId);
            if (!irmaoItemId) return { userProductId: upId, erro: "não resolveu item_id" };
            try {
              const [irmaoItem, irmaoPromocoes] = await Promise.all([
                getItemFullComToken(lojaId, irmaoItemId),
                consultarPromocoesDoItem(lojaId, irmaoItemId),
              ]);
              return {
                userProductId: upId,
                itemId: irmaoItemId,
                titulo: irmaoItem.title,
                preco: irmaoItem.price,
                promocoesAtivas: irmaoPromocoes.filter((p) => p.status === "started"),
              };
            } catch (err: any) {
              return { userProductId: upId, itemId: irmaoItemId, erro: err?.message ?? "falhou" };
            }
          })
        );
      } catch (err: any) {
        familia = { erro: err?.message ?? "falhou ao buscar família" };
      }
    }

    // Campanha de desconto Pix (type=BANK, sub_type=COFINANCED) é cofinanciada
    // Mercado Livre + vendedor (meli_percentage/seller_percentage), igual ao
    // SMART — mas não aparece na consulta genérica acima, que não pede
    // promotion_type. Doc oficial só mostra consultar POR campanha (exige
    // promotion_id já conhecido) e alterar/remover item passando
    // promotion_type=BANK na própria rota de item — por simetria, tentando
    // aqui o GET desse mesmo endpoint de item com promotion_type=BANK, sem
    // confirmação prévia (não documentado assim explicitamente).
    const accessToken = await getValidAccessToken(lojaId);
    async function tentar(nome: string, url: string, params: Record<string, string>) {
      try {
        const { data } = await axios.get(url, { headers: { Authorization: `Bearer ${accessToken}` }, params });
        return { nome, ok: true, data };
      } catch (err: any) {
        return { nome, ok: false, status: err?.response?.status ?? null, erro: err?.response?.data ?? err?.message ?? "falhou" };
      }
    }

    // Nenhuma dessas é confirmada pela doc oficial pra esse formato exato —
    // são tentativas, pra ver qual (se alguma) devolve a campanha Pix
    // (type=BANK, sub_type=COFINANCED) desse item específico.
    const tentativasPix = await Promise.all([
      tentar("items-promotion-type-bank", `https://api.mercadolibre.com/seller-promotions/items/${itemId}`, {
        promotion_type: "BANK",
        app_version: "v2",
      }),
      tentar("promotions-list-bank-item", `https://api.mercadolibre.com/seller-promotions/promotions`, {
        promotion_type: "BANK",
        item_id: itemId,
        app_version: "v2",
      }),
      tentar("item-prices", `https://api.mercadolibre.com/items/${itemId}/prices`, {}),
    ]);

    res.json({
      lojaId,
      preco: item.price,
      officialStoreId: item.official_store_id ?? null,
      titulo: item.title,
      promocoes,
      tentativasPix,
      familia,
    });
  } catch (err: any) {
    res.status(400).json({ error: err?.response?.data?.message ?? err?.message ?? "Falha ao buscar o diagnóstico." });
  }
});

clonarAnuncioRouter.post("/preview", async (req, res) => {
  const { url, lojaDestinoId } = req.body;
  const usuario = req.usuario!;

  if (typeof url !== "string" || !url.trim() || !Number.isInteger(lojaDestinoId)) {
    res.status(400).json({ error: "Informe a URL do anúncio e a loja de destino." });
    return;
  }
  if (!temAcessoLojaParaClonagem(usuario, lojaDestinoId)) {
    res.status(403).json({ error: "Você não tem acesso a essa loja de destino." });
    return;
  }

  try {
    const preview = await montarPreview(url.trim(), lojasEfetivasParaClonagem(usuario));
    res.json(preview);
  } catch (err) {
    console.error("Erro ao montar preview do clone:", err);
    const mensagem = err instanceof Error ? err.message : "Falha ao ler o anúncio original.";
    res.status(500).json({ error: mensagem });
  }
});

// Foto escolhida no computador: vai pro Mercado Livre (na conta da loja de
// destino) e volta o endereço dela, que a tela junta às outras fotos do clone.
// Nenhum anúncio é criado nem alterado aqui.
clonarAnuncioRouter.post(
  "/fotos",
  (req, res, next) => {
    uploadFoto.single("foto")(req, res, (err: unknown) => {
      if (err) {
        const grandeDemais = err instanceof multer.MulterError && err.code === "LIMIT_FILE_SIZE";
        res.status(400).json({
          error: grandeDemais
            ? "A foto passa de 10 MB, que é o máximo que o Mercado Livre aceita."
            : "Não deu pra ler a foto enviada.",
        });
        return;
      }
      next();
    });
  },
  async (req, res) => {
    const usuario = req.usuario!;
    const lojaDestinoId = Number(req.body?.lojaDestinoId);

    if (!Number.isInteger(lojaDestinoId) || !req.file) {
      res.status(400).json({ error: "Escolha a loja de destino e envie a foto." });
      return;
    }
    if (!temAcessoLojaParaClonagem(usuario, lojaDestinoId)) {
      res.status(403).json({ error: "Você não tem acesso a essa loja de destino." });
      return;
    }
    if (!FORMATOS_DE_FOTO.includes(req.file.mimetype)) {
      res.status(400).json({ error: "Formato não aceito. Envie a foto em JPG, PNG ou WEBP." });
      return;
    }

    try {
      const foto = await enviarFotoDoClone(lojaDestinoId, {
        buffer: req.file.buffer,
        mimetype: req.file.mimetype,
        nome: req.file.originalname || "foto",
      });
      res.json(foto);
    } catch (err) {
      console.error("Erro ao enviar foto do clone:", err);
      res.status(500).json({ error: err instanceof Error ? err.message : "Falha ao enviar a foto." });
    }
  }
);

clonarAnuncioRouter.post("/publicar", async (req, res) => {
  const {
    url,
    lojaDestinoId,
    titulos,
    listingType,
    imagensPersonalizadas,
    imagensPorVariacao,
    vincularCatalogo,
    preco,
    precosPorVariacao,
    cores,
    descricao,
    atributos,
  } = req.body;
  const usuario = req.usuario!;

  if (
    typeof url !== "string" ||
    !url.trim() ||
    !Number.isInteger(lojaDestinoId) ||
    !Array.isArray(titulos) ||
    titulos.length === 0 ||
    titulos.some((t) => typeof t !== "string" || !t.trim()) ||
    typeof listingType !== "string"
  ) {
    res.status(400).json({ error: "Parâmetros inválidos para publicar o clone." });
    return;
  }
  if (!temAcessoLojaParaClonagem(usuario, lojaDestinoId)) {
    res.status(403).json({ error: "Você não tem acesso a essa loja de destino." });
    return;
  }

  // Preço digitado na tela (opcional). Qualquer valor que não seja um preço
  // de verdade é recusado aqui: publicar com preço errado é o tipo de erro
  // que só aparece depois que o anúncio já está no ar.
  const precoValido = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v > 0 && v < 10_000_000;
  const arredondar = (v: number) => Math.round(v * 100) / 100;
  if (preco !== undefined && preco !== null && !precoValido(preco)) {
    res.status(400).json({ error: "O preço informado não é válido." });
    return;
  }
  let precosDasVariacoes: Record<number, number> | undefined;
  if (precosPorVariacao !== undefined && precosPorVariacao !== null) {
    const entradas = typeof precosPorVariacao === "object" ? Object.entries(precosPorVariacao) : null;
    if (!entradas || entradas.some(([indice, valor]) => !/^\d+$/.test(indice) || !precoValido(valor))) {
      res.status(400).json({ error: "Um dos preços por variação não é válido." });
      return;
    }
    precosDasVariacoes = Object.fromEntries(entradas.map(([indice, valor]) => [Number(indice), arredondar(valor as number)]));
  }

  // Fotos escolhidas na tela (opcionais). Lista torta é recusada inteira:
  // publicar sem foto, ou com a foto errada, só aparece com o anúncio no ar.
  let fotosDoAnuncio: string[] | undefined;
  if (imagensPersonalizadas !== undefined && imagensPersonalizadas !== null) {
    const lidas = lerListaDeFotos(imagensPersonalizadas);
    if (!lidas) {
      res.status(400).json({ error: `As fotos informadas não são válidas (de 1 a ${MAX_FOTOS} endereços de imagem).` });
      return;
    }
    fotosDoAnuncio = lidas;
  }
  let fotosDasVariacoes: Record<number, string[]> | undefined;
  if (imagensPorVariacao !== undefined && imagensPorVariacao !== null) {
    const entradas = typeof imagensPorVariacao === "object" ? Object.entries(imagensPorVariacao) : null;
    const lidas = entradas?.map(([indice, valor]) => [indice, lerListaDeFotos(valor)] as const);
    if (!lidas || lidas.some(([indice, fotos]) => !/^\d+$/.test(indice) || !fotos)) {
      res.status(400).json({ error: `As fotos de uma das variações não são válidas (de 1 a ${MAX_FOTOS} endereços de imagem).` });
      return;
    }
    if (lidas.length > 0) {
      fotosDasVariacoes = Object.fromEntries(lidas.map(([indice, fotos]) => [Number(indice), fotos as string[]]));
    }
  }

  // Anúncio criado a partir de um modelo (ver OpcoesClone.cores): cores e
  // SKUs da planilha, descrição e ficha próprias. Tudo opcional; o que vier
  // tem que vir certo, pelo mesmo motivo do preço acima.
  const textoOk = (v: unknown, max: number): v is string => typeof v === "string" && v.trim().length > 0 && v.length <= max;
  if (
    cores !== undefined &&
    (!Array.isArray(cores) || cores.length > 100 || cores.some((c) => !c || !textoOk(c.nome, 60) || !textoOk(c.sku, 100)))
  ) {
    res.status(400).json({ error: "Lista de cores inválida: cada cor precisa de nome e SKU." });
    return;
  }
  if (Array.isArray(cores) && new Set(cores.map((c: { sku: string }) => c.sku.trim())).size !== cores.length) {
    res.status(400).json({ error: "Há SKU repetido na lista de cores." });
    return;
  }
  if (descricao !== undefined && !textoOk(descricao, 50000)) {
    res.status(400).json({ error: "Descrição inválida." });
    return;
  }
  if (
    atributos !== undefined &&
    (!Array.isArray(atributos) || atributos.some((a) => !a || !textoOk(a.id, 60) || !textoOk(a.value_name, 255)))
  ) {
    res.status(400).json({ error: "Ficha técnica inválida: cada campo precisa de id e valor." });
    return;
  }

  try {
    const resultados = await publicarClone(
      url.trim(),
      lojaDestinoId,
      {
        titulos: titulos.map((t: string) => t.trim()),
        listingType,
        imagensPersonalizadas: fotosDoAnuncio,
        imagensPorVariacao: fotosDasVariacoes,
        vincularCatalogo: Boolean(vincularCatalogo),
        preco: precoValido(preco) ? arredondar(preco) : undefined,
        precosPorVariacao: precosDasVariacoes,
        cores: Array.isArray(cores)
          ? cores.map((c: { nome: string; sku: string }) => ({ nome: c.nome.trim(), sku: c.sku.trim() }))
          : undefined,
        descricao: typeof descricao === "string" ? descricao.trim() : undefined,
        atributos: Array.isArray(atributos)
          ? atributos.map((a: { id: string; value_name: string }) => ({ id: a.id.trim(), value_name: a.value_name.trim() }))
          : undefined,
      },
      lojasEfetivasParaClonagem(usuario)
    );
    res.json({ resultados });
  } catch (err) {
    console.error("Erro ao publicar clone:", err);
    const mensagem = err instanceof Error ? err.message : "Falha ao publicar o anúncio clonado.";
    res.status(500).json({ error: mensagem });
  }
});
