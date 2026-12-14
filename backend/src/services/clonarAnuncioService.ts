import {
  extrairItemIdDaUrl,
  getItemFullComToken,
  getItemDescriptionComToken,
  getCategoryName,
  createItem,
  setItemDescription,
  atualizarFotosDasVariacoes,
  atualizarFichaDoItem,
  lerFamiliaEFicha,
  enviarFoto,
  requerModeloUserProduct,
  requerRemoverGtin,
  officialStoreIdInvalido,
  obterOfficialStoreIdDaLoja,
  atributoObrigatorioFaltando,
  atributosObrigatoriosFaltando,
  atributoRejeitado,
  atributosComValorInvalido,
  getAtributosDaCategoria,
  definirSkuDoItem,
  definirSkusDasVariacoes,
  extrairSkuDoItem,
  resolverItemIdPorUserProduct,
  listarFamiliaUserProducts,
  ehRecusaPassageiraDoMl,
  acharAnuncioRecemCriado,
  MlItemFull,
  MlAttribute,
  MlVariation,
  NovoItemPayload,
  IdentificadorAnuncio,
} from "./mercadoLivreItems";
import { listLojas } from "./tokenStore";

async function encontrarLojaDonaEItem(
  identificador: IdentificadorAnuncio,
  lojasPermitidas?: number[]
): Promise<{ lojaId: number; mlUserId: number; item: MlItemFull }> {
  const lojas = (await listLojas()).filter(
    (l) => l.ml_user_id !== null && (lojasPermitidas === undefined || lojasPermitidas.includes(l.id))
  );

  for (const loja of lojas) {
    const mlUserId = loja.ml_user_id as number;
    try {
      if (identificador.tipo === "user_product") {
        const itemId = await resolverItemIdPorUserProduct(loja.id, mlUserId, identificador.id);
        if (!itemId) continue;
        const item = await getItemFullComToken(loja.id, itemId);
        return { lojaId: loja.id, mlUserId, item };
      }
      const item = await getItemFullComToken(loja.id, identificador.id);
      return { lojaId: loja.id, mlUserId, item };
    } catch {
      // não é dessa loja, tenta a próxima
    }
  }

  throw new Error(
    "Esse anúncio não pertence a nenhuma das lojas às quais você tem acesso. O Mercado Livre só permite " +
      "ler os detalhes completos de um anúncio usando o token da própria conta dona dele, então só é " +
      "possível clonar anúncios que já são de uma das suas lojas."
  );
}

// Anúncios no modelo User Product não têm variações embutidas — cada "cor" é
// um anúncio (item) separado, todos ligados pelo mesmo family_id. Se o item
// pertence a uma família, busca todos os itens-irmãos pra clonar juntos.
async function buscarItensDaFamilia(lojaId: number, mlUserId: number, item: MlItemFull): Promise<MlItemFull[]> {
  if (!item.family_id) return [item];

  const irmaos = await listarFamiliaUserProducts(lojaId, item.site_id, item.family_id);
  const itens = await Promise.all(
    irmaos.map(async (userProductId) => {
      // A cor do próprio link vale o anúncio que foi colado, mesmo que ela
      // tenha outro anúncio (resolverItemIdPorUserProduct escolheria o ativo).
      if (item.user_product_id === userProductId) return item;
      const itemId = await resolverItemIdPorUserProduct(lojaId, mlUserId, userProductId);
      if (!itemId) return null;
      try {
        return await getItemFullComToken(lojaId, itemId);
      } catch {
        return null;
      }
    })
  );
  const validos = itens.filter((i): i is MlItemFull => i !== null);
  return validos.length > 0 ? validos : [item];
}

// Atributos que já confirmamos com o dono das lojas — não são um "chute",
// é o valor real desses produtos (impermeabilizantes/tintas à base de água,
// não inflamáveis). Se algum dia um anúncio realmente inflamável cair aqui,
// o correto é ajustar isso, não confiar cegamente no valor padrão.
const VALOR_PADRAO_CONFIRMADO: Record<string, { value_id: string; value_name: string }> = {
  IS_FLAMMABLE: { value_id: "242084", value_name: "Não" },
};

// Peso/dimensões da embalagem ("cubagem"). Testamos remover isso por padrão
// achando que reduzia o frete calculado, mas na prática é o oposto: sem
// cubagem declarada, o Mercado Livre assume um pacote genérico bem maior/
// mais pesado pra calcular o frete, e o clone sai com frete várias vezes
// mais caro que o original (confirmado comparando frete real dos dois pro
// mesmo CEP). Por isso agora mantemos a cubagem real do anúncio original
// por padrão — só removemos reativamente se a categoria de destino
// realmente rejeitar esse atributo (ver atributoRejeitado).
const ATRIBUTOS_CUBAGEM = ["SELLER_PACKAGE_WEIGHT", "SELLER_PACKAGE_HEIGHT", "SELLER_PACKAGE_WIDTH", "SELLER_PACKAGE_LENGTH"];

// O GET /items/{id} traz nos atributos campos extras que só existem em
// resposta de leitura (struct, value_type, attribute_group_id...). Reenviar
// isso na criação (POST /items) pode fazer a API do Mercado Livre travar
// num erro interno genérico (500 "internal_error", cause vazio, sem pista
// nenhuma) em vez de uma validação normal — por isso sempre reduz pro
// formato mínimo que a criação espera antes de mandar. Duas regras extras:
// - Atributo multivalorado guarda o valor em "values" (plural), não em
//   value_id/value_name — preserva a lista (limpa) nesses casos, senão o
//   valor se perde na cópia.
// - Atributo SEM valor nenhum é descartado: a leitura (principalmente com
//   include_attributes=all) devolve também atributos vazios da categoria, e
//   reenviar só o id "declara" o atributo como vazio — pra um obrigatório
//   (ex.: PAINT_TYPE), isso derruba a criação com missing_required.
function sanearAtributos(atributos: MlAttribute[]): MlAttribute[] {
  const limpos: MlAttribute[] = [];
  for (const a of atributos) {
    // Achado real (CASG): a leitura do anúncio às vezes traz um atributo com
    // id nulo/vazio (ex.: atributo "fantasma" da categoria, sem id de
    // verdade) — reenviar isso vira "Attribute id cannot be null or empty
    // for attribute with name: unnamed" (cause_id 148/149) e derruba a
    // criação inteira. Sem id não tem como reenviar de forma válida mesmo.
    if (!a.id) continue;
    const limpo: MlAttribute = { id: a.id };
    if (a.value_id !== undefined && a.value_id !== null) limpo.value_id = a.value_id;
    if (a.value_name !== undefined && a.value_name !== null) limpo.value_name = a.value_name;
    if (limpo.value_id === undefined && limpo.value_name === undefined) {
      const values = (a.values ?? [])
        .filter((v) => v.id || v.name)
        .map((v) => ({ id: v.id ?? undefined, name: v.name ?? undefined }));
      if (values.length > 0) limpo.values = values;
    }
    if (limpo.value_id === undefined && limpo.value_name === undefined && limpo.values === undefined) continue;
    limpos.push(limpo);
  }
  return limpos;
}

