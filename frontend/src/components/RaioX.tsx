import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  fetchRaioX,
  pedirRetrato,
  type AcaoDoRaioX,
  type DestinoDoRaioX,
  type LojaNoRaioX,
  type ReputacaoDoRaioX,
  type RetratoDaLoja,
} from "../api/raioX";
import "./Repricing.css";
import "./RaioX.css";

// Raio-x das lojas: um retrato por loja, montado em segundo plano, com onde ela
// está perdendo e o que atacar primeiro. Só leitura: cada item manda pra tela
// que resolve. Por enquanto só as 4 lojas do dono, e só ele vê.

const moeda = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
const inteiro = new Intl.NumberFormat("pt-BR");
const reais = (v: number) => moeda.format(v);
const reaisSemCentavos = (v: number) => moeda.format(Math.round(v)).replace(/,00$/, "");
const porcento = (v: number, casas = 1) => `${(v * 100).toFixed(casas).replace(".", ",")}%`;

const COR_DA_REPUTACAO: Record<string, { nome: string; classe: string }> = {
  "5_green": { nome: "Verde", classe: "rx-cor-verde" },
  "4_light_green": { nome: "Verde-clara", classe: "rx-cor-verde-clara" },
  "3_yellow": { nome: "Amarela", classe: "rx-cor-amarela" },
  "2_orange": { nome: "Laranja", classe: "rx-cor-laranja" },
  "1_red": { nome: "Vermelha", classe: "rx-cor-vermelha" },
};

const MEDALHA: Record<string, string> = {
  platinum: "MercadoLíder Platinum",
  gold: "MercadoLíder Gold",
  silver: "MercadoLíder",
};

// Nome curto de cada problema, pras etiquetas da lista de lojas.
const ETIQUETA: Record<string, string> = {
  abaixo_da_tabela: "abaixo da tabela",
  abaixo_em_campanha_do_ml: "abaixo da tabela em campanha do Mercado Livre",
  sem_promocao_acima: "sem promoção e acima da tabela",
  sem_tabela: "sem tabela",
  sem_estoque: "sem estoque",
  preco_atipico: "pausados por preço",
  para_revisar: "para revisar",
  outras_penalidades: "pausados por outro motivo",
  ads_sem_venda: "com Ads e sem venda",
  perguntas: "perguntas sem resposta",
};

// Dinheiro saindo agora (vermelho); o resto é atenção (amarelo).
const URGENTES = new Set(["abaixo_da_tabela", "ads_sem_venda"]);

const DESTINO: Record<DestinoDoRaioX, string> = {
  revisar_anuncios: "Abrir Revisar anúncios",
  central_promocoes: "Abrir Central de Promoções",
  editar_anuncio: "Abrir Editar anúncio",
  curva_abc: "Abrir Curva ABC",
  perguntas: "Abrir Perguntas",
};

// Título da coluna de valor nos exemplos de cada problema.
const COLUNA_DO_VALOR: Record<string, string> = {
  abaixo_da_tabela: "A menos em 30 dias",
  abaixo_em_campanha_do_ml: "A menos em 30 dias",
  sem_promocao_acima: "Vendeu em 90 dias",
  sem_tabela: "Vendeu em 30 dias",
  sem_estoque: "Vendia por mês",
  preco_atipico: "Vendia por mês",
  para_revisar: "Vendia por mês",
  ads_sem_venda: "Gasto em 30 dias",
};

function diaCurto(dia: string): string {
  const [, mes, d] = dia.split("-");
  return `${d}/${mes}`;
}

function quando(retrato: RetratoDaLoja): string {
  const data = new Date(retrato.geradoEm);
  const hora = data.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
  const hoje = new Date().toLocaleDateString("pt-BR") === data.toLocaleDateString("pt-BR");
  return hoje ? `hoje às ${hora}` : `${data.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" })} às ${hora}`;
}

