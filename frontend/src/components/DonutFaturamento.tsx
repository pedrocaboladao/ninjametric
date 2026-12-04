import { useState } from "react";
import { formatCurrency } from "../utils/format";

// Gráfico de pizza "pra onde vai o faturamento" do feed de vendas da Shopee
// (tema claro .rp). A legenda ao lado carrega nome, valor e percentual de cada
// fatia — a cor nunca é a única pista — e as linhas de detalhe (ex.: cupom,
// frete e outras taxas dentro de "Demais descontos").
export interface DetalheFatia {
  label: string;
  texto: string;
  titulo?: string;
}

export interface FatiaFaturamento {
  chave: string;
  label: string;
  valor: number;
  cor: string;
  titulo?: string;
  detalhes?: DetalheFatia[];
}

const TAMANHO = 200;
const CENTRO = TAMANHO / 2;
const RAIO = 78;
const ESPESSURA = 28;
const CIRCUNFERENCIA = 2 * Math.PI * RAIO;
// Folga entre fatias, em unidades do traçado (≈2px na tela).
const FOLGA = 2;

function percentual(valor: number, total: number): string {
  return `${((valor / total) * 100).toFixed(1).replace(".", ",")}%`;
}

export function DonutFaturamento({
  fatias,
  total,
  margemNegativa,
}: {
  fatias: FatiaFaturamento[];
  // Faturamento do período: é a base dos percentuais.
  total: number;
  // Preenchido só quando a margem do período é negativa (não vira fatia).
  margemNegativa?: number;
}) {
  const [ativa, setAtiva] = useState<string | null>(null);
  if (total <= 0) return null;

  const visiveis = fatias.filter((f) => f.valor > 0);
  // Com margem negativa os custos somam mais que o faturamento: o desenho usa a
  // soma das fatias (pra fechar o círculo); os percentuais seguem sobre o faturamento.
  const somaDesenho = visiveis.reduce((s, f) => s + f.valor, 0);
  const destaque = visiveis.find((f) => f.chave === ativa) ?? null;

  let acumulado = 0;
  const arcos = visiveis.map((f) => {
    const comprimento = (f.valor / somaDesenho) * CIRCUNFERENCIA;
    const inicio = acumulado;
    acumulado += comprimento;
    const visivel = Math.max(comprimento - (visiveis.length > 1 ? FOLGA : 0), 0.5);
    return { fatia: f, inicio, visivel };
  });

  return (
    <section className="rp-cartao fs-donut-cartao">
      <h2>Para onde vai o faturamento</h2>
      <div className="fs-donut-corpo">
        <div className="fs-donut">
          <svg viewBox={`0 0 ${TAMANHO} ${TAMANHO}`} role="img" aria-label="Divisão do faturamento por destino">
            <g transform={`rotate(-90 ${CENTRO} ${CENTRO})`}>
              {arcos.map(({ fatia, inicio, visivel }) => (
                <circle
                  key={fatia.chave}
                  cx={CENTRO}
                  cy={CENTRO}
                  r={RAIO}
                  fill="none"
                  stroke={fatia.cor}
                  strokeWidth={ESPESSURA}
                  strokeDasharray={`${visivel} ${CIRCUNFERENCIA - visivel}`}
                  strokeDashoffset={-inicio}
                  className={ativa && ativa !== fatia.chave ? "fs-donut-arco fs-donut-arco-apagado" : "fs-donut-arco"}
                  onMouseEnter={() => setAtiva(fatia.chave)}
                  onMouseLeave={() => setAtiva(null)}
                >
                  <title>{`${fatia.label}: ${formatCurrency(fatia.valor)} (${percentual(fatia.valor, total)})`}</title>
                </circle>
              ))}
            </g>
          </svg>
          <div className="fs-donut-centro" aria-hidden="true">
            <span>{destaque ? destaque.label : "Faturamento"}</span>
            <strong>{formatCurrency(destaque ? destaque.valor : total)}</strong>
            {destaque && <small>{percentual(destaque.valor, total)}</small>}
          </div>
        </div>

        <ul className="fs-legenda">
          {visiveis.map((f) => (
            <li
              key={f.chave}
              className={ativa === f.chave ? "fs-legenda-ativa" : undefined}
              onMouseEnter={() => setAtiva(f.chave)}
              onMouseLeave={() => setAtiva(null)}
              title={f.titulo}
            >
              <div className="fs-legenda-linha">
                <i style={{ background: f.cor }} />
                <span>{f.label}</span>
                <b>{formatCurrency(f.valor)}</b>
                <em>{percentual(f.valor, total)}</em>
              </div>
              {f.detalhes?.map((d) => (
                <div key={d.label} className="fs-legenda-detalhe" title={d.titulo}>
                  <span>{d.label}</span>
                  <span>{d.texto}</span>
                </div>
              ))}
            </li>
          ))}
          {margemNegativa !== undefined && (
            <li>
              <div className="fs-legenda-linha">
                <i className="fs-legenda-sem-cor" />
                <span>Margem de contribuição</span>
                <b className="fs-ruim">{formatCurrency(margemNegativa)}</b>
                <em className="fs-ruim">{percentual(margemNegativa, total)}</em>
              </div>
              <div className="fs-legenda-detalhe">
                <span>Negativa: os custos passaram do faturamento, por isso não aparece no gráfico.</span>
              </div>
            </li>
          )}
        </ul>
      </div>
    </section>
  );
}
