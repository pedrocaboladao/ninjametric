import { useEffect, useRef, useState, type FormEvent } from "react";
import { fetchLojas, type Loja } from "../api/lojas";
import {
  buscarFotos,
  alterarFotos,
  enviarFotoDoAnuncio,
  fetchHistoricoFotos,
  type AnuncioComFotos,
  type EstadoDasFotos,
  type HistoricoFotos,
} from "../api/editorFotos";
import { FotosDoClone } from "./FotosDoClone";
import { MAX_FOTOS, mesmasFotos } from "../utils/fotosDoClone";
import "./Repricing.css";
import "./ClonarAnuncio.css";
import "./EditarAnuncio.css";
import "./EditorFotos.css";

const moeda = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });

const NOME_DO_STATUS: Record<string, string> = {
  active: "ativo",
  paused: "pausado",
  closed: "encerrado",
  under_review: "em revisão",
  inactive: "inativo",
};

// Como as fotos estão arrumadas na tela. A tela trabalha com o endereço de
// cada foto (é o que o editor mostra); o id vai junto num mapa à parte.
interface Arrumacao {
  // uma lista pra cada variação (true) ou uma lista só pro anúncio (false)
  porVariacao: boolean;
  gerais: string[];
  variacoes: Record<number, string[]>;
}

function listasIguais(listas: string[][]): boolean {
  return listas.every((l) => mesmasFotos(l, listas[0] ?? []));
}

// Monta a arrumação a partir das fotos de um anúncio (as atuais, ou as "de
// antes" guardadas no histórico).
function arrumar(estado: EstadoDasFotos, idsDasVariacoes: number[]): Arrumacao {
  const urlDe = new Map(estado.fotos.map((f) => [f.id, f.url]));
  const todas = estado.fotos.map((f) => f.url);
  const variacoes: Record<number, string[]> = {};
  for (const id of idsDasVariacoes) {
    const guardada = estado.variacoes.find((v) => v.id === id);
    const lista = (guardada?.fotos ?? []).map((fotoId) => urlDe.get(fotoId)).filter((u): u is string => Boolean(u));
    variacoes[id] = lista.length > 0 ? lista : todas;
  }
  const listas = idsDasVariacoes.map((id) => variacoes[id]);
  const porVariacao = idsDasVariacoes.length > 1 && !listasIguais(listas);
  return { porVariacao, gerais: idsDasVariacoes.length > 0 && !porVariacao ? listas[0] : todas, variacoes };
}

function Miniaturas({ estado }: { estado: EstadoDasFotos }) {
  const mostradas = estado.fotos.slice(0, 6);
  return (
    <div className="ef-miniaturas">
      {mostradas.map((f) => (
        <img key={f.id} src={f.url} alt="" loading="lazy" />
      ))}
      {estado.fotos.length > mostradas.length && <small>+{estado.fotos.length - mostradas.length}</small>}
    </div>
  );
}

