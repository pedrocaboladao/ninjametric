import { useState } from "react";
import { conferirPesos, corrigirPesos, type PesoConferidoNoAnuncio, type SituacaoDoPeso } from "../api/editarAnuncio";

// Aba SKU, modo "Peso da embalagem": cola códigos, confere o peso cadastrado
// contra o peso do SKU (18KG = 18 kg; litro conta como quilo) e corrige pelo
// cadastro certo mais comum no grupo. Peso ACIMA do SKU (o que infla o frete)
// entra por padrão; ABAIXO só com caixinha, porque corrigir sobe o frete.

const MAXIMO_NO_LOTE = 3000;
const LEVA_DA_CONFERENCIA = 50;
const LEVA_DA_GRAVACAO = 5;
const LINHAS_NA_TELA = 100;

const plural = (n: number, um: string, varios: string) => `${n.toLocaleString("pt-BR")} ${n === 1 ? um : varios}`;
const peso = (g: number | null) => (g === null ? "sem peso" : g >= 1000 ? `${(g / 1000).toLocaleString("pt-BR", { maximumFractionDigits: 2 })} kg` : `${g} g`);

const NOME: Record<SituacaoDoPeso, string> = {
  certo: "já bate com o SKU",
  acima: "acima do SKU",
  abaixo: "abaixo do SKU",
  sem_peso: "sem peso cadastrado",
  litro_pesado: "litro com até o dobro do SKU (tinta pesa mais que água: deixado como está)",
  sem_regra: "o SKU não diz o peso (kg ou litro)",
  nao_da: "não dá por aqui",
};

