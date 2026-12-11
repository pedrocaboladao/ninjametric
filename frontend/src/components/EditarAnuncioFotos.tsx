import { useEffect, useRef, useState } from "react";
import {
  buscarFamiliaDeFotos,
  alterarFotos,
  enviarFotoDoAnuncio,
  type AnuncioComFotos,
  type EstadoDasFotos,
  type HistoricoFotos,
} from "../api/editorFotos";
import { FotosDoClone } from "./FotosDoClone";
import { MAX_FOTOS, mesmasFotos } from "../utils/fotosDoClone";
import "./ClonarAnuncio.css";
import "./EditorFotos.css";

const moeda = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });

const NOME_DO_STATUS: Record<string, string> = {
  active: "ativo",
  paused: "pausado",
  closed: "encerrado",
  under_review: "em revisão",
  inactive: "inativo",
};

// Como as fotos de UM anúncio estão arrumadas na tela. A tela trabalha com o
// endereço de cada foto (é o que o editor mostra); o id vai num mapa à parte.
interface Arrumacao {
  // uma lista pra cada variação de dentro do anúncio (true) ou uma lista só (false)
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

const arrumarAnuncio = (a: AnuncioComFotos) =>
  arrumar(
    a,
    a.variacoes.map((v) => v.id)
  );

// Como as fotos de uma família são editadas: cor por cor; só as fotos EM COMUM
// (as que aparecem em todas as cores), deixando a foto própria de cada cor no
// lugar; ou a mesma lista inteira em todas.
type Modo = "cor" | "comuns" | "iguais";

// Lista nova de uma cor no modo "comuns": as fotos em comum na ordem editada, e
// as fotos só dela de volta na posição que tinham (a foto da cor costuma ser a
// segunda). "base" são as fotos que eram comuns quando o modo foi aberto.
function encaixar(listaDaCor: string[], base: Set<string>, novasComuns: string[]): string[] {
  const resultado = [...novasComuns];
  listaDaCor.forEach((url, i) => {
    if (!base.has(url)) resultado.splice(Math.min(i, resultado.length), 0, url);
  });
  return resultado;
}

function contagem(n: number): string {
  return n === 0 ? "Sem foto" : n === 1 ? "1 foto" : `${n} fotos`;
}

interface Props {
  lojaId: number;
  itemId: string;
  // Linha do histórico pra recolocar as fotos de antes na tela (nada é gravado sozinho).
  preencher: HistoricoFotos | null;
  aoUsarPreenchimento: () => void;
  aoGravar: () => void;
}

// Aba Fotos do Editar anúncio. Abre o anúncio buscado e, quando ele é uma cor
// de família, todas as outras cores junto — cada cor é um anúncio com as
// próprias fotos, e a gravação vai cor por cor pelo mesmo caminho e pelas
// mesmas travas de sempre.
export function EditarAnuncioFotos({ lojaId, itemId, preencher, aoUsarPreenchimento, aoGravar }: Props) {
  const [anuncios, setAnuncios] = useState<AnuncioComFotos[] | null>(null);
  const [originais, setOriginais] = useState<Record<string, Arrumacao>>({});
  const [atuais, setAtuais] = useState<Record<string, Arrumacao>>({});
  // Só em família: ver Modo. "comuns" é a lista que está sendo editada nos
  // modos "comuns" e "iguais"; "baseComuns" são as fotos que eram comuns a
  // todas as cores quando o modo "comuns" foi aberto.
  const [modo, setModo] = useState<Modo>("cor");
  const [comuns, setComuns] = useState<string[]>([]);
  const [baseComuns, setBaseComuns] = useState<string[]>([]);
  const [aberta, setAberta] = useState<string | null>(null);
  const [envios, setEnvios] = useState(0);
  const [confirmando, setConfirmando] = useState(false);
  const [ocupado, setOcupado] = useState(true);
  const [progresso, setProgresso] = useState<{ feitos: number; total: number } | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [avisoDaLeitura, setAvisoDaLeitura] = useState<string | null>(null);
  const [falhas, setFalhas] = useState<{ itemId: string; cor: string; erro: string }[]>([]);
  // endereço -> id da foto no Mercado Livre (as dos anúncios, as enviadas agora
  // e as trazidas do histórico). Uma foto vale pra qualquer anúncio da mesma loja.
  const idPorUrl = useRef<Record<string, string>>({});
  // Muda a cada leitura e a cada gravação: recria os editores de fotos, pra um
  // envio que termina atrasado não cair numa lista que já foi trocada.
  const [carga, setCarga] = useState(0);
  const preencherRef = useRef(preencher);

  function guardarIds(fotos: { id: string; url: string }[]) {
    for (const f of fotos) idPorUrl.current[f.url] = f.id;
  }

  useEffect(() => {
    let vivo = true;
    buscarFamiliaDeFotos(lojaId, itemId)
      .then((resposta) => {
        if (!vivo) return;
        const arrumacoes: Record<string, Arrumacao> = {};
        idPorUrl.current = {};
        for (const a of resposta.anuncios) {
          guardarIds(a.fotos);
          arrumacoes[a.itemId] = arrumarAnuncio(a);
        }
        const doHistorico = preencherRef.current;
        const alvo = doHistorico ? resposta.anuncios.find((a) => a.lojaId === doHistorico.lojaId && a.itemId === doHistorico.itemId) : undefined;
        setAnuncios(resposta.anuncios);
        setOriginais(arrumacoes);
        if (doHistorico && alvo) {
          guardarIds(doHistorico.antes.fotos);
          setAtuais({
            ...arrumacoes,
            [alvo.itemId]: arrumar(
              doHistorico.antes,
              alvo.variacoes.map((v) => v.id)
            ),
          });
          setAberta(alvo.itemId);
          setAviso(
            `Carreguei as fotos que o anúncio ${alvo.itemId} tinha antes da troca de ${new Date(doHistorico.criadoEm).toLocaleString("pt-BR")}. ` +
              `Nada foi gravado ainda: confira e clique em "Alterar fotos".`
          );
        } else {
          setAtuais(arrumacoes);
          // Em família, a cor buscada já vem aberta.
          setAberta(resposta.anuncios.length > 1 ? resposta.anuncios[0].itemId : null);
        }
        if (doHistorico) aoUsarPreenchimento();
        setAvisoDaLeitura(resposta.aviso);
        setCarga((n) => n + 1);
      })
      .catch((err) => {
        if (vivo) setErro(err instanceof Error ? err.message : "Falha ao buscar as fotos do anúncio.");
      })
      .finally(() => {
        if (vivo) setOcupado(false);
      });
    return () => {
      vivo = false;
    };
  }, [lojaId, itemId, aoUsarPreenchimento]);

  async function enviar(arquivo: File): Promise<string> {
    const foto = await enviarFotoDoAnuncio(lojaId, arquivo);
    idPorUrl.current[foto.url] = foto.id;
    return foto.url;
  }

  function mudarAnuncio(id: string, atualizar: (a: Arrumacao) => Arrumacao) {
    setAtuais((todos) => (todos[id] ? { ...todos, [id]: atualizar(todos[id]) } : todos));
    setConfirmando(false);
  }

  const contarEnvios = (delta: number) => setEnvios((n) => Math.max(0, n + delta));
  const ids = (urls: string[]) => urls.map((u) => idPorUrl.current[u]);

  if (!anuncios) {
    return (
      <>
        {erro && (
          <div className="rp-faixa rp-faixa-erro" role="alert">
            {erro}
          </div>
        )}
        {ocupado && <div className="rp-vazio">Lendo as fotos… em família, leio todas as cores.</div>}
      </>
    );
  }

  const principal = anuncios[0];
  const emFamilia = anuncios.length > 1;

  // ---- Um anúncio só (com ou sem variações dentro) -------------------------

  const atual = atuais[principal.itemId];
  const original = originais[principal.itemId];
  const variasVariacoes = principal.variacoes.length > 1;
  const porVariacao = variasVariacoes && Boolean(atual?.porVariacao);
  const conjuntoBase = new Set(baseComuns);
  // Num anúncio com as cores dentro, o modo "comuns" vale pras variações dele.
  const comunsNasVariacoes = !emFamilia && porVariacao && modo === "comuns";
  const listaDaVariacao = (id: number) =>
    comunsNasVariacoes ? encaixar(atual?.variacoes[id] ?? [], conjuntoBase, comuns) : (atual?.variacoes[id] ?? []);
  // Fotos que aparecem em TODAS as variações agora, na ordem da primeira.
  const emComumNasVariacoes = (() => {
    if (emFamilia || !atual || !porVariacao) return [];
    const listasDasVariacoes = principal.variacoes.map((v) => new Set(atual.variacoes[v.id] ?? []));
    return (atual.variacoes[principal.variacoes[0].id] ?? []).filter((u) => listasDasVariacoes.every((l) => l.has(u)));
  })();
  const variacaoTemFotoPropria =
    !emFamilia && porVariacao && principal.variacoes.some((v) => (atual?.variacoes[v.id] ?? []).length > emComumNasVariacoes.length);
  const listasDoUnico = !atual ? [] : porVariacao ? principal.variacoes.map((v) => listaDaVariacao(v.id)) : [atual.gerais];
  const mudouOUnico =
    !atual || !original
      ? false
      : porVariacao
        ? !original.porVariacao
          ? principal.variacoes.some((v) => !mesmasFotos(listaDaVariacao(v.id), original.gerais))
          : principal.variacoes.some((v) => !mesmasFotos(listaDaVariacao(v.id), original.variacoes[v.id] ?? []))
        : original.porVariacao || !mesmasFotos(atual.gerais, original.gerais);

  // ---- Família: uma lista por cor (ou uma pra todas) ------------------------

  // Cor que tem variações dentro com fotos diferentes entre si não entra na
  // edição em família: uma lista só achataria as fotos delas.
  const travada = (a: AnuncioComFotos) => a.status === "closed" || Boolean(originais[a.itemId]?.porVariacao);
  const nomeDaCor = (a: AnuncioComFotos) => a.cor ?? a.itemId;
  const listaDaCor = (a: AnuncioComFotos) =>
    modo === "iguais" ? comuns : modo === "comuns" ? encaixar(atuais[a.itemId]?.gerais ?? [], conjuntoBase, comuns) : (atuais[a.itemId]?.gerais ?? []);
  const antesDaCor = (a: AnuncioComFotos) => originais[a.itemId]?.gerais ?? [];
  const editaveis = emFamilia ? anuncios.filter((a) => !travada(a)) : [];
  // Fotos que aparecem em TODAS as cores editáveis agora, na ordem da cor buscada.
  const emComumAgora = (() => {
    if (editaveis.length < 2) return [];
    const listasDasCores = editaveis.map((a) => new Set(atuais[a.itemId]?.gerais ?? []));
    return (atuais[editaveis[0].itemId]?.gerais ?? []).filter((u) => listasDasCores.every((l) => l.has(u)));
  })();
  // Só vale oferecer "fotos em comum" se existe foto em comum E alguma cor tem foto só dela.
  const temFotoPropria = editaveis.some((a) => (atuais[a.itemId]?.gerais ?? []).length > emComumAgora.length);
  const coresAlteradas = emFamilia ? anuncios.filter((a) => !travada(a) && !mesmasFotos(listaDaCor(a), antesDaCor(a))) : [];

  const listas = emFamilia ? coresAlteradas.map(listaDaCor) : listasDoUnico;
  const mudou = emFamilia ? coresAlteradas.length > 0 : mudouOUnico;
  const fotoFaltando = (emFamilia && modo === "iguais" ? [comuns] : listas).some((l) => l.length === 0);
  const fotoSobrando = (emFamilia && modo === "iguais" ? [comuns] : listas).some((l) => l.length > MAX_FOTOS);
  const encerrado = principal.status === "closed";

  function entraESai(antes: string[], depois: string[]): { entram: number; saem: number } {
    const a = new Set(antes);
    const d = new Set(depois);
    return { entram: [...d].filter((u) => !a.has(u)).length, saem: [...a].filter((u) => !d.has(u)).length };
  }

  function resumoDaTroca(entram: number, saem: number): string {
    if (entram === 0 && saem === 0) return "mesmas fotos, muda a ordem";
    return `${entram === 0 ? "nenhuma nova" : entram === 1 ? "entra 1" : `entram ${entram}`}, ${saem === 0 ? "nenhuma sai" : saem === 1 ? "sai 1" : `saem ${saem}`}`;
  }

  function trocarModo(novo: Modo) {
    if (!emFamilia) {
      // Um anúncio com as cores dentro: o modo "comuns" é entre as variações dele.
      if (novo === "comuns") {
        setBaseComuns(emComumNasVariacoes);
        setComuns(emComumNasVariacoes);
      } else {
        // Volta pra variação por variação levando o que foi montado.
        const levadas = Object.fromEntries(principal.variacoes.map((v) => [v.id, listaDaVariacao(v.id)]));
        mudarAnuncio(principal.itemId, (a) => ({ ...a, variacoes: { ...a.variacoes, ...levadas } }));
      }
      setModo(novo === "comuns" ? "comuns" : "cor");
      setConfirmando(false);
      return;
    }
    if (novo === "cor") {
      // Volta pra cor por cor levando o que foi montado, pra dar pra ajustar uma cor ou outra.
      const levados = { ...atuais };
      for (const a of editaveis) levados[a.itemId] = { ...levados[a.itemId], gerais: listaDaCor(a) };
      setAtuais(levados);
    } else if (novo === "comuns") {
      setBaseComuns(emComumAgora);
      setComuns(emComumAgora);
    } else {
      // Parte das fotos da cor aberta (ou da buscada), que é a que a pessoa está vendo.
      const base = editaveis.find((a) => a.itemId === aberta) ?? editaveis[0] ?? principal;
      setComuns(atuais[base.itemId]?.gerais ?? []);
    }
    setModo(novo);
    setConfirmando(false);
  }

  function aplicar(resposta: AnuncioComFotos, corDeAntes: string | null) {
    const novo = { ...resposta, cor: corDeAntes };
    guardarIds(novo.fotos);
    const arrumacao = arrumarAnuncio(novo);
    setAnuncios((lista) => lista?.map((a) => (a.itemId === novo.itemId ? novo : a)) ?? lista);
    setOriginais((o) => ({ ...o, [novo.itemId]: arrumacao }));
    setAtuais((o) => ({ ...o, [novo.itemId]: arrumacao }));
  }

  async function salvar() {
    if (!mudou || fotoFaltando || fotoSobrando || envios > 0) return;
    setOcupado(true);
    setErro(null);
    setAviso(null);
    setFalhas([]);
    setConfirmando(false);
    try {
      if (!emFamilia) {
        const resposta = await alterarFotos({
          lojaId,
          itemId: principal.itemId,
          assinatura: principal.assinatura,
          ...(porVariacao
            ? { variacoes: principal.variacoes.map((v) => ({ id: v.id, fotos: ids(listaDaVariacao(v.id)) })) }
            : { fotos: ids(atual.gerais) }),
        });
        aplicar(resposta.anuncio, principal.cor);
        setModo("cor");
        setAviso(resposta.aviso ?? "Fotos alteradas no Mercado Livre.");
      } else {
        // Uma cor de cada vez: cada uma é um anúncio, com a sua conferência e a
        // sua linha no histórico. Uma que falha não segura as outras.
        const fila = coresAlteradas.map((a) => ({ anuncio: a, lista: listaDaCor(a) }));
        const novasFalhas: { itemId: string; cor: string; erro: string }[] = [];
        const avisos: string[] = [];
        let certas = 0;
        setProgresso({ feitos: 0, total: fila.length });
        for (const [i, { anuncio: a, lista }] of fila.entries()) {
          try {
            const resposta = await alterarFotos({ lojaId, itemId: a.itemId, assinatura: a.assinatura, fotos: ids(lista) });
            aplicar(resposta.anuncio, a.cor);
            certas++;
            if (resposta.aviso) avisos.push(`${nomeDaCor(a)}: ${resposta.aviso}`);
          } catch (err) {
            novasFalhas.push({ itemId: a.itemId, cor: nomeDaCor(a), erro: err instanceof Error ? err.message : "Falha ao alterar as fotos." });
          }
          setProgresso({ feitos: i + 1, total: fila.length });
        }
        setFalhas(novasFalhas);
        // O que foi gravado virou o estado de cada cor: a edição em conjunto recomeça do zero.
        setModo("cor");
        setAviso(
          [
            `Fotos alteradas em ${certas} ${certas === 1 ? "cor" : "cores"}${novasFalhas.length > 0 ? `; ${novasFalhas.length} não ${novasFalhas.length === 1 ? "foi alterada" : "foram alteradas"} (veja abaixo)` : ""}.`,
            ...avisos,
          ].join(" ")
        );
      }
      setCarga((n) => n + 1);
    } catch (err) {
      setErro(err instanceof Error ? err.message : "Falha ao alterar as fotos.");
    } finally {
      setProgresso(null);
      setOcupado(false);
      aoGravar();
    }
  }

  const { entram, saem } = entraESai(
    principal.fotos.map((f) => f.url),
    listasDoUnico.flat()
  );

  return (
    <>
      {erro && (
        <div className="rp-faixa rp-faixa-erro" role="alert">
          {erro}
        </div>
      )}
      {aviso && <div className="rp-faixa rp-faixa-ok">{aviso}</div>}
      {avisoDaLeitura && <div className="rp-faixa rp-faixa-aviso">{avisoDaLeitura}</div>}
      {falhas.length > 0 && (
        <div className="rp-faixa rp-faixa-erro" role="alert">
          <div>
            <strong>
              {falhas.length === 1 ? "1 cor não foi alterada e continua" : `${falhas.length} cores não foram alteradas e continuam`} com as fotos de antes:
            </strong>
            {falhas.map((f) => (
              <div key={f.itemId}>
                {f.cor} ({f.itemId}): {f.erro}
              </div>
            ))}
          </div>
        </div>
      )}
      {progresso && (
        <div className="rp-faixa rp-faixa-aviso" role="status">
          Gravando as fotos: {progresso.feitos} de {progresso.total} cores. Não feche esta tela.
        </div>
      )}

      <div className="rp-cartao">
        <div className="ea-anuncio">
          {principal.fotos[0] && <img src={principal.fotos[0].url} alt="" />}
          <div>
            <strong>{principal.titulo}</strong>
            <p className="rp-mudo">
              {principal.lojaNome} · {principal.itemId} · {moeda.format(principal.preco)} · {NOME_DO_STATUS[principal.status] ?? principal.status} ·{" "}
              <a href={principal.link} target="_blank" rel="noreferrer">
                ver no Mercado Livre
              </a>
            </p>
          </div>
        </div>

        <div className="ef-notas">
          {!emFamilia && encerrado && (
            <div className="rp-faixa rp-faixa-erro">Este anúncio está encerrado. O Mercado Livre não aceita alteração em anúncio encerrado.</div>
          )}
          {principal.catalogo && (
            <div className="rp-faixa rp-faixa-aviso">Este anúncio é de catálogo: quem compra vê as fotos da página do catálogo, não estas.</div>
          )}
          {emFamilia ? (
            <p className="rp-mudo">
              Família com {anuncios.length} cores. Cada cor é um anúncio com as próprias fotos: abra a cor pra mexer nas fotos dela, ou use as mesmas em
              todas. Só as cores que você alterar são gravadas.
            </p>
          ) : (
            principal.familia && (
              <p className="rp-mudo">Este anúncio é uma cor de uma família, mas não consegui trazer as outras cores: as fotos mudam só nesta.</p>
            )
          )}
        </div>

        <div className="ef-fotos" key={carga}>
          {!emFamilia &&
            atual &&
            original &&
            (!porVariacao ? (
              <FotosDoClone
                titulo={variasVariacoes ? `Fotos do anúncio (valem pras ${principal.variacoes.length} variações)` : "Fotos do anúncio"}
                fotos={atual.gerais}
                originais={original.gerais}
                rotuloVoltar="Voltar às fotos atuais"
                textoSemFoto="O anúncio precisa de pelo menos uma foto."
                semLink
                enviar={enviar}
                lojaDestinoId={lojaId}
                onMudar={(atualizar) => mudarAnuncio(principal.itemId, (a) => ({ ...a, gerais: atualizar(a.gerais) }))}
                onEnviando={contarEnvios}
              />
            ) : comunsNasVariacoes ? (
              <>
                <FotosDoClone
                  titulo={`Fotos em comum (aparecem nas ${principal.variacoes.length} variações)`}
                  fotos={comuns}
                  originais={baseComuns}
                  rotuloVoltar="Voltar às fotos em comum de agora"
                  textoSemFoto="Sem foto em comum, cada variação fica só com a foto própria dela."
                  semLink
                  enviar={enviar}
                  lojaDestinoId={lojaId}
                  onMudar={(atualizar) => {
                    setComuns((c) => atualizar(c));
                    setConfirmando(false);
                  }}
                  onEnviando={contarEnvios}
                />
                <p className="rp-mudo">
                  O que você mudar aqui vale pra todas as variações. A foto própria de cada variação continua na posição em que está hoje.
                </p>
              </>
            ) : (
              <div className="cl-fotos-variacoes">
                {principal.variacoes.map((v) => {
                  const lista = atual.variacoes[v.id] ?? [];
                  const antes = original.porVariacao ? (original.variacoes[v.id] ?? []) : original.gerais;
                  const chave = `v-${v.id}`;
                  const estaAberta = aberta === chave;
                  return (
                    <div key={v.id} className="cl-fotos-variacao">
                      <button type="button" className="cl-fotos-variacao-topo" aria-expanded={estaAberta} onClick={() => setAberta(estaAberta ? null : chave)}>
                        <span className="cl-fotos-variacao-capa">{lista[0] && <img src={lista[0]} alt="" loading="lazy" />}</span>
                        <span className="cl-fotos-variacao-nome">
                          <b>{v.nome}</b>
                          <span>
                            {contagem(lista.length)}
                            {!mesmasFotos(lista, antes) && " · alterada"}
                          </span>
                        </span>
                        <span className="cl-link">{estaAberta ? "Fechar" : "Alterar fotos"}</span>
                      </button>
                      <div className="cl-fotos-variacao-corpo" hidden={!estaAberta}>
                        <FotosDoClone
                          titulo="Fotos desta variação"
                          fotos={lista}
                          originais={antes}
                          rotuloVoltar="Voltar às fotos atuais"
                          textoSemFoto="Cada variação precisa de pelo menos uma foto."
                          semLink
                          enviar={enviar}
                          lojaDestinoId={lojaId}
                          onMudar={(atualizar) =>
                            mudarAnuncio(principal.itemId, (a) => ({ ...a, variacoes: { ...a.variacoes, [v.id]: atualizar(a.variacoes[v.id] ?? []) } }))
                          }
                          onEnviando={contarEnvios}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            ))}

          {!emFamilia && porVariacao && !comunsNasVariacoes && emComumNasVariacoes.length > 0 && variacaoTemFotoPropria && (
            <button type="button" className="cl-link cl-link-solto" onClick={() => trocarModo("comuns")}>
              Mexer nas {emComumNasVariacoes.length} fotos em comum de todas as variações de uma vez
            </button>
          )}
          {comunsNasVariacoes && (
            <button type="button" className="cl-link cl-link-solto" onClick={() => trocarModo("cor")}>
              Voltar a ver variação por variação
            </button>
          )}
          {!emFamilia && variasVariacoes && !comunsNasVariacoes && (
            <button
              type="button"
              className="cl-link cl-link-solto"
              onClick={() => mudarAnuncio(principal.itemId, (a) => ({ ...a, porVariacao: !porVariacao }))}
            >
              {porVariacao ? "Usar as mesmas fotos em todas as variações" : "Escolher fotos diferentes por variação"}
            </button>
          )}

          {emFamilia && modo !== "cor" && (
            <FotosDoClone
              titulo={
                modo === "comuns"
                  ? `Fotos em comum (aparecem nas ${editaveis.length} cores)`
                  : `Fotos de todas as cores (valem pras ${editaveis.length} cores)`
              }
              fotos={comuns}
              originais={modo === "comuns" ? baseComuns : antesDaCor(principal)}
              rotuloVoltar={modo === "comuns" ? "Voltar às fotos em comum de agora" : "Voltar às fotos da cor buscada"}
              textoSemFoto={modo === "comuns" ? "Sem foto em comum, cada cor fica só com a foto própria dela." : "Cada cor precisa de pelo menos uma foto."}
              semLink
              enviar={enviar}
              lojaDestinoId={lojaId}
              onMudar={(atualizar) => {
                setComuns((c) => atualizar(c));
                setConfirmando(false);
              }}
              onEnviando={contarEnvios}
            />
          )}

          {emFamilia && modo === "comuns" && (
            <p className="rp-mudo">
              O que você mudar aqui vale pra todas as cores. A foto própria de cada cor continua na posição em que está hoje.
            </p>
          )}

          {emFamilia && modo === "cor" && (
            <div className="cl-fotos-variacoes">
              {anuncios.map((a) => {
                const lista = atuais[a.itemId]?.gerais ?? [];
                const antes = antesDaCor(a);
                const estaAberta = aberta === a.itemId;
                const presa = travada(a);
                return (
                  <div key={a.itemId} className="cl-fotos-variacao">
                    <button
                      type="button"
                      className="cl-fotos-variacao-topo"
                      aria-expanded={estaAberta}
                      disabled={presa}
                      onClick={() => setAberta(estaAberta ? null : a.itemId)}
                    >
                      <span className="cl-fotos-variacao-capa">{lista[0] && <img src={lista[0]} alt="" loading="lazy" />}</span>
                      <span className="cl-fotos-variacao-nome">
                        <b>
                          {nomeDaCor(a)}
                          {a.itemId === principal.itemId && " (a que você buscou)"}
                        </b>
                        <span>
                          {a.itemId} · {NOME_DO_STATUS[a.status] ?? a.status} · {contagem(lista.length)}
                          {!presa && !mesmasFotos(lista, antes) && " · alterada"}
                          {a.status === "closed" && " · encerrado, não dá pra alterar"}
                          {a.status !== "closed" && presa && " · tem variações com fotos diferentes: busque o código dela pra editar"}
                        </span>
                      </span>
                      {!presa && <span className="cl-link">{estaAberta ? "Fechar" : "Alterar fotos"}</span>}
                    </button>
                    <div className="cl-fotos-variacao-corpo" hidden={!estaAberta || presa}>
                      <FotosDoClone
                        titulo={`Fotos da cor ${nomeDaCor(a)}`}
                        fotos={lista}
                        originais={antes}
                        rotuloVoltar="Voltar às fotos atuais"
                        textoSemFoto="Cada cor precisa de pelo menos uma foto."
                        semLink
                        enviar={enviar}
                        lojaDestinoId={lojaId}
                        onMudar={(atualizar) => mudarAnuncio(a.itemId, (arr) => ({ ...arr, gerais: atualizar(arr.gerais) }))}
                        onEnviando={contarEnvios}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {emFamilia && modo === "cor" && emComumAgora.length > 0 && temFotoPropria && (
            <button type="button" className="cl-link cl-link-solto" onClick={() => trocarModo("comuns")}>
              Mexer nas {emComumAgora.length} fotos em comum de todas as cores de uma vez
            </button>
          )}
          {emFamilia && modo === "cor" && editaveis.length > 1 && (
            <button type="button" className="cl-link cl-link-solto" onClick={() => trocarModo("iguais")}>
              Usar as mesmas fotos em todas as cores
            </button>
          )}
          {emFamilia && modo !== "cor" && (
            <button type="button" className="cl-link cl-link-solto" onClick={() => trocarModo("cor")}>
              Voltar a ver cor por cor
            </button>
          )}
        </div>

        {confirmando ? (
          <div className="rp-faixa rp-faixa-aviso">
            <div>
              {emFamilia ? (
                <>
                  <strong>
                    Confirma a troca das fotos em {coresAlteradas.length} {coresAlteradas.length === 1 ? "cor" : "cores"} da família?
                  </strong>
                  {modo === "iguais" && <div>Todas ficam com as mesmas {comuns.length} fotos, na mesma ordem, inclusive a capa.</div>}
                  {modo === "comuns" && <div>As fotos em comum mudam em todas; a foto própria de cada cor continua no lugar.</div>}
                  {coresAlteradas.slice(0, 8).map((a) => {
                    const t = entraESai(antesDaCor(a), listaDaCor(a));
                    return (
                      <div key={a.itemId}>
                        {nomeDaCor(a)} ({a.itemId}): {resumoDaTroca(t.entram, t.saem)}
                      </div>
                    );
                  })}
                  {coresAlteradas.length > 8 && <div>e mais {coresAlteradas.length - 8} cores</div>}
                </>
              ) : (
                <>
                  <strong>Confirma a troca das fotos do anúncio {principal.itemId}?</strong>
                  <div>
                    {entram === 0 && saem === 0
                      ? "As fotos são as mesmas; muda a ordem ou a variação em que cada uma aparece."
                      : `${entram === 0 ? "Nenhuma foto nova entra" : entram === 1 ? "Entra 1 foto nova" : `Entram ${entram} fotos novas`} e ${
                          saem === 0 ? "nenhuma sai" : saem === 1 ? "sai 1" : `saem ${saem}`
                        }.`}{" "}
                    {porVariacao
                      ? comunsNasVariacoes
                        ? "As fotos em comum mudam em todas as variações; a foto própria de cada uma continua no lugar."
                        : "Cada variação fica com as fotos que estão na tela."
                      : variasVariacoes
                        ? `As ${principal.variacoes.length} variações ficam com as mesmas ${atual.gerais.length} fotos.`
                        : `O anúncio fica com ${atual.gerais.length} ${atual.gerais.length === 1 ? "foto" : "fotos"}, na ordem da tela.`}
                  </div>
                </>
              )}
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
              disabled={!mudou || fotoFaltando || fotoSobrando || envios > 0 || ocupado || (!emFamilia && encerrado)}
            >
              Alterar fotos{emFamilia && coresAlteradas.length > 0 ? ` (${coresAlteradas.length} ${coresAlteradas.length === 1 ? "cor" : "cores"})` : ""}
            </button>
            {envios > 0 && <small className="rp-mudo">Aguarde o envio das fotos terminar.</small>}
            {envios === 0 && fotoFaltando && <small className="rp-mudo">Deixe pelo menos uma foto.</small>}
            {envios === 0 && fotoSobrando && <small className="rp-mudo">Cada lista aceita no máximo {MAX_FOTOS} fotos. Tire algumas pra poder gravar.</small>}
          </div>
        )}
      </div>
    </>
  );
}
