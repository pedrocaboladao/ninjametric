import { useEffect, useMemo, useState } from "react";
import {
  lerTextos,
  gravarTextos,
  type CampoDaFicha,
  type CampoEditado,
  type HistoricoDeTextos,
  type PedidoDeTextos,
  type ResultadoDaCor,
  type TextosDoAnuncio,
} from "../api/editarAnuncioTextos";

// Abas Título, Descrição e Ficha técnica da tela Editar anúncio.
//
// As três dividem uma leitura só do anúncio (um pedido ao abrir), por isso
// moram num componente único e a aba chega por propriedade. Nada é gravado sem
// passar pela caixa de confirmação, que diz em quantos anúncios a troca vai.

interface Props {
  lojaId: number;
  itemId: string;
  aba: CampoEditado;
  // Texto antigo escolhido no histórico ("Usar o de antes"): entra no editor
  // depois que o anúncio carrega, e a gravação segue o caminho normal.
  preencher: HistoricoDeTextos | null;
  aoUsarPreenchimento: () => void;
  aoGravar: () => void;
}

const STATUS: Record<string, string> = {
  active: "ativo",
  paused: "pausado",
  closed: "encerrado",
  under_review: "em revisão",
  inactive: "inativo",
};

function nomeDoStatus(status: string | null): string {
  return status ? STATUS[status] ?? status : "—";
}

function plural(n: number, um: string, varios: string): string {
  return `${n} ${n === 1 ? um : varios}`;
}

