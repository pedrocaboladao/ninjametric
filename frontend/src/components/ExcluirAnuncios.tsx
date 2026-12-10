import { useEffect, useRef, useState } from "react";
import { fetchLojas, type Loja } from "../api/lojas";
import { podeExcluirNaLoja } from "../constants/modulos";
import type { Usuario } from "../types/usuarios";
import {
  fetchCodigos,
  fetchDetalhes,
  excluirLote,
  fetchHistoricoExclusoes,
  type Situacao,
  type LinhaExclusao,
  type ResultadoExclusao,
  type HistoricoExclusao,
} from "../api/excluirAnuncios";
import "./Repricing.css";
import "./ExcluirAnuncios.css";

const moeda = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
const POR_PAGINA = 50;
const POR_LOTE = 5;

const SITUACOES: { valor: Situacao; rotulo: string }[] = [
  { valor: "closed", rotulo: "Encerrados" },
  { valor: "paused", rotulo: "Pausados" },
  { valor: "inactive", rotulo: "Inativos" },
  { valor: "active", rotulo: "Ativos" },
];

const ROTULO_SITUACAO: Record<string, string> = {
  active: "Ativo",
  paused: "Pausado",
  closed: "Encerrado",
  inactive: "Inativo",
  under_review: "Em revisão",
};

