import { useCallback, useEffect, useRef, useState } from "react";
import {
  conferirEstoques,
  fetchHistoricoDeEstoque,
  mudarEstoques,
  type EstoqueConferido,
  type EstoqueMudado,
  type HistoricoDeEstoque,
  type PedidoDeEstoque,
} from "../api/editarAnuncioEstoque";

// Aba Estoque do Editar anúncio: cola o código (e o estoque novo, se quiser),
// confere (não muda nada) e grava em levas. Em anúncio com as cores dentro, cada
// cor vira uma linha com o seu estoque. Estoque zero pausa o anúncio no Mercado
// Livre sem apagar nada; ele volta quando o estoque volta.

const MAXIMO_NO_LOTE = 2000;
const LEVA_DA_CONFERENCIA = 50;
const LEVA_DA_GRAVACAO = 10;
const LINHAS_NA_TELA = 300;
const ESTOQUE_MAXIMO = 99999;

const plural = (n: number, um: string, varios: string) => `${n.toLocaleString("pt-BR")} ${n === 1 ? um : varios}`;
const chaveDe = (itemId: string, variacaoId: number | null) => `${itemId}:${variacaoId ?? 0}`;

const NOME_DO_STATUS: Record<string, string> = {
  active: "ativo",
  paused: "pausado",
  under_review: "em revisão",
  closed: "encerrado",
};

// O que foi pedido pra um anúncio: o mesmo número em todas as linhas dele
// (colagem) ou só numa cor (botão do histórico). null = abre sem número.
interface Pedida {
  itemId: string;
  variacaoId?: number | null;
  quantidade: number | null;
}

function lerColagem(texto: string): { pedidas: Pedida[]; recusadas: string[] } {
  const pedidas: Pedida[] = [];
  const recusadas: string[] = [];
  const vistos = new Set<string>();
  for (const bruta of texto.split(/\r?\n/)) {
    const linha = bruta.trim();
    if (!linha) continue;
    const m = /^(?:MLB)?-?(\d{6,})(?:[\s;,]+(\d{1,6}))?$/i.exec(linha);
    const itemId = m ? `MLB${m[1]}` : "";
    if (!m || vistos.has(itemId)) {
      recusadas.push(m ? `${linha} (código repetido)` : linha);
      continue;
    }
    vistos.add(itemId);
    pedidas.push({ itemId, quantidade: m[2] === undefined ? null : Number(m[2]) });
  }
  return { pedidas, recusadas };
}

// "" = sem mudança; número inteiro de 0 a 99.999 = estoque novo; null = inválido.
function lerNumero(texto: string | undefined): number | "" | null {
  const t = (texto ?? "").trim();
  if (!t) return "";
  if (!/^\d{1,6}$/.test(t)) return null;
  const n = Number(t);
  return n <= ESTOQUE_MAXIMO ? n : null;
}

