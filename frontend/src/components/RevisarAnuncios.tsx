import { useEffect, useMemo, useRef, useState } from "react";
import { fetchLojas, type Loja } from "../api/lojas";
import { fetchMargens, type MargemDaCentral } from "../api/centralPromocoes";
import {
  fetchResumoDaRevisao,
  fetchPausadosPorPreco,
  fetchModerados,
  fetchSemEstoque,
  reativarPorPreco,
  reporEstoque,
  fetchHistoricoDeRevisao,
  type LinhaDeRevisao,
  type ListaPorPreco,
  type ResumoDaRevisao,
  type ResultadoDaRevisao,
  type HistoricoDeRevisao,
} from "../api/revisarAnuncios";
import "./Repricing.css";
import "./ExcluirAnuncios.css";
import "./RevisarAnuncios.css";

const moeda = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
const POR_PAGINA = 50;
// Anúncios por pedido de gravação (o servidor aceita até 10).
const LEVA = 10;
const ESTOQUE_MAXIMO = 99999;

type Aba = "preco" | "estoque";
// Recorte da lista de preço pela comparação com a Tabela de Preços.
type Recorte = "" | "igual" | "diferente" | "sem_tabela";

const NOME_DA_ACAO: Record<string, string> = { reativou_preco: "Reativou (preço conferido)", repos_estoque: "Repôs o estoque" };

function comparaComTabela(l: LinhaDeRevisao): Recorte {
  if (l.precoTabela === null || l.preco === null) return "sem_tabela";
  return Math.abs(l.preco - l.precoTabela) < 0.005 ? "igual" : "diferente";
}

function quantidadeDe(texto: string | undefined): number | null {
  const n = Number((texto ?? "").trim());
  return Number.isInteger(n) && n >= 1 && n <= ESTOQUE_MAXIMO ? n : null;
}

