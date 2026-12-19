import { Fragment, useEffect, useState } from "react";
import type { CampanhaControleAds, DetalheCampanhaControleAds, NivelControleAds, TipoAcaoAds } from "../types/controleAds";
import { fetchDetalheCampanhaControleAds } from "../api/controleAds";
import { COR_NIVEL } from "./ControleAdsGraficos";

const inteiro = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL", maximumFractionDigits: 0 });
const centavos = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
const reais = (v: number) => (Math.abs(v) >= 100 ? inteiro : centavos).format(v);
const vezes = (v: number | null) => (v === null ? "—" : `${v.toLocaleString("pt-BR", { maximumFractionDigits: 1 })}x`);
const porcento = (v: number) => `${v.toLocaleString("pt-BR", { maximumFractionDigits: 1 })}%`;

export const chaveDaCampanha = (c: { lojaId: number; campanhaId: number }) => `${c.lojaId}-${c.campanhaId}`;

const COR_ACAO: Record<TipoAcaoAds, string> = {
  pausar: "var(--pbi-vermelho)",
  corrigir: "var(--pbi-ambar)",
  crescer: "var(--pbi-verde)",
  manter: "var(--pbi-texto)",
  aguardar: "var(--pbi-muted)",
  parada: "var(--pbi-muted)",
};

// Campanha parada não entra em sangria/atenção/motor: não há o que decidir nela.
type Grupo = NivelControleAds | "parada";
const grupoDe = (c: CampanhaControleAds): Grupo => (c.acao.tipo === "parada" ? "parada" : c.nivel);
const GRUPOS: { chave: Grupo; rotulo: string; cor: string }[] = [
  { chave: "sangria", rotulo: "Sangria", cor: COR_NIVEL.sangria },
  { chave: "atencao", rotulo: "Atenção", cor: COR_NIVEL.atencao },
  { chave: "motor", rotulo: "Motor", cor: COR_NIVEL.motor },
  { chave: "sem_dados", rotulo: "Sem custo", cor: COR_NIVEL.sem_dados },
  { chave: "parada", rotulo: "Paradas", cor: "#4a5a78" },
];

// ---------- As três vendas ----------

// Direta e indireta são as duas partes da venda pelo anúncio (é a soma delas que
// o Mercado Livre usa no ROAS); a orgânica é a venda dos mesmos produtos sem
// clique em anúncio. Tons de azul e roxo pro que veio do Ads e cinza pro que não
// veio; verde, vermelho e âmbar ficam reservados pra lucro e prejuízo.
const VENDAS = [
  { chave: "direta", rotulo: "Direta", cor: "#4cc9f0", explica: "clicou no anúncio e comprou esse produto" },
  { chave: "indireta", rotulo: "Indireta", cor: "#9b7bea", explica: "clicou no anúncio e comprou outro produto da loja" },
  { chave: "organica", rotulo: "Orgânica", cor: "#64748f", explica: "comprou o produto sem clicar em anúncio" },
] as const;

interface TresVendas {
  direta: number;
  indireta: number;
  organica: number;
}

// Null quando o servidor ainda não manda a separação.
function tresVendasDe(c: { vendaDireta?: number; vendaIndireta?: number; vendaOrganica?: number }): TresVendas | null {
  if (c.vendaDireta === undefined || c.vendaIndireta === undefined || c.vendaOrganica === undefined) return null;
  return { direta: c.vendaDireta, indireta: c.vendaIndireta, organica: c.vendaOrganica };
}

function BarraDasVendas({ vendas, alta }: { vendas: TresVendas; alta?: boolean }) {
  const total = vendas.direta + vendas.indireta + vendas.organica;
  if (total <= 0) return null;
  return (
    <div className={`pbi-distribuicao pbi-vendas-barra ${alta ? "pbi-distribuicao-alta" : ""}`}>
      {VENDAS.filter((t) => vendas[t.chave] > 0).map((t) => (
        <div
          key={t.chave}
          style={{ flexGrow: vendas[t.chave], background: t.cor }}
          title={`${t.rotulo}: ${reais(vendas[t.chave])} (${Math.round((vendas[t.chave] / total) * 100)}%) — ${t.explica}`}
        />
      ))}
    </div>
  );
}

