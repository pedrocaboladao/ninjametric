import { useState } from "react";
import { adicionarCor, consultarCusto, type AnuncioEditavel } from "../api/editarAnuncio";

// Aba SKU do Editar anúncio: pôr uma cor nova dentro de um anúncio que já tem
// cores (15/12/2026). A cor nova copia preço, estoque e fotos de uma cor que já
// existe (o "modelo"); só mudam os campos da cor e o SKU, que tem que estar na
// Tabela de Preços. Pede a palavra ADICIONAR.

const moeda = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });

export function EditarAnuncioAdicionarCor({
  anuncio,
  aoAdicionar,
}: {
  anuncio: AnuncioEditavel;
  aoAdicionar: (novo: AnuncioEditavel) => void;
}) {
  const cores = anuncio.variacoes;
  const [modeloId, setModeloId] = useState<number>(cores[0]?.id ?? 0);
  const modelo = cores.find((v) => v.id === modeloId) ?? cores[0];
  const [valores, setValores] = useState<Record<string, string>>(() =>
    Object.fromEntries((cores[0]?.combinacao ?? []).map((c) => [c.id, c.valor]))
  );
  const [sku, setSku] = useState("");
  const [custo, setCusto] = useState<number | null | undefined>(undefined);
  const [confirmando, setConfirmando] = useState(false);
  const [palavra, setPalavra] = useState("");
  const [ocupado, setOcupado] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);

  if (!modelo || modelo.combinacao.length === 0) return null;

  const nome = modelo.combinacao.map((c) => (valores[c.id] ?? "").trim()).join(" · ");
  const repetida = cores.some((v) =>
    v.combinacao.every((c) => (valores[c.id] ?? "").trim().toLowerCase() === c.valor.trim().toLowerCase())
  );
  const faltaCampo = modelo.combinacao.some((c) => !(valores[c.id] ?? "").trim());
  const pronto = !faltaCampo && !repetida && sku.trim() !== "" && custo !== null && custo !== undefined;

  function trocarModelo(id: number) {
    setModeloId(id);
    const m = cores.find((v) => v.id === id);
    if (m) setValores(Object.fromEntries(m.combinacao.map((c) => [c.id, c.valor])));
    setConfirmando(false);
  }

  async function conferirSku() {
    const s = sku.trim();
    if (!s) return setCusto(undefined);
    try {
      setCusto(await consultarCusto(s));
    } catch {
      setCusto(undefined);
    }
  }

  async function adicionar() {
    setOcupado(true);
    setErro(null);
    setAviso(null);
    try {
      const r = await adicionarCor({
        lojaId: anuncio.lojaId,
        itemId: anuncio.itemId,
        modeloId: modelo.id,
        combinacao: Object.fromEntries(modelo.combinacao.map((c) => [c.id, (valores[c.id] ?? "").trim()])),
        sku: sku.trim(),
        base: cores.map((v) => v.id),
      });
      setAviso(`Cor adicionada: ${r.adicionada.nome} (${r.adicionada.sku}).`);
      setSku("");
      setCusto(undefined);
      setConfirmando(false);
      setPalavra("");
      aoAdicionar(r.anuncio);
    } catch (err) {
      setErro(err instanceof Error ? err.message : "Falha ao adicionar a cor.");
    } finally {
      setOcupado(false);
    }
  }

  return (
    <div className="rp-cartao">
      <strong>Adicionar cor neste anúncio</strong>
      <p className="rp-mudo">
        A cor nova copia o preço, o estoque e as fotos da cor escolhida como modelo. O SKU tem que estar na Tabela de Preços.
      </p>
      {erro && (
        <div className="rp-faixa rp-faixa-erro" role="alert">
          {erro}
        </div>
      )}
      {aviso && <div className="rp-faixa rp-faixa-ok">{aviso}</div>}

      <div className="ea-linha">
        <strong>Copiar de</strong>
        <select className="ea-entrada" value={modelo.id} onChange={(e) => trocarModelo(Number(e.target.value))} disabled={ocupado}>
          {cores.map((v) => (
            <option key={v.id} value={v.id}>
              {v.nome}
            </option>
          ))}
        </select>
        <small className="rp-mudo">
          preço {moeda.format(anuncio.preco)} · estoque {modelo.estoque ?? "—"}
        </small>
      </div>
      {modelo.combinacao.map((c) => (
        <div className="ea-linha" key={c.id}>
          <strong>{c.nome}</strong>
          <input
            type="text"
            className="ea-entrada"
            value={valores[c.id] ?? ""}
            onChange={(e) => {
              setValores((v) => ({ ...v, [c.id]: e.target.value }));
              setConfirmando(false);
            }}
            disabled={ocupado}
            aria-label={c.nome}
          />
          <span />
        </div>
      ))}
      <div className="ea-linha">
        <strong>SKU</strong>
        <input
          type="text"
          className="ea-entrada"
          placeholder="SKU da cor nova"
          value={sku}
          onChange={(e) => {
            setSku(e.target.value);
            setCusto(undefined);
            setConfirmando(false);
          }}
          onBlur={conferirSku}
          disabled={ocupado}
          aria-label="SKU da cor nova"
        />
        <small className="rp-mudo">
          {custo === undefined ? "" : custo === null ? "não está na Tabela de Preços" : `custo ${moeda.format(custo)}`}
        </small>
      </div>
      {repetida && <div className="rp-faixa rp-faixa-aviso">Já existe uma cor com esses valores no anúncio.</div>}

      {confirmando ? (
        <div className="rp-faixa rp-faixa-aviso">
          <div>
            <strong>
              Adicionar a cor {nome} ({sku.trim()}) no anúncio {anuncio.itemId}?
            </strong>
            <div>
              Copia de {modelo.nome}: estoque {modelo.estoque ?? "—"} e as mesmas fotos. Pra confirmar, escreva ADICIONAR:
            </div>
            <input
              type="text"
              className="ea-entrada"
              value={palavra}
              onChange={(e) => setPalavra(e.target.value)}
              aria-label="Escreva ADICIONAR para confirmar"
            />
            <div className="ea-acoes">
              <button
                type="button"
                className="rp-botao rp-botao-primario"
                onClick={adicionar}
                disabled={ocupado || !pronto || palavra.trim().toUpperCase() !== "ADICIONAR"}
              >
                Sim, adicionar agora
              </button>
              <button type="button" className="rp-botao" onClick={() => setConfirmando(false)} disabled={ocupado}>
                Cancelar
              </button>
            </div>
          </div>
        </div>
      ) : (
        <div className="ea-acoes">
          <button
            type="button"
            className="rp-botao rp-botao-primario"
            onClick={async () => {
              await conferirSku();
              setConfirmando(true);
            }}
            disabled={ocupado || faltaCampo || repetida || !sku.trim() || custo === null}
          >
            Adicionar cor
          </button>
        </div>
      )}
      {confirmando && !pronto && custo === null && <div className="rp-faixa rp-faixa-erro">O SKU não está na Tabela de Preços.</div>}
    </div>
  );
}
