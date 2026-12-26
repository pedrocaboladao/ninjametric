import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { fetchLojas, type Loja } from "../api/lojas";
import {
  buscarAnuncio,
  alterarSku,
  consultarCusto,
  fetchHistoricoSku,
  type AnuncioEditavel,
  type HistoricoSku,
} from "../api/editarAnuncio";
import { fetchHistoricoDeTextos, type CampoEditado, type HistoricoDeTextos } from "../api/editarAnuncioTextos";
import { fetchHistoricoDePrecos, type HistoricoDePreco } from "../api/editarAnuncioPreco";
import { fetchHistoricoFotos, type EstadoDasFotos, type HistoricoFotos } from "../api/editorFotos";
import { EditarAnuncioTextos } from "./EditarAnuncioTextos";
import { EditarAnuncioPreco } from "./EditarAnuncioPreco";
import { EditarAnuncioSkuLote } from "./EditarAnuncioSkuLote";
import { EditarAnuncioPesoLote } from "./EditarAnuncioPesoLote";
import { EditarAnuncioEstoque } from "./EditarAnuncioEstoque";
import { EditarAnuncioFotos } from "./EditarAnuncioFotos";
import { EditarAnuncioTirarCores } from "./EditarAnuncioTirarCores";
import { EditarAnuncioAdicionarCor } from "./EditarAnuncioAdicionarCor";
import "./Repricing.css";
import "./EditarAnuncio.css";
import "./EditorFotos.css";

const moeda = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });

// Chave usada pro SKU de anúncio sem variações nos campos de edição.
const SEM_VARIACAO = 0;

type Aba = "sku" | CampoEditado | "fotos" | "preco" | "estoque";

const ABAS: { chave: Aba; nome: string }[] = [
  { chave: "sku", nome: "SKU" },
  { chave: "titulo", nome: "Título" },
  { chave: "descricao", nome: "Descrição" },
  { chave: "ficha", nome: "Ficha técnica" },
  { chave: "fotos", nome: "Fotos" },
  { chave: "preco", nome: "Preço" },
  { chave: "estoque", nome: "Estoque" },
];

function Miniaturas({ estado }: { estado: EstadoDasFotos }) {
  const mostradas = estado.fotos.slice(0, 6);
  return (
    <div className="ef-miniaturas">
      {mostradas.map((f) => (
        <img key={f.id} src={f.url} alt="" loading="lazy" />
      ))}
      {estado.fotos.length > mostradas.length && <small>+{estado.fotos.length - mostradas.length}</small>}
    </div>
  );
}

const moedaDoHistorico = (valor: number | null) => (valor === null ? "—" : moeda.format(valor));

const NOME_DO_CAMPO: Record<CampoEditado, string> = { titulo: "Título", descricao: "Descrição", ficha: "Ficha técnica" };

function textoDoCusto(custo: number | null): string {
  return custo === null ? "sem custo na planilha" : `custo ${moeda.format(custo)}`;
}

function resumoDoHistorico(h: HistoricoDeTextos, lado: "antes" | "depois"): string {
  const v = h[lado];
  if (h.campo === "ficha") return (v.campos ?? []).map((c) => `${c.nome}: ${c.valor ?? "(vazio)"}`).join("; ");
  return v.texto || "(vazio)";
}

function cortar(texto: string, tamanho: number): string {
  return texto.length > tamanho ? `${texto.slice(0, tamanho)}…` : texto;
}