export function EditarAnuncioPesoLote({ lojaId, lojaNome }: { lojaId: number; lojaNome: string }) {
  const [texto, setTexto] = useState("");
  const [linhas, setLinhas] = useState<PesoConferidoNoAnuncio[] | null>(null);
  const [andamento, setAndamento] = useState<string | null>(null);
  const [incluirAbaixo, setIncluirAbaixo] = useState(false);
  const [confirmando, setConfirmando] = useState(false);
  const [resultados, setResultados] = useState<Map<string, { ok: boolean; erro: string | null }>>(new Map());
  const [resumo, setResumo] = useState<string | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const ocupado = andamento !== null;

  async function conferir() {
    const ids = [...new Set((texto.toUpperCase().match(/MLB-?\d{6,}/g) ?? []).map((c) => c.replace("-", "")))];
    setErro(null);
    setResumo(null);
    setResultados(new Map());
    setConfirmando(false);
    setLinhas(null);
    if (ids.length === 0) {
      setErro("Não achei nenhum código MLB no que foi colado.");
      return;
    }
    if (ids.length > MAXIMO_NO_LOTE) {
      setErro(`São ${ids.length} anúncios. Cole no máximo ${MAXIMO_NO_LOTE} por vez.`);
      return;
    }
    const conferidas: PesoConferidoNoAnuncio[] = [];
    try {
      for (let i = 0; i < ids.length; i += LEVA_DA_CONFERENCIA) {
        setAndamento(`Conferindo ${i} de ${ids.length}…`);
        conferidas.push(...(await conferirPesos(lojaId, ids.slice(i, i + LEVA_DA_CONFERENCIA))));
      }
      setLinhas(conferidas);
    } catch (err) {
      setErro(err instanceof Error ? err.message : "Falha ao conferir os anúncios.");
      if (conferidas.length) setLinhas(conferidas);
    } finally {
      setAndamento(null);
    }
  }

  const corrigiveis = (linhas ?? []).filter((l) => l.novo !== null && resultados.get(l.itemId)?.ok !== true);
  const acima = corrigiveis.filter((l) => l.situacao === "acima" || l.situacao === "sem_peso");
  const abaixo = corrigiveis.filter((l) => l.situacao === "abaixo");
  const prontas = incluirAbaixo ? [...acima, ...abaixo] : acima;
  const contagem = new Map<string, number>();
  for (const l of linhas ?? []) {
    const k = (l.situacao === "acima" || l.situacao === "abaixo" || l.situacao === "sem_peso") && !l.novo ? `${NOME[l.situacao]}, sem cadastro certo no grupo` : NOME[l.situacao];
    contagem.set(k, (contagem.get(k) ?? 0) + 1);
  }

  async function gravar() {
    const alvo = prontas;
    setErro(null);
    setResumo(null);
    setConfirmando(false);
    const novos = new Map(resultados);
    let ok = 0;
    let vistos = 0;
    let parada: string | null = null;
    for (let i = 0; i < alvo.length; i += LEVA_DA_GRAVACAO) {
      setAndamento(`Corrigindo o peso: ${vistos} de ${alvo.length}. Não feche esta tela.`);
      try {
        const feitos = await corrigirPesos(
          lojaId,
          alvo.slice(i, i + LEVA_DA_GRAVACAO).map((l) => ({ itemId: l.itemId, pesoVisto: l.pesoAtualGramas }))
        );
        for (const f of feitos) {
          novos.set(f.itemId, f);
          vistos++;
          if (f.ok) ok++;
        }
        setResultados(new Map(novos));
      } catch (err) {
        parada = err instanceof Error ? err.message : "sem resposta do servidor";
        break;
      }
    }
    setAndamento(null);
    setResumo(
      `${ok.toLocaleString("pt-BR")} de ${alvo.length.toLocaleString("pt-BR")} ficaram com o peso do SKU.` +
        (parada ? ` Parei antes do fim (${parada}): clique em "Conferir" de novo pra continuar.` : "")
    );
  }

  function situacao(l: PesoConferidoNoAnuncio) {
    const r = resultados.get(l.itemId);
    if (r) return <span className={`rp-status rp-status-${r.ok ? "bom" : "ruim"}`}><i />{r.ok ? "corrigido" : r.erro}</span>;
    if (l.problema) return <span className="rp-status rp-status-ruim"><i />{l.problema}</span>;
    const corrigivel = l.novo !== null && (l.situacao === "acima" || l.situacao === "abaixo" || l.situacao === "sem_peso");
    const classe = l.situacao === "certo" ? "bom" : corrigivel ? (l.situacao === "abaixo" && !incluirAbaixo ? "neutro" : "alerta") : "neutro";
    const extra = corrigivel ? (l.situacao === "abaixo" && !incluirAbaixo ? " (fora, até você incluir)" : "") : (l.situacao === "acima" || l.situacao === "abaixo" || l.situacao === "sem_peso") ? ", sem cadastro certo no grupo" : "";
    return <span className={`rp-status rp-status-${classe}`}><i />{NOME[l.situacao]}{extra}</span>;
  }

  return (
    <div className="ea-textos">
      {erro && <div className="rp-faixa rp-faixa-erro" role="alert">{erro}</div>}
      {resumo && <div className="rp-faixa rp-faixa-ok" role="status">{resumo}</div>}
      <div className="rp-cartao">
        <label className="ea-rotulo" htmlFor="ea-peso-lote">
          Anúncios da loja {lojaNome}: cole os códigos (um por linha, ou do jeito que vierem da planilha)
        </label>
        <textarea
          id="ea-peso-lote"
          className="ea-entrada ea-larga ea-lote"
          placeholder={"MLB1234567890\nMLB1234567891"}
          value={texto}
          onChange={(e) => setTexto(e.target.value)}
          disabled={ocupado}
        />
        <div className="ea-acoes">
          <button type="button" className="rp-botao rp-botao-primario" onClick={() => void conferir()} disabled={ocupado || !texto.trim()}>
            Conferir o peso
          </button>
          {andamento && <span className="rp-mudo">{andamento}</span>}
        </div>
        <small>
          Compara o peso da embalagem com o do SKU (18KG = 18 kg; litro conta como quilo; a embalagem pode pesar até 20% a mais). O peso e as medidas
          certos vêm do cadastro mais comum entre os anúncios do grupo com o mesmo SKU. Conferir não muda nada no Mercado Livre.
        </small>
      </div>

      {linhas && (
        <div className="rp-cartao rp-tabela-cartao">
          <div className="ea-lote-resumo">
            <strong>{plural(prontas.length, "pronto", "prontos")} para corrigir</strong>
            {[...contagem.entries()].map(([k, n]) => (
              <div key={k} className="rp-mudo">{n.toLocaleString("pt-BR")} · {k}</div>
            ))}
            {abaixo.length > 0 && (
              <label className="ea-opcao">
                <input type="checkbox" checked={incluirAbaixo} disabled={ocupado} onChange={(e) => { setIncluirAbaixo(e.target.checked); setConfirmando(false); }} />
                Incluir {plural(abaixo.length, "anúncio", "anúncios")} com peso ABAIXO do SKU (o frete estimado sobe e a margem baixa)
              </label>
            )}
          </div>
          <div className="rp-tabela-rolagem">
            <table className="rp-tabela ea-tabela-lote">
              <thead>
                <tr>
                  <th>Anúncio</th>
                  <th>SKU</th>
                  <th>Peso do SKU</th>
                  <th>Cadastrado hoje</th>
                  <th>Vai ficar</th>
                  <th>Situação</th>
                </tr>
              </thead>
              <tbody>
                {linhas.slice(0, LINHAS_NA_TELA).map((l) => (
                  <tr key={l.itemId}>
                    <td><div>{l.titulo ?? "—"}</div><small className="rp-mudo">{l.itemId}</small></td>
                    <td>{l.sku ?? "(sem SKU)"}</td>
                    <td>{peso(l.pesoDoSkuGramas)}</td>
                    <td>{peso(l.pesoAtualGramas)}{l.medidasAtuais ? ` · ${l.medidasAtuais}` : ""}</td>
                    <td>{l.novo ? `${peso(l.novo.pesoGramas)} · ${l.novo.medidas}` : "—"}</td>
                    <td className="ea-situacao">{situacao(l)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {linhas.length > LINHAS_NA_TELA && <small>Mostrando os {LINHAS_NA_TELA} primeiros de {linhas.length.toLocaleString("pt-BR")}. A correção vale pra todos os prontos.</small>}
          {confirmando ? (
            <div className="rp-faixa rp-faixa-aviso ea-lote-confirma">
              <div>
                <strong>Confirma corrigir o peso e as medidas da embalagem de {plural(prontas.length, "anúncio", "anúncios")} da loja {lojaNome}?</strong>
                <div>Só esses quatro campos mudam; preço, estoque, fotos e promoção ficam como estão. O frete estimado muda junto.</div>
                <div className="ea-acoes">
                  <button type="button" className="rp-botao rp-botao-primario" onClick={() => void gravar()} disabled={ocupado}>Sim, corrigir agora</button>
                  <button type="button" className="rp-botao" onClick={() => setConfirmando(false)} disabled={ocupado}>Cancelar</button>
                </div>
              </div>
            </div>
          ) : (
            <div className="ea-acoes ea-lote-confirma">
              <button type="button" className="rp-botao rp-botao-primario" onClick={() => setConfirmando(true)} disabled={ocupado || prontas.length === 0}>
                Corrigir o peso de {plural(prontas.length, "anúncio", "anúncios")}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
