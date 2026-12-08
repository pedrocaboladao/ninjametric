import { useEffect, useRef, useState } from "react";
import type { Loja, PreviewAnuncio, ResultadoClone } from "../types/clonarAnuncio";
import { TIPOS_ANUNCIO } from "../types/clonarAnuncio";
import { fetchLojas, buscarPreview, publicarClone } from "../api/clonarAnuncio";
import { formatCurrency } from "../utils/format";
import { mesmasFotos } from "../utils/fotosDoClone";
import { FotosDoClone } from "./FotosDoClone";
import "./ClonarAnuncio.css";

const CONDICAO_LABEL: Record<string, string> = { new: "Novo", used: "Usado" };
const LIMITE_TITULO = 60;
const MAX_CLONES = 20;
// Última loja de destino escolhida neste navegador — quem clona vários
// anúncios seguidos pra mesma loja não precisa escolher de novo.
const CHAVE_ULTIMA_LOJA = "clonar:ultimaLojaDestino";

function lerUltimaLoja(): number | "" {
  try {
    const salvo = Number(localStorage.getItem(CHAVE_ULTIMA_LOJA));
    return Number.isInteger(salvo) && salvo > 0 ? salvo : "";
  } catch {
    return "";
  }
}

// Lê o que a pessoa digitou no campo de preço: "289,90", "1.289,90",
// "R$ 289,9" e também "289.90". Ponto seguido de exatamente três dígitos
// ("1.289") é separador de milhar, como se escreve no Brasil. Devolve null
// quando não dá um preço.
function lerPreco(texto: string): number | null {
  const limpo = texto.replace(/[^\d.,]/g, "");
  if (!limpo) return null;
  let normal = limpo;
  if (limpo.includes(",")) normal = limpo.replace(/\./g, "").replace(",", ".");
  else if (/^\d{1,3}(\.\d{3})+$/.test(limpo)) normal = limpo.replace(/\./g, "");
  const valor = Number(normal);
  return Number.isFinite(valor) && valor > 0 ? Math.round(valor * 100) / 100 : null;
}

