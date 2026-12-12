import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { fetchLojas, type Loja } from "../api/lojas";
import {
  fetchCampanhas,
  fetchItensDaCampanha,
  procurarAnuncios,
  aquecerSkus,
  fetchForaDaCampanha,
  fetchMargens,
  aplicarPrecos,
  tirarDaCampanha,
  fetchHistoricoDaCentral,
  type CampanhaDaCentral,
  type LinhaDaCentral,
  type MargemDaCentral,
  type HistoricoDaCentral,
  type PaginaDeFora,
} from "../api/centralPromocoes";
import "./Repricing.css";
import "./CentralPromocoes.css";

const moeda = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
const POR_PAGINA = 25;
// Anúncios por pedido de gravação (o servidor aceita até 25).
const LEVA = 20;
// Anúncios por pedido de margem (o servidor responde até 60).
const LEVA_DE_MARGEM = 50;
const DESCONTO_MINIMO = 5;
const DESCONTO_MAXIMO = 70;

type Aba = "campanha" | "adicionar";
// "fora" não é busca: é a lista dos anúncios ativos da loja que não estão na
// campanha, pra colocar sem ter que colar código.
type ModoBusca = "fora" | "codigos" | "sku" | "titulo";
// Recortes da lista, pra achar os anúncios no meio de centenas.
type Visao = "prontos" | "problema" | "sem_tabela" | "recusados";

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