function LegendaDasVendas() {
  return (
    <div className="pbi-vendas-legenda">
      {VENDAS.map((t) => (
        <span key={t.chave} title={t.explica}>
          <i className="pbi-bolinha" style={{ background: t.cor }} /> {t.rotulo}
        </span>
      ))}
    </div>
  );
}

// Os três valores por extenso, cada um com o que significa.
function QuadroDasVendas({ vendas }: { vendas: TresVendas }) {
  const total = vendas.direta + vendas.indireta + vendas.organica;
  return (
    <div className="pbi-vendas-quadro">
      {VENDAS.map((t) => (
        <div key={t.chave}>
          <span><i className="pbi-bolinha" style={{ background: t.cor }} /> {t.rotulo}</span>
          <b>{reais(vendas[t.chave])}</b>
          <span>{total > 0 ? `${Math.round((vendas[t.chave] / total) * 100)}% · ` : ""}{t.explica}</span>
        </div>
      ))}
    </div>
  );
}

// O quadro geral: as três vendas dos produtos anunciados e por qual número se guiar.
export function DeOndeVeioAVenda({ contas }: { contas: { vendaDireta?: number; vendaIndireta?: number; vendaOrganica?: number }[] }) {
  const partes = contas.map(tresVendasDe);
  if (partes.length === 0 || partes.some((p) => p === null)) return null;
  const vendas = (partes as TresVendas[]).reduce(
    (s, p) => ({ direta: s.direta + p.direta, indireta: s.indireta + p.indireta, organica: s.organica + p.organica }),
    { direta: 0, indireta: 0, organica: 0 }
  );
  const total = vendas.direta + vendas.indireta + vendas.organica;
  if (total <= 0) return null;
  return (
    <section className="pbi-card">
      <div className="pbi-card-titulo">De onde veio a venda dos produtos anunciados</div>
      <BarraDasVendas vendas={vendas} alta />
      <QuadroDasVendas vendas={vendas} />
      <div className="pbi-vendas-guia">
        <b>Por qual número se guiar</b>
        <ol>
          <li>
            <b>Pra regular a campanha</b> (ROAS objetivo e orçamento): a venda pelo anúncio, direta + indireta. É a mesma conta que o
            Mercado Livre faz no ROAS, então é nela que o ajuste aparece.
          </li>
          <li>
            <b>Antes de pausar</b>: olhe a orgânica. Campanha no prejuízo só pelo anúncio, mas com muita venda orgânica dos mesmos
            produtos, pode estar segurando essa venda. Aperte o ROAS objetivo em vez de desligar.
          </li>
          <li>
            <b>Pra saber se o negócio dá dinheiro</b>: o lucro com as três vendas juntas, a coluna "Com venda sem anúncio".
          </li>
        </ol>
      </div>
    </section>
  );
}

// Uma frase sobre o que a divisão das vendas diz desta campanha.
function leituraDasVendas(v: TresVendas, lucroSoAnuncio: number | null): string | null {
  const ads = v.direta + v.indireta;
  const total = ads + v.organica;
  if (total <= 0) return null;
  if (ads === 0) return "Nenhuma venda veio do anúncio: tudo que esses produtos venderam foi sem clique nele.";
  if (v.indireta > v.direta) return "O anúncio vende mais os outros produtos da loja do que o próprio produto anunciado.";
  const organica = v.organica / total;
  if (organica >= 0.4) {
    return lucroSoAnuncio !== null && lucroSoAnuncio < 0
      ? "Boa parte da venda desses produtos vem sem anúncio. Antes de pausar, aperte o ROAS objetivo e veja se a venda total cai."
      : "Boa parte da venda desses produtos vem sem anúncio: eles vendem bem mesmo fora do Ads.";
  }
  if (organica <= 0.15) return "Quase toda a venda desses produtos depende do anúncio: aqui o lucro só do anúncio é o que vale.";
  return null;
}

// ---------- O que fazer agora ----------

const ITENS_POR_LISTA = 5;

