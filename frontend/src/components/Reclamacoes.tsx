import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { fetchLojas, type Loja } from "../api/lojas";
import {
  fetchAfetadas,
  fetchLojasDasReclamacoes,
  fetchReclamacao,
  fetchReclamacoes,
  type DetalheDaReclamacao,
  type ListaDeReclamacoes,
  type Reclamacao,
  type Reputacao,
  type Aba,
} from "../api/reclamacoes";
import "./Repricing.css";
import "./Reclamacoes.css";

// Reclamações do Mercado Livre — etapa 1, só leitura: o que está aberto, o
// prazo, o que o Mercado Livre espera da loja e se pesa na reputação. Responder,
// devolver dinheiro e mediação ficam pras etapas seguintes. Em teste: só o dono,
// numa loja só.

const moeda = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
const dataHora = new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
const HORA = 60 * 60 * 1000;

function quando(iso: string | null): string {
  if (!iso || Number.isNaN(Date.parse(iso))) return "—";
  return dataHora.format(new Date(iso));
}

type Tom = "bom" | "ruim" | "alerta" | "neutro";

// A reclamação com a loja dela: na visão de todas as lojas as linhas se misturam.
type ReclamacaoDaLoja = Reclamacao & { lojaId: number; lojaNome: string; chave: string };

interface Leitura {
  total: number;
  reclamacoes: ReclamacaoDaLoja[];
  cortada: boolean;
  notas: string[];
  // Loja que não respondeu: o resto da lista vale, e ela aparece avisada.
  falhas: string[];
  porLoja: Array<{
    lojaId: number;
    nome: string;
    total: number;
    daLoja: number;
    afetam: number;
    // Só na aba das afetadas: o número oficial da reputação e quantas foram conferidas.
    oficial: { quantas: number | null; taxa: number | null; protegidaAte: string | null } | null;
    conferidas: number;
  }>;
}

const instante = (v: string | null, vazio: number) => (v && !Number.isNaN(Date.parse(v)) ? Date.parse(v) : vazio);

// O próximo passo é da loja quando o Mercado Livre diz que a vez é dela, ou
// quando ele lista alguma ação obrigatória pra ela.
function vezDaLoja(r: Reclamacao): boolean {
  return r.vez === "respondent" || r.acoes.some((a) => a.obrigatoria);
}

const SITUACAO_DO_PEDIDO: Record<string, string> = {
  pending: "esperando o outro lado aceitar",
  accepted: "aceito",
  rejected: "recusado",
};

// A que a reclamação está ligada, quando a venda não pôde ser lida.
const RECURSO: Record<string, string> = {
  order: "Venda",
  shipment: "Envio",
  payment: "Pagamento",
  purchase: "Compra",
};

// "vence em 5 h", "venceu há 2 dias": o prazo em palavras, e o tom da urgência.
// O prazo só é urgência quando o próximo passo é da loja; na vez do comprador ou
// do Mercado Livre é só informação.
function prazoEmPalavras(iso: string | null, agora: number, daLoja: boolean): { texto: string; tom: Tom } {
  if (!iso || Number.isNaN(Date.parse(iso))) return { texto: "Sem prazo", tom: "neutro" };
  const falta = Date.parse(iso) - agora;
  const horas = Math.abs(falta) / HORA;
  const tamanho = horas < 1 ? "menos de 1 h" : horas < 48 ? `${Math.round(horas)} h` : `${Math.round(horas / 24)} dias`;
  if (!daLoja) return { texto: falta < 0 ? `Venceu há ${tamanho}` : `Vence em ${tamanho}`, tom: "neutro" };
  if (falta < 0) return { texto: `Venceu há ${tamanho}`, tom: "ruim" };
  return { texto: `Vence em ${tamanho}`, tom: horas <= 24 ? "ruim" : horas <= 72 ? "alerta" : "neutro" };
}

