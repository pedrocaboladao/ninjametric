import { useCallback, useEffect, useState } from "react";
import { tirarCores, fetchHistoricoVariacoes, type AnuncioEditavel, type HistoricoVariacao } from "../api/editarAnuncio";

// Aba SKU do Editar anúncio: tirar cores (variações) de dentro de um anúncio.
// Nasceu em 15/12/2026 (anúncio vendendo cor que não está na Tabela de Preços).
// Não tem volta: a cor posta de novo nasce como variação nova, sem as vendas
// dela. Por isso pede a palavra TIRAR, mostra estoque e vendas de cada cor
// marcada, e o servidor guarda a variação inteira antes de tirar.

const RESULTADO: Record<string, string> = {
  tirada: "Tirada",
  pedido: "Pedido sem resposta",
  recusado: "Recusado pelo ML",
  nao_saiu: "ML aceitou, mas não saiu",
  adicionar: "Adição sem resposta",
  adicionada: "Adicionada",
  nao_entrou: "ML aceitou, mas não entrou",
};

export function EditarAnuncioTirarCores({
  anuncio,
  aoTirar,
}: {
  anuncio: AnuncioEditavel;
  aoTirar: (novo: AnuncioEditavel) => void;
}) {
  const [marcadas, setMarcadas] = useState<number[]>([]);
  const [confirmando, setConfirmando] = useState(false);
  const [palavra, setPalavra] = useState("");
  const [ocupado, setOcupado] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [historico, setHistorico] = useState<HistoricoVariacao[]>([]);

  const recarregarHistorico = useCallback(() => {
    fetchHistoricoVariacoes().then(setHistorico).catch(() => undefined);
  }, []);

  // Relê também quando o número de cores muda (cor tirada aqui ou adicionada
  // no quadro "Adicionar cor").
  const quantasCores = anuncio.variacoes.length;
  useEffect(() => {
    recarregarHistorico();
  }, [recarregarHistorico, quantasCores]);

  const cores = anuncio.variacoes;
  const foraDaTabela = cores.filter((v) => v.custo === null);
  const escolhidas = cores.filter((v) => marcadas.includes(v.id));
  const ficariaSemCor = escolhidas.length >= cores.length;

  function alternar(id: number) {
    setMarcadas((m) => (m.includes(id) ? m.filter((x) => x !== id) : [...m, id]));
    setConfirmando(false);
    setPalavra("");
  }

  async function tirar() {
    setOcupado(true);
    setErro(null);
    setAviso(null);
    try {
      const r = await tirarCores({
        lojaId: anuncio.lojaId,
        itemId: anuncio.itemId,
        variacaoIds: escolhidas.map((v) => v.id),
        base: cores.map((v) => v.id),
      });
      setMarcadas([]);
      setConfirmando(false);
      setPalavra("");
      setAviso(`Tirada${r.tiradas.length > 1 ? "s" : ""} do anúncio: ${r.tiradas.map((t) => t.nome).join(", ")}.`);
      aoTirar(r.anuncio);
    } catch (err) {
      setErro(err instanceof Error ? err.message : "Falha ao tirar as cores.");
    } finally {
      setOcupado(false);
      recarregarHistorico();
    }
  }

  if (cores.length < 2 && historico.length === 0) return null;

  return (
    <>
      {cores.length >= 2 && (
        <div className="rp-cartao">
          <strong>Tirar cores deste anúncio</strong>
          <p className="rp-mudo">
            Marque as cores que vão sair. Não tem volta: se a cor for posta de novo, ela nasce como cor nova, sem as vendas dela.
            {foraDaTabela.length > 0 && ` ${foraDaTabela.length} cor${foraDaTabela.length > 1 ? "es" : ""} com SKU fora da Tabela de Preços.`}
          </p>

          {erro && (
            <div className="rp-faixa rp-faixa-erro" role="alert">
              {erro}
            </div>
          )}
          {aviso && <div className="rp-faixa rp-faixa-ok">{aviso}</div>}

          {cores.map((v) => (
            <label className="ea-linha" key={v.id}>
              <span>
                <input type="checkbox" checked={marcadas.includes(v.id)} onChange={() => alternar(v.id)} disabled={ocupado} />{" "}
                <strong>{v.nome}</strong>
              </span>
              <span className="ea-sku">
                {v.sku ?? "(sem SKU)"}
                {v.custo === null && <small className="ea-selo">fora da Tabela</small>}
              </span>
              <small className="rp-mudo">
                estoque {v.estoque ?? "—"} · vendidas {v.vendidas ?? "—"}
              </small>
            </label>
          ))}

          {confirmando ? (
            <div className="rp-faixa rp-faixa-aviso">
              <div>
                <strong>
                  Tirar {escolhidas.length} cor{escolhidas.length > 1 ? "es" : ""} do anúncio {anuncio.itemId}?
                </strong>
                {escolhidas.map((v) => (
                  <div key={v.id} className="ea-sku">
                    {v.nome} — {v.sku ?? "(sem SKU)"} — estoque {v.estoque ?? "—"}, vendidas {v.vendidas ?? "—"}
                  </div>
                ))}
                {escolhidas.some((v) => (v.vendidas ?? 0) > 0) && (
                  <div>Atenção: tem cor marcada que já vendeu. A venda fica na conta, mas a cor some do anúncio.</div>
                )}
                <div>Não tem volta. Pra confirmar, escreva TIRAR:</div>
                <input
                  type="text"
                  className="ea-entrada"
                  value={palavra}
                  onChange={(e) => setPalavra(e.target.value)}
                  aria-label="Escreva TIRAR para confirmar"
                />
                <div className="ea-acoes">
                  <button
                    type="button"
                    className="rp-botao rp-botao-primario"
                    onClick={tirar}
                    disabled={ocupado || palavra.trim().toUpperCase() !== "TIRAR"}
                  >
                    Sim, tirar agora
                  </button>
                  <button type="button" className="rp-botao" onClick={() => setConfirmando(false)} disabled={ocupado}>
                    Cancelar
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <div className="ea-acoes">
              {foraDaTabela.length > 0 && foraDaTabela.length < cores.length && (
                <button type="button" className="rp-botao" onClick={() => setMarcadas(foraDaTabela.map((v) => v.id))} disabled={ocupado}>
                  Marcar as fora da Tabela
                </button>
              )}
              <button
                type="button"
                className="rp-botao rp-botao-primario"
                onClick={() => setConfirmando(true)}
                disabled={ocupado || escolhidas.length === 0 || ficariaSemCor}
                title={ficariaSemCor ? "O anúncio não pode ficar sem nenhuma cor." : undefined}
              >
                Tirar {escolhidas.length > 0 ? escolhidas.length : ""} cor{escolhidas.length > 1 ? "es" : ""}
              </button>
            </div>
          )}
        </div>
      )}

      {historico.length > 0 && (
        <div className="rp-cartao ea-rolagem">
          <strong>Últimas cores tiradas e adicionadas</strong>
          <table className="ea-historico">
            <thead>
              <tr>
                <th>Quando</th>
                <th>Quem</th>
                <th>Loja</th>
                <th>Anúncio</th>
                <th>Cor</th>
                <th>SKU</th>
                <th>Estoque / vendidas</th>
                <th>Resultado</th>
              </tr>
            </thead>
            <tbody>
              {historico.map((h) => (
                <tr key={h.id}>
                  <td>{new Date(h.criadoEm).toLocaleString("pt-BR")}</td>
                  <td>{h.usuarioNome ?? "—"}</td>
                  <td>{h.lojaNome}</td>
                  <td title={h.titulo ?? undefined}>{h.itemId}</td>
                  <td>{h.nome ?? h.variacaoId}</td>
                  <td>{h.sku ?? "(sem SKU)"}</td>
                  <td>
                    {h.estoque ?? "—"} / {h.vendidas ?? "—"}
                  </td>
                  <td title={h.erro ?? undefined}>{RESULTADO[h.resultado] ?? h.resultado}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