export function ExcluirAnuncios({ usuario }: { usuario: Usuario }) {
  const [lojas, setLojas] = useState<Loja[]>([]);
  const [lojaId, setLojaId] = useState<number | "">("");
  const [situacao, setSituacao] = useState<Situacao>("closed");
  const [sku, setSku] = useState("");
  const [colados, setColados] = useState("");
  // Loja da lista que está na tela: trocar o seletor não muda o que será excluído.
  const [lojaDaLista, setLojaDaLista] = useState<number | null>(null);
  const [situacaoDaLista, setSituacaoDaLista] = useState<Situacao | "colados">("closed");
  const [codigos, setCodigos] = useState<string[] | null>(null);
  const [pagina, setPagina] = useState(0);
  const [linhas, setLinhas] = useState<LinhaExclusao[]>([]);
  const [marcados, setMarcados] = useState<Set<string>>(new Set());
  // O que já se sabe de cada anúncio lido (pra avisar quais marcados já venderam).
  const [vistos, setVistos] = useState<Record<string, LinhaExclusao>>({});
  const [confirmando, setConfirmando] = useState(false);
  const [palavra, setPalavra] = useState("");
  const [carregando, setCarregando] = useState(false);
  const [progresso, setProgresso] = useState<{ feitos: number; total: number } | null>(null);
  const [resultados, setResultados] = useState<ResultadoExclusao[] | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [historico, setHistorico] = useState<HistoricoExclusao[]>([]);
  const parar = useRef(false);

  function recarregarHistorico() {
    fetchHistoricoExclusoes().then(setHistorico).catch(() => undefined);
  }

  useEffect(() => {
    fetchLojas()
      .then((todas) => setLojas(todas.filter((l) => podeExcluirNaLoja(usuario, l.id))))
      .catch(() => setErro("Não consegui carregar as lojas."));
    recarregarHistorico();
  }, [usuario]);

  async function abrirPagina(loja: number, ids: string[], n: number) {
    setCarregando(true);
    setErro(null);
    try {
      const fatia = ids.slice(n * POR_PAGINA, (n + 1) * POR_PAGINA);
      const lidas = fatia.length > 0 ? (await fetchDetalhes(loja, fatia)).filter((l) => !l.excluido) : [];
      setLinhas(lidas);
      setVistos((v) => ({ ...v, ...Object.fromEntries(lidas.map((l) => [l.itemId, l])) }));
      setPagina(n);
    } catch (err) {
      setErro(err instanceof Error ? err.message : "Falha ao ler os anúncios.");
    } finally {
      setCarregando(false);
    }
  }

  async function buscar(porCodigos: boolean) {
    if (lojaId === "") return;
    setCarregando(true);
    setErro(null);
    setCodigos(null);
    setLinhas([]);
    setMarcados(new Set());
    setVistos({});
    setResultados(null);
    setConfirmando(false);
    try {
      const ids = porCodigos
        ? [...new Set((colados.match(/MLB-?\d+/gi) ?? []).map((c) => c.toUpperCase().replace("-", "")))]
        : await fetchCodigos(lojaId, situacao, sku);
      if (porCodigos && ids.length === 0) throw new Error("Não achei nenhum código MLB no texto colado.");
      setLojaDaLista(lojaId);
      setSituacaoDaLista(porCodigos ? "colados" : situacao);
      setCodigos(ids);
      await abrirPagina(lojaId, ids, 0);
    } catch (err) {
      setErro(err instanceof Error ? err.message : "Falha ao buscar.");
      setCarregando(false);
    }
  }

  function marcar(ids: string[], valor: boolean) {
    setMarcados((m) => {
      const copia = new Set(m);
      ids.forEach((id) => (valor ? copia.add(id) : copia.delete(id)));
      return copia;
    });
    setConfirmando(false);
    setPalavra("");
  }

  async function excluir() {
    if (lojaDaLista === null || palavra.trim().toUpperCase() !== "EXCLUIR") return;
    const fila = [...marcados];
    const feitos: ResultadoExclusao[] = [];
    parar.current = false;
    setErro(null);
    setResultados(null);
    setConfirmando(false);
    setPalavra("");
    setProgresso({ feitos: 0, total: fila.length });
    try {
      for (let i = 0; i < fila.length && !parar.current; i += POR_LOTE) {
        feitos.push(...(await excluirLote(lojaDaLista, fila.slice(i, i + POR_LOTE))));
        setProgresso({ feitos: feitos.length, total: fila.length });
      }
    } catch (err) {
      setErro(err instanceof Error ? err.message : "Falha ao excluir.");
    }
    setProgresso(null);
    setResultados(feitos);
    const excluidos = new Set(feitos.filter((r) => r.ok).map((r) => r.itemId));
    const restantes = (codigos ?? []).filter((id) => !excluidos.has(id));
    setCodigos(restantes);
    setMarcados(new Set());
    recarregarHistorico();
    await abrirPagina(lojaDaLista, restantes, Math.min(pagina, Math.max(0, Math.ceil(restantes.length / POR_PAGINA) - 1)));
  }

  const nomeDaLoja = lojas.find((l) => l.id === lojaDaLista)?.nome ?? "";
  const totalPaginas = codigos ? Math.max(1, Math.ceil(codigos.length / POR_PAGINA)) : 1;
  const daPagina = linhas.map((l) => l.itemId);
  const paginaToda = daPagina.length > 0 && daPagina.every((id) => marcados.has(id));
  const comVendas = [...marcados].filter((id) => (vistos[id]?.vendidos ?? 0) > 0).length;
  const ativos = [...marcados].filter((id) => vistos[id]?.situacao === "active").length;
  const semConferir = [...marcados].filter((id) => !vistos[id]).length;
  const ocupado = carregando || progresso !== null;

  return (
    <div className="rp ex">
      <header className="rp-cabecalho">
        <div>
          <span className="rp-eyebrow">Mercado Livre</span>
          <h1>Excluir anúncios</h1>
          <p>
            Exclusão pela API oficial. <b>Não tem volta:</b> o anúncio perde o histórico de vendas e as avaliações ligadas a
            ele. Uma cópia da ficha e da descrição fica guardada antes de excluir.
          </p>
        </div>
      </header>

      <div className="rp-cartao">
        <div className="ex-filtros">
          <select
            className="ex-entrada"
            value={lojaId}
            onChange={(e) => setLojaId(e.target.value ? Number(e.target.value) : "")}
            aria-label="Loja"
            disabled={ocupado}
          >
            <option value="">Escolha a loja…</option>
            {lojas.map((l) => (
              <option key={l.id} value={l.id}>
                {l.nome}
              </option>
            ))}
          </select>
          <select
            className="ex-entrada"
            value={situacao}
            onChange={(e) => setSituacao(e.target.value as Situacao)}
            aria-label="Situação"
            disabled={ocupado}
          >
            {SITUACOES.map((s) => (
              <option key={s.valor} value={s.valor}>
                {s.rotulo}
              </option>
            ))}
          </select>
          <input
            type="text"
            className="ex-entrada"
            placeholder="SKU (opcional)"
            value={sku}
            onChange={(e) => setSku(e.target.value)}
            disabled={ocupado}
          />
          <button type="button" className="rp-botao rp-botao-primario" onClick={() => buscar(false)} disabled={ocupado || lojaId === ""}>
            Buscar
          </button>
        </div>
        <p className="rp-mudo">Ou cole os códigos MLB (ou links) dos anúncios que quer excluir:</p>
        <textarea
          className="ex-entrada ex-codigos"
          value={colados}
          onChange={(e) => setColados(e.target.value)}
          placeholder="MLB1234567890, MLB0987654321…"
          disabled={ocupado}
        />
        <button type="button" className="rp-botao" onClick={() => buscar(true)} disabled={ocupado || lojaId === "" || !colados.trim()}>
          Carregar esses códigos
        </button>
      </div>

      {erro && (
        <div className="rp-faixa rp-faixa-erro" role="alert">
          {erro}
        </div>
      )}
      {carregando && <div className="rp-vazio">Carregando… lojas grandes podem levar um tempo.</div>}

      {progresso && (
        <div className="rp-faixa rp-faixa-aviso">
          <span>
            Excluindo {progresso.feitos} de {progresso.total}… não feche esta tela.
          </span>
          <button type="button" className="rp-botao" onClick={() => (parar.current = true)}>
            Parar depois deste lote
          </button>
        </div>
      )}

      {resultados && (
        <div className={`rp-faixa ${resultados.some((r) => !r.ok) ? "rp-faixa-aviso" : "rp-faixa-ok"}`}>
          <div className="ex-erros">
            <strong>
              {resultados.filter((r) => r.ok).length} excluído(s), {resultados.filter((r) => !r.ok).length} com erro.
            </strong>
            {resultados
              .filter((r) => !r.ok)
              .map((r) => (
                <div key={r.itemId}>
                  {r.itemId}: {r.erro}
                </div>
              ))}
          </div>
        </div>
      )}

      {codigos !== null && !carregando && (
        <div className="rp-cartao">
          <div className="ex-barra">
            <span>
              <strong>{codigos.length}</strong> anúncio(s) · {nomeDaLoja} · {marcados.size} marcado(s)
            </span>
            <span className="ex-filtros">
              {situacaoDaLista !== "active" && situacaoDaLista !== "colados" && codigos.length > POR_PAGINA && (
                <button type="button" className="rp-botao" onClick={() => marcar(codigos, true)} disabled={ocupado}>
                  Marcar todos os {codigos.length}
                </button>
              )}
              {marcados.size > 0 && (
                <button type="button" className="rp-botao" onClick={() => marcar([...marcados], false)} disabled={ocupado}>
                  Desmarcar
                </button>
              )}
              <button
                type="button"
                className="rp-botao ex-botao-excluir"
                onClick={() => setConfirmando(true)}
                disabled={marcados.size === 0 || ocupado}
              >
                Excluir marcados
              </button>
            </span>
          </div>

          {confirmando && (
            <div className="rp-faixa rp-faixa-erro">
              <div>
                <strong>
                  Excluir {marcados.size} anúncio(s) da {nomeDaLoja}? Isso não pode ser desfeito.
                </strong>
                {ativos > 0 && <div>{ativos} deles estão ATIVOS (vendendo agora).</div>}
                {comVendas > 0 && <div>{comVendas} deles já tiveram vendas.</div>}
                {semConferir > 0 && <div>{semConferir} não foram abertos na tela (sem conferir vendas).</div>}
                <div className="ex-filtros">
                  <input
                    type="text"
                    className="ex-entrada"
                    placeholder="Digite EXCLUIR"
                    value={palavra}
                    onChange={(e) => setPalavra(e.target.value)}
                  />
                  <button
                    type="button"
                    className="rp-botao ex-botao-excluir"
                    onClick={excluir}
                    disabled={palavra.trim().toUpperCase() !== "EXCLUIR"}
                  >
                    Excluir de vez
                  </button>
                  <button type="button" className="rp-botao" onClick={() => setConfirmando(false)}>
                    Cancelar
                  </button>
                </div>
              </div>
            </div>
          )}

          {linhas.length === 0 ? (
            <div className="rp-vazio">Nenhum anúncio nesta página.</div>
          ) : (
            <div className="ex-rolagem">
              <table className="ex-tabela">
                <thead>
                  <tr>
                    <th>
                      <input
                        type="checkbox"
                        checked={paginaToda}
                        onChange={(e) => marcar(daPagina, e.target.checked)}
                        aria-label="Marcar a página"
                        disabled={ocupado}
                      />
                    </th>
                    <th></th>
                    <th>Anúncio</th>
                    <th>SKU</th>
                    <th>Preço</th>
                    <th>Situação</th>
                    <th>Estoque</th>
                    <th>Vendidos</th>
                  </tr>
                </thead>
                <tbody>
                  {linhas.map((l) => (
                    <tr key={l.itemId}>
                      <td>
                        <input
                          type="checkbox"
                          checked={marcados.has(l.itemId)}
                          onChange={(e) => marcar([l.itemId], e.target.checked)}
                          aria-label={`Marcar ${l.itemId}`}
                          disabled={ocupado}
                        />
                      </td>
                      <td>{l.foto && <img src={l.foto} alt="" />}</td>
                      <td className="ex-titulo">
                        {l.titulo}
                        <div className="rp-mudo">
                          {l.link ? (
                            <a href={l.link} target="_blank" rel="noreferrer">
                              {l.itemId}
                            </a>
                          ) : (
                            l.itemId
                          )}
                        </div>
                      </td>
                      <td>{l.sku ?? "—"}</td>
                      <td>{l.preco === null ? "—" : moeda.format(l.preco)}</td>
                      <td>{ROTULO_SITUACAO[l.situacao] ?? l.situacao}</td>
                      <td>{l.estoque}</td>
                      <td className={l.vendidos > 0 ? "ex-vendeu" : undefined}>{l.vendidos}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {totalPaginas > 1 && lojaDaLista !== null && (
            <div className="ex-filtros">
              <button type="button" className="rp-botao" onClick={() => abrirPagina(lojaDaLista, codigos, pagina - 1)} disabled={pagina === 0 || ocupado}>
                Anterior
              </button>
              <span>
                Página {pagina + 1} de {totalPaginas}
              </span>
              <button type="button" className="rp-botao" onClick={() => abrirPagina(lojaDaLista, codigos, pagina + 1)} disabled={pagina + 1 >= totalPaginas || ocupado}>
                Próxima
              </button>
            </div>
          )}
        </div>
      )}

      {historico.length > 0 && (
        <div className="rp-cartao ex-rolagem">
          <strong>Últimas exclusões</strong>
          <table className="ex-tabela">
            <thead>
              <tr>
                <th>Quando</th>
                <th>Loja</th>
                <th>Anúncio</th>
                <th>SKU</th>
                <th>Resultado</th>
              </tr>
            </thead>
            <tbody>
              {historico.map((h) => (
                <tr key={h.id}>
                  <td>{new Date(h.criadoEm).toLocaleString("pt-BR")}</td>
                  <td>{h.lojaNome}</td>
                  <td className="ex-titulo">
                    {h.titulo ?? h.itemId}
                    <div className="rp-mudo">{h.itemId}</div>
                  </td>
                  <td>{h.sku ?? "—"}</td>
                  <td title={h.erro ?? undefined}>{h.resultado}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