function reputacaoEmPalavras(r: Reputacao | null): { texto: string; tom: Tom; nota: string | null } {
  if (!r || !r.situacao) return { texto: "Não lido", tom: "neutro", nota: null };
  const nota = r.daPraEvitar && r.prazo ? `Dá pra evitar resolvendo até ${quando(r.prazo)}` : null;
  if (r.situacao === "affected") return { texto: "Afeta a reputação", tom: "ruim", nota };
  if (r.situacao === "not_affected") return { texto: r.daPraEvitar ? "Ainda não afeta" : "Não afeta", tom: r.daPraEvitar ? "alerta" : "bom", nota };
  if (r.situacao === "not_applies") return { texto: "Não conta", tom: "neutro", nota };
  return { texto: r.situacao, tom: "neutro", nota };
}

function Selo({ tom, children }: { tom: Tom; children: React.ReactNode }) {
  return (
    <span className={`rp-status rp-status-${tom}`}>
      <i />
      {children}
    </span>
  );
}

function Detalhe({ lojaId, id }: { lojaId: number; id: string }) {
  const [detalhe, setDetalhe] = useState<DetalheDaReclamacao | null>(null);
  const [erro, setErro] = useState<string | null>(null);

  useEffect(() => {
    let vivo = true;
    setDetalhe(null);
    setErro(null);
    fetchReclamacao(lojaId, id)
      .then((d) => {
        if (vivo) setDetalhe(d);
      })
      .catch((e: unknown) => {
        if (vivo) setErro(e instanceof Error ? e.message : "Falha ao ler a reclamação.");
      });
    return () => {
      vivo = false;
    };
  }, [lojaId, id]);

  if (erro) return <div className="rp-faixa rp-faixa-erro">{erro}</div>;
  if (!detalhe) return <div className="rp-mudo">Lendo a conversa…</div>;

  return (
    <div className="rc-detalhe">
      {(detalhe.titulo || detalhe.descricao) && (
        <div className="rc-resumo">
          {detalhe.titulo && <strong>{detalhe.titulo}</strong>}
          {detalhe.descricao && <p>{detalhe.descricao}</p>}
        </div>
      )}

      {detalhe.devolucao && (
        <div>
          <h3>Devolução</h3>
          <p className="rc-linha">
            {detalhe.devolucao.situacao}
            {detalhe.devolucao.dinheiro && <span className="rp-mudo"> · {detalhe.devolucao.dinheiro}</span>}
          </p>
        </div>
      )}

      {detalhe.solucoesPedidas.length > 0 && (
        <div>
          <h3>O que cada lado pediu</h3>
          <ul className="rc-lista">
            {detalhe.solucoesPedidas.map((s, i) => (
              <li key={i}>
                <b>{s.quem}:</b> {s.pedido}
                {s.situacao && <span className="rp-mudo"> ({SITUACAO_DO_PEDIDO[s.situacao] ?? s.situacao})</span>}
              </li>
            ))}
          </ul>
        </div>
      )}

      <div>
        <h3>Conversa</h3>
        {detalhe.mensagens.length === 0 ? (
          <p className="rp-mudo">Nenhuma mensagem lida nessa reclamação.</p>
        ) : (
          <div className="rc-conversa">
            {detalhe.mensagens.map((m, i) => (
              <div key={i} className={`rc-fala ${m.de === "Loja" ? "rc-fala-loja" : ""}`}>
                <div className="rc-fala-quem">
                  {m.de}
                  {m.para && <span className="rp-mudo"> para {m.para}</span>}
                  <span className="rp-mudo"> · {quando(m.em)}</span>
                </div>
                <div className="rc-fala-texto">{m.texto || <span className="rp-mudo">(sem texto)</span>}</div>
                {m.anexos.length > 0 && <div className="rp-mudo">Anexos: {m.anexos.join(", ")}</div>}
              </div>
            ))}
          </div>
        )}
      </div>

      {detalhe.avisos.length > 0 && (
        <div className="rp-faixa rp-faixa-aviso">
          <div>
            {detalhe.avisos.map((a, i) => (
              <div key={i}>{a}</div>
            ))}
          </div>
        </div>
      )}

      <details className="rc-cru">
        <summary>Dados como vieram do Mercado Livre</summary>
        <pre>{JSON.stringify(detalhe.cru, null, 2)}</pre>
      </details>
    </div>
  );
}

