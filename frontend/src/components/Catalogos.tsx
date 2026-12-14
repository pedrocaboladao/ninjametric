import { useEffect, useRef, useState } from "react";
import { fetchLojas, type Loja } from "../api/lojas";
import { fetchCampanhas, type CampanhaDaCentral } from "../api/centralPromocoes";
import {
  fetchMapa,
  atualizarMapa,
  fetchOQueFalta,
  fetchPrevia,
  entrarNoCatalogo,
  fetchHistoricoDeEntradas,
  fetchTudoQueFalta,
  fetchConferencia,
  fetchPendencias,
  reconhecerPelaMetade,
  colocarNaCampanha,
  fetchPesos,
  corrigirPesos,
  type PesoConferido,
  type PendenciasDasEntradas,
  type ConferenciaDasEntradas,
  type EstadoDoMapa,
  type ListaDoQueFalta,
  type PaginaQueFalta,
  type MargemDaEntrada,
  type ResultadoDaEntrada,
  type EntradaNoHistorico,
  type TipoDeAnuncio,
} from "../api/catalogos";
import "./Repricing.css";
import "./ExcluirAnuncios.css";
import "./Catalogos.css";

// Catálogos: as páginas de catálogo do Mercado Livre em que alguma loja do
// grupo vende e a loja escolhida ainda não. "Entrar no catálogo" cria um
// anúncio NOVO da loja naquela página, um por vez, com confirmação. Nenhum
// anúncio que já existe é mexido.

const moeda = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
// Preço cheio sugerido: tabela + 20%, terminando em ,90 (mesma conta do modo
// "Abrir espaço pra promoção" da aba Preço).
const ACIMA_DA_TABELA = 1.2;
// Estoque com que todo anúncio de catálogo nasce (regra do dono, 13/12/2026).
const ESTOQUE_PADRAO = 5000;
// Anúncios criados ao mesmo tempo na entrada em massa.
const EM_PARALELO_NO_LOTE = 2;
const MAXIMO_DO_LOTE = 2000;
// As lojas do dono (as mesmas do Raio-x): atalho do filtro "sem as minhas lojas".
const MINHAS_LOJAS = [1, 2, 3, 4];

const NOME_DO_STATUS: Record<string, string> = { active: "ativo", paused: "pausado", closed: "encerrado", under_review: "em revisão", inactive: "inativo" };
const NOME_DA_DISPUTA: Record<string, string> = {
  winning: "ganhando",
  sharing_first_place: "dividindo o 1º lugar",
  competing: "competindo",
  listed: "fora da disputa",
};

interface Lote {
  feitos: number;
  total: number;
  criados: number;
  naCampanha: number;
  comCampanha: boolean;
  fora: Array<{ produtoId: string; sku: string | null; motivo: string }>;
  rodando: boolean;
  parou: boolean;
  // O servidor do painel saiu do ar no meio (publicação): o lote espera ele voltar.
  esperando?: boolean;
}

// O pedido não chegou ao painel, ou o painel estava reiniciando.
function servidorFora(motivo: string): boolean {
  return /^Erro 50[234]$/.test(motivo) || /failed to fetch|networkerror|load failed/i.test(motivo);
}

const NOME_DO_TIPO: Record<string, string> = { gold_special: "Clássico", gold_pro: "Premium" };

function terminarEmNoventa(valor: number): number {
  return Math.round((Math.ceil(valor - 0.9 - 1e-9) + 0.9) * 100) / 100;
}

function numero(texto: string): number | null {
  const n = Number(texto.trim().replace(/\./g, "").replace(",", "."));
  return texto.trim() !== "" && Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null;
}

function emTexto(valor: number): string {
  return valor.toFixed(2).replace(".", ",");
}

// Regra do dono pra catálogo (13/12/2026): o preço de entrada é SEMPRE o da
// tabela de Clássico, mesmo quando o anúncio é Premium. Na página de catálogo
// todo mundo disputa o mesmo lugar, e quem entra com o preço de Premium já
// entra mais caro que quem usou o de Clássico.
function tabelaDoCatalogo(l: PaginaQueFalta): number | null {
  return l.tabelaClassico;
}

function peso(gramas: number | null): string {
  if (gramas === null) return "sem peso cadastrado";
  return gramas >= 1000 ? `${(gramas / 1000).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} kg` : `${gramas} g`;
}

interface Formulario {
  tipo: TipoDeAnuncio;
  precoCheio: string;
  naCampanha: boolean;
  promotionId: string;
  precoPromocional: string;
  estoque: string;
  aceitouPrejuizo: boolean;
}

