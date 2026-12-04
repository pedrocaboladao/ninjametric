import { useEffect, useRef, useState } from "react";
import type { Loja, PreviewAnuncio, ResultadoClone } from "../types/clonarAnuncio";
import { TIPOS_ANUNCIO } from "../types/clonarAnuncio";
import { fetchLojas, buscarPreview, publicarClone } from "../api/clonarAnuncio";
import { formatCurrency } from "../utils/format";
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

function textoParaLista(texto: string): string[] {
  return texto
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);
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
  const [usarImagensPersonalizadas, setUsarImagensPersonalizadas] = useState(false);
  const [imagensTexto, setImagensTexto] = useState("");
  const [imagensPorVariacaoTexto, setImagensPorVariacaoTexto] = useState<Record<number, string>>({});

  const [titulosClones, setTitulosClones] = useState<string[]>([]);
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
    setUsarImagensPersonalizadas(false);
    setImagensTexto("");
    setImagensPorVariacaoTexto({});
    setTitulosClones([]);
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
      const temFotosPorVariacao = usarImagensPersonalizadas && preview.numVariacoes > 0;
      const imagensPorVariacao = temFotosPorVariacao
        ? Object.fromEntries(
            Object.entries(imagensPorVariacaoTexto)
              .map(([idx, texto]) => [Number(idx), textoParaLista(texto)])
              .filter(([, lista]) => (lista as string[]).length > 0)
          )
        : undefined;

      const imagensPersonalizadas =
        usarImagensPersonalizadas && preview.numVariacoes === 0 ? textoParaLista(imagensTexto) : undefined;

      const resultado = await publicarClone({
        url: url.trim(),
        lojaDestinoId: Number(lojaDestinoId),
        titulos: titulosClones,
        listingType,
        ativarFlex,
        imagensPersonalizadas,
        imagensPorVariacao,
        vincularCatalogo,
      });
      setResultados(resultado);
    } catch (err) {
      setErro(err instanceof Error ? err.message : "Erro ao publicar anúncio.");
    } finally {
      setPublicando(false);
      setConfirmando(false);
    }
  }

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
  const prontoPraPublicar = Boolean(preview) && lojaDestinoId !== "" && todosOsTitulosPreenchidos;

  const fotoPrincipal = preview ? (preview.fotos[fotoAtiva] ?? preview.fotos[0]) : undefined;
  const rotuloPublicar = `Clonar ${titulosClones.length > 1 ? `${titulosClones.length} anúncios` : "anúncio"}`;

  return (
    <div className="cl" ref={topoRef}>
      <header className="cl-topo">
        <span className="cl-eyebrow">Criação</span>
        <h1>Clonar anúncio</h1>
        <p className="cl-sub">
          Cole o link de um anúncio do Mercado Livre e clone-o para a loja de destino com fotos, atributos e preço
          originais.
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
              <Interruptor
                ligado={usarImagensPersonalizadas}
                onMudar={setUsarImagensPersonalizadas}
                titulo="Usar imagens personalizadas"
                descricao="Clona toda a estrutura do anúncio (título, atributos, variações, preço, frete, descrição), mas troca as fotos pelas que você informar — 1 conjunto por variação."
              />
            </div>

            {usarImagensPersonalizadas && (!preview || preview.numVariacoes === 0) && (
              <div className="cl-campo">
                <label htmlFor="cl-imagens">URLs das imagens (uma por linha)</label>
                <textarea
                  id="cl-imagens"
                  className="cl-entrada cl-texto-longo"
                  rows={3}
                  value={imagensTexto}
                  onChange={(e) => setImagensTexto(e.target.value)}
                  placeholder={"https://...\nhttps://..."}
                />
              </div>
            )}

            {usarImagensPersonalizadas && preview && preview.numVariacoes > 0 && (
              <div className="cl-campo">
                <label>Fotos por variação (uma URL por linha, em cada campo)</label>
                <div className="cl-variacoes-fotos">
                  {preview.variacoes.map((v) => (
                    <div key={v.index}>
                      <span>{v.resumo}</span>
                      <textarea
                        className="cl-entrada cl-texto-longo"
                        rows={2}
                        aria-label={`Fotos da variação ${v.resumo}`}
                        placeholder={"https://...\nhttps://..."}
                        value={imagensPorVariacaoTexto[v.index] ?? ""}
                        onChange={(e) =>
                          setImagensPorVariacaoTexto((atual) => ({ ...atual, [v.index]: e.target.value }))
                        }
                      />
                    </div>
                  ))}
                </div>
                <span className="cl-dica">Variação deixada em branco usa as fotos originais.</span>
              </div>
            )}
          </Secao>

          <Secao numero={3} titulo="Títulos" feito={Boolean(preview) && todosOsTitulosPreenchidos && titulosLongos === 0}>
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

          <Secao numero={4} titulo="Publicar" feito={false}>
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
                <dt>Clones</dt>
                <dd>{quantidadeClones}</dd>
              </div>
              <div>
                <dt>Extras</dt>
                <dd>
                  {[
                    ativarFlex ? "Flex" : null,
                    vincularCatalogo ? "Catálogo" : null,
                    usarImagensPersonalizadas ? "Fotos próprias" : null,
                  ]
                    .filter(Boolean)
                    .join(" · ") || "Nenhum"}
                </dd>
              </div>
            </dl>

            {preview && preview.numVariacoes > 0 && (
              <p className="cl-dica">
                {usarImagensPersonalizadas
                  ? "Cada variação vai usar as fotos que você definiu (ou as originais, nas que ficaram em branco)."
                  : "As variações serão recriadas com preço e estoque, usando as fotos gerais do anúncio original."}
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
                  {titulosClones.length > 1 ? "S" : ""}</b> na loja <b>{lojaDestino?.nome.toUpperCase()}</b> em poucos
                  segundos.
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
                {usarImagensPersonalizadas && (
                  <p className="cl-dica">As fotos do clone serão as que você informar, não estas.</p>
                )}

                <h3>{preview.tituloOriginal}</h3>
                <strong className="cl-preco">{formatCurrency(preview.preco)}</strong>

                <div className="cl-etiquetas">
                  <span>{CONDICAO_LABEL[preview.condicao] ?? preview.condicao}</span>
                  <span>{preview.quantidadeDisponivel} un. em estoque</span>
                  <span>{preview.frete.freteGratis ? "Frete grátis" : "Frete pago pelo comprador"}</span>
                  {preview.frete.retiradaLocal && <span>Retirada local</span>}
                  {preview.numVariacoes > 0 && <span>{preview.numVariacoes} variações</span>}
                  {preview.catalogProductId && <span>Catálogo</span>}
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
