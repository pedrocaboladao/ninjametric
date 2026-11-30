import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useBuscaComCancelamento } from "../hooks/useBuscaComCancelamento";
import { fetchAdsCurvaAbc, fetchCurvaAbc } from "../api/curvaAbc";
import { fetchLojas, type Loja } from "../api/lojas";
import {
  agrupar,
  classificar,
  juntarAds,
  LISTAS,
  type Agrupamento,
  type ChaveLista,
  type Classe,
  type Criterio,
  type ItemCurva,
  type Tendencia,
} from "../utils/curvaAbc";
import { formatCurrency } from "../utils/format";
import { IconCopy, IconSearch } from "./icons";
import { Aviso, Paginacao, Status, type Tom } from "./RepricingPecas";
import { CurvaAbcGrafico } from "./CurvaAbcGrafico";
// Mesmo tema claro do Repricing (.rp) — as duas telas dividem o visual.
import "./Repricing.css";
import "./CurvaAbc.css";

const ITENS_POR_PAGINA = 50;
const MARGEM_SAUDAVEL_PADRAO = 20;
const INTERVALO_ACOMPANHAMENTO_MS = 30_000;
const PERIODOS = [30, 60, 90];
const CORTES: Array<{ a: number; b: number; rotulo: string }> = [
  { a: 80, b: 95, rotulo: "80 / 15 / 5" },
  { a: 70, b: 90, rotulo: "70 / 20 / 10" },
  { a: 50, b: 80, rotulo: "50 / 30 / 20" },
];

type FiltroClasse = "todas" | "A" | "B" | "C" | "fora";
type FiltroMargem = "todas" | "saudavel" | "apertada" | "negativa" | "sem_custo";
type FiltroTendencia = "todas" | "subindo" | "estavel" | "caindo" | "novo" | "parou";
type FiltroAds = "todos" | "ativo" | "inativo" | "com" | "sem";
type FiltroPromocao = "todos" | "em" | "sem";
type ColunaOrdenacao = "posicao" | "faturamento" | "unidades" | "margem" | "gastoAds" | "variacao" | "ultimaVenda";

const NOME_CRITERIO: Record<Criterio, string> = {
  faturamento: "faturamento",
  margem: "margem",
  lucro: "margem após Ads",
  unidades: "unidades vendidas",
};
const ROTULO_TENDENCIA: Record<Tendencia, { rotulo: string; tom: Tom }> = {
  subindo: { rotulo: "Subindo", tom: "bom" },
  estavel: { rotulo: "Estável", tom: "neutro" },
  caindo: { rotulo: "Caindo", tom: "ruim" },
  novo: { rotulo: "Novo", tom: "bom" },
  parou: { rotulo: "Parou", tom: "ruim" },
  nenhuma: { rotulo: "Sem venda", tom: "neutro" },
};

const percentual = (v: number) => `${v.toFixed(1).replace(".", ",")}%`;
const inteiro = (v: number) => Math.round(v).toLocaleString("pt-BR");

