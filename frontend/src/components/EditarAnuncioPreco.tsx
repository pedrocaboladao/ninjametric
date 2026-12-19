import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import CoresDoAnuncio from "./CoresDoAnuncio";
import {
  LEVA_DA_CONFERENCIA,
  LEVA_DA_GRAVACAO,
  LEVA_DO_ESPACO,
  lerPreco,
  margensNoPreco,
  conferirPrecos,
  conferirEspaco,
  fetchForaDePromocao,
  trocarPrecos,
  tirarDesconto,
  type ForaDePromocao,
  type HistoricoDePreco,
  type LinhaConferida,
  type LinhaDoEspaco,
  type SituacaoDoEspaco,
  type Margem,
  type PedidoDePreco,
  type PrecoDoAnuncio,
  type ResultadoDoPreco,
} from "../api/editarAnuncioPreco";

// Aba Preço da tela Editar anúncio: troca o preço cheio de um anúncio (modo
// "Este anúncio"), de vários de uma vez, colando código e preço (modo "Vários
// de uma vez"), ou de todos os que estão sem espaço pra desconto, pela tabela
// (modo "Abrir espaço pra promoção"). Em nenhum deles algo é gravado antes da
// caixa de confirmação.

const moeda = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
const MAXIMO_NO_LOTE = 300;

const NOME_DA_PROMOCAO: Record<string, string> = {
  PRICE_DISCOUNT: "Desconto individual",
  SELLER_CAMPAIGN: "Campanha própria",
  DEAL: "Campanha do Mercado Livre",
  LIGHTNING: "Oferta relâmpago",
  SMART: "Campanha com participação do Mercado Livre",
  SMART_LIGHTNING: "Oferta relâmpago com participação do Mercado Livre",
};

const NOME_DO_STATUS: Record<string, string> = {
  active: "ativo",
  paused: "pausado",
  closed: "encerrado",
  under_review: "em revisão",
  inactive: "inativo",
};

function plural(n: number, um: string, varios: string): string {
  return `${n} ${n === 1 ? um : varios}`;
}

// "199,90", "R$ 1.299,90", "199.90" e "1299" viram número. Ponto sozinho com
// três casas depois ("1.299") é milhar, como se escreve aqui.
function lerPrecoDigitado(texto: string): number | null {
  let t = texto.replace(/r\$/i, "").replace(/\s/g, "");
  if (!t) return null;
  if (t.includes(",")) t = t.replace(/\./g, "").replace(",", ".");
  else if (/^\d{1,3}(\.\d{3})+$/.test(t)) t = t.replace(/\./g, "");
  const n = Number(t);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null;
}

function ehMudancaGrande(precoHoje: number, precoNovo: number): boolean {
  const razao = precoNovo / precoHoje;
  return razao < 0.5 || razao > 2;
}

function textoDaMargem(m: Margem | null): string {
  if (!m || m.margem === null || m.percentual === null) return "sem custo na planilha";
  return `${moeda.format(m.margem)} (${m.percentual.toFixed(1).replace(".", ",")}%)`;
}

function classeDaMargem(m: Margem | null): string {
  if (!m || m.percentual === null) return "rp-status rp-status-neutro";
  if (m.percentual < 0) return "rp-status rp-status-ruim";
  if (m.percentual < 15) return "rp-status rp-status-alerta";
  return "rp-status rp-status-bom";
}

function diferencaDaTabela(preco: number, tabela: number | null): string | null {
  if (!tabela) return null;
  const pct = ((preco - tabela) / tabela) * 100;
  if (Math.abs(pct) < 0.05) return "igual à tabela";
  return `${Math.abs(pct).toFixed(1).replace(".", ",")}% ${pct > 0 ? "acima" : "abaixo"} da tabela`;
}