function precoParaTexto(valor: number): string {
  return valor.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

// "8,5% abaixo do original" — null quando o preço é o mesmo.
function diferencaDoOriginal(novo: number | null, original: number): string | null {
  if (novo === null || original <= 0 || novo === original) return null;
  const pct = (novo / original - 1) * 100;
  return `${Math.abs(pct).toFixed(1).replace(".", ",")}% ${pct < 0 ? "abaixo" : "acima"} do original`;
}

// Menos da metade ou mais que o dobro: quase sempre é erro de digitação.
function longeDoOriginal(novo: number | null, original: number): boolean {
  return novo !== null && original > 0 && (novo < original * 0.5 || novo > original * 2);
}

function Interruptor({
  ligado,
  onMudar,
  titulo,
  descricao,
}: {
  ligado: boolean;
  onMudar: (ligado: boolean) => void;
  titulo: string;
  descricao: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={ligado}
      className={ligado ? "cl-opcao cl-opcao-ligada" : "cl-opcao"}
      onClick={() => onMudar(!ligado)}
    >
      <span className="cl-opcao-texto">
        <b>{titulo}</b>
        <span>{descricao}</span>
      </span>
      <span className="cl-interruptor" aria-hidden="true">
        <i />
      </span>
    </button>
  );
}

function Secao({
  numero,
  titulo,
  feito,
  children,
}: {
  numero: number;
  titulo: string;
  feito: boolean;
  children: React.ReactNode;
}) {
  return (
    <section className="cl-cartao">
      <header className="cl-secao-topo">
        <span className={feito ? "cl-numero cl-numero-feito" : "cl-numero"}>{feito ? "✓" : numero}</span>
        <h2>{titulo}</h2>
      </header>
      {children}
    </section>
  );
}

export function ClonarAnuncio() {
  const [lojas, setLojas] = useState<Loja[]>([]);

  const [url, setUrl] = useState("");
  const [lojaDestinoId, setLojaDestinoId] = useState<number | "">(lerUltimaLoja);
  const [quantidadeClones, setQuantidadeClones] = useState(1);
  const [listingType, setListingType] = useState<string>(TIPOS_ANUNCIO[0].value);
  const [ativarFlex, setAtivarFlex] = useState(false);
  const [vincularCatalogo, setVincularCatalogo] = useState(false);
  // Fotos do clone. Começam iguais às do original; "por variação" já vem
  // ligado em família, onde cada variação é um anúncio com fotos próprias.
  const [fotosGerais, setFotosGerais] = useState<string[]>([]);
  const [fotosVariacao, setFotosVariacao] = useState<Record<number, string[]>>({});
  const [fotosPorVariacao, setFotosPorVariacao] = useState(false);
  const [variacaoAberta, setVariacaoAberta] = useState<number | null>(null);
  const [enviosDeFoto, setEnviosDeFoto] = useState(0);

  const [titulosClones, setTitulosClones] = useState<string[]>([]);
  // Preço do clone, como texto do jeito que a pessoa digita. Começa no preço
  // do original; por variação só existe em família (cada cor é um anúncio).
  const [precoTexto, setPrecoTexto] = useState("");
  const [precosVariacaoTexto, setPrecosVariacaoTexto] = useState<Record<number, string>>({});
  const [precoPorVariacao, setPrecoPorVariacao] = useState(false);
  const [preview, setPreview] = useState<PreviewAnuncio | null>(null);
  const [fotoAtiva, setFotoAtiva] = useState(0);

  const [loadingPreview, setLoadingPreview] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [confirmando, setConfirmando] = useState(false);
  const [publicando, setPublicando] = useState(false);
  const [resultados, setResultados] = useState<ResultadoClone[] | null>(null);

  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Anúncio a que os títulos digitados pertencem: trocar só a loja de destino
  // busca o mesmo anúncio de novo e não pode apagar o que já foi escrito.
  const anuncioDosTitulosRef = useRef<string | null>(null);
  const topoRef = useRef<HTMLDivElement | null>(null);

  // Publicou (ou voltou pra clonar em outra loja): o botão fica lá embaixo,
  // então a tela sobe pro começo pra mostrar o resultado.
  useEffect(() => {
    topoRef.current?.scrollIntoView({ block: "start" });
  }, [resultados]);

  useEffect(() => {
    fetchLojas()
      .then((ls) => {
        setLojas(ls);
        // A loja lembrada pode ter saído da lista de quem está logado.
        setLojaDestinoId((atual) => (atual !== "" && !ls.some((l) => l.id === atual) ? "" : atual));
      })
      .catch(() => setErro("Não foi possível carregar a lista de lojas."));
  }, []);

  useEffect(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    setPreview(null);
    setConfirmando(false);

    if (url.trim().length < 15 || lojaDestinoId === "") return;

    debounceRef.current = setTimeout(async () => {
      setLoadingPreview(true);
      setErro(null);
      try {
        const dados = await buscarPreview(url.trim(), Number(lojaDestinoId));
        setPreview(dados);
        setFotoAtiva(0);
        if (!dados.catalogProductId) setVincularCatalogo(false);
        if (anuncioDosTitulosRef.current !== dados.itemOriginalId) {
          anuncioDosTitulosRef.current = dados.itemOriginalId;
          setTitulosClones([]);
          precosDoOriginal(dados);
          fotosDoOriginal(dados);
        }
      } catch (err) {
        setErro(err instanceof Error ? err.message : "Erro ao buscar anúncio.");
      } finally {
        setLoadingPreview(false);
      }
    }, 700);

    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url, lojaDestinoId]);

  // Um campo de título por clone, já preenchido com o título original; o que
  // foi digitado fica quando a quantidade muda.
  useEffect(() => {
    if (!preview) return;
    setTitulosClones((atual) =>
      Array.from({ length: quantidadeClones }, (_, i) => atual[i] ?? preview.tituloOriginal)
    );
  }, [preview, quantidadeClones]);

  function escolherLoja(valor: string) {
    const id = valor ? Number(valor) : "";
    setLojaDestinoId(id);
    try {
      if (id !== "") localStorage.setItem(CHAVE_ULTIMA_LOJA, String(id));
    } catch {
      // Sem armazenamento local: só não lembra da próxima vez.
    }
  }

  // Volta os campos de preço pro que o anúncio original tem. Família com
  // preços diferentes entre as variações já abre com um campo por variação.
  function precosDoOriginal(dados: PreviewAnuncio) {
    setPrecoTexto(precoParaTexto(dados.preco));
    setPrecosVariacaoTexto(Object.fromEntries(dados.variacoes.map((v) => [v.index, precoParaTexto(v.preco)])));
    setPrecoPorVariacao(dados.familia && dados.variacoes.some((v) => v.preco !== dados.variacoes[0].preco));
    setConfirmando(false);
  }

  // Volta as fotos pro que o anúncio original tem.
  function fotosDoOriginal(dados: PreviewAnuncio) {
    setFotosGerais(dados.fotos);
    setFotosVariacao(Object.fromEntries(dados.variacoes.map((v) => [v.index, v.fotos])));
    setFotosPorVariacao(dados.familia);
    setVariacaoAberta(null);
    setConfirmando(false);
  }

  function mudarFotosGerais(atualizar: (atual: string[]) => string[]) {
    setFotosGerais(atualizar);
    setConfirmando(false);
  }

  function mudarFotosDaVariacao(index: number, atualizar: (atual: string[]) => string[]) {
    setFotosVariacao((atual) => ({ ...atual, [index]: atualizar(atual[index] ?? []) }));
    setConfirmando(false);
  }

  function contarEnviosDeFoto(delta: number) {
    setEnviosDeFoto((n) => Math.max(0, n + delta));
  }

  function alternarPrecoPorVariacao() {
    if (!preview) return;
    // Indo pra "por variação" com um preço único já alterado: ele vira o
    // ponto de partida de todas, em vez de jogar fora o que foi digitado.
    const unico = lerPreco(precoTexto);
    if (!precoPorVariacao && unico !== null && unico !== preview.preco) {
      setPrecosVariacaoTexto(Object.fromEntries(preview.variacoes.map((v) => [v.index, precoParaTexto(unico)])));
    }
    setPrecoPorVariacao((atual) => !atual);
    setConfirmando(false);
  }

  function mudarQuantidade(valor: number) {
    setQuantidadeClones(Math.max(1, Math.min(MAX_CLONES, Math.round(valor) || 1)));
    setConfirmando(false);
  }

  function atualizarTitulo(index: number, valor: string) {
    setTitulosClones((atual) => {
      const novo = [...atual];
      novo[index] = valor;
      return novo;
    });
  }

  function resetar() {
    setUrl("");
    setQuantidadeClones(1);
    setListingType(TIPOS_ANUNCIO[0].value);
    setAtivarFlex(false);
    setVincularCatalogo(false);
    setFotosGerais([]);
    setFotosVariacao({});
    setFotosPorVariacao(false);
    setVariacaoAberta(null);
    setTitulosClones([]);
    setPrecoTexto("");
    setPrecosVariacaoTexto({});
    setPrecoPorVariacao(false);
    anuncioDosTitulosRef.current = null;
    setPreview(null);
    setErro(null);
    setConfirmando(false);
    setResultados(null);
  }

  // Mesmo anúncio, mesmas opções e títulos: só falta escolher a próxima loja.
  function clonarEmOutraLoja() {
    setLojaDestinoId("");
    setErro(null);
    setConfirmando(false);
    setResultados(null);
  }

  async function handlePublicar() {
    if (!preview || lojaDestinoId === "") return;
    setPublicando(true);
    setErro(null);
    try {
      // Só manda fotos quando elas foram alteradas: clone sem mexer nas fotos
      // continua saindo exatamente como saía antes. Em família, variação que
      // ficou igual à original nem vai (o servidor usa as fotos dela).
      const imagensPersonalizadas = !usaFotosPorVariacao && fotosMudaram ? fotosGerais : undefined;
      const imagensPorVariacao =
        usaFotosPorVariacao && fotosMudaram
          ? Object.fromEntries(
              preview.variacoes.flatMap((v) => {
                const lista = fotosVariacao[v.index] ?? [];
                return preview.familia && mesmasFotos(lista, v.fotos) ? [] : [[v.index, lista]];
              })
            )
          : undefined;

      const resultado = await publicarClone({
        url: url.trim(),
        lojaDestinoId: Number(lojaDestinoId),
        titulos: titulosClones,
        listingType,
        ativarFlex,
        imagensPersonalizadas,
        imagensPorVariacao,
        vincularCatalogo,
        // Só manda preço quando ele foi alterado: clone sem mexer no preço
        // continua saindo exatamente como saía antes.
        preco: !usaPrecoPorVariacao && precoMudou && precoUnico !== null ? precoUnico : undefined,
        precosPorVariacao:
          usaPrecoPorVariacao && precoMudou
            ? Object.fromEntries(
                preview.variacoes.flatMap((v, i) => {
                  const valor = precosVariacao[i];
                  return valor !== null && valor !== v.preco ? [[v.index, valor]] : [];
                })
              )
            : undefined,
      });
      setResultados(resultado);
    } catch (err) {
      setErro(err instanceof Error ? err.message : "Erro ao publicar anúncio.");
    } finally {
      setPublicando(false);
      setConfirmando(false);
    }
  }

  const usaPrecoPorVariacao = Boolean(preview?.familia) && precoPorVariacao;
  const precoUnico = lerPreco(precoTexto);
  const precosVariacao = preview ? preview.variacoes.map((v) => lerPreco(precosVariacaoTexto[v.index] ?? "")) : [];
  const precoInvalido = Boolean(preview) && (usaPrecoPorVariacao ? precosVariacao.some((p) => p === null) : precoUnico === null);
  // Diferente do original em algum ponto (num preço único, basta uma variação
  // do original ter outro valor).
  const precoMudou = !preview
    ? false
    : usaPrecoPorVariacao
      ? preview.variacoes.some((v, i) => precosVariacao[i] !== v.preco)
      : precoUnico !== preview.preco || preview.variacoes.some((v) => v.preco !== precoUnico);
  const precoLonge = !preview
    ? false
    : usaPrecoPorVariacao
      ? preview.variacoes.some((v, i) => longeDoOriginal(precosVariacao[i], v.preco))
      : longeDoOriginal(precoUnico, preview.preco);
  const resumoPreco = !preview
    ? "—"
    : usaPrecoPorVariacao
      ? "Por variação"
      : precoUnico !== null
        ? formatCurrency(precoUnico)
        : "—";

  // Fotos. Com mais de uma variação dá pra escolher entre uma lista só (vale
  // pra todas) e uma lista por variação.
  const variasVariacoes = (preview?.variacoes.length ?? 0) > 1;
  const usaFotosPorVariacao = variasVariacoes && fotosPorVariacao;
  const listasDeFotos = !preview
    ? []
    : usaFotosPorVariacao
      ? preview.variacoes.map((v) => fotosVariacao[v.index] ?? [])
      : [fotosGerais];
  const fotosFaltando = listasDeFotos.some((lista) => lista.length === 0);
  // Diferente do que o clone publicaria sozinho. Em família o padrão é cada
  // variação com as suas fotos; no anúncio com as variações dentro, o padrão
  // é todas dividirem as fotos do anúncio.
  const fotosMudaram = !preview
    ? false
    : usaFotosPorVariacao
      ? !preview.familia || preview.variacoes.some((v) => !mesmasFotos(fotosVariacao[v.index] ?? [], v.fotos))
      : (variasVariacoes && preview.familia) || !mesmasFotos(fotosGerais, preview.fotos);
  // Anúncio com as variações dentro tem um limite só pro anúncio inteiro.
  const fotosDiferentesNoTotal = new Set(listasDeFotos.flat()).size;
  const fotosPassamDoLimite = Boolean(preview) && !preview?.familia && usaFotosPorVariacao && fotosDiferentesNoTotal > 12;

  const lojaDestino = lojas.find((l) => l.id === lojaDestinoId) ?? null;
  const tipoLabel = TIPOS_ANUNCIO.find((t) => t.value === listingType)?.label ?? listingType;

  if (resultados) {
    return (
      <div className="cl cl-estreito" ref={topoRef}>
        <section className="cl-cartao cl-sucesso">
          <span className="cl-sucesso-selo">✓</span>
          <h1>{resultados.length > 1 ? `${resultados.length} anúncios publicados` : "Anúncio publicado"}</h1>
          <p className="cl-sub">
            {resultados.length > 1 ? "Os novos anúncios já estão ativos" : "O novo anúncio já está ativo"} no Mercado
            Livre{lojaDestino ? `, na loja ${lojaDestino.nome.toUpperCase()}` : ""}.
          </p>

          <ul className="cl-criados">
            {resultados.map((r, i) => (
              <li key={r.novoItemId}>
                <div>
                  <b>{titulosClones[i] ?? preview?.tituloOriginal ?? `Anúncio ${i + 1}`}</b>
                  <span className="cl-mono">{r.novoItemId}</span>
                </div>
                <a className="cl-botao" href={r.permalink} target="_blank" rel="noreferrer">
                  Abrir no Mercado Livre ↗
                </a>
              </li>
            ))}
          </ul>

          {resultados.some((r) => r.avisos?.length) && (
            <div className="cl-aviso">
              <b>Atenção</b>
              <ul>
                {resultados
                  .flatMap((r) => r.avisos ?? [])
                  .map((aviso, i) => (
                    <li key={i}>{aviso}</li>
                  ))}
              </ul>
            </div>
          )}

          <div className="cl-sucesso-acoes">
            <button type="button" className="cl-botao cl-botao-primario" onClick={clonarEmOutraLoja}>
              Clonar este mesmo anúncio em outra loja
            </button>
            <button type="button" className="cl-botao" onClick={resetar}>
              Clonar outro anúncio
            </button>
          </div>
        </section>
      </div>
    );
  }

  const titulosVazios = titulosClones.filter((t) => !t.trim()).length;
  const titulosLongos = titulosClones.filter((t) => t.length > LIMITE_TITULO).length;
  const todosOsTitulosPreenchidos = titulosClones.length > 0 && titulosVazios === 0;

  // O que ainda falta pra liberar o botão, na ordem em que a pessoa resolve.
  const pendencias: string[] = [];
  if (url.trim().length < 15) pendencias.push("Cole o link do anúncio");
  if (lojaDestinoId === "") pendencias.push("Escolha a loja de destino");
  if (pendencias.length === 0 && !preview) {
    pendencias.push(loadingPreview ? "Buscando o anúncio…" : "O anúncio não foi encontrado");
  }
  if (preview && titulosVazios > 0) {
    pendencias.push(titulosVazios === 1 ? "Preencha o título que ficou vazio" : `Preencha ${titulosVazios} títulos vazios`);
  }
  if (preview && precoInvalido) {
    pendencias.push(usaPrecoPorVariacao ? "Informe o preço de todas as variações" : "Informe um preço válido");
  }
  if (preview && enviosDeFoto > 0) {
    pendencias.push("Aguarde o envio das fotos terminar");
  } else if (preview && fotosFaltando) {
    pendencias.push(usaFotosPorVariacao ? "Deixe pelo menos uma foto em cada variação" : "Deixe pelo menos uma foto");
  }
  const prontoPraPublicar =
    Boolean(preview) &&
    lojaDestinoId !== "" &&
    todosOsTitulosPreenchidos &&
    !precoInvalido &&
    !fotosFaltando &&
    enviosDeFoto === 0;

  const fotoPrincipal = preview ? (preview.fotos[fotoAtiva] ?? preview.fotos[0]) : undefined;
  const rotuloPublicar = `Clonar ${titulosClones.length > 1 ? `${titulosClones.length} anúncios` : "anúncio"}`;

  return (
    <div className="cl" ref={topoRef}>
      <header className="cl-topo">
        <span className="cl-eyebrow">Criação</span>
        <h1>Clonar anúncio</h1>
        <p className="cl-sub">
          Cole o link de um anúncio do Mercado Livre e clone-o para a loja de destino com fotos e atributos
          originais. O preço e as fotos você pode ajustar antes de publicar.
        </p>
      </header>

      {erro && (
        <div className="cl-erro" role="alert">
          {erro}
        </div>
      )}

      <div className="cl-grade">
        <div className="cl-coluna">
          <Secao numero={1} titulo="Anúncio e destino" feito={Boolean(preview)}>
            <div className="cl-campo">
              <label htmlFor="cl-link">Link do anúncio</label>
              <div className="cl-entrada-com-botao">
                <input
                  id="cl-link"
                  className="cl-entrada"
                  placeholder="https://www.mercadolivre.com.br/..."
                  value={url}
                  autoFocus
                  onChange={(e) => setUrl(e.target.value)}
                />
                {url && (
                  <button type="button" className="cl-limpar" onClick={() => setUrl("")} aria-label="Limpar o link">
                    ×
                  </button>
                )}
              </div>
            </div>

            <div className="cl-campo">
              <label htmlFor="cl-loja">Loja de destino</label>
              <select
                id="cl-loja"
                className="cl-entrada"
                value={lojaDestinoId}
                onChange={(e) => escolherLoja(e.target.value)}
              >
                <option value="">Selecione…</option>
                {lojas.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.nome.toUpperCase()}
                  </option>
                ))}
              </select>
            </div>
          </Secao>

          <Secao numero={2} titulo="Como publicar" feito={Boolean(preview)}>
            <div className="cl-linha">
              <div className="cl-campo">
                <label id="cl-tipo-rotulo">Tipo de anúncio</label>
                <div className="cl-segmentos" role="group" aria-labelledby="cl-tipo-rotulo">
                  {TIPOS_ANUNCIO.map((t) => (
                    <button
                      key={t.value}
                      type="button"
                      aria-pressed={listingType === t.value}
                      className={listingType === t.value ? "cl-segmento cl-segmento-ativo" : "cl-segmento"}
                      onClick={() => setListingType(t.value)}
                    >
                      {t.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="cl-campo">
                <label htmlFor="cl-quantidade">Quantidade de clones</label>
                <div className="cl-contagem">
                  <button
                    type="button"
                    aria-label="Um clone a menos"
                    disabled={vincularCatalogo || quantidadeClones <= 1}
                    onClick={() => mudarQuantidade(quantidadeClones - 1)}
                  >
                    −
                  </button>
                  <input
                    id="cl-quantidade"
                    type="number"
                    min={1}
                    max={vincularCatalogo ? 1 : MAX_CLONES}
                    value={quantidadeClones}
                    disabled={vincularCatalogo}
                    onChange={(e) => mudarQuantidade(Number(e.target.value))}
                  />
                  <button
                    type="button"
                    aria-label="Um clone a mais"
                    disabled={vincularCatalogo || quantidadeClones >= MAX_CLONES}
                    onClick={() => mudarQuantidade(quantidadeClones + 1)}
                  >
                    +
                  </button>
                </div>
              </div>
            </div>

            <div className="cl-opcoes">
              {preview?.catalogProductId && (
                <Interruptor
                  ligado={vincularCatalogo}
                  onMudar={(ligado) => {
                    setVincularCatalogo(ligado);
                    if (ligado) mudarQuantidade(1);
                  }}
                  titulo="Vincular ao catálogo"
                  descricao={`Esse anúncio compete no catálogo do Mercado Livre (produto ${preview.catalogProductId}). Ligado, o clone entra na mesma disputa em vez de virar um anúncio solto — o título vem do catálogo, não do que você digitar, e só permite 1 clone por vez.`}
                />
              )}
              <Interruptor
                ligado={ativarFlex}
                onMudar={setAtivarFlex}
                titulo="Ativar Envio Flex"
                descricao="Publica com Flex ativo no Mercado Livre. Desligado, o anúncio sai sem tag de Flex."
              />
            </div>
          </Secao>

          <Secao numero={3} titulo="Preço" feito={Boolean(preview) && !precoInvalido}>
            {!preview ? (
              <p className="cl-dica">O preço aparece aqui assim que o anúncio for encontrado.</p>
            ) : (
              <>
                {preview.precoCheio !== null && (
                  <div className="cl-aviso">
                    O anúncio original está em promoção por <b>{formatCurrency(preview.preco)}</b> (preço cheio{" "}
                    {formatCurrency(preview.precoCheio)}). O clone nasce sem a promoção, com o preço que estiver aqui.
                    {!usaPrecoPorVariacao && (
                      <>
                        {" "}
                        <button
                          type="button"
                          className="cl-link"
                          onClick={() => {
                            setPrecoTexto(precoParaTexto(preview.precoCheio ?? preview.preco));
                            setConfirmando(false);
                          }}
                        >
                          Usar o preço cheio
                        </button>
                      </>
                    )}
                  </div>
                )}

                {!usaPrecoPorVariacao ? (
                  <div className="cl-campo">
                    <div className="cl-titulo-rotulo">
                      <label htmlFor="cl-preco">
                        {preview.numVariacoes > 1
                          ? `Preço do clone (vale pras ${preview.numVariacoes} variações)`
                          : "Preço do clone"}
                      </label>
                      {precoMudou && (
                        <button type="button" className="cl-link" onClick={() => precosDoOriginal(preview)}>
                          Voltar ao original
                        </button>
                      )}
                    </div>
                    <div className="cl-preco-entrada">
                      <span aria-hidden="true">R$</span>
                      <input
                        id="cl-preco"
                        className={precoUnico === null ? "cl-entrada cl-entrada-excedida" : "cl-entrada"}
                        inputMode="decimal"
                        autoComplete="off"
                        value={precoTexto}
                        onChange={(e) => {
                          setPrecoTexto(e.target.value);
                          setConfirmando(false);
                        }}
                      />
                    </div>
                    <span className="cl-dica">
                      Original: {formatCurrency(preview.preco)}
                      {diferencaDoOriginal(precoUnico, preview.preco) && (
                        <>
                          {" · "}
                          <b>{diferencaDoOriginal(precoUnico, preview.preco)}</b>
                        </>
                      )}
                    </span>
                  </div>
                ) : (
                  <div className="cl-campo">
                    <div className="cl-titulo-rotulo">
                      <label>Preço de cada variação</label>
                      {precoMudou && (
                        <button type="button" className="cl-link" onClick={() => precosDoOriginal(preview)}>
                          Voltar ao original
                        </button>
                      )}
                    </div>
                    <div className="cl-precos-variacao">
                      {preview.variacoes.map((v, i) => (
                        <div key={v.index}>
                          <span>{v.resumo}</span>
                          <div className="cl-preco-entrada">
                            <span aria-hidden="true">R$</span>
                            <input
                              className={precosVariacao[i] === null ? "cl-entrada cl-entrada-excedida" : "cl-entrada"}
                              inputMode="decimal"
                              autoComplete="off"
                              aria-label={`Preço da variação ${v.resumo}`}
                              value={precosVariacaoTexto[v.index] ?? ""}
                              onChange={(e) => {
                                setPrecosVariacaoTexto((atual) => ({ ...atual, [v.index]: e.target.value }));
                                setConfirmando(false);
                              }}
                            />
                          </div>
                          <span className="cl-dica">
                            Original: {formatCurrency(v.preco)}
                            {diferencaDoOriginal(precosVariacao[i], v.preco) && (
                              <>
                                {" · "}
                                <b>{diferencaDoOriginal(precosVariacao[i], v.preco)}</b>
                              </>
                            )}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {preview.familia && preview.variacoes.length > 1 && (
                  <button type="button" className="cl-link cl-link-solto" onClick={alternarPrecoPorVariacao}>
                    {usaPrecoPorVariacao
                      ? "Usar um preço só pra todas as variações"
                      : "Definir um preço diferente por variação"}
                  </button>
                )}

                {precoLonge && (
                  <p className="cl-dica cl-dica-alerta">
                    O preço está bem diferente do original (menos da metade ou mais que o dobro). Confira antes de
                    publicar.
                  </p>
                )}
              </>
            )}
          </Secao>

          <Secao numero={4} titulo="Fotos" feito={Boolean(preview) && !fotosFaltando && enviosDeFoto === 0}>
            {!preview ? (
              <p className="cl-dica">As fotos aparecem aqui assim que o anúncio for encontrado.</p>
            ) : (
              <>
                <p className="cl-dica">
                  O clone sai com estas fotos. Tire as que não quiser, mude a ordem (a primeira é a capa) e adicione
                  fotos do seu computador — JPG, PNG ou WEBP, até 10 MB cada.
                  {vincularCatalogo && " Com o catálogo ligado, quem compra vê as fotos do catálogo do Mercado Livre."}
                </p>

                {!usaFotosPorVariacao ? (
                  <FotosDoClone
                    titulo={
                      variasVariacoes
                        ? `Fotos do clone (valem pras ${preview.variacoes.length} variações)`
                        : "Fotos do clone"
                    }
                    fotos={fotosGerais}
                    originais={preview.fotos}
                    lojaDestinoId={lojaDestinoId}
                    onMudar={mudarFotosGerais}
                    onEnviando={contarEnviosDeFoto}
                  />
                ) : (
                  <div className="cl-fotos-variacoes">
                    {preview.variacoes.map((v) => {
                      const lista = fotosVariacao[v.index] ?? [];
                      const aberta = variacaoAberta === v.index;
                      const alterada = !mesmasFotos(lista, v.fotos);
                      return (
                        <div key={v.index} className="cl-fotos-variacao">
                          <button
                            type="button"
                            className="cl-fotos-variacao-topo"
                            aria-expanded={aberta}
                            onClick={() => setVariacaoAberta(aberta ? null : v.index)}
                          >
                            <span className="cl-fotos-variacao-capa">
                              {lista[0] && <img src={lista[0]} alt="" loading="lazy" />}
                            </span>
                            <span className="cl-fotos-variacao-nome">
                              <b>{v.resumo}</b>
                              <span>
                                {lista.length === 0 ? "Sem foto" : lista.length === 1 ? "1 foto" : `${lista.length} fotos`}
                                {alterada && " · alterada"}
                              </span>
                            </span>
                            <span className="cl-link">{aberta ? "Fechar" : "Alterar fotos"}</span>
                          </button>
                          <div className="cl-fotos-variacao-corpo" hidden={!aberta}>
                            <FotosDoClone
                              titulo="Fotos desta variação"
                              fotos={lista}
                              originais={v.fotos}
                              lojaDestinoId={lojaDestinoId}
                              onMudar={(atualizar) => mudarFotosDaVariacao(v.index, atualizar)}
                              onEnviando={contarEnviosDeFoto}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                {variasVariacoes && (
                  <button
                    type="button"
                    className="cl-link cl-link-solto"
                    onClick={() => {
                      setFotosPorVariacao((atual) => !atual);
                      setConfirmando(false);
                    }}
                  >
                    {usaFotosPorVariacao
                      ? "Usar as mesmas fotos em todas as variações"
                      : "Escolher fotos diferentes por variação"}
                  </button>
                )}

                {fotosPassamDoLimite && (
                  <p className="cl-dica cl-dica-alerta">
                    Somando as variações são {fotosDiferentesNoTotal} fotos diferentes. Se o Mercado Livre publicar
                    este anúncio com as variações dentro dele, só cabem 12 no total e as últimas ficam de fora.
                  </p>
                )}
              </>
            )}
          </Secao>

          <Secao numero={5} titulo="Títulos" feito={Boolean(preview) && todosOsTitulosPreenchidos && titulosLongos === 0}>
            {!preview ? (
              <p className="cl-dica">Os campos de título aparecem aqui assim que o anúncio for encontrado.</p>
            ) : (
              <>
                <p className="cl-dica">
                  {vincularCatalogo
                    ? "Com o catálogo ligado, o título que vale é o do catálogo do Mercado Livre."
                    : "Inclua marca, modelo ou tipo do produto. Títulos muito curtos são rejeitados pelo Mercado Livre."}
                </p>
                {titulosClones.map((titulo, index) => {
                  const excedeu = titulo.length > LIMITE_TITULO;
                  const mudou = titulo !== preview.tituloOriginal;
                  return (
                    <div className="cl-campo" key={index}>
                      <div className="cl-titulo-rotulo">
                        <label htmlFor={`cl-titulo-${index}`}>
                          {titulosClones.length > 1 ? `Clone ${index + 1} de ${titulosClones.length}` : "Título do clone"}
                        </label>
                        {mudou && (
                          <button
                            type="button"
                            className="cl-link"
                            onClick={() => atualizarTitulo(index, preview.tituloOriginal)}
                          >
                            Voltar ao original
                          </button>
                        )}
                      </div>
                      <input
                        id={`cl-titulo-${index}`}
                        className={excedeu ? "cl-entrada cl-entrada-excedida" : "cl-entrada"}
                        value={titulo}
                        onChange={(e) => atualizarTitulo(index, e.target.value)}
                      />
                      <div className="cl-medidor">
                        <div className="cl-medidor-trilho">
                          <i
                            className={excedeu ? "cl-medidor-excedido" : undefined}
                            style={{ width: `${Math.min((titulo.length / LIMITE_TITULO) * 100, 100)}%` }}
                          />
                        </div>
                        <span className={excedeu ? "cl-contador cl-contador-excedido" : "cl-contador"}>
                          {titulo.length}/{LIMITE_TITULO}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </>
            )}
          </Secao>

          <Secao numero={6} titulo="Publicar" feito={false}>
            <dl className="cl-ficha cl-ficha-grade">
              <div>
                <dt>Loja de destino</dt>
                <dd>{lojaDestino ? lojaDestino.nome.toUpperCase() : "—"}</dd>
              </div>
              <div>
                <dt>Tipo</dt>
                <dd>{tipoLabel}</dd>
              </div>
              <div>
                <dt>Preço</dt>
                <dd>{resumoPreco}</dd>
              </div>
              <div>
                <dt>Clones</dt>
                <dd>{quantidadeClones}</dd>
              </div>
              <div>
                <dt>Fotos</dt>
                <dd>{!preview ? "—" : fotosMudaram ? "Alteradas" : "Do original"}</dd>
              </div>
              <div>
                <dt>Extras</dt>
                <dd>
                  {[ativarFlex ? "Flex" : null, vincularCatalogo ? "Catálogo" : null].filter(Boolean).join(" · ") ||
                    "Nenhum"}
                </dd>
              </div>
            </dl>

            {preview && preview.numVariacoes > 0 && (
              <p className="cl-dica">
                As variações serão recriadas com o estoque do original.{" "}
                {usaFotosPorVariacao
                  ? "Cada variação sai com as fotos da lista dela."
                  : variasVariacoes
                    ? "Todas saem com as mesmas fotos."
                    : ""}
              </p>
            )}

            {pendencias.length > 0 && (
              <ul className="cl-pendencias">
                {pendencias.map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </ul>
            )}
            {titulosLongos > 0 && (
              <p className="cl-dica cl-dica-alerta">
                {titulosLongos === 1 ? "1 título passou" : `${titulosLongos} títulos passaram`} de {LIMITE_TITULO}{" "}
                caracteres — o que passar disso pode ser cortado ou recusado pelo Mercado Livre.
              </p>
            )}

            {!confirmando ? (
              <button
                type="button"
                className="cl-botao cl-botao-primario cl-botao-grande"
                disabled={!prontoPraPublicar || publicando}
                onClick={() => setConfirmando(true)}
              >
                {rotuloPublicar}
              </button>
            ) : (
              <div className="cl-confirmar">
                <p>
                  {titulosClones.length > 1 ? "Os anúncios serão publicados" : "O anúncio será publicado"} <b>ATIVO
                  {titulosClones.length > 1 ? "S" : ""}</b> na loja <b>{lojaDestino?.nome.toUpperCase()}</b>
                  {usaPrecoPorVariacao ? (
                    ", com o preço de cada variação que você definiu,"
                  ) : (
                    <>
                      {" "}
                      por <b>{precoUnico !== null ? formatCurrency(precoUnico) : "—"}</b>
                      {precoMudou ? ` (o original está por ${formatCurrency(preview?.preco ?? 0)})` : ""}
                    </>
                  )}{" "}
                  em poucos segundos.
                  {fotosMudaram && " As fotos serão as que você escolheu, não as do original."}
                </p>
                <div className="cl-confirmar-acoes">
                  <button
                    type="button"
                    className="cl-botao cl-botao-primario"
                    disabled={publicando}
                    onClick={handlePublicar}
                  >
                    {publicando ? "Publicando…" : "Confirmar e publicar"}
                  </button>
                  <button type="button" className="cl-botao" disabled={publicando} onClick={() => setConfirmando(false)}>
                    Cancelar
                  </button>
                </div>
                {publicando && (
                  <>
                    <div className="cl-progresso" role="status" aria-label="Publicando" />
                    <span className="cl-dica">Anúncio com muitas variações pode levar alguns minutos.</span>
                  </>
                )}
              </div>
            )}
          </Secao>
        </div>

        <aside className="cl-lateral">
          <section className="cl-cartao cl-previa">
            <h2>Anúncio original</h2>

            {!preview && !loadingPreview && (
              <div className="cl-previa-vazia">
                <span aria-hidden="true">🔗</span>
                <p>Cole o link e escolha a loja de destino pra ver o anúncio aqui.</p>
              </div>
            )}

            {loadingPreview && (
              <div className="cl-previa-carregando" role="status">
                <div className="cl-esqueleto cl-esqueleto-foto" />
                <div className="cl-esqueleto" />
                <div className="cl-esqueleto cl-esqueleto-curto" />
                <span>Buscando anúncio…</span>
              </div>
            )}

            {preview && !loadingPreview && (
              <>
                {fotoPrincipal && (
                  <div className="cl-foto-principal">
                    <img src={fotoPrincipal} alt="" />
                  </div>
                )}
                {preview.fotos.length > 1 && (
                  <div className="cl-miniaturas">
                    {preview.fotos.slice(0, 8).map((src, i) => (
                      <button
                        key={src}
                        type="button"
                        className={i === fotoAtiva ? "cl-miniatura cl-miniatura-ativa" : "cl-miniatura"}
                        onClick={() => setFotoAtiva(i)}
                        aria-label={`Ver foto ${i + 1}`}
                      >
                        <img src={src} alt="" loading="lazy" />
                      </button>
                    ))}
                    {preview.fotos.length > 8 && <span className="cl-mais">+{preview.fotos.length - 8}</span>}
                  </div>
                )}
                {fotosMudaram && <p className="cl-dica">O clone vai sair com as fotos que você escolheu, não com estas.</p>}

                <h3>{preview.tituloOriginal}</h3>
                <div className="cl-preco-linha">
                  <strong className="cl-preco">{formatCurrency(preview.preco)}</strong>
                  {preview.precoCheio !== null && <s>{formatCurrency(preview.precoCheio)}</s>}
                </div>

                <div className="cl-etiquetas">
                  <span>{CONDICAO_LABEL[preview.condicao] ?? preview.condicao}</span>
                  <span>{preview.quantidadeDisponivel} un. em estoque</span>
                  <span>{preview.frete.freteGratis ? "Frete grátis" : "Frete pago pelo comprador"}</span>
                  {preview.frete.retiradaLocal && <span>Retirada local</span>}
                  {preview.numVariacoes > 0 && <span>{preview.numVariacoes} variações</span>}
                  {preview.catalogProductId && <span>Catálogo</span>}
                  {preview.precoCheio !== null && <span>Em promoção</span>}
                </div>

                <dl className="cl-ficha">
                  <div>
                    <dt>Categoria</dt>
                    <dd>{preview.categoriaNome}</dd>
                  </div>
                  <div>
                    <dt>Código</dt>
                    <dd className="cl-mono">{preview.itemOriginalId}</dd>
                  </div>
                </dl>

                {preview.numVariacoes > 0 && (
                  <div className="cl-variacoes">
                    {preview.variacoes.slice(0, 10).map((v) => (
                      <span key={v.index}>{v.resumo}</span>
                    ))}
                    {preview.variacoes.length > 10 && <span>+{preview.variacoes.length - 10}</span>}
                  </div>
                )}

                <a className="cl-link" href={preview.linkOriginal} target="_blank" rel="noreferrer">
                  Abrir anúncio original no Mercado Livre ↗
                </a>
              </>
            )}
          </section>

        </aside>
      </div>
    </div>
  );
}