export function RevisarAnuncios() {
  const [lojas, setLojas] = useState<Loja[]>([]);
  const [lojaId, setLojaId] = useState<number | "">("");
  const [aba, setAba] = useState<Aba>("preco");
  const [resumo, setResumo] = useState<ResumoDaRevisao | null>(null);
  const [porPreco, setPorPreco] = useState<ListaPorPreco | null>(null);
  const [semEstoque, setSemEstoque] = useState<LinhaDeRevisao[] | null>(null);
  const [marcados, setMarcados] = useState<Set<string>>(new Set());
  const [busca, setBusca] = useState("");
  const [recorte, setRecorte] = useState<Recorte>("");
  const [pagina, setPagina] = useState(0);
  // Estoque novo digitado em cada anúncio, e o valor pra preencher em vários.
  const [quantidades, setQuantidades] = useState<Record<string, string>>({});
  const [quantidadeGeral, setQuantidadeGeral] = useState("");
  const [margens, setMargens] = useState<Record<string, MargemDaCentral>>({});
  const [confirmando, setConfirmando] = useState(false);
  const [carregando, setCarregando] = useState(false);
  const [progresso, setProgresso] = useState<{ feitos: number; total: number } | null>(null);
  const [resultados, setResultados] = useState<{ certos: number; avisos: ResultadoDaRevisao[]; falhas: ResultadoDaRevisao[] } | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [historico, setHistorico] = useState<HistoricoDeRevisao[]>([]);
  // Quantos anúncios da relação em planilha já foram lidos (null = parado).
  const [baixando, setBaixando] = useState<number | null>(null);
  const parar = useRef(false);
  // Descarta respostas de uma loja que a pessoa já trocou.
  const pedidoAtual = useRef(0);

  function recarregarHistorico() {
    fetchHistoricoDeRevisao().then(setHistorico).catch(() => undefined);
  }

  useEffect(() => {
    fetchLojas()
      .then(setLojas)
      .catch(() => setErro("Não consegui carregar as lojas."));
    recarregarHistorico();
  }, []);

  function limparSelecao() {
    setMarcados(new Set());
    setBusca("");
    setRecorte("");
    setPagina(0);
    setConfirmando(false);
  }

  async function carregar(loja: number, qual: Aba) {
    const pedido = ++pedidoAtual.current;
    setCarregando(true);
    setErro(null);
    limparSelecao();
    try {
      if (qual === "preco") {
        const lista = await fetchPausadosPorPreco(loja);
        if (pedido === pedidoAtual.current) setPorPreco(lista);
      } else {
        const lista = await fetchSemEstoque(loja);
        if (pedido === pedidoAtual.current) setSemEstoque(lista);
      }
      fetchResumoDaRevisao(loja)
        .then((r) => pedido === pedidoAtual.current && setResumo(r))
        .catch(() => undefined);
    } catch (err) {
      if (pedido === pedidoAtual.current) setErro(err instanceof Error ? err.message : "Falha ao ler os anúncios.");
    } finally {
      if (pedido === pedidoAtual.current) setCarregando(false);
    }
  }

  // Planilha com os pausados por outro motivo (política de envio etc.). Só leitura.
  async function baixarRelacao() {
    if (lojaId === "" || !porPreco) return;
    const loja = lojaId;
    const nomeDaLoja = lojas.find((l) => l.id === loja)?.nome ?? `loja ${loja}`;
    setErro(null);
    setBaixando(0);
    try {
      const linhas: string[][] = [];
      let lidos = 0;
      for (const grupo of porPreco.outrosMotivos) {
        for (let i = 0; i < grupo.ids.length; i += 100) {
          const ids = grupo.ids.slice(i, i + 100);
          const dados = new Map((await fetchModerados(loja, ids)).map((l) => [l.itemId, l]));
          for (const id of ids) {
            const l = dados.get(id);
            linhas.push([
              id,
              l?.titulo ?? "",
              l?.sku ?? "",
              l?.preco == null ? "" : l.preco.toFixed(2).replace(".", ","),
              l ? String(l.estoque) : "",
              l ? String(l.vendidos) : "",
              grupo.motivo,
              l?.link ?? "",
            ]);
          }
          lidos += ids.length;
          setBaixando(lidos);
        }
      }
      const cabecalho = ["Código", "Título", "SKU", "Preço", "Estoque", "Vendidos", "Motivo da pausa", "Link"];
      const texto = [cabecalho, ...linhas].map((l) => l.map((c) => `"${c.replace(/"/g, '""')}"`).join(";")).join("\r\n");
      // BOM na frente: sem ele o Excel abre os acentos trocados.
      const link = document.createElement("a");
      link.href = URL.createObjectURL(new Blob(["\ufeff" + texto], { type: "text/csv;charset=utf-8" }));
      link.download = `pausados-${nomeDaLoja.toLowerCase().replace(/\s+/g, "-")}.csv`;
      link.click();
      URL.revokeObjectURL(link.href);
    } catch (err) {
      setErro(err instanceof Error ? err.message : "Falha ao montar a relação.");
    } finally {
      setBaixando(null);
    }
  }

  function escolherLoja(valor: string) {
    const nova = valor ? Number(valor) : "";
    setLojaId(nova);
    setResumo(null);
    setPorPreco(null);
    setSemEstoque(null);
    setQuantidades({});
    setMargens({});
    setResultados(null);
    if (nova === "") {
      pedidoAtual.current++;
      limparSelecao();
      return;
    }
    void carregar(nova, aba);
  }

  function trocarAba(nova: Aba) {
    setAba(nova);
    setResultados(null);
    limparSelecao();
    if (lojaId !== "" && (nova === "preco" ? porPreco === null : semEstoque === null)) void carregar(lojaId, nova);
  }

  const base = aba === "preco" ? (porPreco?.linhas ?? null) : semEstoque;

  const filtradas = useMemo(() => {
    const termo = busca.trim().toLowerCase();
    return (base ?? []).filter((l) => {
      if (aba === "preco" && recorte && comparaComTabela(l) !== recorte) return false;
      if (!termo) return true;
      return l.titulo.toLowerCase().includes(termo) || l.itemId.toLowerCase().includes(termo) || (l.sku ?? "").toLowerCase().includes(termo);
    });
  }, [base, busca, recorte, aba]);

  const totalPaginas = Math.max(1, Math.ceil(filtradas.length / POR_PAGINA));
  const paginaAtual = Math.min(pagina, totalPaginas - 1);
  const visiveis = filtradas.slice(paginaAtual * POR_PAGINA, (paginaAtual + 1) * POR_PAGINA);
  // No Full o estoque não se repõe por aqui: esses não dá pra marcar.
  const marcavel = (l: LinhaDeRevisao) => aba === "preco" || !l.full;
  const marcaveis = filtradas.filter(marcavel);
  const todosMarcados = marcaveis.length > 0 && marcaveis.every((l) => marcados.has(l.itemId));
  const listaMarcados = (base ?? []).filter((l) => marcados.has(l.itemId));

  // Margem (com frete) das linhas de preço que estão na tela.
  const chaveDaMargem = (l: LinhaDeRevisao) => `${l.itemId}|${(l.preco ?? 0).toFixed(2)}`;
  const semMargem = aba === "preco" ? visiveis.filter((l) => l.preco !== null && !(chaveDaMargem(l) in margens)) : [];
  const assinaturaDasMargens = semMargem.map(chaveDaMargem).join(";");
  useEffect(() => {
    if (lojaId === "" || semMargem.length === 0) return;
    const loja = lojaId;
    const pedidos = semMargem.map((l) => ({ itemId: l.itemId, preco: l.preco as number }));
    fetchMargens(loja, pedidos)
      .then((lista) =>
        setMargens((atual) => {
          const novo = { ...atual };
          for (const m of lista) novo[`${m.itemId}|${m.preco.toFixed(2)}`] = m;
          return novo;
        })
      )
      .catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [assinaturaDasMargens, lojaId]);

  function marcar(ids: string[], ligado: boolean) {
    setMarcados((m) => {
      const novo = new Set(m);
      for (const id of ids) {
        if (ligado) novo.add(id);
        else novo.delete(id);
      }
      return novo;
    });
    setConfirmando(false);
  }

  function preencherQuantidade() {
    if (quantidadeDe(quantidadeGeral) === null) {
      setErro(`Digite um estoque inteiro de 1 a ${ESTOQUE_MAXIMO} pra preencher nos marcados.`);
      return;
    }
    setErro(null);
    setQuantidades((q) => {
      const novo = { ...q };
      for (const l of listaMarcados) novo[l.itemId] = quantidadeGeral.trim();
      return novo;
    });
    setConfirmando(false);
  }

  const semQuantidade = aba === "estoque" ? listaMarcados.filter((l) => quantidadeDe(quantidades[l.itemId]) === null).length : 0;
  const prontos = listaMarcados.length > 0 && semQuantidade === 0;

  async function gravar() {
    if (lojaId === "" || !prontos) return;
    const loja = lojaId;
    const fila = listaMarcados;
    const certos = new Set<string>();
    const avisos: ResultadoDaRevisao[] = [];
    const falhas: ResultadoDaRevisao[] = [];
    parar.current = false;
    setErro(null);
    setResultados(null);
    setConfirmando(false);
    setProgresso({ feitos: 0, total: fila.length });
    try {
      for (let i = 0; i < fila.length && !parar.current; i += LEVA) {
        const leva = fila.slice(i, i + LEVA);
        const respostas =
          aba === "preco"
            ? await reativarPorPreco(
                loja,
                leva.map((l) => ({ itemId: l.itemId, preco: l.preco as number }))
              )
            : await reporEstoque(
                loja,
                leva.map((l) => ({ itemId: l.itemId, quantidade: quantidadeDe(quantidades[l.itemId]) as number }))
              );
        for (const r of respostas) {
          if (!r.ok) falhas.push(r);
          else {
            certos.add(r.itemId);
            if (r.aviso) avisos.push(r);
          }
        }
        setProgresso({ feitos: Math.min(i + LEVA, fila.length), total: fila.length });
      }
    } catch (err) {
      setErro(
        `${err instanceof Error ? err.message : "Falha ao gravar."} ${fila.length - certos.size - falhas.length} anúncio(s) não chegaram a ser enviados e continuam como estavam.`
      );
    }
    setProgresso(null);
    setResultados({ certos: certos.size, avisos, falhas });
    // Quem foi resolvido sai da lista; quem falhou continua nela, marcado.
    if (aba === "preco") setPorPreco((p) => (p ? { ...p, linhas: p.linhas.filter((l) => !certos.has(l.itemId)) } : p));
    else setSemEstoque((lista) => lista?.filter((l) => !certos.has(l.itemId)) ?? lista);
    setMarcados((m) => new Set([...m].filter((id) => !certos.has(id))));
    recarregarHistorico();
    fetchResumoDaRevisao(loja)
      .then(setResumo)
      .catch(() => undefined);
  }

  const nomeDaLoja = lojas.find((l) => l.id === lojaId)?.nome ?? "";
  const ocupado = carregando || progresso !== null;
  const contagemDoRecorte = (r: Recorte) => (porPreco?.linhas ?? []).filter((l) => !r || comparaComTabela(l) === r).length;
  const foraDaTabela = aba === "preco" ? listaMarcados.filter((l) => comparaComTabela(l) === "diferente").length : 0;
  const semTabela = aba === "preco" ? listaMarcados.filter((l) => comparaComTabela(l) === "sem_tabela").length : 0;
  const comPrejuizo = aba === "preco" ? listaMarcados.filter((l) => (margens[chaveDaMargem(l)]?.margem ?? 0) < 0).length : 0;
  const comCores = aba === "estoque" ? listaMarcados.filter((l) => l.variacoes > 0).length : 0;
  const tambemPausados = aba === "estoque" ? listaMarcados.filter((l) => l.pausadoPelaLoja).length : 0;
  const erroDe = new Map((resultados?.falhas ?? []).map((r) => [r.itemId, r.erro ?? "Recusado."]));

  return (
    <div className="rp ex">
      <header className="rp-cabecalho">
        <div>
          <span className="rp-eyebrow">Mercado Livre</span>
          <h1>Revisar anúncios</h1>
          <p>
            Os anúncios que o Mercado Livre parou por mudança atípica de preço ou por falta de estoque, pra resolver daqui pela API oficial.
            Nada muda sem você confirmar.
          </p>
        </div>
      </header>

      <div className="rp-cartao">
        <div className="ex-filtros">
          <select className="ex-entrada" value={lojaId} onChange={(e) => escolherLoja(e.target.value)} aria-label="Loja" disabled={ocupado}>
            <option value="">Escolha a loja…</option>
            {lojas.map((l) => (
              <option key={l.id} value={l.id}>
                {l.nome}
              </option>
            ))}
          </select>
          {lojaId !== "" && (
            <button type="button" className="rp-botao" onClick={() => void carregar(lojaId, aba)} disabled={ocupado}>
              Atualizar a lista
            </button>
          )}
        </div>
        {resumo && (
          <p className="rp-mudo rv-nota">
            Nessa loja há {resumo.pausados.toLocaleString("pt-BR")} anúncios pausados ({resumo.pausadosComPenalidade.toLocaleString("pt-BR")} deles com
            penalidade do Mercado Livre) e {resumo.inativosParaRevisar.toLocaleString("pt-BR")} “inativos para revisar”. Esses últimos são quase todos
            sugestão de catálogo, e o Mercado Livre não tem comando pra resolver por sistema: só no site dele.
          </p>
        )}
      </div>

      {lojaId !== "" && (
        <nav className="rp-abas" role="tablist" aria-label="Motivo da pausa">
          <button type="button" role="tab" aria-selected={aba === "preco"} className={aba === "preco" ? "rp-aba-ativa" : ""} onClick={() => trocarAba("preco")} disabled={ocupado}>
            Preço atípico{porPreco ? ` (${porPreco.linhas.length})` : ""}
          </button>
          <button type="button" role="tab" aria-selected={aba === "estoque"} className={aba === "estoque" ? "rp-aba-ativa" : ""} onClick={() => trocarAba("estoque")} disabled={ocupado}>
            Sem estoque{semEstoque ? ` (${semEstoque.length})` : ""}
          </button>
        </nav>
      )}

      {erro && (
        <div className="rp-faixa rp-faixa-erro" role="alert">
          {erro}
        </div>
      )}
      {carregando && <div className="rp-vazio">Lendo os anúncios parados… em loja grande leva um pouco.</div>}

      {progresso && (
        <div className="rp-faixa rp-faixa-aviso" role="status">
          <span>
            Gravando no Mercado Livre: {progresso.feitos} de {progresso.total}. Não feche esta tela.
          </span>
          <button type="button" className="rp-botao" onClick={() => (parar.current = true)}>
            Parar depois desta leva
          </button>
        </div>
      )}

      {resultados && (
        <div className={`rp-faixa ${resultados.falhas.length > 0 || resultados.avisos.length > 0 ? "rp-faixa-aviso" : "rp-faixa-ok"}`}>
          <div className="ex-erros">
            <strong>
              {resultados.certos} {resultados.certos === 1 ? "anúncio resolvido" : "anúncios resolvidos"}
              {resultados.falhas.length > 0 ? `, ${resultados.falhas.length} não ${resultados.falhas.length === 1 ? "foi" : "foram"} (continuam na lista, com o motivo)` : ""}.
            </strong>
            {resultados.avisos.map((r) => (
              <div key={r.itemId}>
                {r.itemId}: {r.aviso}
              </div>
            ))}
            {resultados.falhas.slice(0, 8).map((r) => (
              <div key={r.itemId}>
                {r.itemId}: {r.erro}
              </div>
            ))}
            {resultados.falhas.length > 8 && <div>e mais {resultados.falhas.length - 8} (veja em cada linha)</div>}
          </div>
        </div>
      )}

      {aba === "preco" && porPreco && !carregando && (porPreco.outrosMotivos.length > 0 || porPreco.semLeitura > 0) && (
        <p className="rp-mudo rv-nota">
          Ficaram de fora desta lista, porque a pausa é por outro motivo:{" "}
          {porPreco.outrosMotivos.map((o) => `${o.quantos} · ${o.motivo.replace(/\.$/, "")}`).join("; ")}
          {porPreco.semLeitura > 0 && `${porPreco.outrosMotivos.length > 0 ? "; " : ""}${porPreco.semLeitura} que não consegui ler agora (atualize a lista)`}.{" "}
          {porPreco.outrosMotivos.length > 0 && (
            <button type="button" className="rp-botao" onClick={() => void baixarRelacao()} disabled={baixando !== null}>
              {baixando === null ? "Baixar a relação desses em planilha" : `Montando a planilha… ${baixando} lidos`}
            </button>
          )}
        </p>
      )}

      {base !== null && !carregando && (
        <div className="rp-cartao">
          <div className="ex-barra">
            <span className="ex-filtros">
              <input
                type="search"
                className="ex-entrada"
                placeholder="Filtrar por título, SKU ou código"
                value={busca}
                onChange={(e) => {
                  setBusca(e.target.value);
                  setPagina(0);
                }}
                aria-label="Filtrar"
              />
              <span>
                <strong>{filtradas.length.toLocaleString("pt-BR")}</strong> anúncio(s) · {nomeDaLoja} · {marcados.size} marcado(s)
              </span>
            </span>
            <span className="ex-filtros">
              {marcaveis.length > 0 && (
                <button type="button" className="rp-botao" onClick={() => marcar(marcaveis.map((l) => l.itemId), !todosMarcados)} disabled={ocupado}>
                  {todosMarcados ? "Desmarcar todos" : `Marcar os ${marcaveis.length.toLocaleString("pt-BR")}`}
                </button>
              )}
              <button type="button" className="rp-botao rp-botao-primario" onClick={() => setConfirmando(true)} disabled={!prontos || ocupado}>
                {aba === "preco" ? "O preço está certo, reativar" : "Repor estoque e reativar"}
                {listaMarcados.length > 0 ? ` (${listaMarcados.length})` : ""}
              </button>
            </span>
          </div>

          {aba === "preco" && (
            <div className="ex-filtros rv-recortes">
              <span className="rp-mudo">Mostrar:</span>
              {(
                [
                  ["", "Todos"],
                  ["igual", "Preço igual ao da tabela"],
                  ["diferente", "Diferente da tabela"],
                  ["sem_tabela", "Sem preço de tabela"],
                ] as [Recorte, string][]
              ).map(([r, rotulo]) => (
                <button
                  key={rotulo}
                  type="button"
                  className={`rp-chip ${recorte === r ? "rp-chip-ativo" : ""}`}
                  onClick={() => {
                    // Trocar o recorte desmarca: senão ficaria marcado, fora da vista, um anúncio escolhido em outro recorte.
                    setRecorte(r);
                    setMarcados(new Set());
                    setPagina(0);
                    setConfirmando(false);
                  }}
                  disabled={ocupado}
                >
                  {rotulo}
                  <span>{contagemDoRecorte(r).toLocaleString("pt-BR")}</span>
                </button>
              ))}
            </div>
          )}

          {aba === "estoque" && (
            <div className="ex-filtros rv-recortes">
              <span className="rp-mudo">Estoque pros marcados:</span>
              <input
                type="text"
                inputMode="numeric"
                className="ex-entrada rv-quantidade"
                placeholder="ex.: 500"
                value={quantidadeGeral}
                onChange={(e) => setQuantidadeGeral(e.target.value)}
                aria-label="Estoque para os marcados"
                disabled={ocupado}
              />
              <button type="button" className="rp-botao" onClick={preencherQuantidade} disabled={ocupado || listaMarcados.length === 0 || !quantidadeGeral.trim()}>
                Preencher nos marcados
              </button>
              {semQuantidade > 0 && (
                <small className="rp-texto-ruim">
                  {semQuantidade} marcado(s) sem estoque válido: preencha pra poder gravar.
                </small>
              )}
            </div>
          )}

          {confirmando && (
            <div className="rp-faixa rp-faixa-aviso">
              <div>
                {aba === "preco" ? (
                  <>
                    <strong>
                      Confirma reativar {listaMarcados.length} anúncio(s) da {nomeDaLoja}? Eles voltam a vender no preço que está na tela.
                    </strong>
                    {foraDaTabela > 0 && <div>{foraDaTabela} estão com preço diferente do da Tabela de Preços.</div>}
                    {semTabela > 0 && <div>{semTabela} não têm preço de tabela pra comparar.</div>}
                    {comPrejuizo > 0 && (
                      <div>
                        <b className="rp-texto-ruim">{comPrejuizo} ficam com margem estimada negativa nesse preço.</b>
                      </div>
                    )}
                  </>
                ) : (
                  <>
                    <strong>
                      Confirma repor o estoque de {listaMarcados.length} anúncio(s) da {nomeDaLoja}? Com estoque, o Mercado Livre põe eles pra vender de novo.
                    </strong>
                    {comCores > 0 && <div>{comCores} têm cores dentro: só as cores zeradas recebem a quantidade.</div>}
                    {tambemPausados > 0 && <div>{tambemPausados} também foram pausados pela loja e vão continuar pausados, só com o estoque reposto.</div>}
                  </>
                )}
                <div className="ex-filtros">
                  <button type="button" className="rp-botao rp-botao-primario" onClick={() => void gravar()}>
                    Sim, gravar agora
                  </button>
                  <button type="button" className="rp-botao" onClick={() => setConfirmando(false)}>
                    Cancelar
                  </button>
                </div>
              </div>
            </div>
          )}

          {visiveis.length === 0 ? (
            <div className="rp-vazio">
              {(base ?? []).length === 0
                ? aba === "preco"
                  ? "Nenhum anúncio dessa loja está pausado por mudança atípica de preço."
                  : "Nenhum anúncio dessa loja está pausado por falta de estoque."
                : "Nenhum anúncio passa nesse filtro."}
            </div>
          ) : (
            <div className="ex-rolagem">
              <table className="ex-tabela">
                <thead>
                  <tr>
                    <th>
                      <input
                        type="checkbox"
                        checked={todosMarcados}
                        onChange={(e) => marcar(marcaveis.map((l) => l.itemId), e.target.checked)}
                        aria-label="Marcar todos"
                        disabled={ocupado}
                      />
                    </th>
                    <th></th>
                    <th>Anúncio</th>
                    <th>SKU</th>
                    {aba === "preco" ? (
                      <>
                        <th>Preço atual</th>
                        <th>Tabela</th>
                        <th>Margem estimada</th>
                        <th>Pausado em</th>
                        <th>Última troca pelo painel</th>
                      </>
                    ) : (
                      <>
                        <th>Preço</th>
                        <th title="Total de vendas do anúncio, segundo o Mercado Livre">Vendidos</th>
                        <th>Observação</th>
                        <th>Estoque novo</th>
                      </>
                    )}
                  </tr>
                </thead>
                <tbody>
                  {visiveis.map((l) => {
                    const comparacao = comparaComTabela(l);
                    const margem = margens[chaveDaMargem(l)];
                    const falhou = erroDe.get(l.itemId);
                    return (
                      <tr key={l.itemId}>
                        <td>
                          <input
                            type="checkbox"
                            checked={marcados.has(l.itemId)}
                            onChange={(e) => marcar([l.itemId], e.target.checked)}
                            aria-label={`Marcar ${l.itemId}`}
                            disabled={ocupado || !marcavel(l)}
                          />
                        </td>
                        <td>{l.foto && <img src={l.foto} alt="" loading="lazy" />}</td>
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
                          {falhou && <div className="rp-texto-ruim">{falhou}</div>}
                        </td>
                        <td>{l.sku ?? "—"}</td>
                        {aba === "preco" ? (
                          <>
                            <td>
                              <b>{l.preco === null ? "—" : moeda.format(l.preco)}</b>
                            </td>
                            <td>
                              {l.precoTabela === null ? (
                                <span className="rp-mudo">—</span>
                              ) : (
                                <>
                                  {moeda.format(l.precoTabela)}
                                  <div className={comparacao === "igual" ? "rp-mudo" : "rp-texto-ruim"}>
                                    {comparacao === "igual"
                                      ? "igual"
                                      : `${moeda.format(Math.abs((l.preco ?? 0) - l.precoTabela))} ${(l.preco ?? 0) > l.precoTabela ? "acima" : "abaixo"}`}
                                  </div>
                                </>
                              )}
                            </td>
                            <td>
                              {!margem ? (
                                <span className="rp-mudo">calculando…</span>
                              ) : margem.margem === null ? (
                                <span className="rp-mudo">{margem.custo === null ? "sem custo na planilha" : "—"}</span>
                              ) : (
                                <span className={margem.margem < 0 ? "rp-texto-ruim" : ""}>
                                  <b>{moeda.format(margem.margem)}</b> · {(margem.percentual ?? 0).toFixed(1).replace(".", ",")}%
                                </span>
                              )}
                            </td>
                            <td>{l.moderadoEm ? new Date(l.moderadoEm).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" }) : "—"}</td>
                            <td>
                              {l.ultimaTroca ? (
                                <>
                                  {l.ultimaTroca.precoAntes === null ? "—" : moeda.format(l.ultimaTroca.precoAntes)} →{" "}
                                  {l.ultimaTroca.precoDepois === null ? "—" : moeda.format(l.ultimaTroca.precoDepois)}
                                  <div className="rp-mudo">
                                    {l.ultimaTroca.usuarioNome ?? "—"} · {new Date(l.ultimaTroca.criadoEm).toLocaleDateString("pt-BR")}
                                  </div>
                                </>
                              ) : (
                                <span className="rp-mudo" title="A mudança de preço não foi feita pela aba Preço do painel">
                                  não foi pelo painel
                                </span>
                              )}
                            </td>
                          </>
                        ) : (
                          <>
                            <td>{l.preco === null ? "—" : moeda.format(l.preco)}</td>
                            <td className={l.vendidos > 0 ? "ex-vendeu" : undefined}>{l.vendidos}</td>
                            <td>
                              {l.full && <div className="rp-texto-ruim">Full: só volta enviando mercadoria</div>}
                              {l.pausadoPelaLoja && <div>também pausado pela loja</div>}
                              {l.variacoes > 0 && <div className="rp-mudo">{l.variacoes} cores dentro</div>}
                              {!l.full && !l.pausadoPelaLoja && l.variacoes === 0 && <span className="rp-mudo">—</span>}
                            </td>
                            <td>
                              <input
                                type="text"
                                inputMode="numeric"
                                className="ex-entrada rv-quantidade"
                                placeholder="—"
                                value={quantidades[l.itemId] ?? ""}
                                onChange={(e) => {
                                  const valor = e.target.value;
                                  setQuantidades((q) => ({ ...q, [l.itemId]: valor }));
                                  // Digitar o estoque já marca o anúncio.
                                  if (valor.trim() && !l.full) marcar([l.itemId], true);
                                  setConfirmando(false);
                                }}
                                aria-label={`Estoque novo de ${l.itemId}`}
                                disabled={ocupado || l.full}
                              />
                            </td>
                          </>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {totalPaginas > 1 && (
            <div className="ex-filtros">
              <button type="button" className="rp-botao" onClick={() => setPagina(paginaAtual - 1)} disabled={paginaAtual === 0}>
                Anterior
              </button>
              <span>
                Página {paginaAtual + 1} de {totalPaginas}
              </span>
              <button type="button" className="rp-botao" onClick={() => setPagina(paginaAtual + 1)} disabled={paginaAtual + 1 >= totalPaginas}>
                Próxima
              </button>
            </div>
          )}

          {aba === "preco" && (
            <p className="rp-mudo rv-nota">
              Se o preço de algum estiver errado, corrija antes na aba Preço do Editar anúncio e depois volte aqui pra reativar.
            </p>
          )}
        </div>
      )}

      {historico.length > 0 && (
        <div className="rp-cartao ex-rolagem">
          <strong>Últimas revisões feitas por aqui</strong>
          <table className="ex-tabela">
            <thead>
              <tr>
                <th>Quando</th>
                <th>Quem</th>
                <th>Loja</th>
                <th>Anúncio</th>
                <th>O que foi feito</th>
                <th>Detalhe</th>
              </tr>
            </thead>
            <tbody>
              {historico.map((h) => (
                <tr key={h.id}>
                  <td>{new Date(h.criadoEm).toLocaleString("pt-BR")}</td>
                  <td>{h.usuarioNome ?? "—"}</td>
                  <td>{h.lojaNome}</td>
                  <td className="ex-titulo">
                    {h.titulo ?? h.itemId}
                    <div className="rp-mudo">{h.itemId}</div>
                  </td>
                  <td>
                    {NOME_DA_ACAO[h.acao] ?? h.acao}
                    {h.resultado === "parcial" && <div className="rp-mudo">continuou pausado</div>}
                  </td>
                  <td>{h.detalhe ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