export function EditarAnuncio() {
  const [lojas, setLojas] = useState<Loja[]>([]);
  const [lojaId, setLojaId] = useState<number | "">("");
  const [codigo, setCodigo] = useState("");
  const [anuncio, setAnuncio] = useState<AnuncioEditavel | null>(null);
  const [novos, setNovos] = useState<Record<number, string>>({});
  const [custosNovos, setCustosNovos] = useState<Record<number, number | null>>({});
  const [confirmando, setConfirmando] = useState(false);
  const [ocupado, setOcupado] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [historico, setHistorico] = useState<HistoricoSku[]>([]);

  const [aba, setAba] = useState<Aba>("sku");
  const [skuEmLote, setSkuEmLote] = useState(false);
  const [pesoEmLote, setPesoEmLote] = useState(false);
  // As três abas de texto dividem um componente só, que fica montado (escondido)
  // enquanto a aba SKU está aberta: assim o que foi digitado não se perde na
  // troca de aba. "abaDeTexto" lembra qual delas mostrar.
  const [abaDeTexto, setAbaDeTexto] = useState<CampoEditado>("titulo");
  const [textosAbertos, setTextosAbertos] = useState(false);
  // Muda a cada busca: buscar o mesmo anúncio de novo relê os textos.
  const [busca, setBusca] = useState(0);
  const [historicoTextos, setHistoricoTextos] = useState<HistoricoDeTextos[]>([]);
  const [preencher, setPreencher] = useState<HistoricoDeTextos | null>(null);
  // Aba Preço: mesma ideia das abas de texto (fica montada depois de aberta).
  const [precoAberto, setPrecoAberto] = useState(false);
  const [historicoPrecos, setHistoricoPrecos] = useState<HistoricoDePreco[]>([]);
  const [preencherPreco, setPreencherPreco] = useState<HistoricoDePreco | null>(null);
  // Aba Estoque: fica montada depois de aberta, pra lista colada não se perder.
  const [estoqueAberto, setEstoqueAberto] = useState(false);
  const [colarNoLote, setColarNoLote] = useState<{ chave: string; lojaId: number; texto: string } | null>(null);
  // Aba Fotos: mesma ideia (fica montada depois de aberta, pra não perder a arrumação).
  const [fotosAbertas, setFotosAbertas] = useState(false);
  const [historicoFotos, setHistoricoFotos] = useState<HistoricoFotos[]>([]);
  const [preencherFotos, setPreencherFotos] = useState<HistoricoFotos | null>(null);

  function recarregarHistorico() {
    fetchHistoricoSku().then(setHistorico).catch(() => undefined);
  }

  const recarregarHistoricoTextos = useCallback(() => {
    fetchHistoricoDeTextos().then(setHistoricoTextos).catch(() => undefined);
  }, []);

  const recarregarHistoricoPrecos = useCallback(() => {
    fetchHistoricoDePrecos().then(setHistoricoPrecos).catch(() => undefined);
  }, []);

  const recarregarHistoricoFotos = useCallback(() => {
    fetchHistoricoFotos().then(setHistoricoFotos).catch(() => undefined);
  }, []);

  useEffect(() => {
    fetchLojas()
      .then(setLojas)
      .catch(() => setErro("Não consegui carregar as lojas."));
    recarregarHistorico();
    recarregarHistoricoTextos();
    recarregarHistoricoPrecos();
    recarregarHistoricoFotos();
  }, [recarregarHistoricoTextos, recarregarHistoricoPrecos, recarregarHistoricoFotos]);

  function limparEdicao() {
    setNovos({});
    setCustosNovos({});
    setConfirmando(false);
  }

  function abrirAba(nova: Aba) {
    setAba(nova);
    if (nova === "preco") {
      setPrecoAberto(true);
    } else if (nova === "fotos") {
      setFotosAbertas(true);
    } else if (nova === "estoque") {
      setEstoqueAberto(true);
    } else if (nova !== "sku") {
      setAbaDeTexto(nova);
      setTextosAbertos(true);
    }
  }

  async function carregar(loja: number, anuncioBuscado: string) {
    setOcupado(true);
    setErro(null);
    setAviso(null);
    setAnuncio(null);
    limparEdicao();
    try {
      setAnuncio(await buscarAnuncio(loja, anuncioBuscado));
      setBusca((b) => b + 1);
    } catch (err) {
      setErro(err instanceof Error ? err.message : "Falha ao buscar o anúncio.");
    } finally {
      setOcupado(false);
    }
  }

  function buscar(e: FormEvent) {
    e.preventDefault();
    if (lojaId === "" || !codigo.trim()) return;
    setPreencher(null);
    setPreencherPreco(null);
    setPreencherFotos(null);
    void carregar(lojaId, codigo);
  }

  // "Usar as fotos de antes": abre o anúncio na aba Fotos com as fotos antigas
  // já na tela. Não grava nada sozinho.
  function usarFotosDeAntes(h: HistoricoFotos) {
    setLojaId(h.lojaId);
    setCodigo(h.itemId);
    setPreencherFotos(h);
    abrirAba("fotos");
    window.scrollTo({ top: 0, behavior: "smooth" });
    void carregar(h.lojaId, h.itemId);
  }

  const preenchimentoDeFotosUsado = useCallback(() => setPreencherFotos(null), []);

  // "Voltar ao preço de antes": abre o anúncio na aba Preço com o preço antigo
  // já no campo. Não grava nada sozinho.
  function voltarAoPrecoDeAntes(h: HistoricoDePreco) {
    setLojaId(h.lojaId);
    setCodigo(h.itemId);
    setPreencherPreco(h);
    abrirAba("preco");
    window.scrollTo({ top: 0, behavior: "smooth" });
    void carregar(h.lojaId, h.itemId);
  }

  const preenchimentoDePrecoUsado = useCallback(() => setPreencherPreco(null), []);

  // "Desfazer o lote": monta a lista "código + preço de antes" e deixa na caixa
  // do modo "Vários de uma vez". Não grava nada sozinho.
  function desfazerLote(grupo: HistoricoDePreco[]) {
    const texto = grupo
      .filter((h) => h.acao === "preco" && h.precoAntes !== null)
      .map((h) => `${h.itemId} ${(h.precoAntes as number).toFixed(2).replace(".", ",")}`)
      .join("\n");
    setLojaId(grupo[0].lojaId);
    setColarNoLote({ chave: `${grupo[0].id}`, lojaId: grupo[0].lojaId, texto });
    abrirAba("preco");
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  const colagemUsada = useCallback(() => setColarNoLote(null), []);

  // O que foi gravado junto (as cores de uma família, ou um lote colado) vira
  // uma linha só no histórico de preço.
  const lotesDePreco = useMemo(() => {
    const porLote = new Map<string, HistoricoDePreco[]>();
    for (const h of historicoPrecos) {
      const chave = h.loteId ?? `sem-lote-${h.id}`;
      const grupo = porLote.get(chave);
      if (grupo) grupo.push(h);
      else porLote.set(chave, [h]);
    }
    return Array.from(porLote.values());
  }, [historicoPrecos]);

  // "Usar o de antes": abre o anúncio na aba certa com o texto antigo já no
  // editor. Não grava nada sozinho — a pessoa confere e grava pelo caminho normal.
  function usarODeAntes(h: HistoricoDeTextos) {
    setLojaId(h.lojaId);
    setCodigo(h.itemId);
    setPreencher(h);
    abrirAba(h.campo);
    window.scrollTo({ top: 0, behavior: "smooth" });
    void carregar(h.lojaId, h.itemId);
  }

  const preenchimentoUsado = useCallback(() => setPreencher(null), []);

  // Depois de gravar um texto: o histórico ganha linha nova e o título do
  // cartão da aba SKU pode ter mudado.
  const lojaAberta = anuncio?.lojaId;
  const itemAberto = anuncio?.itemId;
  const textoGravado = useCallback(() => {
    recarregarHistoricoTextos();
    if (lojaAberta === undefined || itemAberto === undefined) return;
    buscarAnuncio(lojaAberta, itemAberto)
      .then((novo) => setAnuncio((a) => (a && a.lojaId === novo.lojaId && a.itemId === novo.itemId ? novo : a)))
      .catch(() => undefined);
  }, [recarregarHistoricoTextos, lojaAberta, itemAberto]);

  function digitar(chave: number, valor: string) {
    setNovos((n) => ({ ...n, [chave]: valor }));
    setCustosNovos((c) => {
      const copia = { ...c };
      delete copia[chave];
      return copia;
    });
    setConfirmando(false);
  }

  async function conferirCusto(chave: number) {
    const sku = (novos[chave] ?? "").trim();
    if (!sku) return;
    try {
      const custo = await consultarCusto(sku);
      setCustosNovos((c) => ({ ...c, [chave]: custo }));
    } catch {
      // Só informativo: sem o custo, a troca do SKU continua possível.
    }
  }

  const linhas = anuncio
    ? anuncio.variacoes.length > 0
      ? anuncio.variacoes.map((v) => ({ chave: v.id, nome: v.nome, sku: v.sku, custo: v.custo }))
      : [{ chave: SEM_VARIACAO, nome: "SKU do anúncio", sku: anuncio.sku, custo: anuncio.custo }]
    : [];

  const mudancas = linhas
    .map((l) => ({ ...l, novo: (novos[l.chave] ?? "").trim() }))
    .filter((l) => l.novo && l.novo !== l.sku);

  // Uma gravação que foi em várias cores da família vira uma linha só. As
  // linhas chegam da mais nova pra mais antiga; a primeira gravada do lote (a
  // cor que estava aberta na tela) é a última do grupo.
  const lotesDeTextos = useMemo(() => {
    const porLote = new Map<string, HistoricoDeTextos[]>();
    for (const h of historicoTextos) {
      const chave = h.loteId ?? `sem-lote-${h.id}`;
      const grupo = porLote.get(chave);
      if (grupo) grupo.push(h);
      else porLote.set(chave, [h]);
    }
    return Array.from(porLote.values()).map((grupo) => ({ principal: grupo[grupo.length - 1], quantos: grupo.length }));
  }, [historicoTextos]);

  async function salvar() {
    if (!anuncio || mudancas.length === 0) return;
    setOcupado(true);
    setErro(null);
    setAviso(null);
    try {
      const atualizado = await alterarSku({
        lojaId: anuncio.lojaId,
        itemId: anuncio.itemId,
        ...(anuncio.variacoes.length > 0
          ? { variacoes: mudancas.map((m) => ({ id: m.chave, sku: m.novo })) }
          : { sku: mudancas[0].novo }),
      });
      setAnuncio(atualizado);
      limparEdicao();
      setAviso("SKU alterado no Mercado Livre. No Financeiro, clique em Atualizar pra ver o custo novo.");
    } catch (err) {
      setErro(err instanceof Error ? err.message : "Falha ao alterar o SKU.");
      setConfirmando(false);
    } finally {
      setOcupado(false);
      recarregarHistorico();
    }
  }

  return (
    <div className="rp ea">
      <header className="rp-cabecalho">
        <div>
          <span className="rp-eyebrow">Mercado Livre</span>
          <h1>Editar anúncio</h1>
          <p>
            Troque o SKU, o título, a descrição, a ficha técnica, as fotos, o preço e o estoque de um anúncio pela API oficial. Nada muda sem
            você confirmar, e cada aba só mexe no que é dela.
          </p>
        </div>
      </header>

      <form className="rp-cartao ea-busca" onSubmit={buscar}>
        <select
          className="ea-entrada"
          value={lojaId}
          onChange={(e) => setLojaId(e.target.value ? Number(e.target.value) : "")}
          aria-label="Loja"
        >
          <option value="">Escolha a loja…</option>
          {lojas.map((l) => (
            <option key={l.id} value={l.id}>
              {l.nome}
            </option>
          ))}
        </select>
        <input
          type="text"
          className="ea-entrada"
          placeholder="Código MLB ou link do anúncio"
          value={codigo}
          onChange={(e) => setCodigo(e.target.value)}
          aria-label="Anúncio"
        />
        <button type="submit" className="rp-botao rp-botao-primario" disabled={ocupado || lojaId === "" || !codigo.trim()}>
          Buscar
        </button>
      </form>

      <nav className="rp-abas" role="tablist" aria-label="O que editar no anúncio">
        {ABAS.map((a) => (
          <button
            key={a.chave}
            type="button"
            role="tab"
            aria-selected={aba === a.chave}
            className={aba === a.chave ? "rp-aba-ativa" : ""}
            onClick={() => abrirAba(a.chave)}
          >
            {a.nome}
          </button>
        ))}
      </nav>

      {erro && (
        <div className="rp-faixa rp-faixa-erro" role="alert">
          {erro}
        </div>
      )}
      {aviso && aba === "sku" && <div className="rp-faixa rp-faixa-ok">{aviso}</div>}
      {ocupado && <div className="rp-vazio">Aguarde…</div>}
      {!anuncio && !ocupado && !erro && aba !== "preco" && aba !== "estoque" && !(aba === "sku" && (skuEmLote || pesoEmLote)) && <div className="rp-vazio">Escolha a loja e busque um anúncio para começar.</div>}

      {aba === "sku" && (
        <div className="rp-filtros" role="tablist" aria-label="Quantos anúncios">
          <button type="button" role="tab" aria-selected={!skuEmLote && !pesoEmLote} className={!skuEmLote && !pesoEmLote ? "rp-chip rp-chip-ativo" : "rp-chip"} onClick={() => { setSkuEmLote(false); setPesoEmLote(false); }}>
            Este anúncio
          </button>
          <button type="button" role="tab" aria-selected={skuEmLote} className={skuEmLote ? "rp-chip rp-chip-ativo" : "rp-chip"} onClick={() => { setSkuEmLote(true); setPesoEmLote(false); }}>
            Vários de uma vez
          </button>
          <button type="button" role="tab" aria-selected={pesoEmLote} className={pesoEmLote ? "rp-chip rp-chip-ativo" : "rp-chip"} onClick={() => { setPesoEmLote(true); setSkuEmLote(false); }}>
            Peso da embalagem
          </button>
        </div>
      )}
      {/* Fica montado (só some) pra lista colada e o andamento não se perderem na troca de aba. */}
      <div style={aba === "sku" && skuEmLote ? undefined : { display: "none" }}>
        {lojaId === "" ? (
          <div className="rp-vazio">Escolha a loja ali em cima para trocar vários SKUs de uma vez.</div>
        ) : (
          <EditarAnuncioSkuLote
            key={lojaId}
            lojaId={lojaId}
            lojaNome={lojas.find((l) => l.id === lojaId)?.nome ?? ""}
            aoGravar={recarregarHistorico}
          />
        )}
      </div>

      <div style={aba === "sku" && pesoEmLote ? undefined : { display: "none" }}>
        {lojaId === "" ? (
          <div className="rp-vazio">Escolha a loja ali em cima para conferir o peso dos anúncios.</div>
        ) : (
          <EditarAnuncioPesoLote key={lojaId} lojaId={lojaId} lojaNome={lojas.find((l) => l.id === lojaId)?.nome ?? ""} />
        )}
      </div>

      {precoAberto && (
        <div className="ea-textos" style={aba === "preco" ? undefined : { display: "none" }}>
          <EditarAnuncioPreco
            lojaId={lojaId}
            lojaNome={lojas.find((l) => l.id === lojaId)?.nome ?? ""}
            anuncio={anuncio ? { lojaId: anuncio.lojaId, itemId: anuncio.itemId, busca } : null}
            preencher={preencherPreco}
            aoUsarPreenchimento={preenchimentoDePrecoUsado}
            colar={colarNoLote}
            aoUsarColagem={colagemUsada}
            aoGravar={recarregarHistoricoPrecos}
          />
        </div>
      )}

      {estoqueAberto && (
        <div style={aba === "estoque" ? undefined : { display: "none" }}>
          {lojaId === "" ? (
            <div className="rp-vazio">Escolha a loja ali em cima para mudar o estoque.</div>
          ) : (
            <EditarAnuncioEstoque
              key={lojaId}
              lojaId={lojaId}
              lojaNome={lojas.find((l) => l.id === lojaId)?.nome ?? ""}
              anuncioBuscado={anuncio && anuncio.lojaId === lojaId ? anuncio.itemId : null}
            />
          )}
        </div>
      )}

      {anuncio && fotosAbertas && (
        <div className="ea-textos" style={aba === "fotos" ? undefined : { display: "none" }}>
          <EditarAnuncioFotos
            key={`${anuncio.lojaId}-${anuncio.itemId}-${busca}`}
            lojaId={anuncio.lojaId}
            itemId={anuncio.itemId}
            preencher={preencherFotos}
            aoUsarPreenchimento={preenchimentoDeFotosUsado}
            aoGravar={recarregarHistoricoFotos}
          />
        </div>
      )}

      {anuncio && textosAbertos && (
        <div className="ea-textos" style={aba === "sku" || aba === "preco" || aba === "fotos" || aba === "estoque" ? { display: "none" } : undefined}>
          <EditarAnuncioTextos
            key={`${anuncio.lojaId}-${anuncio.itemId}-${busca}`}
            lojaId={anuncio.lojaId}
            itemId={anuncio.itemId}
            aba={abaDeTexto}
            preencher={preencher}
            aoUsarPreenchimento={preenchimentoUsado}
            aoGravar={textoGravado}
          />
        </div>
      )}

      {anuncio && aba === "sku" && !skuEmLote && !pesoEmLote && (
        <div className="rp-cartao">
          <div className="ea-anuncio">
            {anuncio.foto && <img src={anuncio.foto} alt="" />}
            <div>
              <strong>{anuncio.titulo}</strong>
              <p className="rp-mudo">
                {anuncio.lojaNome} · {anuncio.itemId} · {moeda.format(anuncio.preco)}
              </p>
            </div>
          </div>

          {linhas.map((l) => (
            <div className="ea-linha" key={l.chave}>
              <strong>{l.nome}</strong>
              <div className="ea-sku">
                <div>{l.sku ?? "(sem SKU)"}</div>
                <small className="rp-mudo">{textoDoCusto(l.custo)}</small>
              </div>
              <div>
                <input
                  type="text"
                  className="ea-entrada"
                  placeholder="SKU novo"
                  value={novos[l.chave] ?? ""}
                  onChange={(e) => digitar(l.chave, e.target.value)}
                  onBlur={() => conferirCusto(l.chave)}
                  aria-label={`SKU novo — ${l.nome}`}
                />
                {l.chave in custosNovos && <small className="rp-mudo">{textoDoCusto(custosNovos[l.chave])}</small>}
              </div>
            </div>
          ))}

          {confirmando ? (
            <div className="rp-faixa rp-faixa-aviso">
              <div>
                <strong>Confirma a troca no anúncio {anuncio.itemId}?</strong>
                {mudancas.map((m) => (
                  <div key={m.chave} className="ea-sku">
                    {m.nome}: {m.sku ?? "(sem SKU)"} → <b>{m.novo}</b>
                  </div>
                ))}
                <div className="ea-acoes">
                  <button type="button" className="rp-botao rp-botao-primario" onClick={salvar} disabled={ocupado}>
                    Sim, trocar agora
                  </button>
                  <button type="button" className="rp-botao" onClick={() => setConfirmando(false)} disabled={ocupado}>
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
                onClick={() => setConfirmando(true)}
                disabled={mudancas.length === 0 || ocupado}
              >
                Alterar SKU
              </button>
            </div>
          )}
        </div>
      )}

      {aba === "sku" && !skuEmLote && !pesoEmLote && anuncio && anuncio.variacoes.length > 0 && (
        <EditarAnuncioAdicionarCor
          key={`add-${anuncio.lojaId}-${anuncio.itemId}-${busca}-${anuncio.variacoes.length}`}
          anuncio={anuncio}
          aoAdicionar={(novo) => {
            setAnuncio(novo);
            limparEdicao();
          }}
        />
      )}

      {aba === "sku" && !skuEmLote && !pesoEmLote && anuncio && (
        <EditarAnuncioTirarCores
          key={`${anuncio.lojaId}-${anuncio.itemId}-${busca}`}
          anuncio={anuncio}
          aoTirar={(novo) => {
            setAnuncio(novo);
            limparEdicao();
          }}
        />
      )}

      {aba === "sku" && historico.length > 0 && (
        <div className="rp-cartao ea-rolagem">
          <strong>Últimas trocas de SKU</strong>
          <table className="ea-historico">
            <thead>
              <tr>
                <th>Quando</th>
                <th>Quem</th>
                <th>Loja</th>
                <th>Anúncio</th>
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
                  <td>{h.itemId}</td>
                  <td>{h.skuAntigo ?? "(sem SKU)"}</td>
                  <td>{h.skuNovo}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {aba === "preco" && historicoPrecos.length > 0 && (
        <div className="rp-cartao ea-rolagem">
          <strong>Últimas trocas de preço</strong>
          <table className="ea-historico">
            <thead>
              <tr>
                <th>Quando</th>
                <th>Quem</th>
                <th>Loja</th>
                <th>Anúncio</th>
                <th>O quê</th>
                <th>Antes</th>
                <th>Depois</th>
                <th aria-label="Ação" />
              </tr>
            </thead>
            <tbody>
              {lotesDePreco.map((grupo) => {
                // Chegam da mais nova pra mais antiga: a última do grupo foi a
                // primeira gravada (em família, o anúncio que estava aberto).
                const h = grupo[grupo.length - 1];
                const mesmo = (campo: "precoAntes" | "precoDepois") => grupo.every((x) => x[campo] === h[campo]);
                return (
                  <tr key={h.id}>
                    <td>{new Date(h.criadoEm).toLocaleString("pt-BR")}</td>
                    <td>{h.usuarioNome ?? "—"}</td>
                    <td>{h.lojaNome}</td>
                    <td title={h.titulo ?? undefined}>
                      {h.itemId}
                      {grupo.length > 1 && <small className="ea-selo">+{grupo.length - 1} no mesmo lote</small>}
                    </td>
                    <td>{h.acao === "preco" ? "Preço cheio" : "Tirou o desconto individual"}</td>
                    <td>{mesmo("precoAntes") ? moedaDoHistorico(h.precoAntes) : "vários"}</td>
                    <td>{mesmo("precoDepois") ? moedaDoHistorico(h.precoDepois) : "vários"}</td>
                    <td>
                      {h.acao === "preco" &&
                        (grupo.length > 1 ? (
                          <button type="button" className="rp-botao ea-botao-pequeno" onClick={() => desfazerLote(grupo)} disabled={ocupado}>
                            Desfazer o lote
                          </button>
                        ) : (
                          <button type="button" className="rp-botao ea-botao-pequeno" onClick={() => voltarAoPrecoDeAntes(h)} disabled={ocupado}>
                            Voltar ao preço de antes
                          </button>
                        ))}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {aba === "fotos" && historicoFotos.length > 0 && (
        <div className="rp-cartao ea-rolagem">
          <strong>Últimas trocas de fotos</strong>
          <table className="ea-historico">
            <thead>
              <tr>
                <th>Quando</th>
                <th>Quem</th>
                <th>Loja</th>
                <th>Anúncio</th>
                <th>Antes</th>
                <th>Depois</th>
                <th aria-label="Ação" />
              </tr>
            </thead>
            <tbody>
              {historicoFotos.map((h) => (
                <tr key={h.id}>
                  <td>{new Date(h.criadoEm).toLocaleString("pt-BR")}</td>
                  <td>{h.usuarioNome ?? "—"}</td>
                  <td>{h.lojaNome}</td>
                  <td>
                    {h.itemId}
                    {h.titulo && <small className="ef-titulo">{h.titulo}</small>}
                  </td>
                  <td>
                    <Miniaturas estado={h.antes} />
                  </td>
                  <td>
                    <Miniaturas estado={h.depois} />
                  </td>
                  <td>
                    <button type="button" className="rp-botao ea-botao-pequeno" onClick={() => usarFotosDeAntes(h)} disabled={ocupado}>
                      Usar as fotos de antes
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {aba !== "sku" && aba !== "preco" && aba !== "fotos" && aba !== "estoque" && lotesDeTextos.length > 0 && (
        <div className="rp-cartao ea-rolagem">
          <strong>Últimas trocas de título, descrição e ficha</strong>
          <table className="ea-historico">
            <thead>
              <tr>
                <th>Quando</th>
                <th>Quem</th>
                <th>Loja</th>
                <th>Anúncio</th>
                <th>O quê</th>
                <th>Antes</th>
                <th>Depois</th>
                <th aria-label="Ação" />
              </tr>
            </thead>
            <tbody>
              {lotesDeTextos.map(({ principal: h, quantos }) => {
                const antes = resumoDoHistorico(h, "antes");
                const depois = resumoDoHistorico(h, "depois");
                return (
                  <tr key={h.id}>
                    <td>{new Date(h.criadoEm).toLocaleString("pt-BR")}</td>
                    <td>{h.usuarioNome ?? "—"}</td>
                    <td>{h.lojaNome}</td>
                    <td>
                      {h.itemId}
                      {quantos > 1 && <small className="ea-selo">+{quantos - 1} da família</small>}
                    </td>
                    <td>{NOME_DO_CAMPO[h.campo]}</td>
                    <td title={cortar(antes, 1200)}>{cortar(antes, 70)}</td>
                    <td title={cortar(depois, 1200)}>{cortar(depois, 70)}</td>
                    <td>
                      <button type="button" className="rp-botao ea-botao-pequeno" onClick={() => usarODeAntes(h)} disabled={ocupado}>
                        Usar o de antes
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
