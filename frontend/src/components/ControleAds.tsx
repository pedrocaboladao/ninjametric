import { useEffect, useMemo, useRef, useState } from "react";
import type {
  ContaControleAds,
  DiaControleAds,
  IndicadoresControleAds,
  LinhaAcaoCampanha,
  MetaControleAds,
  NivelControleAds,
  PainelControleAds,
  PlanoDeAcaoControleAds,
  StatusPlanoControleAds,
} from "../types/controleAds";
import {
  fetchPainelControleAds,
  salvarMetaControleAds,
  gerarPlanoDeAcaoControleAds,
  fetchStatusPlanoControleAds,
} from "../api/controleAds";
import { Dispersao, LinhaDiaria, MiniArea, Velocimetro, COR_NIVEL, type PontoDispersao } from "./ControleAdsGraficos";
import { DeOndeVeioAVenda, OQueFazerAgora, ParaOndeFoi, TabelaDeCampanhas, chaveDaCampanha } from "./ControleAdsCampanhas";
import "./ControleAds.css";

const INTERVALO_ATUALIZACAO_MS = 5 * 60 * 1000;
const MARGEM_MIN = -20;
const MARGEM_MAX = 40;

const ROTULOS: Record<NivelControleAds, string> = {
  motor: "MOTOR",
  atencao: "ATENÇÃO",
  sangria: "SANGRIA",
  sem_dados: "SEM DADOS",
};

const moedaCompacta = new Intl.NumberFormat("pt-BR", { notation: "compact", style: "currency", currency: "BRL" });
const moeda = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });

