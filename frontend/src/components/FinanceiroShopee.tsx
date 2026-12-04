import { useCallback, useEffect, useMemo, useState } from "react";
import { fetchVendasFinanceirasShopee } from "../api/financeiroShopee";
import { fetchLojasShopee, type Loja } from "../api/lojas";
import type { VendaFinanceiraShopee, ResultadoFinanceiroShopee } from "../types/financeiroShopee";
import { formatCurrency, formatDataHora } from "../utils/format";
import { useBuscaComCancelamento } from "../hooks/useBuscaComCancelamento";
import { BotaoPlanilhaCustos } from "./BotaoPlanilhaCustos";
import { Top5Produtos } from "./Top5Produtos";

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

function classeMargem(margemPercentual: number | null): string {
  if (margemPercentual === null) return "financeiro-margem-neutra";
  if (margemPercentual < 0) return "financeiro-margem-negativa";
  if (margemPercentual < 15) return "financeiro-margem-alerta";
  return "financeiro-margem-positiva";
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

  return (
    <div className="financeiro-page">
      <div className="financeiro-topo">
        <div>
          <span className="painel-eyebrow">Financeiro</span>
          <h1>Feed de vendas — Shopee</h1>
          <p className="painel-sub">
            Receita, custo do produto, comissão + taxa de serviço da Shopee, cupom, frete do vendedor e imposto por
            venda.
          </p>
          <BotaoPlanilhaCustos />
        </div>
        <div className="financeiro-filtros">
          <div className="financeiro-filtro-datas">
            <input
              type="date"
              className="dashboard-select"
              value={dataInicio}
              max={dataFim}
              onChange={(e) => setDataInicio(e.target.value)}
            />
            <span>até</span>
            <input
              type="date"
              className="dashboard-select"
              value={dataFim}
              min={dataInicio}
              max={hojeISO()}
              onChange={(e) => setDataFim(e.target.value)}
            />
            <button
              type="button"
              className="btn-responder financeiro-btn-hoje"
              onClick={() => {
                setDataInicio(hojeISO());
                setDataFim(hojeISO());
              }}
            >
              Hoje
            </button>
            <button
              type="button"
              className="btn-responder financeiro-btn-hoje"
              onClick={() => {
                setDataInicio(diasAtrasISO(7));
                setDataFim(hojeISO());
              }}
            >
              7 dias
            </button>
            <button
              type="button"
              className="btn-responder financeiro-btn-hoje"
              onClick={atualizarAgora}
              disabled={atualizando}
              title="Buscar dados novos agora, sem esperar o cache"
            >
              {atualizando ? "Atualizando..." : "Atualizar"}
            </button>
          </div>
          <select
            className="dashboard-select"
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
      </div>

      {erro && <div className="state-message state-error">{erro}</div>}
      {!erro && vendasOrdenadas === null && <div className="state-message">Carregando vendas...</div>}
      {resultado && resultado.pedidosNaoConciliados > 0 && (
        <div className="state-message">
          {resultado.pedidosNaoConciliados} pedido{resultado.pedidosNaoConciliados > 1 ? "s" : ""} com diferença grande
          (mais de 10%) entre a conta e o valor que a Shopee repassa. A diferença não entrou na margem desses.
        </div>
      )}
      {resultado && resultado.pedidosReembolsados > 0 && (
        <div className="state-message">
          {resultado.pedidosReembolsados} pedido{resultado.pedidosReembolsados > 1 ? "s" : ""} concluído
          {resultado.pedidosReembolsados > 1 ? "s" : ""} e depois reembolsado{resultado.pedidosReembolsados > 1 ? "s" : ""} ao
          comprador ficaram fora das vendas e da margem.
        </div>
      )}
      {resultado && resultado.pedidosSemTaxa > 0 && (
        <div className="state-message state-error">
          A Shopee não devolveu o extrato de {resultado.pedidosSemTaxa} pedido{resultado.pedidosSemTaxa > 1 ? "s" : ""} deste
          período (taxas, comissão de afiliado, cupom e frete). Nesses, esses custos aparecem como zero e a margem fica
          maior que a real. Clique em Atualizar para tentar de novo.
        </div>
      )}

      {vendasOrdenadas !== null && (
        <>
          {vendas && vendas.length > 0 && (
            <div className="financeiro-cards-cor">
              <div className="financeiro-card-cor financeiro-card-roxo">
                <div className="financeiro-card-cor-topo">
                  <span>Vendas</span>
                </div>
                <div className="financeiro-card-cor-corpo">
                  <span className="financeiro-card-cor-valor">{formatCurrency(receitaTotal)}</span>
                  <span className="financeiro-card-cor-sub">Faturamento Shopee</span>
                </div>
              </div>
              <div className="financeiro-card-cor financeiro-card-vermelho">
                <div className="financeiro-card-cor-topo">
                  <span>Custo, Imposto &amp; Taxa</span>
                </div>
                <div className="financeiro-card-cor-corpo">
                  <span className="financeiro-card-cor-valor">
                    {formatCurrency(
                      custoTotalGeral +
                        impostoTotalGeral +
                        taxaShopeeTotalGeral +
                        comissaoAfiliadoTotalGeral +
                        afiliadoPendenteEstimadoGeral +
                        cupomVendedorTotalGeral +
                        freteVendedorTotalGeral +
                        outrasTaxasTotalGeral
                    )}
                  </span>
                  <div className="financeiro-card-cor-linha">
                    <span>Custo</span>
                    <b>{formatCurrency(custoTotalGeral)}</b>
                  </div>
                  <div className="financeiro-card-cor-linha">
                    <span>Imposto</span>
                    <b>{formatCurrency(impostoTotalGeral)}</b>
                  </div>
                  <div className="financeiro-card-cor-linha">
                    <span>Taxa Shopee</span>
                    <b>{formatCurrency(taxaShopeeTotalGeral)}</b>
                  </div>
                  <div className="financeiro-card-cor-linha" title="Comissão do programa de afiliados da Shopee (AMS) — só vem diferente de zero quando a venda veio de link de afiliado/creator.">
                    <span>Comissão afiliado</span>
                    <b>{formatCurrency(comissaoAfiliadoTotalGeral)}</b>
                  </div>
                  {vendasAfiliadoPendente > 0 && (
                  <div
                    className="financeiro-card-cor-linha"
                    title={`Afiliado ainda não informado pela Shopee em ${vendasAfiliadoPendente} venda(s) recente(s). É uma estimativa pela taxa média de afiliado de cada anúncio nos pedidos já pagos, e já está descontada da margem total. Cada linha mostra o valor estimado dela, marcado como pendente.`}
                  >
                    <span>Afiliado pendente (estim.)</span>
                    <b>~{formatCurrency(afiliadoPendenteEstimadoGeral)}</b>
                  </div>
                  )}
                  <div className="financeiro-card-cor-linha">
                    <span>Cupom vendedor</span>
                    <b>{formatCurrency(cupomVendedorTotalGeral)}</b>
                  </div>
                  <div className="financeiro-card-cor-linha">
                    <span>Frete vendedor</span>
                    <b>{formatCurrency(freteVendedorTotalGeral)}</b>
                  </div>
                  <div
                    className="financeiro-card-cor-linha"
                    title="Taxa de Devolução Fácil e qualquer outro desconto do extrato da Shopee que as demais linhas não explicam. Faz a margem bater com o valor que a Shopee de fato repassa."
                  >
                    <span>Outras taxas</span>
                    <b>{formatCurrency(outrasTaxasTotalGeral)}</b>
                  </div>
                </div>
              </div>
              <div className="financeiro-card-cor financeiro-card-verde">
                <div className="financeiro-card-cor-topo">
                  <span>Margem de Contribuição</span>
                </div>
                <div className="financeiro-card-cor-corpo">
                  <span className={`financeiro-card-cor-valor ${classeMargem(margemPercentualMedia)}`}>
                    {formatCurrency(margemTotal)}
                  </span>
                  {margemPercentualMedia !== null && (
                    <span className="financeiro-card-cor-sub">({margemPercentualMedia.toFixed(2)}%)</span>
                  )}
                </div>
              </div>
            </div>
          )}

          {vendas && vendas.length > 0 && resumoPedidos && (
            <div className="financeiro-cards-secundarios">
              <div className="financeiro-stat-card">
                <span className="financeiro-stat-label">Qtd Vendas</span>
                <span className="financeiro-stat-valor">{resumoPedidos.pedidosAprovados}</span>
                <span className="financeiro-stat-sub">
                  Total: {resumoPedidos.totalPedidos} · Canceladas: {resumoPedidos.pedidosCancelados}
                </span>
                {semCustoCadastrado > 0 && (
                  <span className="financeiro-stat-sub">
                    {semCustoCadastrado} sem custo cadastrado ({formatCurrency(receitaSemCustoCadastrado)} em vendas
                    fora da margem)
                  </span>
                )}
              </div>
              <div className="financeiro-stat-card">
                <span className="financeiro-stat-label">Margem após Ads</span>
                <span className={`financeiro-stat-valor ${classeMargem(margemAposAdsPercentual)}`}>
                  {formatCurrency(margemAposAds)}
                </span>
                <span className="financeiro-stat-sub">
                  Gasto Ads: {formatCurrency(gastoAdsTotal)}
                  {margemAposAdsPercentual !== null ? ` · ${margemAposAdsPercentual.toFixed(2)}%` : ""}
                </span>
              </div>
            </div>
          )}

          {vendas && vendas.length > 0 && (
            <div className="financeiro-graficos-linha">
              <Top5Produtos vendas={vendas} />
            </div>
          )}

          {vendasOrdenadas.length === 0 && (
            <div className="state-message">Nenhuma venda encontrada nesse período.</div>
          )}

          {vendasOrdenadas.length > 0 && (
            <div className="financeiro-tabela-wrap">
              <table className="financeiro-tabela">
                <thead>
                  <tr>
                    {COLUNAS.map((c) => (
                      <th
                        key={c.chave}
                        className={c.numerica ? "financeiro-th-numero" : ""}
                        onClick={() => ordenarPor(c.chave)}
                      >
                        {c.label} {ordenacao.chave === c.chave && (ordenacao.direcao === 1 ? "↑" : "↓")}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {vendasOrdenadas.map((v) => (
                    <tr key={`${v.orderSn}-${v.itemId}-${v.sku}`}>
                      <td className="financeiro-td-titulo" title={v.titulo}>
                        {v.titulo}
                        {v.itemBrinde && (
                          <span
                            className="financeiro-tag-brinde"
                            title="A própria Shopee zerou o preço desse item — é o 'brinde' de uma promoção tipo kit/combo. O custo é real, o faturamento é R$0 por desenho da promoção."
                          >
                            Brinde (preço zerado pela Shopee)
                          </span>
                        )}
                      </td>
                      <td>{v.lojaNome}</td>
                      <td className="financeiro-td-sku">{v.sku ?? "—"}</td>
                      <td className="financeiro-td-sku">{v.orderSn}</td>
                      <td>{formatDataHora(v.dataCriacao)}</td>
                      <td className="financeiro-th-numero">{formatCurrency(v.valorUnitario)}</td>
                      <td className="financeiro-th-numero">{v.quantidade}</td>
                      <td className="financeiro-th-numero">{formatCurrency(v.receitaTotal)}</td>
                      <td className="financeiro-th-numero financeiro-td-custo">
                        {v.custoTotal !== null ? formatCurrency(v.custoTotal) : "—"}
                      </td>
                      <td className="financeiro-th-numero financeiro-td-custo">{formatCurrency(v.impostoTotal)}</td>
                      <td className="financeiro-th-numero financeiro-td-custo">{formatCurrency(v.taxaShopeeTotal)}</td>
                      <td
                        className="financeiro-th-numero financeiro-td-custo"
                        title={
                          v.comissaoAfiliadoEstimada
                            ? "Estimativa: a Shopee ainda não informou o afiliado desta venda (só informa quando o pedido é concluído). O valor é a taxa média de afiliado deste anúncio nos pedidos já pagos aplicada a esta venda. A margem desta linha NÃO desconta esse valor; o total no topo desconta."
                            : undefined
                        }
                      >
                        {v.comissaoAfiliadoEstimada ? (
                          <>
                            ~{formatCurrency(v.comissaoAfiliadoTotal)}
                            <br />
                            <small>
                              <i>pendente (estim.)</i>
                            </small>
                          </>
                        ) : (
                          formatCurrency(v.comissaoAfiliadoTotal)
                        )}
                      </td>
                      <td className="financeiro-th-numero financeiro-td-custo">{formatCurrency(v.cupomVendedorTotal)}</td>
                      <td className="financeiro-th-numero financeiro-td-custo">{formatCurrency(v.freteVendedorTotal)}</td>
                      <td
                        className="financeiro-th-numero financeiro-td-custo"
                        title="Taxa de Devolução Fácil e outros descontos do extrato da Shopee que as outras colunas não explicam."
                      >
                        {formatCurrency(v.outrasTaxasTotal)}
                      </td>
                      <td
                        className={`financeiro-th-numero financeiro-linha-margem ${classeMargem(margemLinhaPercentual(v))}`}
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
                      <td className={`financeiro-th-numero financeiro-linha-margem ${classeMargem(margemLinhaPercentual(v))}`}>
                        {margemLinhaPercentual(v) !== null ? `${margemLinhaPercentual(v)!.toFixed(2)}%` : "—"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </div>
  );
}