async function gravarEmLevas(
  lojaId: number,
  pedidos: PedidoDePreco[],
  aCadaLeva: (feitos: number) => void,
  // Lote grande pode ser interrompido entre uma leva e outra: o que já foi
  // gravado fica gravado, o resto nem é enviado.
  devoParar?: () => boolean
): Promise<ResultadoDoPreco[]> {
  const resultados: ResultadoDoPreco[] = [];
  // Um código só pra operação inteira: é o que junta as levas no histórico.
  const loteId = `tela-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  for (let i = 0; i < pedidos.length; i += LEVA_DA_GRAVACAO) {
    if (devoParar?.()) break;
    const leva = pedidos.slice(i, i + LEVA_DA_GRAVACAO);
    try {
      resultados.push(...(await trocarPrecos(lojaId, leva, loteId)));
    } catch (err) {
      // A leva inteira falhou (rede, servidor): cada anúncio dela leva o motivo.
      const erro = err instanceof Error ? err.message : "Falha ao trocar o preço.";
      resultados.push(...leva.map((p) => ({ itemId: p.itemId, ok: false, erro })));
    }
    aCadaLeva(resultados.length);
  }
  return resultados;
}

function ResumoDaGravacao({ resultados, nomeDe }: { resultados: ResultadoDoPreco[]; nomeDe?: (itemId: string) => string }) {
  const recusados = resultados.filter((r) => !r.ok);
  const comAviso = resultados.filter((r) => r.ok && r.aviso);
  const conferidos = resultados.length - recusados.length - comAviso.length;
  const comProblema = [...recusados, ...comAviso];
  const classe = comProblema.length === 0 ? "rp-faixa-ok" : recusados.length === resultados.length ? "rp-faixa-erro" : "rp-faixa-aviso";
  return (
    <div className={`rp-faixa ${classe}`}>
      <div>
        <strong>
          {comProblema.length === 0
            ? `Preço alterado no Mercado Livre e conferido em ${plural(conferidos, "anúncio", "anúncios")}.`
            : recusados.length === resultados.length
              ? "Nenhum preço foi alterado."
              : `Conferido em ${conferidos} de ${plural(resultados.length, "anúncio", "anúncios")}.` +
                (recusados.length > 0 ? ` ${plural(recusados.length, "não alterado", "não alterados")}.` : "") +
                (comAviso.length > 0 ? ` ${comAviso.length} aceito(s), mas a conferência não bateu.` : "")}
        </strong>
        {comProblema.slice(0, 12).map((r) => (
          <div key={r.itemId} className="ea-sku">
            {r.itemId}
            {nomeDe ? ` (${nomeDe(r.itemId)})` : ""}: {r.ok ? r.aviso : r.erro}
          </div>
        ))}
        {comProblema.length > 12 && <div>…e mais {comProblema.length - 12}. O motivo de cada um está na tabela.</div>}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Modo "Este anúncio"
// ---------------------------------------------------------------------------

interface PropsDeUm {
  lojaId: number;
  itemId: string;
  preencher: HistoricoDePreco | null;
  aoUsarPreenchimento: () => void;
  aoGravar: () => void;
}

function PrecoDeUm({ lojaId, itemId, preencher, aoUsarPreenchimento, aoGravar }: PropsDeUm) {
  const [dados, setDados] = useState<PrecoDoAnuncio | null>(null);
  const [erroAoLer, setErroAoLer] = useState<string | null>(null);
  const [texto, setTexto] = useState("");
  const [margemNova, setMargemNova] = useState<Margem | null>(null);
  const [cores, setCores] = useState<Set<string>>(new Set());
  const [confirmando, setConfirmando] = useState<"preco" | "desconto" | null>(null);
  const [confirmouGrande, setConfirmouGrande] = useState(false);
  const [gravando, setGravando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [resultados, setResultados] = useState<ResultadoDoPreco[] | null>(null);

  function abrir(d: PrecoDoAnuncio) {
    setDados(d);
    setTexto("");
    setMargemNova(null);
    setCores(new Set());
    setConfirmando(null);
    setConfirmouGrande(false);
  }

  useEffect(() => {
    let vale = true;
    lerPreco(lojaId, itemId)
      .then((d) => {
        if (vale) abrir(d);
      })
      .catch((err) => {
        if (vale) setErroAoLer(err instanceof Error ? err.message : "Falha ao ler o preço do anúncio.");
      });
    return () => {
      vale = false;
    };
  }, [lojaId, itemId]);

  // "Voltar ao preço de antes" do histórico: o preço antigo entra no campo, e a
  // gravação segue o caminho normal, com as mesmas travas.
  useEffect(() => {
    if (!preencher || !dados || preencher.itemId !== dados.itemId || preencher.lojaId !== dados.lojaId) return;
    if (preencher.precoAntes !== null) setTexto(preencher.precoAntes.toFixed(2).replace(".", ","));
    setConfirmando(null);
    setResultados(null);
    aoUsarPreenchimento();
  }, [preencher, dados, aoUsarPreenchimento]);

  const precoNovo = lerPrecoDigitado(texto);

  // Margem no preço digitado, meio segundo depois da última tecla.
  useEffect(() => {
    setMargemNova(null);
    if (precoNovo === null) return;
    let vale = true;
    const espera = setTimeout(() => {
      margensNoPreco(lojaId, [{ itemId, preco: precoNovo }])
        .then((m) => {
          if (vale) setMargemNova(m[0] ?? null);
        })
        .catch(() => undefined);
    }, 500);
    return () => {
      vale = false;
      clearTimeout(espera);
    };
  }, [lojaId, itemId, precoNovo]);

  if (erroAoLer) {
    return (
      <div className="rp-faixa rp-faixa-erro" role="alert">
        {erroAoLer}
      </div>
    );
  }
  if (!dados) return <div className="rp-vazio">Lendo preço, promoções e margem no Mercado Livre…</div>;

  const outras = dados.familia.filter((c) => !c.atual);
  const podeEntrar = (c: { emPromocao: boolean; status: string | null }) =>
    !c.emPromocao && (c.status === "active" || c.status === "paused");
  const marcaveis = outras.filter(podeEntrar);
  const escolhidas = outras.filter((c) => cores.has(c.itemId));

  // Tudo que a gravação vai alterar: o anúncio aberto e as cores marcadas.
  const alvos = precoNovo === null ? [] : [{ itemId: dados.itemId, cor: "este anúncio", precoHoje: dados.precoCheio }, ...escolhidas.map((c) => ({ itemId: c.itemId, cor: c.cor, precoHoje: c.precoCheio }))];
  const comMudanca = alvos.filter((a) => precoNovo !== null && Math.abs(a.precoHoje - precoNovo) >= 0.005);
  const temGrande = comMudanca.some((a) => precoNovo !== null && ehMudancaGrande(a.precoHoje, precoNovo));
  const podeGravar = dados.podeTrocar && precoNovo !== null && comMudanca.length > 0;

  async function gravar() {
    if (!dados || precoNovo === null || !podeGravar) return;
    setGravando(true);
    setErro(null);
    setAviso(null);
    setResultados(null);
    try {
      const feitos = await gravarEmLevas(
        dados.lojaId,
        comMudanca.map((a) => ({ itemId: a.itemId, precoHoje: a.precoHoje, precoNovo, confirmouMudancaGrande: confirmouGrande })),
        () => undefined
      );
      setResultados(feitos);
      // Relê pra mostrar o preço como ficou de verdade (e a margem nova).
      await lerPreco(dados.lojaId, dados.itemId)
        .then(abrir)
        .catch(() => undefined);
      aoGravar();
    } catch (err) {
      setErro(err instanceof Error ? err.message : "Falha ao trocar o preço.");
    } finally {
      setGravando(false);
      setConfirmando(null);
    }
  }

  async function tirar() {
    if (!dados) return;
    setGravando(true);
    setErro(null);
    setAviso(null);
    setResultados(null);
    try {
      const r = await tirarDesconto(dados.lojaId, dados.itemId, dados.precoCheio);
      if (r.anuncio) abrir(r.anuncio);
      setAviso(r.aviso ?? `Desconto individual tirado. O anúncio voltou para ${moeda.format(dados.precoCheio)}.`);
      aoGravar();
    } catch (err) {
      setErro(err instanceof Error ? err.message : "Falha ao tirar o desconto.");
    } finally {
      setGravando(false);
      setConfirmando(null);
    }
  }

  const nomeDoTipo = dados.tipo === "classico" ? "Clássico" : dados.tipo === "premium" ? "Premium" : "outro tipo";
  const descontoIndividual = dados.promocoes.find((p) => p.tipo === "PRICE_DISCOUNT");
  const corDe = (id: string) => dados.familia.find((c) => c.itemId === id)?.cor ?? id;

  return (
    <>
      {erro && (
        <div className="rp-faixa rp-faixa-erro" role="alert">
          {erro}
        </div>
      )}
      {aviso && <div className="rp-faixa rp-faixa-ok">{aviso}</div>}
      {resultados && <ResumoDaGravacao resultados={resultados} nomeDe={corDe} />}

      <div className="rp-cartao">
        <div className="ea-anuncio">
          {dados.foto && <img src={dados.foto} alt="" />}
          <div>
            <strong>{dados.titulo}</strong>
            <p className="rp-mudo">
              {dados.lojaNome} · {dados.itemId} · {NOME_DO_STATUS[dados.status ?? ""] ?? dados.status ?? "—"} · {nomeDoTipo}
              {dados.sku ? ` · SKU ${dados.sku}` : ""}
            </p>
          </div>
        </div>

        <div className="ea-numeros">
          <div>
            <span className="ea-rotulo">Preço cheio</span>
            <strong>{moeda.format(dados.precoCheio)}</strong>
          </div>
          <div>
            <span className="ea-rotulo">Cliente paga hoje</span>
            <strong>{moeda.format(dados.precoFinal)}</strong>
            {dados.precoFinal < dados.precoCheio - 0.005 && (
              <small>{(((dados.precoCheio - dados.precoFinal) / dados.precoCheio) * 100).toFixed(0)}% de desconto</small>
            )}
          </div>
          <div>
            <span className="ea-rotulo">Tabela ({nomeDoTipo})</span>
            <strong>{dados.precoTabela !== null ? moeda.format(dados.precoTabela) : "—"}</strong>
            <small>{dados.precoTabela !== null ? `cliente paga ${diferencaDaTabela(dados.precoFinal, dados.precoTabela)}` : "SKU sem preço na tabela"}</small>
          </div>
          <div>
            <span className="ea-rotulo">Margem hoje</span>
            <strong className={classeDaMargem(dados.margem)}>{textoDaMargem(dados.margem)}</strong>
            {dados.margem?.custo != null && <small>custo {moeda.format(dados.margem.custo)}</small>}
          </div>
        </div>

        {dados.promocoes.length > 0 && (
          <div className="ea-bloco">
            <span className="ea-rotulo">Promoções ativas agora</span>
            {dados.promocoes.map((p, i) => (
              <div key={`${p.tipo}-${i}`}>
                {NOME_DA_PROMOCAO[p.tipo] ?? p.tipo}
                {p.nome ? ` “${p.nome}”` : ""}
                {p.precoFinal !== null ? ` — cliente paga ${moeda.format(p.precoFinal)}` : ""}
              </div>
            ))}
          </div>
        )}

        {descontoIndividual && (
          <div className="ea-bloco">
            {confirmando === "desconto" ? (
              <div className="rp-faixa rp-faixa-aviso">
                <div>
                  <strong>Confirma tirar o desconto individual do anúncio {dados.itemId}?</strong>
                  <div>
                    O cliente deixa de pagar {descontoIndividual.precoFinal !== null ? moeda.format(descontoIndividual.precoFinal) : "o preço com desconto"} e
                    o anúncio volta para {moeda.format(dados.precoCheio)}. Campanhas não são mexidas.
                  </div>
                  <div className="ea-acoes">
                    <button type="button" className="rp-botao rp-botao-primario" onClick={tirar} disabled={gravando}>
                      {gravando ? "Tirando…" : "Sim, tirar agora"}
                    </button>
                    <button type="button" className="rp-botao" onClick={() => setConfirmando(null)} disabled={gravando}>
                      Cancelar
                    </button>
                  </div>
                </div>
              </div>
            ) : (
              <div className="ea-acoes ea-acoes-coladas">
                <button type="button" className="rp-botao" onClick={() => setConfirmando("desconto")} disabled={gravando}>
                  Tirar o desconto individual
                </button>
              </div>
            )}
          </div>
        )}

        {dados.cores.length > 0 && <CoresDoAnuncio dados={dados} lojaId={dados.lojaId} />}

        <div className="ea-bloco">
          {!dados.podeTrocar ? (
            <div className="rp-faixa rp-faixa-aviso">
              <div>
                <strong>O preço cheio desse anúncio não pode ser trocado agora.</strong>
                <div>{dados.motivoBloqueio}</div>
              </div>
            </div>
          ) : (
            <>
              <label className="ea-rotulo" htmlFor="ea-preco">
                Preço cheio novo
              </label>
              <div className="ea-preco-linha">
                <input
                  id="ea-preco"
                  type="text"
                  inputMode="decimal"
                  className="ea-entrada ea-preco"
                  placeholder={dados.precoCheio.toFixed(2).replace(".", ",")}
                  value={texto}
                  onChange={(e) => {
                    setTexto(e.target.value);
                    setConfirmando(null);
                    setConfirmouGrande(false);
                  }}
                />
                {dados.precoTabela !== null && (
                  <button
                    type="button"
                    className="rp-botao"
                    onClick={() => {
                      setTexto((dados.precoTabela as number).toFixed(2).replace(".", ","));
                      setConfirmando(null);
                      setConfirmouGrande(false);
                    }}
                  >
                    Usar o da tabela ({moeda.format(dados.precoTabela)})
                  </button>
                )}
              </div>
              {texto.trim() !== "" && precoNovo === null && <small className="ea-passou">Não entendi esse preço. Exemplo: 189,90</small>}
              {precoNovo !== null && (
                <small>
                  Margem nesse preço: <span className={classeDaMargem(margemNova)}>{margemNova ? textoDaMargem(margemNova) : "calculando…"}</span>
                  {diferencaDaTabela(precoNovo, dados.precoTabela) ? ` · ${diferencaDaTabela(precoNovo, dados.precoTabela)}` : ""}
                </small>
              )}

              {outras.length > 0 && (
                <div className="ea-cores">
                  <div className="ea-cores-topo">
                    <span className="ea-rotulo">Levar o mesmo preço para outras cores da família</span>
                    {marcaveis.length > 0 && (
                      <button
                        type="button"
                        className="rp-botao ea-botao-pequeno"
                        onClick={() => {
                          setCores(cores.size === marcaveis.length ? new Set() : new Set(marcaveis.map((c) => c.itemId)));
                          setConfirmando(null);
                        }}
                      >
                        {cores.size === marcaveis.length ? "Desmarcar todas" : "Marcar todas"}
                      </button>
                    )}
                  </div>
                  <div className="ea-cores-lista">
                    {outras.map((c) => (
                      <label key={c.itemId} className={podeEntrar(c) ? "ea-opcao" : "ea-opcao ea-opcao-travada"}>
                        <input
                          type="checkbox"
                          checked={cores.has(c.itemId)}
                          disabled={!podeEntrar(c)}
                          onChange={(e) => {
                            const novas = new Set(cores);
                            if (e.target.checked) novas.add(c.itemId);
                            else novas.delete(c.itemId);
                            setCores(novas);
                            setConfirmando(null);
                          }}
                        />
                        <span>
                          {c.cor} · {moeda.format(c.precoCheio)}
                          {c.emPromocao ? " · em promoção" : !podeEntrar(c) ? ` · ${NOME_DO_STATUS[c.status ?? ""] ?? c.status}` : ""}
                        </span>
                      </label>
                    ))}
                  </div>
                </div>
              )}

              {confirmando === "preco" && precoNovo !== null ? (
                <div className="rp-faixa rp-faixa-aviso">
                  <div>
                    <strong>Confirma o preço novo em {plural(comMudanca.length, "anúncio", "anúncios")}? Muda no Mercado Livre na hora.</strong>
                    {comMudanca.slice(0, 8).map((a) => (
                      <div key={a.itemId} className="ea-sku">
                        {a.itemId} ({a.cor}): {moeda.format(a.precoHoje)} → <b>{moeda.format(precoNovo)}</b>
                      </div>
                    ))}
                    {comMudanca.length > 8 && <div>…e mais {comMudanca.length - 8} cores.</div>}
                    <div>
                      Margem deste anúncio: {textoDaMargem(dados.margem)} → {margemNova ? textoDaMargem(margemNova) : "calculando…"}
                    </div>
                    {temGrande && (
                      <label className="ea-opcao">
                        <input type="checkbox" checked={confirmouGrande} onChange={(e) => setConfirmouGrande(e.target.checked)} />
                        A mudança é de mais de 50%. Conferi e é isso mesmo.
                      </label>
                    )}
                    <div className="ea-acoes">
                      <button type="button" className="rp-botao rp-botao-primario" onClick={gravar} disabled={gravando || (temGrande && !confirmouGrande)}>
                        {gravando ? "Gravando…" : "Sim, trocar agora"}
                      </button>
                      <button type="button" className="rp-botao" onClick={() => setConfirmando(null)} disabled={gravando}>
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
                    onClick={() => {
                      setResultados(null);
                      setAviso(null);
                      setConfirmando("preco");
                    }}
                    disabled={!podeGravar || gravando}
                  >
                    Alterar preço
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------
// Modo "Vários de uma vez"
// ---------------------------------------------------------------------------

interface LinhaColada {
  itemId: string;
  preco: number;
}

// Cada linha colada vira { código, preço }. Aceita o que sai de uma planilha
// (código, tab, preço), ponto e vírgula, espaço, e o código com ou sem "MLB".
function lerColagem(texto: string): { linhas: LinhaColada[]; recusadas: string[] } {
  const linhas: LinhaColada[] = [];
  const recusadas: string[] = [];
  const vistos = new Set<string>();
  for (const bruta of texto.split(/\r?\n/)) {
    const linha = bruta.trim();
    if (!linha) continue;
    const codigo = linha.match(/MLB[-\s]?(\d{6,})/i) ?? linha.match(/^(\d{8,})(?=[\s;\t]|$)/);
    if (!codigo) {
      recusadas.push(`"${linha.slice(0, 40)}": não achei o código do anúncio`);
      continue;
    }
    const itemId = `MLB${codigo[1]}`;
    const resto = linha.replace(codigo[0], " ");
    const numero = resto.match(/\d[\d.,]*/);
    const preco = numero ? lerPrecoDigitado(numero[0]) : null;
    if (preco === null) {
      recusadas.push(`${itemId}: não achei o preço`);
      continue;
    }
    if (vistos.has(itemId)) {
      recusadas.push(`${itemId}: aparece mais de uma vez (ficou só a primeira)`);
      continue;
    }
    vistos.add(itemId);
    linhas.push({ itemId, preco });
  }
  return { linhas, recusadas };
}

interface PropsDoLote {
  lojaId: number;
  lojaNome: string;
  // Lista pronta vinda do histórico ("Desfazer o lote"): entra na caixa, e a
  // pessoa confere e grava pelo caminho normal.
  colar: { chave: string; lojaId: number; texto: string } | null;
  aoUsarColagem: () => void;
  aoGravar: () => void;
}

function PrecoEmLote({ lojaId, lojaNome, colar, aoUsarColagem, aoGravar }: PropsDoLote) {
  const [texto, setTexto] = useState("");
  const [linhas, setLinhas] = useState<LinhaConferida[] | null>(null);
  const [recusadas, setRecusadas] = useState<string[]>([]);
  const [andamento, setAndamento] = useState<string | null>(null);
  const [incluirGrandes, setIncluirGrandes] = useState(false);
  const [confirmando, setConfirmando] = useState(false);
  const [resultados, setResultados] = useState<ResultadoDoPreco[] | null>(null);
  const [erro, setErro] = useState<string | null>(null);

  const porItem = useMemo(() => new Map((resultados ?? []).map((r) => [r.itemId, r])), [resultados]);
  const ocupado = andamento !== null;

  useEffect(() => {
    if (!colar || colar.lojaId !== lojaId) return;
    setTexto(colar.texto);
    setLinhas(null);
    setRecusadas([]);
    setResultados(null);
    setConfirmando(false);
    setErro(null);
    aoUsarColagem();
  }, [colar, lojaId, aoUsarColagem]);

  async function conferir() {
    const colado = lerColagem(texto);
    setErro(null);
    setResultados(null);
    setConfirmando(false);
    setIncluirGrandes(false);
    setRecusadas(colado.recusadas);
    setLinhas(null);
    if (colado.linhas.length === 0) {
      setErro("Não achei nenhuma linha com código e preço. Exemplo: MLB1234567890 189,90");
      return;
    }
    if (colado.linhas.length > MAXIMO_NO_LOTE) {
      setErro(`São ${colado.linhas.length} anúncios. Cole no máximo ${MAXIMO_NO_LOTE} por vez.`);
      return;
    }
    const conferidas: LinhaConferida[] = [];
    try {
      for (let i = 0; i < colado.linhas.length; i += LEVA_DA_CONFERENCIA) {
        setAndamento(`Conferindo ${Math.min(i + LEVA_DA_CONFERENCIA, colado.linhas.length)} de ${colado.linhas.length}…`);
        conferidas.push(...(await conferirPrecos(lojaId, colado.linhas.slice(i, i + LEVA_DA_CONFERENCIA))));
      }
      setLinhas(conferidas);
    } catch (err) {
      setErro(err instanceof Error ? err.message : "Falha ao conferir os anúncios.");
    } finally {
      setAndamento(null);
    }
  }

  const prontas = (linhas ?? []).filter((l) => l.problema === null && !l.semMudanca && (!l.mudancaGrande || incluirGrandes));
  const grandes = (linhas ?? []).filter((l) => l.problema === null && !l.semMudanca && l.mudancaGrande);
  const comProblema = (linhas ?? []).filter((l) => l.problema !== null);
  const iguais = (linhas ?? []).filter((l) => l.problema === null && l.semMudanca);

  async function gravar() {
    if (prontas.length === 0) return;
    setErro(null);
    setConfirmando(false);
    const pedidos: PedidoDePreco[] = prontas.map((l) => ({
      itemId: l.itemId,
      precoHoje: l.precoCheio as number,
      precoNovo: l.precoNovo,
      confirmouMudancaGrande: l.mudancaGrande && incluirGrandes,
    }));
    setAndamento(`Gravando 0 de ${pedidos.length}…`);
    try {
      setResultados(await gravarEmLevas(lojaId, pedidos, (feitos) => setAndamento(`Gravando ${feitos} de ${pedidos.length}…`)));
      aoGravar();
    } finally {
      setAndamento(null);
    }
  }

  function situacao(l: LinhaConferida) {
    const r = porItem.get(l.itemId);
    if (r) {
      if (!r.ok) return <span className="rp-status rp-status-ruim"><i />{r.erro}</span>;
      if (r.aviso) return <span className="rp-status rp-status-alerta"><i />{r.aviso}</span>;
      return <span className="rp-status rp-status-bom"><i />alterado</span>;
    }
    if (l.problema) return <span className="rp-status rp-status-ruim"><i />{l.problema}</span>;
    if (l.semMudanca) return <span className="rp-status rp-status-neutro"><i />já está nesse preço</span>;
    if (l.mudancaGrande) {
      return <span className="rp-status rp-status-alerta"><i />mudança de mais de 50%{incluirGrandes ? " (incluída)" : " (fora, até você incluir)"}</span>;
    }
    return <span className="rp-status rp-status-bom"><i />pronto</span>;
  }

  return (
    <>
      {erro && (
        <div className="rp-faixa rp-faixa-erro" role="alert">
          {erro}
        </div>
      )}
      {resultados && <ResumoDaGravacao resultados={resultados} />}

      <div className="rp-cartao">
        <label className="ea-rotulo" htmlFor="ea-lote">
          Anúncios da loja {lojaNome}: um por linha, com o código e o preço cheio novo
        </label>
        <textarea
          id="ea-lote"
          className="ea-entrada ea-larga ea-lote"
          placeholder={"MLB1234567890 189,90\nMLB1234567891 249,90\n\nPode colar direto da planilha (coluna do código e coluna do preço)."}
          value={texto}
          onChange={(e) => setTexto(e.target.value)}
          disabled={ocupado}
        />
        <div className="ea-acoes">
          <button type="button" className="rp-botao rp-botao-primario" onClick={conferir} disabled={ocupado || !texto.trim()}>
            Conferir antes de gravar
          </button>
          {andamento && <span className="rp-mudo">{andamento}</span>}
        </div>
        <small>Conferir não muda nada no Mercado Livre: só mostra como ficaria.</small>

        {recusadas.length > 0 && (
          <div className="rp-faixa rp-faixa-aviso">
            <div>
              <strong>{plural(recusadas.length, "linha ficou", "linhas ficaram")} de fora:</strong>
              {recusadas.slice(0, 8).map((r) => (
                <div key={r} className="ea-sku">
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
              {plural(prontas.length, "pronto", "prontos")} para gravar
              {comProblema.length > 0 ? ` · ${comProblema.length} com problema` : ""}
              {iguais.length > 0 ? ` · ${iguais.length} já no preço` : ""}
            </strong>
            {grandes.length > 0 && (
              <label className="ea-opcao">
                <input
                  type="checkbox"
                  checked={incluirGrandes}
                  disabled={ocupado || resultados !== null}
                  onChange={(e) => {
                    setIncluirGrandes(e.target.checked);
                    setConfirmando(false);
                  }}
                />
                Incluir {plural(grandes.length, "anúncio", "anúncios")} com mudança de mais de 50% (conferi e é isso mesmo)
              </label>
            )}
          </div>
          <div className="rp-tabela-rolagem">
            <table className="rp-tabela ea-tabela-lote">
              <thead>
                <tr>
                  <th>Anúncio</th>
                  <th className="rp-num">Preço hoje</th>
                  <th className="rp-num">Preço novo</th>
                  <th className="rp-num">Tabela</th>
                  <th>Margem no novo</th>
                  <th>Situação</th>
                </tr>
              </thead>
              <tbody>
                {linhas.map((l) => (
                  <tr key={l.itemId}>
                    <td>
                      <div className="rp-celula-dupla">
                        <span>{l.titulo || "—"}</span>
                        <small>
                          {l.itemId}
                          {l.sku ? ` · ${l.sku}` : ""}
                        </small>
                      </div>
                    </td>
                    <td className="rp-num">{l.precoCheio !== null ? moeda.format(l.precoCheio) : "—"}</td>
                    <td className="rp-num">
                      <b>{moeda.format(l.precoNovo)}</b>
                    </td>
                    <td className="rp-num">{l.precoTabela !== null ? moeda.format(l.precoTabela) : "—"}</td>
                    <td>{l.problema === null ? <span className={classeDaMargem(l.margem)}>{textoDaMargem(l.margem)}</span> : "—"}</td>
                    <td className="ea-situacao">{situacao(l)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {resultados === null &&
            (confirmando ? (
              <div className="rp-faixa rp-faixa-aviso ea-lote-confirma">
                <div>
                  <strong>
                    Confirma a troca de preço em {plural(prontas.length, "anúncio", "anúncios")} da loja {lojaNome}? Muda no Mercado Livre na hora.
                  </strong>
                  {comProblema.length > 0 && <div>Os {comProblema.length} com problema ficam como estão.</div>}
                  <div className="ea-acoes">
                    <button type="button" className="rp-botao rp-botao-primario" onClick={gravar} disabled={ocupado}>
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
                  Trocar o preço de {plural(prontas.length, "anúncio", "anúncios")}
                </button>
              </div>
            ))}
        </div>
      )}
    </>
  );
}

// ---------------------------------------------------------------------------
// Modo "Abrir espaço pra promoção"
// ---------------------------------------------------------------------------
//
// Anúncio com o preço cheio igual ou abaixo da tabela não entra na campanha
// própria pelo preço da tabela (a campanha pede pelo menos 5% de desconto).
// Aqui a tela acha esses anúncios na loja, calcula o preço cheio novo
// (tabela + X%) e grava em lote pelo mesmo caminho dos outros modos.

const PERCENTUAL_PADRAO = "20";
// Abaixo de 6% acima da tabela ainda não sobram os 5% de desconto da campanha.
const PERCENTUAL_MINIMO = 6;
const PERCENTUAL_MAXIMO = 100;

// 557,88 vira 557,90; 225,91 vira 226,90: sempre o próximo preço terminado em ,90.
function terminarEmNoventa(valor: number): number {
  return Math.round((Math.ceil(valor - 0.9 - 1e-9) + 0.9) * 100) / 100;
}

function precoCheioNovo(tabela: number, percentual: number, arredondar: boolean): number {
  const bruto = Math.round(tabela * (1 + percentual / 100) * 100) / 100;
  return arredondar ? terminarEmNoventa(bruto) : bruto;
}

const NOME_DO_QUE_FICOU_DE_FORA: Array<{ situacao: SituacaoDoEspaco; texto: (n: number) => string }> = [
  { situacao: "tem_espaco", texto: (n) => `${n} já têm espaço (entram na campanha pelo preço da tabela)` },
  { situacao: "sem_tabela", texto: (n) => `${n} sem preço de tabela (SKU fora da Tabela de Preços ou anúncio sem SKU)` },
  { situacao: "cores_dentro", texto: (n) => `${n} com as cores dentro do anúncio` },
  { situacao: "outro_desconto", texto: (n) => `${n} com outro desconto no ar (desconto individual, por exemplo)` },
  { situacao: "nao_lido", texto: (n) => `${n} que não consegui ler` },
];

function PrecoPorEspaco({ lojaId, lojaNome, aoGravar }: { lojaId: number; lojaNome: string; aoGravar: () => void }) {
  const navegar = useNavigate();
  const [textoDoPercentual, setTextoDoPercentual] = useState(PERCENTUAL_PADRAO);
  const [arredondar, setArredondar] = useState(true);
  const [fora, setFora] = useState<ForaDePromocao | null>(null);
  const [linhas, setLinhas] = useState<LinhaDoEspaco[] | null>(null);
  const [marcados, setMarcados] = useState<Set<string>>(new Set());
  const [andamento, setAndamento] = useState<string | null>(null);
  const [incluirDobro, setIncluirDobro] = useState(false);
  const [confirmando, setConfirmando] = useState(false);
  const [resultados, setResultados] = useState<ResultadoDoPreco[]>([]);
  const [erro, setErro] = useState<string | null>(null);
  const [interrompido, setInterrompido] = useState<string | null>(null);
  const parar = useRef(false);

  const ocupado = andamento !== null;
  const percentual = Number(textoDoPercentual.replace(",", "."));
  const percentualValido = Number.isFinite(percentual) && percentual >= PERCENTUAL_MINIMO && percentual <= PERCENTUAL_MAXIMO;
  const porItem = useMemo(() => new Map(resultados.map((r) => [r.itemId, r])), [resultados]);

  // Só entram na tabela os que precisam subir; o resto vira uma linha de resumo.
  const paraSubir = useMemo(() => (linhas ?? []).filter((l) => l.situacao === "subir" && l.precoCheio !== null && l.precoTabela !== null), [linhas]);
  const contagem = useMemo(() => {
    const c = new Map<SituacaoDoEspaco, number>();
    for (const l of linhas ?? []) c.set(l.situacao, (c.get(l.situacao) ?? 0) + 1);
    return c;
  }, [linhas]);

  const novoDe = (l: LinhaDoEspaco) => precoCheioNovo(l.precoTabela as number, percentual, arredondar);
  const ehDobro = (l: LinhaDoEspaco) => novoDe(l) / (l.precoCheio as number) > 2;
  // Já gravado (ou já no preço) não entra de novo.
  const feito = (l: LinhaDoEspaco) => porItem.get(l.itemId)?.ok === true;
  const escolhidos = percentualValido ? paraSubir.filter((l) => marcados.has(l.itemId) && !feito(l)) : [];
  const dobros = escolhidos.filter(ehDobro);
  const prontos = escolhidos.filter((l) => incluirDobro || !ehDobro(l));
  const venderam = paraSubir.filter((l) => (fora?.vendidos[l.itemId] ?? 0) > 0);

  async function buscar() {
    setErro(null);
    setInterrompido(null);
    setResultados([]);
    setConfirmando(false);
    setIncluirDobro(false);
    setLinhas(null);
    setFora(null);
    setMarcados(new Set());
    parar.current = false;
    setAndamento("Listando os anúncios ativos e quem já está em promoção…");
    try {
      const lista = await fetchForaDePromocao(lojaId);
      setFora(lista);
      const lidas: LinhaDoEspaco[] = [];
      for (let i = 0; i < lista.ids.length; i += LEVA_DO_ESPACO) {
        if (parar.current) {
          setInterrompido(`Parei em ${lidas.length} de ${lista.ids.length} anúncios fora de promoção. A lista abaixo é só do que foi lido.`);
          break;
        }
        setAndamento(`Lendo ${Math.min(i + LEVA_DO_ESPACO, lista.ids.length)} de ${lista.ids.length} anúncios fora de promoção…`);
        lidas.push(...(await conferirEspaco(lojaId, lista.ids.slice(i, i + LEVA_DO_ESPACO))));
        setLinhas([...lidas]);
      }
      setLinhas(lidas);
      setMarcados(new Set(lidas.filter((l) => l.situacao === "subir").map((l) => l.itemId)));
    } catch (err) {
      setErro(err instanceof Error ? err.message : "Falha ao buscar os anúncios.");
    } finally {
      setAndamento(null);
    }
  }

  async function gravar() {
    if (prontos.length === 0) return;
    setErro(null);
    setInterrompido(null);
    setConfirmando(false);
    parar.current = false;
    const pedidos: PedidoDePreco[] = prontos.map((l) => ({
      itemId: l.itemId,
      precoHoje: l.precoCheio as number,
      precoNovo: novoDe(l),
      confirmouMudancaGrande: ehDobro(l) && incluirDobro,
    }));
    setAndamento(`Gravando 0 de ${pedidos.length}…`);
    try {
      const feitos = await gravarEmLevas(
        lojaId,
        pedidos,
        (quantos) => setAndamento(`Gravando ${quantos} de ${pedidos.length}…`),
        () => parar.current
      );
      setResultados((antes) => [...antes.filter((r) => !feitos.some((f) => f.itemId === r.itemId)), ...feitos]);
      if (feitos.length < pedidos.length) setInterrompido(`Parei em ${feitos.length} de ${pedidos.length}. Os outros ficaram como estavam e continuam marcados.`);
      aoGravar();
    } finally {
      setAndamento(null);
    }
  }

  function marcar(itemId: string, sim: boolean) {
    const novos = new Set(marcados);
    if (sim) novos.add(itemId);
    else novos.delete(itemId);
    setMarcados(novos);
    setConfirmando(false);
  }

  function situacao(l: LinhaDoEspaco) {
    const r = porItem.get(l.itemId);
    if (r) {
      if (!r.ok) return <span className="rp-status rp-status-ruim"><i />{r.erro}</span>;
      if (r.aviso) return <span className="rp-status rp-status-alerta"><i />{r.aviso}</span>;
      return <span className="rp-status rp-status-bom"><i />{r.semMudanca ? "já estava nesse preço" : "preço cheio alterado"}</span>;
    }
    if (percentualValido && ehDobro(l)) {
      return <span className="rp-status rp-status-alerta"><i />o preço novo é mais que o dobro do atual: confira o SKU{incluirDobro ? " (incluído)" : " (fora, até você incluir)"}</span>;
    }
    return <span className="rp-status rp-status-neutro"><i />{diferencaDaTabela(l.precoCheio as number, l.precoTabela) ?? "—"}</span>;
  }

  const alterados = resultados.filter((r) => r.ok && !r.semMudanca).length;
  const todosMarcados = paraSubir.length > 0 && paraSubir.every((l) => marcados.has(l.itemId));

  return (
    <>
      {erro && (
        <div className="rp-faixa rp-faixa-erro" role="alert">
          {erro}
        </div>
      )}
      {interrompido && <div className="rp-faixa rp-faixa-aviso">{interrompido}</div>}
      {resultados.length > 0 && !ocupado && <ResumoDaGravacao resultados={resultados} />}
      {alterados > 0 && !ocupado && (
        <div className="rp-faixa rp-faixa-ok">
          <div>
            <strong>Falta colocar na campanha.</strong>
            <div>
              O preço cheio subiu, e enquanto o anúncio não entra na campanha ele fica à venda nesse preço mais alto. Na Central de Promoções, abra a campanha, vá
              em Adicionar, carregue quem está fora e use "Usar o preço da tabela". Logo depois da subida o Mercado Livre só aceita promoção até 1% abaixo do
              preço que o anúncio tinha antes: quem estava igual ou abaixo da tabela aparece em "Com problema" e só entra pela tabela depois que ele liberar
              (o prazo não é divulgado).
            </div>
            <div className="ea-acoes">
              <button type="button" className="rp-botao rp-botao-primario" onClick={() => navegar("/central_promocoes")}>
                Ir para a Central de Promoções
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="rp-cartao">
        <strong>Abrir espaço pra promoção na loja {lojaNome}</strong>
        <p className="rp-mudo">
          Acha os anúncios ativos, fora de promoção, com o preço cheio igual ou abaixo da tabela (ou menos de 5% acima). Esses não entram na campanha pelo preço da
          tabela. Aqui você sobe o preço cheio de todos de uma vez e depois coloca na campanha. Anúncio com as cores dentro (variações) e anúncio sem preço
          de tabela ficam de fora.
        </p>
        <div className="ea-preco-linha">
          <label className="ea-rotulo" htmlFor="ea-espaco-percentual">
            Preço cheio novo = tabela +
          </label>
          <input
            id="ea-espaco-percentual"
            type="text"
            inputMode="decimal"
            className="ea-entrada ea-percentual"
            value={textoDoPercentual}
            onChange={(e) => {
              setTextoDoPercentual(e.target.value);
              setConfirmando(false);
            }}
            disabled={ocupado}
          />
          <span className="ea-rotulo">%</span>
          <label className="ea-opcao ea-opcao-colada">
            <input
              type="checkbox"
              checked={arredondar}
              disabled={ocupado}
              onChange={(e) => {
                setArredondar(e.target.checked);
                setConfirmando(false);
              }}
            />
            Arredondar pra terminar em ,90
          </label>
        </div>
        {!percentualValido && (
          <small className="ea-passou">
            Use de {PERCENTUAL_MINIMO} a {PERCENTUAL_MAXIMO}. Com menos de {PERCENTUAL_MINIMO}% não sobram os 5% de desconto que a campanha pede.
          </small>
        )}
        <div className="ea-acoes">
          <button type="button" className="rp-botao rp-botao-primario" onClick={buscar} disabled={ocupado}>
            {linhas ? "Buscar de novo" : "Buscar os anúncios"}
          </button>
          {ocupado && (
            <button type="button" className="rp-botao" onClick={() => (parar.current = true)}>
              Parar
            </button>
          )}
          {andamento && <span className="rp-mudo">{andamento}</span>}
        </div>
        <small>Buscar não muda nada no Mercado Livre. Numa loja com 2.500 anúncios leva uns 2 minutos.</small>

        {fora && linhas && (
          <div className="ea-bloco">
            <span className="ea-rotulo">
              {fora.ativos} ativos · {fora.emPromocao} em promoção · {fora.ids.length} fora de promoção
            </span>
            {NOME_DO_QUE_FICOU_DE_FORA.filter((n) => (contagem.get(n.situacao) ?? 0) > 0).map((n) => (
              <div key={n.situacao} className="rp-mudo">
                {n.texto(contagem.get(n.situacao) as number)}
              </div>
            ))}
            {fora.promocoesSemLeitura.length > 0 && (
              <div className="rp-mudo">
                Não consegui ler a lista de {plural(fora.promocoesSemLeitura.length, "promoção", "promoções")} ({fora.promocoesSemLeitura.join(", ")}): anúncio
                dela pode aparecer aqui, mas a gravação confere cada um e recusa quem estiver em promoção.
              </div>
            )}
          </div>
        )}
      </div>

      {linhas && paraSubir.length === 0 && !ocupado && <div className="rp-vazio">Nenhum anúncio dessa loja precisa subir o preço cheio pra caber o preço da tabela.</div>}

      {paraSubir.length > 0 && (
        <div className="rp-cartao rp-tabela-cartao">
          <div className="ea-lote-resumo">
            <strong>
              {plural(paraSubir.length, "anúncio sem espaço", "anúncios sem espaço")} · {plural(prontos.length, "marcado", "marcados")} para subir
            </strong>
            <div className="ea-acoes ea-acoes-coladas">
              {venderam.length > 0 && venderam.length < paraSubir.length && (
                <button
                  type="button"
                  className="rp-botao ea-botao-pequeno"
                  disabled={ocupado}
                  onClick={() => {
                    setMarcados(new Set(venderam.map((l) => l.itemId)));
                    setConfirmando(false);
                  }}
                >
                  Marcar só os {venderam.length} que venderam em 60 dias
                </button>
              )}
              <button
                type="button"
                className="rp-botao ea-botao-pequeno"
                disabled={ocupado}
                onClick={() => {
                  setMarcados(todosMarcados ? new Set() : new Set(paraSubir.map((l) => l.itemId)));
                  setConfirmando(false);
                }}
              >
                {todosMarcados ? "Desmarcar todos" : "Marcar todos"}
              </button>
            </div>
          </div>
          {dobros.length > 0 && (
            <label className="ea-opcao ea-lote-confirma">
              <input
                type="checkbox"
                checked={incluirDobro}
                disabled={ocupado}
                onChange={(e) => {
                  setIncluirDobro(e.target.checked);
                  setConfirmando(false);
                }}
              />
              Incluir {plural(dobros.length, "anúncio", "anúncios")} em que o preço novo é mais que o dobro do atual (conferi e é isso mesmo)
            </label>
          )}
          <div className="rp-tabela-rolagem ea-espaco-rolagem">
            <table className="rp-tabela ea-tabela-lote">
              <thead>
                <tr>
                  <th aria-label="Marcar" />
                  <th>Anúncio</th>
                  <th className="rp-num">Vendidos em 60 dias</th>
                  <th className="rp-num">Preço cheio hoje</th>
                  <th className="rp-num">Tabela</th>
                  <th className="rp-num">Preço cheio novo</th>
                  <th>Situação</th>
                </tr>
              </thead>
              <tbody>
                {paraSubir.map((l) => (
                  <tr key={l.itemId}>
                    <td>
                      <input
                        type="checkbox"
                        aria-label={`Marcar ${l.itemId}`}
                        checked={marcados.has(l.itemId)}
                        disabled={ocupado || feito(l)}
                        onChange={(e) => marcar(l.itemId, e.target.checked)}
                      />
                    </td>
                    <td>
                      <div className="rp-celula-dupla">
                        <span>{l.titulo || "—"}</span>
                        <small>
                          {l.itemId}
                          {l.sku ? ` · ${l.sku}` : ""} · {l.tipo === "premium" ? "Premium" : "Clássico"}
                        </small>
                      </div>
                    </td>
                    <td className="rp-num">{fora?.vendidos[l.itemId] ?? "—"}</td>
                    <td className="rp-num">{moeda.format(l.precoCheio as number)}</td>
                    <td className="rp-num">{moeda.format(l.precoTabela as number)}</td>
                    <td className="rp-num">
                      <b>{percentualValido ? moeda.format(novoDe(l)) : "—"}</b>
                    </td>
                    <td className="ea-situacao">{situacao(l)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {confirmando ? (
            <div className="rp-faixa rp-faixa-aviso ea-lote-confirma">
              <div>
                <strong>
                  Confirma subir o preço cheio de {plural(prontos.length, "anúncio", "anúncios")} da loja {lojaNome} para {textoDoPercentual.trim()}% acima da
                  tabela? Muda no Mercado Livre na hora.
                </strong>
                <div>Enquanto não entrarem na campanha, eles ficam à venda nesse preço mais alto. Coloque na campanha logo em seguida.</div>
                <div>
                  Subida de preço pode fazer o Mercado Livre pausar o anúncio por preço atípico. Se acontecer, ele aparece em Revisar anúncios. Dá pra desfazer o
                  lote pelo histórico aqui embaixo.
                </div>
                <div className="ea-acoes">
                  <button type="button" className="rp-botao rp-botao-primario" onClick={gravar} disabled={ocupado}>
                    Sim, subir agora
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
                Subir o preço cheio de {plural(prontos.length, "anúncio", "anúncios")}
              </button>
            </div>
          )}
        </div>
      )}
    </>
  );
}

// ---------------------------------------------------------------------------

interface Props {
  // Loja escolhida no seletor da tela (o lote só precisa dela).
  lojaId: number | "";
  lojaNome: string;
  // Anúncio buscado na tela, se houver.
  anuncio: { lojaId: number; itemId: string; busca: number } | null;
  preencher: HistoricoDePreco | null;
  aoUsarPreenchimento: () => void;
  colar: { chave: string; lojaId: number; texto: string } | null;
  aoUsarColagem: () => void;
  aoGravar: () => void;
}

export function EditarAnuncioPreco({ lojaId, lojaNome, anuncio, preencher, aoUsarPreenchimento, colar, aoUsarColagem, aoGravar }: Props) {
  const [modo, setModo] = useState<"um" | "lote" | "espaco">("um");

  // "Voltar ao preço de antes" abre no modo de um anúncio; "Desfazer o lote",
  // no de vários.
  useEffect(() => {
    if (preencher) setModo("um");
  }, [preencher]);
  useEffect(() => {
    if (colar) setModo("lote");
  }, [colar]);

  return (
    <>
      <div className="rp-filtros" role="tablist" aria-label="Quantos anúncios">
        <button type="button" role="tab" aria-selected={modo === "um"} className={modo === "um" ? "rp-chip rp-chip-ativo" : "rp-chip"} onClick={() => setModo("um")}>
          Este anúncio
        </button>
        <button type="button" role="tab" aria-selected={modo === "lote"} className={modo === "lote" ? "rp-chip rp-chip-ativo" : "rp-chip"} onClick={() => setModo("lote")}>
          Vários de uma vez
        </button>
        <button type="button" role="tab" aria-selected={modo === "espaco"} className={modo === "espaco" ? "rp-chip rp-chip-ativo" : "rp-chip"} onClick={() => setModo("espaco")}>
          Abrir espaço pra promoção
        </button>
      </div>

      {/* Os dois modos ficam montados; o que não está aberto só some. Assim a
          lista colada não se perde quando a pessoa vai olhar um anúncio. */}
      <div className="ea-textos" style={modo === "um" ? undefined : { display: "none" }}>
        {anuncio ? (
          <PrecoDeUm
            key={`${anuncio.lojaId}-${anuncio.itemId}-${anuncio.busca}`}
            lojaId={anuncio.lojaId}
            itemId={anuncio.itemId}
            preencher={preencher}
            aoUsarPreenchimento={aoUsarPreenchimento}
            aoGravar={aoGravar}
          />
        ) : (
          <div className="rp-vazio">Busque um anúncio ali em cima para ver e trocar o preço dele.</div>
        )}
      </div>
      <div className="ea-textos" style={modo === "lote" ? undefined : { display: "none" }}>
        {lojaId === "" ? (
          <div className="rp-vazio">Escolha a loja ali em cima para colar a lista de anúncios.</div>
        ) : (
          <PrecoEmLote key={lojaId} lojaId={lojaId} lojaNome={lojaNome} colar={colar} aoUsarColagem={aoUsarColagem} aoGravar={aoGravar} />
        )}
      </div>
      <div className="ea-textos" style={modo === "espaco" ? undefined : { display: "none" }}>
        {lojaId === "" ? (
          <div className="rp-vazio">Escolha a loja ali em cima para buscar os anúncios sem espaço pra desconto.</div>
        ) : (
          <PrecoPorEspaco key={lojaId} lojaId={lojaId} lojaNome={lojaNome} aoGravar={aoGravar} />
        )}
      </div>
    </>
  );
}
