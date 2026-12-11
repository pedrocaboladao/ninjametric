import { useEffect, useMemo, useRef, useState } from "react";
import { fetchLojas, type Loja } from "../api/lojas";
import { podeExcluirNaLoja } from "../constants/modulos";
import type { Usuario } from "../types/usuarios";
import {
  fetchCodigos,
  fetchDetalhes,
  fetchVendasDaLoja,
  excluirLote,
  fetchHistoricoExclusoes,
  type Situacao,
  type LinhaExclusao,
  type VendasDaLoja,
  type ResultadoExclusao,
  type HistoricoExclusao,
} from "../api/excluirAnuncios";
import "./Repricing.css";
import "./ExcluirAnuncios.css";

const moeda = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
const POR_PAGINA = 50;
const POR_LOTE = 5;
// Anúncios por pedido de leitura (o servidor aceita até 50) e pedidos ao mesmo tempo.
const POR_LEITURA = 50;
const LEITURAS_JUNTAS = 3;
// Lista até esse tamanho é lida inteira sozinha; acima disso a pessoa pede.
const LER_SOZINHO_ATE = 150;
// Quem vendeu nesses últimos dias ganha um aviso próprio na confirmação.
const DIAS_DE_VENDA_RECENTE = 30;

// O que buscar: uma situação só ou várias juntas.
type Busca = Situacao | "desativados" | "nao_encerrados";

const BUSCAS: { valor: Busca; rotulo: string; situacoes: Situacao[] }[] = [
  { valor: "closed", rotulo: "Encerrados", situacoes: ["closed"] },
  { valor: "paused", rotulo: "Pausados", situacoes: ["paused"] },
  { valor: "inactive", rotulo: "Inativos", situacoes: ["inactive"] },
  { valor: "desativados", rotulo: "Pausados e inativos", situacoes: ["paused", "inactive"] },
  { valor: "active", rotulo: "Ativos", situacoes: ["active"] },
  { valor: "nao_encerrados", rotulo: "Ativos, pausados e inativos", situacoes: ["active", "paused", "inactive"] },
];

const ROTULO_SITUACAO: Record<string, string> = {
  active: "Ativo",
  paused: "Pausado",
  closed: "Encerrado",
  inactive: "Inativo",
  under_review: "Em revisão",
};

const ROTULO_ENVIO: Record<LinhaExclusao["envio"], string> = {
  mercado_envios: "Mercado Envios",
  a_combinar: "A combinar",
  outro: "Frete próprio",
};

interface Filtros {
  situacao: "" | Situacao;
  envio: "" | LinhaExclusao["envio"];
  // Sem venda há N meses (0 = não filtra). Só vale dentro do histórico que o painel tem.
  semVendaMeses: number;
  // Criado há mais de N meses (0 = não filtra).
  criadoHaMeses: number;
  nuncaVendeu: boolean;
  semEstoque: boolean;
  pausa: "" | "falta_estoque" | "pelo_vendedor" | "sem_motivo";
  tabela: "" | "fora" | "sem_sku";
  // SKU que aparece em mais de um anúncio desta lista.
  repetido: boolean;
}

const SEM_FILTRO: Filtros = {
  situacao: "",
  envio: "",
  semVendaMeses: 0,
  criadoHaMeses: 0,
  nuncaVendeu: false,
  semEstoque: false,
  pausa: "",
  tabela: "",
  repetido: false,
};

