import { useEffect, useMemo, useRef, useState } from "react";
import type { ItemCurva } from "../utils/curvaAbc";

// A curva em si: itens ordenados do maior pro menor no eixo X (em % dos
// itens) e a participação acumulada no eixo Y. Um eixo só de cada lado — o
// "Pareto" clássico com barras + linha em duas escalas é mais difícil de ler.
// As três classes aparecem como faixas de fundo com rótulo, nunca só por cor.

const ALTURA = 280;
const MARGEM = { esquerda: 44, direita: 16, topo: 30, base: 42 };
const MAX_PONTOS_NA_LINHA = 400;
const LARGURA_MINIMA_PRO_ROTULO = 70;

const CLASSES = [
  { classe: "A", cor: "var(--abc-a)" },
  { classe: "B", cor: "var(--abc-b)" },
  { classe: "C", cor: "var(--abc-c)" },
] as const;

const percentual = (v: number) => `${v.toFixed(1).replace(".", ",")}%`;

interface Props {
  // Só os itens dentro da curva (classe A, B ou C com valor positivo), já em ordem.
  itens: ItemCurva[];
  nomeDoCriterio: string;
  formatarValor: (valor: number) => string;
}

export function CurvaAbcGrafico({ itens, nomeDoCriterio, formatarValor }: Props) {
  const caixa = useRef<HTMLDivElement>(null);
  const [largura, setLargura] = useState(760);
  const [indice, setIndice] = useState<number | null>(null);

  useEffect(() => {
    const el = caixa.current;
    if (!el) return;
    const observador = new ResizeObserver(([entrada]) => setLargura(Math.max(320, Math.floor(entrada.contentRect.width))));
    observador.observe(el);
    return () => observador.disconnect();
  }, []);

  const n = itens.length;
  const areaLargura = largura - MARGEM.esquerda - MARGEM.direita;
  const areaAltura = ALTURA - MARGEM.topo - MARGEM.base;
  const x = (fracao: number) => MARGEM.esquerda + fracao * areaLargura;
  const y = (percentualAcumulado: number) => MARGEM.topo + (1 - percentualAcumulado / 100) * areaAltura;

  const { caminho, faixas } = useMemo(() => {
    const passo = Math.max(1, Math.ceil(n / MAX_PONTOS_NA_LINHA));
    const pontos: string[] = [`M ${x(0).toFixed(1)} ${y(0).toFixed(1)}`];
    itens.forEach((item, i) => {
      if (i % passo === 0 || i === n - 1) pontos.push(`L ${x((i + 1) / n).toFixed(1)} ${y(item.acumulado ?? 0).toFixed(1)}`);
    });
    let inicio = 0;
    const faixasCalculadas = CLASSES.map(({ classe, cor }) => {
      const quantidade = itens.filter((i) => i.classe === classe).length;
      const faixa = { classe, cor, quantidade, de: inicio / Math.max(n, 1), ate: (inicio + quantidade) / Math.max(n, 1) };
      inicio += quantidade;
      return faixa;
    });
    return { caminho: pontos.join(" "), faixas: faixasCalculadas };
    // x/y dependem só de largura, que já está na lista.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [itens, n, largura]);

  if (n === 0) {
    return <div className="rp-vazio">Sem vendas nesse recorte pra desenhar a curva.</div>;
  }

  const selecionado = indice !== null ? itens[Math.min(indice, n - 1)] : null;
  const xSelecionado = indice !== null ? x((Math.min(indice, n - 1) + 1) / n) : 0;

  function moverPara(clientX: number) {
    const el = caixa.current;
    if (!el) return;
    const fracao = (clientX - el.getBoundingClientRect().left - MARGEM.esquerda) / areaLargura;
    setIndice(Math.min(n - 1, Math.max(0, Math.round(fracao * n) - 1)));
  }

  function aoTeclar(e: React.KeyboardEvent) {
    const passo = e.shiftKey ? 10 : 1;
    const atual = indice ?? 0;
    if (e.key === "ArrowRight") setIndice(Math.min(n - 1, atual + passo));
    else if (e.key === "ArrowLeft") setIndice(Math.max(0, atual - passo));
    else if (e.key === "Home") setIndice(0);
    else if (e.key === "End") setIndice(n - 1);
    else return;
    e.preventDefault();
  }

  const faixaA = faixas[0];
  const acumuladoDaClasseA = faixaA.quantidade > 0 ? (itens[faixaA.quantidade - 1].acumulado ?? 0) : 0;

  return (
    <div
      ref={caixa}
      className="abc-grafico"
      tabIndex={0}
      role="img"
      aria-label={`Curva ABC por ${nomeDoCriterio}: os ${faixaA.quantidade} itens da classe A (${percentual((faixaA.quantidade / n) * 100)} dos itens) somam ${percentual(acumuladoDaClasseA)}. Use as setas pra percorrer os itens.`}
      onPointerMove={(e) => moverPara(e.clientX)}
      onPointerLeave={() => setIndice(null)}
      onFocus={() => setIndice((atual) => atual ?? 0)}
      onBlur={() => setIndice(null)}
      onKeyDown={aoTeclar}
    >
      <svg width={largura} height={ALTURA} aria-hidden="true">
        {faixas.map(
          (f) =>
            f.quantidade > 0 && (
              <g key={f.classe}>
                <rect x={x(f.de)} y={MARGEM.topo} width={Math.max(0, x(f.ate) - x(f.de))} height={areaAltura} fill={f.cor} opacity={0.08} />
                {/* tira colorida na base, com 2px de respiro entre as classes */}
                <rect x={x(f.de) + 1} y={MARGEM.topo + areaAltura + 3} width={Math.max(0, x(f.ate) - x(f.de) - 2)} height={4} rx={2} fill={f.cor} />
                {x(f.ate) - x(f.de) >= LARGURA_MINIMA_PRO_ROTULO && (
                  <>
                    <rect x={x(f.de) + 8} y={MARGEM.topo - 19} width={10} height={10} rx={2} fill={f.cor} />
                    <text x={x(f.de) + 23} y={MARGEM.topo - 10} className="abc-grafico-rotulo">
                      Classe {f.classe}
                    </text>
                  </>
                )}
              </g>
            )
        )}

        {[0, 25, 50, 75, 100].map((marca) => (
          <g key={marca}>
            <line x1={MARGEM.esquerda} x2={largura - MARGEM.direita} y1={y(marca)} y2={y(marca)} className="abc-grafico-grade" />
            <text x={MARGEM.esquerda - 8} y={y(marca) + 4} textAnchor="end" className="abc-grafico-eixo">
              {marca}%
            </text>
            <text x={x(marca / 100)} y={ALTURA - 22} textAnchor={marca === 0 ? "start" : marca === 100 ? "end" : "middle"} className="abc-grafico-eixo">
              {marca}%
            </text>
          </g>
        ))}
        <text x={x(0.5)} y={ALTURA - 5} textAnchor="middle" className="abc-grafico-eixo">
          % dos itens, do que mais pesa pro que menos pesa
        </text>

        <path d={caminho} className="abc-grafico-linha" />

        {selecionado && (
          <>
            <line x1={xSelecionado} x2={xSelecionado} y1={MARGEM.topo} y2={MARGEM.topo + areaAltura} className="abc-grafico-mira" />
            <circle cx={xSelecionado} cy={y(selecionado.acumulado ?? 0)} r={5} className="abc-grafico-ponto" />
          </>
        )}
      </svg>

      <ul className="abc-legenda" aria-hidden="true">
        {faixas.map((f) => (
          <li key={f.classe}>
            <i style={{ background: f.cor }} />
            Classe {f.classe}: {f.quantidade} {f.quantidade === 1 ? "item" : "itens"}
          </li>
        ))}
      </ul>

      {selecionado && indice !== null && (
        <div
          className="abc-dica"
          style={xSelecionado > largura / 2 ? { right: largura - xSelecionado + 12 } : { left: xSelecionado + 12 }}
        >
          <strong>{percentual(selecionado.acumulado ?? 0)}</strong>
          <span>
            de {nomeDoCriterio} nos {Math.min(indice, n - 1) + 1} primeiros ({percentual(((Math.min(indice, n - 1) + 1) / n) * 100)} dos itens)
          </span>
          <span className="abc-dica-item">
            <i style={{ background: CLASSES.find((c) => c.classe === selecionado.classe)?.cor }} aria-hidden="true" />
            {selecionado.posicao}º · classe {selecionado.classe} · {formatarValor(selecionado.valor ?? 0)}
          </span>
          <span className="abc-dica-titulo">{selecionado.titulo}</span>
        </div>
      )}
    </div>
  );
}
