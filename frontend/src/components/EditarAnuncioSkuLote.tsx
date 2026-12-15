import { useState } from "react";
import { conferirSkus, trocarSkus, type SkuConferido, type SkuTrocado } from "../api/editarAnuncio";

// Aba SKU, modo "Vários de uma vez": cola código e SKU novo, confere (não muda
// nada) e grava em levas. Anúncio cujo SKU novo não está na Tabela de Preços
// fica de fora até a pessoa incluir.

const moeda = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
const MAXIMO_NO_LOTE = 2000;
const LEVA_DA_CONFERENCIA = 50;
const LEVA_DA_GRAVACAO = 10;
const LINHAS_NA_TELA = 100;

const plural = (n: number, um: string, varios: string) => `${n.toLocaleString("pt-BR")} ${n === 1 ? um : varios}`;

function lerColagem(texto: string): { linhas: { itemId: string; skuNovo: string }[]; recusadas: string[] } {
  const linhas: { itemId: string; skuNovo: string }[] = [];
  const recusadas: string[] = [];
  const vistos = new Set<string>();
  for (const bruta of texto.split(/\r?\n/)) {
    const linha = bruta.trim();
    if (!linha) continue;
    const m = /^(MLB)-?(\d+)[\s;,]+(\S+)$/i.exec(linha);
    const itemId = m ? `MLB${m[2]}` : "";
    if (!m || vistos.has(itemId)) {
      recusadas.push(m ? `${linha} (código repetido)` : linha);
      continue;
    }
    vistos.add(itemId);
    linhas.push({ itemId, skuNovo: m[3] });
  }
  return { linhas, recusadas };
}

