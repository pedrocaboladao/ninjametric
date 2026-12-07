import { useCallback, useEffect, useRef, useState } from "react";
import type { AnuncioPorConta, QuadroAnunciosPorConta } from "../types/agenda";
import {
  fetchAnunciosPorConta,
  criarAnuncioPorConta,
  atualizarAnuncioPorConta,
  excluirAnuncioPorConta,
  marcarAnuncioNaConta,
} from "../api/agenda";
import { IconCheck, IconPlus, IconTrash } from "./icons";
import "./Repricing.css";
import "./AgendaAnuncios.css";

type Filtro = "todos" | "falta" | "prontos";

// Texto que troca de lugar com um campo ao clicar: é assim que se renomeia o
// anúncio e se escreve a observação, sem abrir janela. Enter ou clicar fora
// salva; Esc desiste.
function TextoEditavel({
  valor,
  rotulo,
  vazio,
  classe,
  limite,
  onSalvar,
}: {
  valor: string;
  rotulo: string;
  // o que aparece quando não tem texto (ex.: "Adicionar observação")
  vazio?: string;
  classe: string;
  limite: number;
  onSalvar: (novo: string) => void;
}) {
  const [editando, setEditando] = useState(false);
  const [texto, setTexto] = useState(valor);
  const desistiuRef = useRef(false);

  function abrir() {
    setTexto(valor);
    desistiuRef.current = false;
    setEditando(true);
  }

  function fechar() {
    setEditando(false);
    if (desistiuRef.current) return;
    const novo = texto.trim();
    if (novo !== valor.trim()) onSalvar(novo);
  }

  if (editando) {
    return (
      <input
        className={`aa-campo-linha ${classe}`}
        value={texto}
        maxLength={limite}
        autoFocus
        aria-label={rotulo}
        onChange={(e) => setTexto(e.target.value)}
        onBlur={fechar}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
          if (e.key === "Escape") {
            desistiuRef.current = true;
            e.currentTarget.blur();
          }
        }}
      />
    );
  }

  return (
    <button type="button" className={`aa-texto ${classe} ${valor ? "" : "aa-texto-vazio"}`} onClick={abrir} title={rotulo}>
      {valor || vazio}
    </button>
  );
}

