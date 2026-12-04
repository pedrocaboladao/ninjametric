import { useCallback, useEffect, useMemo, useState } from "react";
import { fetchVendasFinanceirasShopee } from "../api/financeiroShopee";
import { fetchLojasShopee, type Loja } from "../api/lojas";
import type { VendaFinanceiraShopee, ResultadoFinanceiroShopee } from "../types/financeiroShopee";
import { formatCurrency, formatDataHora } from "../utils/format";
import { useBuscaComCancelamento } from "../hooks/useBuscaComCancelamento";
import { BotaoPlanilhaCustos } from "./BotaoPlanilhaCustos";
import { Top5Produtos } from "./Top5Produtos";
import { DonutFaturamento, type FatiaFaturamento } from "./DonutFaturamento";
import "./Repricing.css";
import "./FinanceiroShopee.css";

// Margem da LINHA: se o afiliado ainda está pendente (estimado), a linha mostra a margem
// antes dele — nenhuma venda isolada leva um custo de afiliado inventado.
function margemLinha(v: VendaFinanceiraShopee): number | null {
  if (v.margemContribuicao === null) return null;
  return v.comissaoAfiliadoEstimada ? v.margemContribuicao + v.comissaoAfiliadoTotal : v.margemContribuicao;
}

function margemLinhaPercentual(v: VendaFinanceiraShopee): number | null {
  const m = margemLinha(v);
  return m !== null && v.receitaTotal > 0 ? (m / v.receitaTotal) * 100 : null;
}

// Cor do número de margem no tema claro (.rp): abaixo de zero, abaixo de 15% e o resto.
function classeMargem(margemPercentual: number | null): string {
  if (margemPercentual === null) return "fs-neutro";
  if (margemPercentual < 0) return "fs-ruim";
  if (margemPercentual < 15) return "fs-alerta";
  return "fs-bom";
}

function classePilula(margemPercentual: number | null): string {
  if (margemPercentual === null) return "fs-pilula-neutra";
  if (margemPercentual < 0) return "fs-pilula-ruim";
  if (margemPercentual < 15) return "fs-pilula-alerta";
  return "fs-pilula-bom";
}

