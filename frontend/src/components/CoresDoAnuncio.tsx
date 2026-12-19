import { useState } from "react";
import {
  trocarPrecosDasCores,
  type CorDoAnuncio,
  type PedidoDeCor,
  type PrecoDoAnuncio,
  type ResultadoDaCor,
} from "../api/editarAnuncioPreco";

// Troca o preço cheio de cada cor de um anúncio com variações dentro. A tela
// sugere tabela + 25%; nada é gravado antes da caixa de confirmação.

const moeda = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });

function reais(valor: number | null): string {
  return valor === null ? "sem preço na tabela" : moeda.format(valor);
}

function lerPreco(texto: string): number | null {
  const t = texto.replace(/r\$/i, "").replace(/\s/g, "");
  if (!t) return null;
  const normal = t.includes(",") ? t.replace(/\./g, "").replace(",", ".") : t;
  const n = Number(normal);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null;
}

function sugestaoDe(tabela: number | null): string {
  if (tabela === null) return "";
  return (Math.round(tabela * 1.25 * 100) / 100).toFixed(2).replace(".", ",");
}

interface Props {
  dados: PrecoDoAnuncio;
  lojaId: number;
  onGravou?: () => void;
}

export default function CoresDoAnuncio({ dados, lojaId, onGravou }: Props) {
  const [novos, setNovos] = useState<Record<number, string>>(() =>
    Object.fromEntries(dados.cores.map((c) => [c.variationId, sugestaoDe(c.precoTabela)]))
  );
  const [confirmando, setConfirmando] = useState(false);
  const [gravando, setGravando] = useState(false);
  const [resultado, setResultado] = useState<ResultadoDaCor[] | null>(null);
  const [erro, setErro] = useState<string | null>(null);

  const linhas = dados.cores.map((c: CorDoAnuncio) => {
    const novo = lerPreco(novos[c.variationId] ?? "");
    const mudou = novo !== null && Math.abs(novo - c.precoCheio) >= 0.005;
    const grande = mudou && novo !== null && (novo / c.precoCheio > 1.5 || novo / c.precoCheio < 0.5);
    return { cor: c, novo, mudou, grande };
  });
  const aTrocar = linhas.filter((l) => l.mudou && l.novo !== null);

  async function gravar() {
    setGravando(true);
    setErro(null);
    try {
      const pedidos: PedidoDeCor[] = aTrocar.map((l) => ({
        variationId: l.cor.variationId,
        precoHoje: l.cor.precoCheio,
        precoNovo: l.novo as number,
        confirmouMudancaGrande: l.grande,
      }));
      const loteId = crypto.randomUUID();
      setResultado(await trocarPrecosDasCores(lojaId, dados.itemId, pedidos, loteId));
      setConfirmando(false);
      onGravou?.();
    } catch (err) {
      setErro(err instanceof Error ? err.message : "Falha ao trocar o preço das cores.");
      setConfirmando(false);
    } finally {
      setGravando(false);
    }
  }

  return (
    <div className="ea-bloco">
      <div className="ea-rotulo">Cores deste anúncio</div>
      <table className="rp-tabela">
        <thead>
          <tr>
            <th>Cor</th>
            <th>SKU</th>
            <th>Preço cheio hoje</th>
            <th>Tabela</th>
            <th>Preço cheio novo</th>
          </tr>
        </thead>
        <tbody>
          {linhas.map(({ cor, grande }) => (
            <tr key={cor.variationId}>
              <td>{cor.cor}</td>
              <td>{cor.sku ?? "sem SKU"}</td>
              <td>{reais(cor.precoCheio)}</td>
              <td>{reais(cor.precoTabela)}</td>
              <td>
                <input
                  type="text"
                  inputMode="decimal"
                  value={novos[cor.variationId] ?? ""}
                  disabled={gravando || cor.precoTabela === null && !novos[cor.variationId]}
                  onChange={(e) => setNovos({ ...novos, [cor.variationId]: e.target.value })}
                  aria-label={`Preço novo da cor ${cor.cor}`}
                />
                {grande && <span> mudança de mais de 50%</span>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      {erro && <div className="rp-faixa rp-faixa-aviso">{erro}</div>}

      {confirmando ? (
        <div className="rp-faixa rp-faixa-aviso">
          <strong>
            Trocar o preço de {aTrocar.length} {aTrocar.length === 1 ? "cor" : "cores"}?
          </strong>
          <ul>
            {aTrocar.map((l) => (
              <li key={l.cor.variationId}>
                {l.cor.cor}: {reais(l.cor.precoCheio)} → {reais(l.novo)}
                {l.grande ? " (mudança de mais de 50%)" : ""}
              </li>
            ))}
          </ul>
          <div className="ea-acoes">
            <button type="button" className="rp-botao" onClick={gravar} disabled={gravando}>
              Sim, trocar agora
            </button>
            <button type="button" className="rp-botao" onClick={() => setConfirmando(false)} disabled={gravando}>
              Cancelar
            </button>
          </div>
        </div>
      ) : (
        <div className="ea-acoes">
          <button type="button" className="rp-botao" onClick={() => setConfirmando(true)} disabled={gravando || aTrocar.length === 0}>
            Trocar o preço de {aTrocar.length} {aTrocar.length === 1 ? "cor" : "cores"}
          </button>
        </div>
      )}

      {resultado && (
        <ul>
          {resultado.map((r) => {
            const cor = dados.cores.find((c) => c.variationId === r.variationId);
            const nome = cor?.cor ?? `cor ${r.variationId}`;
            if (r.semMudanca) return <li key={r.variationId}>{nome}: já estava nesse preço</li>;
            if (!r.ok) return <li key={r.variationId}>{nome}: não gravou. {r.erro}</li>;
            return (
              <li key={r.variationId}>
                {nome}: {reais(r.precoAntes ?? null)} → {reais(r.precoDepois ?? null)}
                {r.aviso ? ` (${r.aviso})` : ""}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
