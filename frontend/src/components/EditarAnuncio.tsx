import { useEffect, useState, type FormEvent } from "react";
import { fetchLojas, type Loja } from "../api/lojas";
import {
  buscarAnuncio,
  alterarSku,
  consultarCusto,
  fetchHistoricoSku,
  type AnuncioEditavel,
  type HistoricoSku,
} from "../api/editarAnuncio";
import "./Repricing.css";
import "./EditarAnuncio.css";

const moeda = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });

// Chave usada pro SKU de anúncio sem variações nos campos de edição.
const SEM_VARIACAO = 0;

function textoDoCusto(custo: number | null): string {
  return custo === null ? "sem custo na planilha" : `custo ${moeda.format(custo)}`;
}

export function EditarAnuncio() {
  const [lojas, setLojas] = useState<Loja[]>([]);
  const [lojaId, setLojaId] = useState<number | "">("");
  const [codigo, setCodigo] = useState("");
  const [anuncio, setAnuncio] = useState<AnuncioEditavel | null>(null);
  const [novos, setNovos] = useState<Record<number, string>>({});
  const [custosNovos, setCustosNovos] = useState<Record<number, number | null>>({});
  const [confirmando, setConfirmando] = useState(false);
  const [ocupado, setOcupado] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [historico, setHistorico] = useState<HistoricoSku[]>([]);

  function recarregarHistorico() {
    fetchHistoricoSku().then(setHistorico).catch(() => undefined);
  }

  useEffect(() => {
    fetchLojas()
      .then(setLojas)
      .catch(() => setErro("Não consegui carregar as lojas."));
    recarregarHistorico();
  }, []);

  function limparEdicao() {
    setNovos({});
    setCustosNovos({});
    setConfirmando(false);
  }

  async function buscar(e: FormEvent) {
    e.preventDefault();
    if (lojaId === "" || !codigo.trim()) return;
    setOcupado(true);
    setErro(null);
    setAviso(null);
    setAnuncio(null);
    limparEdicao();
    try {
      setAnuncio(await buscarAnuncio(lojaId, codigo));
    } catch (err) {
      setErro(err instanceof Error ? err.message : "Falha ao buscar o anúncio.");
    } finally {
      setOcupado(false);
    }
  }

  function digitar(chave: number, valor: string) {
    setNovos((n) => ({ ...n, [chave]: valor }));
    setCustosNovos((c) => {
      const copia = { ...c };
      delete copia[chave];
      return copia;
    });
    setConfirmando(false);
  }

  async function conferirCusto(chave: number) {
    const sku = (novos[chave] ?? "").trim();
    if (!sku) return;
    try {
      const custo = await consultarCusto(sku);
      setCustosNovos((c) => ({ ...c, [chave]: custo }));
    } catch {
      // Só informativo: sem o custo, a troca do SKU continua possível.
    }
  }

  const linhas = anuncio
    ? anuncio.variacoes.length > 0
      ? anuncio.variacoes.map((v) => ({ chave: v.id, nome: v.nome, sku: v.sku, custo: v.custo }))
      : [{ chave: SEM_VARIACAO, nome: "SKU do anúncio", sku: anuncio.sku, custo: anuncio.custo }]
    : [];

  const mudancas = linhas
    .map((l) => ({ ...l, novo: (novos[l.chave] ?? "").trim() }))
    .filter((l) => l.novo && l.novo !== l.sku);

  async function salvar() {
    if (!anuncio || mudancas.length === 0) return;
    setOcupado(true);
    setErro(null);
    setAviso(null);
    try {
      const atualizado = await alterarSku({
        lojaId: anuncio.lojaId,
        itemId: anuncio.itemId,
        ...(anuncio.variacoes.length > 0
          ? { variacoes: mudancas.map((m) => ({ id: m.chave, sku: m.novo })) }
          : { sku: mudancas[0].novo }),
      });
      setAnuncio(atualizado);
      limparEdicao();
      setAviso("SKU alterado no Mercado Livre. No Financeiro, clique em Atualizar pra ver o custo novo.");
    } catch (err) {
      setErro(err instanceof Error ? err.message : "Falha ao alterar o SKU.");
      setConfirmando(false);
    } finally {
      setOcupado(false);
      recarregarHistorico();
    }
  }

  return (
    <div className="rp ea">
      <header className="rp-cabecalho">
        <div>
          <span className="rp-eyebrow">Mercado Livre</span>
          <h1>Editar anúncio</h1>
          <p>Troque o SKU de um anúncio pela API oficial. Nada muda sem você confirmar, e preço, estoque e fotos não são tocados.</p>
        </div>
      </header>

      <form className="rp-cartao ea-busca" onSubmit={buscar}>
        <select
          className="ea-entrada"
          value={lojaId}
          onChange={(e) => setLojaId(e.target.value ? Number(e.target.value) : "")}
          aria-label="Loja"
        >
          <option value="">Escolha a loja…</option>
          {lojas.map((l) => (
            <option key={l.id} value={l.id}>
              {l.nome}
            </option>
          ))}
        </select>
        <input
          type="text"
          className="ea-entrada"
          placeholder="Código MLB ou link do anúncio"
          value={codigo}
          onChange={(e) => setCodigo(e.target.value)}
          aria-label="Anúncio"
        />
        <button type="submit" className="rp-botao rp-botao-primario" disabled={ocupado || lojaId === "" || !codigo.trim()}>
          Buscar
        </button>
      </form>

      {erro && (
        <div className="rp-faixa rp-faixa-erro" role="alert">
          {erro}
        </div>
      )}
      {aviso && <div className="rp-faixa rp-faixa-ok">{aviso}</div>}
      {ocupado && <div className="rp-vazio">Aguarde…</div>}

      {anuncio && (
        <div className="rp-cartao">
          <div className="ea-anuncio">
            {anuncio.foto && <img src={anuncio.foto} alt="" />}
            <div>
              <strong>{anuncio.titulo}</strong>
              <p className="rp-mudo">
                {anuncio.lojaNome} · {anuncio.itemId} · {moeda.format(anuncio.preco)}
              </p>
            </div>
          </div>

          {linhas.map((l) => (
            <div className="ea-linha" key={l.chave}>
              <strong>{l.nome}</strong>
              <div className="ea-sku">
                <div>{l.sku ?? "(sem SKU)"}</div>
                <small className="rp-mudo">{textoDoCusto(l.custo)}</small>
              </div>
              <div>
                <input
                  type="text"
                  className="ea-entrada"
                  placeholder="SKU novo"
                  value={novos[l.chave] ?? ""}
                  onChange={(e) => digitar(l.chave, e.target.value)}
                  onBlur={() => conferirCusto(l.chave)}
                  aria-label={`SKU novo — ${l.nome}`}
                />
                {l.chave in custosNovos && <small className="rp-mudo">{textoDoCusto(custosNovos[l.chave])}</small>}
              </div>
            </div>
          ))}

          {confirmando ? (
            <div className="rp-faixa rp-faixa-aviso">
              <div>
                <strong>Confirma a troca no anúncio {anuncio.itemId}?</strong>
                {mudancas.map((m) => (
                  <div key={m.chave} className="ea-sku">
                    {m.nome}: {m.sku ?? "(sem SKU)"} → <b>{m.novo}</b>
                  </div>
                ))}
                <div className="ea-acoes">
                  <button type="button" className="rp-botao rp-botao-primario" onClick={salvar} disabled={ocupado}>
                    Sim, trocar agora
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
                onClick={() => setConfirmando(true)}
                disabled={mudancas.length === 0 || ocupado}
              >
                Alterar SKU
              </button>
            </div>
          )}
        </div>
      )}

      {historico.length > 0 && (
        <div className="rp-cartao ea-rolagem">
          <strong>Últimas trocas</strong>
          <table className="ea-historico">
            <thead>
              <tr>
                <th>Quando</th>
                <th>Quem</th>
                <th>Loja</th>
                <th>Anúncio</th>
                <th>Antes</th>
                <th>Depois</th>
              </tr>
            </thead>
            <tbody>
              {historico.map((h) => (
                <tr key={h.id}>
                  <td>{new Date(h.criadoEm).toLocaleString("pt-BR")}</td>
                  <td>{h.usuarioNome ?? "—"}</td>
                  <td>{h.lojaNome}</td>
                  <td>{h.itemId}</td>
                  <td>{h.skuAntigo ?? "(sem SKU)"}</td>
                  <td>{h.skuNovo}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