function ListaDeAcoes({
  titulo,
  sub,
  cor,
  itens,
  vazio,
  onAbrir,
}: {
  titulo: string;
  sub: string;
  cor: string;
  itens: CampanhaControleAds[];
  vazio: string;
  onAbrir: (chave: string) => void;
}) {
  const [todas, setTodas] = useState(false);
  const visiveis = todas ? itens : itens.slice(0, ITENS_POR_LISTA);
  return (
    <section className="pbi-card" style={{ borderTop: `3px solid ${cor}` }}>
      <div>
        <div className="pbi-card-titulo">
          {titulo} <span className="pbi-contagem">{itens.length}</span>
        </div>
        <div className="pbi-muted">{sub}</div>
      </div>
      {itens.length === 0 && <div className="pbi-muted">{vazio}</div>}
      <div className="pbi-acoes">
        {visiveis.map((c) => (
          <button key={chaveDaCampanha(c)} type="button" className="pbi-acao" onClick={() => onAbrir(chaveDaCampanha(c))}>
            <span className="pbi-acao-texto">
              <span className="pbi-acao-titulo" style={{ color: COR_ACAO[c.acao.tipo] }}>
                {c.acao.titulo}
              </span>
              <span className="pbi-acao-nome">
                {c.nome} <span className="pbi-tag">{c.lojaNome}</span>
              </span>
              <span className="pbi-muted">{c.acao.motivo}</span>
            </span>
            {c.lucroAposAds !== null && (
              <b className={`pbi-acao-valor ${c.lucroAposAds < 0 ? "pbi-ruim" : "pbi-bom"}`}>{reais(c.lucroAposAds)}</b>
            )}
          </button>
        ))}
      </div>
      {itens.length > ITENS_POR_LISTA && (
        <button type="button" className="pbi-botao-ghost pbi-mais" onClick={() => setTodas(!todas)}>
          {todas ? "Mostrar menos" : `Ver mais ${itens.length - ITENS_POR_LISTA}`}
        </button>
      )}
    </section>
  );
}

export function OQueFazerAgora({ campanhas, onAbrir }: { campanhas: CampanhaControleAds[]; onAbrir: (chave: string) => void }) {
  const perdendo = campanhas
    .filter((c) => c.acao.tipo === "pausar" || c.acao.tipo === "corrigir")
    .sort((a, b) => (a.lucroAposAds ?? 0) - (b.lucroAposAds ?? 0));
  const crescer = campanhas
    .filter((c) => c.acao.tipo === "crescer")
    .sort((a, b) => (b.lucroAposAds ?? 0) - (a.lucroAposAds ?? 0));
  const perda = perdendo.reduce((s, c) => s + Math.min(0, c.lucroAposAds ?? 0), 0);
  const ganho = crescer.reduce((s, c) => s + (c.lucroAposAds ?? 0), 0);
  return (
    <div className="pbi-grade-2">
      <ListaDeAcoes
        titulo="Onde você está perdendo"
        sub={perda < 0 ? `Essas campanhas deram ${reais(-perda)} de prejuízo no período.` : "Campanhas pra pausar ou corrigir."}
        cor="var(--pbi-vermelho)"
        itens={perdendo}
        vazio="Nenhuma campanha ativa no prejuízo com número suficiente pra decidir."
        onAbrir={onAbrir}
      />
      <ListaDeAcoes
        titulo="Onde dá pra crescer"
        sub={ganho > 0 ? `Essas deram ${reais(ganho)} de lucro depois do Ads e ainda têm espaço.` : "Campanhas com lucro e espaço."}
        cor="var(--pbi-verde)"
        itens={crescer}
        vazio="Nenhuma campanha com folga pra crescer neste período."
        onAbrir={onAbrir}
      />
    </div>
  );
}

// ---------- Pra onde foi o dinheiro ----------