export function Catalogos() {
  const [lojas, setLojas] = useState<Loja[]>([]);
  const [lojaId, setLojaId] = useState<number | "">("");
  const [mapa, setMapa] = useState<EstadoDoMapa | null>(null);
  const [verLojas, setVerLojas] = useState(false);
  const [lista, setLista] = useState<ListaDoQueFalta | null>(null);
  const [busca, setBusca] = useState("");
  const [carregando, setCarregando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [campanhas, setCampanhas] = useState<CampanhaDaCentral[]>([]);
  const [aberta, setAberta] = useState<string | null>(null);
  const [form, setForm] = useState<Formulario | null>(null);
  const [margem, setMargem] = useState<MargemDaEntrada | null>(null);
  const [erroDaMargem, setErroDaMargem] = useState<string | null>(null);
  const [gravando, setGravando] = useState(false);
  const [erroDaEntrada, setErroDaEntrada] = useState<string | null>(null);
  const [feitas, setFeitas] = useState<Record<string, ResultadoDaEntrada>>({});
  const [historico, setHistorico] = useState<EntradaNoHistorico[]>([]);
  // Entrada em massa.
  const [loteQuantos, setLoteQuantos] = useState("50");
  const [loteCampanha, setLoteCampanha] = useState("");
  const [loteConfirmando, setLoteConfirmando] = useState(false);
  const [lote, setLote] = useState<Lote | null>(null);
  const pararLote = useRef(false);
  // Conferência do lucro dos que entraram.
  const [conferencia, setConferencia] = useState<ConferenciaDasEntradas | null>(null);
  const [conferindo, setConferindo] = useState(false);
  // Lojas cujas páginas a pessoa não quer: página em que uma delas já vende sai da lista.
  const [lojasDeFora, setLojasDeFora] = useState<number[]>([]);
  // Entradas que ficaram pela metade na loja escolhida (ver o quadro na tela).
  const [pendencias, setPendencias] = useState<PendenciasDasEntradas | null>(null);
  const [acertando, setAcertando] = useState<string | null>(null);
  const [acerto, setAcerto] = useState<{ texto: string; motivos: Array<[string, number]> } | null>(null);
  const [confirmandoCampanha, setConfirmandoCampanha] = useState(false);
  const pararAcerto = useRef(false);
  // Peso da embalagem dos anúncios criados por aqui, contra o peso do SKU.
  const [pesos, setPesos] = useState<PesoConferido[] | null>(null);
  const [andamentoDosPesos, setAndamentoDosPesos] = useState<string | null>(null);
  const [confirmandoPesos, setConfirmandoPesos] = useState(false);
  const [resultadoDosPesos, setResultadoDosPesos] = useState<{ texto: string; motivos: Array<[string, number]> } | null>(null);
  const pararPesos = useRef(false);
  const pedidoAtual = useRef(0);
  const pedidoDaMargem = useRef(0);

  const lojaNome = lojas.find((l) => l.id === lojaId)?.nome ?? "";
  const lojaNoMapa = mapa?.lojas.find((l) => l.lojaId === lojaId) ?? null;
  const mapaPronto = mapa !== null && mapa.montadoEm !== null && mapa.montando === null;

  function recarregarHistorico() {
    fetchHistoricoDeEntradas().then(setHistorico).catch(() => undefined);
    recarregarPendencias(lojaId);
  }

  function recarregarPendencias(loja: number | "") {
    if (loja === "") {
      setPendencias(null);
      return;
    }
    fetchPendencias(loja)
      .then(setPendencias)
      .catch(() => undefined);
  }

  // Confere, em levas, o peso da embalagem dos anúncios criados na loja. Só leitura.
  async function conferirPesos() {
    if (lojaId === "") return;
    const loja = lojaId;
    setResultadoDosPesos(null);
    setConfirmandoPesos(false);
    pararPesos.current = false;
    const lidos: PesoConferido[] = [];
    let depoisDe = 0;
    try {
      for (;;) {
        setAndamentoDosPesos(`Conferindo o peso dos anúncios criados: ${lidos.length} lidos…`);
        const leva = await fetchPesos(loja, depoisDe);
        lidos.push(...leva.linhas);
        depoisDe = leva.ultimoId;
        if (leva.restam === 0 || leva.linhas.length === 0 || pararPesos.current) break;
      }
      setPesos(lidos);
    } catch (err) {
      setPesos(lidos.length > 0 ? lidos : null);
      setResultadoDosPesos({ texto: err instanceof Error ? err.message : "Falha ao conferir o peso dos anúncios.", motivos: [] });
    } finally {
      setAndamentoDosPesos(null);
    }
  }

  // Corrige, de 5 em 5, os anúncios com peso que não bate com o SKU.
  async function corrigirOsPesos() {
    if (lojaId === "" || !pesos) return;
    const loja = lojaId;
    const alvo = pesos.filter((p) => p.situacao === "errado" && p.novo !== null);
    setConfirmandoPesos(false);
    setResultadoDosPesos(null);
    pararPesos.current = false;
    let corrigidos = 0;
    let vistos = 0;
    const motivos = new Map<string, number>();
    const certos = new Set<number>();
    let falha: string | null = null;
    try {
      for (let i = 0; i < alvo.length && !pararPesos.current; i += 5) {
        setAndamentoDosPesos(`Corrigindo o peso: ${vistos} de ${alvo.length}. Não feche esta tela.`);
        const feitos = await corrigirPesos(
          loja,
          alvo.slice(i, i + 5).map((p) => p.entradaId)
        );
        for (const f of feitos) {
          vistos++;
          if (f.ok) {
            corrigidos++;
            certos.add(f.entradaId);
          } else motivos.set(f.erro ?? "sem resposta", (motivos.get(f.erro ?? "sem resposta") ?? 0) + 1);
        }
      }
    } catch (err) {
      falha = err instanceof Error ? err.message : "Falha ao corrigir o peso.";
    }
    setAndamentoDosPesos(null);
    setPesos((antes) => (antes ? antes.map((p) => (certos.has(p.entradaId) && p.novo ? { ...p, situacao: "certo" as const, pesoAtualGramas: p.novo.pesoGramas, medidasAtuais: p.novo.medidas, novo: null } : p)) : antes));
    setResultadoDosPesos({
      texto: `${corrigidos} de ${vistos} ficaram com o peso do SKU.` + (vistos < alvo.length ? ` Parei antes do fim: faltaram ${alvo.length - vistos}.` : "") + (falha ? ` ${falha}` : ""),
      motivos: [...motivos.entries()].sort((a, b) => b[1] - a[1]),
    });
  }

  // Acha no Mercado Livre os anúncios que nasceram e o painel anotou como falha.
  async function reconhecer() {
    if (lojaId === "") return;
    setAcertando("Procurando os anúncios criados no Mercado Livre…");
    setAcerto(null);
    try {
      const r = await reconhecerPelaMetade(lojaId);
      setPendencias(r.pendencias);
      setAcerto({
        texto:
          (r.reconhecidas + r.adotadas === 0 && r.naoAchadas === 0
            ? "Não achei nenhum anúncio criado sem anotação."
            : `Anotei no histórico ${r.reconhecidas + r.adotadas} ${r.reconhecidas + r.adotadas === 1 ? "anúncio criado" : "anúncios criados"} que estavam sem anotação.`) +
          (r.naoAchadas > 0 ? ` ${r.naoAchadas} não apareceram na busca do Mercado Livre: tente de novo daqui a alguns minutos.` : ""),
        motivos: [],
      });
      fetchHistoricoDeEntradas().then(setHistorico).catch(() => undefined);
    } catch (err) {
      setAcerto({ texto: err instanceof Error ? err.message : "Falha ao reconhecer os anúncios criados.", motivos: [] });
    } finally {
      setAcertando(null);
    }
  }

  // Coloca na campanha, em levas, os anúncios criados que ficaram de fora.
  async function porNaCampanha() {
    if (lojaId === "" || !pendencias) return;
    const total = pendencias.foraDaCampanha;
    setConfirmandoCampanha(false);
    setAcerto(null);
    pararAcerto.current = false;
    let entraram = 0;
    let vistos = 0;
    let depoisDe = 0;
    const motivos = new Map<string, number>();
    let falha: string | null = null;
    try {
      for (;;) {
        setAcertando(`Colocando na campanha: ${vistos} de ${total}. Não feche esta tela.`);
        const leva = await colocarNaCampanha(lojaId, depoisDe);
        for (const f of leva.feitos) {
          vistos++;
          if (f.ok) entraram++;
          else motivos.set(f.erro ?? "sem resposta", (motivos.get(f.erro ?? "sem resposta") ?? 0) + 1);
        }
        depoisDe = leva.ultimoId;
        if (leva.restam === 0 || leva.feitos.length === 0 || pararAcerto.current) break;
      }
    } catch (err) {
      falha = err instanceof Error ? err.message : "Falha ao colocar na campanha.";
    }
    setAcertando(null);
    setAcerto({
      texto:
        `${entraram} de ${vistos} entraram na campanha.` +
        (vistos < total ? ` Parei antes do fim: faltou ver ${total - vistos}.` : "") +
        (falha ? ` ${falha}` : ""),
      motivos: [...motivos.entries()].sort((a, b) => b[1] - a[1]),
    });
    recarregarPendencias(lojaId);
    fetchHistoricoDeEntradas().then(setHistorico).catch(() => undefined);
  }

  useEffect(() => {
    fetchLojas()
      .then(setLojas)
      .catch(() => setErro("Não consegui carregar as lojas."));
    fetchMapa()
      .then(setMapa)
      .catch((err) => setErro(err instanceof Error ? err.message : "Não consegui ler o mapa dos catálogos."));
    recarregarHistorico();
  }, []);

  // Enquanto o mapa do grupo está sendo montado, acompanha.
  const montando = mapa?.montando !== null && mapa?.montando !== undefined;
  useEffect(() => {
    if (!montando) return;
    const id = window.setInterval(() => {
      fetchMapa().then(setMapa).catch(() => undefined);
    }, 3000);
    return () => window.clearInterval(id);
  }, [montando]);

  async function carregar(loja: number, pagina: number, termo: string, fora: number[] = lojasDeFora) {
    const pedido = ++pedidoAtual.current;
    setCarregando(true);
    setErro(null);
    fecharEntrada();
    try {
      const nova = await fetchOQueFalta(loja, pagina, termo, fora);
      if (pedido === pedidoAtual.current) setLista(nova);
    } catch (err) {
      if (pedido === pedidoAtual.current) {
        setLista(null);
        setErro(err instanceof Error ? err.message : "Falha ao listar as páginas que faltam.");
      }
    } finally {
      if (pedido === pedidoAtual.current) setCarregando(false);
    }
  }

  // A lista só existe com o mapa pronto: carrega quando os dois estão prontos.
  useEffect(() => {
    if (lojaId !== "" && mapaPronto) void carregar(lojaId, 0, busca.trim());
    // A busca é enviada pelo botão; aqui só reage à loja e ao mapa.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lojaId, mapaPronto, mapa?.montadoEm]);

  function escolherLoja(valor: string) {
    const nova = valor ? Number(valor) : "";
    setLojaId(nova);
    setLista(null);
    setFeitas({});
    setCampanhas([]);
    setBusca("");
    setLojasDeFora([]);
    setLote(null);
    setLoteCampanha("");
    setLoteConfirmando(false);
    setPendencias(null);
    setAcerto(null);
    setConfirmandoCampanha(false);
    setPesos(null);
    setResultadoDosPesos(null);
    setConfirmandoPesos(false);
    recarregarPendencias(nova);
    fecharEntrada();
    if (nova === "") {
      pedidoAtual.current++;
      return;
    }
    fetchCampanhas(nova)
      .then((c) => {
        const noAr = c.filter((x) => x.status === "started");
        setCampanhas(noAr);
        setLoteCampanha(noAr[0]?.promotionId ?? "");
      })
      .catch(() => setCampanhas([]));
  }

  // Entrada em massa: as N primeiras páginas da lista, uma atrás da outra, cada
  // uma pelo mesmo caminho (e pelas mesmas travas) do botão. Regras do dono: o
  // tipo é o do anúncio copiado, o preço é o de Clássico, o estoque é 5.000.
  // Margem negativa não tem confirmação aqui: o servidor recusa e ela fica de fora.
  async function entrarEmMassa() {
    if (lojaId === "") return;
    const quantos = Number(loteQuantos);
    if (!Number.isInteger(quantos) || quantos < 1) return;
    const loja = lojaId;
    const campanha = loteCampanha;
    setLoteConfirmando(false);
    setErro(null);
    fecharEntrada();
    pararLote.current = false;
    setGravando(true);
    const estado: Lote = { feitos: 0, total: 0, criados: 0, naCampanha: 0, comCampanha: campanha !== "", fora: [], rodando: true, parou: false };
    try {
      // Página em que o Mercado Livre já recusou a loja (punição) não entra no lote: seria recusada de novo.
      const itens = (await fetchTudoQueFalta(loja, lojasDeFora)).itens
        .filter((i) => !feitas[i.produtoId] && !i.bloqueada)
        .slice(0, Math.min(quantos, MAXIMO_DO_LOTE));
      estado.total = itens.length;
      setLote({ ...estado });
      let proximo = 0;
      // Publicação no meio do lote reinicia o servidor: os pedidos voltam com
      // "Erro 502" e o mapa do grupo some da memória. Em 14/12/2026 isso queimou
      // 822 páginas da Hangar em um minuto. Agora o lote espera o servidor
      // voltar e o mapa ficar pronto (pedir o mapa já põe ele pra montar) e
      // segue. Vinte minutos sem voltar, para.
      let voltando: Promise<boolean> | null = null;
      const esperarOServidor = (): Promise<boolean> => {
        if (!voltando) {
          estado.esperando = true;
          setLote({ ...estado, fora: [...estado.fora] });
          voltando = (async () => {
            const limite = Date.now() + 20 * 60 * 1000;
            while (Date.now() < limite && !pararLote.current) {
              await new Promise((r) => setTimeout(r, 10000));
              try {
                const m = await fetchMapa();
                if (m.montadoEm !== null && m.montando === null) return true;
              } catch {
                // ainda fora do ar
              }
            }
            return false;
          })().finally(() => {
            voltando = null;
            estado.esperando = false;
            setLote({ ...estado, fora: [...estado.fora] });
          });
        }
        return voltando;
      };
      const trabalhar = async () => {
        while (proximo < itens.length && !pararLote.current) {
          const it = itens[proximo++];
          // Mapa ainda montando depois de um reinício: o pedido foi recusado
          // antes de chegar ao Mercado Livre, então a mesma página é tentada de novo.
          for (let tentativa = 0; ; tentativa++) {
          try {
            const r = await entrarNoCatalogo({
              lojaId: loja,
              produtoId: it.produtoId,
              modeloLojaId: it.modeloLojaId,
              modeloItemId: it.modeloItemId,
              tipo: it.tipo,
              precoCheio: campanha ? terminarEmNoventa(it.tabelaClassico * ACIMA_DA_TABELA) : it.tabelaClassico,
              estoque: ESTOQUE_PADRAO,
              promotionId: campanha || null,
              precoPromocional: campanha ? it.tabelaClassico : null,
              confirmouMargemNegativa: false,
            });
            estado.criados++;
            if (r.entrouNaCampanha) estado.naCampanha++;
            setFeitas((antes) => ({ ...antes, [it.produtoId]: r }));
          } catch (err) {
            const motivo = err instanceof Error ? err.message : "Falha ao entrar no catálogo.";
            if (/mapa dos catálogos do grupo ainda não foi montado/.test(motivo) && tentativa < 2) {
              if (await esperarOServidor()) continue;
              pararLote.current = true;
            }
            if (servidorFora(motivo)) {
              // O pedido pode ter morrido no meio: não dá pra saber se o anúncio
              // nasceu, então esta página NÃO é tentada de novo nesta rodada.
              estado.fora.push({
                produtoId: it.produtoId,
                sku: it.sku,
                motivo: "O servidor do painel reiniciou no meio desta página. Não tentei de novo agora, pra não arriscar anúncio repetido: ela volta na próxima rodada.",
              });
              if (!(await esperarOServidor())) pararLote.current = true;
            } else {
              estado.fora.push({ produtoId: it.produtoId, sku: it.sku, motivo });
            }
          }
          break;
          }
          estado.feitos++;
          setLote({ ...estado, fora: [...estado.fora] });
        }
      };
      await Promise.all(Array.from({ length: EM_PARALELO_NO_LOTE }, trabalhar));
    } catch (err) {
      setErro(err instanceof Error ? err.message : "Falha na entrada em massa.");
    } finally {
      estado.rodando = false;
      estado.parou = pararLote.current && estado.feitos < estado.total;
      setLote({ ...estado, fora: [...estado.fora] });
      setGravando(false);
      recarregarHistorico();
    }
  }

  async function conferir() {
    setConferindo(true);
    setErro(null);
    try {
      setConferencia(await fetchConferencia(lojaId));
    } catch (err) {
      setErro(err instanceof Error ? err.message : "Falha ao conferir os anúncios que entraram.");
    } finally {
      setConferindo(false);
    }
  }

  function trocarLojasDeFora(novas: number[]) {
    setLojasDeFora(novas);
    setLote(null);
    setLoteConfirmando(false);
    if (lojaId !== "") void carregar(lojaId, 0, busca.trim(), novas);
  }

  function fecharEntrada() {
    setAberta(null);
    setForm(null);
    setMargem(null);
    setErroDaMargem(null);
    setErroDaEntrada(null);
  }

  function abrirEntrada(l: PaginaQueFalta) {
    const tipo: TipoDeAnuncio = l.modelo.tipo === "gold_pro" ? "gold_pro" : "gold_special";
    const tabela = tabelaDoCatalogo(l);
    setAberta(l.produtoId);
    setMargem(null);
    setErroDaMargem(null);
    setErroDaEntrada(null);
    setForm({
      tipo,
      // Sem campanha na loja o comprador paga o preço cheio: aí ele já nasce na tabela.
      precoCheio: tabela ? emTexto(campanhas.length > 0 ? terminarEmNoventa(tabela * ACIMA_DA_TABELA) : tabela) : "",
      naCampanha: campanhas.length > 0 && tabela !== null,
      promotionId: campanhas[0]?.promotionId ?? "",
      precoPromocional: tabela ? emTexto(tabela) : "",
      estoque: String(ESTOQUE_PADRAO),
      aceitouPrejuizo: false,
    });
  }

  // Trocar o tipo não mexe no preço (é sempre o de Clássico); só a taxa muda, e
  // a margem é refeita sozinha.
  function trocarTipo(tipo: TipoDeAnuncio) {
    if (!form) return;
    setForm({ ...form, tipo, aceitouPrejuizo: false });
  }

  const linhaAberta = lista?.linhas.find((l) => l.produtoId === aberta) ?? null;
  const precoCheio = form ? numero(form.precoCheio) : null;
  const precoPromocional = form?.naCampanha ? numero(form.precoPromocional) : null;
  // O preço que o comprador vai pagar: o promocional, se entrar na campanha.
  const precoDoComprador = form?.naCampanha ? precoPromocional : precoCheio;
  const estoque = form && /^\d+$/.test(form.estoque.trim()) ? Number(form.estoque.trim()) : null;

  // Margem estimada no preço que o comprador vai pagar, refeita quando o preço
  // ou o tipo mudam (com uma pausa pra não pedir a cada tecla).
  useEffect(() => {
    if (!linhaAberta || !form || lojaId === "" || precoDoComprador === null) {
      setMargem(null);
      return;
    }
    const pedido = ++pedidoDaMargem.current;
    setErroDaMargem(null);
    const id = window.setTimeout(() => {
      fetchPrevia({
        lojaId,
        produtoId: linhaAberta.produtoId,
        modeloLojaId: linhaAberta.modelo.lojaId,
        modeloItemId: linhaAberta.modelo.itemId,
        tipo: form.tipo,
        preco: precoDoComprador,
      })
        .then((m) => pedido === pedidoDaMargem.current && setMargem(m))
        .catch((err) => {
          if (pedido !== pedidoDaMargem.current) return;
          setMargem(null);
          setErroDaMargem(err instanceof Error ? err.message : "Não consegui calcular a margem.");
        });
    }, 600);
    return () => window.clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [aberta, form?.tipo, precoDoComprador, lojaId]);

  const margemDoPrecoAtual = margem !== null && precoDoComprador !== null && Math.abs(margem.preco - precoDoComprador) < 0.005 ? margem : null;
  const daPrejuizo = margemDoPrecoAtual?.margem !== null && margemDoPrecoAtual?.margem !== undefined && margemDoPrecoAtual.margem < 0;
  const promocionalAlto = form?.naCampanha === true && precoCheio !== null && precoPromocional !== null && precoPromocional > precoCheio * 0.95 + 0.005;

  const problemaDoForm = !form
    ? "—"
    : precoCheio === null
      ? "Digite o preço cheio."
      : estoque === null || estoque < 1 || estoque > 9999
        ? "Digite o estoque (de 1 a 9999)."
        : form.naCampanha && !form.promotionId
          ? "Escolha a campanha."
          : form.naCampanha && precoPromocional === null
            ? "Digite o preço promocional."
            : promocionalAlto
              ? "O preço promocional precisa ficar pelo menos 5% abaixo do preço cheio."
              : margemDoPrecoAtual === null
                ? (erroDaMargem ?? "Calculando a margem…")
                : daPrejuizo && !form.aceitouPrejuizo
                  ? "A margem estimada é negativa: marque a caixinha se quiser criar mesmo assim."
                  : null;

  async function entrar() {
    if (!linhaAberta || !form || lojaId === "" || precoCheio === null || estoque === null || problemaDoForm !== null) return;
    setGravando(true);
    setErroDaEntrada(null);
    try {
      const resultado = await entrarNoCatalogo({
        lojaId,
        produtoId: linhaAberta.produtoId,
        modeloLojaId: linhaAberta.modelo.lojaId,
        modeloItemId: linhaAberta.modelo.itemId,
        tipo: form.tipo,
        precoCheio,
        estoque,
        promotionId: form.naCampanha ? form.promotionId : null,
        precoPromocional: form.naCampanha ? precoPromocional : null,
        confirmouMargemNegativa: form.aceitouPrejuizo,
      });
      setFeitas((antes) => ({ ...antes, [linhaAberta.produtoId]: resultado }));
      fecharEntrada();
      recarregarHistorico();
    } catch (err) {
      setErroDaEntrada(err instanceof Error ? err.message : "Falha ao entrar no catálogo.");
      recarregarHistorico();
    } finally {
      setGravando(false);
    }
  }

  function motivoDeNaoEntrar(l: PaginaQueFalta): string | null {
    if (l.erro) return `Não consegui ler o anúncio de modelo: ${l.erro}`;
    if (l.modelo.comVariacoes) return "O anúncio de modelo tem variações dentro: por aqui não dá.";
    if (!l.sku) return "O anúncio de modelo está sem SKU: sem ele não sei o preço de tabela.";
    if (l.tabelaClassico === null) return "SKU sem preço de Clássico na Tabela de Preços.";
    return null;
  }

  const lojasComErro = mapa?.lojas.filter((l) => l.erro) ?? [];
  const lojasNoTeto = mapa?.lojas.filter((l) => l.noTeto) ?? [];
  const colunas = 7;
  const loteQuantosValido = /^\d+$/.test(loteQuantos.trim()) && Number(loteQuantos) >= 1 && Number(loteQuantos) <= MAXIMO_DO_LOTE;
  // Motivos de quem ficou de fora no lote, juntados (o código do anúncio muda de um pro outro).
  const motivosDoLote = (() => {
    const grupos = new Map<string, number>();
    for (const f of lote?.fora ?? []) {
      const chave = f.motivo.replace(/MLB\d+/g, "MLB…").slice(0, 170);
      grupos.set(chave, (grupos.get(chave) ?? 0) + 1);
    }
    return [...grupos.entries()].sort((a, b) => b[1] - a[1]);
  })();

  return (
    <div className="rp ex ct">
      <header className="rp-cabecalho">
        <div>
          <span className="rp-eyebrow">Mercado Livre</span>
          <h1>Catálogos</h1>
          <p>
            As páginas de catálogo em que alguma loja do grupo vende e a loja escolhida ainda não. “Entrar no catálogo” cria um anúncio novo da loja naquela
            página, copiando o anúncio de outra loja do grupo. Nenhum anúncio que já existe é mexido, e nada é criado sem você confirmar.
          </p>
        </div>
      </header>

      <div className="rp-cartao">
        <div className="ex-filtros">
          <strong>Mapa do grupo</strong>
          {mapa?.montando ? (
            <span className="rp-mudo">
              Lendo os anúncios de catálogo das lojas: {mapa.montando.feitas} de {mapa.montando.total || "…"}. Leva alguns minutos.
            </span>
          ) : mapa?.montadoEm ? (
            <span className="rp-mudo">
              {mapa.paginas.toLocaleString("pt-BR")} páginas de catálogo em {mapa.lojas.filter((l) => l.paginas > 0).length} lojas · lido em{" "}
              {new Date(mapa.montadoEm).toLocaleString("pt-BR")}
              {mapa.segundos !== null ? ` (levou ${mapa.segundos}s)` : ""}
            </span>
          ) : (
            <span className="rp-mudo">Ainda não foi lido.</span>
          )}
          <button
            type="button"
            className="rp-botao"
            disabled={montando || gravando}
            onClick={() =>
              atualizarMapa()
                .then(setMapa)
                .catch((err) => setErro(err instanceof Error ? err.message : "Não consegui pedir o mapa."))
            }
          >
            Ler de novo
          </button>
          {mapa && mapa.lojas.length > 0 && (
            <button type="button" className="rp-botao" onClick={() => setVerLojas((v) => !v)}>
              {verLojas ? "Esconder as lojas" : "Ver as lojas"}
            </button>
          )}
        </div>
        {mapa?.erro && <p className="rp-texto-ruim ct-nota">A última leitura falhou: {mapa.erro}</p>}
        {lojasComErro.length > 0 && (
          <p className="rp-texto-ruim ct-nota">
            Não consegui ler {lojasComErro.length === 1 ? "a loja" : "as lojas"} {lojasComErro.map((l) => l.nome).join(", ")}: as páginas em que{" "}
            {lojasComErro.length === 1 ? "ela vende" : "elas vendem"} não entraram no mapa.
          </p>
        )}
        {lojasNoTeto.length > 0 && (
          <p className="rp-mudo ct-nota">
            {lojasNoTeto.map((l) => l.nome).join(", ")}: a leitura para em 30.000 anúncios de catálogo por loja, então pode haver páginas a mais
            {lojasNoTeto.length === 1 ? " dessa loja" : " dessas lojas"} fora do mapa.
          </p>
        )}
        {verLojas && mapa && (
          <div className="ex-rolagem">
            <table className="ex-tabela">
              <thead>
                <tr>
                  <th>Loja</th>
                  <th>Anúncios de catálogo ativos</th>
                  <th>Páginas diferentes</th>
                  <th>Observação</th>
                </tr>
              </thead>
              <tbody>
                {mapa.lojas.map((l) => (
                  <tr key={l.lojaId}>
                    <td>{l.nome}</td>
                    <td>{l.anuncios.toLocaleString("pt-BR")}</td>
                    <td>{l.paginas.toLocaleString("pt-BR")}</td>
                    <td>{l.erro ? <span className="rp-texto-ruim">não consegui ler: {l.erro}</span> : l.noTeto ? "pode ter mais (teto de 30.000)" : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="rp-cartao">
        <div className="ex-filtros">
          <select className="ex-entrada" value={lojaId} onChange={(e) => escolherLoja(e.target.value)} aria-label="Loja" disabled={gravando}>
            <option value="">Escolha a loja que vai entrar…</option>
            {lojas.map((l) => (
              <option key={l.id} value={l.id}>
                {l.nome}
              </option>
            ))}
          </select>
          {lojaId !== "" && mapaPronto && (
            <form
              className="ex-filtros"
              onSubmit={(e) => {
                e.preventDefault();
                void carregar(lojaId, 0, busca.trim());
              }}
            >
              <input
                className="ex-entrada"
                type="search"
                placeholder="Código da página, do anúncio ou SKU"
                value={busca}
                onChange={(e) => setBusca(e.target.value)}
                aria-label="Procurar por código"
              />
              <button type="submit" className="rp-botao" disabled={carregando || gravando}>
                Procurar
              </button>
            </form>
          )}
        </div>
        {lojaId !== "" && lista && lojaNoMapa && (
          <p className="rp-mudo ct-nota">
            O grupo vende em {lista.doGrupo.toLocaleString("pt-BR")} páginas de catálogo. A {lojaNome} está em {lista.daLoja.toLocaleString("pt-BR")}
            {busca.trim()
              ? ` · ${lista.total.toLocaleString("pt-BR")} páginas que faltam batem com a busca`
              : ` e está fora de ${(lista.total + lista.semTabela + lista.comLojaDeFora).toLocaleString("pt-BR")}`}
            . A lista vai das páginas em que o grupo mais vendeu em 60 dias para as que menos vendeu.
            {lista.semTabela > 0 &&
              ` Outras ${lista.semTabela.toLocaleString("pt-BR")} páginas não aparecem aqui porque o produto não está na Tabela de Preços (ou o anúncio das outras lojas está sem SKU): sem preço de tabela não tem como entrar.`}
          </p>
        )}
        {lojaId !== "" && mapaPronto && mapa && (
          <div className="ct-fora">
            <span>Não mostrar página em que estas lojas já vendem:</span>
            <button type="button" className="rp-botao ct-botao-pequeno" onClick={() => trocarLojasDeFora(MINHAS_LOJAS.filter((id) => id !== lojaId))} disabled={carregando || gravando}>
              As minhas lojas
            </button>
            {lojasDeFora.length > 0 && (
              <button type="button" className="rp-botao ct-botao-pequeno" onClick={() => trocarLojasDeFora([])} disabled={carregando || gravando}>
                Limpar
              </button>
            )}
            {mapa.lojas
              .filter((l) => l.paginas > 0 && l.lojaId !== lojaId)
              .map((l) => (
                <label key={l.lojaId} className="ct-opcao">
                  <input
                    type="checkbox"
                    checked={lojasDeFora.includes(l.lojaId)}
                    disabled={carregando || gravando}
                    onChange={(e) => trocarLojasDeFora(e.target.checked ? [...lojasDeFora, l.lojaId] : lojasDeFora.filter((id) => id !== l.lojaId))}
                  />
                  {l.nome}
                </label>
              ))}
          </div>
        )}
        {lojaId !== "" && lista && lista.comLojaDeFora > 0 && (
          <p className="rp-mudo ct-nota">
            {lista.comLojaDeFora.toLocaleString("pt-BR")} páginas ficaram de fora da lista (e da entrada em massa) porque uma das lojas marcadas já vende nelas.
          </p>
        )}
        {lojaId !== "" && !mapaPronto && <p className="rp-mudo ct-nota">A lista aparece assim que o mapa do grupo terminar de ser lido.</p>}
      </div>

      {erro && (
        <div className="rp-faixa rp-faixa-erro" role="alert">
          {erro}
        </div>
      )}
      {carregando && <div className="rp-vazio">Lendo as páginas que faltam…</div>}

      {lojaId !== "" && lista && (lista.total > 0 || lote !== null) && !busca.trim() && (
        <div className="rp-cartao">
          <strong>Em massa</strong>
          <p className="rp-mudo ct-nota">
            Entra nas primeiras páginas da lista, uma atrás da outra, do mesmo jeito do botão: o anúncio novo nasce com o tipo do anúncio copiado, com o preço
            de Clássico, preço cheio 20% acima e {ESTOQUE_PADRAO.toLocaleString("pt-BR")} de estoque. Quem der margem negativa fica de fora.
          </p>
          <div className="ex-filtros">
            <span>Entrar nas próximas</span>
            <input
              className="ex-entrada ct-numero"
              type="text"
              inputMode="numeric"
              value={loteQuantos}
              onChange={(e) => {
                setLoteQuantos(e.target.value);
                setLoteConfirmando(false);
              }}
              disabled={gravando}
              aria-label="Quantas páginas"
            />
            <span>páginas (de {lista.total.toLocaleString("pt-BR")})</span>
            {campanhas.length > 0 ? (
              <>
                <span>na campanha</span>
                <select
                  className="ex-entrada"
                  value={loteCampanha}
                  onChange={(e) => {
                    setLoteCampanha(e.target.value);
                    setLoteConfirmando(false);
                  }}
                  disabled={gravando}
                  aria-label="Campanha do lote"
                >
                  {campanhas.map((c) => (
                    <option key={c.promotionId} value={c.promotionId}>
                      {c.nome}
                    </option>
                  ))}
                  <option value="">nenhuma (só o preço de Clássico, sem promoção)</option>
                </select>
              </>
            ) : (
              <span className="rp-mudo">Essa loja não tem campanha no ar: os anúncios nascem direto no preço de Clássico.</span>
            )}
            {!lote?.rodando && (
              <button type="button" className="rp-botao rp-botao-primario" onClick={() => setLoteConfirmando(true)} disabled={gravando || carregando || !loteQuantosValido}>
                Entrar em massa
              </button>
            )}
          </div>
          {!loteQuantosValido && <small className="rp-texto-ruim">Use um número de 1 a {MAXIMO_DO_LOTE.toLocaleString("pt-BR")}.</small>}
          {loteConfirmando && !lote?.rodando && (
            <div className="rp-faixa rp-faixa-aviso ct-nota">
              <div>
                <strong>
                  Confirma criar até {Number(loteQuantos).toLocaleString("pt-BR")} anúncios novos na {lojaNome}, um em cada página de catálogo, a começar pelas que
                  mais vendem?
                </strong>
                <div>São anúncios de verdade, ativos e à venda. Leva uns 20 segundos por anúncio; não feche esta tela. Dá pra parar no meio.</div>
                <div className="ex-filtros">
                  <button type="button" className="rp-botao rp-botao-primario" onClick={() => void entrarEmMassa()}>
                    Sim, criar agora
                  </button>
                  <button type="button" className="rp-botao" onClick={() => setLoteConfirmando(false)}>
                    Cancelar
                  </button>
                </div>
              </div>
            </div>
          )}
          {lote && (
            <div className={`rp-faixa ${lote.rodando ? "rp-faixa-aviso" : "rp-faixa-ok"} ct-nota`} role="status">
              <div>
                <strong>
                  {lote.rodando && lote.esperando
                    ? `O servidor do painel reiniciou. Esperando ele voltar pra continuar: ${lote.feitos} de ${lote.total}. Não feche esta tela.`
                    : lote.rodando
                    ? `Criando os anúncios: ${lote.feitos} de ${lote.total}. Não feche esta tela.`
                    : lote.parou
                      ? `Parei em ${lote.feitos} de ${lote.total}.`
                      : `Terminei: ${lote.feitos} de ${lote.total}.`}
                </strong>
                <div>
                  {lote.criados} {lote.criados === 1 ? "anúncio criado" : "anúncios criados"}
                  {lote.comCampanha ? `, ${lote.naCampanha} já na campanha` : ""}
                  {lote.comCampanha && lote.criados > lote.naCampanha ? ` (${lote.criados - lote.naCampanha} criados mas ainda fora da campanha: veja o histórico)` : ""}
                  {lote.fora.length > 0 ? ` · ${lote.fora.length} ficaram de fora` : ""}.
                </div>
                {motivosDoLote.map(([motivo, quantos]) => (
                  <div key={motivo}>
                    <b>{quantos}</b> · {motivo}
                  </div>
                ))}
                {lote.rodando ? (
                  <div className="ex-filtros">
                    <button type="button" className="rp-botao" onClick={() => (pararLote.current = true)}>
                      Parar depois dos que estão sendo criados
                    </button>
                  </div>
                ) : (
                  <div className="ex-filtros">
                    <button type="button" className="rp-botao" onClick={() => void carregar(lojaId, 0, "")}>
                      Atualizar a lista
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}
          {!lote?.rodando && (
            <div className="ex-filtros ct-nota">
              <button type="button" className="rp-botao ct-botao-pequeno" onClick={() => void reconhecer()} disabled={acertando !== null || gravando}>
                Procurar anúncio que nasceu sem anotação
              </button>
              <span className="rp-mudo">
                Use depois de um lote interrompido (publicação no meio, tela fechada): acha no Mercado Livre o anúncio criado que não ficou no histórico. Só leitura lá.
              </span>
            </div>
          )}
        </div>
      )}

      {lojaId !== "" && lista && !carregando && (
        <div className="rp-cartao">
          {lista.linhas.length === 0 ? (
            <div className="rp-vazio">
              {busca.trim() ? "Nenhuma página que falta bate com essa busca." : `A ${lojaNome} já está em todas as páginas de catálogo em que o grupo vende.`}
            </div>
          ) : (
            <div className="ex-rolagem">
              <table className="ex-tabela ct-tabela">
                <thead>
                  <tr>
                    <th></th>
                    <th>Página de catálogo</th>
                    <th>Quem do grupo já vende nela</th>
                    <th title="O anúncio que aparece primeiro na página hoje, e por quanto ele vende">Quem ganha hoje</th>
                    <th title="Unidades que as lojas do grupo venderam nessa página em 60 dias">Vendidos em 60 dias</th>
                    <th>Tabela</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {lista.linhas.map((l) => {
                    const feita = feitas[l.produtoId];
                    const motivo = motivoDeNaoEntrar(l);
                    const estaAberta = aberta === l.produtoId && form !== null;
                    return [
                      <tr key={l.produtoId} className={estaAberta ? "ct-linha-aberta" : undefined}>
                        <td>{l.foto && <img src={l.foto} alt="" loading="lazy" />}</td>
                        <td className="ex-titulo">
                          {l.titulo ?? "(não consegui ler o título)"}
                          <div className="rp-mudo">
                            <a href={l.link} target="_blank" rel="noreferrer">
                              {l.produtoId}
                            </a>
                            {l.sku ? ` · ${l.sku}` : " · sem SKU"} · embalagem: {peso(l.pesoGramas)}
                          </div>
                        </td>
                        <td>
                          {l.lojas.map((p) => (
                            <div key={p.itemId} className="ct-loja">
                              <b>{p.nome}</b> · {moeda.format(p.preco)} · {NOME_DO_TIPO[p.tipo] ?? p.tipo}
                              {p.vendidos > 0 ? ` · ${p.vendidos} vend.` : ""}
                            </div>
                          ))}
                        </td>
                        <td>
                          {l.disputa?.vencedorPreco === null || l.disputa?.vencedorPreco === undefined ? (
                            <span className="rp-mudo">não deu pra ler</span>
                          ) : (
                            <>
                              <div>
                                <b>{moeda.format(l.disputa.vencedorPreco)}</b>
                              </div>
                              <div className="rp-mudo">{l.disputa.vencedorLoja ? `${l.disputa.vencedorLoja} (do grupo)` : "loja de fora do grupo"}</div>
                              {l.tabelaClassico !== null &&
                                (l.disputa.vencedorPreco < l.tabelaClassico - 0.005 ? (
                                  <div className="rp-texto-ruim">
                                    {Math.round((1 - l.disputa.vencedorPreco / l.tabelaClassico) * 100)}% abaixo da tabela: pela tabela você não ganha
                                  </div>
                                ) : (
                                  <div className="rp-mudo">pela tabela você disputa o 1º lugar</div>
                                ))}
                            </>
                          )}
                        </td>
                        <td>{l.vendidos > 0 ? l.vendidos.toLocaleString("pt-BR") : "—"}</td>
                        <td>
                          {l.tabelaClassico === null ? (
                            "—"
                          ) : (
                            <>
                              <div>
                                <b>{moeda.format(l.tabelaClassico)}</b>
                              </div>
                              <div className="rp-mudo">preço de Clássico</div>
                            </>
                          )}
                        </td>
                        <td>
                          {feita ? (
                            <span className="rp-status rp-status-bom">
                              <i />
                              entrou
                            </span>
                          ) : motivo ? (
                            <span className="rp-mudo">{motivo}</span>
                          ) : l.ultimaRecusa?.bloqueio ? (
                            <span className="rp-texto-ruim">{l.ultimaRecusa.texto}</span>
                          ) : (
                            <>
                              <button type="button" className="rp-botao rp-botao-primario" onClick={() => (estaAberta ? fecharEntrada() : abrirEntrada(l))} disabled={gravando}>
                                {estaAberta ? "Fechar" : "Entrar no catálogo"}
                              </button>
                              {l.ultimaRecusa && (
                                <div className="rp-mudo ct-nota">
                                  Não entrou em {new Date(l.ultimaRecusa.quando).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" })}: {l.ultimaRecusa.texto}
                                </div>
                              )}
                            </>
                          )}
                        </td>
                      </tr>,
                      feita ? (
                        <tr key={`${l.produtoId}-feita`}>
                          <td colSpan={colunas}>
                            <div className="rp-faixa rp-faixa-ok">
                              <div>
                                <strong>
                                  Anúncio criado na {lojaNome}:{" "}
                                  <a href={feita.link} target="_blank" rel="noreferrer">
                                    {feita.itemId}
                                  </a>
                                  .
                                </strong>{" "}
                                {feita.entrouNaCampanha ? "Já entrou na campanha pelo preço promocional." : ""}
                                {feita.avisos.map((a) => (
                                  <div key={a}>{a}</div>
                                ))}
                              </div>
                            </div>
                          </td>
                        </tr>
                      ) : null,
                      estaAberta && form ? (
                        <tr key={`${l.produtoId}-form`} className="ct-linha-form">
                          <td colSpan={colunas}>
                            <div className="ct-form">
                              <strong>
                                Criar um anúncio novo da {lojaNome} nesta página, copiando o anúncio {l.modelo.itemId} (
                                {l.lojas.find((p) => p.itemId === l.modelo.itemId)?.nome ?? "outra loja"})
                              </strong>
                              <div className="ct-campos">
                                <label>
                                  <span>Tipo</span>
                                  <select className="ex-entrada" value={form.tipo} onChange={(e) => trocarTipo(e.target.value as TipoDeAnuncio)} disabled={gravando}>
                                    <option value="gold_special">Clássico</option>
                                    <option value="gold_pro">Premium</option>
                                  </select>
                                </label>
                                <label>
                                  <span>Preço cheio (R$)</span>
                                  <input
                                    className="ex-entrada ct-numero"
                                    type="text"
                                    inputMode="decimal"
                                    value={form.precoCheio}
                                    onChange={(e) => setForm({ ...form, precoCheio: e.target.value, aceitouPrejuizo: false })}
                                    disabled={gravando}
                                  />
                                </label>
                                <label>
                                  <span>Estoque</span>
                                  <input
                                    className="ex-entrada ct-numero"
                                    type="text"
                                    inputMode="numeric"
                                    value={form.estoque}
                                    onChange={(e) => setForm({ ...form, estoque: e.target.value })}
                                    disabled={gravando}
                                  />
                                </label>
                              </div>
                              <small className="rp-mudo">
                                No catálogo o preço de entrada é sempre o da tabela de Clássico
                                {l.tabelaClassico !== null ? ` (${moeda.format(l.tabelaClassico)})` : ""}, mesmo em anúncio Premium: no Premium a taxa é maior e a margem
                                fica menor. O preço cheio sugerido é esse preço + 20%. O estoque já vem com {ESTOQUE_PADRAO.toLocaleString("pt-BR")}, que é a regra pra
                                catálogo (o anúncio copiado tem {l.modelo.estoque ?? "?"}).
                              </small>

                              <label className="ct-opcao">
                                <input
                                  type="checkbox"
                                  checked={form.naCampanha}
                                  disabled={gravando || campanhas.length === 0}
                                  onChange={(e) => setForm({ ...form, naCampanha: e.target.checked, aceitouPrejuizo: false })}
                                />
                                Depois de criar, colocar na campanha
                              </label>
                              {campanhas.length === 0 ? (
                                <small className="rp-mudo">Essa loja não tem campanha própria no ar: o anúncio nasce só com o preço cheio.</small>
                              ) : (
                                form.naCampanha && (
                                  <div className="ct-campos">
                                    <label>
                                      <span>Campanha</span>
                                      <select className="ex-entrada" value={form.promotionId} onChange={(e) => setForm({ ...form, promotionId: e.target.value })} disabled={gravando}>
                                        {campanhas.map((c) => (
                                          <option key={c.promotionId} value={c.promotionId}>
                                            {c.nome}
                                          </option>
                                        ))}
                                      </select>
                                    </label>
                                    <label>
                                      <span>Preço promocional (R$)</span>
                                      <input
                                        className="ex-entrada ct-numero"
                                        type="text"
                                        inputMode="decimal"
                                        value={form.precoPromocional}
                                        onChange={(e) => setForm({ ...form, precoPromocional: e.target.value, aceitouPrejuizo: false })}
                                        disabled={gravando}
                                      />
                                    </label>
                                  </div>
                                )
                              )}

                              <div className="ct-margem">
                                {precoDoComprador === null ? (
                                  <span className="rp-mudo">Digite o preço pra ver a margem.</span>
                                ) : margemDoPrecoAtual === null ? (
                                  <span className={erroDaMargem ? "rp-texto-ruim" : "rp-mudo"}>{erroDaMargem ?? "Calculando a margem…"}</span>
                                ) : (
                                  <>
                                    <span>
                                      Comprador paga <b>{moeda.format(margemDoPrecoAtual.preco)}</b>
                                    </span>
                                    <span>custo {margemDoPrecoAtual.custo === null ? "sem custo na planilha" : moeda.format(margemDoPrecoAtual.custo)}</span>
                                    <span>taxa {margemDoPrecoAtual.taxaMl === null ? "?" : moeda.format(margemDoPrecoAtual.taxaMl)}</span>
                                    <span>imposto {moeda.format(margemDoPrecoAtual.imposto)}</span>
                                    <span>
                                      frete {moeda.format(margemDoPrecoAtual.frete)} (
                                      {margemDoPrecoAtual.pesoPeloSkuGramas !== null
                                        ? `embalagem de ${peso(margemDoPrecoAtual.pesoPeloSkuGramas)}, conferida com o peso do SKU`
                                        : l.pesoGramas === null
                                          ? "anúncio copiado sem peso de embalagem cadastrado"
                                          : `embalagem de ${peso(l.pesoGramas)}`}
                                      )
                                    </span>
                                    <span className={daPrejuizo ? "rp-texto-ruim" : undefined}>
                                      <b>
                                        margem estimada{" "}
                                        {margemDoPrecoAtual.margem === null
                                          ? "não deu pra calcular"
                                          : `${moeda.format(margemDoPrecoAtual.margem)} (${(margemDoPrecoAtual.percentual ?? 0).toFixed(1).replace(".", ",")}%)`}
                                      </b>
                                    </span>
                                  </>
                                )}
                              </div>
                              {daPrejuizo && (
                                <label className="ct-opcao">
                                  <input
                                    type="checkbox"
                                    checked={form.aceitouPrejuizo}
                                    disabled={gravando}
                                    onChange={(e) => setForm({ ...form, aceitouPrejuizo: e.target.checked })}
                                  />
                                  A margem estimada é negativa. Quero criar mesmo assim.
                                </label>
                              )}
                              <small className="rp-mudo">
                                O frete é o que o anúncio copiado paga hoje: o peso da embalagem vai junto pro anúncio novo. Se o peso estiver errado, o frete sai
                                errado nos dois.
                              </small>

                              {erroDaEntrada && (
                                <div className="rp-faixa rp-faixa-erro" role="alert">
                                  {erroDaEntrada}
                                </div>
                              )}
                              <div className="ex-filtros">
                                <button type="button" className="rp-botao rp-botao-primario" onClick={() => void entrar()} disabled={gravando || problemaDoForm !== null}>
                                  {gravando ? "Criando o anúncio… não feche a tela" : `Sim, criar o anúncio na ${lojaNome}`}
                                </button>
                                <button type="button" className="rp-botao" onClick={fecharEntrada} disabled={gravando}>
                                  Cancelar
                                </button>
                                {problemaDoForm !== null && !gravando && <span className="rp-mudo">{problemaDoForm}</span>}
                              </div>
                              <small className="rp-mudo">Cria um anúncio de verdade no Mercado Livre, ativo e à venda. Leva até um minuto.</small>
                            </div>
                          </td>
                        </tr>
                      ) : null,
                    ];
                  })}
                </tbody>
              </table>
            </div>
          )}

          {lista.paginas > 1 && (
            <div className="ex-filtros">
              <button type="button" className="rp-botao" onClick={() => void carregar(lojaId, lista.pagina - 1, busca.trim())} disabled={lista.pagina === 0 || gravando}>
                Anterior
              </button>
              <span>
                Página {lista.pagina + 1} de {lista.paginas}
              </span>
              <button
                type="button"
                className="rp-botao"
                onClick={() => void carregar(lojaId, lista.pagina + 1, busca.trim())}
                disabled={lista.pagina + 1 >= lista.paginas || gravando}
              >
                Próxima
              </button>
            </div>
          )}
        </div>
      )}

      {lojaId !== "" && ((pendencias && (pendencias.pelaMetade > 0 || pendencias.foraDaCampanha > 0)) || acertando || acerto) && (
        <div className="rp-cartao">
          <strong>Entradas que ficaram pela metade na {lojaNome}</strong>
          {pendencias && pendencias.pelaMetade > 0 && (
            <div className="rp-faixa rp-faixa-aviso ct-nota">
              <div>
                <b>{pendencias.pelaMetade}</b> {pendencias.pelaMetade === 1 ? "anúncio foi criado" : "anúncios foram criados"} no Mercado Livre, mas o painel anotou como
                falha (o Mercado Livre recusou a descrição depois de criar). Estão à venda pelo preço cheio, fora da campanha. Não entre de novo nessas páginas antes
                de reconhecer: sairia anúncio repetido.
                <div className="ex-filtros">
                  <button type="button" className="rp-botao rp-botao-primario" onClick={() => void reconhecer()} disabled={acertando !== null || gravando}>
                    Reconhecer esses anúncios
                  </button>
                  <span className="rp-mudo">Só leitura no Mercado Livre: acha o anúncio de cada página e anota no histórico.</span>
                </div>
              </div>
            </div>
          )}
          {pendencias && pendencias.foraDaCampanha > 0 && (
            <div className="rp-faixa rp-faixa-aviso ct-nota">
              <div>
                <b>{pendencias.foraDaCampanha}</b> {pendencias.foraDaCampanha === 1 ? "anúncio criado ficou" : "anúncios criados ficaram"} fora da campanha:{" "}
                {pendencias.foraDaCampanha === 1 ? "está" : "estão"} à venda pelo preço cheio.
                {confirmandoCampanha ? (
                  <div className="ex-filtros">
                    <span>
                      Vou colocar {pendencias.foraDaCampanha === 1 ? "esse anúncio" : `esses ${pendencias.foraDaCampanha} anúncios`} na campanha escolhida na entrada, pelo
                      preço promocional anotado (a tabela de Clássico). Confirma?
                    </span>
                    <button type="button" className="rp-botao rp-botao-primario" onClick={() => void porNaCampanha()} disabled={acertando !== null || gravando}>
                      Sim, colocar na campanha
                    </button>
                    <button type="button" className="rp-botao" onClick={() => setConfirmandoCampanha(false)}>
                      Não
                    </button>
                  </div>
                ) : (
                  <div className="ex-filtros">
                    <button type="button" className="rp-botao rp-botao-primario" onClick={() => setConfirmandoCampanha(true)} disabled={acertando !== null || gravando}>
                      Colocar na campanha pelo preço da tabela
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}
          {acertando && (
            <div className="rp-faixa rp-faixa-aviso ct-nota" role="status">
              <div>
                <strong>{acertando}</strong>
                {acertando.startsWith("Colocando") && (
                  <div className="ex-filtros">
                    <button type="button" className="rp-botao" onClick={() => (pararAcerto.current = true)}>
                      Parar depois desta leva
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}
          {acerto && !acertando && (
            <div className="rp-faixa rp-faixa-ok ct-nota" role="status">
              <div>
                <strong>{acerto.texto}</strong>
                {acerto.motivos.map(([motivo, quantos]) => (
                  <div key={motivo}>
                    <b>{quantos}</b> · {motivo}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {lojaId !== "" && historico.some((h) => h.resultado === "criado") && (
        <div className="rp-cartao ex-rolagem">
          <div className="ex-filtros">
            <strong>O peso da embalagem bate com o SKU?</strong>
            <button type="button" className="rp-botao" onClick={() => void conferirPesos()} disabled={andamentoDosPesos !== null || gravando}>
              {pesos ? "Conferir de novo" : `Conferir os criados na ${lojaNome}`}
            </button>
            <span className="rp-mudo">
              Compara o peso cadastrado em cada anúncio criado por aqui com o peso que está no SKU (18KG ou 18L = 18 kg; a embalagem pode pesar até 20% a mais). Só leitura.
            </span>
          </div>
          {andamentoDosPesos && (
            <div className="rp-faixa rp-faixa-aviso ct-nota" role="status">
              <div>
                <strong>{andamentoDosPesos}</strong>
                <div className="ex-filtros">
                  <button type="button" className="rp-botao" onClick={() => (pararPesos.current = true)}>
                    Parar depois desta leva
                  </button>
                </div>
              </div>
            </div>
          )}
          {pesos &&
            !andamentoDosPesos &&
            (() => {
              const errados = pesos.filter((p) => p.situacao === "errado");
              const comConserto = errados.filter((p) => p.novo !== null);
              const semConserto = errados.length - comConserto.length;
              return (
                <>
                  <p className="ct-nota">
                    {pesos.length} {pesos.length === 1 ? "anúncio conferido" : "anúncios conferidos"}: <b>{pesos.filter((p) => p.situacao === "certo").length}</b> com o peso do
                    SKU, <b className={errados.length > 0 ? "rp-texto-ruim" : undefined}>{errados.length} com peso que não bate</b>,{" "}
                    {pesos.filter((p) => p.situacao === "sem_peso_no_sku").length} com SKU que não diz quilo nem litro (metros, ml)
                    {pesos.some((p) => p.situacao === "nao_li") ? `, ${pesos.filter((p) => p.situacao === "nao_li").length} que não consegui ler` : ""}.
                  </p>
                  {comConserto.length > 0 &&
                    (confirmandoPesos ? (
                      <div className="rp-faixa rp-faixa-aviso ct-nota">
                        <div>
                          Vou trocar o peso e as medidas da embalagem de {comConserto.length === 1 ? "1 anúncio" : `${comConserto.length} anúncios`} da {lojaNome} pelo cadastro do
                          grupo que bate com o SKU. Só esses campos mudam; preço, estoque e promoção ficam como estão. Com o peso certo o frete cobrado pode subir. Confirma?
                          <div className="ex-filtros">
                            <button type="button" className="rp-botao rp-botao-primario" onClick={() => void corrigirOsPesos()} disabled={gravando}>
                              Sim, corrigir o peso
                            </button>
                            <button type="button" className="rp-botao" onClick={() => setConfirmandoPesos(false)}>
                              Não
                            </button>
                          </div>
                        </div>
                      </div>
                    ) : (
                      <div className="ex-filtros">
                        <button type="button" className="rp-botao rp-botao-primario" onClick={() => setConfirmandoPesos(true)} disabled={gravando}>
                          Corrigir o peso {comConserto.length === 1 ? "desse anúncio" : `desses ${comConserto.length} anúncios`} pelo SKU
                        </button>
                        {semConserto > 0 && (
                          <span className="rp-mudo">
                            {semConserto} {semConserto === 1 ? "fica" : "ficam"} de fora: nenhum anúncio do grupo tem o peso certo cadastrado pra esse SKU.
                          </span>
                        )}
                      </div>
                    ))}
                  {errados.length > 0 && (
                    <table className="ex-tabela ct-tabela">
                      <thead>
                        <tr>
                          <th>Anúncio</th>
                          <th>SKU</th>
                          <th>Peso do SKU</th>
                          <th>Cadastrado hoje</th>
                          <th>Vai ficar</th>
                        </tr>
                      </thead>
                      <tbody>
                        {errados.slice(0, 60).map((p) => (
                          <tr key={p.entradaId}>
                            <td>{p.itemId}</td>
                            <td>{p.sku ?? "—"}</td>
                            <td>{peso(p.pesoDoSkuGramas)}</td>
                            <td className="rp-texto-ruim">
                              {peso(p.pesoAtualGramas)}
                              {p.medidasAtuais ? ` · ${p.medidasAtuais}` : ""}
                            </td>
                            <td>{p.novo ? `${peso(p.novo.pesoGramas)} · ${p.novo.medidas}` : <span className="rp-mudo">ninguém do grupo tem o cadastro certo</span>}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                  {errados.length > 60 && <p className="rp-mudo ct-nota">Mostrando os 60 primeiros de {errados.length}.</p>}
                </>
              );
            })()}
          {resultadoDosPesos && !andamentoDosPesos && (
            <div className="rp-faixa rp-faixa-ok ct-nota" role="status">
              <div>
                <strong>{resultadoDosPesos.texto}</strong>
                {resultadoDosPesos.motivos.map(([motivo, quantos]) => (
                  <div key={motivo}>
                    <b>{quantos}</b> · {motivo}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {historico.some((h) => h.resultado === "criado") && (
        <div className="rp-cartao ex-rolagem">
          <div className="ex-filtros">
            <strong>Os que entraram estão dando lucro?</strong>
            <button type="button" className="rp-botao" onClick={() => void conferir()} disabled={conferindo || gravando}>
              {conferindo ? "Conferindo…" : conferencia ? "Conferir de novo" : `Conferir${lojaId !== "" ? ` os da ${lojaNome}` : " todos"}`}
            </button>
            <span className="rp-mudo">
              Relê cada anúncio criado por aqui e faz a conta no preço que o comprador paga agora, com o frete do próprio anúncio. Só leitura.
            </span>
          </div>
          {conferencia && (
            <>
              <p className="ct-nota">
                {conferencia.resumo.total} {conferencia.resumo.total === 1 ? "anúncio" : "anúncios"}: <b>{conferencia.resumo.comLucro}</b> com lucro,{" "}
                <b className={conferencia.resumo.comPrejuizo > 0 ? "rp-texto-ruim" : undefined}>{conferencia.resumo.comPrejuizo} com prejuízo</b>,{" "}
                {conferencia.resumo.semConta} sem conta (sem custo na planilha ou leitura que falhou) · {conferencia.resumo.ganhando} ganhando a página ·{" "}
                {conferencia.resumo.foraDoAr} fora do ar.
              </p>
              <table className="ex-tabela ct-tabela">
                <thead>
                  <tr>
                    <th>Loja</th>
                    <th>Anúncio</th>
                    <th>Situação</th>
                    <th>Comprador paga</th>
                    <th>Custo</th>
                    <th>Taxa</th>
                    <th>Imposto</th>
                    <th>Frete</th>
                    <th>Margem</th>
                    <th>Disputa da página</th>
                  </tr>
                </thead>
                <tbody>
                  {[...conferencia.linhas]
                    .sort((a, b) => (a.margem ?? Infinity) - (b.margem ?? Infinity))
                    .map((c) => (
                      <tr key={c.id}>
                        <td>{c.lojaNome}</td>
                        <td className="ex-titulo">
                          {c.titulo ?? c.itemId}
                          <div className="rp-mudo">
                            {c.itemId}
                            {c.sku ? ` · ${c.sku}` : ""} · {NOME_DO_TIPO[c.tipo ?? ""] ?? c.tipo ?? ""}
                          </div>
                          {c.erro && <div className="rp-texto-ruim">{c.erro}</div>}
                        </td>
                        <td>
                          {c.status === null ? "—" : (NOME_DO_STATUS[c.status] ?? c.status)}
                          {c.estoque !== null && <div className="rp-mudo">estoque {c.estoque.toLocaleString("pt-BR")}</div>}
                        </td>
                        <td>
                          {c.precoDoComprador === null ? "—" : <b>{moeda.format(c.precoDoComprador)}</b>}
                          {c.precoCheio !== null && (
                            <div className="rp-mudo">{c.emPromocao ? `em promoção (cheio ${moeda.format(c.precoCheio)})` : "sem promoção no ar"}</div>
                          )}
                        </td>
                        <td>{c.custo === null ? "sem custo" : moeda.format(c.custo)}</td>
                        <td>{c.taxaMl === null ? "—" : moeda.format(c.taxaMl)}</td>
                        <td>{c.imposto === null ? "—" : moeda.format(c.imposto)}</td>
                        <td>{c.frete === null ? "—" : moeda.format(c.frete)}</td>
                        <td>
                          {c.margem === null ? (
                            "—"
                          ) : (
                            <b className={c.margem < 0 ? "rp-texto-ruim" : undefined}>
                              {moeda.format(c.margem)} ({(c.percentual ?? 0).toFixed(1).replace(".", ",")}%)
                            </b>
                          )}
                        </td>
                        <td>
                          {c.disputa === null ? (
                            <span className="rp-mudo">não deu pra ler</span>
                          ) : (
                            <>
                              <div>{NOME_DA_DISPUTA[c.disputa.status] ?? c.disputa.status}</div>
                              {c.disputa.status !== "winning" && c.disputa.vencedorPreco !== null && (
                                <div className="rp-mudo">
                                  quem ganha vende por {moeda.format(c.disputa.vencedorPreco)} ({c.disputa.vencedorLoja ? `${c.disputa.vencedorLoja}, do grupo` : "fora do grupo"})
                                </div>
                              )}
                              {c.disputa.status !== "winning" && c.disputa.precoParaGanhar !== null && (
                                <div className="rp-mudo">pra ganhar: {moeda.format(c.disputa.precoParaGanhar)}</div>
                              )}
                            </>
                          )}
                        </td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </>
          )}
        </div>
      )}

      {historico.length > 0 && (
        <div className="rp-cartao ex-rolagem">
          <strong>Últimas entradas em catálogo feitas por aqui</strong>
          <table className="ex-tabela">
            <thead>
              <tr>
                <th>Quando</th>
                <th>Quem</th>
                <th>Loja</th>
                <th>Anúncio criado</th>
                <th>Preço cheio</th>
                <th>Promocional</th>
                <th>Estoque</th>
                <th>Resultado</th>
              </tr>
            </thead>
            <tbody>
              {historico.map((h) => (
                <tr key={h.id}>
                  <td>{new Date(h.criadoEm).toLocaleString("pt-BR")}</td>
                  <td>{h.usuarioNome ?? "—"}</td>
                  <td>{h.lojaNome}</td>
                  <td className="ex-titulo">
                    {h.titulo ?? h.produtoId}
                    <div className="rp-mudo">
                      {h.itemId ?? "não criado"} · página {h.produtoId}
                      {h.sku ? ` · ${h.sku}` : ""} · {NOME_DO_TIPO[h.tipo ?? ""] ?? h.tipo ?? ""}
                    </div>
                  </td>
                  <td>{h.precoCheio === null ? "—" : moeda.format(h.precoCheio)}</td>
                  <td>
                    {h.precoPromocional === null ? "—" : moeda.format(h.precoPromocional)}
                    {h.precoPromocional !== null && <div className="rp-mudo">{h.entrouNaCampanha ? "entrou na campanha" : "não entrou na campanha"}</div>}
                  </td>
                  <td>{h.estoque ?? "—"}</td>
                  <td>
                    {h.resultado === "criado" ? "Criado" : <span className="rp-texto-ruim">Falhou</span>}
                    {h.detalhe && <div className="rp-mudo">{h.detalhe}</div>}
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
