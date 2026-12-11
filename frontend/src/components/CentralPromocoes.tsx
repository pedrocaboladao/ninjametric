import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { fetchLojas, type Loja } from "../api/lojas";
import {
  fetchCampanhas,
  fetchItensDaCampanha,
  procurarAnuncios,
  fetchForaDaCampanha,
  fetchMargens,
  aplicarPrecos,
  tirarDaCampanha,
  fetchHistoricoDaCentral,
  type CampanhaDaCentral,
  type LinhaDaCentral,
  type MargemDaCentral,
  type HistoricoDaCentral,
} from "../api/centralPromocoes";
import "./Repricing.css";
import "./CentralPromocoes.css";

const moeda = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
const POR_PAGINA = 25;
// Anúncios por pedido de gravação (o servidor aceita até 25).
const LEVA = 20;
const DESCONTO_MINIMO = 5;
const DESCONTO_MAXIMO = 70;

type Aba = "campanha" | "adicionar";
// "fora" não é busca: é a lista dos anúncios ativos da loja que não estão na
// campanha, pra colocar sem ter que colar código.
type ModoBusca = "fora" | "codigos" | "sku" | "titulo";

const NOME_DA_SITUACAO: Record<string, { texto: string; classe: string }> = {
  na_campanha: { texto: "Na campanha", classe: "rp-status-bom" },
  programado: { texto: "Programado", classe: "rp-status-alerta" },
  pode_entrar: { texto: "Pode entrar", classe: "rp-status-neutro" },
  fora: { texto: "Não pode entrar", classe: "rp-status-ruim" },
};

const NOME_DA_ACAO: Record<string, string> = { entrou: "Entrou", alterou: "Preço alterado", saiu: "Saiu" };

function centavos(valor: number): number {
  return Math.round((valor + 1e-9) * 100) / 100;
}

// "249,90", "249.90" e "1.249,90" viram número; texto vazio ou torto vira null.
function lerPreco(texto: string | undefined): number | null {
  if (!texto) return null;
  const limpo = texto.trim().replace(/[R$\s]/g, "");
  if (!limpo) return null;
  const normal = limpo.includes(",") ? limpo.replace(/\./g, "").replace(",", ".") : limpo;
  const n = Number(normal);
  return Number.isFinite(n) && n > 0 ? centavos(n) : null;
}

function emTexto(valor: number): string {
  return valor.toFixed(2).replace(".", ",");
}

function descontoDe(precoCheio: number | null, preco: number | null): number | null {
  return precoCheio && preco ? (1 - preco / precoCheio) * 100 : null;
}

// Por que o preço digitado não pode ser gravado (null = pode).
function problemaDoPreco(linha: LinhaDaCentral, preco: number | null): string | null {
  if (preco === null) return "Preço inválido.";
  if (!linha.precoCheio) return "Sem preço cheio.";
  if (preco >= linha.precoCheio) return "Precisa ser menor que o preço cheio.";
  const desconto = descontoDe(linha.precoCheio, preco) ?? 0;
  if (desconto < DESCONTO_MINIMO - 0.05) return `Desconto menor que ${DESCONTO_MINIMO}%.`;
  if (desconto > DESCONTO_MAXIMO + 0.05) return `Desconto maior que ${DESCONTO_MAXIMO}%.`;
  if (linha.precoMinimo !== null && preco < linha.precoMinimo - 0.005) return `Mínimo aceito: ${moeda.format(linha.precoMinimo)}.`;
  if (linha.precoMaximo !== null && preco > linha.precoMaximo + 0.005) return `Máximo aceito: ${moeda.format(linha.precoMaximo)}.`;
  return null;
}

function dataCurta(iso: string | null): string {
  return iso ? new Date(iso).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" }) : "—";
}