// O resultado em linguagem de caixa: de cada R$ 100 vendidos, quanto ficou em
// custo, quanto foi pro Ads e quanto sobrou.
export function ParaOndeFoi({
  venda,
  gasto,
  lucro,
  campanhas,
}: {
  venda: number;
  gasto: number;
  lucro: number;
  campanhas: CampanhaControleAds[];
}) {
  if (venda <= 0) return null;
  const ads = (gasto / venda) * 100;
  const sobra = (lucro / venda) * 100;
  const custos = 100 - ads - sobra;
  const cem = (v: number) => centavos.format(v);
  // Lucro só da venda que o ML credita aos anúncios. O resto do lucro é de quem
  // comprou sem passar por anúncio.
  const comMargem = campanhas.filter((c) => c.lucroAposAds !== null);
  const dosAnuncios = comMargem.length > 0 ? comMargem.reduce((s, c) => s + (c.lucroAposAds ?? 0), 0) : null;
  const partes = [
    { rotulo: "Produto, taxa, frete e imposto", valor: custos, cor: "#4a5a78" },
    { rotulo: "Ads", valor: ads, cor: "var(--pbi-vermelho)" },
    { rotulo: sobra >= 0 ? "Sobrou" : "Faltou", valor: Math.abs(sobra), cor: sobra >= 0 ? "var(--pbi-verde)" : "var(--pbi-ambar)" },
  ];
  return (
    <section className="pbi-card">
      <div className="pbi-card-titulo">De cada R$ 100 vendidos</div>
      <div className="pbi-distribuicao pbi-distribuicao-alta" aria-hidden="true">
        {partes.map((p) => (
          <div key={p.rotulo} style={{ flexGrow: Math.max(0, p.valor), background: p.cor }} />
        ))}
      </div>
      <div className="pbi-cem">
        {partes.map((p) => (
          <div key={p.rotulo}>
            <span><i className="pbi-bolinha" style={{ background: p.cor }} /> {p.rotulo}</span>
            <b>{cem(p.valor)}</b>
          </div>
        ))}
      </div>
      {dosAnuncios !== null && (
        <p className="pbi-detalhe-motivo">
          {dosAnuncios >= 0 ? (
            <>A venda que veio dos anúncios deixou <b className="pbi-bom">{reais(dosAnuncios)}</b> depois de pagar o Ads. </>
          ) : (
            <>A venda que veio dos anúncios não pagou o Ads: faltaram <b className="pbi-ruim">{reais(-dosAnuncios)}</b>. </>
          )}
          {lucro > 0 && dosAnuncios >= 0 && lucro > dosAnuncios && (
            <>Os outros <b>{reais(lucro - dosAnuncios)}</b> do lucro vieram de quem comprou sem passar por anúncio.</>
          )}
          {lucro > 0 && dosAnuncios < 0 && (
            <>Quem comprou sem passar por anúncio cobriu essa diferença e ainda deixou <b>{reais(lucro)}</b>.</>
          )}
        </p>
      )}
    </section>
  );
}

// Régua do ROAS: o risco do meio é o ponto de empate. Barra que passa dele dá
// lucro; a ponta direita é o dobro do empate (ou mais).
function ReguaDeEmpate({ roas, minimo }: { roas: number | null; minimo: number | null }) {
  if (roas === null || minimo === null) return null;
  const parte = Math.min(roas / minimo, 2) * 50;
  return (
    <div className="pbi-regua" title={`Faz ${vezes(roas)} e empata em ${vezes(minimo)}`}>
      <div style={{ width: `${parte}%`, background: roas >= minimo ? "var(--pbi-verde)" : "var(--pbi-vermelho)" }} />
    </div>
  );
}

// ---------- Dentro da campanha ----------