function tempoDeResposta(minutos: number): string {
  if (minutos < 60) return `${Math.round(minutos)} min`;
  const h = Math.floor(minutos / 60);
  const m = Math.round(minutos % 60);
  return m === 0 ? `${h} h` : `${h} h ${m} min`;
}

// Quanto do dinheiro da loja está em jogo: a soma do que dá pra pôr valor.
// É só pra ordenar as lojas (os valores são de naturezas diferentes).
function peso(loja: LojaNoRaioX): number {
  return (loja.retrato?.acoes ?? []).reduce((s, a) => s + (a.valor ?? 0), 0);
}

function Reputacao({ rep }: { rep: ReputacaoDoRaioX }) {
  const cor = rep.nivel ? COR_DA_REPUTACAO[rep.nivel] : undefined;
  return (
    <div className="rp-tile">
      <span className="rp-tile-rotulo">Reputação</span>
      <strong className="rx-tile-valor">
        <span className={`rx-bolinha ${cor?.classe ?? "rx-cor-sem"}`} aria-hidden="true" />
        {cor?.nome ?? "Sem cor ainda"}
      </strong>
      <small>{rep.medalha ? (MEDALHA[rep.medalha] ?? rep.medalha) : "Sem medalha"}</small>
      <dl className="rx-medidas">
        <div>
          <dt>Reclamações</dt>
          <dd>
            {porcento(rep.reclamacoes.taxa, 2)} <small>({rep.reclamacoes.quantas})</small>
          </dd>
        </div>
        <div>
          <dt>Envios com atraso</dt>
          <dd>
            {porcento(rep.atrasos.taxa, 2)} <small>({rep.atrasos.quantas})</small>
          </dd>
        </div>
        <div>
          <dt>Cancelamentos</dt>
          <dd>
            {porcento(rep.cancelamentos.taxa, 2)} <small>({rep.cancelamentos.quantas})</small>
          </dd>
        </div>
        {rep.tempoDeRespostaMin !== null && (
          <div>
            <dt>Tempo pra responder</dt>
            <dd>{tempoDeResposta(rep.tempoDeRespostaMin)}</dd>
          </div>
        )}
      </dl>
      <small>Nos últimos 60 dias, em {inteiro.format(rep.vendas60)} vendas.</small>
    </div>
  );
}