export function EditarAnuncioTextos({ lojaId, itemId, aba, preencher, aoUsarPreenchimento, aoGravar }: Props) {
  const [textos, setTextos] = useState<TextosDoAnuncio | null>(null);
  const [erroAoLer, setErroAoLer] = useState<string | null>(null);
  const [titulo, setTitulo] = useState("");
  const [descricao, setDescricao] = useState("");
  const [ficha, setFicha] = useState<Record<string, string>>({});
  const [descricaoNasCores, setDescricaoNasCores] = useState(false);
  const [fichaNasCores, setFichaNasCores] = useState(false);
  const [confirmando, setConfirmando] = useState(false);
  const [gravando, setGravando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [resultados, setResultados] = useState<ResultadoDaCor[] | null>(null);

  function abrir(t: TextosDoAnuncio) {
    setTextos(t);
    setTitulo(t.titulo);
    setDescricao(t.descricao);
    setFicha({});
    setConfirmando(false);
  }

  useEffect(() => {
    let vale = true;
    lerTextos(lojaId, itemId)
      .then((t) => {
        if (vale) abrir(t);
      })
      .catch((err) => {
        if (vale) setErroAoLer(err instanceof Error ? err.message : "Falha ao ler o anúncio.");
      });
    return () => {
      vale = false;
    };
  }, [lojaId, itemId]);

  // Texto de antes vindo do histórico: só entra quando o anúncio certo já abriu.
  useEffect(() => {
    if (!preencher || !textos || preencher.itemId !== textos.itemId || preencher.lojaId !== textos.lojaId) return;
    if (preencher.campo === "titulo") setTitulo(preencher.antes.texto ?? textos.titulo);
    if (preencher.campo === "descricao") setDescricao(preencher.antes.texto ?? textos.descricao);
    if (preencher.campo === "ficha") {
      const editaveis = new Set(textos.ficha.map((c) => c.id));
      const antigos: Record<string, string> = {};
      for (const c of preencher.antes.campos ?? []) {
        if (c.valor && editaveis.has(c.id)) antigos[c.id] = c.valor;
      }
      setFicha(antigos);
    }
    setConfirmando(false);
    setResultados(null);
    aoUsarPreenchimento();
  }, [preencher, textos, aoUsarPreenchimento]);

  // Trocar de aba fecha a confirmação que estava aberta na outra.
  useEffect(() => {
    setConfirmando(false);
    setErro(null);
  }, [aba]);

  const outrasCores = textos ? textos.familia.length - 1 : 0;
  const naFamilia = Boolean(textos?.emFamilia) && outrasCores > 0;

  const mudancasDaFicha = useMemo(() => {
    if (!textos) return [];
    return textos.ficha
      .map((c) => ({ campo: c, novo: (ficha[c.id] ?? "").trim() }))
      .filter((m) => m.novo && m.novo !== (m.campo.valor ?? ""));
  }, [textos, ficha]);

  if (erroAoLer) {
    return (
      <div className="rp-faixa rp-faixa-erro" role="alert">
        {erroAoLer}
      </div>
    );
  }
  if (!textos) return <div className="rp-vazio">Lendo título, descrição e ficha no Mercado Livre…</div>;

  const tituloLimpo = titulo.replace(/\s+/g, " ").trim();
  const descricaoLimpa = descricao.replace(/\r\n?/g, "\n").trim();
  const mudouTitulo = tituloLimpo !== textos.titulo;
  const mudouDescricao = descricaoLimpa !== textos.descricao;
  const fichaMexeNaFamilia = naFamilia && mudancasDaFicha.some((m) => m.campo.papel === "define_familia");
  const fichaTemGeral = mudancasDaFicha.some((m) => m.campo.papel === "geral");

  // Em quantos anúncios a gravação da aba aberta vai mexer.
  const anunciosAfetados =
    aba === "titulo"
      ? naFamilia
        ? textos.familia.length
        : 1
      : aba === "descricao"
        ? naFamilia && descricaoNasCores
          ? textos.familia.length
          : 1
        : fichaMexeNaFamilia || (naFamilia && fichaNasCores && fichaTemGeral)
          ? textos.familia.length
          : 1;

  const podeGravar =
    aba === "titulo"
      ? mudouTitulo && tituloLimpo.length > 0 && tituloLimpo.length <= textos.limiteTitulo && !textos.catalogo
      : aba === "descricao"
        ? (mudouDescricao || (naFamilia && descricaoNasCores)) && descricaoLimpa.length > 0 && descricaoLimpa.length <= textos.limiteDescricao
        : mudancasDaFicha.length > 0;

  async function gravar() {
    if (!textos || !podeGravar) return;
    const pedido: PedidoDeTextos = { lojaId: textos.lojaId, itemId: textos.itemId, campo: aba };
    if (aba === "titulo") {
      pedido.titulo = tituloLimpo;
      pedido.base = { titulo: textos.titulo };
    } else if (aba === "descricao") {
      pedido.descricao = descricaoLimpa;
      pedido.base = { descricao: textos.descricao };
      pedido.todasAsCores = descricaoNasCores;
    } else {
      pedido.ficha = mudancasDaFicha.map((m) => ({ id: m.campo.id, valor: m.novo }));
      pedido.base = { ficha: Object.fromEntries(mudancasDaFicha.map((m) => [m.campo.id, m.campo.valor])) };
      pedido.todasAsCores = fichaNasCores;
    }
    setGravando(true);
    setErro(null);
    setResultados(null);
    try {
      const resposta = await gravarTextos(pedido);
      setResultados(resposta.resultados);
      // Só limpa o que foi digitado se a cor aberta entrou. Se ela foi
      // recusada, o texto fica na tela pra pessoa corrigir e tentar de novo.
      if (resposta.resultados[0]?.ok) abrir(resposta.anuncio);
      else setTextos(resposta.anuncio);
      aoGravar();
    } catch (err) {
      setErro(err instanceof Error ? err.message : "Falha ao alterar o anúncio.");
    } finally {
      setGravando(false);
      setConfirmando(false);
    }
  }

  function campoDeEntrada(c: CampoDaFicha) {
    const valor = ficha[c.id] ?? "";
    const mudar = (v: string) => {
      setFicha((f) => ({ ...f, [c.id]: v }));
      setConfirmando(false);
    };
    const rotulo = `Valor novo — ${c.nome}`;
    if ((c.tipo === "lista" || c.tipo === "sim_nao") && !c.variosValores) {
      return (
        <select className="ea-entrada" value={valor} onChange={(e) => mudar(e.target.value)} aria-label={rotulo}>
          <option value="">Não mudar</option>
          {c.opcoes.map((o) => (
            <option key={o} value={o}>
              {o}
            </option>
          ))}
        </select>
      );
    }
    const dica = c.variosValores
      ? "Vários valores, separados por vírgula"
      : c.tipo === "numero_unidade"
        ? `Número e unidade${c.unidades.length > 0 ? ` (${c.unidades.slice(0, 4).join(", ")})` : ""}`
        : c.tipo === "numero"
          ? "Número"
          : "Valor novo";
    const lista = c.opcoes.length > 0 ? `ea-opcoes-${c.id}` : undefined;
    return (
      <>
        <input
          type="text"
          className="ea-entrada"
          placeholder={dica}
          value={valor}
          maxLength={255}
          list={lista}
          onChange={(e) => mudar(e.target.value)}
          aria-label={rotulo}
        />
        {lista && (
          <datalist id={lista}>
            {c.opcoes.map((o) => (
              <option key={o} value={o} />
            ))}
          </datalist>
        )}
      </>
    );
  }

  function linhasDaFicha(campos: CampoDaFicha[]) {
    return campos.map((c) => (
      <div className="ea-linha" key={c.id}>
        <div>
          <strong>{c.nome}</strong>
          {c.obrigatorio && <small className="ea-selo">obrigatório</small>}
        </div>
        <div className="ea-sku">{c.valor ?? <span className="rp-mudo">(vazio)</span>}</div>
        <div>{campoDeEntrada(c)}</div>
      </div>
    ));
  }

  const grupos = naFamilia
    ? [
        {
          titulo: "Definem a família",
          explicacao: `São esses campos, iguais em todas as cores, que mantêm a família junta. Por isso a troca vai sempre nas ${textos.familia.length} cores.`,
          campos: textos.ficha.filter((c) => c.papel === "define_familia"),
        },
        {
          titulo: "Só desta cor",
          explicacao: "É o que diferencia esta cor das outras. Muda só neste anúncio e nunca é copiado para as outras cores.",
          campos: textos.ficha.filter((c) => c.papel === "identifica_cor" || c.papel === "da_cor"),
        },
        {
          titulo: "Gerais",
          explicacao: "Mudam só neste anúncio, a não ser que você marque a opção de copiar para as outras cores.",
          campos: textos.ficha.filter((c) => c.papel === "geral"),
        },
      ].filter((g) => g.campos.length > 0)
    : [{ titulo: "", explicacao: "", campos: textos.ficha }];

  // "Conferido" = o Mercado Livre aceitou e a releitura mostrou o valor novo (ou
  // o anúncio já estava com ele). Aceito com aviso não conta como alterado.
  const conferidos = resultados?.filter((r) => r.ok && !r.aviso).length ?? 0;
  const comAviso = resultados?.filter((r) => r.ok && r.aviso) ?? [];
  const recusados = resultados?.filter((r) => !r.ok) ?? [];
  const comProblema = [...recusados, ...comAviso];

  return (
    <>
      {erro && (
        <div className="rp-faixa rp-faixa-erro" role="alert">
          {erro}
        </div>
      )}

      {resultados && (
        <div
          className={`rp-faixa ${
            comProblema.length === 0 ? "rp-faixa-ok" : recusados.length === resultados.length ? "rp-faixa-erro" : "rp-faixa-aviso"
          }`}
        >
          <div>
            <strong>
              {comProblema.length === 0
                ? `Alterado no Mercado Livre e conferido em ${plural(conferidos, "anúncio", "anúncios")}.`
                : recusados.length === resultados.length
                  ? "Nada foi alterado: o Mercado Livre recusou."
                  : `Conferido em ${conferidos} de ${plural(resultados.length, "anúncio", "anúncios")}.` +
                    (recusados.length > 0 ? ` ${plural(recusados.length, "recusado", "recusados")}.` : "") +
                    (comAviso.length > 0 ? ` ${comAviso.length} aceito(s), mas a conferência não bateu.` : "")}
            </strong>
            {comProblema.map((r) => (
              <div key={r.itemId} className="ea-sku">
                {r.itemId} ({r.cor}): {r.ok ? r.aviso : r.erro}
              </div>
            ))}
            {aba !== "descricao" && naFamilia && recusados.length > 0 && recusados.length < resultados.length && (
              <div>
                As cores recusadas podem ter saído da família. Grave de novo o mesmo valor: só quem faltou é alterado.
              </div>
            )}
          </div>
        </div>
      )}

      <div className="rp-cartao">
        <div className="ea-anuncio">
          {textos.foto && <img src={textos.foto} alt="" />}
          <div>
            <strong>{textos.tituloNoAr}</strong>
            <p className="rp-mudo">
              {textos.lojaNome} · {textos.itemId} · {nomeDoStatus(textos.status)}
              {textos.emFamilia && ` · família de ${plural(textos.familia.length, "cor", "cores")}`}
            </p>
          </div>
        </div>

        {aba === "titulo" && (
          <div className="ea-bloco">
            {textos.catalogo ? (
              <div className="rp-faixa rp-faixa-aviso">
                Esse anúncio é de catálogo: o título vem da página do produto no Mercado Livre e não pode ser trocado.
              </div>
            ) : (
              <>
                {textos.emFamilia ? (
                  <p className="rp-mudo">
                    Esse anúncio faz parte de uma família. O que se edita é o <b>nome da família</b>: o Mercado Livre monta o título de
                    cada cor juntando esse nome com a cor.{" "}
                    {naFamilia &&
                      `A troca vai nas ${textos.familia.length} cores de uma vez, porque trocar em uma só a tiraria da família.`}
                  </p>
                ) : (
                  textos.vendidos > 0 && (
                    <div className="rp-faixa rp-faixa-aviso">
                      Esse anúncio já vendeu {plural(textos.vendidos, "unidade", "unidades")}. O Mercado Livre pode recusar a troca de
                      título de anúncio que já vendeu; se recusar, nada muda.
                    </div>
                  )
                )}
                <label className="ea-rotulo" htmlFor="ea-titulo">
                  {textos.emFamilia ? "Nome da família" : "Título"}
                </label>
                <input
                  id="ea-titulo"
                  type="text"
                  className="ea-entrada ea-larga"
                  value={titulo}
                  onChange={(e) => {
                    setTitulo(e.target.value);
                    setConfirmando(false);
                  }}
                />
                <small className={tituloLimpo.length > textos.limiteTitulo ? "ea-passou" : undefined}>
                  {tituloLimpo.length} de {textos.limiteTitulo} caracteres
                </small>
              </>
            )}
          </div>
        )}

        {aba === "descricao" && (
          <div className="ea-bloco">
            <label className="ea-rotulo" htmlFor="ea-descricao">
              Descrição
            </label>
            <textarea
              id="ea-descricao"
              className="ea-entrada ea-larga ea-descricao"
              value={descricao}
              onChange={(e) => {
                setDescricao(e.target.value);
                setConfirmando(false);
              }}
            />
            <small className={descricaoLimpa.length > textos.limiteDescricao ? "ea-passou" : undefined}>
              {descricaoLimpa.length.toLocaleString("pt-BR")} de {textos.limiteDescricao.toLocaleString("pt-BR")} caracteres · texto
              simples, sem formatação
            </small>
            {naFamilia && (
              <label className="ea-opcao">
                <input
                  type="checkbox"
                  checked={descricaoNasCores}
                  onChange={(e) => {
                    setDescricaoNasCores(e.target.checked);
                    setConfirmando(false);
                  }}
                />
                Usar esta descrição também nas outras {plural(outrasCores, "cor", "cores")} da família
              </label>
            )}
          </div>
        )}

        {aba === "ficha" && (
          <div className="ea-bloco">
            {textos.ficha.length === 0 && <div className="rp-vazio">Esse anúncio não tem campo de ficha que possa ser alterado por aqui.</div>}
            {grupos.map((g) => (
              <div key={g.titulo || "ficha"}>
                {g.titulo && (
                  <div className="ea-grupo">
                    <strong>{g.titulo}</strong>
                    <small>{g.explicacao}</small>
                  </div>
                )}
                {linhasDaFicha(g.campos)}
              </div>
            ))}
            {naFamilia && (
              <label className="ea-opcao">
                <input
                  type="checkbox"
                  checked={fichaNasCores}
                  onChange={(e) => {
                    setFichaNasCores(e.target.checked);
                    setConfirmando(false);
                  }}
                />
                Copiar os campos gerais que eu mudar também para as outras {plural(outrasCores, "cor", "cores")}
              </label>
            )}
          </div>
        )}

        {confirmando ? (
          <div className="rp-faixa rp-faixa-aviso">
            <div>
              <strong>
                Confirma a troca em {plural(anunciosAfetados, "anúncio", "anúncios")}
                {anunciosAfetados === 1 ? ` (${textos.itemId})` : " da família"}?
              </strong>
              {aba === "titulo" && (
                <div className="ea-sku">
                  {textos.titulo} → <b>{tituloLimpo}</b>
                </div>
              )}
              {aba === "descricao" && (
                <div>
                  Descrição de {textos.descricao.length.toLocaleString("pt-BR")} caracteres trocada por uma de{" "}
                  {descricaoLimpa.length.toLocaleString("pt-BR")}.
                </div>
              )}
              {aba === "ficha" &&
                mudancasDaFicha.map((m) => (
                  <div key={m.campo.id} className="ea-sku">
                    {m.campo.nome}: {m.campo.valor ?? "(vazio)"} → <b>{m.novo}</b>
                    {naFamilia &&
                      (m.campo.papel === "define_familia" || (m.campo.papel === "geral" && fichaNasCores)
                        ? ` — nas ${textos.familia.length} cores`
                        : " — só neste anúncio")}
                  </div>
                ))}
              <div className="ea-acoes">
                <button type="button" className="rp-botao rp-botao-primario" onClick={gravar} disabled={gravando}>
                  {gravando ? "Gravando…" : "Sim, trocar agora"}
                </button>
                <button type="button" className="rp-botao" onClick={() => setConfirmando(false)} disabled={gravando}>
                  Cancelar
                </button>
              </div>
            </div>
          </div>
        ) : (
          <div className="ea-acoes">
            <button
              type="button"
              className="rp-botao rp-botao-primario"
              onClick={() => {
                setResultados(null);
                setConfirmando(true);
              }}
              disabled={!podeGravar || gravando}
            >
              {aba === "titulo" ? "Alterar título" : aba === "descricao" ? "Alterar descrição" : "Alterar ficha"}
            </button>
            {(mudouTitulo || mudouDescricao || mudancasDaFicha.length > 0) && (
              <button type="button" className="rp-botao" onClick={() => abrir(textos)} disabled={gravando}>
                Desfazer o que digitei
              </button>
            )}
          </div>
        )}
      </div>
    </>
  );
}