// O mesmo motivo de recusa vem com um valor diferente em cada anúncio ("máximo
// R$ 777,05"); sem o número, dá pra juntar os iguais no aviso.
function motivoSemNumeros(erro: string): string {
  return erro.replace(/R\$\s?[\d.,]*\d/g, "R$ …").replace(/[\d.,]*\d%/g, "…%");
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
  const [corte, setCorte] = useState<{ limite: number; total: number } | null>(null);
  const [modoBusca, setModoBusca] = useState<ModoBusca>("fora");
  const [textoBusca, setTextoBusca] = useState("");
  // Lista de "quem está fora": quantos são e qual a próxima página a pedir.
  const [fora, setFora] = useState<{ total: number; proxima: number; paginas: number; emOutraCampanha: number } | null>(null);
  // Recorte da lista. Os códigos são fotografados na hora do clique: senão o
  // anúncio sumiria da frente da pessoa enquanto ela corrige o preço dele.
  const [visao, setVisao] = useState<{ tipo: Visao; ids: Set<string> } | null>(null);

  // Preço digitado em cada anúncio (texto, como a pessoa digitou).
  const [digitados, setDigitados] = useState<Record<string, string>>({});
  const [marcados, setMarcados] = useState<Set<string>>(new Set());
  const [recados, setRecados] = useState<Record<string, { ok: boolean; texto: string }>>({});
  const [margens, setMargens] = useState<Record<string, MargemDaCentral>>({});
  const [filtro, setFiltro] = useState("");
  const [pagina, setPagina] = useState(0);
  const [descontoEmMassa, setDescontoEmMassa] = useState("");

  const [confirmando, setConfirmando] = useState<"gravar" | "tirar" | null>(null);
  const [andamento, setAndamento] = useState<{ tipo: "gravando" | "lendo" | "margem"; feitos: number; total: number } | null>(null);
  // Quem o Mercado Livre recusou na última gravação (continuam na lista).
  const [falhas, setFalhas] = useState<{ itemId: string; erro: string }[]>([]);
  const [copiou, setCopiou] = useState(false);
  // "Parar" de uma operação longa: ela para entre uma leva e outra.
  const parar = useRef(false);
  const [parando, setParando] = useState(false);
  // A barra de gravar fica no fim da lista. Quando ela está fora da tela, um
  // botão flutuante faz o mesmo papel: sem ele a pessoa punha o preço e não
  // achava onde gravar.
  const [barraDeGravar, setBarraDeGravar] = useState<HTMLDivElement | null>(null);
  const [barraNaTela, setBarraNaTela] = useState(true);

  useEffect(() => {
    if (!barraDeGravar) return;
    const observador = new IntersectionObserver(([entrada]) => setBarraNaTela(entrada.isIntersecting));
    observador.observe(barraDeGravar);
    return () => observador.disconnect();
  }, [barraDeGravar]);

  // A confirmação abre dentro da barra: leva a pessoa até ela.
  useEffect(() => {
    if (confirmando) barraDeGravar?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [confirmando, barraDeGravar]);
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
    setVisao(null);
    setFalhas([]);
  }

  function comecarOperacaoLonga() {
    parar.current = false;
    setParando(false);
  }

  function pedirParada() {
    parar.current = true;
    setParando(true);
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
      setCorte({ limite: resposta.limite, total: resposta.total });
      setPagina(0);
      setVisao(null);
      setFalhas([]);
      // Já vem marcado quem pode entrar: na maioria das vezes é o que se quer.
      setMarcados(new Set(resposta.linhas.filter((l) => l.situacao === "pode_entrar").map((l) => l.itemId)));
    } catch (err) {
      setErro(err instanceof Error ? err.message : "Falha ao procurar os anúncios.");
    } finally {
      setOcupado(false);
    }
  }

  // Põe na tela uma página de "quem está fora". A primeira troca a lista; as
  // seguintes entram embaixo. Quem pode entrar já vem marcado, como na busca.
  function juntarFora(resposta: PaginaDeFora, paginaPedida: number) {
    const podem = resposta.linhas.filter((l) => l.situacao === "pode_entrar").map((l) => l.itemId);
    if (paginaPedida === 0) {
      setAchados(resposta.linhas);
      setMarcados(new Set(podem));
      setPagina(0);
      setFiltro("");
      setVisao(null);
      setFalhas([]);
    } else {
      setAchados((lista) => {
        const ja = new Set((lista ?? []).map((l) => l.itemId));
        return [...(lista ?? []), ...resposta.linhas.filter((l) => !ja.has(l.itemId))];
      });
      setMarcados((m) => new Set([...m, ...podem]));
    }
    setCortou(false);
    setFora({ total: resposta.total, proxima: paginaPedida + 1, paginas: resposta.paginas, emOutraCampanha: resposta.emOutraCampanha ?? 0 });
  }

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
      juntarFora(resposta, paginaPedida);
    } catch (err) {
      if (pedido === pedidoAtual.current) setErro(err instanceof Error ? err.message : "Falha ao listar quem está fora da campanha.");
    } finally {
      if (pedido === pedidoAtual.current) setOcupado(false);
    }
  }

  // Traz o resto da lista de "quem está fora", página atrás de página, pra dar
  // pra marcar todos. Dá pra parar no meio: o que já veio fica na tela e o
  // botão continua de onde parou.
  async function carregarTodos() {
    if (lojaId === "" || !promotionId || !fora) return;
    const pedido = pedidoAtual.current;
    const { paginas, total } = fora;
    let proxima = fora.proxima;
    comecarOperacaoLonga();
    setOcupado(true);
    setErro(null);
    setAviso(null);
    setConfirmando(null);
    try {
      while (proxima < paginas && !parar.current) {
        setAndamento({ tipo: "lendo", feitos: Math.min(proxima * 50, total), total });
        const resposta = await fetchForaDaCampanha(lojaId, promotionId, proxima);
        if (pedido !== pedidoAtual.current) return;
        juntarFora(resposta, proxima);
        proxima++;
      }
      if (proxima < paginas) setAviso("Parei de carregar. O que já veio está na lista, e “Carregar todos” continua de onde parou.");
    } catch (err) {
      if (pedido === pedidoAtual.current) {
        setErro(
          `${err instanceof Error ? err.message : "Falha ao listar quem está fora da campanha."} O que já veio está na lista; clique em “Carregar todos” pra continuar de onde parou.`
        );
      }
    } finally {
      setAndamento(null);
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
    setVisao(null);
    setFalhas([]);
    if (modo === "fora") void carregarFora(0);
    // A busca por SKU lê o SKU de todos os anúncios da loja: começa já.
    if (modo === "sku" && lojaId !== "") aquecerSkus(lojaId);
  }

  function trocarAba(nova: Aba) {
    setAba(nova);
    setMarcados(new Set());
    setPagina(0);
    setFiltro("");
    setConfirmando(null);
    setVisao(null);
    setFalhas([]);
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
    const recorte = visao ? base.filter((l) => visao.ids.has(l.itemId)) : base;
    if (!termo) return recorte;
    return recorte.filter(
      (l) => l.titulo.toLowerCase().includes(termo) || l.itemId.toLowerCase().includes(termo) || (l.sku ?? "").toLowerCase().includes(termo)
    );
  }, [base, filtro, visao]);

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

  const precoInvalido = (l: LinhaDaCentral) =>
    l.itemId in digitados && digitados[l.itemId].trim() !== "" && problemaDoPreco(l, lerPreco(digitados[l.itemId])) !== null;
  const comPrecoInvalido = (base ?? []).filter(precoInvalido).length;
  // Com problema: preço digitado fora da regra, ou recusado na última gravação.
  const comProblema = (base ?? []).filter((l) => precoInvalido(l) || recados[l.itemId]?.ok === false);
  const semTabela = (base ?? []).filter((l) => l.situacao !== "fora" && l.precoTabela === null);

  function escolherVisao(tipo: Visao | null) {
    setPagina(0);
    if (tipo === null) {
      setVisao(null);
      return;
    }
    const ids =
      tipo === "recusados"
        ? falhas.map((f) => f.itemId)
        : (tipo === "prontos" ? paraGravar.map((p) => p.linha) : tipo === "problema" ? comProblema : semTabela).map((l) => l.itemId);
    setVisao({ tipo, ids: new Set(ids) });
  }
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
    // Em "Adicionar", pôr preço num anúncio já marca ele: só entra na gravação quem está marcado.
    if (aba === "adicionar" && texto.trim() !== "") setMarcados((m) => (m.has(itemId) ? m : new Set([...m, itemId])));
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
      setErro(`Digite o desconto na caixinha ao lado do botão (entre ${DESCONTO_MINIMO}% e ${DESCONTO_MAXIMO}%). Esse botão não grava: ele só calcula o preço promocional dos marcados.`);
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

  // Põe o preço da Tabela de Preços como preço promocional em todos os
  // marcados. Só preenche os campos: nada é gravado aqui. Quem não tem preço na
  // tabela fica sem preço, e quem tem a tabela fora da faixa que o Mercado Livre
  // aceita fica com o campo em vermelho e não entra na gravação.
  function usarTabelaNosMarcados() {
    let postos = 0;
    let foraDaRegra = 0;
    let semPreco = 0;
    const novo = { ...digitados };
    const mexidos = new Set<string>();
    for (const l of base ?? []) {
      if (!marcados.has(l.itemId) || l.situacao === "fora") continue;
      if (l.precoTabela === null) {
        semPreco++;
        continue;
      }
      novo[l.itemId] = emTexto(l.precoTabela);
      mexidos.add(l.itemId);
      postos++;
      if (problemaDoPreco(l, l.precoTabela) !== null) foraDaRegra++;
    }
    setDigitados(novo);
    setRecados((r) => Object.fromEntries(Object.entries(r).filter(([id]) => !mexidos.has(id))));
    setConfirmando(null);
    setErro(null);
    const partes = [`Preço da tabela colocado em ${postos} ${postos === 1 ? "anúncio" : "anúncios"}.`];
    if (foraDaRegra > 0) {
      partes.push(
        `Em ${foraDaRegra} a tabela fica fora do que o Mercado Livre aceita nesse anúncio: ${foraDaRegra === 1 ? "ele não entra" : "eles não entram"} na gravação (veja em “Com problema”).`
      );
    }
    if (semPreco > 0) partes.push(`${semPreco} ${semPreco === 1 ? "não tem" : "não têm"} preço na tabela e ${semPreco === 1 ? "ficou" : "ficaram"} sem preço.`);
    partes.push("Nada foi gravado ainda.");
    setAviso(partes.join(" "));
  }

  // Atualiza uma linha nas duas listas depois que o servidor respondeu. Em
  // "quem está fora", quem entrou na campanha sai da lista (deixou de estar fora).
  function trocarLinha(nova: LinhaDaCentral, tirarDosAchados = false) {
    const dentro = nova.situacao === "na_campanha" || nova.situacao === "programado";
    setAchados((lista) =>
      tirarDosAchados && dentro
        ? (lista?.filter((l) => l.itemId !== nova.itemId) ?? lista)
        : (lista?.map((l) => (l.itemId === nova.itemId ? nova : l)) ?? lista)
    );
    setNaCampanha((lista) => {
      if (!lista) return lista;
      const existe = lista.some((l) => l.itemId === nova.itemId);
      if (dentro) return existe ? lista.map((l) => (l.itemId === nova.itemId ? nova : l)) : [nova, ...lista];
      return lista.filter((l) => l.itemId !== nova.itemId);
    });
  }

  // Confere a margem de TODOS os que vão ser gravados antes de pedir a
  // confirmação. A tela só calcula a margem da página aberta; sem isso, numa
  // gravação de centenas a confirmação não saberia dizer quantos dão prejuízo.
  async function pedirGravacao() {
    if (lojaId === "" || paraGravar.length === 0) return;
    const loja = lojaId;
    const pedido = pedidoAtual.current;
    const faltam = paraGravar
      .filter((p) => !(chaveDaMargem(p.linha.itemId, p.preco) in margens))
      .map((p) => ({ itemId: p.linha.itemId, preco: p.preco }));
    if (faltam.length === 0) {
      setConfirmando("gravar");
      return;
    }
    comecarOperacaoLonga();
    setOcupado(true);
    setErro(null);
    try {
      for (let i = 0; i < faltam.length && !parar.current; i += LEVA_DE_MARGEM) {
        setAndamento({ tipo: "margem", feitos: i, total: faltam.length });
        const lista = await fetchMargens(loja, faltam.slice(i, i + LEVA_DE_MARGEM));
        if (pedido !== pedidoAtual.current) return;
        setMargens((atual) => {
          const novo = { ...atual };
          for (const m of lista) novo[chaveDaMargem(m.itemId, m.preco)] = m;
          return novo;
        });
      }
      // Parou no meio: não abre a confirmação.
      if (!parar.current) setConfirmando("gravar");
    } catch {
      // Sem a margem de todos ainda dá pra gravar: a confirmação diz quantos ficaram sem conferir.
      if (pedido === pedidoAtual.current) setConfirmando("gravar");
    } finally {
      setAndamento(null);
      if (pedido === pedidoAtual.current) setOcupado(false);
    }
  }

  // Tira da gravação os que ficariam com margem negativa (continuam na lista).
  function deixarPrejuizoDeFora() {
    const ids = new Set(paraGravar.filter(daPrejuizo).map((p) => p.linha.itemId));
    if (aba === "adicionar") setMarcados((m) => new Set([...m].filter((id) => !ids.has(id))));
    else setDigitados((d) => Object.fromEntries(Object.entries(d).filter(([id]) => !ids.has(id))));
    if (ids.size >= paraGravar.length) setConfirmando(null);
  }

  // Uma leva que não teve resposta (rede, tempo do servidor) é pedida de novo
  // uma vez. Repetir é seguro: o servidor relê cada anúncio antes de gravar, e
  // quem já entrou com esse preço volta como "já estava".
  async function enviarLeva(loja: number, promocao: string, leva: { itemId: string; preco: number }[]) {
    try {
      return await aplicarPrecos(loja, promocao, leva);
    } catch {
      await new Promise((r) => window.setTimeout(r, 3000));
      return await aplicarPrecos(loja, promocao, leva);
    }
  }

  async function gravar() {
    if (lojaId === "" || !promotionId || paraGravar.length === 0) return;
    const fila = paraGravar.map((p) => ({ itemId: p.linha.itemId, preco: p.preco }));
    const listaDeFora = aba === "adicionar" && modoBusca === "fora";
    comecarOperacaoLonga();
    setOcupado(true);
    setErro(null);
    setAviso(null);
    setConfirmando(null);
    setFalhas([]);
    setCopiou(false);
    setAndamento({ tipo: "gravando", feitos: 0, total: fila.length });
    let certos = 0;
    let recusados = 0;
    let enviados = 0;
    let sairamDaLista = 0;
    const novasFalhas: { itemId: string; erro: string }[] = [];
    try {
      for (let i = 0; i < fila.length && !parar.current; i += LEVA) {
        const leva = fila.slice(i, i + LEVA);
        const resultados = await enviarLeva(lojaId, promotionId, leva);
        enviados += leva.length;
        const novosRecados: Record<string, { ok: boolean; texto: string }> = {};
        const gravados: string[] = [];
        for (const r of resultados) {
          if (r.ok) {
            certos++;
            gravados.push(r.itemId);
            if (r.linha) {
              trocarLinha(r.linha, listaDeFora);
              if (listaDeFora && (r.linha.situacao === "na_campanha" || r.linha.situacao === "programado")) sairamDaLista++;
            }
            novosRecados[r.itemId] = {
              ok: true,
              texto: r.acao === "entrou" ? "Entrou na campanha." : r.acao === "alterou" ? "Preço alterado." : "Já estava com esse preço.",
            };
          } else {
            recusados++;
            novosRecados[r.itemId] = { ok: false, texto: r.erro ?? "Recusado." };
            novasFalhas.push({ itemId: r.itemId, erro: r.erro ?? "Recusado." });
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
        setAndamento({ tipo: "gravando", feitos: enviados, total: fila.length });
      }
      const naoEnviados = fila.length - enviados;
      const partes = [
        recusados === 0
          ? `${certos} ${certos === 1 ? "anúncio gravado" : "anúncios gravados"} no Mercado Livre.`
          : `${certos} ${certos === 1 ? "gravado" : "gravados"} e ${recusados} ${recusados === 1 ? "recusado" : "recusados"}.`,
      ];
      if (naoEnviados > 0) {
        partes.push(
          `Parei a seu pedido: ${naoEnviados} não ${naoEnviados === 1 ? "chegou a ser enviado e continua marcado" : "chegaram a ser enviados e continuam marcados"}.`
        );
      }
      setAviso(partes.join(" "));
    } catch (err) {
      setErro(
        `${err instanceof Error ? err.message : "Falha ao gravar."} ${certos > 0 ? `Antes da falha, ${certos} já tinham sido gravados.` : ""} Os que faltaram continuam marcados: é só gravar de novo.`
      );
    } finally {
      setFalhas(novasFalhas);
      if (sairamDaLista > 0) setFora((f) => (f ? { ...f, total: Math.max(0, f.total - sairamDaLista) } : f));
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
    comecarOperacaoLonga();
    setFalhas([]);
    setAndamento({ tipo: "gravando", feitos: 0, total: fila.length });
    let certos = 0;
    let recusados = 0;
    try {
      for (let i = 0; i < fila.length && !parar.current; i += LEVA) {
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
        setAndamento({ tipo: "gravando", feitos: Math.min(i + LEVA, fila.length), total: fila.length });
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
  function daPrejuizo(p: { linha: LinhaDaCentral; preco: number }): boolean {
    const m = margens[chaveDaMargem(p.linha.itemId, p.preco)];
    return m?.margem !== null && m?.margem !== undefined && m.margem < 0;
  }
  const comPrejuizo = paraGravar.filter(daPrejuizo).length;
  // Margem que não deu pra calcular: SKU sem custo na planilha, ou a conferência falhou.
  const semCusto = paraGravar.filter((p) => margens[chaveDaMargem(p.linha.itemId, p.preco)]?.margem === null).length;
  const semConferir = paraGravar.filter((p) => !(chaveDaMargem(p.linha.itemId, p.preco) in margens)).length;

  // Recusados da última gravação, juntos por motivo.
  const gruposDeFalha = useMemo(() => {
    const grupos = new Map<string, string[]>();
    for (const f of falhas) {
      const motivo = motivoSemNumeros(f.erro);
      grupos.set(motivo, [...(grupos.get(motivo) ?? []), f.itemId]);
    }
    return [...grupos].map(([motivo, ids]) => ({ motivo, ids })).sort((a, b) => b.ids.length - a.ids.length);
  }, [falhas]);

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
      {falhas.length > 0 && (
        <div className="rp-faixa rp-faixa-erro" role="alert">
          <div className="cp-falhas">
            <strong>
              {falhas.length === 1
                ? "1 anúncio não foi gravado. Ele continua na lista, marcado, com o motivo nele."
                : `${falhas.length} anúncios não foram gravados. Eles continuam na lista, marcados, com o motivo em cada um.`}
            </strong>
            <ul>
              {gruposDeFalha.slice(0, 6).map((g) => (
                <li key={g.motivo}>
                  <b>{g.ids.length}</b> · {g.motivo}{" "}
                  <small>
                    {g.ids.slice(0, 4).join(", ")}
                    {g.ids.length > 4 ? ` e mais ${g.ids.length - 4}` : ""}
                  </small>
                </li>
              ))}
              {gruposDeFalha.length > 6 && <li>e mais {gruposDeFalha.length - 6} motivos diferentes</li>}
            </ul>
            <div className="cp-acoes">
              <button type="button" className="rp-botao" onClick={() => escolherVisao("recusados")} disabled={ocupado}>
                Ver só esses na lista
              </button>
              <button
                type="button"
                className="rp-botao"
                onClick={() => {
                  void navigator.clipboard?.writeText(falhas.map((f) => f.itemId).join("\n"));
                  setCopiou(true);
                }}
              >
                {copiou ? "Códigos copiados" : "Copiar os códigos"}
              </button>
            </div>
          </div>
          <button type="button" className="rp-faixa-fechar" onClick={() => setFalhas([])} aria-label="Fechar o aviso">
            ×
          </button>
        </div>
      )}
      {andamento && (
        <div className="rp-faixa rp-faixa-aviso" role="status">
          <span>
            {andamento.tipo === "gravando"
              ? `Gravando no Mercado Livre: ${andamento.feitos} de ${andamento.total}. Não feche esta tela.`
              : andamento.tipo === "lendo"
                ? `Lendo os anúncios que estão fora: ${andamento.feitos.toLocaleString("pt-BR")} de ${andamento.total.toLocaleString("pt-BR")}. Pode levar alguns minutos; não feche esta tela.`
                : `Conferindo a margem de cada um antes de gravar: ${andamento.feitos} de ${andamento.total}.`}
          </span>
          <button type="button" className="rp-botao" onClick={pedirParada} disabled={parando}>
            {parando ? "Parando…" : "Parar"}
          </button>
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
                      {fora.emOutraCampanha > 0 && (
                        <small className="cp-recado">
                          Outros {fora.emOutraCampanha.toLocaleString("pt-BR")} já estão em outra campanha da loja e não aparecem nesta lista.
                        </small>
                      )}
                      {fora.proxima < fora.paginas && (
                        <small className="cp-recado">Pra marcar todos de uma vez, clique em “Carregar todos” antes.</small>
                      )}
                      {descontoDaCampanha !== null && (
                        <small className="cp-recado">
                          O desconto mais comum entre os que já estão nela é {descontoDaCampanha}%. Confira a margem de cada um antes de colocar.
                        </small>
                      )}
                    </span>
                  )}
                  {fora !== null && (
                    <span className="cp-acoes">
                      {fora.proxima < fora.paginas && (
                        <>
                          <button type="button" className="rp-botao" onClick={() => void carregarFora(fora.proxima)} disabled={ocupado}>
                            Carregar mais 50
                          </button>
                          <button type="button" className="rp-botao" onClick={() => void carregarTodos()} disabled={ocupado}>
                            Carregar todos
                          </button>
                        </>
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
                  placeholder={
                    modoBusca === "sku"
                      ? "SKU inteiro ou só o começo: RESIFLEX-18KG- traz todas as cores"
                      : "Parte do título, ex.: manta líquida resiflex"
                  }
                  value={textoBusca}
                  onChange={(e) => setTextoBusca(e.target.value)}
                  aria-label={modoBusca === "sku" ? "SKU" : "Título"}
                />
              )}
              {modoBusca !== "fora" && (
                <button type="submit" className="rp-botao rp-botao-primario" disabled={ocupado || !textoBusca.trim()}>
                  {ocupado && modoBusca === "sku" ? "Procurando…" : "Procurar"}
                </button>
              )}
              {modoBusca === "sku" && (
                <small className="rp-mudo cp-nota-do-sku">
                  Digite o SKU até antes da cor pra trazer todas as cores. A primeira busca da loja leva de 1 a 2 minutos (o painel lê o SKU de todos os
                  anúncios); as seguintes, uns 20 segundos.
                </small>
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
                <span className="rp-mudo">Preço dos marcados:</span>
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
                <button
                  type="button"
                  className="rp-botao"
                  onClick={aplicarDescontoEmMassa}
                  disabled={marcados.size === 0 || ocupado || !descontoEmMassa.trim()}
                  title="Calcula o preço promocional dos marcados com o desconto digitado na caixinha. Não grava nada."
                >
                  Dar esse desconto
                </button>
                <button
                  type="button"
                  className="rp-botao"
                  onClick={usarTabelaNosMarcados}
                  disabled={marcados.size === 0 || ocupado}
                  title="Coloca o preço da Tabela de Preços como preço promocional em todos os marcados. Não grava nada."
                >
                  Usar o preço da tabela
                </button>
              </div>

              <div className="cp-barra cp-visoes">
                <span className="rp-mudo">Mostrar:</span>
                {(
                  [
                    [null, "Todos", base.length],
                    ["prontos", "Prontos pra gravar", paraGravar.length],
                    ["problema", "Com problema", comProblema.length],
                    ["sem_tabela", "Sem preço de tabela", semTabela.length],
                    ...(falhas.length > 0 ? [["recusados", "Recusados na gravação", falhas.length]] : []),
                  ] as [Visao | null, string, number][]
                ).map(([tipo, rotulo, quantos]) => (
                  <button
                    key={rotulo}
                    type="button"
                    className={`rp-chip ${(visao?.tipo ?? null) === tipo ? "rp-chip-ativo" : ""}`}
                    onClick={() => escolherVisao(tipo)}
                  >
                    {rotulo}
                    <span>{quantos.toLocaleString("pt-BR")}</span>
                  </button>
                ))}
              </div>

              {aba === "adicionar" && cortou && (
                <p className="rp-mudo cp-nota">
                  {corte && corte.total > corte.limite
                    ? `A busca achou ${corte.total} anúncios e mostra os ${corte.limite} primeiros. Escreva um pouco mais pra ver os outros.`
                    : `A busca achou mais de ${corte?.limite ?? 100} anúncios e mostra os ${corte?.limite ?? 100} primeiros. Refine a busca pra ver os outros.`}
                </p>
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
                            // Mexe só nos que estão no filtro/recorte de agora; os outros ficam como estavam.
                            const ligar = e.target.checked;
                            setMarcados((m) => {
                              const novo = new Set(m);
                              for (const l of marcaveis) {
                                if (ligar) novo.add(l.itemId);
                                else novo.delete(l.itemId);
                              }
                              return novo;
                            });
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

              <div className="cp-barra rp-barra-massa" ref={setBarraDeGravar}>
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
                          {comPrejuizo} {comPrejuizo === 1 ? "fica" : "ficam"} com margem estimada negativa.{" "}
                        </b>
                      )}
                      {comPrejuizo === 0 && semCusto === 0 && semConferir === 0 && "Nenhum fica com margem estimada negativa. "}
                      {semCusto > 0 && `${semCusto} sem custo na planilha (margem não calculada). `}
                      {semConferir > 0 && `Não consegui conferir a margem de ${semConferir}. `}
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
                      {comPrejuizo > 0 && (
                        <button type="button" className="rp-botao" onClick={deixarPrejuizoDeFora} disabled={ocupado}>
                          Deixar de fora {comPrejuizo === 1 ? "o que dá" : `os ${comPrejuizo} que dão`} prejuízo
                        </button>
                      )}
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
                      onClick={() => void pedirGravacao()}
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
                      <small className="rp-mudo">
                        Ponha o preço promocional nos anúncios (clicando no valor da coluna Tabela, digitando, ou pelos botões lá de cima) e
                        depois clique aqui pra gravar.
                      </small>
                    )}
                  </>
                )}
              </div>
            </div>
          )}
        </>
      )}

      {base !== null && !barraNaTela && !confirmando && (andamento !== null || paraGravar.length > 0 || paraTirar.length > 0) && (
        <div className="cp-flutuante" role="status">
          {andamento ? (
            <span>
              {andamento.tipo === "gravando" ? "Gravando" : andamento.tipo === "lendo" ? "Lendo os anúncios" : "Conferindo a margem"}:{" "}
              {andamento.feitos.toLocaleString("pt-BR")} de {andamento.total.toLocaleString("pt-BR")}
            </span>
          ) : (
            <>
              {paraGravar.length > 0 && (
                <>
                  <span>
                    {paraGravar.length} {paraGravar.length === 1 ? "pronto" : "prontos"} pra gravar
                  </span>
                  <button type="button" className="rp-botao rp-botao-primario" onClick={() => void pedirGravacao()} disabled={ocupado}>
                    {aba === "adicionar" ? "Colocar na campanha" : "Gravar preços"}
                  </button>
                </>
              )}
              {aba === "campanha" && paraTirar.length > 0 && (
                <button type="button" className="rp-botao" onClick={() => setConfirmando("tirar")} disabled={ocupado}>
                  Tirar da campanha ({paraTirar.length})
                </button>
              )}
            </>
          )}
        </div>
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