function Acao({
  acao,
  anterior,
  aberta,
  aoAbrir,
  aoIr,
}: {
  acao: AcaoDoRaioX;
  anterior: { dia: string; quantos: number } | null;
  aberta: boolean;
  aoAbrir: () => void;
  aoIr: (destino: DestinoDoRaioX) => void;
}) {
  const diferenca = anterior ? acao.quantos - anterior.quantos : 0;
  const colunas = {
    sku: acao.exemplos.some((e) => e.sku),
    preco: acao.exemplos.some((e) => e.preco !== null),
    tabela: acao.exemplos.some((e) => e.tabela !== null),
    unidades: acao.chave !== "ads_sem_venda",
    valor: acao.exemplos.some((e) => e.valor !== null) && acao.chave in COLUNA_DO_VALOR,
    nota: acao.exemplos.some((e) => e.nota),
  };
  return (
    <li className="rx-acao">
      <div className="rx-acao-topo">
        <div className="rx-acao-texto">
          <p className="rx-acao-titulo">
            <span className="rx-acao-quantos">{inteiro.format(acao.quantos)}</span> {acao.titulo}
            {anterior && diferenca !== 0 && (
              <span className={`rx-variacao ${diferenca < 0 ? "rx-variacao-boa" : "rx-variacao-ruim"}`}>
                {inteiro.format(Math.abs(diferenca))} a {diferenca < 0 ? "menos" : "mais"} desde {diaCurto(anterior.dia)}
              </span>
            )}
          </p>
          {acao.valor !== null && acao.valor > 0 && (
            <p className="rx-acao-valor">
              <strong>{reaisSemCentavos(acao.valor)}</strong> {acao.valorRotulo}
            </p>
          )}
          {acao.explicacao && <p className="rp-mudo">{acao.explicacao}</p>}
        </div>
        <div className="rx-acao-botoes">
          {acao.destino ? (
            <button type="button" className="rp-botao" onClick={() => aoIr(acao.destino as DestinoDoRaioX)}>
              {DESTINO[acao.destino]}
            </button>
          ) : (
            <span className="rx-sem-solucao">{acao.semSolucao}</span>
          )}
          {acao.exemplos.length > 0 && (
            <button type="button" className="rx-link" onClick={aoAbrir} aria-expanded={aberta}>
              {aberta ? "Esconder" : `Ver os ${acao.exemplos.length} maiores`}
            </button>
          )}
        </div>
      </div>
      {aberta && (
        <div className="rp-tabela-rolagem rx-exemplos">
          <table className="rp-tabela rx-tabela">
            <thead>
              <tr>
                <th>Anúncio</th>
                {colunas.sku && <th>SKU</th>}
                {colunas.preco && <th className="rp-num">Vendendo a</th>}
                {colunas.tabela && <th className="rp-num">Tabela</th>}
                {colunas.unidades && <th className="rp-num">Vendidos em 30 dias</th>}
                {colunas.valor && <th className="rp-num">{COLUNA_DO_VALOR[acao.chave]}</th>}
                {colunas.nota && <th>Observação</th>}
              </tr>
            </thead>
            <tbody>
              {acao.exemplos.map((e) => (
                <tr key={e.itemId}>
                  <td>
                    <div className="rp-celula-dupla">
                      <span>{e.titulo}</span>
                      {e.link ? (
                        <a href={e.link} target="_blank" rel="noreferrer" className="rx-codigo">
                          {e.itemId}
                        </a>
                      ) : (
                        <small>{e.itemId}</small>
                      )}
                    </div>
                  </td>
                  {colunas.sku && <td>{e.sku ?? "—"}</td>}
                  {colunas.preco && <td className="rp-num">{e.preco === null ? "—" : reais(e.preco)}</td>}
                  {colunas.tabela && <td className="rp-num">{e.tabela === null ? "—" : reais(e.tabela)}</td>}
                  {colunas.unidades && <td className="rp-num">{inteiro.format(e.unidades30)}</td>}
                  {colunas.valor && <td className="rp-num">{e.valor === null ? "—" : reais(e.valor)}</td>}
                  {colunas.nota && <td>{e.nota ?? ""}</td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </li>
  );
}

function Detalhe({ loja, aoAtualizar, aoIr }: { loja: LojaNoRaioX; aoAtualizar: () => void; aoIr: (destino: DestinoDoRaioX) => void }) {
  const [aberta, setAberta] = useState<string | null>(null);
  const r = loja.retrato;
  if (!r) return null;
  const v = r.vendas;
  const variacao = v && v.faturamentoAnterior > 0 ? v.faturamento / v.faturamentoAnterior - 1 : null;
  const margemPct = v && v.faturamentoComCusto > 0 ? v.margem / v.faturamentoComCusto : null;
  const parados = r.anuncios ? r.anuncios.paraRevisar + r.anuncios.pausados : null;
  const p = r.preco;

  return (
    <section className="rp-cartao rx-detalhe" aria-label={`Raio-x de ${r.lojaNome}`}>
      <div className="rx-detalhe-topo">
        <div>
          <h2>{r.lojaNome}</h2>
          <p className="rp-mudo">
            Retrato de {quando(r)}, montado em {r.segundos} segundos.
          </p>
        </div>
        <button type="button" className="rp-botao" onClick={aoAtualizar} disabled={loja.gerando}>
          {loja.gerando ? "Montando o retrato…" : "Atualizar esta loja"}
        </button>
      </div>

      {r.falhas.length > 0 && (
        <div className="rp-faixa rp-faixa-aviso">
          <span>Nesse retrato não deu pra ler: {r.falhas.join("; ")}. Os números dessa parte ficaram de fora. Atualize a loja pra tentar de novo.</span>
        </div>
      )}

      <div className="rp-tiles rx-tiles">
        {r.reputacao ? (
          <Reputacao rep={r.reputacao} />
        ) : (
          <div className="rp-tile">
            <span className="rp-tile-rotulo">Reputação</span>
            <strong className="rx-tile-valor">—</strong>
            <small>Não deu pra ler.</small>
          </div>
        )}

        <div className="rp-tile">
          <span className="rp-tile-rotulo">Vendas em 30 dias</span>
          <strong className="rx-tile-valor">{v ? reaisSemCentavos(v.faturamento) : "—"}</strong>
          {v && (
            <>
              <small>
                {variacao === null ? (
                  "Sem os 30 dias anteriores pra comparar."
                ) : (
                  <span className={variacao >= 0 ? "rx-bom" : "rx-ruim"}>
                    {variacao >= 0 ? "+" : "−"}
                    {porcento(Math.abs(variacao))} contra os 30 dias anteriores
                  </span>
                )}
              </small>
              <dl className="rx-medidas">
                <div>
                  <dt>Unidades</dt>
                  <dd>{inteiro.format(v.unidades)}</dd>
                </div>
                <div>
                  <dt>Margem</dt>
                  <dd>
                    {reaisSemCentavos(v.margem)} {margemPct !== null && <small>({porcento(margemPct)})</small>}
                  </dd>
                </div>
                {r.ads && (
                  <div>
                    <dt>Margem depois do Ads</dt>
                    <dd className={v.margem - r.ads.gasto < 0 ? "rx-ruim" : undefined}>{reaisSemCentavos(v.margem - r.ads.gasto)}</dd>
                  </div>
                )}
              </dl>
              {(v.diasLidos < 30 || v.diasLidosAnterior < 30) && (
                <small className="rx-alerta">
                  O histórico de vendas ainda está carregando ({v.diasLidos} de 30 dias no período, {v.diasLidosAnterior} de 30 no anterior): esses números podem
                  estar baixos.
                </small>
              )}
            </>
          )}
        </div>

        <div className="rp-tile">
          <span className="rp-tile-rotulo">Anúncios</span>
          <strong className="rx-tile-valor">{r.anuncios ? inteiro.format(r.anuncios.ativos) : "—"}</strong>
          <small>ativos</small>
          {r.anuncios && parados !== null && (
            <dl className="rx-medidas">
              <div>
                <dt>Parados</dt>
                <dd>{inteiro.format(parados)}</dd>
              </div>
              <div>
                <dt>Para revisar</dt>
                <dd>{inteiro.format(r.anuncios.paraRevisar)}</dd>
              </div>
              <div>
                <dt>Sem estoque</dt>
                <dd>{inteiro.format(r.anuncios.semEstoque)}</dd>
              </div>
              <div>
                <dt>Pausados por preço</dt>
                <dd>{inteiro.format(r.anuncios.porPreco)}</dd>
              </div>
            </dl>
          )}
        </div>

        <div className="rp-tile">
          <span className="rp-tile-rotulo">Ads em 30 dias</span>
          <strong className="rx-tile-valor">{r.ads ? reaisSemCentavos(r.ads.gasto) : "—"}</strong>
          {r.ads ? (
            <>
              <small>{v && v.faturamento > 0 ? `${porcento(r.ads.gasto / v.faturamento)} do que a loja vendeu` : "gastos"}</small>
              <dl className="rx-medidas">
                <div>
                  <dt>Vendas que vieram do Ads</dt>
                  <dd>{reaisSemCentavos(r.ads.receita)}</dd>
                </div>
                <div>
                  <dt>Anunciando agora</dt>
                  <dd>{inteiro.format(r.ads.anunciando)}</dd>
                </div>
                <div>
                  <dt>Gasto sem venda</dt>
                  <dd>{reaisSemCentavos(r.ads.gastoSemVenda)}</dd>
                </div>
              </dl>
            </>
          ) : (
            <small>Não deu pra ler.</small>
          )}
        </div>
      </div>

      {p && (
        <div className="rx-preco">
          <h3>Preço dos {inteiro.format(p.lidos)} ativos contra a Tabela de Preços</h3>
          <div className="rx-barra" role="img" aria-label="Divisão dos anúncios ativos pela comparação com a tabela">
            {[
              { n: p.naTabela, classe: "rx-seg-bom" },
              { n: p.acima, classe: "rx-seg-acima" },
              { n: p.abaixo + p.abaixoEmCampanhaDoMl, classe: "rx-seg-ruim" },
              { n: p.foraDaPlanilha + p.semSku + p.coresComPrecosDiferentes, classe: "rx-seg-sem" },
            ]
              .filter((s) => s.n > 0)
              .map((s) => (
                <span key={s.classe} className={s.classe} style={{ flexGrow: s.n }} />
              ))}
          </div>
          <ul className="rx-legenda">
            <li>
              <span className="rx-quadrado rx-seg-bom" aria-hidden="true" />
              {inteiro.format(p.naTabela)} no preço da tabela
            </li>
            <li>
              <span className="rx-quadrado rx-seg-acima" aria-hidden="true" />
              {inteiro.format(p.acima)} acima
            </li>
            <li>
              <span className="rx-quadrado rx-seg-ruim" aria-hidden="true" />
              {inteiro.format(p.abaixo + p.abaixoEmCampanhaDoMl)} abaixo
            </li>
            <li>
              <span className="rx-quadrado rx-seg-sem" aria-hidden="true" />
              {inteiro.format(p.foraDaPlanilha + p.semSku + p.coresComPrecosDiferentes)} sem como comparar
            </li>
          </ul>
          <p className="rp-mudo">
            O preço comparado é o que o comprador paga agora (o da promoção, quando tem). Diferença de até 1% conta como "no preço da tabela".{" "}
            {inteiro.format(p.semPromocao)} ativos estão sem promoção nenhuma.
          </p>
        </div>
      )}

      <div>
        <h3>O que fazer primeiro</h3>
        {r.acoes.length === 0 ? (
          <p className="rp-mudo">Nada pra apontar nessa loja nesse retrato.</p>
        ) : (
          <ul className="rx-acoes">
            {r.acoes.map((a) => {
              const antes = loja.anterior?.acoes[a.chave];
              return (
                <Acao
                  key={a.chave}
                  acao={a}
                  anterior={loja.anterior && antes ? { dia: loja.anterior.dia, quantos: antes.quantos } : null}
                  aberta={aberta === a.chave}
                  aoAbrir={() => setAberta((atual) => (atual === a.chave ? null : a.chave))}
                  aoIr={aoIr}
                />
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}

export function RaioX() {
  const navigate = useNavigate();
  const [lojas, setLojas] = useState<LojaNoRaioX[] | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [aberta, setAberta] = useState<number | null>(null);

  const carregar = useCallback(async () => {
    try {
      setLojas(await fetchRaioX());
      setErro(null);
    } catch (err) {
      setErro(err instanceof Error ? err.message : "Não consegui ler o raio-x.");
    }
  }, []);

  useEffect(() => {
    void carregar();
  }, [carregar]);

  // Enquanto alguma loja está montando o retrato, confere de 5 em 5 segundos.
  const algumaGerando = (lojas ?? []).some((l) => l.gerando);
  useEffect(() => {
    if (!algumaGerando) return;
    const id = window.setInterval(() => void carregar(), 5000);
    return () => window.clearInterval(id);
  }, [algumaGerando, carregar]);

  // Da loja com mais dinheiro em jogo pra com menos; quem não tem retrato vai pro fim.
  const ordenadas = useMemo(() => [...(lojas ?? [])].sort((a, b) => Number(Boolean(b.retrato)) - Number(Boolean(a.retrato)) || peso(b) - peso(a)), [lojas]);
  const lojaAberta = ordenadas.find((l) => l.lojaId === aberta) ?? null;

  async function atualizar(lojaId: number | "todas") {
    try {
      await pedirRetrato(lojaId);
      await carregar();
    } catch (err) {
      setErro(err instanceof Error ? err.message : "Não consegui pedir o retrato.");
    }
  }

  return (
    <div className="rp rx">
      <header className="rp-cabecalho">
        <div>
          <span className="rp-eyebrow">Mercado Livre</span>
          <h1>Raio-x das lojas</h1>
          <p>
            Onde cada loja está perdendo e o que atacar primeiro. Essa tela só lê: nada aqui muda anúncio, preço ou promoção. O retrato de cada loja é montado
            uma vez por dia, de madrugada.
          </p>
        </div>
        <div className="rp-cabecalho-acoes">
          <button type="button" className="rp-botao" onClick={() => void atualizar("todas")} disabled={lojas === null || algumaGerando}>
            {algumaGerando ? "Montando…" : "Atualizar as quatro"}
          </button>
        </div>
      </header>

      {erro && (
        <div className="rp-faixa rp-faixa-erro" role="alert">
          <span>{erro}</span>
        </div>
      )}
      {algumaGerando && (
        <div className="rp-faixa rp-faixa-aviso" role="status">
          <span>
            Montando o retrato de{" "}
            {(lojas ?? [])
              .filter((l) => l.gerando)
              .map((l) => l.lojaNome)
              .join(", ")}
            . É uma loja por vez e leva uns 2 minutos cada; a tela atualiza sozinha.
          </span>
        </div>
      )}

      <div className="rp-cartao rx-lojas">
        {lojas === null ? (
          <p className="rp-mudo">Carregando…</p>
        ) : (
          ordenadas.map((loja) => {
            const r = loja.retrato;
            const cor = r?.reputacao?.nivel ? COR_DA_REPUTACAO[r.reputacao.nivel] : undefined;
            return (
              <button
                key={loja.lojaId}
                type="button"
                className={`rx-loja ${aberta === loja.lojaId ? "rx-loja-aberta" : ""}`}
                onClick={() => setAberta((atual) => (atual === loja.lojaId ? null : loja.lojaId))}
                aria-expanded={aberta === loja.lojaId}
                disabled={!r}
              >
                <span className="rx-loja-nome">
                  <span className={`rx-bolinha ${cor?.classe ?? "rx-cor-sem"}`} title={cor ? `Reputação ${cor.nome.toLowerCase()}` : "Reputação não lida"} />
                  {loja.lojaNome}
                </span>
                <span className="rx-loja-etiquetas">
                  {!r && <span className="rx-etiqueta rx-etiqueta-neutra">{loja.gerando ? "montando o primeiro retrato…" : (loja.erro ?? "ainda sem retrato")}</span>}
                  {r &&
                    r.acoes.slice(0, 4).map((a) => (
                      <span key={a.chave} className={`rx-etiqueta ${URGENTES.has(a.chave) ? "rx-etiqueta-ruim" : "rx-etiqueta-alerta"}`}>
                        {inteiro.format(a.quantos)} {ETIQUETA[a.chave] ?? a.titulo.toLowerCase()}
                      </span>
                    ))}
                  {r && r.acoes.length === 0 && <span className="rx-etiqueta rx-etiqueta-neutra">nada pra apontar</span>}
                  {r && loja.erro && <span className="rx-etiqueta rx-etiqueta-neutra">a última atualização falhou: {loja.erro}</span>}
                </span>
                <span className="rx-loja-quando">{r ? quando(r) : ""}</span>
              </button>
            );
          })
        )}
      </div>

      {lojaAberta && (
        <Detalhe key={lojaAberta.lojaId} loja={lojaAberta} aoAtualizar={() => void atualizar(lojaAberta.lojaId)} aoIr={(destino) => navigate(`/${destino}`)} />
      )}
      {lojas !== null && !lojaAberta && ordenadas.some((l) => l.retrato) && <p className="rp-mudo">Clique numa loja pra abrir o raio-x dela.</p>}
    </div>
  );
}