function somarDias(dia: string, n: number): string {
  const d = new Date(`${dia}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function hojeNoBrasil(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date());
}

// "2026-09-12" -> "12/09/26"
function diaCurto(dia: string): string {
  const [ano, mes, d] = dia.split("-");
  return `${d}/${mes}/${ano.slice(2)}`;
}

// Mesmo critério do servidor pra comparar SKU: sem acento, maiúsculas, sem hífen, espaço e barra.
function skuNormal(sku: string): string {
  return sku
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toUpperCase()
    .replace(/[-\s/]/g, "");
}

export function ExcluirAnuncios({ usuario }: { usuario: Usuario }) {
  const [lojas, setLojas] = useState<Loja[]>([]);
  const [lojaId, setLojaId] = useState<number | "">("");
  const [busca, setBusca] = useState<Busca>("closed");
  const [sku, setSku] = useState("");
  const [colados, setColados] = useState("");
  // Loja da lista que está na tela: trocar o seletor não muda o que será excluído.
  const [lojaDaLista, setLojaDaLista] = useState<number | null>(null);
  const [buscaDaLista, setBuscaDaLista] = useState<Busca | "colados">("closed");
  const [codigos, setCodigos] = useState<string[] | null>(null);
  const [pagina, setPagina] = useState(0);
  const [marcados, setMarcados] = useState<Set<string>>(new Set());
  // O que já foi lido de cada anúncio, e os códigos que o Mercado Livre não
  // devolveu (não existe, é de outra loja ou já foi excluído). Os "ref" são a
  // mesma coisa, pra quem lê no meio de uma operação longa.
  const [vistos, setVistos] = useState<Record<string, LinhaExclusao>>({});
  const [sumidos, setSumidos] = useState<Set<string>>(new Set());
  const vistosRef = useRef<Record<string, LinhaExclusao>>({});
  const sumidosRef = useRef<Set<string>>(new Set());
  const [vendas, setVendas] = useState<VendasDaLoja | null>(null);
  const [filtros, setFiltros] = useState<Filtros>(SEM_FILTRO);
  const [confirmando, setConfirmando] = useState(false);
  const [palavra, setPalavra] = useState("");
  const [carregando, setCarregando] = useState(false);
  const [leitura, setLeitura] = useState<{ feitos: number; total: number } | null>(null);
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

  function trocarVistos(novos: Record<string, LinhaExclusao>, fora: Set<string>) {
    vistosRef.current = novos;
    sumidosRef.current = fora;
    setVistos(novos);
    setSumidos(fora);
  }

  // Lê os anúncios pedidos e guarda. Quem foi pedido e não voltou fica em "sumidos".
  async function lerIds(loja: number, ids: string[], aoAvancar?: (feitos: number) => void) {
    const lotes: string[][] = [];
    for (let i = 0; i < ids.length; i += POR_LEITURA) lotes.push(ids.slice(i, i + POR_LEITURA));
    let proximo = 0;
    let feitos = 0;
    async function trabalhar() {
      while (proximo < lotes.length && !parar.current) {
        const lote = lotes[proximo++];
        const lidas = (await fetchDetalhes(loja, lote)).filter((l) => !l.excluido);
        const novos = { ...vistosRef.current };
        for (const l of lidas) novos[l.itemId] = l;
        const chegaram = new Set(lidas.map((l) => l.itemId));
        const fora = new Set(sumidosRef.current);
        for (const id of lote) if (!chegaram.has(id)) fora.add(id);
        trocarVistos(novos, fora);
        feitos += lote.length;
        aoAvancar?.(feitos);
      }
    }
    await Promise.all(Array.from({ length: LEITURAS_JUNTAS }, trabalhar));
  }

  const naoLido = (id: string) => !(id in vistosRef.current) && !sumidosRef.current.has(id);

  // Abre uma página da lista dada, lendo antes o que dela ainda não foi lido.
  async function abrirPagina(loja: number, ids: string[], n: number, manterErro = false) {
    const faltam = ids.slice(n * POR_PAGINA, (n + 1) * POR_PAGINA).filter(naoLido);
    if (!manterErro) setErro(null);
    if (faltam.length > 0) {
      setCarregando(true);
      parar.current = false;
      try {
        await lerIds(loja, faltam);
      } catch (err) {
        setErro(err instanceof Error ? err.message : "Falha ao ler os anúncios.");
      } finally {
        setCarregando(false);
      }
    }
    setPagina(n);
  }

  // Lê a lista inteira, pra dar pra filtrar. Dá pra parar e continuar depois.
  async function lerTodos(loja: number, ids: string[]) {
    const faltam = ids.filter(naoLido);
    if (faltam.length === 0) return;
    const jaLidos = ids.length - faltam.length;
    parar.current = false;
    setErro(null);
    setLeitura({ feitos: jaLidos, total: ids.length });
    try {
      await lerIds(loja, faltam, (feitos) => setLeitura({ feitos: jaLidos + feitos, total: ids.length }));
    } catch (err) {
      setErro(`${err instanceof Error ? err.message : "Falha ao ler os anúncios."} O que já foi lido ficou guardado: clique de novo pra continuar.`);
    } finally {
      setLeitura(null);
    }
  }

  async function buscar(porCodigos: boolean) {
    if (lojaId === "") return;
    const loja = lojaId;
    setCarregando(true);
    setErro(null);
    setCodigos(null);
    setMarcados(new Set());
    trocarVistos({}, new Set());
    setVendas(null);
    setFiltros(SEM_FILTRO);
    setResultados(null);
    setConfirmando(false);
    try {
      let ids: string[];
      if (porCodigos) {
        ids = [...new Set((colados.match(/MLB-?\d+/gi) ?? []).map((c) => c.toUpperCase().replace("-", "")))];
        if (ids.length === 0) throw new Error("Não achei nenhum código MLB no texto colado.");
      } else {
        const juntos = new Set<string>();
        for (const situacao of BUSCAS.find((b) => b.valor === busca)?.situacoes ?? []) {
          (await fetchCodigos(loja, situacao, sku)).forEach((id) => juntos.add(id));
        }
        ids = [...juntos];
      }
      setLojaDaLista(loja);
      setBuscaDaLista(porCodigos ? "colados" : busca);
      setCodigos(ids);
      // Sem o histórico de vendas a tela funciona igual; só o filtro "sem venda há" fica desligado.
      fetchVendasDaLoja(loja)
        .then(setVendas)
        .catch(() => setVendas(null));
      parar.current = false;
      await lerIds(loja, ids.slice(0, POR_PAGINA));
      setPagina(0);
      setCarregando(false);
      if (ids.length <= LER_SOZINHO_ATE) await lerTodos(loja, ids);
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

  // Trocar o filtro desmarca tudo: senão ficaria marcado, fora da vista, um
  // anúncio que a pessoa escolheu com outro filtro, e ele seria excluído junto.
  function filtrar(mudanca: Partial<Filtros>) {
    setFiltros((f) => ({ ...f, ...mudanca }));
    setMarcados(new Set());
    setPagina(0);
    setConfirmando(false);
    setPalavra("");
  }

  const hoje = vendas?.hoje ?? hojeNoBrasil();
  const cobertura = vendas?.coberturaDesde ?? null;
  // Até quantos meses pra trás dá pra afirmar "não vendeu".
  const mesesComHistorico = (meses: number) => cobertura !== null && cobertura <= somarDias(hoje, -30 * meses);

  const lidosTodos = codigos !== null && codigos.every((id) => id in vistos || sumidos.has(id));
  const filtroLigado = JSON.stringify(filtros) !== JSON.stringify(SEM_FILTRO);

  // Quantos anúncios da lista têm cada SKU (só anúncio de um SKU só).
  const anunciosPorSku = useMemo(() => {
    const contagem = new Map<string, number>();
    for (const l of Object.values(vistos)) {
      if (!l.sku || l.sku.includes(" (+")) continue;
      const chave = skuNormal(l.sku);
      contagem.set(chave, (contagem.get(chave) ?? 0) + 1);
    }
    return contagem;
  }, [vistos]);

  // A lista que está valendo: todos os códigos ou, com filtro, só quem passa nele.
  const visiveis = useMemo(() => {
    if (codigos === null) return [];
    const existentes = codigos.filter((id) => !sumidos.has(id));
    if (!lidosTodos || !filtroLigado) return existentes;
    const corteDeVenda = somarDias(hoje, -30 * filtros.semVendaMeses);
    const corteDeCriacao = somarDias(hoje, -30 * filtros.criadoHaMeses);
    return existentes.filter((id) => {
      const l = vistos[id];
      if (!l) return false;
      if (filtros.situacao && l.situacao !== filtros.situacao) return false;
      if (filtros.envio && l.envio !== filtros.envio) return false;
      if (filtros.nuncaVendeu && l.vendidos > 0) return false;
      if (filtros.semEstoque && l.estoque > 0) return false;
      if (filtros.pausa) {
        if (l.situacao !== "paused") return false;
        if (filtros.pausa === "sem_motivo" ? l.motivoPausa !== null : l.motivoPausa !== filtros.pausa) return false;
      }
      if (filtros.tabela === "fora" && l.naTabela !== false) return false;
      if (filtros.tabela === "sem_sku" && l.sku !== null) return false;
      if (filtros.repetido && (!l.sku || l.sku.includes(" (+") || (anunciosPorSku.get(skuNormal(l.sku)) ?? 0) < 2)) return false;
      if (filtros.criadoHaMeses > 0 && (l.criadoEm === null || l.criadoEm >= corteDeCriacao)) return false;
      if (filtros.semVendaMeses > 0) {
        // Anúncio mais novo que o período não conta como "parado": ele nem existia.
        if (l.criadoEm === null || l.criadoEm >= corteDeVenda) return false;
        const ultima = vendas?.porAnuncio[id]?.ultima;
        if (ultima !== undefined && ultima >= corteDeVenda) return false;
      }
      return true;
    });
  }, [codigos, sumidos, lidosTodos, filtroLigado, filtros, vistos, vendas, hoje, anunciosPorSku]);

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
      // O pedido inteiro falhou (rede, servidor): os que faltavam não foram excluídos.
      setErro(
        `${err instanceof Error ? err.message : "Falha ao excluir."} ${fila.length - feitos.length} anúncio(s) não chegaram a ser enviados e continuam como estavam.`
      );
    }
    setProgresso(null);
    setResultados(feitos);
    const excluidos = new Set(feitos.filter((r) => r.ok).map((r) => r.itemId));
    const restantes = (codigos ?? []).filter((id) => !excluidos.has(id));
    const aindaNaVista = visiveis.filter((id) => !excluidos.has(id));
    trocarVistos(Object.fromEntries(Object.entries(vistosRef.current).filter(([id]) => !excluidos.has(id))), sumidosRef.current);
    setCodigos(restantes);
    setMarcados(new Set());
    recarregarHistorico();
    // manterErro: a releitura da página não pode apagar o aviso de que a exclusão falhou.
    await abrirPagina(lojaDaLista, aindaNaVista, Math.min(pagina, Math.max(0, Math.ceil(aindaNaVista.length / POR_PAGINA) - 1)), true);
  }

  const nomeDaLoja = lojas.find((l) => l.id === lojaDaLista)?.nome ?? "";
  const totalPaginas = Math.max(1, Math.ceil(visiveis.length / POR_PAGINA));
  const paginaAtual = Math.min(pagina, totalPaginas - 1);
  const linhas = visiveis.slice(paginaAtual * POR_PAGINA, (paginaAtual + 1) * POR_PAGINA).flatMap((id) => (vistos[id] ? [vistos[id]] : []));
  const daPagina = linhas.map((l) => l.itemId);
  const paginaToda = daPagina.length > 0 && daPagina.every((id) => marcados.has(id));
  const listaTemAtivos = buscaDaLista === "active" || buscaDaLista === "nao_encerrados" || buscaDaLista === "colados";
  const variasSituacoes = buscaDaLista === "desativados" || buscaDaLista === "nao_encerrados" || buscaDaLista === "colados";

  // O que a confirmação avisa sobre os marcados.
  const listaMarcados = [...marcados];
  const comVendas = listaMarcados.filter((id) => (vistos[id]?.vendidos ?? 0) > 0).length;
  const ativos = listaMarcados.filter((id) => vistos[id]?.situacao === "active").length;
  const semConferir = listaMarcados.filter((id) => !vistos[id]).length;
  const porFaltaDeEstoque = listaMarcados.filter((id) => vistos[id]?.motivoPausa === "falta_estoque").length;
  const corteRecente = somarDias(hoje, -DIAS_DE_VENDA_RECENTE);
  const sabeVendaRecente = mesesComHistorico(1);
  const venderamHaPouco = sabeVendaRecente ? listaMarcados.filter((id) => (vendas?.porAnuncio[id]?.ultima ?? "") >= corteRecente) : [];
  const ocupado = carregando || progresso !== null || leitura !== null;

  function ultimaVendaDe(itemId: string): string {
    if (cobertura === null) return "—";
    const ultima = vendas?.porAnuncio[itemId]?.ultima;
    return ultima ? diaCurto(ultima) : `nenhuma desde ${diaCurto(cobertura)}`;
  }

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
          <select className="ex-entrada" value={busca} onChange={(e) => setBusca(e.target.value as Busca)} aria-label="Situação" disabled={ocupado}>
            {BUSCAS.map((b) => (
              <option key={b.valor} value={b.valor}>
                {b.rotulo}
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

      {leitura && (
        <div className="rp-faixa rp-faixa-aviso" role="status">
          <span>
            Lendo os anúncios pra poder filtrar: {leitura.feitos.toLocaleString("pt-BR")} de {leitura.total.toLocaleString("pt-BR")}. Nada é
            alterado nessa leitura.
          </span>
          <button type="button" className="rp-botao" onClick={() => (parar.current = true)}>
            Parar
          </button>
        </div>
      )}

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

      {codigos !== null && !carregando && codigos.length > 0 && (
        <div className="rp-cartao ex-achar">
          <strong>Filtrar a lista</strong>
          {!lidosTodos ? (
            <div className="ex-filtros">
              <span className="rp-mudo">
                Pra filtrar, o painel precisa ler os {codigos.length.toLocaleString("pt-BR")} anúncios da lista (só leitura).
              </span>
              <button type="button" className="rp-botao" onClick={() => lojaDaLista !== null && void lerTodos(lojaDaLista, codigos)} disabled={ocupado}>
                Ler todos e liberar os filtros
              </button>
            </div>
          ) : (
            <>
              <div className="ex-filtros">
                {variasSituacoes && (
                  <label className="ex-filtro">
                    Situação
                    <select className="ex-entrada" value={filtros.situacao} onChange={(e) => filtrar({ situacao: e.target.value as Filtros["situacao"] })} disabled={ocupado}>
                      <option value="">Todas</option>
                      <option value="active">Ativos</option>
                      <option value="paused">Pausados</option>
                      <option value="inactive">Inativos</option>
                      <option value="closed">Encerrados</option>
                    </select>
                  </label>
                )}
                <label className="ex-filtro">
                  Envio
                  <select className="ex-entrada" value={filtros.envio} onChange={(e) => filtrar({ envio: e.target.value as Filtros["envio"] })} disabled={ocupado}>
                    <option value="">Qualquer um</option>
                    <option value="a_combinar">A combinar com o comprador (sem Mercado Envios)</option>
                    <option value="outro">Frete próprio do vendedor</option>
                    <option value="mercado_envios">Mercado Envios</option>
                  </select>
                </label>
                <label className="ex-filtro">
                  Sem venda há
                  <select
                    className="ex-entrada"
                    value={filtros.semVendaMeses}
                    onChange={(e) => filtrar({ semVendaMeses: Number(e.target.value) })}
                    disabled={ocupado || cobertura === null}
                  >
                    <option value={0}>Não filtrar</option>
                    {[1, 2, 3, 4, 5, 6].map((m) => (
                      <option key={m} value={m} disabled={!mesesComHistorico(m)}>
                        {m} {m === 1 ? "mês" : "meses"} ou mais{mesesComHistorico(m) ? "" : " (sem histórico)"}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="ex-filtro">
                  Criado há
                  <select className="ex-entrada" value={filtros.criadoHaMeses} onChange={(e) => filtrar({ criadoHaMeses: Number(e.target.value) })} disabled={ocupado}>
                    <option value={0}>Qualquer data</option>
                    {[1, 3, 6, 12, 24].map((m) => (
                      <option key={m} value={m}>
                        mais de {m < 12 ? `${m} ${m === 1 ? "mês" : "meses"}` : `${m / 12} ${m === 12 ? "ano" : "anos"}`}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="ex-filtro">
                  Pausado
                  <select className="ex-entrada" value={filtros.pausa} onChange={(e) => filtrar({ pausa: e.target.value as Filtros["pausa"] })} disabled={ocupado}>
                    <option value="">Não filtrar</option>
                    <option value="pelo_vendedor">Pausado pela loja</option>
                    <option value="falta_estoque">Por falta de estoque</option>
                    <option value="sem_motivo">Sem motivo informado</option>
                  </select>
                </label>
                <label className="ex-filtro">
                  SKU
                  <select className="ex-entrada" value={filtros.tabela} onChange={(e) => filtrar({ tabela: e.target.value as Filtros["tabela"] })} disabled={ocupado}>
                    <option value="">Qualquer um</option>
                    <option value="fora">Fora da Tabela de Preços</option>
                    <option value="sem_sku">Anúncio sem SKU</option>
                  </select>
                </label>
              </div>
              <div className="ex-filtros">
                <label className="ex-caixa">
                  <input type="checkbox" checked={filtros.nuncaVendeu} onChange={(e) => filtrar({ nuncaVendeu: e.target.checked })} disabled={ocupado} />
                  Nunca vendeu
                </label>
                <label className="ex-caixa">
                  <input type="checkbox" checked={filtros.semEstoque} onChange={(e) => filtrar({ semEstoque: e.target.checked })} disabled={ocupado} />
                  Sem estoque
                </label>
                <label className="ex-caixa">
                  <input type="checkbox" checked={filtros.repetido} onChange={(e) => filtrar({ repetido: e.target.checked })} disabled={ocupado} />
                  SKU repetido nesta lista
                </label>
                {filtroLigado && (
                  <button type="button" className="rp-botao" onClick={() => filtrar(SEM_FILTRO)} disabled={ocupado}>
                    Limpar filtros
                  </button>
                )}
              </div>
              <p className="rp-mudo ex-nota">
                {cobertura === null
                  ? "O painel não tem o histórico de vendas dessa loja em dia, então o filtro “Sem venda há” fica desligado."
                  : `O painel tem as vendas dessa loja desde ${diaCurto(cobertura)}: “Sem venda há” só vai até aí, e não conta anúncio criado dentro do período.`}{" "}
                Os filtros se somam: o anúncio precisa passar em todos. Trocar um filtro desmarca o que estava marcado.
              </p>
            </>
          )}
        </div>
      )}

      {codigos !== null && !carregando && (
        <div className="rp-cartao">
          <div className="ex-barra">
            <span>
              <strong>{visiveis.length.toLocaleString("pt-BR")}</strong> anúncio(s)
              {filtroLigado && lidosTodos ? ` no filtro, de ${codigos.length.toLocaleString("pt-BR")}` : ""} · {nomeDaLoja} · {marcados.size} marcado(s)
            </span>
            <span className="ex-filtros">
              {filtroLigado && lidosTodos && visiveis.length > 0 && (
                <button type="button" className="rp-botao" onClick={() => marcar(visiveis, true)} disabled={ocupado}>
                  Marcar os {visiveis.length.toLocaleString("pt-BR")} do filtro
                </button>
              )}
              {!filtroLigado && !listaTemAtivos && visiveis.length > POR_PAGINA && (
                <button type="button" className="rp-botao" onClick={() => marcar(visiveis, true)} disabled={ocupado}>
                  Marcar todos os {visiveis.length}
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
                {venderamHaPouco.length > 0 && (
                  <div>
                    <b>
                      {venderamHaPouco.length} {venderamHaPouco.length === 1 ? "vendeu" : "venderam"} nos últimos {DIAS_DE_VENDA_RECENTE} dias.
                    </b>{" "}
                    <button type="button" className="rp-botao" onClick={() => marcar(venderamHaPouco, false)}>
                      Desmarcar {venderamHaPouco.length === 1 ? "esse" : "esses"}
                    </button>
                  </div>
                )}
                {!sabeVendaRecente && <div>O painel não tem as vendas recentes dessa loja: não dá pra dizer quais venderam no último mês.</div>}
                {comVendas > 0 && <div>{comVendas} deles já tiveram vendas.</div>}
                {porFaltaDeEstoque > 0 && (
                  <div>{porFaltaDeEstoque} estão pausados só por falta de estoque (voltam sozinhos quando o estoque entra).</div>
                )}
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
            <div className="rp-vazio">{filtroLigado && lidosTodos ? "Nenhum anúncio passa nesses filtros." : "Nenhum anúncio nesta página."}</div>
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
                    <th>Envio</th>
                    <th>Criado</th>
                    <th>Estoque</th>
                    <th title="Total de vendas do anúncio desde que foi criado, segundo o Mercado Livre">Vendidos</th>
                    <th title="Última venda no histórico que o painel guarda">Última venda</th>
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
                      <td>
                        {l.sku ?? "—"}
                        {l.naTabela === false && <div className="rp-mudo">fora da tabela</div>}
                      </td>
                      <td>{l.preco === null ? "—" : moeda.format(l.preco)}</td>
                      <td>
                        {ROTULO_SITUACAO[l.situacao] ?? l.situacao}
                        {l.motivoPausa && <div className="rp-mudo">{l.motivoPausa === "falta_estoque" ? "falta de estoque" : "pela loja"}</div>}
                      </td>
                      <td className={l.envio === "a_combinar" ? "ex-vendeu" : undefined}>{ROTULO_ENVIO[l.envio]}</td>
                      <td>{l.criadoEm ? diaCurto(l.criadoEm) : "—"}</td>
                      <td>{l.estoque}</td>
                      <td className={l.vendidos > 0 ? "ex-vendeu" : undefined}>{l.vendidos}</td>
                      <td>{ultimaVendaDe(l.itemId)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {totalPaginas > 1 && lojaDaLista !== null && (
            <div className="ex-filtros">
              <button type="button" className="rp-botao" onClick={() => abrirPagina(lojaDaLista, visiveis, paginaAtual - 1)} disabled={paginaAtual === 0 || ocupado}>
                Anterior
              </button>
              <span>
                Página {paginaAtual + 1} de {totalPaginas}
              </span>
              <button
                type="button"
                className="rp-botao"
                onClick={() => abrirPagina(lojaDaLista, visiveis, paginaAtual + 1)}
                disabled={paginaAtual + 1 >= totalPaginas || ocupado}
              >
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