function normalizarTexto(texto: string): string {
  return texto
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

function escaparRegex(texto: string): string {
  return texto.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// Vocabulário do ramo (lojas de tinta/impermeabilizante) pra deduzir pelo
// título um atributo de TEXTO LIVRE que a categoria passou a exigir — usado
// só quando a lista oficial de valores da categoria não casa com o título
// (visto na prática: a categoria de tintas exige "Tipo de tinta" mas a
// lista oficial dela só sugere 3 valores, sem "Acrílica"; como o campo é
// value_type=string, qualquer texto é aceito). A regra continua a mesma:
// o valor precisa aparecer por extenso no título — nunca é inventado.
const VOCABULARIO_POR_ATRIBUTO: Record<string, string[]> = {
  PAINT_TYPE: [
    "Acrílica",
    "Látex",
    "PVA",
    "Esmalte sintético",
    "Esmalte",
    "Epóxi",
    "Verniz",
    "Manta líquida",
    "Borracha líquida",
    "Emborrachada",
    "Antioxidante",
    "Antimofo",
    "Antimofos",
    "Antiferrugem",
    "Impermeabilizante",
    "Térmica",
    "Automotiva",
    "Spray",
    "Selador",
    "Seladora",
    "Textura",
    "Grafiato",
    "Zarcão",
    // Linhas por superfície/uso — também são "tipo de tinta" no vocabulário
    // do mercado (ex.: "Tinta Piso", linha clássica de Suvinil/Coral).
    "Piso",
    "Cimento queimado",
    "Primer",
    "Fundo preparador",
    "Massa corrida",
    "Massa acrílica",
  ],
};

// Quando a categoria exige um atributo que o anúncio original nunca teve
// (anúncio antigo, exigência nova — ex.: "Tipo de tinta" numa categoria de
// tintas), tenta deduzir o valor pelo título do anúncio: primeiro contra a
// lista de valores oficiais da categoria; se ela não casar e o campo for
// de texto livre (value_type=string), contra o vocabulário do ramo acima.
// Nunca chuta — sem correspondência por extenso no título, devolve só o
// nome de exibição do campo pra mensagem de erro ficar legível.
async function deduzirAtributoPeloTitulo(
  categoryId: string,
  attributeId: string,
  textoBase: string
): Promise<{ atributo?: MlAttribute; nomeCampo: string }> {
  let definicoes;
  try {
    definicoes = await getAtributosDaCategoria(categoryId);
  } catch {
    return { nomeCampo: attributeId };
  }
  const definicao = definicoes.find((d) => d.id === attributeId);
  if (!definicao) return { nomeCampo: attributeId };

  const texto = normalizarTexto(textoBase);
  // Palavra inteira, não pedaço de outra (ex.: valor "PU" não pode casar
  // dentro de "PUra") — por isso a checagem com fronteiras, não includes.
  const apareceNoTitulo = (nome: string): boolean =>
    new RegExp(`(^|[^a-z0-9])${escaparRegex(normalizarTexto(nome))}($|[^a-z0-9])`).test(texto);

  let melhor: { id?: string; name: string } | null = null;
  for (const valor of definicao.values ?? []) {
    if (!valor.name || !apareceNoTitulo(valor.name)) continue;
    if (!melhor || valor.name.length > melhor.name.length) melhor = valor;
  }

  // Lista oficial não casou, mas o campo é texto livre: o vocabulário do
  // ramo pode achar o valor que o título já declara.
  if (!melhor && definicao.value_type === "string") {
    for (const nome of VOCABULARIO_POR_ATRIBUTO[attributeId] ?? []) {
      if (!apareceNoTitulo(nome)) continue;
      if (!melhor || nome.length > melhor.name.length) melhor = { name: nome };
    }
  }

  return {
    nomeCampo: definicao.name || attributeId,
    atributo: melhor
      ? { id: attributeId, ...(melhor.id ? { value_id: melhor.id } : {}), value_name: melhor.name }
      : undefined,
  };
}

// Junta listas de atributos com as últimas ganhando das primeiras quando o
// mesmo id aparece mais de uma vez (ex.: atributo da variação sobrepõe o do
// anúncio-pai) — o Mercado Livre exige um único valor por atributo.
function mesclarAtributosPorId(...listas: MlAttribute[][]): MlAttribute[] {
  const porId = new Map<string, MlAttribute>();
  for (const lista of listas) {
    for (const a of lista) {
      porId.set(a.id, a);
    }
  }
  return [...porId.values()];
}

// Guardada junto dos GTINs recusados pra lembrar que o "produto sem código"
// (EMPTY_GTIN_REASON) já foi tentado — não é um código de verdade.
const MARCA_MOTIVO_SEM_GTIN = "EMPTY_GTIN_REASON";

// Dígito verificador padrão EAN-13/GTIN-13 (GS1 General Specifications).
function calcularDigitoVerificadorEan13(doze: string): number {
  let soma = 0;
  for (let i = 0; i < 12; i++) {
    soma += Number(doze[i]) * (i % 2 === 0 ? 1 : 3);
  }
  const resto = soma % 10;
  return resto === 0 ? 0 : 10 - resto;
}

// Gera um GTIN-13 válido (dígito verificador correto) dentro da faixa que a
// própria GS1 reserva pra uso interno/restrito de empresas (prefixo "02...",
// nunca atribuída a produto real de ninguém) — evita colidir com o código
// de barras de outra empresa. Determinístico a partir de uma chave (SKU/
// título do produto), pra não gerar o mesmo código pra produtos diferentes.
function gerarGtinInterno(chave: string): string {
  let hash = 0;
  for (let i = 0; i < chave.length; i++) {
    hash = (hash * 31 + chave.charCodeAt(i)) >>> 0;
  }
  const dezDigitos = String(hash).padStart(10, "0").slice(-10);
  const doze = `02${dezDigitos}`;
  return doze + calcularDigitoVerificadorEan13(doze);
}

// Uma rodada de correção: olha o erro que o Mercado Livre devolveu e
// devolve o payload ajustado, ou null quando não reconhece nada que dê pra
// corrigir automaticamente. "valoresJaSimplificados" guarda quais atributos
// já tiveram o value_id removido, pra não ficar tentando a mesma correção
// em círculo (ver o caso de valor inválido lá embaixo).
async function corrigirPayload(
  err: unknown,
  payloadEntrada: NovoItemPayload,
  atributosOriginaisCompletos: MlAttribute[],
  lojaId: number,
  valoresJaSimplificados: Set<string>,
  gtinsRecusados: Set<string>,
  tituloOriginal?: string
): Promise<NovoItemPayload | null> {
  let payload = payloadEntrada;
  let ajustou = false;

    if (requerRemoverGtin(err)) {
      // Anota o código recusado: se depois a categoria disser que o GTIN é
      // obrigatório, não pode mandar o mesmo de novo (era o vai-e-volta que
      // gastava todas as tentativas e terminava em "GTIN obrigatório").
      for (const a of payload.attributes) {
        if (a.id === "GTIN" && a.value_name) gtinsRecusados.add(a.value_name);
      }
      payload = { ...payload, attributes: payload.attributes.filter((a) => a.id !== "GTIN") };
      ajustou = true;
    }

    if (officialStoreIdInvalido(err) && !payload.official_store_id) {
      const officialStoreId = await obterOfficialStoreIdDaLoja(lojaId);
      if (!officialStoreId) {
        throw new Error(
          "A loja de destino é cadastrada como conta tipo \"Marca\" no Mercado Livre, que exige um " +
            "official_store_id em todo anúncio novo — mas não achei nenhum anúncio ativo dela pra descobrir " +
            "esse valor automaticamente. Publique manualmente um anúncio nessa loja e tente clonar de novo."
        );
      }
      payload = { ...payload, official_store_id: officialStoreId };
      ajustou = true;
    }

    for (const [attributeId, valor] of Object.entries(VALOR_PADRAO_CONFIRMADO)) {
      if (atributoObrigatorioFaltando(err, attributeId)) {
        payload = { ...payload, attributes: [...payload.attributes, { id: attributeId, ...valor }] };
        ajustou = true;
      }
    }

    // Categoria de destino usa "Formato de venda" = Unidade, e por isso o
    // Mercado Livre passa a exigir "Unidades por kit" (UNITS_PER_PACK) —
    // como não é venda em kit (é unidade avulsa), o valor correto é 1,
    // exatamente o que o próprio erro do Mercado Livre sugere.
    if (atributoObrigatorioFaltando(err, "UNITS_PER_PACK")) {
      payload = { ...payload, attributes: [...payload.attributes, { id: "UNITS_PER_PACK", value_name: "1" }] };
      ajustou = true;
    }

    for (const attributeId of ATRIBUTOS_CUBAGEM) {
      if (!atributoObrigatorioFaltando(err, attributeId)) continue;
      const valorOriginal = atributosOriginaisCompletos.find((a) => a.id === attributeId);
      if (!valorOriginal) {
        throw new Error(
          `A categoria de destino exige o atributo "${attributeId}" (cubagem), mas o anúncio original não tinha ` +
            `esse valor declarado — não dá pra inventar um peso/dimensão. Declare manualmente no Mercado Livre ` +
            `depois de criado, ou me diga o valor certo pra eu incluir.`
        );
      }
      payload = { ...payload, attributes: [...payload.attributes, valorOriginal] };
      ajustou = true;
    }

    // Caso oposto: a categoria de destino rejeita a cubagem que enviamos por
    // padrão (não é toda categoria que exige, e algumas nem aceitam).
    for (const attributeId of ATRIBUTOS_CUBAGEM) {
      if (!atributoRejeitado(err, attributeId)) continue;
      if (!payload.attributes.some((a) => a.id === attributeId)) continue;
      payload = { ...payload, attributes: payload.attributes.filter((a) => a.id !== attributeId) };
      ajustou = true;
    }

    // GTIN obrigatório e faltando, em ordem: (1) o GTIN do original, se ele
    // tinha um e o Mercado Livre ainda não recusou; (2) um GTIN-13 válido
    // dentro da faixa reservada da GS1 pra uso interno (nunca atribuída a
    // produto real de ninguém) — decisão explícita do dono das lojas, ciente
    // do risco; (3) se até esse foi recusado, a saída oficial do Mercado
    // Livre pra GTIN "condicionalmente obrigatório": declarar o motivo de não
    // ter código (EMPTY_GTIN_REASON = "O produto não tem código cadastrado").
    // Achado ao vivo (categoria MLB277663): o GTIN do original era recusado,
    // e o clone ficava reenviando o mesmo código até esgotar as tentativas.
    if (atributoObrigatorioFaltando(err, "GTIN")) {
      const gtinOriginal = atributosOriginaisCompletos.find((a) => a.id === "GTIN");
      // Inclui loja + título/família na chave pra não gerar o mesmo GTIN
      // ao clonar o mesmo produto em lojas diferentes ou em várias cópias.
      const sku = atributosOriginaisCompletos.find((a) => a.id === "SELLER_SKU")?.value_name ?? "";
      const chave = `${lojaId}|${sku}|${payload.title ?? payload.family_name ?? payload.category_id}`;
      const gtinGerado = gerarGtinInterno(chave);
      const semGtin = payload.attributes.filter((a) => a.id !== "GTIN" && a.id !== "EMPTY_GTIN_REASON");

      if (gtinOriginal?.value_name && !gtinsRecusados.has(gtinOriginal.value_name)) {
        payload = { ...payload, attributes: [...semGtin, gtinOriginal] };
        ajustou = true;
      } else if (!gtinsRecusados.has(gtinGerado)) {
        payload = { ...payload, attributes: [...semGtin, { id: "GTIN", value_name: gtinGerado }] };
        ajustou = true;
      } else if (!gtinsRecusados.has(MARCA_MOTIVO_SEM_GTIN)) {
        gtinsRecusados.add(MARCA_MOTIVO_SEM_GTIN);
        payload = {
          ...payload,
          attributes: [...semGtin, { id: "EMPTY_GTIN_REASON", value_id: "17055160", value_name: "O produto não tem código cadastrado" }],
        };
        ajustou = true;
      } else {
        throw new Error(
          "A categoria de destino exige o código de barras (GTIN) e o Mercado Livre recusou todos os que deu pra " +
            "tentar (o do anúncio original, um código interno e a opção \"produto sem código\"). Confira o GTIN do " +
            "anúncio original no Mercado Livre e clone de novo."
        );
      }
    }

    // Qualquer OUTRO atributo obrigatório citado no erro (fora os casos
    // específicos acima): primeiro reaproveita o valor do anúncio original;
    // se o original nunca teve (anúncio antigo, exigência nova da
    // categoria), tenta deduzir pelo título usando os valores oficiais da
    // categoria (ex.: "Tipo de tinta" = "Acrílica" num título "Tinta
    // Acrílica Fosca..."). Sem dedução segura, erro legível dizendo qual
    // campo preencher — em vez do JSON cru do Mercado Livre.
    const jaTratados = new Set(["GTIN", "UNITS_PER_PACK", ...Object.keys(VALOR_PADRAO_CONFIRMADO), ...ATRIBUTOS_CUBAGEM]);
    for (const attributeId of atributosObrigatoriosFaltando(err)) {
      if (jaTratados.has(attributeId)) continue;
      if (payload.attributes.some((a) => a.id === attributeId)) continue;

      const valorOriginal = atributosOriginaisCompletos.find((a) => a.id === attributeId);
      if (valorOriginal) {
        payload = { ...payload, attributes: [...payload.attributes, valorOriginal] };
        ajustou = true;
        continue;
      }

      // Título novo do clone + título do anúncio original, juntos — o dono
      // troca o título de propósito ao clonar, então a pista ("Acrílica",
      // "Esmalte"...) pode estar só no original.
      const textoAnalisado = [payload.title, payload.family_name, tituloOriginal].filter(Boolean).join(" ");
      const { atributo, nomeCampo } = await deduzirAtributoPeloTitulo(payload.category_id, attributeId, textoAnalisado);
      if (atributo) {
        payload = { ...payload, attributes: [...payload.attributes, atributo] };
        ajustou = true;
        continue;
      }

      throw new Error(
        `A categoria de destino passou a exigir o campo "${nomeCampo}" e o anúncio original não tem esse valor ` +
          `(nem deu pra deduzir com segurança pelo título — analisei: "${textoAnalisado}"). Preencha ` +
          `"${nomeCampo}" no anúncio original no Mercado Livre e clone de novo — o clone lê o original na ` +
          `hora, então o valor novo já vem junto.`
      );
    }

    // A categoria/produto de destino aceita o atributo, mas não o VALOR que
    // veio do anúncio original (ex.: BASE_TYPE "Manta Liquida" com um
    // value_id que só existe na categoria de origem). Primeiro tenta manter
    // o valor só pelo nome, deixando o Mercado Livre resolver o id certo;
    // se mesmo assim ele reclamar do mesmo atributo, remove o atributo.
    for (const attributeId of atributosComValorInvalido(err)) {
      const atual = payload.attributes.find((a) => a.id === attributeId);
      if (!atual) continue;

      if (!valoresJaSimplificados.has(attributeId) && atual.value_id && atual.value_name) {
        valoresJaSimplificados.add(attributeId);
        payload = {
          ...payload,
          attributes: payload.attributes.map((a) =>
            a.id === attributeId ? { id: a.id, value_name: a.value_name } : a
          ),
        };
      } else {
        payload = { ...payload, attributes: payload.attributes.filter((a) => a.id !== attributeId) };
      }
      ajustou = true;
    }

  return ajustou ? payload : null;
}

// Anúncios antigos/categorias diferentes têm exigências diferentes: algumas
// recusam reaproveitar o GTIN do original (já usado em outro anúncio),
// outras exigem atributos que o anúncio antigo nunca teve (ex.: declaração
// de inflamabilidade), outras rejeitam a cubagem ou o valor de um atributo
// que veio da categoria de origem. Tenta criar normal e só ajusta o payload
// reativamente pros erros conhecidos (ver corrigirPayload), usando os
// valores reais do anúncio original — nunca inventando peso/dimensão.
//
// Cada rodada de validação do Mercado Livre costuma revelar um problema por
// vez (corrige o GTIN, aí reclama da cubagem, aí do valor de um atributo...)
// — por isso tenta algumas vezes, em vez de corrigir uma vez só e desistir.
// Só o GTIN pode gastar até 4 rodadas (original recusado → código interno →
// recusado → "produto sem código"), daí a folga.
const MAX_TENTATIVAS_CRIACAO = 7;

// Erro interno do Mercado Livre na criação (500 "Oops! Something went
// wrong...", sem causa nenhuma): o mesmo pedido é repetido depois destas
// esperas. Antes o clonador desistia na primeira — numa família de 15 cores,
// uma ficava de fora por um soluço do Mercado Livre (09/12/2026) e o jeito era
// clonar de novo.
const ESPERAS_ERRO_INTERNO_ML_MS = [2000, 6000];

// O anúncio nasceu mesmo com o Mercado Livre respondendo erro? Confere antes de
// repetir a criação, pra não publicar em dobro. Sem SKU não tem como conferir:
// devolve "nao_sei", e quem chama não repete.
async function anuncioCriadoApesarDoErro(
  lojaId: number,
  payload: NovoItemPayload,
  desde: Date
): Promise<MlItemFull | "nao_criou" | "nao_sei"> {
  const sku =
    payload.seller_custom_field || payload.attributes.find((a) => a.id === "SELLER_SKU")?.value_name || null;
  if (!sku) return "nao_sei";
  try {
    const loja = (await listLojas()).find((l) => l.id === lojaId);
    if (!loja?.ml_user_id) return "nao_sei";
    const itemId = await acharAnuncioRecemCriado(
      lojaId,
      loja.ml_user_id,
      sku,
      { familyName: payload.family_name, title: payload.title },
      desde
    );
    return itemId ? await getItemFullComToken(lojaId, itemId) : "nao_criou";
  } catch (err) {
    console.error("Clonar anúncio: não deu pra conferir se o anúncio nasceu apesar do erro:", err instanceof Error ? err.message : err);
    return "nao_sei";
  }
}

async function criarItemComFallbacks(
  lojaId: number,
  payloadOriginal: NovoItemPayload,
  atributosOriginaisCompletosBrutos: MlAttribute[],
  // Título do ANÚNCIO ORIGINAL — a dedução de atributo pelo título não pode
  // depender só do título novo do clone (o dono muda o título de propósito,
  // é o objetivo do clone), então o original entra como fonte também: é
  // dele que o produto vem, e é nele que "Tinta Acrílica..." está escrito.
  tituloOriginal?: string
): Promise<MlItemFull> {
  const atributosOriginaisCompletos = sanearAtributos(atributosOriginaisCompletosBrutos);
  let payload: NovoItemPayload = {
    ...payloadOriginal,
    attributes: sanearAtributos(payloadOriginal.attributes),
    variations: payloadOriginal.variations?.map((v) => ({
      ...v,
      attribute_combinations: sanearAtributos(v.attribute_combinations),
    })),
  };
  const valoresJaSimplificados = new Set<string>();
  const gtinsRecusados = new Set<string>();
  // Folga de 1 min pro relógio do Mercado Livre não bater com o daqui.
  const inicio = new Date(Date.now() - 60_000);
  let repeticoesPorErroInterno = 0;

  for (let tentativa = 1; tentativa <= MAX_TENTATIVAS_CRIACAO; tentativa++) {
    try {
      return await createItem(lojaId, payload);
    } catch (err) {
      const corrigido = await corrigirPayload(
        err,
        payload,
        atributosOriginaisCompletos,
        lojaId,
        valoresJaSimplificados,
        gtinsRecusados,
        tituloOriginal
      );
      if (corrigido) {
        payload = corrigido;
        continue;
      }
      // Nada reconhecível pra corrigir: o erro real é mais útil pro dono do
      // que uma mensagem genérica nossa. A exceção é o erro interno do
      // Mercado Livre, que não é do anúncio: repete o mesmo pedido.
      if (!ehRecusaPassageiraDoMl(err) || repeticoesPorErroInterno >= ESPERAS_ERRO_INTERNO_ML_MS.length) throw err;
      await new Promise((resolve) => setTimeout(resolve, ESPERAS_ERRO_INTERNO_ML_MS[repeticoesPorErroInterno++]));
      const criado = await anuncioCriadoApesarDoErro(lojaId, payload, inicio);
      if (criado === "nao_sei") throw err;
      if (criado !== "nao_criou") return criado;
      // A repetição não gasta uma rodada de correção.
      tentativa--;
    }
  }

  return createItem(lojaId, payload);
}

// Confere se o SKU do anúncio original realmente colou no clone e, se não
// colou, grava explicitamente. O POST /items aceita seller_custom_field mas
// nem sempre persiste (varia por categoria/modelo de anúncio) — e é esse
// campo que o resto do sistema usa como SKU de verdade (Financeiro,
// Produtos, Precificação, agentes). Melhor esforço: se nem o PUT gravar, o
// anúncio continua publicado, só avisa.
async function garantirSku(
  lojaDestinoId: number,
  origem: { seller_custom_field?: string | null; attributes?: MlAttribute[]; variations?: MlVariation[] },
  novoItem: MlItemFull,
  avisos: string[]
): Promise<void> {
  const sku = extrairSkuDoItem(origem);
  if (sku && extrairSkuDoItem(novoItem) !== sku) {
    try {
      await definirSkuDoItem(lojaDestinoId, novoItem.id, sku);
    } catch (err) {
      avisos.push(
        `Não conseguiu gravar o SKU "${sku}" em ${novoItem.id}: ${err instanceof Error ? err.message : "erro desconhecido"}`
      );
    }
  }

  // Em anúncio com variações o SKU que aparece na tela do Mercado Livre é o
  // de CADA variação, não o do anúncio. Os ids das variações do clone são
  // novos (diferentes dos do original), mas a ordem é a mesma em que foram
  // enviadas na criação — por isso casa por posição, mesmo critério já usado
  // pra vincular as fotos das variações.
  const variacoesOrigem = origem.variations ?? [];
  const variacoesNovas = novoItem.variations ?? [];
  if (variacoesOrigem.length === 0 || variacoesNovas.length !== variacoesOrigem.length) return;

  // TODAS as variações entram na lista (o PUT de variations apaga as que
  // não forem enviadas — as sem SKU vão só com o id, pra sobreviverem).
  const paraGravar = variacoesNovas.map((nova, indice) => ({
    id: nova.id,
    sku: extrairSkuDoItem(variacoesOrigem[indice]),
  }));

  const precisaGravar = paraGravar.some(
    (v, indice) => v.sku && extrairSkuDoItem(variacoesNovas[indice]) !== v.sku
  );
  if (!precisaGravar) return;

  try {
    await definirSkusDasVariacoes(lojaDestinoId, novoItem.id, paraGravar);
  } catch (err) {
    avisos.push(
      `Não conseguiu gravar o SKU das variações em ${novoItem.id}: ${err instanceof Error ? err.message : "erro desconhecido"}`
    );
  }
}

function resumoVariacao(atributos: MlAttribute[]): string {
  return atributos.map((a) => `${a.name ?? a.id}: ${a.value_name ?? a.value_id ?? "-"}`).join(" · ");
}

function resumoItemDaFamilia(item: MlItemFull): string {
  const cor = item.attributes.find((a) => a.id === "COLOR" || a.name === "Cor");
  return cor ? `${cor.name ?? "Cor"}: ${cor.value_name ?? "-"}` : item.title;
}

// O Mercado Livre limita a 12 fotos por anúncio.
export const MAX_FOTOS = 12;

// Fotos enviadas do computador pela tela do clonador: endereço -> id da foto
// e a loja que recebeu. Na mesma loja o anúncio usa a foto pelo id (o caminho
// que o Mercado Livre documenta pra foto enviada); em outra loja, ou depois
// que o servidor reinicia e esquece a lista, vai pelo endereço, como as fotos
// do anúncio original sempre foram.
const FOTOS_ENVIADAS_VALIDADE_MS = 24 * 60 * 60 * 1000;
const fotosEnviadas = new Map<string, { id: string; lojaId: number; em: number }>();

export async function enviarFotoDoClone(
  lojaDestinoId: number,
  arquivo: { buffer: Buffer; mimetype: string; nome: string }
): Promise<{ url: string }> {
  const { id, url } = await enviarFoto(lojaDestinoId, arquivo);
  const agora = Date.now();
  for (const [chave, foto] of fotosEnviadas) {
    if (agora - foto.em > FOTOS_ENVIADAS_VALIDADE_MS) fotosEnviadas.delete(chave);
  }
  fotosEnviadas.set(url, { id, lojaId: lojaDestinoId, em: agora });
  return { url };
}

function montarPictures(urls: string[], lojaDestinoId: number): NovoItemPayload["pictures"] {
  return urls.map((url) => {
    const enviada = fotosEnviadas.get(url);
    return enviada && enviada.lojaId === lojaDestinoId ? { id: enviada.id } : { source: url };
  });
}

// Fotos que o anúncio original mostra numa variação (modelo clássico, em que
// as variações moram dentro do mesmo anúncio). Variação sem foto própria usa
// todas as do anúncio.
function fotosDaVariacaoOriginal(item: MlItemFull, variacao: MlVariation): string[] {
  const porId = new Map(item.pictures.map((p) => [p.id, p.secure_url]));
  const proprias = (variacao.picture_ids ?? []).map((id) => porId.get(id)).filter((u): u is string => Boolean(u));
  return proprias.length > 0 ? proprias : item.pictures.map((p) => p.secure_url);
}

export interface PreviewAnuncio {
  itemOriginalId: string;
  tituloOriginal: string;
  categoriaId: string;
  categoriaNome: string;
  preco: number;
  // Preço cheio do original quando ele está em promoção ("preco" é o
  // promocional). O clone nasce sem a promoção, então a tela avisa.
  precoCheio: number | null;
  // Família no modelo User Product: cada variação é um anúncio separado e
  // pode ter preço próprio. No modelo clássico o Mercado Livre exige o mesmo
  // preço em todas as variações.
  familia: boolean;
  moeda: string;
  quantidadeDisponivel: number;
  condicao: string;
  siteId: string;
  fotos: string[];
  numAtributos: number;
  numVariacoes: number;
  // "fotos" de cada variação: na família, as do anúncio daquela variação; no
  // modelo clássico, as que o original liga àquela variação.
  // itemId: em família, o anúncio (MLB) daquela cor; no modelo clássico, o
  // MLB do próprio anúncio.
  variacoes: Array<{ index: number; resumo: string; preco: number; fotos: string[]; itemId: string; sku: string | null }>;
  frete: { modo: string; freteGratis: boolean; retiradaLocal: boolean };
  descricao: string;
  linkOriginal: string;
  lojaOrigemId: number;
  // Presente quando o anúncio original compete no buy box de um produto de
  // catálogo — habilita a opção de clonar mantendo esse vínculo (ver
  // OpcoesClone.vincularCatalogo), em vez de criar um anúncio solto.
  catalogProductId: string | null;
}

export async function montarPreview(url: string, lojasPermitidas?: number[]): Promise<PreviewAnuncio> {
  const identificador = await extrairItemIdDaUrl(url);
  const { lojaId, mlUserId, item } = await encontrarLojaDonaEItem(identificador, lojasPermitidas);
  const itensFamilia = await buscarItensDaFamilia(lojaId, mlUserId, item);
  const temFamilia = itensFamilia.length > 1;

  const [descricao, categoriaNome] = await Promise.all([
    getItemDescriptionComToken(lojaId, item.id),
    getCategoryName(item.category_id),
  ]);

  return {
    itemOriginalId: item.id,
    tituloOriginal: item.title,
    categoriaId: item.category_id,
    categoriaNome,
    preco: item.price,
    precoCheio: item.original_price && item.original_price > item.price ? item.original_price : null,
    familia: temFamilia,
    moeda: item.currency_id,
    quantidadeDisponivel: item.available_quantity,
    condicao: item.condition,
    siteId: item.site_id,
    fotos: item.pictures.map((p) => p.secure_url),
    numAtributos: item.attributes.length,
    numVariacoes: temFamilia ? itensFamilia.length : item.variations?.length ?? 0,
    variacoes: temFamilia
      ? itensFamilia.map((it, index) => ({
          index,
          resumo: resumoItemDaFamilia(it),
          preco: it.price,
          fotos: it.pictures.map((p) => p.secure_url),
          itemId: it.id,
          sku: extrairSkuDoItem(it) ?? null,
        }))
      : (item.variations ?? []).map((v, index) => ({
          index,
          resumo: resumoVariacao(v.attribute_combinations),
          preco: v.price,
          fotos: fotosDaVariacaoOriginal(item, v),
          itemId: item.id,
          sku: extrairSkuDoItem(v) ?? null,
        })),
    frete: {
      modo: item.shipping.mode,
      freteGratis: item.shipping.free_shipping,
      retiradaLocal: item.shipping.local_pick_up,
    },
    descricao,
    linkOriginal: item.permalink,
    lojaOrigemId: lojaId,
    catalogProductId: item.catalog_listing ? item.catalog_product_id ?? null : null,
  };
}

export interface OpcoesClone {
  titulos: string[];
  listingType: string;
  // Só tem efeito quando o anúncio original é de catálogo (ver
  // PreviewAnuncio.catalogProductId) — vincula o clone ao mesmo produto de
  // catálogo em vez de criar um anúncio solto.
  vincularCatalogo?: boolean;
  // Fotos escolhidas na tela antes de publicar (endereços, na ordem; a
  // primeira é a capa). Sem nenhum dos dois, o clone sai com as fotos do
  // original. "imagensPersonalizadas" vale pro anúncio inteiro (e pra todas
  // as variações); "imagensPorVariacao" usa a mesma posição de
  // PreviewAnuncio.variacoes, e variação que não vier usa as originais.
  imagensPersonalizadas?: string[];
  imagensPorVariacao?: Record<number, string[]>;
  // Preço digitado na tela antes de publicar. Sem nenhum dos dois, o clone
  // sai com o preço do original, como sempre foi.
  // "preco" vale pro anúncio inteiro (e pra todas as variações);
  // "precosPorVariacao" (mesma posição de PreviewAnuncio.variacoes) só existe
  // pra família, onde cada variação é um anúncio e pode ter preço próprio.
  preco?: number;
  precosPorVariacao?: Record<number, number>;
  // "Criar do zero" usando o anúncio como MODELO (categoria, fotos, ficha,
  // frete): o padrão de anúncio da Impetrus exige as cores e os SKUs da
  // planilha do editor, a descrição própria e a ficha completa — o clone puro
  // copiava as cores, os SKUs e a descrição da loja de origem.
  // "cores" substitui TODAS as variações do modelo (uma por cor, com o SKU
  // dado); "descricao" substitui a descrição; "atributos" sobrescreve (por
  // id) os campos da ficha técnica do modelo.
  cores?: Array<{ nome: string; sku: string }>;
  descricao?: string;
  atributos?: Array<{ id: string; value_name: string }>;
}

// Monta o "original" e a família que de fato serão publicados quando a tela
// pede cores/ficha próprias (ver OpcoesClone.cores). Sem nada disso, devolve
// o modelo intacto — o clone puro continua igual ao que sempre foi.
function aplicarModelo(
  original: MlItemFull,
  itensFamilia: MlItemFull[],
  opcoes: OpcoesClone
): { original: MlItemFull; itensFamilia: MlItemFull[] } {
  const cores = opcoes.cores ?? [];
  const extras: MlAttribute[] = (opcoes.atributos ?? []).map((a) => ({ id: a.id, value_name: a.value_name }));
  if (cores.length === 0 && extras.length === 0) return { original, itensFamilia };

  // O SKU e a cor do modelo são de OUTRA loja / outra cor: com cores
  // próprias, saem antes de entrar os nossos.
  const semCorNemSku = (attrs: MlAttribute[] | undefined) =>
    (attrs ?? []).filter((a) => a.id !== "SELLER_SKU" && (cores.length === 0 || a.id !== "COLOR"));

  if (itensFamilia.length > 1) {
    // Modelo User Product: cada cor é um anúncio. A primeira cor do modelo
    // serve de base pra todas (categoria, ficha, frete).
    const base = itensFamilia[0];
    const familia =
      cores.length > 0
        ? cores.map((c) => ({
            ...base,
            attributes: mesclarAtributosPorId(semCorNemSku(base.attributes), extras, [
              { id: "COLOR", value_name: c.nome },
              { id: "SELLER_SKU", value_name: c.sku },
            ]),
            seller_custom_field: c.sku,
          }))
        : itensFamilia.map((it) => ({ ...it, attributes: mesclarAtributosPorId(it.attributes, extras) }));
    return { original, itensFamilia: familia };
  }

  const novo: MlItemFull = {
    ...original,
    attributes: mesclarAtributosPorId(cores.length > 0 ? semCorNemSku(original.attributes) : original.attributes, extras),
    seller_custom_field: cores.length > 0 ? null : original.seller_custom_field,
  };
  if (cores.length > 0) {
    const molde = original.variations?.[0];
    novo.variations = cores.map((c) => ({
      id: 0,
      price: molde?.price ?? original.price,
      available_quantity: molde?.available_quantity ?? original.available_quantity,
      // Mantém as outras combinações do modelo (ex.: Acabamento: Fosco) e
      // troca só a cor — sem value_id, que era o da cor do modelo.
      attribute_combinations: [
        ...(molde?.attribute_combinations ?? []).filter((a) => a.id !== "COLOR"),
        { id: "COLOR", name: "Cor", value_name: c.nome },
      ],
      attributes: [{ id: "SELLER_SKU", value_name: c.sku }],
      seller_custom_field: c.sku,
    }));
  }
  return { original: novo, itensFamilia };
}

export interface ResultadoClone {
  novoItemId: string;
  permalink: string;
  avisos?: string[];
}

async function publicarUmaCopia(
  original: MlItemFull,
  descricao: string,
  lojaDestinoId: number,
  titulo: string,
  opcoes: OpcoesClone
): Promise<ResultadoClone> {
  const temVariacoes = original.variations && original.variations.length > 0;
  const usaFotosPorVariacao = temVariacoes && opcoes.imagensPorVariacao && Object.keys(opcoes.imagensPorVariacao).length > 0;

  let fotosGerais: string[];
  const faixaPorVariacao: number[][] = [];
  let fotosQueNaoCouberam = 0;

  if (usaFotosPorVariacao) {
    // As fotos do anúncio são a soma das fotos das variações, na ordem, e
    // depois cada variação é ligada às suas. Foto usada por mais de uma
    // variação entra uma vez só, pra não gastar o limite à toa.
    const combinadas: string[] = [];
    const posicaoDaFoto = new Map<string, number>();
    original.variations.forEach((_, index) => {
      const fotosDaVariacao = opcoes.imagensPorVariacao?.[index]?.length
        ? opcoes.imagensPorVariacao[index]
        : original.pictures.map((p) => p.secure_url);
      faixaPorVariacao.push(
        fotosDaVariacao.map((url) => {
          let posicao = posicaoDaFoto.get(url);
          if (posicao === undefined) {
            posicao = combinadas.length;
            combinadas.push(url);
            posicaoDaFoto.set(url, posicao);
          }
          return posicao;
        })
      );
    });
    fotosQueNaoCouberam = Math.max(0, combinadas.length - MAX_FOTOS);
    fotosGerais = combinadas.slice(0, MAX_FOTOS);
  } else {
    fotosGerais = (opcoes.imagensPersonalizadas?.length
      ? opcoes.imagensPersonalizadas
      : original.pictures.map((p) => p.secure_url)
    ).slice(0, MAX_FOTOS);
  }

  const payload: NovoItemPayload = {
    title: titulo,
    category_id: original.category_id,
    price: opcoes.preco ?? original.price,
    currency_id: original.currency_id,
    available_quantity: original.available_quantity,
    buying_mode: original.buying_mode,
    condition: original.condition,
    listing_type_id: opcoes.listingType,
    pictures: montarPictures(fotosGerais, lojaDestinoId),
    attributes: original.attributes,
    seller_custom_field: extrairSkuDoItem(original),
    shipping: {
      mode: original.shipping.mode,
      local_pick_up: original.shipping.local_pick_up,
      free_shipping: original.shipping.free_shipping,
    },
  };

  // Vincula o clone ao mesmo produto de catálogo do original, em vez de
  // criar um anúncio solto — o Mercado Livre não aceita título customizado
  // nesse caso (vem do produto de catálogo, não do vendedor), mesma regra
  // já vale pro modelo User Product.
  if (opcoes.vincularCatalogo && original.catalog_product_id) {
    payload.catalog_listing = true;
    payload.catalog_product_id = original.catalog_product_id;
    delete payload.title;
  }

  if (temVariacoes) {
    payload.variations = original.variations.map((v) => {
      const skuVariacao = extrairSkuDoItem(v);
      return {
        attribute_combinations: v.attribute_combinations,
        // Mesmo preço em todas: o Mercado Livre não aceita variação com
        // preço diferente no modelo clássico.
        price: opcoes.preco ?? v.price,
        available_quantity: v.available_quantity,
        // O SKU que vale é o atributo SELLER_SKU da variação (o "Código de
        // identificação" da tela) — o seller_custom_field vai junto só por
        // compatibilidade.
        attributes: skuVariacao ? [{ id: "SELLER_SKU", value_name: skuVariacao }] : undefined,
        seller_custom_field: skuVariacao,
      };
    });
  }

  let novoItem: MlItemFull;
  try {
    novoItem = await criarItemComFallbacks(lojaDestinoId, payload, original.attributes, original.title);
  } catch (err) {
    if (!requerModeloUserProduct(err)) {
      throw err;
    }
    // Algumas categorias já migraram pro modelo "User Product". Quando o
    // anúncio tem variações, cada uma vira um anúncio independente ligado
    // pelo mesmo family_name (ver publicarFamiliaDeItens). Quando não tem
    // variações, o próprio Mercado Livre ainda assim exige o campo
    // family_name nesse tipo de categoria — só precisa tentar de novo com
    // esse campo preenchido, sem precisar quebrar em vários anúncios.
    if (temVariacoes) {
      const fontes: FonteFamiliaItem[] = original.variations.map((v, index) => ({
        price: opcoes.precosPorVariacao?.[index] ?? opcoes.preco ?? v.price,
        available_quantity: v.available_quantity,
        category_id: original.category_id,
        currency_id: original.currency_id,
        buying_mode: original.buying_mode,
        condition: original.condition,
        // Junta o anúncio-pai com os atributos DA variação (onde moram
        // SELLER_SKU e afins — só vêm com include_attributes=all) e as
        // combinações (cor etc.), variação ganhando do pai em caso de
        // duplicidade.
        attributes: mesclarAtributosPorId(original.attributes, v.attributes ?? [], v.attribute_combinations),
        pictures: (opcoes.imagensPorVariacao?.[index]?.length
          ? opcoes.imagensPorVariacao[index]
          : opcoes.imagensPersonalizadas?.length
          ? opcoes.imagensPersonalizadas
          : original.pictures.map((p) => p.secure_url)
        ).slice(0, MAX_FOTOS),
        siteId: original.site_id,
        shipping: original.shipping,
        sellerCustomField: extrairSkuDoItem(v),
        tituloOriginal: original.title,
      }));
      return publicarFamiliaDeItens(fontes, descricao, lojaDestinoId, titulo, opcoes);
    }
    const { title: _titulo, ...payloadSemTitulo } = payload;
    novoItem = await criarItemComFallbacks(
      lojaDestinoId,
      // Limite real do Mercado Livre é 60 caracteres (achado ao vivo: erro
      // "item.family_name.length_invalid" cortando em 120).
      { ...payloadSemTitulo, family_name: titulo.slice(0, 60) },
      original.attributes,
      original.title
    );
  }

  if (descricao) {
    await setItemDescription(lojaDestinoId, novoItem.id, descricao);
  }

  const avisos: string[] = [];

  if (fotosQueNaoCouberam > 0) {
    avisos.push(
      `Somando as variações eram ${fotosQueNaoCouberam + MAX_FOTOS} fotos diferentes, e nesse formato de anúncio só ` +
        `cabem ${MAX_FOTOS}: ${fotosQueNaoCouberam === 1 ? "a última ficou" : `as ${fotosQueNaoCouberam} últimas ficaram`} de fora em ${novoItem.id}.`
    );
  }

  if (usaFotosPorVariacao && novoItem.variations && novoItem.variations.length === faixaPorVariacao.length) {
    const idsDasFotosNovas = novoItem.pictures.map((p) => p.id);
    const variacoesComFotos = novoItem.variations.map((v, index) => ({
      id: v.id,
      picture_ids: faixaPorVariacao[index].map((i) => idsDasFotosNovas[i]).filter(Boolean),
    }));
    // O anúncio já existe nesse ponto: se a ligação falhar, ele fica com
    // todas as fotos em todas as variações e a tela avisa, em vez de dizer
    // que a clonagem inteira deu errado.
    try {
      await atualizarFotosDasVariacoes(lojaDestinoId, novoItem.id, variacoesComFotos);
    } catch (err) {
      avisos.push(
        `${novoItem.id} foi criado, mas as fotos não ficaram separadas por variação: ${err instanceof Error ? err.message : "erro desconhecido"}`
      );
    }
  }

  // Por último de propósito: gravar o SKU das variações é um PUT no mesmo
  // campo "variations" que a vinculação de fotos acima — se rodasse antes,
  // o PUT das fotos poderia sobrescrever o SKU recém-gravado.
  await garantirSku(lojaDestinoId, original, novoItem, avisos);

  return { novoItemId: novoItem.id, permalink: novoItem.permalink, avisos: avisos.length ? avisos : undefined };
}

export interface FonteFamiliaItem {
  price: number;
  available_quantity: number;
  category_id: string;
  currency_id: string;
  buying_mode: string;
  condition: string;
  attributes: MlAttribute[];
  pictures: string[];
  siteId: string;
  shipping: { mode: string; local_pick_up: boolean; free_shipping: boolean };
  sellerCustomField?: string | null;
  // Título do anúncio original — fonte extra pra dedução de atributo
  // obrigatório pelo título (ver criarItemComFallbacks).
  tituloOriginal?: string;
}

type ResultadoTarefa<R> = { sucesso: true; valor: R } | { sucesso: false; erro: unknown };

// Roda até `limite` tarefas em paralelo (em vez de uma por vez), preservando
// o resultado (ou erro) de cada item individualmente. Famílias grandes (12+
// anúncios) rodando em série demoravam o suficiente pra estourar o timeout
// do proxy (erro 504) — em paralelo, o tempo total cai proporcionalmente.
async function comConcorrenciaLimitada<T, R>(
  itens: T[],
  limite: number,
  fn: (item: T, index: number) => Promise<R>
): Promise<ResultadoTarefa<R>[]> {
  const resultados: ResultadoTarefa<R>[] = new Array(itens.length);
  let proximo = 0;
  async function worker() {
    while (proximo < itens.length) {
      const i = proximo++;
      try {
        resultados[i] = { sucesso: true, valor: await fn(itens[i], i) };
      } catch (erro) {
        resultados[i] = { sucesso: false, erro };
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limite, itens.length) }, worker));
  return resultados;
}

const CONCORRENCIA_FAMILIA = 4;

// ---------------------------------------------------------------------------
// Todas as cores na mesma família
//
// Quem junta as cores é o Mercado Livre, e ele só junta as que têm o mesmo
// valor nos campos "PARENT_PK" da categoria (em tintas: Marca, Linha, Tipo de
// tinta, Modelo). Uma cor com a "Linha" diferente sai sozinha em outra
// família (caso real: Camurça do Resiflex 18kg na Hangar, 12/2026). Duas
// travas: iguala esses campos ANTES de publicar e confere a família DEPOIS.
// ---------------------------------------------------------------------------

interface CampoDaFamilia {
  id: string;
  nome: string;
}

// Sem resposta da categoria devolve vazio, e o clone segue como sempre foi.
async function camposQueDefinemAFamilia(categoryId: string): Promise<CampoDaFamilia[]> {
  try {
    const definicoes = await getAtributosDaCategoria(categoryId);
    return definicoes
      .filter((d) => d.hierarchy === "PARENT_PK" && !d.tags?.read_only)
      .map((d) => ({ id: d.id, nome: d.name || d.id }));
  } catch {
    return [];
  }
}

function valorDoCampo(atributos: MlAttribute[], id: string): { chave: string; texto: string; atributo?: MlAttribute } {
  const atributo = atributos.find((a) => a.id === id);
  if (!atributo) return { chave: "", texto: "" };
  const texto =
    atributo.value_name ??
    (atributo.values ?? [])
      .map((v) => v.name ?? v.id ?? "")
      .filter(Boolean)
      .join(", ");
  const visivel = String(texto || atributo.value_id || "");
  return { chave: normalizarTexto(visivel).trim(), texto: visivel, atributo };
}

function nomeDaCor(atributos: MlAttribute[], reserva: string): string {
  return atributos.find((a) => a.id === "COLOR")?.value_name || reserva;
}

// Antes de publicar: em cada campo que define a família, todas as cores
// passam a usar o valor da maioria (no empate, o da primeira). Cor que não
// tinha o campo ganha o valor das outras. Cada troca vira aviso na tela.
export function igualarFichaDaFamilia(
  fontes: FonteFamiliaItem[],
  campos: CampoDaFamilia[],
  avisos: string[]
): FonteFamiliaItem[] {
  if (fontes.length < 2) return fontes;
  let resultado = fontes;
  for (const campo of campos) {
    const valores = resultado.map((f) => valorDoCampo(f.attributes, campo.id));
    const contagem = new Map<string, number>();
    for (const v of valores) {
      if (v.chave) contagem.set(v.chave, (contagem.get(v.chave) ?? 0) + 1);
    }
    let vencedor = "";
    let maior = 0;
    for (const v of valores) {
      const quantidade = v.chave ? contagem.get(v.chave) ?? 0 : 0;
      if (quantidade > maior) {
        maior = quantidade;
        vencedor = v.chave;
      }
    }
    if (!vencedor) continue; // nenhuma cor tem esse campo
    const modelo = valores.find((v) => v.chave === vencedor);
    if (!modelo?.atributo) continue;
    const atributoModelo = modelo.atributo;

    const trocadas: string[] = [];
    resultado = resultado.map((fonte, i) => {
      if (valores[i].chave === vencedor) return fonte;
      trocadas.push(
        `${nomeDaCor(fonte.attributes, fonte.sellerCustomField || `variação ${i + 1}`)} ` +
          `(estava ${valores[i].texto ? `"${valores[i].texto}"` : "vazio"})`
      );
      return { ...fonte, attributes: [...fonte.attributes.filter((a) => a.id !== campo.id), atributoModelo] };
    });
    if (trocadas.length > 0) {
      avisos.push(
        `Pra todas as cores ficarem na mesma família, o campo "${campo.nome}" foi igualado a "${modelo.texto}" em: ` +
          `${trocadas.join(", ")}.`
      );
    }
  }
  return resultado;
}

const esperar = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const ESPERAS_FAMILIA_MS = [4000, 8000];

// Depois de publicar: lê a família de cada anúncio criado. Se alguma cor
// ficou fora da família das outras, iguala nela os campos que definem a
// família (os valores vêm de uma cor que ficou no grupo) e confere de novo.
// Sempre melhor esforço: os anúncios já existem, então nada aqui derruba a
// clonagem — o que não der pra resolver vira aviso com o código do anúncio.
export async function conferirFamiliaDoClone(
  lojaId: number,
  criados: Array<{ itemId: string; nome: string }>,
  campos: CampoDaFamilia[],
  avisos: string[],
  esperas: number[] = ESPERAS_FAMILIA_MS
): Promise<void> {
  if (criados.length < 2) return;
  try {
    const ler = () =>
      Promise.all(criados.map(async (c) => ({ ...c, ...(await lerFamiliaEFicha(lojaId, c.itemId)) })));
    type Lido = Awaited<ReturnType<typeof ler>>[number];
    const separar = (lidos: Lido[]): { principal: string | null; fora: Lido[] } => {
      const contagem = new Map<string, number>();
      for (const l of lidos) {
        if (l.familiaId) contagem.set(l.familiaId, (contagem.get(l.familiaId) ?? 0) + 1);
      }
      if (contagem.size <= 1) return { principal: null, fora: [] };
      let principal = "";
      let maior = 0;
      for (const l of lidos) {
        const quantidade = l.familiaId ? contagem.get(l.familiaId) ?? 0 : 0;
        if (quantidade > maior) {
          maior = quantidade;
          principal = l.familiaId as string;
        }
      }
      return { principal, fora: lidos.filter((l) => l.familiaId && l.familiaId !== principal) };
    };

    let lidos = await ler();
    let { principal, fora } = separar(lidos);
    if (fora.length === 0) return;

    // O Mercado Livre pode levar uns segundos pra acomodar anúncio recém
    // criado: confere de novo antes de mexer em qualquer coisa.
    await esperar(esperas[0] ?? 0);
    lidos = await ler();
    ({ principal, fora } = separar(lidos));
    if (fora.length === 0) return;

    const referencia = lidos.find((l) => l.familiaId === principal);
    if (!referencia) return;

    const tentativas = new Map<string, { campos: string[]; erro?: string }>();
    for (const item of fora) {
      const diferentes = campos.filter((campo) => {
        const certo = valorDoCampo(referencia.attributes, campo.id);
        const atual = valorDoCampo(item.attributes, campo.id);
        if (!certo.atributo) return false;
        return certo.chave !== atual.chave || (certo.atributo.value_id ?? null) !== (atual.atributo?.value_id ?? null);
      });
      if (diferentes.length === 0) {
        tentativas.set(item.itemId, { campos: [] });
        continue;
      }
      const novos = sanearAtributos(
        diferentes
          .map((campo) => referencia.attributes.find((a) => a.id === campo.id))
          .filter((a): a is MlAttribute => Boolean(a))
      );
      try {
        await atualizarFichaDoItem(lojaId, item.itemId, novos);
        tentativas.set(item.itemId, { campos: diferentes.map((c) => c.nome) });
      } catch (err) {
        tentativas.set(item.itemId, {
          campos: diferentes.map((c) => c.nome),
          erro: err instanceof Error ? err.message : "erro desconhecido",
        });
      }
    }

    const mexeuEmAlgum = [...tentativas.values()].some((t) => t.campos.length > 0 && !t.erro);
    let aindaFora = fora;
    if (mexeuEmAlgum) {
      for (const espera of esperas) {
        await esperar(espera);
        aindaFora = separar(await ler()).fora;
        if (aindaFora.length === 0) break;
      }
    }

    const idsAindaFora = new Set(aindaFora.map((l) => l.itemId));
    for (const item of fora) {
      const tentativa = tentativas.get(item.itemId);
      const listaDeCampos = tentativa?.campos.map((c) => `"${c}"`).join(", ") ?? "";
      if (!idsAindaFora.has(item.itemId)) {
        avisos.push(
          `${item.nome} (${item.itemId}) tinha saído separada das outras cores; igualei ${listaDeCampos} na ficha ` +
            `dela e ela voltou pra mesma família.`
        );
      } else if (tentativa?.erro) {
        avisos.push(
          `${item.nome} (${item.itemId}) ficou separada das outras cores e o Mercado Livre não deixou igualar ` +
            `${listaDeCampos} na ficha dela: ${tentativa.erro}`
        );
      } else if (tentativa && tentativa.campos.length > 0) {
        avisos.push(
          `${item.nome} (${item.itemId}) ficou separada das outras cores mesmo depois de igualar ${listaDeCampos} ` +
            `na ficha dela. Confira esse anúncio no Mercado Livre.`
        );
      } else {
        avisos.push(
          `${item.nome} (${item.itemId}) ficou separada das outras cores no Mercado Livre, e os campos que ` +
            `definem a família estão iguais aos das outras. Confira esse anúncio no Mercado Livre.`
        );
      }
    }
  } catch (err) {
    avisos.push(
      `Os anúncios foram criados, mas não consegui conferir se todas as cores ficaram na mesma família: ` +
        `${err instanceof Error ? err.message : "erro desconhecido"}`
    );
  }
}

// Cria um anúncio independente por "fonte" (uma cor/variação cada), todos com
// o mesmo family_name — o Mercado Livre os agrupa automaticamente numa mesma
// família na página do produto. Usado tanto para anúncios clássicos com
// variações que precisaram cair no modelo User Product, quanto para links que
// já apontam direto pra uma família (várias cores já publicadas separadas).
// Roda com um pouco de paralelismo (não um de cada vez) pra famílias grandes
// não demorarem tanto a ponto de estourar o timeout do proxy.
async function publicarFamiliaDeItens(
  fontesComoVieram: FonteFamiliaItem[],
  descricao: string,
  lojaDestinoId: number,
  titulo: string,
  opcoes: OpcoesClone
): Promise<ResultadoClone> {
  // Limite real do Mercado Livre é 60 caracteres (achado ao vivo: erro
  // "item.family_name.length_invalid" cortando em 120).
  const familyName = titulo.slice(0, 60);
  const avisos: string[] = [];

  const camposDaFamilia = await camposQueDefinemAFamilia(fontesComoVieram[0].category_id);
  const fontes = igualarFichaDaFamilia(fontesComoVieram, camposDaFamilia, avisos);

  const resultados = await comConcorrenciaLimitada(fontes, CONCORRENCIA_FAMILIA, async (fonte, index) => {
    const fotos = (opcoes.imagensPorVariacao?.[index]?.length ? opcoes.imagensPorVariacao[index] : fonte.pictures).slice(
      0,
      MAX_FOTOS
    );

    // O SKU da fonte vai como atributo SELLER_SKU do item (no modelo User
    // Product cada "cor" é um item, então o SKU é por item mesmo). Remove
    // antes um eventual SELLER_SKU herdado dos atributos do anúncio-pai —
    // seria o SKU de OUTRA cor, e o Mercado Livre exige um único valor.
    const atributosComSku = fonte.sellerCustomField
      ? [
          ...fonte.attributes.filter((a) => a.id !== "SELLER_SKU"),
          { id: "SELLER_SKU", value_name: fonte.sellerCustomField },
        ]
      : fonte.attributes;

    const payloadItem: NovoItemPayload = {
      // Sem "title": no modelo User Product ele é gerado automaticamente
      // a partir do family_name + atributos.
      category_id: fonte.category_id,
      price: fonte.price,
      currency_id: fonte.currency_id,
      available_quantity: fonte.available_quantity,
      buying_mode: fonte.buying_mode,
      condition: fonte.condition,
      listing_type_id: opcoes.listingType,
      pictures: montarPictures(fotos, lojaDestinoId),
      attributes: atributosComSku,
      seller_custom_field: fonte.sellerCustomField,
      family_name: familyName,
      shipping: fonte.shipping,
    };

    const novoItem = await criarItemComFallbacks(lojaDestinoId, payloadItem, fonte.attributes, fonte.tituloOriginal);

    if (descricao) {
      await setItemDescription(lojaDestinoId, novoItem.id, descricao);
    }

    // Só o SKU da própria fonte — os atributos herdados do anúncio-pai
    // podem carregar o SELLER_SKU de outra cor, e extrairSkuDoItem
    // priorizaria esse valor errado.
    await garantirSku(lojaDestinoId, { seller_custom_field: fonte.sellerCustomField }, novoItem, avisos);

    return { novoItemId: novoItem.id, permalink: novoItem.permalink };
  });

  const sucessos = resultados.filter((r): r is { sucesso: true; valor: ResultadoClone } => r.sucesso);
  const falhas = resultados.filter((r): r is { sucesso: false; erro: unknown } => !r.sucesso);

  if (sucessos.length === 0) {
    const primeiraFalha = falhas[0]?.erro;
    const mensagem = primeiraFalha instanceof Error ? primeiraFalha.message : "erro desconhecido";
    throw new Error(`Falha ao criar a família de anúncios (modelo User Product): nenhum anúncio foi criado. Erro: ${mensagem}`);
  }

  if (falhas.length > 0) {
    // Antes só contava quantos falharam, sem dizer por quê — o motivo real
    // (achado ao vivo: `falhas[i].erro`) ficava descartado, e quem clonava
    // via um "8 de 9 não foram criados" sem nenhuma pista do que corrigir.
    // Agrupa mensagens repetidas (comum: o mesmo erro em todas as cores que
    // falharam) em vez de listar a mesma linha várias vezes.
    const contagemPorMensagem = new Map<string, number>();
    for (const f of falhas) {
      const mensagem = f.erro instanceof Error ? f.erro.message : "erro desconhecido";
      contagemPorMensagem.set(mensagem, (contagemPorMensagem.get(mensagem) ?? 0) + 1);
    }
    const detalhes = Array.from(contagemPorMensagem.entries())
      .map(([mensagem, qtd]) => (qtd > 1 ? `${qtd}x: ${mensagem}` : mensagem))
      .join(" | ");
    // Diz QUAIS cores ficaram de fora: "1 de 15" não deixava saber qual
    // refazer.
    const coresQueFaltaram = resultados
      .flatMap((r, i) => (r.sucesso ? [] : [nomeDaCor(fontes[i].attributes, `a ${i + 1}ª da lista`)]))
      .join(", ");
    const erroDoMl = falhas.some((f) => ehRecusaPassageiraDoMl(f.erro))
      ? ` O erro foi interno do Mercado Livre e continuou depois de ${ESPERAS_ERRO_INTERNO_ML_MS.length + 1} tentativas — não é problema do anúncio; tente clonar de novo daqui a alguns minutos.`
      : "";
    avisos.push(
      `${falhas.length} de ${fontes.length} anúncios da família não foram criados (os outros ${sucessos.length} foram publicados normalmente). Ficou de fora: ${coresQueFaltaram}.${erroDoMl} Motivo: ${detalhes}`
    );
  }

  const criados = resultados.flatMap((r, i) =>
    r.sucesso ? [{ itemId: r.valor.novoItemId, nome: nomeDaCor(fontes[i].attributes, r.valor.novoItemId) }] : []
  );
  await conferirFamiliaDoClone(lojaDestinoId, criados, camposDaFamilia, avisos);

  return { ...sucessos[0].valor, avisos: avisos.length ? avisos : undefined };
}

// Entra numa página de catálogo com um anúncio NOVO na loja de destino. O
// modelo é o anúncio de catálogo que outra loja do grupo já tem naquela página
// (categoria, ficha, fotos, frete e peso da embalagem vêm dele). Nenhum anúncio
// que já existe é mexido nem vinculado: é sempre um anúncio a mais. Usado pelo
// módulo Catálogos (catalogosService.ts), um anúncio por vez.
export async function publicarNoCatalogo(
  lojaOrigemId: number,
  itemId: string,
  lojaDestinoId: number,
  opcoes: {
    listingType: string;
    preco: number;
    estoque: number;
    // Peso e medidas da embalagem pra usar no lugar dos do anúncio copiado
    // (textos como o Mercado Livre devolve: "18320 g", "29 cm").
    embalagem?: { peso: string; altura: string; largura: string; comprimento: string };
  }
): Promise<ResultadoClone> {
  const modelo = await getItemFullComToken(lojaOrigemId, itemId);
  if (opcoes.embalagem) {
    const daEmbalagem: Record<string, string> = {
      SELLER_PACKAGE_WEIGHT: opcoes.embalagem.peso,
      SELLER_PACKAGE_HEIGHT: opcoes.embalagem.altura,
      SELLER_PACKAGE_WIDTH: opcoes.embalagem.largura,
      SELLER_PACKAGE_LENGTH: opcoes.embalagem.comprimento,
    };
    modelo.attributes = [
      ...(modelo.attributes ?? []).filter((a) => !(a.id in daEmbalagem)),
      ...Object.entries(daEmbalagem).map(([id, value_name]) => ({ id, value_name })),
    ];
  }
  if (!modelo.catalog_listing || !modelo.catalog_product_id) {
    throw new Error("O anúncio usado de modelo não é mais um anúncio de catálogo. Atualize a lista e tente de novo.");
  }
  if (modelo.variations && modelo.variations.length > 0) {
    throw new Error("O anúncio usado de modelo tem variações dentro, e a entrada no catálogo por aqui não cobre esse tipo.");
  }
  // Sem descrição: anúncio de catálogo não aceita descrição própria ("Description
  // is not modifiable on catalog listing item"). Na primeira entrada em massa
  // (13/12/2026, Catedral) o anúncio nascia, a descrição era recusada e a
  // entrada contava como falha: 222 anúncios criados e anotados como "falhou".
  return publicarUmaCopia({ ...modelo, available_quantity: opcoes.estoque }, "", lojaDestinoId, modelo.title, {
    titulos: [modelo.title],
    listingType: opcoes.listingType,
    vincularCatalogo: true,
    preco: opcoes.preco,
  });
}

export async function publicarClone(
  url: string,
  lojaDestinoId: number,
  opcoes: OpcoesClone,
  lojasPermitidas?: number[]
): Promise<ResultadoClone[]> {
  const identificador = await extrairItemIdDaUrl(url);
  const { lojaId: lojaOrigemId, mlUserId, item: modelo } = await encontrarLojaDonaEItem(
    identificador,
    lojasPermitidas
  );
  const familiaDoModelo = await buscarItensDaFamilia(lojaOrigemId, mlUserId, modelo);
  const { original, itensFamilia } = aplicarModelo(modelo, familiaDoModelo, opcoes);
  const descricao = opcoes.descricao?.trim() || (await getItemDescriptionComToken(lojaOrigemId, modelo.id));
  // As fotos por variação são por POSIÇÃO das cores do modelo — com cores
  // próprias essa posição não vale mais.
  if (opcoes.cores?.length) opcoes = { ...opcoes, imagensPorVariacao: undefined, precosPorVariacao: undefined };

  const titulos = opcoes.titulos.slice(0, 20);
  const resultados: ResultadoClone[] = [];

  for (const titulo of titulos) {
    if (itensFamilia.length > 1) {
      const fontes: FonteFamiliaItem[] = itensFamilia.map((it, index) => ({
        price: opcoes.precosPorVariacao?.[index] ?? opcoes.preco ?? it.price,
        available_quantity: it.available_quantity,
        category_id: it.category_id,
        currency_id: it.currency_id,
        buying_mode: it.buying_mode,
        condition: it.condition,
        attributes: it.attributes,
        pictures: (opcoes.imagensPorVariacao?.[index]?.length
          ? opcoes.imagensPorVariacao[index]
          : opcoes.imagensPersonalizadas?.length
          ? opcoes.imagensPersonalizadas
          : it.pictures.map((p) => p.secure_url)
        ).slice(0, MAX_FOTOS),
        siteId: it.site_id,
        shipping: it.shipping,
        sellerCustomField: extrairSkuDoItem(it),
        tituloOriginal: it.title,
      }));
      resultados.push(await publicarFamiliaDeItens(fontes, descricao, lojaDestinoId, titulo, opcoes));
    } else {
      resultados.push(await publicarUmaCopia(original, descricao, lojaDestinoId, titulo, opcoes));
    }
  }

  return resultados;
}