export function EditorFotos() {
  const [lojas, setLojas] = useState<Loja[]>([]);
  const [lojaId, setLojaId] = useState<number | "">("");
  const [codigo, setCodigo] = useState("");
  const [anuncio, setAnuncio] = useState<AnuncioComFotos | null>(null);
  const [original, setOriginal] = useState<Arrumacao | null>(null);
  const [atual, setAtual] = useState<Arrumacao | null>(null);
  const [variacaoAberta, setVariacaoAberta] = useState<number | null>(null);
  const [envios, setEnvios] = useState(0);
  const [confirmando, setConfirmando] = useState(false);
  const [ocupado, setOcupado] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [historico, setHistorico] = useState<HistoricoFotos[]>([]);
  // endereço -> id da foto no Mercado Livre (as do anúncio, as enviadas agora
  // e as trazidas do histórico)
  const idPorUrl = useRef<Record<string, string>>({});
  // Conta as buscas: o editor de fotos é recriado a cada anúncio carregado,
  // pra um envio que termina atrasado não cair no anúncio seguinte.
  const [carga, setCarga] = useState(0);

  function recarregarHistorico() {
    fetchHistoricoFotos()
      .then(setHistorico)
      .catch(() => undefined);
  }

  useEffect(() => {
    fetchLojas()
      .then(setLojas)
      .catch(() => setErro("Não consegui carregar as lojas."));
    recarregarHistorico();
  }, []);

  function guardarIds(fotos: { id: string; url: string }[]) {
    for (const f of fotos) idPorUrl.current[f.url] = f.id;
  }

  // Põe um anúncio na tela. "arrumacao" vem preenchida quando a pessoa pediu
  // as fotos de antes, do histórico.
  function carregar(dados: AnuncioComFotos, arrumacao?: Arrumacao) {
    idPorUrl.current = {};
    guardarIds(dados.fotos);
    const doAnuncio = arrumar(
      dados,
      dados.variacoes.map((v) => v.id)
    );
    setAnuncio(dados);
    setOriginal(doAnuncio);
    setAtual(arrumacao ?? doAnuncio);
    setVariacaoAberta(null);
    setEnvios(0);
    setConfirmando(false);
    setCarga((n) => n + 1);
  }

  function limpar() {
    setAnuncio(null);
    setOriginal(null);
    setAtual(null);
    setConfirmando(false);
  }

  async function buscar(e: FormEvent) {
    e.preventDefault();
    if (lojaId === "" || !codigo.trim()) return;
    setOcupado(true);
    setErro(null);
    setAviso(null);
    limpar();
    try {
      carregar(await buscarFotos(lojaId, codigo));
    } catch (err) {
      setErro(err instanceof Error ? err.message : "Falha ao buscar o anúncio.");
    } finally {
      setOcupado(false);
    }
  }

  async function usarFotosDeAntes(h: HistoricoFotos) {
    setOcupado(true);
    setErro(null);
    setAviso(null);
    limpar();
    setLojaId(h.lojaId);
    setCodigo(h.itemId);
    try {
      const dados = await buscarFotos(h.lojaId, h.itemId);
      carregar(
        dados,
        arrumar(
          h.antes,
          dados.variacoes.map((v) => v.id)
        )
      );
      guardarIds(h.antes.fotos);
      setAviso(
        `Carreguei as fotos que o anúncio tinha antes da troca de ${new Date(h.criadoEm).toLocaleString("pt-BR")}. ` +
          `Nada foi gravado ainda: confira e clique em "Alterar fotos".`
      );
      window.scrollTo({ top: 0, behavior: "smooth" });
    } catch (err) {
      setErro(err instanceof Error ? err.message : "Falha ao buscar o anúncio.");
    } finally {
      setOcupado(false);
    }
  }

  function mudar(atualizar: (a: Arrumacao) => Arrumacao) {
    setAtual((a) => (a ? atualizar(a) : a));
    setConfirmando(false);
  }

  async function enviar(arquivo: File): Promise<string> {
    if (!anuncio) throw new Error("Busque o anúncio primeiro.");
    const foto = await enviarFotoDoAnuncio(anuncio.lojaId, arquivo);
    idPorUrl.current[foto.url] = foto.id;
    return foto.url;
  }

  const variasVariacoes = (anuncio?.variacoes.length ?? 0) > 1;
  const porVariacao = variasVariacoes && Boolean(atual?.porVariacao);
  const listas =
    !anuncio || !atual ? [] : porVariacao ? anuncio.variacoes.map((v) => atual.variacoes[v.id] ?? []) : [atual.gerais];
  const fotoFaltando = listas.some((l) => l.length === 0);
  const fotoSobrando = listas.some((l) => l.length > MAX_FOTOS);

  const mudou =
    !anuncio || !atual || !original
      ? false
      : porVariacao
        ? !original.porVariacao
          ? anuncio.variacoes.some((v) => !mesmasFotos(atual.variacoes[v.id] ?? [], original.gerais))
          : anuncio.variacoes.some((v) => !mesmasFotos(atual.variacoes[v.id] ?? [], original.variacoes[v.id] ?? []))
        : original.porVariacao || !mesmasFotos(atual.gerais, original.gerais);

  const encerrado = anuncio?.status === "closed";
  const antesNoAnuncio = new Set(anuncio?.fotos.map((f) => f.url) ?? []);
  const depoisNoAnuncio = new Set(listas.flat());
  const entram = [...depoisNoAnuncio].filter((u) => !antesNoAnuncio.has(u)).length;
  const saem = [...antesNoAnuncio].filter((u) => !depoisNoAnuncio.has(u)).length;

  async function salvar() {
    if (!anuncio || !atual || !mudou || fotoFaltando || fotoSobrando || envios > 0) return;
    const ids = (urls: string[]) => urls.map((u) => idPorUrl.current[u]);
    setOcupado(true);
    setErro(null);
    setAviso(null);
    try {
      const resposta = await alterarFotos({
        lojaId: anuncio.lojaId,
        itemId: anuncio.itemId,
        assinatura: anuncio.assinatura,
        ...(porVariacao
          ? { variacoes: anuncio.variacoes.map((v) => ({ id: v.id, fotos: ids(atual.variacoes[v.id] ?? []) })) }
          : { fotos: ids(atual.gerais) }),
      });
      carregar(resposta.anuncio);
      setAviso(resposta.aviso ?? "Fotos alteradas no Mercado Livre.");
    } catch (err) {
      setErro(err instanceof Error ? err.message : "Falha ao alterar as fotos.");
      setConfirmando(false);
    } finally {
      setOcupado(false);
      recarregarHistorico();
    }
  }

  return (
    <div className="rp ea">
      <header className="rp-cabecalho">
        <div>
          <span className="rp-eyebrow">Mercado Livre</span>
          <h1>Editor de fotos</h1>
          <p>
            Troque, tire, junte e mude a ordem das fotos de um anúncio que já está no ar, pela API oficial. Nada muda
            sem você confirmar, e preço, estoque, título e SKU não são tocados.
          </p>
        </div>
      </header>

      <form className="rp-cartao ea-busca" onSubmit={buscar}>
        <select
          className="ea-entrada"
          value={lojaId}
          onChange={(e) => setLojaId(e.target.value ? Number(e.target.value) : "")}
          aria-label="Loja"
        >
          <option value="">Escolha a loja…</option>
          {lojas.map((l) => (
            <option key={l.id} value={l.id}>
              {l.nome}
            </option>
          ))}
        </select>
        <input
          type="text"
          className="ea-entrada"
          placeholder="Código MLB ou link do anúncio"
          value={codigo}
          onChange={(e) => setCodigo(e.target.value)}
          aria-label="Anúncio"
        />
        <button type="submit" className="rp-botao rp-botao-primario" disabled={ocupado || lojaId === "" || !codigo.trim()}>
          Buscar
        </button>
      </form>

      {erro && (
        <div className="rp-faixa rp-faixa-erro" role="alert">
          {erro}
        </div>
      )}
      {aviso && <div className="rp-faixa rp-faixa-ok">{aviso}</div>}
      {ocupado && <div className="rp-vazio">Aguarde…</div>}

      {anuncio && atual && original && (
        <div className="rp-cartao">
          <div className="ea-anuncio">
            {anuncio.fotos[0] && <img src={anuncio.fotos[0].url} alt="" />}
            <div>
              <strong>{anuncio.titulo}</strong>
              <p className="rp-mudo">
                {anuncio.lojaNome} · {anuncio.itemId} · {moeda.format(anuncio.preco)} ·{" "}
                {NOME_DO_STATUS[anuncio.status] ?? anuncio.status} ·{" "}
                <a href={anuncio.link} target="_blank" rel="noreferrer">
                  ver no Mercado Livre
                </a>
              </p>
            </div>
          </div>

          {(encerrado || anuncio.catalogo || anuncio.familia) && (
            <div className="ef-notas">
              {encerrado && (
                <div className="rp-faixa rp-faixa-erro">
                  Este anúncio está encerrado. O Mercado Livre não aceita alteração em anúncio encerrado.
                </div>
              )}
              {anuncio.catalogo && (
                <div className="rp-faixa rp-faixa-aviso">
                  Este anúncio é de catálogo: quem compra vê as fotos da página do catálogo, não estas.
                </div>
              )}
              {anuncio.familia && (
                <p className="rp-mudo">
                  Este anúncio é uma cor de uma família. As fotos mudam só nesta cor; as outras cores são anúncios
                  separados, cada um com o seu código.
                </p>
              )}
            </div>
          )}

          <div className="ef-fotos" key={carga}>
            {!porVariacao ? (
              <FotosDoClone
                titulo={variasVariacoes ? `Fotos do anúncio (valem pras ${anuncio.variacoes.length} variações)` : "Fotos do anúncio"}
                fotos={atual.gerais}
                originais={original.gerais}
                rotuloVoltar="Voltar às fotos atuais"
                textoSemFoto="O anúncio precisa de pelo menos uma foto."
                semLink
                enviar={enviar}
                lojaDestinoId={anuncio.lojaId}
                onMudar={(atualizar) => mudar((a) => ({ ...a, gerais: atualizar(a.gerais) }))}
                onEnviando={(delta) => setEnvios((n) => Math.max(0, n + delta))}
              />
            ) : (
              <div className="cl-fotos-variacoes">
                {anuncio.variacoes.map((v) => {
                  const lista = atual.variacoes[v.id] ?? [];
                  const antes = original.porVariacao ? original.variacoes[v.id] ?? [] : original.gerais;
                  const aberta = variacaoAberta === v.id;
                  return (
                    <div key={v.id} className="cl-fotos-variacao">
                      <button
                        type="button"
                        className="cl-fotos-variacao-topo"
                        aria-expanded={aberta}
                        onClick={() => setVariacaoAberta(aberta ? null : v.id)}
                      >
                        <span className="cl-fotos-variacao-capa">{lista[0] && <img src={lista[0]} alt="" loading="lazy" />}</span>
                        <span className="cl-fotos-variacao-nome">
                          <b>{v.nome}</b>
                          <span>
                            {lista.length === 0 ? "Sem foto" : lista.length === 1 ? "1 foto" : `${lista.length} fotos`}
                            {!mesmasFotos(lista, antes) && " · alterada"}
                          </span>
                        </span>
                        <span className="cl-link">{aberta ? "Fechar" : "Alterar fotos"}</span>
                      </button>
                      <div className="cl-fotos-variacao-corpo" hidden={!aberta}>
                        <FotosDoClone
                          titulo="Fotos desta variação"
                          fotos={lista}
                          originais={antes}
                          rotuloVoltar="Voltar às fotos atuais"
                          textoSemFoto="Cada variação precisa de pelo menos uma foto."
                          semLink
                          enviar={enviar}
                          lojaDestinoId={anuncio.lojaId}
                          onMudar={(atualizar) =>
                            mudar((a) => ({ ...a, variacoes: { ...a.variacoes, [v.id]: atualizar(a.variacoes[v.id] ?? []) } }))
                          }
                          onEnviando={(delta) => setEnvios((n) => Math.max(0, n + delta))}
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
                onClick={() => mudar((a) => ({ ...a, porVariacao: !porVariacao }))}
              >
                {porVariacao ? "Usar as mesmas fotos em todas as variações" : "Escolher fotos diferentes por variação"}
              </button>
            )}
          </div>

          {confirmando ? (
            <div className="rp-faixa rp-faixa-aviso">
              <div>
                <strong>Confirma a troca das fotos do anúncio {anuncio.itemId}?</strong>
                <div>
                  {entram === 0 && saem === 0
                    ? "As fotos são as mesmas; muda a ordem ou a variação em que cada uma aparece."
                    : `${
                        entram === 0 ? "Nenhuma foto nova entra" : entram === 1 ? "Entra 1 foto nova" : `Entram ${entram} fotos novas`
                      } e ${saem === 0 ? "nenhuma sai" : saem === 1 ? "sai 1" : `saem ${saem}`}.`}{" "}
                  {porVariacao
                    ? "Cada variação fica com as fotos que estão na tela."
                    : variasVariacoes
                      ? `As ${anuncio.variacoes.length} variações ficam com as mesmas ${atual.gerais.length} fotos.`
                      : `O anúncio fica com ${atual.gerais.length} ${atual.gerais.length === 1 ? "foto" : "fotos"}, na ordem da tela.`}
                </div>
                <div className="ea-acoes">
                  <button type="button" className="rp-botao rp-botao-primario" onClick={salvar} disabled={ocupado}>
                    Sim, trocar agora
                  </button>
                  <button type="button" className="rp-botao" onClick={() => setConfirmando(false)} disabled={ocupado}>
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
                onClick={() => setConfirmando(true)}
                disabled={!mudou || fotoFaltando || fotoSobrando || envios > 0 || ocupado || encerrado}
              >
                Alterar fotos
              </button>
              {envios > 0 && <small className="rp-mudo">Aguarde o envio das fotos terminar.</small>}
              {envios === 0 && fotoFaltando && <small className="rp-mudo">Deixe pelo menos uma foto.</small>}
              {envios === 0 && fotoSobrando && (
                <small className="rp-mudo">Cada lista aceita no máximo {MAX_FOTOS} fotos. Tire algumas pra poder gravar.</small>
              )}
            </div>
          )}
        </div>
      )}

      {historico.length > 0 && (
        <div className="rp-cartao ea-rolagem">
          <strong>Últimas trocas de fotos</strong>
          <table className="ea-historico">
            <thead>
              <tr>
                <th>Quando</th>
                <th>Quem</th>
                <th>Loja</th>
                <th>Anúncio</th>
                <th>Antes</th>
                <th>Depois</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {historico.map((h) => (
                <tr key={h.id}>
                  <td>{new Date(h.criadoEm).toLocaleString("pt-BR")}</td>
                  <td>{h.usuarioNome ?? "—"}</td>
                  <td>{h.lojaNome}</td>
                  <td>
                    {h.itemId}
                    {h.titulo && <small className="ef-titulo">{h.titulo}</small>}
                  </td>
                  <td>
                    <Miniaturas estado={h.antes} />
                  </td>
                  <td>
                    <Miniaturas estado={h.depois} />
                  </td>
                  <td>
                    <button type="button" className="rp-botao" onClick={() => usarFotosDeAntes(h)} disabled={ocupado}>
                      Usar as fotos de antes
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