function DetalheDaCampanha({ campanha, inicio, fim }: { campanha: CampanhaControleAds; inicio: string; fim: string }) {
  const [detalhe, setDetalhe] = useState<DetalheCampanhaControleAds | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [tentativa, setTentativa] = useState(0);
  const [copiado, setCopiado] = useState<string | null>(null);

  useEffect(() => {
    let ativo = true;
    setDetalhe(null);
    setErro(null);
    fetchDetalheCampanhaControleAds(campanha.lojaId, campanha.campanhaId, inicio, fim)
      .then((d) => ativo && setDetalhe(d))
      .catch((err) => ativo && setErro(err instanceof Error ? err.message : "Falha ao abrir a campanha."));
    return () => {
      ativo = false;
    };
  }, [campanha.lojaId, campanha.campanhaId, inicio, fim, tentativa]);

  async function copiar(codigos: string[], marca: string) {
    await navigator.clipboard.writeText(codigos.join("\n"));
    setCopiado(marca);
    setTimeout(() => setCopiado(null), 1500);
  }

  if (erro) {
    return (
      <div className="pbi-erro">
        {erro}{" "}
        <button type="button" className="pbi-botao-ghost" onClick={() => setTentativa((n) => n + 1)}>
          Tentar de novo
        </button>
      </div>
    );
  }
  if (!detalhe) return <div className="pbi-muted">Abrindo a campanha...</div>;

  const semVenda = detalhe.anuncios.filter((a) => a.receita === 0);
  const d = detalhe.disputa;
  const vendas = tresVendasDe(campanha);
  const leitura = vendas ? leituraDasVendas(vendas, campanha.lucroAposAds) : null;
  return (
    <div className="pbi-detalhe">
      <p className="pbi-detalhe-motivo">
        <b style={{ color: COR_ACAO[campanha.acao.tipo] }}>{campanha.acao.titulo}.</b> {campanha.acao.motivo}
      </p>
      {vendas && vendas.direta + vendas.indireta + vendas.organica > 0 && (
        <div className="pbi-vendas-detalhe">
          <div className="pbi-muted">De onde veio a venda dos produtos desta campanha</div>
          <BarraDasVendas vendas={vendas} alta />
          <QuadroDasVendas vendas={vendas} />
          {leitura && <p className="pbi-detalhe-motivo">{leitura}</p>}
        </div>
      )}
      <div className="pbi-detalhe-resumo">
        <div>
          <span>ROAS objetivo</span>
          <b>{vezes(campanha.roasObjetivo)}</b>
        </div>
        <div>
          <span>Empata em</span>
          <b>{vezes(campanha.roasMinimo)}</b>
        </div>
        <div>
          <span>Orçamento por dia</span>
          <b>{campanha.orcamento === null ? "—" : reais(campanha.orcamento)}</b>
        </div>
        <div>
          <span>Cliques</span>
          <b>{campanha.cliques.toLocaleString("pt-BR")}</b>
        </div>

        {d && (
          <>
            <div title="De todas as vezes em que a campanha podia aparecer, em quantas ela apareceu.">
              <span>Aparece em</span>
              <b>{d.aparece}% das buscas</b>
            </div>
            <div title="Deixou de aparecer porque o orçamento do dia acabou.">
              <span>Perde por orçamento</span>
              <b>{d.perdePorOrcamento}%</b>
            </div>
            <div title="Deixou de aparecer porque outro anúncio ganhou a posição. Baixar o ROAS objetivo ou melhorar o anúncio ajuda.">
              <span>Perde pra concorrente</span>
              <b>{d.perdePorPosicao}%</b>
            </div>
            {d.roasDoMercado !== null && (
              <div title="ROAS de referência que o Mercado Livre informa pra campanhas parecidas.">
                <span>ROAS de referência</span>
                <b>{vezes(d.roasDoMercado)}</b>
              </div>
            )}
          </>
        )}
      </div>

      {semVenda.length > 0 && (
        <div className="pbi-detalhe-aviso">
          <span>
            {semVenda.length} {semVenda.length === 1 ? "anúncio gastou" : "anúncios gastaram"}{" "}
            {reais(semVenda.reduce((s, a) => s + a.gasto, 0))} sem vender.
          </span>
          <button type="button" className="pbi-botao-ghost" onClick={() => copiar(semVenda.map((a) => a.itemId), "todos")}>
            {copiado === "todos" ? "Copiado" : "Copiar os códigos"}
          </button>
        </div>
      )}

      <div className="pbi-plano-tabela-wrap">
        <table className="pbi-plano-tabela pbi-tabela-anuncios">
          <thead>
            <tr>
              <th>Anúncio</th>
              <th className="pbi-num">Cliques</th>
              <th className="pbi-num">Vendidos</th>
              <th className="pbi-num">Gasto</th>
              <th className="pbi-num">Venda</th>
              <th className="pbi-num">ROAS</th>
              <th className="pbi-num">Lucro após Ads</th>
            </tr>
          </thead>
          <tbody>
            {detalhe.anuncios.map((a) => (
              <tr key={a.itemId}>
                <td>
                  <div className="pbi-anuncio">
                    {a.thumbnail ? <img src={a.thumbnail} alt="" loading="lazy" /> : <span className="pbi-sem-foto" />}
                    <div>
                      {a.link ? (
                        <a href={a.link} target="_blank" rel="noreferrer">{a.titulo}</a>
                      ) : (
                        <span>{a.titulo}</span>
                      )}
                      <div className="pbi-muted">
                        <button type="button" className="pbi-copiar" title="Copiar o código" onClick={() => copiar([a.itemId], a.itemId)}>
                          {copiado === a.itemId ? "Copiado" : a.itemId}
                        </button>
                        {a.status !== "active" && " · não está mais ativo na campanha"}
                      </div>
                    </div>
                  </div>
                </td>
                <td className="pbi-num">{a.cliques.toLocaleString("pt-BR")}</td>
                <td className="pbi-num">{a.unidades}</td>
                <td className="pbi-num">{reais(a.gasto)}</td>
                <td className="pbi-num">{a.receita === 0 ? "—" : reais(a.receita)}</td>
                <td className="pbi-num">
                  {a.receita === 0 ? "—" : vezes(a.roas)}
                  {a.receita > 0 && (
                    <div className="pbi-muted">
                      {/* Margem perto de zero daria "empata 300x", que não ajuda ninguém. */}
                      {a.roasMinimo === null || a.roasMinimo > 30 ? "sem margem pra Ads" : `empata ${vezes(a.roasMinimo)}`}
                    </div>
                  )}
                </td>
                <td className={`pbi-num ${a.lucroAposAds === null ? "" : a.lucroAposAds < 0 ? "pbi-ruim" : "pbi-bom"}`}>
                  {a.lucroAposAds === null ? "—" : `${a.margemEstimada ? "≈ " : ""}${reais(a.lucroAposAds)}`}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {detalhe.totalAnuncios > detalhe.anuncios.length && (
        <div className="pbi-muted">
          Mostrando os {detalhe.anuncios.length} que mais gastaram, de {detalhe.totalAnuncios}.
        </div>
      )}
    </div>
  );
}

// ---------- Tabela de campanhas ----------

type Coluna = "gasto" | "receita" | "roas" | "lucro" | "lucroTotal";
const valorDaColuna: Record<Coluna, (c: CampanhaControleAds) => number | null> = {
  gasto: (c) => c.gasto,
  receita: (c) => c.receita,
  roas: (c) => c.roas,
  // Sem venda, o lucro é o próprio gasto perdido.
  lucro: (c) => c.lucroAposAds,
  lucroTotal: (c) => c.lucroTotal ?? null,
};

const LINHAS_INICIAIS = 25;

export function TabelaDeCampanhas({
  campanhas,
  inicio,
  fim,
  aberta,
  aberturasDeFora,
  onAbrir,
}: {
  campanhas: CampanhaControleAds[];
  inicio: string;
  fim: string;
  aberta: string | null;
  // Sobe 1 cada vez que outra parte da tela manda abrir uma campanha.
  aberturasDeFora: number;
  onAbrir: (chave: string | null) => void;
}) {
  const [grupo, setGrupo] = useState<Grupo | "todas">("todas");
  const [busca, setBusca] = useState("");
  const [ordem, setOrdem] = useState<{ coluna: Coluna; desc: boolean }>({ coluna: "gasto", desc: true });
  const [todasAsLinhas, setTodasAsLinhas] = useState(false);

  const gastoTotal = campanhas.reduce((s, c) => s + c.gasto, 0);
  const resumo = GRUPOS.map((g) => {
    const doGrupo = campanhas.filter((c) => grupoDe(c) === g.chave);
    return { ...g, quantas: doGrupo.length, gasto: doGrupo.reduce((s, c) => s + c.gasto, 0) };
  }).filter((g) => g.quantas > 0);

  // Aberta pela lista de ações ou pelo mapa: desfaz o filtro que poderia escondê-la.
  useEffect(() => {
    if (aberturasDeFora === 0) return;
    setGrupo("todas");
    setBusca("");
  }, [aberturasDeFora]);

  const filtradas = campanhas
    .filter((c) => (grupo === "todas" || grupoDe(c) === grupo) && combina(c, busca))
    .sort((a, b) => {
      const va = valorDaColuna[ordem.coluna](a);
      const vb = valorDaColuna[ordem.coluna](b);
      if (va === null || vb === null) return va === vb ? 0 : va === null ? 1 : -1;
      return ordem.desc ? vb - va : va - vb;
    });
  const posicaoDaAberta = filtradas.findIndex((c) => chaveDaCampanha(c) === aberta);
  const limite = todasAsLinhas ? filtradas.length : Math.max(LINHAS_INICIAIS, posicaoDaAberta + 1);
  const visiveis = filtradas.slice(0, limite);

  function trocarOrdem(coluna: Coluna) {
    setOrdem((o) => (o.coluna === coluna ? { coluna, desc: !o.desc } : { coluna, desc: coluna !== "lucro" }));
  }
  const cabecalho = (coluna: Coluna, rotulo: string) => (
    <th className="pbi-num" aria-sort={ordem.coluna === coluna ? (ordem.desc ? "descending" : "ascending") : "none"}>
      <button type="button" className="pbi-ordenar" onClick={() => trocarOrdem(coluna)}>
        {rotulo} {ordem.coluna === coluna ? (ordem.desc ? "▼" : "▲") : ""}
      </button>
    </th>
  );

  return (
    <section className="pbi-card" id="pbi-campanhas">
      <div className="pbi-tabela-topo">
        <div>
          <div className="pbi-card-titulo">Todas as campanhas</div>
          <div className="pbi-muted">Clique numa campanha pra ver os anúncios dela.</div>
        </div>
        <input
          type="search"
          className="pbi-busca"
          placeholder="Buscar campanha"
          value={busca}
          onChange={(e) => setBusca(e.target.value)}
        />
      </div>

      {gastoTotal > 0 && (
        <div className="pbi-distribuicao" role="img" aria-label="Como o gasto se divide entre as faixas">
          {resumo.map((g) => (
            <div
              key={g.chave}
              style={{ flexGrow: g.gasto, background: g.cor }}
              title={`${g.rotulo}: ${reais(g.gasto)} (${porcento((g.gasto / gastoTotal) * 100)} do gasto)`}
            />
          ))}
        </div>
      )}
      <div className="pbi-chips">
        <button type="button" className={`pbi-chip ${grupo === "todas" ? "pbi-chip-ativo" : ""}`} onClick={() => setGrupo("todas")}>
          Todas <b>{campanhas.length}</b>
        </button>
        {resumo.map((g) => (
          <button
            key={g.chave}
            type="button"
            className={`pbi-chip ${grupo === g.chave ? "pbi-chip-ativo" : ""}`}
            onClick={() => setGrupo(grupo === g.chave ? "todas" : g.chave)}
          >
            <span className="pbi-bolinha" style={{ background: g.cor }} />
            {g.rotulo} <b>{g.quantas}</b>
            <span className="pbi-muted">
              {reais(g.gasto)} · {gastoTotal > 0 ? Math.round((g.gasto / gastoTotal) * 100) : 0}%
            </span>
          </button>
        ))}
      </div>

      <LegendaDasVendas />
      <div className="pbi-plano-tabela-wrap">
        <table className="pbi-plano-tabela pbi-tabela-campanhas">
          <thead>
            <tr>
              <th>Campanha</th>
              <th>O que fazer</th>
              {cabecalho("gasto", "Gasto")}
              {cabecalho("receita", "Venda dos anúncios")}
              {cabecalho("roas", "ROAS")}
              {cabecalho("lucro", "Lucro só do anúncio")}
              {cabecalho("lucroTotal", "Com venda sem anúncio")}
            </tr>
          </thead>
          <tbody>
            {visiveis.length === 0 && (
              <tr>
                <td colSpan={7} className="pbi-muted">Nenhuma campanha com esse filtro.</td>
              </tr>
            )}
            {visiveis.map((c) => {
              const chave = chaveDaCampanha(c);
              const estaAberta = aberta === chave;
              // Campanha que quase não gastava antes daria "▲ 9.000%", que não diz nada.
              const mudou = c.anterior && c.anterior.gasto >= 50 ? ((c.gasto - c.anterior.gasto) / c.anterior.gasto) * 100 : null;
              return (
                <Fragment key={chave}>
                  <tr
                    id={`campanha-${chave}`}
                    className={`pbi-linha-campanha ${estaAberta ? "pbi-linha-aberta" : ""}`}
                    onClick={() => onAbrir(estaAberta ? null : chave)}
                  >
                    <td style={{ boxShadow: `inset 3px 0 0 ${GRUPOS.find((g) => g.chave === grupoDe(c))?.cor}` }}>
                      <button type="button" className="pbi-nome-campanha" aria-expanded={estaAberta}>
                        {estaAberta ? "▾" : "▸"} {c.nome}
                      </button>
                      <div className="pbi-muted">{c.lojaNome}</div>
                    </td>
                    <td className="pbi-celula-acao" title={c.acao.motivo}>
                      <b style={{ color: COR_ACAO[c.acao.tipo] }}>{c.acao.titulo}</b>
                    </td>
                    <td className="pbi-num">
                      {reais(c.gasto)}
                      {mudou !== null && (
                        <div className="pbi-muted" title="Contra o período anterior">
                          {mudou >= 0 ? "▲" : "▼"} {Math.abs(mudou).toFixed(0)}%
                        </div>
                      )}
                    </td>
                    <td className="pbi-num">
                      {c.receita === 0 ? "—" : reais(c.receita)}
                      {!!c.pedidos && <div className="pbi-muted">{c.pedidos} {c.pedidos === 1 ? "venda" : "vendas"}</div>}
                      {tresVendasDe(c) && <BarraDasVendas vendas={tresVendasDe(c)!} />}
                      {(c.vendaOrganica ?? 0) > 0 && <div className="pbi-muted">+ {reais(c.vendaOrganica ?? 0)} orgânica</div>}
                    </td>
                    <td className="pbi-num">
                      {c.receita === 0 ? "—" : vezes(c.roas)}
                      <ReguaDeEmpate roas={c.roas} minimo={c.roasMinimo} />
                      <div className="pbi-muted">empata {vezes(c.roasMinimo)}</div>
                    </td>
                    <td className={`pbi-num ${c.lucroAposAds === null ? "" : c.lucroAposAds < 0 ? "pbi-ruim" : "pbi-bom"}`}>
                      <b title={c.margemEstimada ? "Estimado: parte das vendas usa a margem média da loja." : undefined}>
                        {c.lucroAposAds === null ? "—" : `${c.margemEstimada ? "≈ " : ""}${reais(c.lucroAposAds)}`}
                      </b>
                      {c.margemPosAds !== null && <div className="pbi-muted">{porcento(c.margemPosAds)}</div>}
                    </td>
                    <td
                      className={`pbi-num ${c.lucroTotal == null ? "" : c.lucroTotal < 0 ? "pbi-ruim" : "pbi-bom"}`}
                      title="O lucro da campanha contando tudo que os produtos dela venderam no período, veio ou não do anúncio. Serve pra conferir antes de pausar."
                    >
                      {c.lucroTotal == null ? "—" : reais(c.lucroTotal)}
                      {c.parteDoAnuncio != null && (c.vendaTotal ?? 0) > 0 && (
                        <div className="pbi-muted">{c.parteDoAnuncio}% veio do anúncio</div>
                      )}
                    </td>
                  </tr>
                  {estaAberta && (
                    <tr className="pbi-linha-detalhe">
                      <td colSpan={7}>
                        <DetalheDaCampanha campanha={c} inicio={inicio} fim={fim} />
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
      {filtradas.length > limite && (
        <button type="button" className="pbi-botao-ghost pbi-mais" onClick={() => setTodasAsLinhas(true)}>
          Mostrar as {filtradas.length} campanhas
        </button>
      )}
    </section>
  );
}

function combina(c: CampanhaControleAds, busca: string): boolean {
  const termo = busca.trim().toLowerCase();
  return termo === "" || c.nome.toLowerCase().includes(termo);
}