function dataISO(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function diasAtrasISO(dias: number): string {
  const d = new Date();
  d.setDate(d.getDate() - dias);
  return dataISO(d);
}

// null = nunca vendeu dentro dos períodos olhados.
function diasDesde(dia: string | null): number | null {
  if (dia === null) return null;
  return Math.max(0, Math.round((Date.parse(`${dataISO(new Date())}T00:00:00`) - Date.parse(`${dia}T00:00:00`)) / 86_400_000));
}

function linkDoAnuncio(itemId: string): string | null {
  const numero = /^MLB(\d+)$/.exec(itemId)?.[1];
  return numero ? `https://produto.mercadolivre.com.br/MLB-${numero}-_JM` : null;
}

function Segmentos<T extends string | number>({
  rotulo,
  opcoes,
  valor,
  onMudar,
}: {
  rotulo: string;
  opcoes: Array<{ valor: T; rotulo: string; desabilitada?: boolean; dica?: string }>;
  valor: T | null;
  onMudar: (valor: T) => void;
}) {
  return (
    <div className="abc-controle">
      <span className="abc-controle-rotulo">{rotulo}</span>
      <div className="abc-segmentos" role="group" aria-label={rotulo}>
        {opcoes.map((o) => (
          <button
            key={String(o.valor)}
            type="button"
            aria-pressed={valor === o.valor}
            className={valor === o.valor ? "abc-segmento-ativo" : ""}
            disabled={o.desabilitada}
            title={o.dica}
            onClick={() => onMudar(o.valor)}
          >
            {o.rotulo}
          </button>
        ))}
      </div>
    </div>
  );
}

function SeloClasse({ classe }: { classe: Classe }) {
  if (classe === "sem_venda") return <span className="abc-selo abc-selo-fora">Sem venda</span>;
  if (classe === "sem_custo") return <span className="abc-selo abc-selo-fora">Sem custo</span>;
  return (
    <span className={`abc-selo abc-selo-${classe.toLowerCase()}`}>
      <i aria-hidden="true" />
      {classe}
    </span>
  );
}

export function CurvaAbc() {
  const [lojas, setLojas] = useState<Loja[]>([]);
  const [lojaFiltro, setLojaFiltro] = useState<number | "todas" | "minhas">("todas");
  const [dias, setDias] = useState<number | null>(30);
  const [personalizado, setPersonalizado] = useState({ de: diasAtrasISO(29), ate: dataISO(new Date()) });
  const [agrupamento, setAgrupamento] = useState<Agrupamento>("sku");
  const [criterioEscolhido, setCriterio] = useState<Criterio>("faturamento");
  const [corte, setCorte] = useState(0);
  const [margemSaudavel, setMargemSaudavel] = useState(MARGEM_SAUDAVEL_PADRAO);

  const [filtroClasse, setFiltroClasse] = useState<FiltroClasse>("todas");
  const [filtroMargem, setFiltroMargem] = useState<FiltroMargem>("todas");
  const [filtroTendencia, setFiltroTendencia] = useState<FiltroTendencia>("todas");
  const [filtroAds, setFiltroAds] = useState<FiltroAds>("todos");
  const [filtroPromocao, setFiltroPromocao] = useState<FiltroPromocao>("todos");
  const [semVenderHa, setSemVenderHa] = useState(0);
  const [lista, setLista] = useState<ChaveLista | null>(null);
  const [busca, setBusca] = useState("");
  const [ordenacao, setOrdenacao] = useState<{ coluna: ColunaOrdenacao; desc: boolean }>({ coluna: "posicao", desc: false });
  const [pagina, setPagina] = useState(0);
  const [aviso, setAviso] = useState<string | null>(null);

  useEffect(() => {
    fetchLojas()
      .then(setLojas)
      .catch(() => setLojas([]));
  }, []);

  const de = dias !== null ? diasAtrasISO(dias - 1) : personalizado.de;
  const ate = dias !== null ? dataISO(new Date()) : personalizado.ate;

  // As duas buscas carimbam o resultado com o recorte a que pertencem: ao
  // trocar de loja ou de período, vendas e Ads chegam em momentos diferentes,
  // e juntar o Ads de um recorte com as vendas de outro daria número errado.
  const recorte = `${lojaFiltro}|${de}|${ate}`;
  const buscar = useCallback(async () => ({ recorte, ...(await fetchCurvaAbc(lojaFiltro, de, ate)) }), [recorte, lojaFiltro, de, ate]);
  const buscarAds = useCallback(async () => ({ recorte, ...(await fetchAdsCurvaAbc(lojaFiltro, de, ate)) }), [recorte, lojaFiltro, de, ate]);
  const { dados, erro, carregando, atualizarAgora } = useBuscaComCancelamento(buscar, de <= ate);
  const { dados: adsRecebido, erro: erroAds, carregando: carregandoAds } = useBuscaComCancelamento(buscarAds, de <= ate);

  const ads = dados && adsRecebido && adsRecebido.recorte === dados.recorte ? adsRecebido : null;
  const temAds = ads !== null;
  // "Margem após Ads" só existe com o Ads carregado; enquanto não chega, a
  // curva usa a margem comum em vez de fingir que o gasto é zero.
  const criterio: Criterio = criterioEscolhido === "lucro" && !temAds ? "margem" : criterioEscolhido;

  const lojasIncompletas = useMemo(() => (dados ? dados.cobertura.filter((c) => c.diasLidos < dados.periodo.dias) : []), [dados]);
  const comparavel = !!dados && dados.cobertura.length > 0 && dados.cobertura.every((c) => c.diasLidosAnterior >= dados.periodo.dias);

  // Enquanto o servidor ainda está buscando o histórico desse período, a tela
  // se atualiza sozinha pra ir completando.
  const recarregar = useRef(atualizarAgora);
  useEffect(() => {
    recarregar.current = atualizarAgora;
  });
  const incompleto = lojasIncompletas.length > 0;
  useEffect(() => {
    if (!incompleto) return;
    const id = setInterval(() => recarregar.current(), INTERVALO_ACOMPANHAMENTO_MS);
    return () => clearInterval(id);
  }, [incompleto]);

  const cortes = CORTES[corte];
  const classificados = useMemo(
    () => classificar(agrupar(juntarAds(dados?.linhas ?? [], ads?.anuncios ?? []), agrupamento), criterio, cortes.a, cortes.b, comparavel),
    [dados, ads, agrupamento, criterio, cortes, comparavel]
  );
  const naCurva = useMemo(() => classificados.filter((i) => i.posicao !== null), [classificados]);

  const resumo = useMemo(() => {
    const total = naCurva.reduce((s, i) => s + (i.valor ?? 0), 0);
    return (["A", "B", "C"] as const).map((classe) => {
      const itens = naCurva.filter((i) => i.classe === classe);
      const valor = itens.reduce((s, i) => s + (i.valor ?? 0), 0);
      const comCusto = itens.reduce((s, i) => s + i.faturamentoComCusto, 0);
      return {
        classe,
        quantidade: itens.length,
        fracaoDosItens: naCurva.length > 0 ? (itens.length / naCurva.length) * 100 : 0,
        valor,
        fracaoDoValor: total > 0 ? (valor / total) * 100 : 0,
        margemPercentual: comCusto > 0 ? (itens.reduce((s, i) => s + i.margem, 0) / comCusto) * 100 : null,
        gastoAds: itens.reduce((s, i) => s + i.gastoAds, 0),
      };
    });
  }, [naCurva]);

  const totais = useMemo(
    () => ({
      faturamento: classificados.reduce((s, i) => s + i.faturamento, 0),
      gastoAds: classificados.reduce((s, i) => s + i.gastoAds, 0),
      gastoSemVenda: classificados.filter((i) => i.unidades === 0).reduce((s, i) => s + i.gastoAds, 0),
    }),
    [classificados]
  );

  const contagemDasListas = useMemo(
    () => new Map(LISTAS.map((l) => [l.chave, classificados.filter((i) => l.filtro(i, margemSaudavel))])),
    [classificados, margemSaudavel]
  );

  const filtrados = useMemo(() => {
    const termo = busca.trim().toLowerCase();
    const definicaoDaLista = lista ? LISTAS.find((l) => l.chave === lista) : undefined;
    return classificados.filter((i) => {
      if (filtroClasse === "fora" ? i.classe !== "sem_venda" : filtroClasse !== "todas" && i.classe !== filtroClasse) return false;
      if (definicaoDaLista && !definicaoDaLista.filtro(i, margemSaudavel)) return false;
      if (filtroMargem === "saudavel" && !(i.margemPercentual !== null && i.margemPercentual >= margemSaudavel)) return false;
      if (filtroMargem === "apertada" && !(i.margemPercentual !== null && i.margemPercentual >= 0 && i.margemPercentual < margemSaudavel)) return false;
      if (filtroMargem === "negativa" && !(i.margemPercentual !== null && i.margemPercentual < 0)) return false;
      if (filtroMargem === "sem_custo" && !(i.margemPercentual === null && i.faturamento > 0)) return false;
      if (filtroTendencia !== "todas" && i.tendencia !== filtroTendencia) return false;
      if (filtroAds === "com" && i.gastoAds <= 0) return false;
      if (filtroAds === "sem" && i.gastoAds > 0) return false;
      if (filtroAds === "ativo" && i.anunciosComAdsAtivo === 0) return false;
      if (filtroAds === "inativo" && i.anunciosComAdsAtivo > 0) return false;
      if (filtroPromocao === "em" && i.anunciosEmPromocao === 0) return false;
      // "Sem promoção" só vale pra quem já foi consultado — o que ainda não
      // foi fica fora dos dois lados.
      if (filtroPromocao === "sem" && !(i.promocaoConhecida && i.anunciosEmPromocao === 0)) return false;
      if (semVenderHa > 0) {
        const parado = diasDesde(i.ultimaVenda);
        if (parado !== null && parado < semVenderHa) return false;
      }
      if (termo) {
        const alvo = `${i.titulo} ${i.sku ?? ""} ${i.itemIds.join(" ")} ${i.familias.join(" ")} ${i.lojas.join(" ")}`.toLowerCase();
        if (!alvo.includes(termo)) return false;
      }
      return true;
    });
  }, [classificados, filtroClasse, filtroMargem, filtroTendencia, filtroAds, filtroPromocao, semVenderHa, lista, busca, margemSaudavel]);

  const ordenados = useMemo(() => {
    const { coluna, desc } = ordenacao;
    const valorDe = (i: ItemCurva): number | string | null =>
      coluna === "posicao" ? i.posicao : coluna === "ultimaVenda" ? i.ultimaVenda : coluna === "margem" ? (i.margemPercentual === null ? null : i.margem) : i[coluna];
    return [...filtrados].sort((a, b) => {
      const va = valorDe(a);
      const vb = valorDe(b);
      // Sem valor sempre no fim, em qualquer direção.
      if (va === null) return vb === null ? 0 : 1;
      if (vb === null) return -1;
      const ordem = va < vb ? -1 : va > vb ? 1 : 0;
      return desc ? -ordem : ordem;
    });
  }, [filtrados, ordenacao]);

  const totalPaginas = Math.max(1, Math.ceil(ordenados.length / ITENS_POR_PAGINA));
  const paginaAtual = Math.min(pagina, totalPaginas - 1);
  const visiveis = ordenados.slice(paginaAtual * ITENS_POR_PAGINA, (paginaAtual + 1) * ITENS_POR_PAGINA);

  const formatarValor = useCallback(
    (valor: number) => (criterio === "unidades" ? `${inteiro(valor)} un.` : formatCurrency(valor)),
    [criterio]
  );

  function mudar<T>(aplicar: (valor: T) => void) {
    return (valor: T) => {
      aplicar(valor);
      setPagina(0);
    };
  }

  function ordenarPor(coluna: ColunaOrdenacao) {
    setOrdenacao((atual) => (atual.coluna === coluna ? { coluna, desc: !atual.desc } : { coluna, desc: coluna !== "posicao" }));
    setPagina(0);
  }

  function limparFiltros() {
    setFiltroClasse("todas");
    setFiltroMargem("todas");
    setFiltroTendencia("todas");
    setFiltroAds("todos");
    setFiltroPromocao("todos");
    setSemVenderHa(0);
    setLista(null);
    setBusca("");
    setPagina(0);
  }

  const temFiltro =
    filtroClasse !== "todas" || filtroMargem !== "todas" || filtroTendencia !== "todas" || filtroAds !== "todos" || filtroPromocao !== "todos" || semVenderHa > 0 || lista !== null || busca.trim() !== "";
  const idsFiltrados = useMemo(() => Array.from(new Set(filtrados.flatMap((i) => i.itemIds))), [filtrados]);
  const familiasFiltradas = useMemo(() => Array.from(new Set(filtrados.flatMap((i) => i.familias))), [filtrados]);

  async function copiar(texto: string, confirmacao: string) {
    try {
      await navigator.clipboard.writeText(texto);
      setAviso(confirmacao);
    } catch {
      setAviso("O navegador não deixou copiar. Use “Baixar planilha”, que traz as colunas MLBs e Famílias.");
    }
  }

  const copiarMlbs = () => copiar(idsFiltrados.join("\n"), `${idsFiltrados.length} código(s) MLB copiado(s). É só colar na criação da campanha.`);
  const copiarFamilias = () =>
    copiar(familiasFiltradas.join("\n"), `${familiasFiltradas.length} código(s) de família copiado(s), um por linha.`);
  const copiarMlbDoItem = (item: ItemCurva) =>
    copiar(
      item.itemIds.join("\n"),
      item.itemIds.length === 1 ? `MLB copiado: ${item.itemIds[0]}` : `${item.itemIds.length} códigos MLB copiados, um por linha.`
    );
  const copiarFamiliaDoItem = (item: ItemCurva) =>
    copiar(
      item.familias.join("\n"),
      item.familias.length === 1 ? `Código da família copiado: ${item.familias[0]}` : `${item.familias.length} códigos de família copiados, um por linha.`
    );

  function baixarPlanilha() {
    const numero = (v: number | null, casas = 2) => (v === null ? "" : v.toFixed(casas).replace(".", ","));
    const cabecalho = [
      "Posição",
      "Classe",
      "Título",
      "SKU",
      "MLBs",
      "Famílias",
      "Lojas",
      "Faturamento",
      "Participação %",
      "Acumulado %",
      "Unidades",
      "Margem R$",
      "Margem %",
      "Gasto Ads R$",
      "Ads % do faturamento",
      "Margem após Ads R$",
      "Margem após Ads %",
      "Variação %",
      "Tendência",
      "Última venda",
      "Em promoção agora",
      "Ads ativo agora",
      "Campanhas ativas",
    ];
    const linhas = ordenados.map((i) =>
      [
        i.posicao ?? "",
        i.classe === "sem_venda" ? "Sem venda" : i.classe === "sem_custo" ? "Sem custo" : i.classe,
        i.titulo,
        i.sku ?? "",
        i.itemIds.join(" "),
        i.familias.join(" "),
        i.lojas.join(" / "),
        numero(i.faturamento),
        numero(i.participacao),
        numero(i.acumulado),
        i.unidades,
        i.margemPercentual === null ? "" : numero(i.margem),
        numero(i.margemPercentual, 1),
        temAds ? numero(i.gastoAds) : "",
        temAds ? numero(i.pesoAds, 1) : "",
        temAds ? numero(i.lucro) : "",
        temAds ? numero(i.lucroPercentual, 1) : "",
        numero(i.variacao, 1),
        comparavel ? ROTULO_TENDENCIA[i.tendencia].rotulo : "",
        i.ultimaVenda ?? "",
        !i.promocaoConhecida ? "" : i.itemIds.length === 1 ? (i.anunciosEmPromocao > 0 ? "Sim" : "Não") : `${i.anunciosEmPromocao} de ${i.itemIds.length}`,
        !temAds ? "" : i.itemIds.length === 1 ? (i.anunciosComAdsAtivo > 0 ? "Sim" : "Não") : `${i.anunciosComAdsAtivo} de ${i.itemIds.length}`,
        temAds ? i.campanhas.join(" / ") : "",
      ]
        .map((celula) => `"${String(celula).replace(/"/g, '""')}"`)
        .join(";")
    );
    // BOM na frente: sem ele o Excel abre os acentos trocados.
    const blob = new Blob(["﻿" + [cabecalho.join(";"), ...linhas].join("\r\n")], { type: "text/csv;charset=utf-8" });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = `curva-abc-${de}-a-${ate}.csv`;
    link.click();
    URL.revokeObjectURL(link.href);
  }

  const listaAtiva = lista ? LISTAS.find((l) => l.chave === lista) : undefined;
  const estadoDoAds = temAds ? null : erroAds ? "falhou" : carregandoAds || carregando ? "carregando" : "falhou";

  return (
    <div className="rp">
      <header className="rp-cabecalho">
        <div>
          <span className="rp-eyebrow">Mercado Livre · vendas e Ads</span>
          <h1>Curva ABC</h1>
          <p>
            Quais produtos carregam o resultado, quanto cada um já recebe de Ads e o que sobra depois. Use as listas
            prontas pra decidir onde pôr, tirar ou começar verba de campanha.
          </p>
        </div>
        <select
          className="rp-seletor"
          aria-label="Loja"
          value={lojaFiltro}
          onChange={(e) => {
            const v = e.target.value;
            setLojaFiltro(v === "todas" || v === "minhas" ? v : Number(v));
            setPagina(0);
          }}
        >
          <option value="todas">Todas as lojas</option>
          <option value="minhas">Minhas lojas</option>
          {lojas.map((l) => (
            <option key={l.id} value={l.id}>
              {l.nome}
            </option>
          ))}
        </select>
      </header>

      <section className="rp-cartao abc-controles">
        <div className="abc-controle">
          <span className="abc-controle-rotulo">Período</span>
          <div className="abc-segmentos" role="group" aria-label="Período">
            {PERIODOS.map((p) => (
              <button key={p} type="button" aria-pressed={dias === p} className={dias === p ? "abc-segmento-ativo" : ""} onClick={() => mudar(setDias)(p)}>
                {p} dias
              </button>
            ))}
            <button type="button" aria-pressed={dias === null} className={dias === null ? "abc-segmento-ativo" : ""} onClick={() => mudar(setDias)(null)}>
              Personalizado
            </button>
          </div>
          {dias === null && (
            <div className="abc-datas">
              <input type="date" aria-label="Data inicial" value={personalizado.de} max={personalizado.ate} onChange={(e) => e.target.value && setPersonalizado((p) => ({ ...p, de: e.target.value }))} />
              <span>até</span>
              <input type="date" aria-label="Data final" value={personalizado.ate} min={personalizado.de} max={dataISO(new Date())} onChange={(e) => e.target.value && setPersonalizado((p) => ({ ...p, ate: e.target.value }))} />
            </div>
          )}
        </div>
        <Segmentos
          rotulo="Agrupar por"
          valor={agrupamento}
          onMudar={mudar(setAgrupamento)}
          opcoes={[
            { valor: "sku", rotulo: "SKU (produto)" },
            { valor: "mlb", rotulo: "MLB (anúncio)" },
          ]}
        />
        <Segmentos
          rotulo="Classificar por"
          valor={criterio}
          onMudar={mudar(setCriterio)}
          opcoes={[
            { valor: "faturamento", rotulo: "Faturamento" },
            { valor: "margem", rotulo: "Margem (R$)" },
            { valor: "lucro", rotulo: "Margem após Ads", desabilitada: !temAds, dica: temAds ? undefined : "Disponível quando o gasto de Ads terminar de carregar" },
            { valor: "unidades", rotulo: "Unidades" },
          ]}
        />
        <Segmentos rotulo="Cortes A / B / C" valor={corte} onMudar={mudar(setCorte)} opcoes={CORTES.map((c, i) => ({ valor: i, rotulo: c.rotulo }))} />
        <div className="abc-controle">
          <label className="abc-controle-rotulo" htmlFor="abc-margem-saudavel">
            Margem saudável
          </label>
          <span className="rp-campo">
            <input
              id="abc-margem-saudavel"
              inputMode="decimal"
              value={margemSaudavel}
              onChange={(e) => {
                const n = Number(e.target.value.replace(",", "."));
                if (Number.isFinite(n) && n >= 0 && n <= 90) setMargemSaudavel(n);
              }}
            />
            <span className="rp-campo-afixo">%</span>
          </span>
        </div>
      </section>

      {erro && <Aviso tom="erro">{erro}</Aviso>}
      {dados && incompleto && (
        <Aviso tom="aviso">
          O histórico de vendas desse período ainda está sendo carregado: {lojasIncompletas.length} de {dados.cobertura.length} loja(s) com dias
          faltando (por exemplo, {lojasIncompletas[0].lojaNome} com {lojasIncompletas[0].diasLidos} de {dados.periodo.dias} dias). Os números
          abaixo ficam incompletos até terminar; a tela se atualiza sozinha.
        </Aviso>
      )}
      {dados && !incompleto && !comparavel && (
        <Aviso tom="aviso">
          A comparação com o período anterior ainda não está disponível: o histórico mais antigo está sendo carregado. Tendência e as listas
          que dependem dela aparecem quando terminar.
        </Aviso>
      )}
      {dados && estadoDoAds === "falhou" && (
        <Aviso tom="erro">
          Não consegui carregar o gasto de Ads{erroAds ? `: ${erroAds}` : "."} A curva continua valendo; as colunas e listas de Ads ficam vazias.
        </Aviso>
      )}
      {ads && ads.lojasComFalha.length > 0 && (
        <Aviso tom="aviso">
          O Mercado Livre não devolveu o Ads de {ads.lojasComFalha.join(", ")}. O gasto dessa(s) loja(s) está fora da conta — os anúncios
          dela(s) aparecem como se não tivessem Ads.
        </Aviso>
      )}
      {aviso && (
        <Aviso tom="ok" onFechar={() => setAviso(null)}>
          {aviso}
        </Aviso>
      )}

      {!dados ? (
        <div className="rp-vazio">{carregando ? "Carregando…" : "Sem dados."}</div>
      ) : (
        <>
          <section className="rp-tiles" aria-label="Resumo por classe">
            {resumo.map((r) => (
              <div key={r.classe} className="rp-tile">
                <span className="rp-tile-rotulo">
                  <SeloClasse classe={r.classe} /> {r.quantidade} {r.quantidade === 1 ? "item" : "itens"} · {percentual(r.fracaoDosItens)} dos itens
                </span>
                <strong>{percentual(r.fracaoDoValor)}</strong>
                <small>
                  {formatarValor(r.valor)} de {NOME_CRITERIO[criterio]}
                  {r.margemPercentual !== null && ` · margem ${percentual(r.margemPercentual)}`}
                  {temAds && ` · Ads ${formatCurrency(r.gastoAds)}`}
                </small>
              </div>
            ))}
            <div className="rp-tile">
              <span className="rp-tile-rotulo">Gasto de Ads no período</span>
              <strong>{temAds ? formatCurrency(totais.gastoAds) : "—"}</strong>
              <small>
                {estadoDoAds === "carregando"
                  ? "buscando no Mercado Livre…"
                  : !temAds
                    ? "não carregou"
                    : `${totais.faturamento > 0 ? percentual((totais.gastoAds / totais.faturamento) * 100) : "—"} do faturamento${
                        totais.gastoSemVenda > 0 ? ` · ${formatCurrency(totais.gastoSemVenda)} em itens sem venda` : ""
                      }`}
              </small>
            </div>
          </section>

          <section className="rp-cartao">
            <h2>A curva</h2>
            <p className="rp-mudo">
              Participação acumulada em {NOME_CRITERIO[criterio]}, do item que mais pesa pro que menos pesa ({inteiro(naCurva.length)}{" "}
              {agrupamento === "sku" ? "produtos" : "anúncios"} com venda). Passe o mouse (ou use as setas) pra ver cada ponto.
            </p>
            <CurvaAbcGrafico itens={naCurva} nomeDoCriterio={NOME_CRITERIO[criterio]} formatarValor={formatarValor} />
          </section>

          <section aria-label="Listas prontas pra campanha">
            <h2 className="abc-titulo-secao">Listas prontas pra campanha</h2>
            <div className="abc-listas">
              {LISTAS.map((l) => {
                const itens = contagemDasListas.get(l.chave) ?? [];
                const motivoIndisponivel =
                  l.precisaDeAds && !temAds
                    ? estadoDoAds === "carregando"
                      ? "buscando o Ads…"
                      : "precisa do gasto de Ads"
                    : l.precisaDeTendencia && !comparavel
                      ? "espera o histórico anterior"
                      : null;
                const gasto = itens.reduce((s, i) => s + i.gastoAds, 0);
                return (
                  <button
                    key={l.chave}
                    type="button"
                    className={`abc-lista ${lista === l.chave ? "abc-lista-ativa" : ""}`}
                    aria-pressed={lista === l.chave}
                    disabled={motivoIndisponivel !== null}
                    onClick={() => mudar(setLista)(lista === l.chave ? null : l.chave)}
                  >
                    <span className="abc-lista-nome">{l.nome}</span>
                    <strong>{motivoIndisponivel !== null ? "—" : inteiro(itens.length)}</strong>
                    <small>
                      {motivoIndisponivel ??
                        (l.chave === "parados"
                          ? `vendiam ${formatCurrency(itens.reduce((s, i) => s + i.faturamentoAnterior, 0))} antes`
                          : l.chave === "sem_retorno" || l.chave === "ads_comendo"
                            ? `${formatCurrency(gasto)} de Ads`
                            : `${formatCurrency(itens.reduce((s, i) => s + i.faturamento, 0))} em vendas`)}
                    </small>
                  </button>
                );
              })}
            </div>
            {listaAtiva && (
              <Aviso tom="aviso">
                {listaAtiva.nome}: {listaAtiva.oQueFazer}
              </Aviso>
            )}
          </section>

          <section className="rp-cartao rp-tabela-cartao">
            <div className="rp-barra">
              <div className="rp-filtros" role="group" aria-label="Filtrar por classe">
                {(
                  [
                    ["todas", "Todas"],
                    ["A", "Classe A"],
                    ["B", "Classe B"],
                    ["C", "Classe C"],
                    ["fora", "Sem venda no período"],
                  ] as Array<[FiltroClasse, string]>
                ).map(([valor, rotulo]) => (
                  <button
                    key={valor}
                    type="button"
                    aria-pressed={filtroClasse === valor}
                    className={`rp-chip ${filtroClasse === valor ? "rp-chip-ativo" : ""}`}
                    onClick={() => mudar(setFiltroClasse)(valor)}
                  >
                    {rotulo}
                  </button>
                ))}
              </div>
              <label className="rp-busca">
                <IconSearch size={15} />
                <input type="search" placeholder="Buscar por título, SKU, MLB ou loja" value={busca} onChange={(e) => mudar(setBusca)(e.target.value)} />
              </label>
            </div>

            <div className="rp-barra rp-barra-massa">
              <div className="abc-filtros-finos">
                <label>
                  Margem
                  <select value={filtroMargem} onChange={(e) => mudar(setFiltroMargem)(e.target.value as FiltroMargem)}>
                    <option value="todas">Todas</option>
                    <option value="saudavel">Saudável ({margemSaudavel}% ou mais)</option>
                    <option value="apertada">Apertada (abaixo de {margemSaudavel}%)</option>
                    <option value="negativa">Negativa</option>
                    <option value="sem_custo">Sem custo cadastrado</option>
                  </select>
                </label>
                <label>
                  Ads
                  <select value={filtroAds} disabled={!temAds} onChange={(e) => mudar(setFiltroAds)(e.target.value as FiltroAds)}>
                    <option value="todos">Todos</option>
                    <option value="ativo">Anunciando agora</option>
                    <option value="inativo">Sem Ads ativo agora</option>
                    <option value="com">Com gasto no período</option>
                    <option value="sem">Sem gasto no período</option>
                  </select>
                </label>
                <label>
                  Promoção
                  <select value={filtroPromocao} onChange={(e) => mudar(setFiltroPromocao)(e.target.value as FiltroPromocao)}>
                    <option value="todos">Todas</option>
                    <option value="em">Em promoção agora</option>
                    <option value="sem">Sem promoção agora</option>
                  </select>
                </label>
                <label>
                  Tendência
                  <select value={filtroTendencia} disabled={!comparavel} onChange={(e) => mudar(setFiltroTendencia)(e.target.value as FiltroTendencia)}>
                    <option value="todas">Todas</option>
                    <option value="subindo">Subindo (mais de 20%)</option>
                    <option value="estavel">Estável</option>
                    <option value="caindo">Caindo (mais de 20%)</option>
                    <option value="novo">Novo no período</option>
                    <option value="parou">Parou de vender</option>
                  </select>
                </label>
                <label>
                  Última venda
                  <select value={semVenderHa} onChange={(e) => mudar(setSemVenderHa)(Number(e.target.value))}>
                    <option value={0}>Qualquer data</option>
                    <option value={7}>Há 7 dias ou mais</option>
                    <option value={15}>Há 15 dias ou mais</option>
                    <option value={30}>Há 30 dias ou mais</option>
                  </select>
                </label>
                {temFiltro && (
                  <button type="button" className="rp-botao" onClick={limparFiltros}>
                    Limpar filtros
                  </button>
                )}
              </div>
              <div className="rp-acoes-massa">
                <button type="button" className="rp-botao rp-botao-primario" disabled={idsFiltrados.length === 0} onClick={copiarMlbs}>
                  Copiar MLBs ({inteiro(idsFiltrados.length)})
                </button>
                <button type="button" className="rp-botao" disabled={familiasFiltradas.length === 0} onClick={copiarFamilias}>
                  Copiar famílias ({inteiro(familiasFiltradas.length)})
                </button>
                <button type="button" className="rp-botao" disabled={ordenados.length === 0} onClick={baixarPlanilha}>
                  Baixar planilha
                </button>
              </div>
            </div>

            {visiveis.length === 0 ? (
              <div className="rp-vazio">
                {classificados.length === 0 ? "Nenhuma venda gravada nesse período ainda." : "Nenhum item com esses filtros."}
              </div>
            ) : (
              <div className="rp-tabela-rolagem">
                <table className="rp-tabela">
                  <thead>
                    <tr>
                      <CabecalhoOrdenavel coluna="posicao" rotulo="Classe" ordenacao={ordenacao} onOrdenar={ordenarPor} />
                      <th>{agrupamento === "sku" ? "Produto" : "Anúncio"}</th>
                      <th title="Código da família do anúncio no Mercado Livre: o que liga as cores quando cada cor é um MLB separado">Família</th>
                      <th className="rp-num">Peso em {NOME_CRITERIO[criterio]}</th>
                      <CabecalhoOrdenavel coluna="faturamento" rotulo="Faturamento" numerica ordenacao={ordenacao} onOrdenar={ordenarPor} />
                      <CabecalhoOrdenavel coluna="unidades" rotulo="Unidades" numerica ordenacao={ordenacao} onOrdenar={ordenarPor} />
                      <CabecalhoOrdenavel coluna="margem" rotulo="Margem" numerica ordenacao={ordenacao} onOrdenar={ordenarPor} />
                      <CabecalhoOrdenavel coluna="gastoAds" rotulo="Ads no período" numerica ordenacao={ordenacao} onOrdenar={ordenarPor} />
                      <th title="Situação do anúncio agora, não no período: promoção conferida a cada 3 horas, Ads a cada 30 minutos">Agora</th>
                      <CabecalhoOrdenavel coluna="variacao" rotulo="Contra o período anterior" ordenacao={ordenacao} onOrdenar={ordenarPor} />
                      <CabecalhoOrdenavel coluna="ultimaVenda" rotulo="Última venda" ordenacao={ordenacao} onOrdenar={ordenarPor} />
                    </tr>
                  </thead>
                  <tbody>
                    {visiveis.map((i) => (
                      <LinhaDaTabela
                        key={i.chave}
                        item={i}
                        agrupamento={agrupamento}
                        comparavel={comparavel}
                        temAds={temAds}
                        adsFalhou={estadoDoAds === "falhou"}
                        margemSaudavel={margemSaudavel}
                        onCopiarMlb={copiarMlbDoItem}
                        onCopiarFamilia={copiarFamiliaDoItem}
                      />
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <div className="rp-barra abc-rodape">
              <span className="rp-mudo">
                {inteiro(filtrados.length)} de {inteiro(classificados.length)} {agrupamento === "sku" ? "produto(s)" : "anúncio(s)"} ·{" "}
                {formatCurrency(filtrados.reduce((s, i) => s + i.faturamento, 0))} em vendas
                {temAds && ` · ${formatCurrency(filtrados.reduce((s, i) => s + i.gastoAds, 0))} de Ads`} no filtro
              </span>
            </div>
            <Paginacao pagina={paginaAtual} totalPaginas={totalPaginas} onMudar={setPagina} />
          </section>
        </>
      )}
    </div>
  );
}

function CabecalhoOrdenavel({
  coluna,
  rotulo,
  numerica,
  ordenacao,
  onOrdenar,
}: {
  coluna: ColunaOrdenacao;
  rotulo: string;
  numerica?: boolean;
  ordenacao: { coluna: ColunaOrdenacao; desc: boolean };
  onOrdenar: (coluna: ColunaOrdenacao) => void;
}) {
  const ativa = ordenacao.coluna === coluna;
  return (
    <th className={numerica ? "rp-num" : undefined} aria-sort={ativa ? (ordenacao.desc ? "descending" : "ascending") : undefined}>
      <button type="button" className="abc-ordenar" onClick={() => onOrdenar(coluna)}>
        {rotulo}
        <span aria-hidden="true">{ativa ? (ordenacao.desc ? " ↓" : " ↑") : ""}</span>
      </button>
    </th>
  );
}

function LinhaDaTabela({
  item,
  agrupamento,
  comparavel,
  temAds,
  adsFalhou,
  margemSaudavel,
  onCopiarMlb,
  onCopiarFamilia,
}: {
  item: ItemCurva;
  agrupamento: Agrupamento;
  comparavel: boolean;
  temAds: boolean;
  adsFalhou: boolean;
  margemSaudavel: number;
  onCopiarMlb: (item: ItemCurva) => void;
  onCopiarFamilia: (item: ItemCurva) => void;
}) {
  // Na visão por SKU o título abre o anúncio principal do grupo (o que mais faturou).
  const link = linkDoAnuncio(item.itemIds[0]);
  const tendencia = ROTULO_TENDENCIA[item.tendencia];
  const semVender = diasDesde(item.ultimaVenda);
  // O MLB fica numa linha própria, com botão de copiar; aqui vai só o resto.
  const loja = item.lojas.length === 1 ? item.lojas[0] : `${item.lojas.length} lojas`;
  const identificacao =
    agrupamento === "sku"
      ? `${item.sku ? `SKU ${item.sku} · ` : ""}${item.itemIds.length} ${item.itemIds.length === 1 ? "anúncio" : "anúncios"} · ${loja}`
      : `${item.sku ? `SKU ${item.sku} · ` : item.quantidadeSkus > 1 ? `${item.quantidadeSkus} SKUs · ` : ""}${loja}`;
  const acos = item.receitaAds > 0 ? (item.gastoAds / item.receitaAds) * 100 : null;
  // Num grupo com vários anúncios (visão por SKU), "em 2 de 5" em vez de sim/não.
  const varios = item.itemIds.length > 1;
  const deQuantos = (n: number) => `em ${n} de ${item.itemIds.length}`;

  return (
    <tr>
      <td>
        <div className="abc-classe-celula">
          <SeloClasse classe={item.classe} />
          {item.posicao !== null && <small>{item.posicao}º</small>}
        </div>
      </td>
      <td>
        <div className="rp-anuncio">
          {item.thumbnail ? <img src={item.thumbnail.replace(/^http:/, "https:")} alt="" loading="lazy" /> : <div className="rp-thumb-vazia" />}
          <div>
            {link ? (
              <a
                href={link}
                target="_blank"
                rel="noreferrer"
                title={item.itemIds.length > 1 ? `Abrir o anúncio ${item.itemIds[0]}, o que mais vendeu desse produto` : "Abrir o anúncio no Mercado Livre"}
              >
                {item.titulo}
              </a>
            ) : (
              <span>{item.titulo}</span>
            )}
            <div className="abc-codigo" title={item.itemIds.length > 1 ? item.itemIds.join(", ") : undefined}>
              <code>{item.itemIds[0]}</code>
              {item.itemIds.length > 1 && <span>+{item.itemIds.length - 1}</span>}
              <button
                type="button"
                onClick={() => onCopiarMlb(item)}
                aria-label={item.itemIds.length === 1 ? `Copiar o código ${item.itemIds[0]}` : `Copiar os ${item.itemIds.length} códigos MLB`}
                title={item.itemIds.length === 1 ? "Copiar o MLB" : `Copiar os ${item.itemIds.length} MLBs`}
              >
                <IconCopy size={13} />
              </button>
            </div>
            <small title={agrupamento === "sku" ? item.lojas.join(", ") : undefined}>{identificacao}</small>
          </div>
        </div>
      </td>
      <td>
        {item.familias.length > 0 ? (
          <div className="abc-codigo" title={item.familias.length > 1 ? item.familias.join(", ") : undefined}>
            <code>{item.familias[0]}</code>
            {item.familias.length > 1 && <span>+{item.familias.length - 1}</span>}
            <button
              type="button"
              onClick={() => onCopiarFamilia(item)}
              aria-label={item.familias.length === 1 ? `Copiar o código da família ${item.familias[0]}` : `Copiar os ${item.familias.length} códigos de família`}
              title={item.familias.length === 1 ? "Copiar o código da família" : `Copiar os ${item.familias.length} códigos de família`}
            >
              <IconCopy size={13} />
            </button>
          </div>
        ) : (
          <span className="rp-mudo" title="O Mercado Livre não informa família pra esse anúncio (formato antigo, com as cores dentro do mesmo MLB)">
            —
          </span>
        )}
      </td>
      <td className="rp-num">
        {item.participacao !== null && item.acumulado !== null ? (
          <div className="rp-celula-dupla">
            <b>{percentual(item.participacao)}</b>
            <small>acumulado {percentual(item.acumulado)}</small>
          </div>
        ) : (
          <span className="rp-mudo">—</span>
        )}
      </td>
      <td className="rp-num">
        <b>{formatCurrency(item.faturamento)}</b>
      </td>
      <td className="rp-num">
        <div className="rp-celula-dupla">
          <b>{inteiro(item.unidades)}</b>
          {item.unidades > 0 && <small>{formatCurrency(item.faturamento / item.unidades)} cada</small>}
        </div>
      </td>
      <td className="rp-num">
        {item.margemPercentual !== null ? (
          <div className="rp-celula-dupla">
            <b>{percentual(item.margemPercentual)}</b>
            <small>{formatCurrency(item.margem)}</small>
            {item.margemPercentual < margemSaudavel && <small className="rp-texto-ruim">{item.margemPercentual < 0 ? "negativa" : "abaixo da saudável"}</small>}
          </div>
        ) : (
          <span className="rp-mudo">{item.faturamento > 0 ? "sem custo" : "—"}</span>
        )}
      </td>
      <td className="rp-num">
        {!temAds ? (
          <span className="rp-mudo">…</span>
        ) : item.gastoAds > 0 ? (
          <div
            className="rp-celula-dupla"
            title={`${inteiro(item.cliques)} clique(s)${acos !== null ? ` · ACOS ${percentual(acos)} (gasto ÷ vendas que o Mercado Livre atribui ao anúncio pago)` : ""}`}
          >
            <b>{formatCurrency(item.gastoAds)}</b>
            <small>{item.pesoAds !== null ? `${percentual(item.pesoAds)} do faturamento` : "sem venda no período"}</small>
            {item.lucroPercentual !== null && (
              <small className={item.lucroPercentual < 0 ? "rp-texto-ruim" : undefined}>sobra {percentual(item.lucroPercentual)} de margem</small>
            )}
          </div>
        ) : (
          <span className="rp-mudo">sem gasto</span>
        )}
      </td>
      <td>
        <div className="abc-agora">
          {!item.promocaoConhecida ? (
            <span className="rp-mudo" title="Ainda não conferido no Mercado Livre. A conferência roda a cada 3 horas.">
              Promoção: —
            </span>
          ) : item.anunciosEmPromocao > 0 ? (
            <span
              title={
                item.exemploDePromocao
                  ? `De ${formatCurrency(item.exemploDePromocao.de)} por ${formatCurrency(item.exemploDePromocao.por)}`
                  : undefined
              }
            >
              <Status tom="bom">{varios ? `Promoção ${deQuantos(item.anunciosEmPromocao)}` : "Em promoção"}</Status>
            </span>
          ) : (
            <Status tom="neutro">Sem promoção</Status>
          )}
          {!temAds ? (
            <span className="rp-mudo">{adsFalhou ? "Ads: —" : "Ads: …"}</span>
          ) : item.anunciosComAdsAtivo > 0 ? (
            <span title={item.campanhas.length > 0 ? `Campanha: ${item.campanhas.join(", ")}` : undefined}>
              <Status tom="bom">{varios ? `Ads ativo ${deQuantos(item.anunciosComAdsAtivo)}` : "Ads ativo"}</Status>
            </span>
          ) : (
            <Status tom="neutro">Sem Ads ativo</Status>
          )}
          {temAds && item.campanhas.length > 0 && (
            <small title={item.campanhas.join(", ")}>
              {item.campanhas[0]}
              {item.campanhas.length > 1 && ` +${item.campanhas.length - 1}`}
            </small>
          )}
          {item.anunciosPausados > 0 && (
            <small className="rp-texto-ruim">{varios ? `${item.anunciosPausados} anúncio(s) pausado(s)` : "anúncio pausado"}</small>
          )}
        </div>
      </td>
      <td>
        {item.tendencia === "nenhuma" ? (
          <span className="rp-mudo">sem venda</span>
        ) : comparavel ? (
          <div className="rp-celula-dupla">
            <Status tom={tendencia.tom}>
              {tendencia.rotulo}
              {item.variacao !== null && ` ${item.variacao > 0 ? "+" : ""}${item.variacao.toFixed(0)}%`}
            </Status>
            <small>antes: {formatCurrency(item.faturamentoAnterior)}</small>
          </div>
        ) : (
          <span className="rp-mudo">—</span>
        )}
      </td>
      <td>
        {semVender === null ? (
          <span className="rp-mudo">—</span>
        ) : (
          <span className={semVender >= 15 ? "rp-texto-ruim" : undefined}>{semVender === 0 ? "hoje" : semVender === 1 ? "ontem" : `há ${semVender} dias`}</span>
        )}
      </td>
    </tr>
  );
}
