import { useMemo } from "react";
import { formatCurrency } from "../utils/format";

// Bloco "Top 5 produtos vendidos" dos feeds de vendas (Mercado Livre e Shopee):
// soma as vendas por anúncio e mostra os cinco com mais unidades, com a foto.
export interface VendaParaTop5 {
  itemId: string | number;
  titulo: string;
  thumbnail: string | null;
  quantidade: number;
  receitaTotal: number;
}

interface ProdutoAgregado {
  chave: string;
  titulo: string;
  thumbnail: string | null;
  quantidade: number;
  receitaTotal: number;
}

// "claro" é o visual das telas de tema claro (.rp), hoje o feed da Shopee: cartão
// branco, foto maior e uma barra fina comparando as unidades com o 1º lugar.
export function Top5Produtos({ vendas, variante = "escuro" }: { vendas: VendaParaTop5[]; variante?: "escuro" | "claro" }) {
  const top5 = useMemo(() => {
    const porItem = new Map<string, ProdutoAgregado>();
    for (const v of vendas) {
      const chave = String(v.itemId);
      const atual = porItem.get(chave);
      if (atual) {
        atual.quantidade += v.quantidade;
        atual.receitaTotal += v.receitaTotal;
        // Uma venda sem foto não apaga a foto que outra venda do mesmo anúncio trouxe.
        if (!atual.thumbnail && v.thumbnail) atual.thumbnail = v.thumbnail;
      } else {
        porItem.set(chave, {
          chave,
          titulo: v.titulo,
          thumbnail: v.thumbnail,
          quantidade: v.quantidade,
          receitaTotal: v.receitaTotal,
        });
      }
    }
    return Array.from(porItem.values())
      .sort((a, b) => b.quantidade - a.quantidade)
      .slice(0, 5);
  }, [vendas]);

  if (top5.length === 0) return null;

  if (variante === "claro") {
    const maior = top5[0].quantidade;
    return (
      <section className="rp-cartao fs-top5">
        <h2>Top 5 produtos vendidos</h2>
        <ol>
          {top5.map((p, i) => (
            <li key={p.chave}>
              <span className="fs-top5-posicao">{i + 1}</span>
              {p.thumbnail ? (
                <img src={p.thumbnail.replace(/^http:/, "https:")} alt="" loading="lazy" />
              ) : (
                <div className="fs-top5-sem-foto" />
              )}
              <div className="fs-top5-info">
                <span title={p.titulo}>{p.titulo}</span>
                <div className="fs-top5-barra">
                  <i style={{ width: `${maior > 0 ? Math.max((p.quantidade / maior) * 100, 3) : 0}%` }} />
                </div>
              </div>
              <div className="fs-top5-numeros">
                <b>{p.quantidade} un.</b>
                <small>{formatCurrency(p.receitaTotal)}</small>
              </div>
            </li>
          ))}
        </ol>
      </section>
    );
  }

  return (
    <div className="financeiro-donut-card">
      <span className="financeiro-stat-label">Top 5 produtos vendidos</span>
      <div className="financeiro-top5-lista">
        {top5.map((p, i) => (
          <div key={p.chave} className="financeiro-top5-item">
            <span className="financeiro-top5-posicao">{i + 1}</span>
            {p.thumbnail ? (
              <img src={p.thumbnail.replace(/^http:/, "https:")} alt="" className="financeiro-top5-foto" loading="lazy" />
            ) : (
              <div className="financeiro-top5-foto financeiro-top5-foto-vazia" />
            )}
            <div className="financeiro-top5-info">
              <span className="financeiro-top5-titulo">{p.titulo}</span>
            </div>
            <div className="financeiro-top5-numeros">
              <b>{p.quantidade} un.</b>
              <span className="financeiro-td-mudo">{formatCurrency(p.receitaTotal)}</span>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