export function CentralPromocoes() {
  const [lojas, setLojas] = useState<Loja[]>([]);
  const [lojaId, setLojaId] = useState<number | "">("");
  const [campanhas, setCampanhas] = useState<CampanhaDaCentral[] | null>(null);
  const [promotionId, setPromotionId] = useState<string | null>(null);
  const [aba, setAba] = useState<Aba>("campanha");

  // Anúncios que estão na campanha e anúncios achados na busca.
  const [naCampanha, setNaCampanha] = useState<LinhaDaCentral[] | null>(null);
  const [achados, setAchados] = useState<LinhaDaCentral[] | null>(null);
  const [cortou, setCortou] = useState(false);
  const [modoBusca, setModoBusca] = useState<ModoBusca>("fora");
  const [textoBusca, setTextoBusca] = useState("");
  // Lista de "quem está fora": quantos são e qual a próxima página a pedir.
  const [fora, setFora] = useState<{ total: number; proxima: number } | null>(null);

  // Preço digitado em cada anúncio (texto, como a pessoa digitou).
  const [digitados, setDigitados] = useState<Record<string, string>>({});
  const [marcados, setMarcados] = useState<Set<string>>(new Set());
  const [recados, setRecados] = useState<Record<string, { ok: boolean; texto: string }>>({});
  const [margens, setMargens] = useState<Record<string, MargemDaCentral>>({});
  const [filtro, setFiltro] = useState("");
  const [pagina, setPagina] = useState(0);
  const [descontoEmMassa, setDescontoEmMassa] = useState("");

  const [confirmando, setConfirmando] = useState<"gravar" | "tirar" | null>(null);
  const [andamento, setAndamento] = useState<{ feitos: number; total: number } | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [historico, setHistorico] = useState<HistoricoDaCentral[]>([]);
  // Descarta respostas de uma loja/campanha que a pessoa já trocou.
  const pedidoAtual = useRef(0);

  function recarregarHistorico() {
    fetchHistoricoDaCentral()
      .then(setHistorico)
      .catch(() => undefined);
  }

  useEffect(() => {
    fetchLojas()
      .then(setLojas)
      .catch(() => setErro("Não consegui carregar as lojas."));
    recarregarHistorico();
  }, []);

  function limparTrabalho() {
    setNaCampanha(null);
    setAchados(null);
    setFora(null);
    setCortou(false);
    setDigitados({});
    setMarcados(new Set());
    setRecados({});
    setFiltro("");
    setPagina(0);
    setConfirmando(null);
  }

  async function escolherLoja(valor: string) {
    const nova = valor ? Number(valor) : "";
    const pedido = ++pedidoAtual.current;
    setLojaId(nova);
    setCampanhas(null);
    setPromotionId(null);
    limparTrabalho();
    setErro(null);
    setAviso(null);
    if (nova === "") return;
    setOcupado(true);
    try {
      const lista = await fetchCampanhas(nova);
      if (pedido !== pedidoAtual.current) return;
      setCampanhas(lista);
      if (lista.length === 1) void abrirCampanha(nova, lista[0].promotionId);
    } catch (err) {
      if (pedido === pedidoAtual.current) setErro(err instanceof Error ? err.message : "Falha ao listar as campanhas.");
    } finally {
      if (pedido === pedidoAtual.current) setOcupado(false);
    }
  }

  async function abrirCampanha(loja: number, promocao: string) {
    const pedido = ++pedidoAtual.current;
    setPromotionId(promocao);
    limparTrabalho();
    setAba("campanha");
    setErro(null);
    setAviso(null);
    setOcupado(true);
    try {
      const linhas = await fetchItensDaCampanha(loja, promocao);
      if (pedido === pedidoAtual.current) setNaCampanha(linhas);
    } catch (err) {
      if (pedido === pedidoAtual.current) setErro(err instanceof Error ? err.message : "Falha ao ler a campanha.");
    } finally {
      if (pedido === pedidoAtual.current) setOcupado(false);
    }
  }

  async function buscar(e: FormEvent) {
    e.preventDefault();
    if (lojaId === "" || !promotionId || !textoBusca.trim()) return;
    setOcupado(true);
    setErro(null);
    setAviso(null);
    setConfirmando(null);
    try {
      const resposta = await procurarAnuncios(
        lojaId,
        promotionId,
        modoBusca === "codigos" ? { codigos: textoBusca } : modoBusca === "sku" ? { sku: textoBusca } : { texto: textoBusca }
      );
      setAchados(resposta.linhas);
      setCortou(resposta.cortou);
      setPagina(0);
      // Já vem marcado quem pode entrar: na maioria das vezes é o que se quer.
      setMarcados(new Set(resposta.linhas.filter((l) => l.situacao === "pode_entrar").map((l) => l.itemId)));
    } catch (err) {
      setErro(err instanceof Error ? err.message : "Falha ao procurar os anúncios.");
    } finally {
      setOcupado(false);
    }
  }

  // Carrega uma página de "quem está fora". A primeira troca a lista da tela;
  // as seguintes entram embaixo. Quem pode entrar já vem marcado, como na busca.
  async function carregarFora(paginaPedida: number, refazer = false) {
    if (lojaId === "" || !promotionId) return;
    const pedido = pedidoAtual.current;
    setOcupado(true);
    setErro(null);
    setAviso(null);
    setConfirmando(null);
    try {
      const resposta = await fetchForaDaCampanha(lojaId, promotionId, paginaPedida, refazer);
      // A pessoa trocou de loja ou de campanha enquanto lia: descarta.
      if (pedido !== pedidoAtual.current) return;
      const podem = resposta.linhas.filter((l) => l.situacao === "pode_entrar").map((l) => l.itemId);
      if (paginaPedida === 0) {
        setAchados(resposta.linhas);
        setMarcados(new Set(podem));
        setPagina(0);
        setFiltro("");
      } else {
        setAchados((lista) => {
          const ja = new Set((lista ?? []).map((l) => l.itemId));
          return [...(lista ?? []), ...resposta.linhas.filter((l) => !ja.has(l.itemId))];
        });
        setMarcados((m) => new Set([...m, ...podem]));
      }
      setCortou(false);
      setFora({ total: resposta.total, proxima: paginaPedida + 1 });
    } catch (err) {
      if (pedido === pedidoAtual.current) setErro(err instanceof Error ? err.message : "Falha ao listar quem está fora da campanha.");
    } finally {
      if (pedido === pedidoAtual.current) setOcupado(false);
    }
  }

  function escolherModo(modo: ModoBusca) {
    setModoBusca(modo);
    setTextoBusca("");
    setAchados(null);
    setFora(null);
    setCortou(false);
    setMarcados(new Set());
    setPagina(0);
    setFiltro("");
    setConfirmando(null);
    if (modo === "fora") void carregarFora(0);
  }

  function trocarAba(nova: Aba) {
    setAba(nova);
    setMarcados(new Set());
    setPagina(0);
    setFiltro("");
    setConfirmando(null);
    // "Adicionar" já abre mostrando quem está fora, sem a pessoa pedir.
    if (nova === "adicionar" && modoBusca === "fora" && fora === null) void carregarFora(0);
  }

  const campanha = campanhas?.find((c) => c.promotionId === promotionId) ?? null;
  const base = aba === "campanha" ? naCampanha : achados;

  // Desconto mais comum entre os anúncios que já estão na campanha (inteiro).
  // Aparece só como dica em "quem está fora". Não preenche o campo sozinho de
  // propósito: em loja que trabalha com preço cheio alto, o mais comum passa de
  // 30%, e aplicar isso num anúncio com preço cheio normal dá prejuízo.
  const descontoDaCampanha = useMemo(() => {
    const contagem = new Map<number, number>();
    for (const l of naCampanha ?? []) {
      const d = descontoDe(l.precoCheio, l.precoPromocional);
      if (d === null || d < DESCONTO_MINIMO || d > DESCONTO_MAXIMO) continue;
      const inteiro = Math.round(d);
      contagem.set(inteiro, (contagem.get(inteiro) ?? 0) + 1);
    }
    let melhor: number | null = null;
    for (const [d, n] of contagem) if (melhor === null || n > (contagem.get(melhor) ?? 0)) melhor = d;
    return melhor;
  }, [naCampanha]);

  const filtradas = useMemo(() => {
    const termo = filtro.trim().toLowerCase();
    if (!base) return [];
    if (!termo) return base;
    return base.filter(
      (l) => l.titulo.toLowerCase().includes(termo) || l.itemId.toLowerCase().includes(termo) || (l.sku ?? "").toLowerCase().includes(termo)
    );
  }, [base, filtro]);

  const totalPaginas = Math.max(1, Math.ceil(filtradas.length / POR_PAGINA));
  const paginaAtual = Math.min(pagina, totalPaginas - 1);
  const visiveis = filtradas.slice(paginaAtual * POR_PAGINA, (paginaAtual + 1) * POR_PAGINA);

  // Preço que vale pra cada linha agora: o digitado ou, sem digitar, o que já está na campanha.
  function precoDaLinha(l: LinhaDaCentral): number | null {
    return l.itemId in digitados ? lerPreco(digitados[l.itemId]) : l.precoPromocional;
  }

  // Linhas com preço novo pronto pra gravar (digitado, válido e diferente do atual).
  const paraGravar = useMemo(() => {
    const lista: { linha: LinhaDaCentral; preco: number }[] = [];
    for (const l of base ?? []) {
      if (l.situacao === "fora" || !(l.itemId in digitados)) continue;
      const preco = lerPreco(digitados[l.itemId]);
      if (preco === null || problemaDoPreco(l, preco) !== null) continue;
      if (l.precoPromocional !== null && Math.abs(l.precoPromocional - preco) < 0.005) continue;
      // Na busca, só entra quem está marcado; na campanha, todo preço editado vale.
      if (aba === "adicionar" && !marcados.has(l.itemId)) continue;
      lista.push({ linha: l, preco });
    }
    return lista;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [base, digitados, marcados, aba]);

  const comPrecoInvalido = (base ?? []).filter(
    (l) => l.itemId in digitados && digitados[l.itemId].trim() !== "" && problemaDoPreco(l, lerPreco(digitados[l.itemId])) !== null
  ).length;
  const paraTirar = (naCampanha ?? []).filter((l) => marcados.has(l.itemId));

  // Margem das linhas que estão na tela, no preço que vale pra cada uma.
  const chaveDaMargem = (itemId: string, preco: number) => `${itemId}|${preco.toFixed(2)}`;
  const pedidosDeMargem = visiveis
    .map((l) => ({ itemId: l.itemId, preco: precoDaLinha(l) }))
    .filter((p): p is { itemId: string; preco: number } => p.preco !== null && !(chaveDaMargem(p.itemId, p.preco) in margens));
  const assinaturaDasMargens = pedidosDeMargem.map((p) => chaveDaMargem(p.itemId, p.preco)).join(";");

  useEffect(() => {
    if (lojaId === "" || pedidosDeMargem.length === 0) return;
    const loja = lojaId;
    const pedidos = pedidosDeMargem;
    const espera = window.setTimeout(() => {
      fetchMargens(loja, pedidos)
        .then((lista) =>
          setMargens((atual) => {
            const novo = { ...atual };
            for (const m of lista) novo[chaveDaMargem(m.itemId, m.preco)] = m;
            return novo;
          })
        )
        .catch(() => undefined);
    }, 500);
    return () => window.clearTimeout(espera);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [assinaturaDasMargens, lojaId]);

  function digitar(itemId: string, texto: string) {
    setDigitados((d) => ({ ...d, [itemId]: texto }));
    setRecados((r) => {
      if (!(itemId in r)) return r;
      const copia = { ...r };
      delete copia[itemId];
      return copia;
    });
    setConfirmando(null);
  }

  function digitarDesconto(linha: LinhaDaCentral, texto: string) {
    const pct = Number(texto.replace(",", "."));
    if (!linha.precoCheio || !texto.trim() || !Number.isFinite(pct)) {
      digitar(linha.itemId, "");
      return;
    }
    digitar(linha.itemId, emTexto(centavos(linha.precoCheio * (1 - pct / 100))));
  }

  function marcar(itemId: string, ligado: boolean) {
    setMarcados((m) => {
      const novo = new Set(m);
      if (ligado) novo.add(itemId);
      else novo.delete(itemId);
      return novo;
    });
    setConfirmando(null);
  }

  const marcaveis = filtradas.filter((l) => l.situacao !== "fora");
  const todosMarcados = marcaveis.length > 0 && marcaveis.every((l) => marcados.has(l.itemId));

  function aplicarDescontoEmMassa() {
    const pct = Number(descontoEmMassa.replace(",", "."));
    if (!Number.isFinite(pct) || pct < DESCONTO_MINIMO || pct > DESCONTO_MAXIMO) {
      setErro(`Digite um desconto entre ${DESCONTO_MINIMO}% e ${DESCONTO_MAXIMO}%.`);
      return;
    }
    setErro(null);
    setDigitados((d) => {
      const novo = { ...d };
      for (const l of base ?? []) {
        if (!marcados.has(l.itemId) || l.situacao === "fora" || !l.precoCheio) continue;
        novo[l.itemId] = emTexto(centavos(l.precoCheio * (1 - pct / 100)));
      }
      return novo;
    });
    setConfirmando(null);
  }

  // Atualiza uma linha nas duas listas depois que o servidor respondeu.
  function trocarLinha(nova: LinhaDaCentral) {
    const dentro = nova.situacao === "na_campanha" || nova.situacao === "programado";
    setAchados((lista) => lista?.map((l) => (l.itemId === nova.itemId ? nova : l)) ?? lista);
    setNaCampanha((lista) => {
      if (!lista) return lista;
      const existe = lista.some((l) => l.itemId === nova.itemId);
      if (dentro) return existe ? lista.map((l) => (l.itemId === nova.itemId ? nova : l)) : [nova, ...lista];
      return lista.filter((l) => l.itemId !== nova.itemId);
    });
  }

  async function gravar() {
    if (lojaId === "" || !promotionId || paraGravar.length === 0) return;
    const fila = paraGravar.map((p) => ({ itemId: p.linha.itemId, preco: p.preco }));
    setOcupado(true);
    setErro(null);
    setAviso(null);
    setConfirmando(null);
    setAndamento({ feitos: 0, total: fila.length });
    let certos = 0;
    let recusados = 0;
    try {
      for (let i = 0; i < fila.length; i += LEVA) {
        const leva = fila.slice(i, i + LEVA);
        const resultados = await aplicarPrecos(lojaId, promotionId, leva);
        const novosRecados: Record<string, { ok: boolean; texto: string }> = {};
        const gravados: string[] = [];
        for (const r of resultados) {
          if (r.ok) {
            certos++;
            gravados.push(r.itemId);
            if (r.linha) trocarLinha(r.linha);
            novosRecados[r.itemId] = {
              ok: true,
              texto: r.acao === "entrou" ? "Entrou na campanha." : r.acao === "alterou" ? "Preço alterado." : "Já estava com esse preço.",
            };
          } else {
            recusados++;
            novosRecados[r.itemId] = { ok: false, texto: r.erro ?? "Recusado." };
          }
        }
        setRecados((atual) => ({ ...atual, ...novosRecados }));
        setDigitados((d) => {
          const novo = { ...d };
          for (const id of gravados) delete novo[id];
          return novo;
        });
        setMarcados((m) => {
          const novo = new Set(m);
          for (const id of gravados) novo.delete(id);
          return novo;
        });
        setAndamento({ feitos: Math.min(i + LEVA, fila.length), total: fila.length });
      }
      setAviso(
        recusados === 0
          ? `${certos} ${certos === 1 ? "anúncio gravado" : "anúncios gravados"} no Mercado Livre.`
          : `${certos} ${certos === 1 ? "gravado" : "gravados"} e ${recusados} ${recusados === 1 ? "recusado" : "recusados"}. O motivo aparece em cada anúncio recusado.`
      );
    } catch (err) {
      setErro(
        `${err instanceof Error ? err.message : "Falha ao gravar."} ${certos > 0 ? `Antes da falha, ${certos} já tinham sido gravados.` : ""}`
      );
    } finally {
      setAndamento(null);
      setOcupado(false);
      recarregarHistorico();
    }
  }

  async function tirar() {
    if (lojaId === "" || !promotionId || paraTirar.length === 0) return;
    const fila = paraTirar.map((l) => l.itemId);
    setOcupado(true);
    setErro(null);
    setAviso(null);
    setConfirmando(null);
    setAndamento({ feitos: 0, total: fila.length });
    let certos = 0;
    let recusados = 0;
    try {
      for (let i = 0; i < fila.length; i += LEVA) {
        const resultados = await tirarDaCampanha(lojaId, promotionId, fila.slice(i, i + LEVA));
        const novosRecados: Record<string, { ok: boolean; texto: string }> = {};
        for (const r of resultados) {
          if (r.ok) {
            certos++;
            if (r.linha) trocarLinha(r.linha);
            else setNaCampanha((lista) => lista?.filter((l) => l.itemId !== r.itemId) ?? lista);
          } else {
            recusados++;
            novosRecados[r.itemId] = { ok: false, texto: r.erro ?? "Recusado." };
          }
        }
        setRecados((atual) => ({ ...atual, ...novosRecados }));
        setAndamento({ feitos: Math.min(i + LEVA, fila.length), total: fila.length });
      }
      setMarcados(new Set());
      setAviso(
        recusados === 0
          ? `${certos} ${certos === 1 ? "anúncio saiu" : "anúncios saíram"} da campanha.`
          : `${certos} ${certos === 1 ? "saiu" : "saíram"} e ${recusados} não ${recusados === 1 ? "saiu" : "saíram"}. O motivo aparece em cada anúncio.`
      );
    } catch (err) {
      setErro(err instanceof Error ? err.message : "Falha ao tirar os anúncios.");
    } finally {
      setAndamento(null);
      setOcupado(false);
      recarregarHistorico();
    }
  }

  const entram = paraGravar.filter((p) => p.linha.situacao === "pode_entrar").length;
  const mudam = paraGravar.length - entram;
  const comPrejuizo = paraGravar.filter((p) => {
    const m = margens[chaveDaMargem(p.linha.itemId, p.preco)];
    return m?.margem !== null && m?.margem !== undefined && m.margem < 0;
  }).length;

  return (
    <div className="rp cp">
      <header className="rp-cabecalho">
        <div>
          <span className="rp-eyebrow">Mercado Livre</span>
          <h1>Central de promoções</h1>
          <p>
            Abra uma campanha da loja, veja os anúncios que estão nela, digite o preço promocional que você quer e coloque
            ou tire anúncios, sem ir ao Mercado Livre. Nada muda sem você confirmar.
          </p>
        </div>
      </header>

      <div className="rp-cartao cp-escolha">
        <select className="cp-entrada" value={lojaId} onChange={(e) => void escolherLoja(e.target.value)} aria-label="Loja">
          <option value="">Escolha a loja…</option>
          {lojas.map((l) => (
            <option key={l.id} value={l.id}>
              {l.nome}
            </option>
          ))}
        </select>
        {campanhas !== null && campanhas.length === 0 && (
          <span className="rp-mudo">
            Essa loja não tem campanha própria rodando nem programada. Crie uma em Promoções e ela aparece aqui.
          </span>
        )}
        {campanhas?.map((c) => (
          <button
            key={c.promotionId}
            type="button"
            className={`rp-chip ${c.promotionId === promotionId ? "rp-chip-ativo" : ""}`}
            onClick={() => lojaId !== "" && void abrirCampanha(lojaId, c.promotionId)}
            disabled={ocupado}
          >
            {c.nome}
            <span>
              {c.status === "pending" ? "programada · " : ""}
              {dataCurta(c.inicio)} a {dataCurta(c.fim)}
            </span>
          </button>
        ))}
      </div>

      {erro && (
        <div className="rp-faixa rp-faixa-erro" role="alert">
          {erro}
        </div>
      )}
      {aviso && <div className="rp-faixa rp-faixa-ok">{aviso}</div>}
      {andamento && (
        <div className="rp-faixa rp-faixa-aviso" role="status">
          Gravando no Mercado Livre: {andamento.feitos} de {andamento.total}. Não feche esta tela.
        </div>
      )}
      {ocupado && !andamento && <div className="rp-vazio">Aguarde… lendo o Mercado Livre.</div>}

      {campanha && (
        <>
          {!campanha.acompanhada && naCampanha !== null && (
            <p className="rp-mudo">
              Esta campanha ainda não está na renovação automática do painel. Ela passa a ser renovada sozinha a partir da
              primeira alteração que você gravar aqui.
            </p>
          )}

          <div className="rp-abas">
            <button type="button" className={aba === "campanha" ? "rp-aba-ativa" : ""} onClick={() => trocarAba("campanha")}>
              Na campanha{naCampanha ? ` (${naCampanha.length})` : ""}
            </button>
            <button type="button" className={aba === "adicionar" ? "rp-aba-ativa" : ""} onClick={() => trocarAba("adicionar")}>
              Adicionar anúncios
            </button>
          </div>

          {aba === "adicionar" && (
            <form className="rp-cartao cp-busca" onSubmit={buscar}>
              <div className="cp-modos">
                {(
                  [
                    ["fora", "Quem está fora"],
                    ["codigos", "Códigos MLB ou links"],
                    ["sku", "SKU"],
                    ["titulo", "Título"],
                  ] as [ModoBusca, string][]
                ).map(([modo, rotulo]) => (
                  <button
                    key={modo}
                    type="button"
                    className={`rp-chip ${modoBusca === modo ? "rp-chip-ativo" : ""}`}
                    onClick={() => escolherModo(modo)}
                    disabled={ocupado}
                  >
                    {rotulo}
                  </button>
                ))}
              </div>
              {modoBusca === "fora" ? (
                <div className="cp-fora">
                  {fora === null ? (
                    <span className="rp-mudo">Montando a lista dos anúncios ativos da loja que não estão nesta campanha…</span>
                  ) : fora.total === 0 ? (
                    <span className="rp-mudo">Todos os anúncios ativos da loja já estão nesta campanha.</span>
                  ) : (
                    <span>
                      <b>{fora.total.toLocaleString("pt-BR")}</b> {fora.total === 1 ? "anúncio ativo da loja está" : "anúncios ativos da loja estão"} fora desta
                      campanha. Mostrando {(achados?.length ?? 0).toLocaleString("pt-BR")}, dos mais vendidos para os menos.
                      {descontoDaCampanha !== null && (
                        <small className="cp-recado">
                          O desconto mais comum entre os que já estão nela é {descontoDaCampanha}%. Confira a margem de cada um antes de colocar.
                        </small>
                      )}
                    </span>
                  )}
                  {fora !== null && (
                    <span className="cp-acoes">
                      {(achados?.length ?? 0) < fora.total && (
                        <button type="button" className="rp-botao" onClick={() => void carregarFora(fora.proxima)} disabled={ocupado}>
                          Carregar mais 50
                        </button>
                      )}
                      <button type="button" className="rp-botao" onClick={() => void carregarFora(0, true)} disabled={ocupado}>
                        Atualizar a lista
                      </button>
                    </span>
                  )}
                </div>
              ) : modoBusca === "codigos" ? (
                <textarea
                  className="cp-entrada cp-texto"
                  rows={3}
                  placeholder={"Cole os códigos MLB ou os links, um por linha ou separados por vírgula"}
                  value={textoBusca}
                  onChange={(e) => setTextoBusca(e.target.value)}
                  aria-label="Códigos dos anúncios"
                />
              ) : (
                <input
                  type="text"
                  className="cp-entrada cp-texto"
                  placeholder={modoBusca === "sku" ? "SKU exato, ex.: RESIFLEX-18KG-BRANCO" : "Parte do título, ex.: manta líquida resiflex"}
                  value={textoBusca}
                  onChange={(e) => setTextoBusca(e.target.value)}
                  aria-label={modoBusca === "sku" ? "SKU" : "Título"}
                />
              )}
              {modoBusca !== "fora" && (
                <button type="submit" className="rp-botao rp-botao-primario" disabled={ocupado || !textoBusca.trim()}>
                  Procurar
                </button>
              )}
            </form>
          )}

          {base !== null && (
            <div className="rp-cartao rp-tabela-cartao">
              <div className="cp-barra">
                <label className="rp-busca">
                  <input
                    type="search"
                    placeholder="Filtrar por título, SKU ou código"
                    value={filtro}
                    onChange={(e) => {
                      setFiltro(e.target.value);
                      setPagina(0);
                    }}
                    aria-label="Filtrar"
                  />
                </label>
                <span className="rp-mudo">
                  {filtradas.length} {filtradas.length === 1 ? "anúncio" : "anúncios"}
                  {marcados.size > 0 ? ` · ${marcados.size} marcados` : ""}
                </span>
                <span className="cp-espaco" />
                <span className="rp-campo">
                  <input
                    type="text"
                    inputMode="decimal"
                    placeholder="20"
                    value={descontoEmMassa}
                    onChange={(e) => setDescontoEmMassa(e.target.value)}
                    aria-label="Desconto para os marcados"
                  />
                  <span className="rp-campo-afixo">%</span>
                </span>
                <button type="button" className="rp-botao" onClick={aplicarDescontoEmMassa} disabled={marcados.size === 0 || ocupado}>
                  Aplicar nos marcados
                </button>
              </div>

              {aba === "adicionar" && cortou && (
                <p className="rp-mudo cp-nota">A busca achou mais de 100 anúncios e mostra os 100 primeiros. Refine a busca pra ver os outros.</p>
              )}

              <div className="rp-tabela-rolagem">
                <table className="rp-tabela">
                  <thead>
                    <tr>
                      <th>
                        <input
                          type="checkbox"
                          checked={todosMarcados}
                          onChange={(e) => {
                            setMarcados(e.target.checked ? new Set(marcaveis.map((l) => l.itemId)) : new Set());
                            setConfirmando(null);
                          }}
                          aria-label="Marcar todos"
                        />
                      </th>
                      <th>Anúncio</th>
                      <th className="rp-num">Preço cheio</th>
                      <th className="rp-num">Tabela</th>
                      <th>Preço promocional</th>
                      <th>Desconto</th>
                      <th className="rp-num">Margem estimada</th>
                      <th>Situação</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visiveis.length === 0 && (
                      <tr>
                        <td colSpan={8} className="rp-mudo">
                          {aba === "campanha" ? "Nenhum anúncio nessa campanha com esse filtro." : "Nenhum anúncio encontrado."}
                        </td>
                      </tr>
                    )}
                    {visiveis.map((l) => {
                      const editado = l.itemId in digitados;
                      const preco = precoDaLinha(l);
                      const problema = editado && digitados[l.itemId].trim() !== "" ? problemaDoPreco(l, preco) : null;
                      const desconto = descontoDe(l.precoCheio, preco);
                      const margem = preco !== null ? margens[chaveDaMargem(l.itemId, preco)] : undefined;
                      const situacao = NOME_DA_SITUACAO[l.situacao];
                      const recado = recados[l.itemId];
                      const travado = l.situacao === "fora" || ocupado;
                      return (
                        <tr key={l.itemId}>
                          <td>
                            <input
                              type="checkbox"
                              checked={marcados.has(l.itemId)}
                              disabled={l.situacao === "fora"}
                              onChange={(e) => marcar(l.itemId, e.target.checked)}
                              aria-label={`Marcar ${l.itemId}`}
                            />
                          </td>
                          <td>
                            <div className="rp-anuncio">
                              {l.foto ? <img src={l.foto} alt="" loading="lazy" /> : <span className="rp-thumb-vazia" />}
                              <div>
                                {l.link ? (
                                  <a href={l.link} target="_blank" rel="noreferrer">
                                    {l.titulo}
                                  </a>
                                ) : (
                                  <span>{l.titulo}</span>
                                )}
                                <small>
                                  {l.itemId}
                                  {l.sku ? ` · ${l.sku}` : ""}
                                </small>
                              </div>
                            </div>
                          </td>
                          <td className="rp-num">{l.precoCheio !== null ? moeda.format(l.precoCheio) : "—"}</td>
                          <td className="rp-num">
                            {l.precoTabela === null ? (
                              <span className="rp-mudo" title="SKU sem preço na Tabela de Preços (ou cores com preços diferentes)">
                                —
                              </span>
                            ) : (
                              <>
                                {/* Clicar no valor só copia pro campo ao lado: nada é gravado. */}
                                <button
                                  type="button"
                                  className="cp-tabela"
                                  disabled={travado}
                                  title="Usar o preço da tabela como preço promocional"
                                  onClick={() => digitar(l.itemId, emTexto(l.precoTabela as number))}
                                >
                                  {moeda.format(l.precoTabela)}
                                </button>
                                {preco !== null && Math.abs(preco - l.precoTabela) >= 0.005 && (
                                  <small className={`cp-recado ${preco < l.precoTabela ? "rp-texto-ruim" : ""}`}>
                                    {moeda.format(Math.abs(preco - l.precoTabela))} {preco < l.precoTabela ? "abaixo" : "acima"}
                                  </small>
                                )}
                              </>
                            )}
                          </td>
                          <td>
                            <span className={`rp-campo ${problema ? "cp-campo-erro" : ""}`}>
                              <span className="rp-campo-afixo">R$</span>
                              <input
                                type="text"
                                inputMode="decimal"
                                className="cp-preco"
                                disabled={travado}
                                placeholder={l.precoSugerido !== null ? emTexto(l.precoSugerido) : "—"}
                                value={editado ? digitados[l.itemId] : l.precoPromocional !== null ? emTexto(l.precoPromocional) : ""}
                                onChange={(e) => digitar(l.itemId, e.target.value)}
                                aria-label={`Preço promocional de ${l.itemId}`}
                              />
                            </span>
                            {problema && <small className="rp-texto-ruim cp-recado">{problema}</small>}
                            {!problema && l.situacao === "pode_entrar" && l.precoMinimo !== null && l.precoMaximo !== null && (
                              <small className="cp-recado">
                                aceita de {moeda.format(l.precoMinimo)} a {moeda.format(l.precoMaximo)}
                              </small>
                            )}
                          </td>
                          <td>
                            <span className="rp-campo">
                              <input
                                type="text"
                                inputMode="decimal"
                                className="cp-desconto"
                                disabled={travado}
                                value={desconto !== null ? desconto.toFixed(1).replace(".", ",") : ""}
                                onChange={(e) => digitarDesconto(l, e.target.value)}
                                aria-label={`Desconto de ${l.itemId}`}
                              />
                              <span className="rp-campo-afixo">%</span>
                            </span>
                          </td>
                          <td className="rp-num">
                            {preco === null ? (
                              "—"
                            ) : !margem ? (
                              <span className="rp-mudo">calculando…</span>
                            ) : margem.margem === null ? (
                              <span className="rp-mudo">{margem.custo === null ? "sem custo na planilha" : "—"}</span>
                            ) : (
                              <span
                                className={margem.margem < 0 ? "rp-texto-ruim" : ""}
                                title={`Custo ${moeda.format(margem.custo ?? 0)} · taxa do Mercado Livre ${moeda.format(margem.taxaMl ?? 0)} · frete ${moeda.format(margem.frete)} · imposto ${moeda.format(margem.imposto)}`}
                              >
                                <b>{moeda.format(margem.margem)}</b> · {(margem.percentual ?? 0).toFixed(1).replace(".", ",")}%
                              </span>
                            )}
                          </td>
                          <td>
                            <span className={`rp-status ${situacao.classe}`}>
                              <i />
                              {situacao.texto}
                            </span>
                            {l.motivo && <small className="cp-recado">{l.motivo}</small>}
                            {recado && <small className={`cp-recado ${recado.ok ? "cp-recado-ok" : "rp-texto-ruim"}`}>{recado.texto}</small>}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {totalPaginas > 1 && (
                <div className="rp-paginacao">
                  <button type="button" className="rp-botao" onClick={() => setPagina(paginaAtual - 1)} disabled={paginaAtual === 0}>
                    Anterior
                  </button>
                  <span className="rp-mudo">
                    Página {paginaAtual + 1} de {totalPaginas}
                  </span>
                  <button
                    type="button"
                    className="rp-botao"
                    onClick={() => setPagina(paginaAtual + 1)}
                    disabled={paginaAtual >= totalPaginas - 1}
                  >
                    Próxima
                  </button>
                </div>
              )}

              <div className="cp-barra rp-barra-massa">
                {confirmando === "gravar" ? (
                  <div className="cp-confirma">
                    <strong>
                      Confirma gravar {paraGravar.length} {paraGravar.length === 1 ? "anúncio" : "anúncios"} na campanha {campanha.nome}?
                    </strong>
                    <span>
                      {entram > 0 && `${entram} ${entram === 1 ? "entra" : "entram"} na campanha. `}
                      {mudam > 0 && `${mudam} ${mudam === 1 ? "muda" : "mudam"} de preço promocional. `}
                      {comPrejuizo > 0 && (
                        <b className="rp-texto-ruim">
                          {comPrejuizo} {comPrejuizo === 1 ? "fica" : "ficam"} com margem estimada negativa.
                        </b>
                      )}
                    </span>
                    <ul>
                      {paraGravar.slice(0, 6).map((p) => (
                        <li key={p.linha.itemId}>
                          {p.linha.itemId}: {p.linha.precoPromocional !== null ? moeda.format(p.linha.precoPromocional) : "fora"} →{" "}
                          <b>{moeda.format(p.preco)}</b> ({(descontoDe(p.linha.precoCheio, p.preco) ?? 0).toFixed(1).replace(".", ",")}% de{" "}
                          {moeda.format(p.linha.precoCheio ?? 0)})
                        </li>
                      ))}
                      {paraGravar.length > 6 && <li>e mais {paraGravar.length - 6}…</li>}
                    </ul>
                    <div className="cp-acoes">
                      <button type="button" className="rp-botao rp-botao-primario" onClick={() => void gravar()} disabled={ocupado}>
                        Sim, gravar agora
                      </button>
                      <button type="button" className="rp-botao" onClick={() => setConfirmando(null)} disabled={ocupado}>
                        Cancelar
                      </button>
                    </div>
                  </div>
                ) : confirmando === "tirar" ? (
                  <div className="cp-confirma">
                    <strong>
                      Confirma tirar {paraTirar.length} {paraTirar.length === 1 ? "anúncio" : "anúncios"} da campanha {campanha.nome}?
                    </strong>
                    <span>Eles voltam ao preço cheio e não entram mais na renovação automática dessa campanha.</span>
                    <div className="cp-acoes">
                      <button type="button" className="rp-botao rp-botao-primario" onClick={() => void tirar()} disabled={ocupado}>
                        Sim, tirar agora
                      </button>
                      <button type="button" className="rp-botao" onClick={() => setConfirmando(null)} disabled={ocupado}>
                        Cancelar
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                    <button
                      type="button"
                      className="rp-botao rp-botao-primario"
                      onClick={() => setConfirmando("gravar")}
                      disabled={paraGravar.length === 0 || ocupado}
                    >
                      {aba === "adicionar" ? "Colocar na campanha" : "Gravar preços"}
                      {paraGravar.length > 0 ? ` (${paraGravar.length})` : ""}
                    </button>
                    {aba === "campanha" && (
                      <button
                        type="button"
                        className="rp-botao"
                        onClick={() => setConfirmando("tirar")}
                        disabled={paraTirar.length === 0 || ocupado}
                      >
                        Tirar da campanha{paraTirar.length > 0 ? ` (${paraTirar.length})` : ""}
                      </button>
                    )}
                    {comPrecoInvalido > 0 && (
                      <small className="rp-texto-ruim">
                        {comPrecoInvalido} {comPrecoInvalido === 1 ? "preço digitado está" : "preços digitados estão"} fora da regra e não{" "}
                        {comPrecoInvalido === 1 ? "entra" : "entram"} na gravação.
                      </small>
                    )}
                    {aba === "adicionar" && paraGravar.length === 0 && achados !== null && achados.length > 0 && comPrecoInvalido === 0 && (
                      <small className="rp-mudo">Marque os anúncios e digite o preço (ou aplique um desconto nos marcados).</small>
                    )}
                  </>
                )}
              </div>
            </div>
          )}
        </>
      )}

      {historico.length > 0 && (
        <div className="rp-cartao cp-historico">
          <strong>Últimas alterações feitas por aqui</strong>
          <div className="rp-tabela-rolagem">
            <table className="cp-tabela-historico">
              <thead>
                <tr>
                  <th>Quando</th>
                  <th>Quem</th>
                  <th>Loja</th>
                  <th>Anúncio</th>
                  <th>O que mudou</th>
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
                    <td>
                      {h.itemId}
                      {h.titulo && <small>{h.titulo}</small>}
                    </td>
                    <td>{NOME_DA_ACAO[h.acao] ?? h.acao}</td>
                    <td>{h.precoAntes !== null ? moeda.format(h.precoAntes) : "fora"}</td>
                    <td>{h.precoDepois !== null ? moeda.format(h.precoDepois) : "fora"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