export function EditarAnuncioEstoque({
  lojaId,
  lojaNome,
  anuncioBuscado,
}: {
  lojaId: number;
  lojaNome: string;
  // O anúncio achado pela busca de cima: entra na caixa quando ela está vazia.
  anuncioBuscado: string | null;
}) {
  const [texto, setTexto] = useState("");
  const [anuncios, setAnuncios] = useState<EstoqueConferido[] | null>(null);
  const [novos, setNovos] = useState<Record<string, string>>({});
  const [recusadas, setRecusadas] = useState<string[]>([]);
  const [andamento, setAndamento] = useState<string | null>(null);
  const [confirmando, setConfirmando] = useState(false);
  const [resultados, setResultados] = useState<Map<string, EstoqueMudado>>(new Map());
  // As linhas (anúncio ou cor) que a última gravação mudou de verdade.
  const [mudadas, setMudadas] = useState<Set<string>>(new Set());
  const [resumo, setResumo] = useState<string | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [historico, setHistorico] = useState<HistoricoDeEstoque[]>([]);
  const ocupado = andamento !== null;

  const recarregarHistorico = useCallback(() => {
    fetchHistoricoDeEstoque().then(setHistorico).catch(() => undefined);
  }, []);

  useEffect(() => {
    recarregarHistorico();
  }, [recarregarHistorico]);

  const jaSugerido = useRef<string | null>(null);
  useEffect(() => {
    if (!anuncioBuscado || jaSugerido.current === anuncioBuscado) return;
    jaSugerido.current = anuncioBuscado;
    setTexto((t) => (t.trim() ? t : anuncioBuscado));
  }, [anuncioBuscado]);

  async function carregar(pedidas: Pedida[]) {
    setErro(null);
    setResumo(null);
    setResultados(new Map());
    setMudadas(new Set());
    setConfirmando(false);
    setAnuncios(null);
    setNovos({});
    const lidos: EstoqueConferido[] = [];
    try {
      for (let i = 0; i < pedidas.length; i += LEVA_DA_CONFERENCIA) {
        setAndamento(`Conferindo ${i} de ${pedidas.length}…`);
        lidos.push(
          ...(await conferirEstoques(
            lojaId,
            pedidas.slice(i, i + LEVA_DA_CONFERENCIA).map((p) => p.itemId)
          ))
        );
      }
      const porItem = new Map(pedidas.map((p) => [p.itemId, p]));
      const preenchidos: Record<string, string> = {};
      for (const a of lidos) {
        const p = porItem.get(a.itemId);
        if (!p || p.quantidade === null || a.problema) continue;
        for (const l of a.linhas) {
          if (p.variacaoId === undefined || p.variacaoId === l.variacaoId) preenchidos[chaveDe(a.itemId, l.variacaoId)] = String(p.quantidade);
        }
      }
      setAnuncios(lidos);
      setNovos(preenchidos);
    } catch (err) {
      setErro(err instanceof Error ? err.message : "Falha ao conferir os anúncios.");
    } finally {
      setAndamento(null);
    }
  }

  function conferir() {
    const colado = lerColagem(texto);
    setRecusadas(colado.recusadas);
    if (colado.pedidas.length === 0) {
      setAnuncios(null);
      setErro("Não achei nenhum código de anúncio. Exemplo: MLB1234567890 0");
      return;
    }
    if (colado.pedidas.length > MAXIMO_NO_LOTE) {
      setErro(`São ${colado.pedidas.length} anúncios. Cole no máximo ${MAXIMO_NO_LOTE} por vez.`);
      return;
    }
    void carregar(colado.pedidas);
  }

  // "Voltar ao estoque de antes": abre o anúncio com o estoque antigo já no
  // campo. Não grava nada sozinho.
  function voltarAoDeAntes(h: HistoricoDeEstoque) {
    setTexto(h.itemId);
    setRecusadas([]);
    window.scrollTo({ top: 0, behavior: "smooth" });
    void carregar([{ itemId: h.itemId, variacaoId: h.variacaoId, quantidade: h.estoqueAntes }]);
  }

  // O que cada anúncio vai mudar, pelo que está digitado agora.
  const planos = (anuncios ?? []).map((a) => {
    const linhas = a.linhas.map((l) => {
      const lido = lerNumero(novos[chaveDe(a.itemId, l.variacaoId)]);
      return { ...l, novo: lido === "" ? l.estoque : lido, invalido: lido === null };
    });
    const mudam = linhas.filter((l) => !l.invalido && l.novo !== l.estoque);
    return {
      anuncio: a,
      linhas,
      mudam,
      invalido: linhas.some((l) => l.invalido),
      pronto: a.problema === null && mudam.length > 0 && !linhas.some((l) => l.invalido),
      ficaZerado: linhas.every((l) => !l.invalido && l.novo === 0),
    };
  });
  const prontos = planos.filter((p) => p.pronto);
  const queZeram = prontos.filter((p) => p.ficaZerado);
  const comProblema = planos.filter((p) => p.anuncio.problema !== null);
  const comErroDeDigitacao = planos.filter((p) => p.anuncio.problema === null && p.invalido);
  // Anúncio que não deu pra ler não tem linha de estoque: ganha uma só com o motivo.
  const todasAsLinhas = planos.flatMap((p) =>
    p.linhas.length > 0
      ? p.linhas.map((l, i) => ({ p, l, i, semLeitura: false }))
      : [{ p, l: { variacaoId: null, nome: null, sku: null, estoque: 0, vendidas: null, novo: 0, invalido: false }, i: 0, semLeitura: true }]
  );
  const totalDeLinhas = todasAsLinhas.length;

  async function gravar() {
    const alvo = prontos;
    if (alvo.length === 0) return;
    setErro(null);
    setResumo(null);
    setConfirmando(false);
    const loteId = `tela-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    const feitosAteAqui = new Map(resultados);
    const linhasMudadas = new Set(mudadas);
    let mudados = 0;
    let vistos = 0;
    let parada: string | null = null;
    for (let i = 0; i < alvo.length; i += LEVA_DA_GRAVACAO) {
      setAndamento(`Mudando o estoque: ${vistos} de ${alvo.length}. Não feche esta tela.`);
      const pedidos: PedidoDeEstoque[] = alvo.slice(i, i + LEVA_DA_GRAVACAO).map((p) => ({
        itemId: p.anuncio.itemId,
        linhas: p.mudam.map((l) => ({ variacaoId: l.variacaoId, estoqueVisto: l.estoque, estoqueNovo: l.novo as number })),
      }));
      try {
        const feitos = await mudarEstoques(lojaId, pedidos, loteId);
        for (const f of feitos) {
          feitosAteAqui.set(f.itemId, f);
          vistos++;
          if (f.ok) mudados++;
        }
        setResultados(new Map(feitosAteAqui));
        for (const p of pedidos) {
          if (feitosAteAqui.get(p.itemId)?.ok) for (const l of p.linhas) linhasMudadas.add(chaveDe(p.itemId, l.variacaoId));
        }
        setMudadas(new Set(linhasMudadas));
        // Quem mudou passa a mostrar o estoque novo como "hoje" e fica com o campo limpo.
        const ok = new Map(feitos.filter((f) => f.linhas.length > 0).map((f) => [f.itemId, f]));
        setAnuncios((atuais) =>
          (atuais ?? []).map((a) => {
            const f = ok.get(a.itemId);
            if (!f) return a;
            const linhas = a.linhas.map((l) => ({ ...l, estoque: f.linhas.find((x) => x.variacaoId === l.variacaoId)?.estoque ?? l.estoque }));
            const status = f.status ?? a.status;
            return { ...a, status, pausadoSemEstoque: status === "paused" && linhas.every((l) => l.estoque === 0), linhas };
          })
        );
        setNovos((atuais) => {
          const limpos = { ...atuais };
          for (const f of feitos) if (f.ok) for (const chave of Object.keys(limpos)) if (chave.startsWith(`${f.itemId}:`)) delete limpos[chave];
          return limpos;
        });
      } catch (err) {
        parada = err instanceof Error ? err.message : "sem resposta do servidor";
        break;
      }
    }
    setAndamento(null);
    setResumo(
      `${plural(mudados, "anúncio mudou", "anúncios mudaram")} de ${alvo.length.toLocaleString("pt-BR")}.` +
        (parada ? ` Parei antes do fim (${parada}): clique em "Conferir" de novo pra ver como ficou e continuar.` : "")
    );
    recarregarHistorico();
  }

  function situacao(p: (typeof planos)[number], l: (typeof planos)[number]["linhas"][number]) {
    const r = resultados.get(p.anuncio.itemId);
    const [classe, rotulo] = p.anuncio.problema
      ? ["ruim", p.anuncio.problema]
      : r && !r.ok
        ? ["ruim", r.erro ?? "não mudou"]
        : l.invalido
          ? ["ruim", `use um número inteiro de 0 a ${ESTOQUE_MAXIMO.toLocaleString("pt-BR")}`]
          : l.novo !== l.estoque
            ? l.novo === 0
              ? ["alerta", `vai de ${l.estoque.toLocaleString("pt-BR")} para zero`]
              : ["bom", `vai de ${l.estoque.toLocaleString("pt-BR")} para ${(l.novo as number).toLocaleString("pt-BR")}`]
            : r?.ok && mudadas.has(chaveDe(p.anuncio.itemId, l.variacaoId))
              ? ["bom", r.aviso ?? "mudou"]
              : ["neutro", r?.ok && r.aviso && p.linhas.length === 1 ? r.aviso : "sem mudança"];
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
        <label className="ea-rotulo" htmlFor="ea-estoque-lote">
          Anúncios da loja {lojaNome}: um por linha, com o código e o estoque novo
        </label>
        <textarea
          id="ea-estoque-lote"
          className="ea-entrada ea-larga ea-lote"
          placeholder={"MLB1234567890 0\nMLB1234567891 500\nMLB1234567892\n\nSem o número, a linha abre com o estoque de hoje e você digita o novo na tabela.\nEstoque 0 pausa o anúncio no Mercado Livre, sem apagar."}
          value={texto}
          onChange={(e) => setTexto(e.target.value)}
          disabled={ocupado}
        />
        <div className="ea-acoes">
          <button type="button" className="rp-botao rp-botao-primario" onClick={conferir} disabled={ocupado || !texto.trim()}>
            Conferir antes de mudar
          </button>
          {andamento && <span className="rp-mudo">{andamento}</span>}
        </div>
        <small>
          Conferir não muda nada no Mercado Livre: só mostra o estoque de hoje. Em anúncio com as cores dentro, o número colado entra em todas
          as cores e dá pra acertar cor por cor na tabela.
        </small>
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

      {anuncios && (
        <div className="rp-cartao rp-tabela-cartao">
          <div className="ea-lote-resumo">
            <strong>
              {plural(prontos.length, "anúncio pronto", "anúncios prontos")} para mudar
              {queZeram.length > 0 ? ` · ${queZeram.length} ${queZeram.length === 1 ? "fica" : "ficam"} sem estoque` : ""}
              {comProblema.length > 0 ? ` · ${comProblema.length} com problema` : ""}
              {comErroDeDigitacao.length > 0 ? ` · ${comErroDeDigitacao.length} com número inválido` : ""}
            </strong>
          </div>
          <div className="rp-tabela-rolagem">
            <table className="rp-tabela ea-tabela-lote">
              <thead>
                <tr>
                  <th>Anúncio</th>
                  <th>Cor</th>
                  <th>SKU</th>
                  <th>Estoque hoje</th>
                  <th>Estoque novo</th>
                  <th>Situação</th>
                </tr>
              </thead>
              <tbody>
                {todasAsLinhas.slice(0, LINHAS_NA_TELA).map(({ p, l, i, semLeitura }) => {
                    const a = p.anuncio;
                    const chave = chaveDe(a.itemId, l.variacaoId);
                    return (
                      <tr key={chave}>
                        <td>
                          {i === 0 && (
                            <>
                              {a.titulo && <div>{a.titulo}</div>}
                              <small className="rp-mudo">
                                {a.itemId}
                                {a.status ? ` · ${NOME_DO_STATUS[a.status] ?? a.status}` : ""}
                                {a.pausadoSemEstoque ? " por falta de estoque" : ""}
                                {a.catalogo ? " · catálogo" : ""}
                              </small>
                              {a.dividemEstoque.length > 0 && (
                                <div>
                                  <small className="ea-selo" title="É o mesmo produto no Mercado Livre: o estoque é um só e pode mudar nos dois.">
                                    divide o estoque com {a.dividemEstoque.join(", ")}
                                  </small>
                                </div>
                              )}
                            </>
                          )}
                        </td>
                        <td>{l.nome ?? "—"}</td>
                        <td>{semLeitura ? "—" : l.sku ?? "(sem SKU)"}</td>
                        <td>{semLeitura ? "—" : l.estoque.toLocaleString("pt-BR")}</td>
                        <td>
                          {!semLeitura && <input
                            type="text"
                            inputMode="numeric"
                            className="ea-entrada ea-percentual"
                            aria-label={`Estoque novo de ${a.itemId}${l.nome ? `, ${l.nome}` : ""}`}
                            placeholder={String(l.estoque)}
                            value={novos[chave] ?? ""}
                            disabled={ocupado || a.problema !== null}
                            onChange={(e) => {
                              setNovos((n) => ({ ...n, [chave]: e.target.value }));
                              setConfirmando(false);
                            }}
                          />}
                        </td>
                        <td className="ea-situacao">{situacao(p, l)}</td>
                      </tr>
                    );
                })}
              </tbody>
            </table>
          </div>
          {totalDeLinhas > LINHAS_NA_TELA && (
            <small>
              Mostrando as {LINHAS_NA_TELA} primeiras linhas de {totalDeLinhas.toLocaleString("pt-BR")}. A mudança vale pra todos os prontos.
            </small>
          )}
          {confirmando ? (
            <div className="rp-faixa rp-faixa-aviso ea-lote-confirma">
              <div>
                <strong>
                  Confirma mudar o estoque de {plural(prontos.length, "anúncio", "anúncios")} da loja {lojaNome}?
                </strong>
                <div>Muda no Mercado Livre na hora. Só o estoque vai no pedido: preço, SKU, fotos e promoção ficam como estão.</div>
                {queZeram.length > 0 && (
                  <div>
                    {plural(queZeram.length, "anúncio fica", "anúncios ficam")} com estoque zero: o Mercado Livre pausa até o estoque voltar. Nada é
                    apagado.
                  </div>
                )}
                <div className="ea-acoes">
                  <button type="button" className="rp-botao rp-botao-primario" onClick={() => void gravar()} disabled={ocupado}>
                    Sim, mudar agora
                  </button>
                  <button type="button" className="rp-botao" onClick={() => setConfirmando(false)} disabled={ocupado}>
                    Cancelar
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <div className="ea-acoes ea-lote-confirma">
              <button type="button" className="rp-botao rp-botao-primario" onClick={() => setConfirmando(true)} disabled={ocupado || prontos.length === 0}>
                Mudar o estoque de {plural(prontos.length, "anúncio", "anúncios")}
              </button>
            </div>
          )}
        </div>
      )}

      {historico.length > 0 && (
        <div className="rp-cartao ea-rolagem">
          <strong>Últimas mudanças de estoque</strong>
          <table className="ea-historico">
            <thead>
              <tr>
                <th>Quando</th>
                <th>Quem</th>
                <th>Loja</th>
                <th>Anúncio</th>
                <th>Cor</th>
                <th>Antes</th>
                <th>Depois</th>
                <th aria-label="Ação" />
              </tr>
            </thead>
            <tbody>
              {historico.map((h) => (
                <tr key={h.id}>
                  <td>{new Date(h.criadoEm).toLocaleString("pt-BR")}</td>
                  <td>{h.usuarioNome ?? "—"}</td>
                  <td>{h.lojaNome}</td>
                  <td title={h.titulo ?? undefined}>{h.itemId}</td>
                  <td>{h.nome ?? "—"}</td>
                  <td>{h.estoqueAntes.toLocaleString("pt-BR")}</td>
                  <td>
                    {h.resultado === "mudou"
                      ? h.estoquePedido.toLocaleString("pt-BR")
                      : `não mudou (pedido: ${h.estoquePedido.toLocaleString("pt-BR")})`}
                  </td>
                  <td>
                    {h.resultado === "mudou" && h.lojaId === lojaId && (
                      <button type="button" className="rp-botao ea-botao-pequeno" onClick={() => voltarAoDeAntes(h)} disabled={ocupado}>
                        Voltar ao estoque de antes
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