export function Reclamacoes() {
  const [lojas, setLojas] = useState<Loja[]>([]);
  const [lojaId, setLojaId] = useState<number | "todas" | null>(null);
  const [situacao, setSituacao] = useState<Aba>("abertas");
  const [lista, setLista] = useState<Leitura | null>(null);
  const [lidaEm, setLidaEm] = useState<number | null>(null);
  const [carregando, setCarregando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [aberta, setAberta] = useState<string | null>(null);
  const pedido = useRef(0);

  useEffect(() => {
    let vivo = true;
    Promise.all([fetchLojasDasReclamacoes(), fetchLojas()])
      .then(([ids, todas]) => {
        if (!vivo) return;
        const doTeste = todas.filter((l) => ids.includes(l.id));
        setLojas(doTeste);
        setLojaId(doTeste.length > 1 ? "todas" : (doTeste[0]?.id ?? ids[0] ?? null));
      })
      .catch((e: unknown) => {
        if (vivo) setErro(e instanceof Error ? e.message : "Falha ao carregar as lojas.");
      });
    return () => {
      vivo = false;
    };
  }, []);

  // Cada leitura leva um número: resposta de um pedido antigo é descartada.
  // "todas" lê as lojas ao mesmo tempo e junta; loja que falha não derruba as outras.
  const carregar = useCallback(
    async (alvo: number | "todas", qual: Aba) => {
      const meu = ++pedido.current;
      const alvos = alvo === "todas" ? lojas : lojas.filter((l) => l.id === alvo);
      setCarregando(true);
      setErro(null);
      setAberta(null);
      const respostas = await Promise.allSettled(
        alvos.map(async (l): Promise<ListaDeReclamacoes & { oficial: Leitura["porLoja"][number]["oficial"]; conferidas: number }> => {
          if (qual !== "afetadas") return { ...(await fetchReclamacoes(l.id, qual)), oficial: null, conferidas: 0 };
          const a = await fetchAfetadas(l.id);
          return {
            total: a.reclamacoes.length,
            reclamacoes: a.reclamacoes,
            cortada: !a.completa,
            nota: a.avisos.length > 0 ? a.avisos.join(" ") : null,
            // Quando o número vem zerado e o de verdade está guardado à parte, vale o de verdade.
            oficial: a.oficial
              ? {
                  quantas: a.oficial.quantasReais ?? a.oficial.quantas,
                  taxa: a.oficial.taxaReal ?? a.oficial.taxa,
                  protegidaAte: a.oficial.quantasReais !== null ? a.oficial.protegidaAte : null,
                }
              : null,
            conferidas: a.conferidas,
          };
        })
      );
      if (meu !== pedido.current) return;

      const leitura: Leitura = { total: 0, reclamacoes: [], cortada: false, notas: [], falhas: [], porLoja: [] };
      respostas.forEach((r, i) => {
        const loja = alvos[i];
        if (r.status === "rejected") {
          leitura.falhas.push(`${loja.nome}: ${r.reason instanceof Error ? r.reason.message : "falha na leitura"}`);
          return;
        }
        const daLoja = r.value;
        leitura.total += daLoja.total;
        leitura.cortada = leitura.cortada || daLoja.cortada;
        if (daLoja.nota) leitura.notas.push(`${loja.nome}: ${daLoja.nota}`);
        const linhas = daLoja.reclamacoes.map((x) => ({ ...x, lojaId: loja.id, lojaNome: loja.nome, chave: `${loja.id}-${x.id}` }));
        leitura.reclamacoes.push(...linhas);
        leitura.porLoja.push({
          lojaId: loja.id,
          nome: loja.nome,
          total: daLoja.total,
          daLoja: linhas.filter(vezDaLoja).length,
          afetam: linhas.filter((x) => x.reputacao?.situacao === "affected").length,
          oficial: daLoja.oficial,
          conferidas: daLoja.conferidas,
        });
      });
      // Abertas: prazo mais apertado primeiro. Fechadas: a mais recente primeiro.
      leitura.reclamacoes.sort((a, b) =>
        qual === "abertas"
          ? instante(a.prazo, Number.MAX_SAFE_INTEGER) - instante(b.prazo, Number.MAX_SAFE_INTEGER) || instante(b.abertaEm, 0) - instante(a.abertaEm, 0)
          : qual === "fechadas"
            ? instante(b.atualizadaEm, 0) - instante(a.atualizadaEm, 0)
            : instante(b.abertaEm, 0) - instante(a.abertaEm, 0)
      );

      if (alvos.length > 0 && leitura.falhas.length === alvos.length) {
        setLista(null);
        setErro(leitura.falhas.join(" · "));
      } else {
        setLista(leitura);
        setLidaEm(Date.now());
      }
      setCarregando(false);
    },
    [lojas]
  );

  useEffect(() => {
    if (lojaId !== null && lojas.length > 0) void carregar(lojaId, situacao);
  }, [lojaId, situacao, carregar, lojas.length]);

  const todas = lojaId === "todas";

  const agora = lidaEm ?? Date.now();
  const reclamacoes = useMemo(() => lista?.reclamacoes ?? [], [lista]);

  const numeros = useMemo(() => {
    const daLoja = reclamacoes.filter(vezDaLoja);
    const em24h = daLoja.filter((r) => r.prazo && Date.parse(r.prazo) - agora <= 24 * HORA).length;
    const afetam = reclamacoes.filter((r) => r.reputacao?.situacao === "affected").length;
    const evitaveis = reclamacoes.filter((r) => r.reputacao?.daPraEvitar === true).length;
    const mediacao = reclamacoes.filter((r) => r.etapa === "dispute").length;
    return { daLoja: daLoja.length, em24h, afetam, evitaveis, mediacao };
  }, [reclamacoes, agora]);

  return (
    <div className="rp rc">
      <header className="rp-cabecalho">
        <div>
          <span className="rp-eyebrow">Mercado Livre</span>
          <h1>Reclamações</h1>
          <p>
            O que está aberto nas suas lojas, de quem é a vez, o prazo de cada uma e se pesa na reputação. Por enquanto só
            leitura: nada é respondido nem devolvido por aqui.
          </p>
        </div>
        <div className="rp-cabecalho-acoes">
          {lojas.length > 1 ? (
            <select
              className="rp-seletor"
              value={lojaId ?? ""}
              onChange={(e) => setLojaId(e.target.value === "todas" ? "todas" : Number(e.target.value))}
            >
              <option value="todas">Todas as {lojas.length} lojas</option>
              {lojas.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.nome}
                </option>
              ))}
            </select>
          ) : (
            lojas[0] && <span className="rp-loja-unica">{lojas[0].nome}</span>
          )}
          <button
            type="button"
            className="rp-botao"
            onClick={() => lojaId !== null && void carregar(lojaId, situacao)}
            disabled={carregando || lojaId === null}
          >
            {carregando ? "Lendo…" : "Atualizar"}
          </button>
        </div>
      </header>

      <nav className="rp-abas" role="tablist" aria-label="Situação das reclamações">
        <button type="button" role="tab" className={situacao === "abertas" ? "rp-aba-ativa" : ""} onClick={() => setSituacao("abertas")}>
          Abertas
        </button>
        <button type="button" role="tab" className={situacao === "fechadas" ? "rp-aba-ativa" : ""} onClick={() => setSituacao("fechadas")}>
          Últimas fechadas
        </button>
        <button type="button" role="tab" className={situacao === "afetadas" ? "rp-aba-ativa" : ""} onClick={() => setSituacao("afetadas")}>
          Pesando na reputação
        </button>
      </nav>

      {erro && (
        <div className="rp-faixa rp-faixa-erro" role="alert">
          {erro}
        </div>
      )}

      {carregando && !lista && (
        <div className="rp-vazio">
          {situacao === "afetadas"
            ? "Conferindo as reclamações dos últimos 60 dias, uma por uma… leva até um minuto."
            : "Lendo as reclamações no Mercado Livre…"}
        </div>
      )}

      {lista && situacao === "abertas" && (
        <div className="rp-tiles">
          <div className="rp-tile">
            <span className="rp-tile-rotulo">Abertas</span>
            <strong>{lista.total}</strong>
          </div>
          <div className="rp-tile">
            <span className="rp-tile-rotulo">Esperando a loja</span>
            <strong>{numeros.daLoja}</strong>
          </div>
          <div className="rp-tile">
            <span className="rp-tile-rotulo">Da loja, vencidas ou até 24 h</span>
            <strong>{numeros.em24h}</strong>
          </div>
          <div className="rp-tile">
            <span className="rp-tile-rotulo">Afetando a reputação</span>
            <strong>{numeros.afetam}</strong>
          </div>
          <div className="rp-tile">
            <span className="rp-tile-rotulo">Ainda dá pra evitar o impacto</span>
            <strong>{numeros.evitaveis}</strong>
          </div>
          <div className="rp-tile">
            <span className="rp-tile-rotulo">Em mediação</span>
            <strong>{numeros.mediacao}</strong>
          </div>
        </div>
      )}

      {lista && todas && situacao === "abertas" && lista.porLoja.length > 0 && (
        <div className="rc-por-loja">
          {lista.porLoja.map((l) => (
            <button type="button" key={l.lojaId} className="rc-loja" onClick={() => setLojaId(l.lojaId)} title="Ver só essa loja">
              <strong>{l.nome}</strong>
              <span>
                {l.total} {l.total === 1 ? "aberta" : "abertas"}
                {l.daLoja > 0 && <b className="rp-texto-ruim"> · {l.daLoja} na vez da loja</b>}
                {l.afetam > 0 && <> · {l.afetam} pesando na reputação</>}
              </span>
            </button>
          ))}
        </div>
      )}

      {lista && situacao === "afetadas" && (
        <>
          <div className="rc-por-loja">
            {lista.porLoja.map((l) => (
              <button
                type="button"
                key={l.lojaId}
                className="rc-loja"
                onClick={() => setLojaId(l.lojaId)}
                title="Ver só essa loja"
                disabled={!todas}
              >
                <strong>{l.nome}</strong>
                <span>
                  Mercado Livre conta{" "}
                  <b>
                    {l.oficial?.quantas ?? "—"} {l.oficial?.quantas === 1 ? "venda" : "vendas"}
                  </b>
                  {l.oficial?.taxa != null && <> ({(l.oficial.taxa * 100).toFixed(2).replace(".", ",")}%)</>}
                </span>
                <span>
                  Achadas aqui: <b>{l.afetam}</b>, em {l.conferidas} reclamações conferidas
                </span>
                {l.oficial?.protegidaAte && (
                  <span className="rp-texto-ruim">Reputação protegida até {quando(l.oficial.protegidaAte)}: depois disso esse número passa a contar</span>
                )}
              </button>
            ))}
          </div>
          <p className="rp-mudo rc-nota">
            O número do Mercado Livre é o das vendas dos últimos 60 dias com reclamação contando na reputação, abertas e fechadas. A
            lista abaixo é cada uma delas, com o número da venda, pra pedir a análise no site do Mercado Livre. Pode haver diferença
            pequena: ele conta por venda e pela data da venda.
          </p>
        </>
      )}

      {lista && lista.falhas.length > 0 && (
        <div className="rp-faixa rp-faixa-erro" role="alert">
          <div>
            <b>Não consegui ler:</b>
            {lista.falhas.map((f, i) => (
              <div key={i}>{f}</div>
            ))}
          </div>
        </div>
      )}

      {lista && situacao === "fechadas" && reclamacoes.length > 0 && (
        <div className="rp-tiles">
          <div className="rp-tile">
            <span className="rp-tile-rotulo">Fechadas lidas</span>
            <strong>{reclamacoes.length}</strong>
          </div>
          <div className="rp-tile">
            <span className="rp-tile-rotulo">Ficaram pesando na reputação</span>
            <strong>{numeros.afetam}</strong>
          </div>
        </div>
      )}

      {lista && lista.cortada && situacao === "afetadas" && (
        <div className="rp-faixa rp-faixa-aviso">A leitura parou antes de cobrir os 60 dias em alguma loja: a lista pode estar incompleta.</div>
      )}

      {lista && lista.cortada && situacao === "abertas" && (
        <div className="rp-faixa rp-faixa-aviso">
          {todas ? "As lojas têm" : "A loja tem"} {lista.total} reclamações abertas e a lista mostra {reclamacoes.length}.
        </div>
      )}

      {lista && situacao === "fechadas" && lista.total > reclamacoes.length && (
        <p className="rp-mudo rc-nota">
          {todas ? "As lojas têm" : "A loja tem"} {lista.total.toLocaleString("pt-BR")} reclamações fechadas no Mercado Livre; a lista mostra as{" "}
          {todas ? "30 mais recentes de cada loja" : `${reclamacoes.length} mais recentes`}.
        </p>
      )}

      {lista &&
        lista.notas.map((n, i) => (
          <div key={i} className="rp-faixa rp-faixa-aviso">
            {n}
          </div>
        ))}

      {lista && reclamacoes.length === 0 && (
        <div className="rp-vazio">
          {situacao === "abertas"
            ? todas
              ? "Nenhuma reclamação aberta nas lojas agora."
              : "Nenhuma reclamação aberta nessa loja agora."
            : situacao === "afetadas"
              ? "Nenhuma reclamação pesando na reputação nos últimos 60 dias."
              : "Nenhuma reclamação fechada veio na leitura."}
        </div>
      )}

      {lista && reclamacoes.length > 0 && (
        <div className="rp-cartao rp-tabela-cartao">
          <div className="rp-tabela-rolagem">
            <table className="rp-tabela rc-tabela">
              <thead>
                <tr>
                  <th>{situacao === "abertas" ? "Prazo" : situacao === "fechadas" ? "Fechada em" : "Aberta em"}</th>
                  <th>Reclamação</th>
                  <th>Venda</th>
                  <th>
                    {situacao === "abertas" ? "O que o Mercado Livre espera da loja" : situacao === "fechadas" ? "Como terminou" : "Situação"}
                  </th>
                  <th>Reputação</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {reclamacoes.map((r) => (
                  <Fragment key={r.chave}>
                    <Linha
                      r={r}
                      agora={agora}
                      situacao={situacao}
                      mostrarLoja={todas}
                      aberta={aberta === r.chave}
                      abrir={() => setAberta(aberta === r.chave ? null : r.chave)}
                    />
                    {aberta === r.chave && (
                      <tr className="rc-linha-detalhe">
                        <td colSpan={6}>
                          <Detalhe lojaId={r.lojaId} id={r.id} />
                        </td>
                      </tr>
                    )}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {lidaEm && <p className="rp-mudo rc-nota">Lido do Mercado Livre às {new Date(lidaEm).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}.</p>}
    </div>
  );
}

function Linha({
  r,
  agora,
  situacao,
  mostrarLoja,
  aberta,
  abrir,
}: {
  r: ReclamacaoDaLoja;
  agora: number;
  situacao: Aba;
  mostrarLoja: boolean;
  aberta: boolean;
  abrir: () => void;
}) {
  const daLoja = vezDaLoja(r);
  const prazo = prazoEmPalavras(r.prazo, agora, daLoja);
  const reputacao = reputacaoEmPalavras(r.reputacao);

  return (
    <tr>
      <td>
        {situacao === "abertas" ? (
          <div className="rp-celula-dupla">
            <Selo tom={prazo.tom}>{prazo.texto}</Selo>
            {r.prazo && <span className="rp-mudo">{quando(r.prazo)}</span>}
          </div>
        ) : (
          <span>{quando(situacao === "fechadas" ? r.atualizadaEm : r.abertaEm)}</span>
        )}
      </td>
      <td>
        <div className="rp-celula-dupla">
          {mostrarLoja && <span className="rc-etiqueta-loja">{r.lojaNome}</span>}
          <strong>{r.problema ?? r.motivo}</strong>
          {r.problema && <span className="rp-mudo">{r.motivo}</span>}
          <span className="rp-mudo">
            {r.tipoNome} · {r.etapaNome}
            {r.temDevolucao && " · com devolução"}
          </span>
          <span className="rp-mudo">
            Nº {r.id} · aberta em {quando(r.abertaEm)}
          </span>
        </div>
      </td>
      <td>
        <div className="rp-celula-dupla">
          {r.produtos.length === 0 && (
            <span className="rp-mudo">{r.recursoId ? `${RECURSO[r.recurso ?? ""] ?? r.recurso ?? "Venda"} ${r.recursoId}` : "—"}</span>
          )}
          {r.produtos.map((p, i) => (
            <span key={i}>
              {p.quantidade > 1 && <b>{p.quantidade}× </b>}
              {p.titulo}
              {p.sku && <span className="rp-mudo"> · {p.sku}</span>}
            </span>
          ))}
          {r.recurso === "order" && r.recursoId && r.produtos.length > 0 && <span className="rp-mudo">Venda nº {r.recursoId}</span>}
          {(r.comprador || r.totalDaVenda !== null) && (
            <span className="rp-mudo">
              {r.comprador}
              {r.comprador && r.totalDaVenda !== null && " · "}
              {r.totalDaVenda !== null && moeda.format(r.totalDaVenda)}
            </span>
          )}
        </div>
      </td>
      <td>
        {situacao === "fechadas" ? (
          <span>{r.desfecho ?? "—"}</span>
        ) : situacao === "afetadas" ? (
          <div className="rp-celula-dupla">
            <Selo tom={r.situacao === "opened" ? "alerta" : "neutro"}>{r.situacao === "opened" ? "Aberta" : "Fechada"}</Selo>
            <span>{r.situacao === "opened" ? (r.resumo ?? r.etapaNome) : (r.desfecho ?? "—")}</span>
          </div>
        ) : (
          <div className="rp-celula-dupla">
            {(daLoja || r.vezNome) && (
              <Selo tom={daLoja ? "ruim" : "neutro"}>{daLoja ? "Vez da loja" : `Vez do ${r.vezNome}`}</Selo>
            )}
            {r.resumo && <span>{r.resumo}</span>}
            {!daLoja && !r.vezNome && !r.resumo && r.acoes.length === 0 && <span className="rp-mudo">Nada pedido à loja agora</span>}
            {r.acoes.length > 0 && (
              <>
                <span className="rp-mudo">A loja pode:</span>
                <ul className="rc-acoes">
                  {r.acoes.map((a) => (
                    <li key={a.codigo} className={a.obrigatoria ? "rc-acao-obrigatoria" : ""}>
                      {a.nome}
                      {a.obrigatoria && <span className="rc-marca"> obrigatória</span>}
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>
        )}
      </td>
      <td>
        <div className="rp-celula-dupla">
          <Selo tom={reputacao.tom}>{reputacao.texto}</Selo>
          {reputacao.nota && <span className="rp-mudo">{reputacao.nota}</span>}
        </div>
      </td>
      <td>
        <button type="button" className="rp-botao" onClick={abrir}>
          {aberta ? "Fechar" : "Ver conversa"}
        </button>
      </td>
    </tr>
  );
}