export function EditarAnuncioSkuLote({ lojaId, lojaNome, aoGravar }: { lojaId: number; lojaNome: string; aoGravar: () => void }) {
  const [texto, setTexto] = useState("");
  const [linhas, setLinhas] = useState<SkuConferido[] | null>(null);
  const [recusadas, setRecusadas] = useState<string[]>([]);
  const [andamento, setAndamento] = useState<string | null>(null);
  const [incluirForaDaPlanilha, setIncluirForaDaPlanilha] = useState(false);
  const [confirmando, setConfirmando] = useState(false);
  const [resultados, setResultados] = useState<Map<string, SkuTrocado>>(new Map());
  const [resumo, setResumo] = useState<string | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const ocupado = andamento !== null;

  async function conferir() {
    const colado = lerColagem(texto);
    setErro(null);
    setResumo(null);
    setResultados(new Map());
    setConfirmando(false);
    setIncluirForaDaPlanilha(false);
    setRecusadas(colado.recusadas);
    setLinhas(null);
    if (colado.linhas.length === 0) {
      setErro("Não achei nenhuma linha com código e SKU. Exemplo: MLB1234567890 RESIFLEX-18KG-BRANCO");
      return;
    }
    if (colado.linhas.length > MAXIMO_NO_LOTE) {
      setErro(`São ${colado.linhas.length} anúncios. Cole no máximo ${MAXIMO_NO_LOTE} por vez.`);
      return;
    }
    const conferidas: SkuConferido[] = [];
    try {
      for (let i = 0; i < colado.linhas.length; i += LEVA_DA_CONFERENCIA) {
        setAndamento(`Conferindo ${i} de ${colado.linhas.length}…`);
        conferidas.push(...(await conferirSkus(lojaId, colado.linhas.slice(i, i + LEVA_DA_CONFERENCIA))));
      }
      setLinhas(conferidas);
    } catch (err) {
      setErro(err instanceof Error ? err.message : "Falha ao conferir os anúncios.");
    } finally {
      setAndamento(null);
    }
  }

  const trocaveis = (linhas ?? []).filter((l) => l.problema === null && !l.semMudanca && resultados.get(l.itemId)?.ok !== true);
  const foraDaPlanilha = trocaveis.filter((l) => l.foraDaPlanilha);
  const prontas = trocaveis.filter((l) => !l.foraDaPlanilha || incluirForaDaPlanilha);
  const comProblema = (linhas ?? []).filter((l) => l.problema !== null);
  const iguais = (linhas ?? []).filter((l) => l.problema === null && l.semMudanca);

  async function gravar() {
    const alvo = prontas;
    if (alvo.length === 0) return;
    setErro(null);
    setResumo(null);
    setConfirmando(false);
    const novos = new Map(resultados);
    let trocados = 0;
    let vistos = 0;
    let parada: string | null = null;
    for (let i = 0; i < alvo.length; i += LEVA_DA_GRAVACAO) {
      setAndamento(`Trocando o SKU: ${vistos} de ${alvo.length}. Não feche esta tela.`);
      try {
        const feitos = await trocarSkus(
          lojaId,
          alvo.slice(i, i + LEVA_DA_GRAVACAO).map((l) => ({ itemId: l.itemId, skuHoje: l.skuHoje, skuNovo: l.skuNovo }))
        );
        for (const f of feitos) {
          novos.set(f.itemId, f);
          vistos++;
          if (f.ok) trocados++;
        }
        setResultados(new Map(novos));
      } catch (err) {
        parada = err instanceof Error ? err.message : "sem resposta do servidor";
        break;
      }
    }
    setAndamento(null);
    setResumo(
      `${trocados.toLocaleString("pt-BR")} de ${alvo.length.toLocaleString("pt-BR")} trocados.` +
        (parada ? ` Parei antes do fim (${parada}): clique em "Conferir" de novo pra continuar de onde parou.` : "")
    );
    aoGravar();
  }

  function situacao(l: SkuConferido) {
    const r = resultados.get(l.itemId);
    const [classe, rotulo] = r
      ? r.ok
        ? ["bom", "trocado"]
        : ["ruim", r.erro ?? "não trocou"]
      : l.problema
        ? ["ruim", l.problema]
        : l.semMudanca
          ? ["neutro", "já está com esse SKU"]
          : l.foraDaPlanilha
            ? ["alerta", `o SKU novo não está na Tabela de Preços${incluirForaDaPlanilha ? " (incluído)" : " (fora, até você incluir)"}`]
            : ["bom", "pronto"];
    return (
      <span className={`rp-status rp-status-${classe}`}>
        <i />
        {rotulo}
      </span>
    );
  }

  return (
    <div className="ea-textos">
      {erro && (
        <div className="rp-faixa rp-faixa-erro" role="alert">
          {erro}
        </div>
      )}
      {resumo && (
        <div className="rp-faixa rp-faixa-ok" role="status">
          {resumo}
        </div>
      )}
      <div className="rp-cartao">
        <label className="ea-rotulo" htmlFor="ea-sku-lote">
          Anúncios da loja {lojaNome}: um por linha, com o código e o SKU novo
        </label>
        <textarea
          id="ea-sku-lote"
          className="ea-entrada ea-larga ea-lote"
          placeholder={"MLB1234567890 RESIFLEX-18KG-BRANCO\nMLB1234567891 RESIFLEX-18KG-CINZA\n\nPode colar direto da planilha (coluna do código e coluna do SKU)."}
          value={texto}
          onChange={(e) => setTexto(e.target.value)}
          disabled={ocupado}
        />
        <div className="ea-acoes">
          <button type="button" className="rp-botao rp-botao-primario" onClick={() => void conferir()} disabled={ocupado || !texto.trim()}>
            Conferir antes de trocar
          </button>
          {andamento && <span className="rp-mudo">{andamento}</span>}
        </div>
        <small>Conferir não muda nada no Mercado Livre: só mostra como ficaria.</small>
        {recusadas.length > 0 && (
          <div className="rp-faixa rp-faixa-aviso">
            <div>
              <strong>{plural(recusadas.length, "linha ficou", "linhas ficaram")} de fora:</strong>
              {recusadas.slice(0, 8).map((r, i) => (
                <div key={`${i}-${r}`} className="ea-sku">
                  {r}
                </div>
              ))}
              {recusadas.length > 8 && <div>…e mais {recusadas.length - 8}.</div>}
            </div>
          </div>
        )}
      </div>

      {linhas && (
        <div className="rp-cartao rp-tabela-cartao">
          <div className="ea-lote-resumo">
            <strong>
              {plural(prontas.length, "pronto", "prontos")} para trocar
              {comProblema.length > 0 ? ` · ${comProblema.length} com problema` : ""}
              {iguais.length > 0 ? ` · ${iguais.length} já com o SKU novo` : ""}
            </strong>
            {foraDaPlanilha.length > 0 && (
              <label className="ea-opcao">
                <input
                  type="checkbox"
                  checked={incluirForaDaPlanilha}
                  disabled={ocupado}
                  onChange={(e) => {
                    setIncluirForaDaPlanilha(e.target.checked);
                    setConfirmando(false);
                  }}
                />
                Incluir {plural(foraDaPlanilha.length, "anúncio", "anúncios")} com SKU novo que não está na Tabela de Preços
              </label>
            )}
          </div>
          <div className="rp-tabela-rolagem">
            <table className="rp-tabela ea-tabela-lote">
              <thead>
                <tr>
                  <th>Anúncio</th>
                  <th>SKU hoje</th>
                  <th>SKU novo</th>
                  <th>Preço hoje</th>
                  <th>Tabela do SKU novo</th>
                  <th>Situação</th>
                </tr>
              </thead>
              <tbody>
                {linhas.slice(0, LINHAS_NA_TELA).map((l) => (
                  <tr key={l.itemId}>
                    <td>
                      <div>{l.titulo ?? "—"}</div>
                      <small className="rp-mudo">{l.itemId}</small>
                    </td>
                    <td>{l.skuHoje ?? "(sem SKU)"}</td>
                    <td>
                      <b>{l.skuNovo}</b>
                    </td>
                    <td>{l.preco === null ? "—" : moeda.format(l.preco)}</td>
                    <td>{l.precoTabela === null ? "—" : moeda.format(l.precoTabela)}</td>
                    <td className="ea-situacao">{situacao(l)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {linhas.length > LINHAS_NA_TELA && (
            <small>
              Mostrando os {LINHAS_NA_TELA} primeiros de {linhas.length.toLocaleString("pt-BR")}. A troca vale pra todos os prontos.
            </small>
          )}
          {confirmando ? (
            <div className="rp-faixa rp-faixa-aviso ea-lote-confirma">
              <div>
                <strong>
                  Confirma trocar o SKU de {plural(prontas.length, "anúncio", "anúncios")} da loja {lojaNome}?
                </strong>
                <div>Muda no Mercado Livre na hora. Só o SKU vai no pedido: preço, estoque, fotos e promoção ficam como estão.</div>
                <div className="ea-acoes">
                  <button type="button" className="rp-botao rp-botao-primario" onClick={() => void gravar()} disabled={ocupado}>
                    Sim, trocar agora
                  </button>
                  <button type="button" className="rp-botao" onClick={() => setConfirmando(false)} disabled={ocupado}>
                    Cancelar
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <div className="ea-acoes ea-lote-confirma">
              <button type="button" className="rp-botao rp-botao-primario" onClick={() => setConfirmando(true)} disabled={ocupado || prontas.length === 0}>
                Trocar o SKU de {plural(prontas.length, "anúncio", "anúncios")}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