export function AgendaAnuncios() {
  const [quadro, setQuadro] = useState<QuadroAnunciosPorConta | null>(null);
  const [nome, setNome] = useState("");
  const [enviando, setEnviando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [filtro, setFiltro] = useState<Filtro>("todos");

  const carregar = useCallback(async () => {
    try {
      setQuadro(await fetchAnunciosPorConta());
    } catch (err) {
      setErro(err instanceof Error ? err.message : "Falha ao carregar os anúncios.");
    }
  }, []);

  useEffect(() => {
    carregar();
  }, [carregar]);

  // Faz a mudança na tela na hora e manda pro servidor; se o servidor recusar,
  // recarrega pra tela voltar a mostrar o que está gravado de verdade.
  async function aplicar(mudar: (a: AnuncioPorConta[]) => AnuncioPorConta[], gravar: () => Promise<void>) {
    setErro(null);
    setQuadro((atual) => (atual ? { ...atual, anuncios: mudar(atual.anuncios) } : atual));
    try {
      await gravar();
    } catch (err) {
      setErro(err instanceof Error ? err.message : "Não foi possível salvar.");
      await carregar();
    }
  }

  async function adicionar(e: React.FormEvent) {
    e.preventDefault();
    if (!nome.trim() || enviando) return;
    setEnviando(true);
    setErro(null);
    try {
      await criarAnuncioPorConta(nome.trim());
      setNome("");
      // o anúncio novo nasce sem nenhuma conta ticada: num filtro "Prontos" ele sumiria
      if (filtro === "prontos") setFiltro("todos");
      await carregar();
    } catch (err) {
      setErro(err instanceof Error ? err.message : "Falha ao adicionar o anúncio.");
    } finally {
      setEnviando(false);
    }
  }

  function alternar(anuncio: AnuncioPorConta, lojaId: number) {
    const feito = !anuncio.feitos.includes(lojaId);
    aplicar(
      (lista) =>
        lista.map((a) =>
          a.id === anuncio.id
            ? { ...a, feitos: feito ? [...a.feitos, lojaId] : a.feitos.filter((l) => l !== lojaId) }
            : a
        ),
      () => marcarAnuncioNaConta(anuncio.id, lojaId, feito)
    );
  }

  function renomear(anuncio: AnuncioPorConta, novo: string) {
    if (!novo) return; // nome vazio: mantém o que estava
    aplicar(
      (lista) => lista.map((a) => (a.id === anuncio.id ? { ...a, nome: novo } : a)),
      () => atualizarAnuncioPorConta(anuncio.id, { nome: novo })
    );
  }

  function anotar(anuncio: AnuncioPorConta, observacao: string) {
    aplicar(
      (lista) => lista.map((a) => (a.id === anuncio.id ? { ...a, observacao: observacao || null } : a)),
      () => atualizarAnuncioPorConta(anuncio.id, { observacao })
    );
  }

  function excluir(anuncio: AnuncioPorConta) {
    if (!window.confirm(`Apagar "${anuncio.nome}" da lista?`)) return;
    aplicar(
      (lista) => lista.filter((a) => a.id !== anuncio.id),
      () => excluirAnuncioPorConta(anuncio.id)
    );
  }

  const contas = quadro?.contas ?? [];
  const anuncios = quadro?.anuncios ?? [];
  const totalContas = contas.length;

  const quantosProntos = anuncios.filter((a) => a.feitos.length >= totalContas).length;
  const contagem = { todos: anuncios.length, prontos: quantosProntos, falta: anuncios.length - quantosProntos };

  const visiveis = anuncios.filter((a) => {
    const pronto = a.feitos.length >= totalContas;
    return filtro === "todos" || (filtro === "prontos" ? pronto : !pronto);
  });

  return (
    <div className="rp aa">
      <form className="aa-novo" onSubmit={adicionar}>
        <input
          className="aa-entrada"
          placeholder="Resiflex 18 kg"
          aria-label="Nome do anúncio"
          value={nome}
          maxLength={200}
          onChange={(e) => setNome(e.target.value)}
        />
        <button type="submit" className="rp-botao rp-botao-primario" disabled={!nome.trim() || enviando}>
          <IconPlus size={14} /> {enviando ? "Adicionando…" : "Adicionar anúncio"}
        </button>
      </form>

      {erro && (
        <div className="rp-faixa rp-faixa-erro" role="alert">
          <span>{erro}</span>
          <button type="button" className="rp-faixa-fechar" onClick={() => setErro(null)} aria-label="Fechar o aviso">
            ×
          </button>
        </div>
      )}

      {quadro === null && !erro && <div className="rp-vazio">Carregando…</div>}

      {quadro !== null && anuncios.length === 0 && (
        <div className="rp-vazio">
          Nenhum anúncio na lista ainda. Escreva o nome do primeiro ali em cima e vá ticando as contas em que ele já
          está feito.
        </div>
      )}

      {anuncios.length > 0 && (
        <>
          <div className="aa-filtros">
            {(
              [
                ["todos", "Todos"],
                ["falta", "Falta em alguma conta"],
                ["prontos", "Prontos em todas"],
              ] as const
            ).map(([valor, rotulo]) => (
              <button
                key={valor}
                type="button"
                className={filtro === valor ? "rp-chip rp-chip-ativo" : "rp-chip"}
                aria-pressed={filtro === valor}
                onClick={() => setFiltro(valor)}
              >
                {rotulo}
                <span>{contagem[valor]}</span>
              </button>
            ))}
          </div>

          <div className="rp-cartao aa-tabela" style={{ ["--aa-contas" as string]: totalContas }}>
            <div className="aa-linha aa-cabeca">
              <span>Anúncio</span>
              {contas.map((c) => (
                <span key={c.lojaId} className="aa-centro">
                  {c.nome}
                </span>
              ))}
              <span className="aa-direita">Feito</span>
              <span />
            </div>

            {visiveis.length === 0 && (
              <div className="aa-nada">
                {filtro === "prontos" ? "Nenhum anúncio pronto em todas as contas ainda." : "Nada faltando: tudo pronto."}
              </div>
            )}

            {visiveis.map((a) => {
              const pronto = a.feitos.length >= totalContas;
              return (
                <div key={a.id} className="aa-linha">
                  <div className="aa-anuncio">
                    <TextoEditavel
                      valor={a.nome}
                      rotulo="Renomear o anúncio"
                      classe="aa-nome"
                      limite={200}
                      onSalvar={(novo) => renomear(a, novo)}
                    />
                    <TextoEditavel
                      valor={a.observacao ?? ""}
                      rotulo="Observação"
                      vazio="Adicionar observação"
                      classe="aa-obs"
                      limite={500}
                      onSalvar={(novo) => anotar(a, novo)}
                    />
                  </div>

                  {contas.map((c) => {
                    const feito = a.feitos.includes(c.lojaId);
                    return (
                      <span key={c.lojaId} className="aa-centro">
                        <button
                          type="button"
                          className={feito ? "aa-tique aa-tique-feito" : "aa-tique"}
                          aria-pressed={feito}
                          aria-label={`${a.nome} na conta ${c.nome}: ${feito ? "pronto" : "falta"}`}
                          title={feito ? `Pronto na ${c.nome} — clique pra desmarcar` : `Marcar como pronto na ${c.nome}`}
                          onClick={() => alternar(a, c.lojaId)}
                        >
                          <IconCheck size={16} />
                        </button>
                      </span>
                    );
                  })}

                  <span className={pronto ? "aa-direita aa-total aa-total-pronto" : "aa-direita aa-total"}>
                    {a.feitos.length} de {totalContas}
                  </span>

                  <button type="button" className="aa-apagar" onClick={() => excluir(a)} aria-label={`Apagar ${a.nome}`} title="Apagar da lista">
                    <IconTrash size={15} />
                  </button>
                </div>
              );
            })}
          </div>

          <p className="rp-mudo aa-dica">
            Clique no nome pra renomear e em "Adicionar observação" pra anotar algo sobre o anúncio.
          </p>
        </>
      )}
    </div>
  );
}