function dataISO(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function hojeISO(): string {
  return dataISO(new Date());
}

function diasAtrasISO(dias: number): string {
  const d = new Date();
  d.setDate(d.getDate() - dias);
  return dataISO(d);
}

type ChaveOrdenacao =
  | "titulo"
  | "lojaNome"
  | "sku"
  | "orderSn"
  | "dataCriacao"
  | "valorUnitario"
  | "quantidade"
  | "receitaTotal"
  | "custoTotal"
  | "impostoTotal"
  | "taxaShopeeTotal"
  | "comissaoAfiliadoTotal"
  | "cupomVendedorTotal"
  | "freteVendedorTotal"
  | "outrasTaxasTotal"
  | "margemContribuicao"
  | "margemPercentual";

interface Coluna {
  chave: ChaveOrdenacao;
  label: string;
  numerica?: boolean;
}

const COLUNAS: Coluna[] = [
  { chave: "titulo", label: "Anúncio" },
  { chave: "lojaNome", label: "Conta" },
  { chave: "sku", label: "SKU" },
  { chave: "orderSn", label: "Pedido" },
  { chave: "dataCriacao", label: "Data" },
  { chave: "valorUnitario", label: "Valor Unit.", numerica: true },
  { chave: "quantidade", label: "Qtd.", numerica: true },
  { chave: "receitaTotal", label: "Faturamento", numerica: true },
  { chave: "custoTotal", label: "Custo (-)", numerica: true },
  { chave: "impostoTotal", label: "Imposto (-)", numerica: true },
  { chave: "taxaShopeeTotal", label: "Taxa Shopee (-)", numerica: true },
  { chave: "comissaoAfiliadoTotal", label: "Comissão Afiliado (-)", numerica: true },
  { chave: "cupomVendedorTotal", label: "Cupom (-)", numerica: true },
  { chave: "freteVendedorTotal", label: "Frete (-)", numerica: true },
  { chave: "outrasTaxasTotal", label: "Outras Taxas (-)", numerica: true },
  { chave: "margemContribuicao", label: "Margem Contrib. (=)", numerica: true },
  { chave: "margemPercentual", label: "MC em %", numerica: true },
];

function valorOrdenacao(v: VendaFinanceiraShopee, chave: ChaveOrdenacao): number | string {
  if (chave === "dataCriacao") return new Date(v.dataCriacao).getTime();
  const bruto = v[chave] as unknown;
  if (bruto === null || bruto === undefined) return -Infinity;
  return bruto as number | string;
}

function comparar(a: VendaFinanceiraShopee, b: VendaFinanceiraShopee, chave: ChaveOrdenacao, direcao: 1 | -1): number {
  const va = valorOrdenacao(a, chave);
  const vb = valorOrdenacao(b, chave);
  if (typeof va === "string" && typeof vb === "string") return va.localeCompare(vb) * direcao;
  return ((va as number) - (vb as number)) * direcao;
}

export function FinanceiroShopee() {
  const [lojas, setLojas] = useState<Loja[]>([]);
  const [lojaFiltro, setLojaFiltro] = useState<number | "todas" | "minhas">("todas");
  const [dataInicio, setDataInicio] = useState(() => hojeISO());
  const [dataFim, setDataFim] = useState(() => hojeISO());
  const [ordenacao, setOrdenacao] = useState<{ chave: ChaveOrdenacao; direcao: 1 | -1 }>({
    chave: "dataCriacao",
    direcao: -1,
  });

  useEffect(() => {
    fetchLojasShopee().then(setLojas).catch(() => {});
  }, []);

  const periodoValido = Boolean(dataInicio && dataFim && dataInicio <= dataFim);
  const buscarVendas = useCallback(
    (forcar: boolean) => fetchVendasFinanceirasShopee(lojaFiltro, dataInicio, dataFim, forcar),
    [lojaFiltro, dataInicio, dataFim]
  );
  const {
    dados: resultado,
    erro,
    atualizando,
    atualizarAgora,
  } = useBuscaComCancelamento<ResultadoFinanceiroShopee>(buscarVendas, periodoValido);

  const vendas = resultado?.vendas ?? null;
  const resumoPedidos = resultado?.resumoPedidos ?? null;
  const gastoAdsTotal = resultado?.gastoAdsTotal ?? 0;

  function ordenarPor(chave: ChaveOrdenacao) {
    setOrdenacao((atual) =>
      atual.chave === chave ? { chave, direcao: atual.direcao === 1 ? -1 : 1 } : { chave, direcao: 1 }
    );
  }

  const vendasOrdenadas = useMemo(() => {
    if (!vendas) return null;
    return [...vendas].sort((a, b) => comparar(a, b, ordenacao.chave, ordenacao.direcao));
  }, [vendas, ordenacao]);

  const comMargem = vendas?.filter((v) => v.margemContribuicao !== null) ?? [];
  const receitaTotal = vendas?.reduce((s, v) => s + v.receitaTotal, 0) ?? 0;
  const custoTotalGeral = vendas?.reduce((s, v) => s + (v.custoTotal ?? 0), 0) ?? 0;
  const impostoTotalGeral = vendas?.reduce((s, v) => s + v.impostoTotal, 0) ?? 0;
  const taxaShopeeTotalGeral = vendas?.reduce((s, v) => s + v.taxaShopeeTotal, 0) ?? 0;
  const comissaoAfiliadoTotalGeral =
    vendas?.reduce((s, v) => s + (v.comissaoAfiliadoEstimada ? 0 : v.comissaoAfiliadoTotal), 0) ?? 0;
  // Afiliado ainda não informado pela Shopee: o total considera uma estimativa (média do
  // anúncio). A linha de cada venda mostra esse valor marcado como "pendente (estim.)",
  // mas a margem da linha continua antes dele (ver margemLinha).
  const afiliadoPendenteEstimadoGeral =
    vendas?.reduce((s, v) => s + (v.comissaoAfiliadoEstimada ? v.comissaoAfiliadoTotal : 0), 0) ?? 0;
  const vendasAfiliadoPendente = vendas?.filter((v) => v.comissaoAfiliadoEstimada).length ?? 0;
  const cupomVendedorTotalGeral = vendas?.reduce((s, v) => s + v.cupomVendedorTotal, 0) ?? 0;
  const freteVendedorTotalGeral = vendas?.reduce((s, v) => s + v.freteVendedorTotal, 0) ?? 0;
  const outrasTaxasTotalGeral = vendas?.reduce((s, v) => s + v.outrasTaxasTotal, 0) ?? 0;
  const margemTotal = comMargem.reduce((s, v) => s + (v.margemContribuicao ?? 0), 0);
  const margemPercentualMedia = receitaTotal > 0 ? (margemTotal / receitaTotal) * 100 : null;
  const semCustoCadastrado = (vendas?.length ?? 0) - comMargem.length;
  // Vendas sem custo cadastrado ainda entram no card "Vendas" e em
  // "Custo, Imposto & Taxa" (imposto/taxa/cupom não dependem do custo) mas
  // ficam de fora inteiras da soma de margem — sem mostrar esse valor, os
  // três cards nunca batem entre si e parece que a conta está errada
  // quando na real é só custo faltando cadastrar (mesmo problema já exposto
  // no Financeiro do Mercado Livre via o "não calculado" do donut).
  const receitaSemCustoCadastrado =
    vendas?.filter((v) => v.margemContribuicao === null).reduce((s, v) => s + v.receitaTotal, 0) ?? 0;

  // Gasto de Ads não é por venda (vem por dia, no nível da loja inteira) —
  // por isso só desconta aqui, no total da janela, igual ao Financeiro do ML.
  const margemAposAds = margemTotal - gastoAdsTotal;
  const margemAposAdsPercentual = receitaTotal > 0 ? (margemAposAds / receitaTotal) * 100 : null;

  const custosETaxasTotal =
    custoTotalGeral +
    impostoTotalGeral +
    taxaShopeeTotalGeral +
    comissaoAfiliadoTotalGeral +
    afiliadoPendenteEstimadoGeral +
    cupomVendedorTotalGeral +
    freteVendedorTotalGeral +
    outrasTaxasTotalGeral;
  const afiliadoTotalGeral = comissaoAfiliadoTotalGeral + afiliadoPendenteEstimadoGeral;
  const demaisDescontosGeral = cupomVendedorTotalGeral + freteVendedorTotalGeral + outrasTaxasTotalGeral;
  // O que sobra das vendas sem custo cadastrado depois de imposto e taxas: não é
  // custo nem margem, é faturamento que ficou sem conta.
  const semContaGeral = Math.max(0, receitaTotal - custosETaxasTotal - margemTotal);

  const periodoEhHoje = dataInicio === hojeISO() && dataFim === hojeISO();
  const periodoEh7Dias = dataInicio === diasAtrasISO(7) && dataFim === hojeISO();

  // Cores na ordem validada da paleta de gráficos (vizinhas distinguíveis também
  // pra daltônicos); cada destino mantém sempre a mesma cor.
  const fatias: FatiaFaturamento[] = [
    { chave: "custo", label: "Custo do produto", valor: custoTotalGeral, cor: "#2a78d6" },
    { chave: "taxa", label: "Taxa Shopee", valor: taxaShopeeTotalGeral, cor: "#eb6834" },
    { chave: "margem", label: "Margem de contribuição", valor: Math.max(0, margemTotal), cor: "#1baf7a" },
    { chave: "imposto", label: "Imposto", valor: impostoTotalGeral, cor: "#eda100" },
    {
      chave: "afiliado",
      label: "Comissão de afiliado",
      valor: afiliadoTotalGeral,
      cor: "#e87ba4",
      titulo:
        "Comissão do programa de afiliados da Shopee (AMS) — só vem diferente de zero quando a venda veio de link de afiliado/creator.",
      detalhes:
        vendasAfiliadoPendente > 0
          ? [
              {
                label: "Pendente (estimado)",
                texto: `~${formatCurrency(afiliadoPendenteEstimadoGeral)}`,
                titulo: `Afiliado ainda não informado pela Shopee em ${vendasAfiliadoPendente} venda(s) recente(s). É uma estimativa pela taxa média de afiliado de cada anúncio nos pedidos já pagos, e já está descontada da margem total. Cada linha mostra o valor estimado dela, marcado como pendente.`,
              },
            ]
          : undefined,
    },
    {
      chave: "demais",
      label: "Cupom, frete e outras taxas",
      valor: demaisDescontosGeral,
      cor: "#6250d6",
      detalhes: [
        { label: "Cupom do vendedor", texto: formatCurrency(cupomVendedorTotalGeral) },
        { label: "Frete do vendedor", texto: formatCurrency(freteVendedorTotalGeral) },
        {
          label: "Outras taxas",
          texto: formatCurrency(outrasTaxasTotalGeral),
          titulo:
            "Taxa de Devolução Fácil e qualquer outro desconto do extrato da Shopee que as demais linhas não explicam. Faz a margem bater com o valor que a Shopee de fato repassa.",
        },
      ],
    },
    {
      chave: "sem-conta",
      label: "Sem custo cadastrado",
      valor: semContaGeral,
      cor: "#b5b4ac",
      titulo:
        "Faturamento das vendas sem custo na planilha, já tirando imposto e taxas. Fica fora da margem até o custo ser cadastrado.",
    },
  ];

  return (
    <div className="rp fs">
      <header className="rp-cabecalho">
        <div>
          <span className="rp-eyebrow">Financeiro · Shopee</span>
          <h1>Feed de vendas Shopee</h1>
          <p>
            Receita, custo do produto, comissão + taxa de serviço da Shopee, cupom, frete do vendedor e imposto por
            venda.
          </p>
        </div>
        <div className="rp-cabecalho-acoes">
          <BotaoPlanilhaCustos className="rp-botao fs-link" />
          <button
            type="button"
            className="rp-botao rp-botao-primario"
            onClick={atualizarAgora}
            disabled={atualizando}
            title="Buscar dados novos agora, sem esperar o cache"
          >
            {atualizando ? "Atualizando…" : "Atualizar"}
          </button>
        </div>
      </header>

      <section className="rp-cartao fs-filtros" aria-label="Filtros">
        <div className="fs-filtro-grupo">
          <span className="fs-filtro-rotulo">Período</span>
          <button
            type="button"
            className={periodoEhHoje ? "rp-chip rp-chip-ativo" : "rp-chip"}
            onClick={() => {
              setDataInicio(hojeISO());
              setDataFim(hojeISO());
            }}
          >
            Hoje
          </button>
          <button
            type="button"
            className={periodoEh7Dias ? "rp-chip rp-chip-ativo" : "rp-chip"}
            onClick={() => {
              setDataInicio(diasAtrasISO(7));
              setDataFim(hojeISO());
            }}
          >
            7 dias
          </button>
          <i className="fs-divisor" />
          <input
            type="date"
            className="fs-data"
            aria-label="Data inicial"
            value={dataInicio}
            max={dataFim}
            onChange={(e) => setDataInicio(e.target.value)}
          />
          <span className="fs-ate">até</span>
          <input
            type="date"
            className="fs-data"
            aria-label="Data final"
            value={dataFim}
            min={dataInicio}
            max={hojeISO()}
            onChange={(e) => setDataFim(e.target.value)}
          />
        </div>
        <div className="fs-filtro-grupo">
          <span className="fs-filtro-rotulo">Loja</span>
          <select
            className="rp-seletor"
            value={lojaFiltro}
            onChange={(e) => {
              const valor = e.target.value;
              setLojaFiltro(valor === "todas" || valor === "minhas" ? valor : Number(valor));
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
        </div>
      </section>

      {erro && <div className="rp-faixa rp-faixa-erro">{erro}</div>}
      {resultado && resultado.pedidosNaoConciliados > 0 && (
        <div className="rp-faixa rp-faixa-aviso">
          {resultado.pedidosNaoConciliados} pedido{resultado.pedidosNaoConciliados > 1 ? "s" : ""} com diferença grande
          (mais de 10%) entre a conta e o valor que a Shopee repassa. A diferença não entrou na margem desses.
        </div>
      )}
      {resultado && resultado.pedidosReembolsados > 0 && (
        <div className="rp-faixa rp-faixa-aviso">
          {resultado.pedidosReembolsados} pedido{resultado.pedidosReembolsados > 1 ? "s" : ""} concluído
          {resultado.pedidosReembolsados > 1 ? "s" : ""} e depois reembolsado{resultado.pedidosReembolsados > 1 ? "s" : ""} ao
          comprador ficaram fora das vendas e da margem.
        </div>
      )}
      {resultado && resultado.pedidosSemTaxa > 0 && (
        <div className="rp-faixa rp-faixa-erro">
          A Shopee não devolveu o extrato de {resultado.pedidosSemTaxa} pedido{resultado.pedidosSemTaxa > 1 ? "s" : ""} deste
          período (taxas, comissão de afiliado, cupom e frete). Nesses, esses custos aparecem como zero e a margem fica
          maior que a real. Clique em Atualizar para tentar de novo.
        </div>
      )}

      {!erro && vendasOrdenadas === null && <div className="rp-vazio">Carregando vendas…</div>}

      {vendasOrdenadas !== null && vendasOrdenadas.length === 0 && (
        <div className="rp-vazio">Nenhuma venda encontrada nesse período.</div>
      )}

      {vendas && vendasOrdenadas && vendasOrdenadas.length > 0 && (
        <>
          <section className="fs-kpis" aria-label="Resumo do período">
            <div className="fs-kpi">
              <span className="fs-kpi-rotulo">Faturamento</span>
              <strong>{formatCurrency(receitaTotal)}</strong>
              {resumoPedidos && (
                <span className="fs-kpi-sub">
                  {resumoPedidos.pedidosAprovados} {resumoPedidos.pedidosAprovados === 1 ? "venda aprovada" : "vendas aprovadas"}{" "}
                  · Total: {resumoPedidos.totalPedidos} · Canceladas: {resumoPedidos.pedidosCancelados}
                </span>
              )}
            </div>
            <div className="fs-kpi">
              <span className="fs-kpi-rotulo">Custo, imposto e taxas</span>
              <strong>{formatCurrency(custosETaxasTotal)}</strong>
              <span className="fs-kpi-sub">
                {receitaTotal > 0
                  ? `${((custosETaxasTotal / receitaTotal) * 100).toFixed(1).replace(".", ",")}% do faturamento`
                  : "—"}
              </span>
            </div>
            <div className="fs-kpi">
              <span className="fs-kpi-rotulo">Margem de contribuição</span>
              <strong className={classeMargem(margemPercentualMedia)}>{formatCurrency(margemTotal)}</strong>
              {margemPercentualMedia !== null && (
                <span className={`fs-pilula ${classePilula(margemPercentualMedia)}`}>
                  {margemPercentualMedia.toFixed(2).replace(".", ",")}% do faturamento
                </span>
              )}
              {semCustoCadastrado > 0 && (
                <span className="fs-kpi-sub fs-alerta">
                  {semCustoCadastrado} sem custo cadastrado ({formatCurrency(receitaSemCustoCadastrado)} em vendas fora
                  da margem)
                </span>
              )}
            </div>
            <div className="fs-kpi">
              <span className="fs-kpi-rotulo">Margem após Ads</span>
              <strong className={classeMargem(margemAposAdsPercentual)}>{formatCurrency(margemAposAds)}</strong>
              <span className="fs-kpi-sub">
                Gasto Ads: {formatCurrency(gastoAdsTotal)}
                {margemAposAdsPercentual !== null ? ` · ${margemAposAdsPercentual.toFixed(2).replace(".", ",")}%` : ""}
              </span>
            </div>
          </section>

          <div className="fs-graficos">
            <DonutFaturamento
              fatias={fatias}
              total={receitaTotal}
              margemNegativa={margemTotal < 0 ? margemTotal : undefined}
            />
            <Top5Produtos vendas={vendas} variante="claro" />
          </div>

          <section className="rp-cartao rp-tabela-cartao">
            <div className="rp-barra">
              <h2>Vendas do período</h2>
              <span className="rp-mudo">
                {vendasOrdenadas.length} {vendasOrdenadas.length === 1 ? "linha" : "linhas"} · clique no título de uma
                coluna pra ordenar
              </span>
            </div>
            <div className="rp-tabela-rolagem">
              <table className="rp-tabela fs-tabela">
                <thead>
                  <tr>
                    {COLUNAS.map((c) => (
                      <th key={c.chave} className={c.numerica ? "rp-num" : undefined} onClick={() => ordenarPor(c.chave)}>
                        {c.label} {ordenacao.chave === c.chave && (ordenacao.direcao === 1 ? "↑" : "↓")}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {vendasOrdenadas.map((v) => (
                    <tr key={`${v.orderSn}-${v.itemId}-${v.sku}`}>
                      <td>
                        <div className="rp-anuncio">
                          {v.thumbnail ? (
                            <img src={v.thumbnail.replace(/^http:/, "https:")} alt="" loading="lazy" />
                          ) : (
                            <div className="rp-thumb-vazia" />
                          )}
                          <div>
                            <span title={v.titulo}>{v.titulo}</span>
                            {v.itemBrinde && (
                              <em
                                className="fs-tag"
                                title="A própria Shopee zerou o preço desse item — é o 'brinde' de uma promoção tipo kit/combo. O custo é real, o faturamento é R$0 por desenho da promoção."
                              >
                                Brinde (preço zerado pela Shopee)
                              </em>
                            )}
                          </div>
                        </div>
                      </td>
                      <td>{v.lojaNome}</td>
                      <td className="fs-mono">{v.sku ?? "—"}</td>
                      <td className="fs-mono">{v.orderSn}</td>
                      <td>{formatDataHora(v.dataCriacao)}</td>
                      <td className="rp-num">{formatCurrency(v.valorUnitario)}</td>
                      <td className="rp-num">{v.quantidade}</td>
                      <td className="rp-num fs-forte">{formatCurrency(v.receitaTotal)}</td>
                      <td className="rp-num fs-custo">{v.custoTotal !== null ? formatCurrency(v.custoTotal) : "—"}</td>
                      <td className="rp-num fs-custo">{formatCurrency(v.impostoTotal)}</td>
                      <td className="rp-num fs-custo">{formatCurrency(v.taxaShopeeTotal)}</td>
                      <td
                        className="rp-num fs-custo"
                        title={
                          v.comissaoAfiliadoEstimada
                            ? "Estimativa: a Shopee ainda não informou o afiliado desta venda (só informa quando o pedido é concluído). O valor é a taxa média de afiliado deste anúncio nos pedidos já pagos aplicada a esta venda. A margem desta linha NÃO desconta esse valor; o total no topo desconta."
                            : undefined
                        }
                      >
                        {v.comissaoAfiliadoEstimada ? (
                          <div className="rp-celula-dupla">
                            <span>~{formatCurrency(v.comissaoAfiliadoTotal)}</span>
                            <small>pendente (estim.)</small>
                          </div>
                        ) : (
                          formatCurrency(v.comissaoAfiliadoTotal)
                        )}
                      </td>
                      <td className="rp-num fs-custo">{formatCurrency(v.cupomVendedorTotal)}</td>
                      <td className="rp-num fs-custo">{formatCurrency(v.freteVendedorTotal)}</td>
                      <td
                        className="rp-num fs-custo"
                        title="Taxa de Devolução Fácil e outros descontos do extrato da Shopee que as outras colunas não explicam."
                      >
                        {formatCurrency(v.outrasTaxasTotal)}
                      </td>
                      <td
                        className={`rp-num fs-forte ${classeMargem(margemLinhaPercentual(v))}`}
                        title={
                          v.comissaoAfiliadoEstimada
                            ? "Margem ANTES do afiliado (pendente). Se esta venda for de afiliado, a margem real será menor."
                            : undefined
                        }
                      >
                        {v.margemContribuicao !== null
                          ? `${formatCurrency(margemLinha(v) ?? 0)}${v.comissaoAfiliadoEstimada ? "*" : ""}`
                          : "não cadastrado"}
                      </td>
                      <td className="rp-num">
                        {margemLinhaPercentual(v) !== null ? (
                          <span className={`fs-pilula ${classePilula(margemLinhaPercentual(v))}`}>
                            {margemLinhaPercentual(v)!.toFixed(2).replace(".", ",")}%
                          </span>
                        ) : (
                          "—"
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}
    </div>
  );
}