function formatarData(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function hojeISO(): string {
  return formatarData(new Date());
}

// O Mercado Livre só devolve número de Ads dos últimos 90 dias.
const DIAS_MAXIMOS = 90;

function diasAtrasISO(n: number): string {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return formatarData(d);
}

// Períodos prontos. Fora "Hoje", todos terminam ontem: o gasto do dia aparece na
// hora e a venda do anúncio demora a ser creditada, então o dia de hoje sempre
// puxa o resultado pra baixo.
const PERIODOS = [
  { rotulo: "7 dias", inicio: () => diasAtrasISO(7), fim: () => diasAtrasISO(1) },
  { rotulo: "15 dias", inicio: () => diasAtrasISO(15), fim: () => diasAtrasISO(1) },
  { rotulo: "30 dias", inicio: () => diasAtrasISO(30), fim: () => diasAtrasISO(1) },
  { rotulo: "Ontem", inicio: () => diasAtrasISO(1), fim: () => diasAtrasISO(1) },
  { rotulo: "Hoje", inicio: hojeISO, fim: hojeISO },
];

const numero1 = (n: number) => n.toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const dataBR = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;
const formatarRoas = (r: number | null) => (r === null ? "—" : `${numero1(r)}x`);
const formatarMoeda = (v: number | null) => (v === null ? "—" : moeda.format(v));

interface Delta {
  texto: string;
  classe: string;
}

// Variação contra o período anterior. `subirEhBom` null = só informa, sem cor:
// gastar mais em Ads não é bom nem ruim por si só.
function variacao(atual: number, anterior: number | null, subirEhBom: boolean | null): Delta | null {
  if (anterior === null || anterior <= 0) return null;
  const pct = ((atual - anterior) / anterior) * 100;
  const classe = subirEhBom === null ? "pbi-muted" : pct > 0 === subirEhBom ? "pbi-bom" : "pbi-ruim";
  return { texto: `${pct > 0 ? "▲" : "▼"} ${numero1(Math.abs(pct))}%`, classe };
}

// Margem se compara em pontos: de 2% pra 4% são 2 pontos a mais, não "100%".
function variacaoEmPontos(atual: number | null, anterior: number | null): Delta | null {
  if (atual === null || anterior === null) return null;
  const pontos = atual - anterior;
  if (Math.abs(pontos) < 0.05) return { texto: "igual ao período anterior", classe: "pbi-muted" };
  return {
    texto: `${pontos > 0 ? "▲" : "▼"} ${numero1(Math.abs(pontos))} ${Math.abs(pontos) < 2 ? "ponto" : "pontos"}`,
    classe: pontos > 0 ? "pbi-bom" : "pbi-ruim",
  };
}

function KpiTile({
  titulo,
  valor,
  sub,
  delta,
  serie,
  cor,
  corValor,
}: {
  titulo: string;
  valor: string;
  sub: string;
  delta?: Delta | null;
  serie?: number[];
  cor: string;
  corValor?: string;
}) {
  return (
    <div className={`pbi-kpi ${serie && serie.length > 1 ? "pbi-kpi-grafico" : ""}`} style={{ borderTopColor: cor }}>
      <div className="pbi-kpi-titulo">{titulo}</div>
      <div className="pbi-kpi-valor" style={corValor ? { color: corValor } : undefined}>{valor}</div>
      <div className="pbi-kpi-sub">
        {sub}
        {delta && <span className={`pbi-delta ${delta.classe}`}>{delta.texto}</span>}
      </div>
      {serie && <MiniArea valores={serie} cor={cor} />}
    </div>
  );
}

function LojaTile({
  conta,
  metaPadrao,
  onMetaSalva,
}: {
  conta: ContaControleAds;
  metaPadrao: MetaControleAds;
  onMetaSalva: () => void;
}) {
  const [editando, setEditando] = useState(false);
  const [motor, setMotor] = useState(String(conta.meta.motorMinimo));
  const [atencao, setAtencao] = useState(String(conta.meta.atencaoMinimo));
  const [erroMeta, setErroMeta] = useState<string | null>(null);
  const [salvando, setSalvando] = useState(false);

  async function salvar() {
    setErroMeta(null);
    setSalvando(true);
    try {
      await salvarMetaControleAds(conta.lojaId, { motorMinimo: Number(motor), atencaoMinimo: Number(atencao) });
      setEditando(false);
      onMetaSalva();
    } catch (err) {
      setErroMeta(err instanceof Error ? err.message : "Falha ao salvar a meta.");
    } finally {
      setSalvando(false);
    }
  }

  function cancelar() {
    setMotor(String(conta.meta.motorMinimo));
    setAtencao(String(conta.meta.atencaoMinimo));
    setErroMeta(null);
    setEditando(false);
  }

  const comp = variacaoEmPontos(conta.margemPosAds, conta.anterior.margemPosAds);

  return (
    <div className="pbi-loja" style={{ borderTopColor: COR_NIVEL[conta.nivel] }}>
      <div className="pbi-loja-topo">
        <span className="pbi-loja-nome">{conta.lojaNome}</span>
        <span className="pbi-pill" style={{ background: COR_NIVEL[conta.nivel] }}>{ROTULOS[conta.nivel]}</span>
      </div>
      <Velocimetro valor={conta.margemPosAds} min={MARGEM_MIN} max={MARGEM_MAX} atencao={conta.meta.atencaoMinimo} motor={conta.meta.motorMinimo} />
      <div className={`pbi-loja-comp ${comp?.classe ?? "pbi-muted"}`}>
        {conta.coberturaCusto < 100 && conta.margemPosAds !== null ? "≈ " : ""}margem depois do Ads{comp ? ` · ${comp.texto}` : ""}
      </div>
      <div className="pbi-loja-metricas">
        <div>
          <span>Lucro após Ads</span>
          <b className={conta.lucroAposAds === null ? "" : conta.lucroAposAds >= 0 ? "pbi-bom" : "pbi-ruim"}>{formatarMoeda(conta.lucroAposAds)}</b>
        </div>
        <div><span>Gasto</span><b>{moeda.format(conta.gasto)}</b></div>
        <div>
          <span>ROAS</span>
          <b className={conta.roas !== null && conta.roasEquilibrio !== null && conta.roas < conta.roasEquilibrio ? "pbi-ruim" : ""}>{formatarRoas(conta.roas)}</b>
        </div>
        <div><span>Empata em</span><b>{formatarRoas(conta.roasEquilibrio)}</b></div>
      </div>
      {conta.gastoSemVenda > 0 && (
        <div className="pbi-muted">{moeda.format(conta.gastoSemVenda)} em anúncio que não vendeu nada</div>
      )}

      {!editando ? (
        <div className="pbi-loja-rodape">
          <span>Motor ≥ {conta.meta.motorMinimo}% · Atenção ≥ {conta.meta.atencaoMinimo}%{conta.metaPadrao ? " (padrão)" : ""}</span>
          <button className="pbi-botao-ghost" onClick={() => setEditando(true)}>Editar meta</button>
        </div>
      ) : (
        <div className="pbi-meta-editor">
          <label>Margem mínima motor (%)
            <input type="number" step="0.5" value={motor} onChange={(e) => setMotor(e.target.value)} />
          </label>
          <label>Margem mínima atenção (%)
            <input type="number" step="0.5" value={atencao} onChange={(e) => setAtencao(e.target.value)} />
          </label>
          <div className="pbi-meta-botoes">
            <button className="pbi-botao" onClick={salvar} disabled={salvando}>{salvando ? "Salvando..." : "Salvar"}</button>
            <button className="pbi-botao-ghost" onClick={cancelar} disabled={salvando}>Cancelar</button>
          </div>
          {erroMeta && <div className="pbi-erro">{erroMeta}</div>}
          <span className="pbi-muted">Padrão: motor ≥ {metaPadrao.motorMinimo}% · atenção ≥ {metaPadrao.atencaoMinimo}%</span>
        </div>
      )}
    </div>
  );
}

// Uma fase do plano (Cortar/Escalar/Preço e margem) — tabela por campanha,
// igual ao plano operacional de referência: ROAS atual x ROAS mínimo e uma
// ação com número exato, nunca "revisar" sozinho.
function TabelaAcao({
  titulo,
  subtitulo,
  cor,
  linhas,
  colunaResultado,
}: {
  titulo: string;
  subtitulo: string;
  cor: "vermelho" | "verde" | "ambar";
  linhas: LinhaAcaoCampanha[];
  colunaResultado: boolean;
}) {
  if (linhas.length === 0) return null;
  return (
    <div className="pbi-plano-secao">
      <div className={`pbi-plano-secao-titulo pbi-plano-secao-${cor}`}>
        <span>{titulo}</span>
        <span className="pbi-plano-secao-sub">{subtitulo}</span>
      </div>
      <div className="pbi-plano-tabela-wrap">
        <table className="pbi-plano-tabela">
          <thead>
            <tr>
              <th>Campanha</th>
              <th>Loja</th>
              <th>ROAS</th>
              <th>ROAS mín.</th>
              <th>{colunaResultado ? "Resultado" : "Gasto"}</th>
              <th>Ação</th>
            </tr>
          </thead>
          <tbody>
            {linhas.map((l, i) => (
              <tr key={`${l.campanha}-${i}`}>
                <td>{l.campanha}</td>
                <td><span className="pbi-tag">{l.loja}</span></td>
                <td>{l.roas === null ? "sem venda" : `${l.roas.toFixed(2)}x`}</td>
                <td>{l.roasMinimo === null ? "—" : `${l.roasMinimo.toFixed(2)}x`}</td>
                {colunaResultado ? (
                  <td className={l.resultado !== null && l.resultado < 0 ? "pbi-ruim" : "pbi-bom"}>
                    {l.resultado === null ? "—" : moeda.format(l.resultado)}
                  </td>
                ) : (
                  <td>{l.gasto === null ? "—" : moedaCompacta.format(l.gasto)}</td>
                )}
                <td className="pbi-plano-acao-celula">{l.acao}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// "Diretor de Ads", só que no formato de plano operacional que o dono já usa
// fora do painel: tabela por campanha, ação com número exato — gerado a
// partir dos MESMOS números que a tela já calculou (nenhuma busca nova no
// Mercado Livre). Sempre sob demanda — tem custo real de IA por chamada,
// nunca dispara sozinho nem no auto-refresh.
function PlanoDeAcao({
  inicio,
  fim,
  lojaFiltro,
  lojaNome,
}: {
  inicio: string;
  fim: string;
  lojaFiltro: "todas" | number;
  lojaNome: string | null;
}) {
  const [plano, setPlano] = useState<PlanoDeAcaoControleAds | null>(null);
  const [gerando, setGerando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [status, setStatus] = useState<StatusPlanoControleAds | null>(null);

  // Só o dono pode gerar o plano de ação. Todo o resto nem vê esta seção.
  useEffect(() => {
    fetchStatusPlanoControleAds().then(setStatus).catch(() => setStatus(null));
  }, []);

  // Período ou loja mudou: o plano antigo não vale mais pros números novos.
  useEffect(() => {
    setPlano(null);
    setErro(null);
  }, [inicio, fim, lojaFiltro]);

  if (!status?.permitido) return null;

  async function gerar() {
    setGerando(true);
    setErro(null);
    try {
      setPlano(await gerarPlanoDeAcaoControleAds(inicio, fim, lojaFiltro === "todas" ? undefined : lojaFiltro));
    } catch (err) {
      setErro(err instanceof Error ? err.message : "Falha ao gerar o plano de ação.");
    } finally {
      setGerando(false);
    }
  }

  return (
    <section className="pbi-card">
      <div className="pbi-plano-topo">
        <div>
          <div className="pbi-card-titulo">Plano de ação</div>
          <div className="pbi-muted">
            Plano operacional por campanha, com ação quantificada — gerado por IA, sob demanda.{" "}
            {lojaNome ? `Só da ${lojaNome}.` : "Das suas lojas."}
          </div>
        </div>
        <button type="button" className="pbi-botao" onClick={gerar} disabled={gerando}>
          {gerando ? "Gerando..." : plano ? "Gerar de novo" : "Gerar plano de ação"}
        </button>
      </div>
      {erro && <div className="pbi-erro">{erro}</div>}
      {plano && (
        <div className="pbi-plano">
          {plano.pensamento && (
            <details className="pbi-plano-pensamento">
              <summary>🧠 Pensando…</summary>
              <p>{plano.pensamento}</p>
            </details>
          )}
          {plano.resumo && <p className="pbi-plano-resumo">{plano.resumo}</p>}

          <TabelaAcao
            titulo="CORTAR E PAUSAR"
            subtitulo="ROAS abaixo do que a campanha precisa pra empatar"
            cor="vermelho"
            linhas={plano.cortar}
            colunaResultado={false}
          />
          <TabelaAcao
            titulo="ESCALAR"
            subtitulo="ROAS acima do mínimo — comprar mais volume onde há folga"
            cor="verde"
            linhas={plano.escalar}
            colunaResultado={false}
          />
          <TabelaAcao
            titulo="PREÇO E MARGEM"
            subtitulo="O produto já dá prejuízo antes do Ads"
            cor="ambar"
            linhas={plano.margem}
            colunaResultado
          />

          {plano.governanca.length > 0 && (
            <div className="pbi-plano-secao">
              <div className="pbi-plano-secao-titulo pbi-plano-secao-roxo">
                <span>CADASTRAR CUSTO</span>
                <span className="pbi-plano-secao-sub">Sem custo, o ROAS mínimo dessas vendas é desconhecido</span>
              </div>
              {plano.governanca.map((g) => (
                <div key={g.loja} className="pbi-plano-governanca-linha">
                  <b>{g.loja}</b>: {g.vendasSemCusto} venda{g.vendasSemCusto > 1 ? "s" : ""} sem custo — {g.skus.join(", ")}
                </div>
              ))}
            </div>
          )}

          {plano.regraDaSemana && <div className="pbi-plano-regra">REGRA DA SEMANA: {plano.regraDaSemana}</div>}
        </div>
      )}
    </section>
  );
}

export function ControleAds() {
  const [dataInicio, setDataInicio] = useState(PERIODOS[0].inicio);
  const [dataFim, setDataFim] = useState(PERIODOS[0].fim);
  const [lojaFiltro, setLojaFiltro] = useState<"todas" | number>("todas");
  const [recarregar, setRecarregar] = useState(0);
  const [dados, setDados] = useState<PainelControleAds | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [carregando, setCarregando] = useState(true);
  const [ultimaAtualizacao, setUltimaAtualizacao] = useState<Date | null>(null);
  const [campanhaAberta, setCampanhaAberta] = useState<string | null>(null);
  const [aberturas, setAberturas] = useState(0);
  const forcarAtualizacao = useRef(false);

  // Atualização automática a cada 5 min, só com a aba visível. Não ignora o cache
  // do servidor (isso é só do botão Atualizar), senão toda atualização seria tão
  // lenta quanto a primeira.
  useEffect(() => {
    const id = setInterval(() => {
      if (document.visibilityState !== "visible") return;
      setRecarregar((n) => n + 1);
    }, INTERVALO_ATUALIZACAO_MS);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    if (!dataInicio || !dataFim) return;
    if (dataInicio > dataFim) {
      setErro("A data inicial é maior que a final.");
      return;
    }
    let ativo = true;
    const atualizar = forcarAtualizacao.current;
    forcarAtualizacao.current = false;
    setErro(null);
    setCarregando(true);
    fetchPainelControleAds(dataInicio, dataFim, atualizar)
      .then((d) => {
        if (ativo) {
          setDados(d);
          setUltimaAtualizacao(new Date());
        }
      })
      .catch((err) => {
        if (ativo) setErro(err instanceof Error ? err.message : "Falha ao carregar o controle de Ads.");
      })
      .finally(() => {
        if (ativo) setCarregando(false);
      });
    return () => {
      ativo = false;
    };
  }, [dataInicio, dataFim, recarregar]);

  function atualizarAgora() {
    forcarAtualizacao.current = true;
    setRecarregar((n) => n + 1);
  }

  function trocarPeriodo(inicio: string, fim: string) {
    setDataInicio(inicio);
    setDataFim(fim);
  }

  function abrirCampanha(chave: string) {
    setCampanhaAberta(chave);
    setAberturas((n) => n + 1);
    // Espera a linha existir (o filtro da tabela pode ter sido desfeito agora).
    setTimeout(() => document.getElementById(`campanha-${chave}`)?.scrollIntoView({ behavior: "smooth", block: "start" }), 80);
  }

  const contas = useMemo(
    () => (dados?.contas ?? []).filter((c) => lojaFiltro === "todas" || c.lojaId === lojaFiltro),
    [dados, lojaFiltro]
  );
  const campanhas = useMemo(
    () => (dados?.campanhas ?? []).filter((c) => lojaFiltro === "todas" || c.lojaId === lojaFiltro),
    [dados, lojaFiltro]
  );
  const lojas = useMemo(
    () =>
      [
        ...(dados?.contas ?? []).map((c) => ({ id: c.lojaId, nome: c.lojaNome })),
        ...(dados?.lojasSemLeitura ?? []).map((l) => ({ id: l.lojaId, nome: l.lojaNome })),
      ].sort((a, b) => a.nome.localeCompare(b.nome)),
    [dados]
  );

  // Série diária somada entre as lojas visíveis (ou de uma loja só).
  const diario = useMemo<DiaControleAds[]>(() => {
    const mapa = new Map<string, DiaControleAds>();
    for (const c of contas) {
      for (const d of c.diario) {
        const atual = mapa.get(d.data) ?? { data: d.data, gasto: 0, receitaAds: 0, faturamento: 0 };
        atual.gasto += d.gasto;
        atual.receitaAds += d.receitaAds;
        atual.faturamento += d.faturamento;
        mapa.set(d.data, atual);
      }
    }
    return [...mapa.values()].sort((a, b) => (a.data < b.data ? -1 : 1));
  }, [contas]);

  const somar = (valor: (c: ContaControleAds) => number) => contas.reduce((s, c) => s + valor(c), 0);
  // Só compara quando todas as lojas têm o período anterior: senão a soma de
  // antes sairia menor e pareceria que tudo subiu.
  const temAnterior = contas.length > 0 && contas.every((c) => c.anterior.gasto > 0 || c.anterior.faturamento > 0);
  const somarAnterior = (valor: (a: IndicadoresControleAds) => number) =>
    temAnterior ? contas.reduce((s, c) => s + valor(c.anterior), 0) : null;

  const gasto = somar((c) => c.gasto);
  const venda = somar((c) => c.faturamento);
  const vendaAds = somar((c) => c.receitaAtribuida);
  const semVenda = somar((c) => c.gastoSemVenda);
  const lucro = contas.length > 0 && contas.every((c) => c.lucroAposAds !== null) ? somar((c) => c.lucroAposAds ?? 0) : null;
  const margem = lucro !== null && venda > 0 ? (lucro / venda) * 100 : null;
  const roas = gasto > 0 ? vendaAds / gasto : null;
  const roasMinimo = lucro !== null && lucro + gasto > 0 ? venda / (lucro + gasto) : null;

  const gastoAntes = somarAnterior((a) => a.gasto);
  const vendaAntes = somarAnterior((a) => a.faturamento);
  const vendaAdsAntes = somarAnterior((a) => a.receitaAtribuida);
  const lucroAntes = temAnterior && contas.every((c) => c.anterior.lucroAposAds !== null) ? somarAnterior((a) => a.lucroAposAds ?? 0) : null;
  const margemAntes = lucroAntes !== null && vendaAntes ? (lucroAntes / vendaAntes) * 100 : null;
  const roasAntes = gastoAntes && vendaAdsAntes !== null ? vendaAdsAntes / gastoAntes : null;

  const semCusto = contas.filter((c) => c.vendasSemCusto > 0);
  const vendasSemCusto = semCusto.reduce((s, c) => s + c.vendasSemCusto, 0);
  const parteSemCusto = venda > 0 ? contas.reduce((s, c) => s + c.faturamento * (1 - c.coberturaCusto / 100), 0) / venda : 0;

  const pontosDispersao: PontoDispersao[] = campanhas
    .filter((c) => c.acao.tipo !== "parada" && c.roas !== null && c.margemPosAds !== null)
    .map((c) => ({
      chave: chaveDaCampanha(c),
      titulo: `${c.nome} (${c.lojaNome})`,
      x: c.roas as number,
      y: c.margemPosAds as number,
      gasto: c.gasto,
      nivel: c.nivel,
    }));

  const corDoResultado = lucro === null ? "var(--pbi-muted)" : lucro < 0 ? COR_NIVEL.sangria : COR_NIVEL.motor;

  return (
    <div className="pbi">
      <div className="pbi-topo">
        <div>
          <h1>Controle de Ads</h1>
          <span className="pbi-muted">
            {carregando
              ? "Buscando os números..."
              : ultimaAtualizacao &&
                `Atualizado às ${ultimaAtualizacao.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}`}
          </span>
        </div>
        <div className="pbi-filtros">
          <div className="pbi-segmentos" role="group" aria-label="Período">
            {PERIODOS.map((p) => {
              const ativo = p.inicio() === dataInicio && p.fim() === dataFim;
              return (
                <button key={p.rotulo} type="button" aria-pressed={ativo} className={ativo ? "pbi-segmento-ativo" : ""} onClick={() => trocarPeriodo(p.inicio(), p.fim())}>
                  {p.rotulo}
                </button>
              );
            })}
          </div>
          <input type="date" aria-label="Data inicial" value={dataInicio} min={diasAtrasISO(DIAS_MAXIMOS - 1)} max={dataFim} onChange={(e) => setDataInicio(e.target.value)} />
          <span>até</span>
          <input type="date" aria-label="Data final" value={dataFim} min={dataInicio} max={hojeISO()} onChange={(e) => setDataFim(e.target.value)} />
          <select aria-label="Loja" value={lojaFiltro} onChange={(e) => setLojaFiltro(e.target.value === "todas" ? "todas" : Number(e.target.value))}>
            <option value="todas">Todas as lojas</option>
            {lojas.map((l) => (
              <option key={l.id} value={l.id}>{l.nome}</option>
            ))}
          </select>
          <button type="button" className="pbi-botao" onClick={atualizarAgora} disabled={carregando} title="Buscar de novo no Mercado Livre agora">
            Atualizar
          </button>
        </div>
      </div>

      {erro && (
        <div className="pbi-erro">
          {erro}{" "}
          <button type="button" className="pbi-botao-ghost" onClick={() => setRecarregar((n) => n + 1)}>Tentar de novo</button>
        </div>
      )}
      {!dados && !erro && <div className="pbi-vazio">Buscando os números das suas lojas...</div>}

      {dados && (
        <div className={`pbi-conteudo ${carregando ? "pbi-carregando" : ""}`}>
          {dados.lojasSemLeitura.map((l) => (
            <div key={l.lojaId} className="pbi-erro">
              <b>{l.lojaNome}</b> ficou de fora dos números abaixo: {l.motivo}. A tela tenta de novo sozinha.
            </div>
          ))}
          {dados.emAndamento && (
            <div className="pbi-aviso">
              O período inclui hoje, que ainda não fechou. O gasto aparece na hora e a venda do anúncio demora a ser creditada, então o resultado parece pior do que é.
            </div>
          )}
          {vendasSemCusto > 0 && (
            <details className="pbi-aviso">
              <summary>
                {vendasSemCusto} {vendasSemCusto === 1 ? "venda" : "vendas"} sem custo na Tabela de Preços ({numero1(parteSemCusto * 100)}% do faturamento). A margem {vendasSemCusto === 1 ? "dela" : "delas"} foi estimada pela média da loja.
              </summary>
              {semCusto.map((c) => (
                <div key={c.lojaId}><b>{c.lojaNome}:</b> {c.skusSemCusto.join(", ")}</div>
              ))}
            </details>
          )}

          <div className="pbi-kpis">
            <KpiTile
              titulo="Lucro após Ads"
              valor={lucro === null ? "—" : moedaCompacta.format(lucro)}
              sub={margem === null ? "falta custo cadastrado" : `${numero1(margem)}% da venda`}
              delta={variacaoEmPontos(margem, margemAntes)}
              cor={corDoResultado}
              corValor={corDoResultado}
            />
            <KpiTile
              titulo="Gasto com Ads"
              valor={moedaCompacta.format(gasto)}
              sub={venda > 0 ? `${numero1((gasto / venda) * 100)}% da venda` : "no período"}
              delta={variacao(gasto, gastoAntes, null)}
              serie={diario.map((d) => d.gasto)}
              cor={COR_NIVEL.sangria}
            />
            <KpiTile
              titulo="ROAS"
              valor={formatarRoas(roas)}
              sub={`empata em ${formatarRoas(roasMinimo)}`}
              delta={roas === null ? null : variacao(roas, roasAntes, true)}
              cor="var(--pbi-azul)"
              corValor={roas !== null && roasMinimo !== null && roas < roasMinimo ? COR_NIVEL.sangria : undefined}
            />
            <KpiTile
              titulo="Venda dos anúncios"
              valor={moedaCompacta.format(vendaAds)}
              sub={venda > 0 ? `${numero1((vendaAds / venda) * 100)}% da venda` : "—"}
              delta={variacao(vendaAds, vendaAdsAntes, true)}
              serie={diario.map((d) => d.receitaAds)}
              cor="var(--pbi-azul)"
            />
            <KpiTile
              titulo="Venda total"
              valor={moedaCompacta.format(venda)}
              sub="com e sem anúncio"
              delta={variacao(venda, vendaAntes, true)}
              serie={diario.map((d) => d.faturamento)}
              cor={COR_NIVEL.motor}
            />
            <KpiTile
              titulo="Gasto sem venda"
              valor={moedaCompacta.format(semVenda)}
              sub={gasto > 0 ? `${numero1((semVenda / gasto) * 100)}% do gasto` : "—"}
              cor={COR_NIVEL.atencao}
            />
          </div>

          {lucro !== null && <ParaOndeFoi venda={venda} gasto={gasto} lucro={lucro} campanhas={campanhas} />}

          <DeOndeVeioAVenda contas={contas} />

          <OQueFazerAgora key={lojaFiltro} campanhas={campanhas} onAbrir={abrirCampanha} />

          <section className="pbi-card">
            <div className="pbi-card-titulo">Resultado por loja</div>
            <div className="pbi-lojas">
              {contas.map((conta) => (
                <LojaTile
                  key={conta.lojaId}
                  conta={conta}
                  metaPadrao={dados.metaPadrao}
                  onMetaSalva={() => setRecarregar((n) => n + 1)}
                />
              ))}
            </div>
          </section>

          <TabelaDeCampanhas
            campanhas={campanhas}
            inicio={dados.inicio}
            fim={dados.fim}
            aberta={campanhaAberta}
            aberturasDeFora={aberturas}
            onAbrir={setCampanhaAberta}
          />

          <div className="pbi-grade-2">
            <section className="pbi-card">
              <div className="pbi-card-titulo">Dia a dia</div>
              <div className="pbi-legenda">
                <span><i style={{ background: "var(--pbi-verde)" }} /> Venda total</span>
                <span><i style={{ background: "var(--pbi-azul)" }} /> Venda dos anúncios</span>
                <span><i style={{ background: "var(--pbi-vermelho)" }} /> Gasto com Ads</span>
              </div>
              <LinhaDiaria diario={diario} />
            </section>
            <section className="pbi-card">
              <div className="pbi-card-titulo">Mapa das campanhas</div>
              <div className="pbi-muted">Bolha maior = mais gasto. Acima da linha de 0% dá lucro depois do Ads. Clique pra abrir.</div>
              <Dispersao pontos={pontosDispersao} onAbrir={abrirCampanha} />
            </section>
          </div>

          <PlanoDeAcao
            inicio={dados.inicio}
            fim={dados.fim}
            lojaFiltro={lojaFiltro}
            lojaNome={lojaFiltro === "todas" ? null : (lojas.find((l) => l.id === lojaFiltro)?.nome ?? null)}
          />

          <div className="pbi-rodape">
            Lucro após Ads = margem de contribuição (venda menos custo, taxa, frete e imposto) menos o gasto com Ads. Nas campanhas, a conta usa só a venda que o Mercado Livre credita ao anúncio.
            {temAnterior && ` As setas comparam com ${dataBR(dados.anterior.inicio)} a ${dataBR(dados.anterior.fim)}.`}
          </div>
        </div>
      )}
    </div>
  );
}
