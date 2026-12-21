import {
  useCallback,
  useEffect,
  useState,
  type ChangeEvent,
  type ComponentProps,
  type CSSProperties,
  type FormEvent,
  type ReactNode,
} from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  fetchPensamentosAds,
  perguntarGrowthHacker,
  fetchMensagensGrowthHacker,
  perguntarDiretorAds,
  perguntarDiretorAdsShopee,
  perguntarConsultorPreco,
  fetchBriefingsGrowthHacker,
  verificarBriefingGrowthHackerAgora,
  tratarFotoProduto,
  criarArtePromocional,
  gerarKitFotos,
  fetchPerfisImagens,
  criarPerfilImagens,
  excluirPerfilImagens,
  buscarDadosAnuncio,
  fetchReferenciasPerfil,
  favoritarReferenciaPerfil,
  fetchOportunidades,
  verificarOportunidadesAgora,
  fetchPensamentosCatalogo,
  fetchPensamentosConversao,
  fetchPensamentosCriacaoAds,
  verificarCriacaoAdsAgora,
  fetchHistoricoChatShopee,
  verificarChatShopeeAgora,
  fetchPlanoDiario,
  verificarPlanoDiarioAgora,
  marcarItemPlano,
  fetchResumoEscritorio,
  fetchVendasRecentes,
  fetchRelatorioGeral,
  type SugestaoOriginalKit,
  type RespostaChatAgente,
} from "../api/agentes";
import type {
  PensamentoAds,
  MensagemChat,
  PerfilImagens,
  Oportunidade,
  PensamentoCatalogo,
  PensamentoConversao,
  PensamentoCriacaoAds,
  RespostaChatShopee,
  PlanoDiario,
  ResumoEscritorio,
  BriefingGrowthHacker,
} from "../types/agentes";
import { formatDataHora, formatCurrency } from "../utils/format";
import { fetchLojas, fetchLojasShopee, type Loja } from "../api/lojas";

// Robô parado num ambiente (só chão + paredes, sem móveis) com um balão de
// fala animado (efeito "digitando...") ao lado. Desenhado à mão em SVG, no
// mesmo espírito dos ícones de components/icons.tsx.

const TILE_W = 30;
const TILE_H = 15;
const GRID = 5;
const WALL_H = 70;
const ORIGEM_X = 150;
const ORIGEM_Y = 90;

const COR_PAREDE = "#3f66c4";
const COR_PISO_1 = "#c9a06c";
const COR_PISO_2 = "#b98f57";

interface Ponto {
  x: number;
  y: number;
}

function isoPoint(x: number, y: number): Ponto {
  return { x: ORIGEM_X + (x - y) * (TILE_W / 2), y: ORIGEM_Y + (x + y) * (TILE_H / 2) };
}

function pontosStr(pts: Ponto[]): string {
  return pts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
}

// Clareia (fator > 1) ou escurece (fator < 1) uma cor hex — usado pra
// sombrear as duas paredes a partir de uma cor base só.
function sombrear(hex: string, fator: number): string {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  const ajustar = (c: number) => Math.max(0, Math.min(255, Math.round(c * fator)));
  const paraHex = (c: number) => ajustar(c).toString(16).padStart(2, "0");
  return `#${paraHex(r)}${paraHex(g)}${paraHex(b)}`;
}

function misturar(p1: Ponto, p2: Ponto, t: number): Ponto {
  return { x: p1.x + (p2.x - p1.x) * t, y: p1.y + (p2.y - p1.y) * t };
}

// Interpola um ponto dentro de um quadrilátero (A=canto 0,0 · B=canto 1,0 ·
// C=canto 1,1 · D=canto 0,1) — usado pra encaixar conteúdo (gráfico da
// tela, lombada dos livros) alinhado com a face isométrica certa, em vez de
// desenhar "colado" por cima sem respeitar a perspectiva.
function dentroDaFace(A: Ponto, B: Ponto, C: Ponto, D: Ponto, u: number, v: number): Ponto {
  return misturar(misturar(A, B, u), misturar(D, C, u), v);
}

interface FaceQuad {
  A: Ponto;
  B: Ponto;
  C: Ponto;
  D: Ponto;
}

// Caixa 3D no grid isométrico — base de toda a mobília (mesa, monitor,
// estante, cadeira). "elevar" empilha caixas em cima de outras (ex.:
// monitor em cima da mesa). Devolve as 3 faces prontas pra desenhar mais a
// face direita "crua" (4 cantos), pra quem precisar encaixar conteúdo nela.
function caixaIso(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  altura: number,
  elevar: number,
  corBase: string,
  projetar: (x: number, y: number) => Ponto = isoPoint
) {
  const subir = (p: Ponto, h: number) => ({ x: p.x, y: p.y - h });
  const A = subir(projetar(x0, y0), elevar);
  const B = subir(projetar(x1, y0), elevar);
  const C = subir(projetar(x1, y1), elevar);
  const D = subir(projetar(x0, y1), elevar);
  const Ac = subir(A, altura);
  const Bc = subir(B, altura);
  const Cc = subir(C, altura);
  const Dc = subir(D, altura);
  const borda = sombrear(corBase, 0.5);
  // "esquerda" é a face voltada pra frente-esquerda (aresta D-C, onde x
  // varia) — normalmente a mais larga e a que fica de frente pro
  // personagem, então é nela que encaixamos conteúdo (tela do monitor,
  // lombada dos livros). "direita" (aresta B-C, y varia) fica de perfil.
  const faceEsquerda: FaceQuad = { A: D, B: C, C: Cc, D: Dc };
  const faceDireita: FaceQuad = { A: B, B: C, C: Cc, D: Bc };
  return {
    esquerda: (
      <polygon points={pontosStr([D, C, Cc, Dc])} fill={sombrear(corBase, 0.62)} stroke={borda} strokeWidth="0.5" />
    ),
    direita: <polygon points={pontosStr([B, C, Cc, Bc])} fill={sombrear(corBase, 0.85)} stroke={borda} strokeWidth="0.5" />,
    topo: <polygon points={pontosStr([Ac, Bc, Cc, Dc])} fill={sombrear(corBase, 1.18)} stroke={borda} strokeWidth="0.5" />,
    faceEsquerda,
    faceDireita,
  };
}

function Mobilia({
  x0,
  y0,
  x1,
  y1,
  altura,
  elevar = 0,
  cor,
}: {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  altura: number;
  elevar?: number;
  cor: string;
}) {
  const caixa = caixaIso(x0, y0, x1, y1, altura, elevar, cor);
  return (
    <g>
      {caixa.esquerda}
      {caixa.direita}
      {caixa.topo}
    </g>
  );
}

// Mesa com monitor em cima — a "tela" é um gráfico de linha ascendente
// encaixado na face isométrica certa (via dentroDaFace), com um ponto
// pulsando no fim pra dar a sensação de dado ao vivo.
function MesaComMonitor({ alerta }: { alerta: boolean }) {
  const mesa = caixaIso(2.3, 0.3, 4.3, 1.0, 24, 0, "#2b2f3a");
  const monitor = caixaIso(2.9, 0.42, 3.7, 0.6, 18, 24, "#14161d");
  const { A, B, C, D } = monitor.faceEsquerda;
  const valores = [0.15, 0.38, 0.3, 0.58, 0.48, 0.72, 0.9];
  const pontosGrafico = valores.map((v, i) => dentroDaFace(A, B, C, D, 0.12 + (i / (valores.length - 1)) * 0.76, 0.18 + v * 0.62));
  const linha = pontosGrafico.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
  const ponta = pontosGrafico[pontosGrafico.length - 1];
  const corLinha = alerta ? "var(--critical-text)" : "var(--good-text)";
  return (
    <g>
      {mesa.esquerda}
      {mesa.direita}
      {mesa.topo}
      {monitor.esquerda}
      {monitor.direita}
      {monitor.topo}
      <polygon points={pontosStr([A, B, C, D])} fill="#0c2a22" />
      <polyline
        points={linha}
        fill="none"
        stroke={corLinha}
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        className="agente-grafico-linha"
      />
      <circle cx={ponta.x} cy={ponta.y} r={2.2} fill={corLinha} className="agente-grafico-ponto" />
    </g>
  );
}

// Estante contra a parede esquerda, com "lombadas" de livro encaixadas na
// face isométrica e um vasinho de planta no topo.
function Estante() {
  const caixa = caixaIso(0.2, 1.0, 0.9, 1.8, 58, 0, "#3a2e22");
  const { A, B, C, D } = caixa.faceEsquerda;
  const cores = ["#b0463c", "#3f66c4", "#e8b84b"];
  const livros = cores.map((cor, i) => {
    const p0 = dentroDaFace(A, B, C, D, 0.14 + i * 0.24, 0.5);
    const p1 = dentroDaFace(A, B, C, D, 0.3 + i * 0.24, 0.86);
    return (
      <rect
        key={cor}
        x={Math.min(p0.x, p1.x)}
        y={p0.y}
        width={Math.max(2, Math.abs(p1.x - p0.x))}
        height={Math.abs(p1.y - p0.y)}
        fill={cor}
      />
    );
  });
  const topoCentro = dentroDaFace(A, B, C, D, 0.5, 0);
  return (
    <g>
      {caixa.esquerda}
      {caixa.direita}
      {caixa.topo}
      {livros}
      <circle cx={topoCentro.x - 4} cy={topoCentro.y - 5} r={4.5} fill="#3f8f5c" />
      <circle cx={topoCentro.x + 3} cy={topoCentro.y - 7} r={3.5} fill="#4aa568" />
    </g>
  );
}

// Luminária de chão, com um brilho quentinho pulsando devagar.
function Luminaria() {
  const base = isoPoint(4.7, 1.1);
  const topo = { x: base.x, y: base.y - 56 };
  return (
    <g>
      <ellipse cx={base.x} cy={base.y} rx={5} ry={2.4} fill={sombrear("#5b4a35", 0.6)} />
      <line x1={base.x} y1={base.y} x2={topo.x} y2={topo.y} stroke="#5b4a35" strokeWidth="2" />
      <ellipse cx={topo.x} cy={topo.y - 6} rx={9} ry={5} fill="#f2e2b8" stroke={sombrear("#f2e2b8", 0.7)} strokeWidth="1" />
      <ellipse cx={topo.x} cy={topo.y - 3} rx={12} ry={9} fill="#fff4d6" opacity={0.3} className="agente-luz-brilho" />
    </g>
  );
}

// Balão de chat com 3 pontinhos que "pulsam" em sequência, tipo indicador
// de "digitando" de app de mensagem.
function BalaoFala() {
  return (
    <g className="agente-balao">
      <path
        d="M4 2 H60 A6 6 0 0 1 66 8 V30 A6 6 0 0 1 60 36 H20 L10 46 V36 H4 A6 6 0 0 1 -2 30 V8 A6 6 0 0 1 4 2 Z"
        transform="translate(2,0)"
        fill="var(--bg-panel-alt)"
        stroke="var(--border-strong)"
        strokeWidth="1.5"
      />
      <circle className="agente-ponto agente-ponto-1" cx={20} cy={19} r={3.2} fill="var(--text-secondary)" />
      <circle className="agente-ponto agente-ponto-2" cx={34} cy={19} r={3.2} fill="var(--text-secondary)" />
      <circle className="agente-ponto agente-ponto-3" cx={48} cy={19} r={3.2} fill="var(--text-secondary)" />
    </g>
  );
}

// Corpo do personagem humano, estilo ilustração plana (formas arredondadas,
// cores vivas) — usado tanto parado (sala pequena) quanto andando (sala
// grande do Modo TV). "corStatus" é o crachá colorido no peito que reage a
// ter pendência ou não; sem ele, o personagem não carrega esse tipo de sinal.
function CorpoHumano({ cor, corStatus }: { cor: string; corStatus?: string }) {
  return (
    <g className="agente-personagem">
      <rect x={-9} y={-24} width={7} height={26} rx={3} fill="#2b2f3a" />
      <rect x={2} y={-24} width={7} height={26} rx={3} fill="#2b2f3a" />
      <rect x={-13} y={-52} width={26} height={32} rx={9} fill={cor} stroke={sombrear(cor, 0.7)} strokeWidth="1.5" />
      <rect x={-17} y={-49} width={6} height={22} rx={3} fill={cor} />
      <rect x={11} y={-49} width={6} height={22} rx={3} fill={cor} />
      <circle cx={0} cy={-62} r={12} fill="#e8b892" stroke="#c99569" strokeWidth="1.2" />
      <path d="M -12 -66 A 12 12 0 0 1 12 -66 L 12 -71 A 13 13 0 0 0 -12 -71 Z" fill="#3b2a1e" />
      <circle cx={-4} cy={-61} r={1.4} fill="#20232b" />
      <circle cx={4} cy={-61} r={1.4} fill="#20232b" />
      {corStatus && <circle cx={0} cy={-39} r={4} fill={corStatus} stroke="#fff" strokeWidth="1.2" />}
    </g>
  );
}

// Personagem humano parado, com balão de fala — usado na sala pequena de
// cada agente (um personagem só, sem animação de andar).
function PersonagemHumano({
  pe,
  cor,
  corStatus,
  escala = 1,
}: {
  pe: Ponto;
  cor: string;
  corStatus?: string;
  escala?: number;
}) {
  return (
    <g transform={`translate(${pe.x}, ${pe.y}) scale(${escala})`}>
      <ellipse cx={0} cy={2} rx={17} ry={5} fill="rgba(0,0,0,0.3)" />
      <CorpoHumano cor={cor} corStatus={corStatus} />
      <g transform="translate(16, -78) scale(0.75)">
        <BalaoFala />
      </g>
    </g>
  );
}

// Personagem humano andando de um lado pro outro (mesa ↔ área comum) — sem
// atributo "transform" estático no grupo animado (só a animação CSS cuida
// da posição), pra não repetir o gotcha de atributo x animação brigando.
function PersonagemAndante({
  id,
  nome,
  deskPe,
  comumPe,
  cor,
  corStatus,
  escala = 1,
  atrasoS = 0,
}: {
  id: string;
  nome: string;
  deskPe: Ponto;
  comumPe: Ponto;
  cor: string;
  corStatus?: string;
  escala?: number;
  atrasoS?: number;
}) {
  const anim = `agente-andar-${id}`;
  // Nome fica fora do <g scale(escala)> do corpo, senão a fonte encolheria
  // junto (personagens pequenos ficariam com texto ilegível) — só a altura
  // (topo da cabeça é y=-71 no corpo sem escala) acompanha a escala do corpo.
  const alturaNome = -71 * escala - 6;
  return (
    <>
      <style>{`
        @keyframes ${anim} {
          0%, 14% { transform: translate(${deskPe.x}px, ${deskPe.y}px); }
          40%, 60% { transform: translate(${comumPe.x}px, ${comumPe.y}px); }
          86%, 100% { transform: translate(${deskPe.x}px, ${deskPe.y}px); }
        }
      `}</style>
      {/* atraso negativo defasa os 3 personagens entre si — sem isso os 3
          chegam na área comum ao mesmo tempo e as etiquetas de nome se
          amontoam; com fases diferentes, o encontro vira exceção rápida
          em vez de regra constante. */}
      <g style={{ animation: `${anim} 18s ease-in-out infinite`, animationDelay: `${atrasoS}s` }}>
        <g transform={`scale(${escala})`}>
          <ellipse cx={0} cy={2} rx={17} ry={5} fill="rgba(0,0,0,0.3)" />
          <CorpoHumano cor={cor} corStatus={corStatus} />
        </g>
        <NomePersonagem nome={nome} y={alturaNome} />
      </g>
    </>
  );
}

// Etiqueta com o nome do agente + bolinha verde de "online", flutuando acima
// da cabeça. Contorno escuro no texto (em vez de uma placa de fundo) pra
// continuar legível em qualquer parte do piso/parede, sem virar um bloco
// sólido grande demais pra essas mesas próximas umas das outras.
function NomePersonagem({ nome, y }: { nome: string; y: number }) {
  const larguraAprox = nome.length * 1.9;
  return (
    <g transform={`translate(0, ${y})`}>
      <text
        textAnchor="middle"
        fontSize="6.5"
        fontWeight={700}
        fill="#fff"
        stroke="rgba(10,12,18,0.75)"
        strokeWidth={2.2}
        paintOrder="stroke"
      >
        {nome}
      </text>
      <circle cx={larguraAprox + 5} cy={-2} r={2} fill="#3fbf6f" stroke="#0e2e1c" strokeWidth={0.6} />
    </g>
  );
}

const COR_ADS = "#3b82c4";

function IlustracaoAgente({ alerta }: { alerta: boolean }) {
  const corStatus = alerta ? "var(--critical-text)" : "var(--good-text)";

  const costas = isoPoint(0, 0);
  const cantoDireito = isoPoint(GRID, 0);
  const cantoEsquerdo = isoPoint(0, GRID);
  const paredeEsquerda = pontosStr([
    cantoEsquerdo,
    costas,
    { x: costas.x, y: costas.y - WALL_H },
    { x: cantoEsquerdo.x, y: cantoEsquerdo.y - WALL_H },
  ]);
  const paredeDireita = pontosStr([
    costas,
    cantoDireito,
    { x: cantoDireito.x, y: cantoDireito.y - WALL_H },
    { x: costas.x, y: costas.y - WALL_H },
  ]);

  const tiles = [];
  for (let gx = 0; gx < GRID; gx++) {
    for (let gy = 0; gy < GRID; gy++) {
      const p0 = isoPoint(gx, gy);
      const p1 = isoPoint(gx + 1, gy);
      const p2 = isoPoint(gx + 1, gy + 1);
      const p3 = isoPoint(gx, gy + 1);
      const escuro = (gx + gy) % 2 === 0;
      tiles.push(
        <polygon
          key={`${gx}-${gy}`}
          points={pontosStr([p0, p1, p2, p3])}
          fill={escuro ? COR_PISO_1 : COR_PISO_2}
          stroke={sombrear(COR_PISO_2, 0.7)}
          strokeWidth="0.5"
        />
      );
    }
  }

  const pePersonagem = isoPoint(1.7, 3.6);

  return (
    <svg viewBox="0 0 300 220" className="agente-svg" role="img" aria-label="Sala do agente Analista de Ads">
      <polygon points={paredeEsquerda} fill={sombrear(COR_PAREDE, 0.65)} stroke={sombrear(COR_PAREDE, 0.4)} strokeWidth="1" />
      <polygon points={paredeDireita} fill={sombrear(COR_PAREDE, 0.9)} stroke={sombrear(COR_PAREDE, 0.4)} strokeWidth="1" />
      {tiles}
      <Estante />
      <MesaComMonitor alerta={alerta} />
      <Luminaria />
      <Mobilia x0={2.9} y0={1.5} x1={3.7} y1={2.1} altura={9} cor="#1c1f26" />
      <Mobilia x0={3.0} y0={1.95} x1={3.6} y1={2.1} altura={28} elevar={9} cor="#20232b" />
      <PersonagemHumano pe={pePersonagem} cor={COR_ADS} corStatus={corStatus} escala={0.65} />
    </svg>
  );
}

// Escritório grande e compartilhado (Modo TV) — mesma técnica isométrica da
// sala pequena, mas com sua própria projeção (grid maior, origem própria)
// pra caber as 5 mesas: Analista de Ads, Agente de Imagens, Agente de
// Oportunidades, Agente de Catálogo e Agente de Conversão. Os personagens
// andam da mesa deles até uma área comum no meio da sala e voltam, num
// loop. Largura (X) maior que profundidade (Y) de propósito — a fileira de
// mesas cresce pro lado conforme entram agentes novos, sem precisar deixar
// a sala mais funda (que ficaria vazia demais no fundo).
const GRID_X_G = 13;
const GRID_Y_G = 8;
const TILE_W_G = 26;
const TILE_H_G = 13;
const WALL_H_G = 85;
const ORIGEM_X_G = 208;
const ORIGEM_Y_G = 90;

function isoPointG(x: number, y: number): Ponto {
  return { x: ORIGEM_X_G + (x - y) * (TILE_W_G / 2), y: ORIGEM_Y_G + (x + y) * (TILE_H_G / 2) };
}

const COR_IMAGENS = "#a855c9";
const COR_OPORTUNIDADES = "#d9a33e";
const COR_CATALOGO = "#2dd4bf";
const COR_CONVERSAO = "#f97316";
const COR_GROWTH = "#e11d48";
const COR_CRIACAO_ADS = "#22c55e";
const COR_VENDA = "#22c55e";
const COR_VENDA_NEGATIVA = "#ef4444";

// Mesa com monitor mostrando um gráfico (Ads) ou um ícone de foto (Imagens)
// — mesma estrutura da MesaComMonitor da sala pequena, só que deslocável no
// grid maior e com conteúdo de tela configurável.
function MesaGrande({
  x0,
  tipo,
  alerta,
}: {
  x0: number;
  tipo: "ads" | "imagens" | "oportunidades" | "catalogo" | "conversao" | "vaga";
  alerta?: boolean;
}) {
  const mesa = caixaIso(x0, 0.3, x0 + 1.6, 1.0, 22, 0, "#2b2f3a", isoPointG);
  const monitor =
    tipo !== "vaga" ? caixaIso(x0 + 0.5, 0.42, x0 + 1.1, 0.6, 16, 22, "#14161d", isoPointG) : null;
  const telaConteudo = (() => {
    if (!monitor) return null;
    const { A, B, C, D } = monitor.faceEsquerda;
    if (tipo === "ads") {
      const valores = [0.15, 0.38, 0.3, 0.58, 0.48, 0.72, 0.9];
      const pontos = valores.map((v, i) => dentroDaFace(A, B, C, D, 0.12 + (i / (valores.length - 1)) * 0.76, 0.18 + v * 0.62));
      const linha = pontos.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
      const ponta = pontos[pontos.length - 1];
      const corLinha = alerta ? "var(--critical-text)" : "var(--good-text)";
      return (
        <>
          <polygon points={pontosStr([A, B, C, D])} fill="#0c2a22" />
          <polyline
            points={linha}
            fill="none"
            stroke={corLinha}
            strokeWidth="1.4"
            strokeLinecap="round"
            strokeLinejoin="round"
            className="agente-grafico-linha"
          />
          <circle cx={ponta.x} cy={ponta.y} r={1.9} fill={corLinha} className="agente-grafico-ponto" />
        </>
      );
    }
    if (tipo === "oportunidades") {
      // Ícone de tendência subindo — o trabalho desse agente é apontar SKU
      // "em alta" no grupo, então a tela mostra uma linha crescente em vez
      // do gráfico de ACOS (Ads) ou do ícone de foto (Imagens).
      const pontos = [
        dentroDaFace(A, B, C, D, 0.14, 0.2),
        dentroDaFace(A, B, C, D, 0.42, 0.4),
        dentroDaFace(A, B, C, D, 0.66, 0.32),
        dentroDaFace(A, B, C, D, 0.9, 0.78),
      ];
      const linha = pontos.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
      const ponta = pontos[pontos.length - 1];
      return (
        <>
          <polygon points={pontosStr([A, B, C, D])} fill="#2a2410" />
          <polyline
            points={linha}
            fill="none"
            stroke={COR_OPORTUNIDADES}
            strokeWidth="1.4"
            strokeLinecap="round"
            strokeLinejoin="round"
            className="agente-grafico-linha"
          />
          <circle cx={ponta.x} cy={ponta.y} r={1.9} fill={COR_OPORTUNIDADES} className="agente-grafico-ponto" />
        </>
      );
    }
    if (tipo === "catalogo") {
      // Ícone de etiqueta de preço (pentágono + furo) — o trabalho desse
      // agente é sobre preço/margem de catálogo, não uma métrica ao longo
      // do tempo, então não faz sentido um gráfico de linha aqui.
      const etiqueta = pontosStr([
        dentroDaFace(A, B, C, D, 0.2, 0.28),
        dentroDaFace(A, B, C, D, 0.62, 0.28),
        dentroDaFace(A, B, C, D, 0.86, 0.5),
        dentroDaFace(A, B, C, D, 0.62, 0.72),
        dentroDaFace(A, B, C, D, 0.2, 0.72),
      ]);
      const furo = dentroDaFace(A, B, C, D, 0.34, 0.5);
      return (
        <>
          <polygon points={pontosStr([A, B, C, D])} fill="#0f2e2a" />
          <polygon points={etiqueta} fill={COR_CATALOGO} opacity={0.85} />
          <circle cx={furo.x} cy={furo.y} r={1.6} fill="#0f2e2a" />
        </>
      );
    }
    if (tipo === "conversao") {
      // Ícone de funil (largo em cima, estreito embaixo) — visitas entrando
      // largo, vendas saindo estreito, a metáfora visual da conversão.
      const funil = pontosStr([
        dentroDaFace(A, B, C, D, 0.16, 0.22),
        dentroDaFace(A, B, C, D, 0.84, 0.22),
        dentroDaFace(A, B, C, D, 0.6, 0.58),
        dentroDaFace(A, B, C, D, 0.6, 0.78),
        dentroDaFace(A, B, C, D, 0.4, 0.78),
        dentroDaFace(A, B, C, D, 0.4, 0.58),
      ]);
      return (
        <>
          <polygon points={pontosStr([A, B, C, D])} fill="#3a1f08" />
          <polygon points={funil} fill={COR_CONVERSAO} opacity={0.85} />
        </>
      );
    }
    // Agente de Imagens: um "ícone de foto" simples (retângulo + montanha +
    // sol) em vez de gráfico, já que o trabalho dele não é métrica.
    const centro = dentroDaFace(A, B, C, D, 0.5, 0.5);
    const canto1 = dentroDaFace(A, B, C, D, 0.2, 0.75);
    const canto2 = dentroDaFace(A, B, C, D, 0.5, 0.4);
    const canto3 = dentroDaFace(A, B, C, D, 0.8, 0.75);
    return (
      <>
        <polygon points={pontosStr([A, B, C, D])} fill="#1a1030" />
        <polygon points={pontosStr([canto1, canto2, canto3])} fill="#a855c9" opacity={0.8} />
        <circle cx={centro.x + 4} cy={centro.y - 5} r={2} fill="#f2e2b8" />
      </>
    );
  })();
  return (
    <g>
      {mesa.esquerda}
      {mesa.direita}
      {mesa.topo}
      {monitor && (
        <>
          {monitor.esquerda}
          {monitor.direita}
          {monitor.topo}
          {telaConteudo}
        </>
      )}
      {tipo === "vaga" && (
        <text
          x={isoPointG(x0 + 0.8, 0.65).x}
          y={isoPointG(x0 + 0.8, 0.65).y - 26}
          textAnchor="middle"
          fontSize="7"
          fill="var(--text-muted)"
        >
          Em breve
        </text>
      )}
    </g>
  );
}

function EscritorioCompartilhado({ alertaAds }: { alertaAds: boolean }) {
  const costas = isoPointG(0, 0);
  const cantoDireito = isoPointG(GRID_X_G, 0);
  const cantoEsquerdo = isoPointG(0, GRID_Y_G);
  const paredeEsquerda = pontosStr([
    cantoEsquerdo,
    costas,
    { x: costas.x, y: costas.y - WALL_H_G },
    { x: cantoEsquerdo.x, y: cantoEsquerdo.y - WALL_H_G },
  ]);
  const paredeDireita = pontosStr([
    costas,
    cantoDireito,
    { x: cantoDireito.x, y: cantoDireito.y - WALL_H_G },
    { x: costas.x, y: costas.y - WALL_H_G },
  ]);

  const tiles = [];
  for (let gx = 0; gx < GRID_X_G; gx++) {
    for (let gy = 0; gy < GRID_Y_G; gy++) {
      const p0 = isoPointG(gx, gy);
      const p1 = isoPointG(gx + 1, gy);
      const p2 = isoPointG(gx + 1, gy + 1);
      const p3 = isoPointG(gx, gy + 1);
      const escuro = (gx + gy) % 2 === 0;
      tiles.push(
        <polygon
          key={`${gx}-${gy}`}
          points={pontosStr([p0, p1, p2, p3])}
          fill={escuro ? COR_PISO_1 : COR_PISO_2}
          stroke={sombrear(COR_PISO_2, 0.7)}
          strokeWidth="0.5"
        />
      );
    }
  }

  const bookshelfCaixa = caixaIso(0.2, 2.0, 0.9, 2.8, 58, 0, "#3a2e22", isoPointG);
  const bookshelfFace = bookshelfCaixa.faceEsquerda;
  const cores = ["#b0463c", "#3f66c4", "#e8b84b"];
  const livros = cores.map((cor, i) => {
    const p0 = dentroDaFace(bookshelfFace.A, bookshelfFace.B, bookshelfFace.C, bookshelfFace.D, 0.14 + i * 0.24, 0.5);
    const p1 = dentroDaFace(bookshelfFace.A, bookshelfFace.B, bookshelfFace.C, bookshelfFace.D, 0.3 + i * 0.24, 0.86);
    return (
      <rect
        key={cor}
        x={Math.min(p0.x, p1.x)}
        y={p0.y}
        width={Math.max(2, Math.abs(p1.x - p0.x))}
        height={Math.abs(p1.y - p0.y)}
        fill={cor}
      />
    );
  });
  const topoEstante = dentroDaFace(bookshelfFace.A, bookshelfFace.B, bookshelfFace.C, bookshelfFace.D, 0.5, 0);

  // Duas luminárias em vez de uma só — a sala ficou larga demais (5 mesas)
  // pra uma lâmpada central iluminar de ponta a ponta sem parecer esquisito.
  const luminarias = [isoPointG(3.6, 6.4), isoPointG(9.6, 6.4)].map((base) => ({
    base,
    topo: { x: base.x, y: base.y - 60 },
  }));

  const deskAds = isoPointG(1.6, 3.0);
  const deskImagens = isoPointG(4.6, 3.0);
  const deskOportunidades = isoPointG(6.6, 3.0);
  const deskCatalogo = isoPointG(8.8, 3.0);
  const deskConversao = isoPointG(11.2, 3.0);
  const comumAds = isoPointG(2.2, 5.8);
  const comumImagens = isoPointG(4.4, 5.8);
  const comumOportunidades = isoPointG(6.6, 5.8);
  const comumCatalogo = isoPointG(8.8, 5.6);
  const comumConversao = isoPointG(11.0, 5.9);

  return (
    <svg viewBox="0 0 500 260" className="agente-svg agente-svg-grande" role="img" aria-label="Escritório compartilhado dos agentes">
      <polygon points={paredeEsquerda} fill={sombrear(COR_PAREDE, 0.65)} stroke={sombrear(COR_PAREDE, 0.4)} strokeWidth="1" />
      <polygon points={paredeDireita} fill={sombrear(COR_PAREDE, 0.9)} stroke={sombrear(COR_PAREDE, 0.4)} strokeWidth="1" />
      {tiles}

      <g>
        {bookshelfCaixa.esquerda}
        {bookshelfCaixa.direita}
        {bookshelfCaixa.topo}
        {livros}
        <circle cx={topoEstante.x - 4} cy={topoEstante.y - 5} r={4.5} fill="#3f8f5c" />
        <circle cx={topoEstante.x + 3} cy={topoEstante.y - 7} r={3.5} fill="#4aa568" />
      </g>

      <MesaGrande x0={1.0} tipo="ads" alerta={alertaAds} />
      <MesaGrande x0={3.4} tipo="imagens" />
      <MesaGrande x0={5.8} tipo="oportunidades" />
      <MesaGrande x0={8.2} tipo="catalogo" />
      <MesaGrande x0={10.6} tipo="conversao" />

      {luminarias.map((l, i) => (
        <g key={i}>
          <ellipse cx={l.base.x} cy={l.base.y} rx={5} ry={2.4} fill={sombrear("#5b4a35", 0.6)} />
          <line x1={l.base.x} y1={l.base.y} x2={l.topo.x} y2={l.topo.y} stroke="#5b4a35" strokeWidth="2" />
          <ellipse cx={l.topo.x} cy={l.topo.y - 6} rx={9} ry={5} fill="#f2e2b8" stroke={sombrear("#f2e2b8", 0.7)} strokeWidth="1" />
          <ellipse cx={l.topo.x} cy={l.topo.y - 3} rx={12} ry={9} fill="#fff4d6" opacity={0.3} className="agente-luz-brilho" />
        </g>
      ))}

      <PersonagemAndante
        id="ads"
        nome="Analista de Ads"
        deskPe={deskAds}
        comumPe={comumAds}
        cor={COR_ADS}
        corStatus={alertaAds ? "var(--critical-text)" : "var(--good-text)"}
        escala={0.6}
        atrasoS={0}
      />
      <PersonagemAndante
        id="imagens"
        nome="Designer"
        deskPe={deskImagens}
        comumPe={comumImagens}
        cor={COR_IMAGENS}
        escala={0.6}
        atrasoS={-3.6}
      />
      <PersonagemAndante
        id="oportunidades"
        nome="Gestão de Oportunidades"
        deskPe={deskOportunidades}
        comumPe={comumOportunidades}
        cor={COR_OPORTUNIDADES}
        escala={0.6}
        atrasoS={-7.2}
      />
      <PersonagemAndante
        id="catalogo"
        nome="Analista de Catálogo"
        deskPe={deskCatalogo}
        comumPe={comumCatalogo}
        cor={COR_CATALOGO}
        escala={0.6}
        atrasoS={-10.8}
      />
      <PersonagemAndante
        id="conversao"
        nome="Analista de Funil"
        deskPe={deskConversao}
        comumPe={comumConversao}
        cor={COR_CONVERSAO}
        escala={0.6}
        atrasoS={-14.4}
      />
    </svg>
  );
}

// Vários agentes (Analista de Ads, Growth Hacker, Conversão, Catálogo)
// escrevem em Markdown de verdade (tabelas, negrito, títulos — parte do
// próprio system prompt de cada um). Tabela tem componente próprio só pra
// poder rolar na horizontal dentro de um card/bolha estreito, sem quebrar
// o layout.
const MARKDOWN_COMPONENTES = {
  table: (props: ComponentProps<"table">) => (
    <div className="markdown-tabela-wrap">
      <table {...props} />
    </div>
  ),
};

// Raciocínio real da IA (não é texto inventado pra decoração — é a análise
// que a própria Claude escreve, ver backend/src/services/agenteAdsService.ts).
// Um card por rodada de verificação, texto corrido preservando as quebras de
// linha originais — formato único do feed (sem cards por campanha).
function PensamentoCard({
  pensamento,
}: {
  pensamento: { pensamento: string; criadoEm: string; janela?: string; lojaNome?: string | null };
}) {
  const [expandido, setExpandido] = useState(false);
  return (
    <div className="agente-pensamento-card">
      <div className="agente-card-topo">
        <div className="agente-card-tags">
          {pensamento.lojaNome && <span className="agente-card-janela">{pensamento.lojaNome}</span>}
          {pensamento.janela !== undefined && (
            <span className="agente-card-janela">{pensamento.janela === "hoje" ? "Hoje" : "7 dias"}</span>
          )}
        </div>
        <span className="financeiro-td-mudo">{formatDataHora(pensamento.criadoEm)}</span>
      </div>
      <div className={`agente-pensamento-texto markdown-conteudo ${expandido ? "agente-pensamento-expandido" : ""}`}>
        <Markdown remarkPlugins={[remarkGfm]} components={MARKDOWN_COMPONENTES}>
          {pensamento.pensamento}
        </Markdown>
      </div>
      <button type="button" className="agente-pensamento-toggle" onClick={() => setExpandido((v) => !v)}>
        {expandido ? "Mostrar menos" : "Ler tudo"}
      </button>
    </div>
  );
}

// Igual a MensagemChat, mas com o raciocínio (thinking) da IA guardado à
// parte — só pra exibição local, não é reenviado como histórico (o backend
// só precisa de papel+texto pra reconstruir a conversa).
interface MensagemExibida extends MensagemChat {
  pensamento?: string | null;
}


interface SugestaoChatAgente {
  label: string;
  texto: string;
}

interface PropsChatAgente {
  perguntar: (pergunta: string, historico: MensagemChat[]) => Promise<RespostaChatAgente>;
  placeholder?: string;
  mensagemVazia?: string;
  // Histórico já existente pra pré-carregar a conversa (ex.: Growth Hacker,
  // que persiste no servidor) — undefined/omitido = começa vazia, como os
  // agentes sem histórico salvo (ex.: Diretor de Ads).
  mensagensIniciais?: MensagemChat[];
  // Perguntas prontas, pra não precisar digitar de novo toda vez (pedido do
  // dono: ele tem uma pergunta "padrão" que usa quase sempre). Um clique já
  // envia — não só preenche o campo.
  sugestoes?: SugestaoChatAgente[];
}

// Pergunta livre pro agente — mantém o histórico só na memória da página
// (não persiste como o feed/pensamentos), a cada pergunta ele busca os
// dados atuais das campanhas de novo no backend, então a resposta nunca
// fica desatualizada. Modelo mais forte (Opus) + raciocínio real exibido —
// pedido explícito do dono: "eu pensando e falando, ele pensando e falando".
// Reaproveitado por qualquer agente de chat (Growth Hacker, Diretor de
// Ads...) via a prop `perguntar`, que só muda a chamada de API por baixo.
function ChatAgente({ perguntar, placeholder, mensagemVazia, mensagensIniciais, sugestoes }: PropsChatAgente) {
  const [mensagens, setMensagens] = useState<MensagemExibida[]>(mensagensIniciais ?? []);
  const [input, setInput] = useState("");
  const [enviando, setEnviando] = useState(false);
  const [erroChat, setErroChat] = useState<string | null>(null);

  // Historico enviado ao backend não carrega o campo "pensamento" — a API só
  // espera papel/texto pra reconstruir a conversa. Compartilhado pelo envio
  // normal (form) e pelos botões de sugestão, que pulam direto pra cá.
  async function enviarPergunta(pergunta: string) {
    if (!pergunta.trim() || enviando) return;
    const historico: MensagemChat[] = mensagens.map(({ papel, texto }) => ({ papel, texto }));
    setMensagens((m) => [...m, { papel: "usuario", texto: pergunta }]);
    setInput("");
    setErroChat(null);
    setEnviando(true);
    try {
      const { resposta, pensamento } = await perguntar(pergunta, historico);
      setMensagens((m) => [...m, { papel: "agente", texto: resposta, pensamento }]);
    } catch (err) {
      setErroChat(err instanceof Error ? err.message : "Falha ao perguntar pro agente.");
    } finally {
      setEnviando(false);
    }
  }

  async function enviar(e: FormEvent) {
    e.preventDefault();
    await enviarPergunta(input.trim());
  }

  return (
    <div className="agente-chat">
      <div className="agente-feed-topo">
        <span className="painel-eyebrow">Perguntar pro agente</span>
      </div>

      {mensagens.length === 0 && (
        <div className="state-message">
          {mensagemVazia ??
            "Pergunte algo sobre o financeiro ou as campanhas de Ads das suas 4 lojas, ou peça um plano de ação — ele decide e recomenda com os dados reais e atuais, mostrando o raciocínio antes da resposta."}
        </div>
      )}

      {mensagens.length > 0 && (
        <div className="agente-chat-mensagens">
          {mensagens.map((m, i) => (
            <div key={i} className={`agente-chat-msg agente-chat-msg-${m.papel}`}>
              {m.pensamento && (
                <details className="agente-chat-pensamento">
                  <summary>🧠 Pensando…</summary>
                  <p>{m.pensamento}</p>
                </details>
              )}
              {m.papel === "agente" ? (
                <div className="markdown-conteudo">
                  <Markdown remarkPlugins={[remarkGfm]} components={MARKDOWN_COMPONENTES}>
                    {m.texto}
                  </Markdown>
                </div>
              ) : (
                <p>{m.texto}</p>
              )}
            </div>
          ))}
          {enviando && (
            <div className="agente-chat-msg agente-chat-msg-agente agente-chat-msg-carregando">
              <p>Pensando...</p>
            </div>
          )}
        </div>
      )}

      {erroChat && <div className="state-message state-error">{erroChat}</div>}

      {sugestoes && sugestoes.length > 0 && (
        <div className="agente-chat-sugestoes">
          {sugestoes.map((s) => (
            <button
              key={s.label}
              type="button"
              className="agente-chat-sugestao"
              onClick={() => enviarPergunta(s.texto)}
              disabled={enviando}
              title={s.texto}
            >
              {s.label}
            </button>
          ))}
        </div>
      )}

      <form className="agente-chat-form" onSubmit={enviar}>
        <input
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder={placeholder ?? "Ex: qual campanha está no prejuízo agora?"}
          disabled={enviando}
        />
        <button type="submit" className="btn-responder" disabled={enviando || !input.trim()}>
          Enviar
        </button>
      </form>
    </div>
  );
}

// Agente novo e separado do Analista de Ads: dois modos.
// (1) Briefing — olha as 4 lojas como UM negócio só e escreve dicas fortes de
// lucro sem precisar perguntar nada. Só roda pelo botão (até 21/12/2026 rodava
// sozinho todo dia às 8h).
// (2) Chat sob demanda — pra discutir/decidir ativamente quando quiser.
// Mesmo motor (Opus + raciocínio visível xhigh) nos dois.
function GrowthHacker() {
  const [briefings, setBriefings] = useState<BriefingGrowthHacker[] | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [gerando, setGerando] = useState(false);
  const [diasPeriodo, setDiasPeriodo] = useState<1 | 7>(7);
  // null = ainda não sabemos o histórico salvo — só monta o <ChatAgente />
  // depois de carregar, senão ele fixaria vazio (useState só lê o valor
  // inicial na primeira renderização).
  const [mensagensChat, setMensagensChat] = useState<MensagemChat[] | null>(null);

  const carregar = useCallback(async () => {
    try {
      setBriefings(await fetchBriefingsGrowthHacker());
    } catch (err) {
      setErro(err instanceof Error ? err.message : "Erro ao carregar o briefing.");
    }
  }, []);

  useEffect(() => {
    carregar();
  }, [carregar]);

  useEffect(() => {
    fetchMensagensGrowthHacker()
      .then(setMensagensChat)
      .catch(() => setMensagensChat([]));
  }, []);

  // Gera de verdade (Opus + xhigh, ~US$0,35-0,65) — não é uma checagem
  // barata como a dos outros agentes. É o único jeito de o briefing sair.
  async function gerarAgora() {
    setGerando(true);
    setErro(null);
    try {
      await verificarBriefingGrowthHackerAgora();
      await carregar();
    } catch (err) {
      setErro(err instanceof Error ? err.message : "Falha ao gerar o briefing.");
    } finally {
      setGerando(false);
    }
  }

  // Histórico já persiste no servidor (ver fetchMensagensGrowthHacker) —
  // o "historico" que o ChatAgente monta localmente não é mais usado aqui.
  const perguntar = useCallback(
    (pergunta: string, _historico: MensagemChat[]) => perguntarGrowthHacker(pergunta, diasPeriodo),
    [diasPeriodo]
  );

  return (
    <>
      <div className="financeiro-topo">
        <div>
          <h1>Growth Hacker</h1>
          <p className="painel-sub">
            Um empresário poderoso do ramo de Mercado Livre olhando pro seu negócio: quando você pede o briefing, ele
            revisa as 4 lojas e te dá dicas fortes de como ganhar mais dinheiro. Ele não roda mais sozinho. Quer
            discutir ou decidir algo agora? Conversa com ele direto ali embaixo.
          </p>
        </div>
        <div className="financeiro-filtros">
          <select
            className="dashboard-select"
            value={diasPeriodo}
            onChange={(e) => setDiasPeriodo(Number(e.target.value) === 1 ? 1 : 7)}
            title="Período que o chat considera nas respostas"
          >
            <option value={7}>Últimos 7 dias</option>
            <option value={1}>Últimas 24h</option>
          </select>
          <button type="button" className="btn-responder financeiro-btn-hoje" onClick={gerarAgora} disabled={gerando}>
            {gerando ? "Gerando..." : "Gerar briefing agora"}
          </button>
        </div>
      </div>

      {erro && <div className="state-message state-error">{erro}</div>}

      <div className="agente-feed">
        <div className="agente-feed-topo">
          <span className="painel-eyebrow">Últimos briefings</span>
        </div>

        {briefings !== null && briefings.length === 0 && (
          <div className="state-message">Ainda sem nenhum briefing registrado. Clique em "Gerar briefing agora".</div>
        )}

        {briefings?.map((b) => <PensamentoCard key={b.id} pensamento={b} />)}
      </div>

      {mensagensChat !== null && (
        <ChatAgente
          perguntar={perguntar}
          placeholder={diasPeriodo === 1 ? "Ex: como está o Ads hoje?" : "Ex: qual campanha está no prejuízo agora?"}
          mensagensIniciais={mensagensChat}
        />
      )}
    </>
  );
}

// Especialista em Ads que enxerga e pode recomendar ação pras 16 lojas do
// grupo inteiro, com a mesma profundidade de análise (ROAS/tacos/lucro
// real) que o Growth Hacker usa pras 4 — diferente dele, que só age nas 4
// pessoais. Competição saudável entre as outras 12 é permitida e até
// incentivada; a soberania das 4 só entra quando alguma delas disputa o
// mesmo produto: pode ajudar a outra loja a melhorar, nunca a ultrapassar
// a loja do dono nesse produto específico. Só chat sob demanda (sem
// briefing automático: rodar sozinho 1x/dia pras 16 lojas sairia caro).
function DiretorAdsGrupo() {
  const [lojas, setLojas] = useState<Loja[]>([]);
  const [lojaSelecionada, setLojaSelecionada] = useState<number | "todas">("todas");

  useEffect(() => {
    fetchLojas()
      .then(setLojas)
      .catch(() => {});
  }, []);

  // Identidade muda quando a loja selecionada muda — não tem problema
  // (diferente do onSair do Modo TV): ChatAgente só lê `perguntar` na hora
  // de enviar, nenhum efeito depende da identidade dele.
  const perguntar = useCallback(
    (pergunta: string, historico: MensagemChat[]) =>
      perguntarDiretorAds(pergunta, historico, lojaSelecionada === "todas" ? undefined : lojaSelecionada),
    [lojaSelecionada]
  );

  const nomeLojaSelecionada = lojaSelecionada === "todas" ? null : lojas.find((l) => l.id === lojaSelecionada)?.nome;

  return (
    <>
      <div className="financeiro-topo">
        <div>
          <h1>Diretor de Ads do Grupo</h1>
          <p className="painel-sub">
            Chefão de Ads que enxerga e recomenda ação pras 16 lojas do grupo, com a mesma profundidade de análise
            que o Growth Hacker usa nas suas 4. Incentiva competição saudável entre as outras contas — só entra a
            soberania das suas 4 quando alguma delas disputa o mesmo produto: pode ajudar a outra loja a subir de
            posição, nunca a ultrapassar a sua.
          </p>
        </div>
        <div className="financeiro-filtros">
          <select
            className="dashboard-select"
            value={lojaSelecionada}
            onChange={(e) => setLojaSelecionada(e.target.value === "todas" ? "todas" : Number(e.target.value))}
          >
            <option value="todas">Todas as 16 lojas</option>
            {lojas.map((l) => (
              <option key={l.id} value={l.id}>
                {l.nome}
              </option>
            ))}
          </select>
        </div>
      </div>

      <ChatAgente
        perguntar={perguntar}
        placeholder={nomeLojaSelecionada ? `Ex: como está o Ads da ${nomeLojaSelecionada}?` : "Ex: como está o Ads do grupo hoje?"}
        mensagemVazia={
          nomeLojaSelecionada
            ? `Análise focada só na ${nomeLojaSelecionada} — mesma profundidade, sem o resto do grupo disputando espaço na resposta.`
            : "Pergunte sobre o Ads de qualquer loja do grupo — competição saudável entre as outras contas, mas nenhuma pode ultrapassar as suas 4 num produto disputado. Quer focar numa loja só? Selecione ela ali em cima."
        }
        sugestoes={[
          {
            label: "Diagnóstico da semana (ROAS)",
            texto:
              "Quero o diagnóstico da loja desta semana, foco sempre em aumentar faturamento e escalar sem perder margem. Quero o passo a passo do que preciso fazer, e por favor seja claro nas respostas, e sem falar sobre ACOS, apenas ROAS nas ações a se fazer.",
          },
        ]}
      />
    </>
  );
}

// Mesma ideia do Diretor de Ads do Mercado Livre, mas pra Shopee — sem
// nenhuma política de soberania entre lojas (não faz sentido ainda, só a
// Catedral tem Shopee conectado hoje, mas o código já nasce pronto pra
// analisar todas as lojas que forem entrando).
function DiretorAdsShopee() {
  const [lojas, setLojas] = useState<Loja[]>([]);
  const [lojaSelecionada, setLojaSelecionada] = useState<number | "todas">("todas");

  useEffect(() => {
    fetchLojasShopee()
      .then(setLojas)
      .catch(() => {});
  }, []);

  const perguntar = useCallback(
    (pergunta: string, historico: MensagemChat[]) =>
      perguntarDiretorAdsShopee(pergunta, historico, lojaSelecionada === "todas" ? undefined : lojaSelecionada),
    [lojaSelecionada]
  );

  const nomeLojaSelecionada = lojaSelecionada === "todas" ? null : lojas.find((l) => l.id === lojaSelecionada)?.nome;

  return (
    <>
      <div className="financeiro-topo">
        <div>
          <h1>Diretor de Ads Shopee</h1>
          <p className="painel-sub">
            Chefão de Ads da Shopee — analisa e recomenda ação pra todas as lojas com Shopee conectado, sem
            favoritismo entre elas: só números e o que fazer.
          </p>
        </div>
        <div className="financeiro-filtros">
          <select
            className="dashboard-select"
            value={lojaSelecionada}
            onChange={(e) => setLojaSelecionada(e.target.value === "todas" ? "todas" : Number(e.target.value))}
          >
            <option value="todas">Todas as lojas (Shopee)</option>
            {lojas.map((l) => (
              <option key={l.id} value={l.id}>
                {l.nome}
              </option>
            ))}
          </select>
        </div>
      </div>

      <ChatAgente
        perguntar={perguntar}
        placeholder={nomeLojaSelecionada ? `Ex: como está o Ads da ${nomeLojaSelecionada}?` : "Ex: como está o Ads da Shopee hoje?"}
        mensagemVazia={
          nomeLojaSelecionada
            ? `Análise focada só na ${nomeLojaSelecionada}.`
            : "Pergunte sobre o Ads Shopee de qualquer loja conectada. Quer focar numa loja só? Selecione ela ali em cima."
        }
      />
    </>
  );
}

// Consultor de precificação por produto — pergunta pontual do tipo "devo
// aumentar o preço do X pra ganhar margem, ou vou perder volume?". Agente
// independente (não estende Growth Hacker/Diretor de Ads): identifica o
// produto pela pergunta livre (busca por SKU, não tem seletor de loja) e
// cruza preço/margem/volume reconstruído das vendas reais das últimas
// semanas, já que não existe histórico de preço do anúncio guardado no
// sistema. Sem briefing automático e sem histórico persistido — só chat
// sob demanda, mesmo padrão do Diretor de Ads.
function ConsultorPreco() {
  return (
    <>
      <div className="financeiro-topo">
        <div>
          <h1>Consultor de Precificação</h1>
          <p className="painel-sub">
            Pergunte sobre um produto específico das suas 4 lojas — ele cruza preço, margem e volume vendido
            (reconstruído das vendas reais, já que não existe um histórico de preço do anúncio) pra recomendar se vale
            subir, manter ou baixar o preço.
          </p>
        </div>
      </div>

      <ChatAgente
        perguntar={perguntarConsultorPreco}
        placeholder="Ex: devo aumentar o preço do RESIFLEX pra ganhar margem?"
        mensagemVazia="Pergunte sobre qualquer produto das suas 4 lojas — cite o nome ou o SKU pra eu identificar certo."
      />
    </>
  );
}

const OPCOES_DIAS_RELATORIO = [1, 7, 15, 30] as const;

// Texto único (Financeiro + Ads das 16 lojas), gerado ao vivo, pra copiar e
// colar numa análise externa (ex.: outra conversa de IA que o dono usa como
// "memória histórica" do grupo) — pedido explícito do dono, que já usa o
// Growth Hacker/Diretor de Ads aqui dentro mas queria os mesmos números
// "crus" pra levar pra outro lugar. Não é um chat — só gera sob demanda
// (evita bater na API do Mercado Livre à toa) e mostra o texto pronto.
function RelatorioGeral() {
  const [dias, setDias] = useState<(typeof OPCOES_DIAS_RELATORIO)[number]>(7);
  const [texto, setTexto] = useState<string | null>(null);
  const [gerando, setGerando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [copiado, setCopiado] = useState(false);

  async function gerar() {
    setGerando(true);
    setErro(null);
    setCopiado(false);
    try {
      setTexto(await fetchRelatorioGeral(dias));
    } catch (err) {
      setErro(err instanceof Error ? err.message : "Falha ao gerar o relatório.");
    } finally {
      setGerando(false);
    }
  }

  async function copiar() {
    if (!texto) return;
    await navigator.clipboard.writeText(texto);
    setCopiado(true);
    setTimeout(() => setCopiado(false), 2000);
  }

  return (
    <>
      <div className="financeiro-topo">
        <div>
          <h1>Relatório Geral</h1>
          <p className="painel-sub">
            Financeiro e Ads das 16 lojas num texto só, pronto pra copiar e colar em outra conversa. Busca os dados
            ao vivo (não é histórico salvo) — pode levar alguns segundos pra montar.
          </p>
        </div>
        <div className="financeiro-filtros">
          <select
            className="dashboard-select"
            value={dias}
            onChange={(e) => setDias(Number(e.target.value) as (typeof OPCOES_DIAS_RELATORIO)[number])}
          >
            {OPCOES_DIAS_RELATORIO.map((d) => (
              <option key={d} value={d}>
                Últimos {d} dia{d > 1 ? "s" : ""}
              </option>
            ))}
          </select>
          <button type="button" className="btn-responder" onClick={gerar} disabled={gerando}>
            {gerando ? "Gerando..." : "Gerar relatório"}
          </button>
        </div>
      </div>

      {erro && <div className="state-message state-error">{erro}</div>}

      {texto && (
        <>
          <button type="button" className="btn-secundario" onClick={copiar} style={{ marginBottom: 8 }}>
            {copiado ? "Copiado!" : "Copiar texto"}
          </button>
          <textarea readOnly value={texto} className="ads-relatorio-textarea" />
        </>
      )}
    </>
  );
}

function AnalistaAds() {
  const [pensamentos, setPensamentos] = useState<PensamentoAds[] | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [lojaFiltro, setLojaFiltro] = useState<number | "todas">("todas");

  const carregar = useCallback(async () => {
    try {
      setPensamentos(await fetchPensamentosAds());
    } catch (err) {
      setErro(err instanceof Error ? err.message : "Erro ao carregar o feed.");
    }
  }, []);

  useEffect(() => {
    carregar();
  }, [carregar]);

  // Lojas dos próprios pensamentos já carregados — sem precisar de outra
  // chamada só pra popular o filtro (o agente só cobre as 4 lojas pessoais).
  const lojasDisponiveis = new Map<number, string>();
  for (const p of pensamentos ?? []) if (p.lojaId !== null && p.lojaNome !== null) lojasDisponiveis.set(p.lojaId, p.lojaNome);

  const pensamentosDaLoja =
    lojaFiltro === "todas" ? pensamentos : pensamentos?.filter((p) => p.lojaId === lojaFiltro) ?? null;

  return (
    <>
      <div className="financeiro-topo">
        <div>
          <h1>Analista de Ads</h1>
          <p className="painel-sub">
            Observa suas campanhas de Ads sozinho e comenta aqui o que encontra — ACOS fora da meta, campanha no
            prejuízo, orçamento parado. Escreve a análise em texto corrido, comparando as campanhas de uma vez.
          </p>
        </div>
        <div className="financeiro-filtros">
          <select
            className="dashboard-select"
            value={lojaFiltro}
            onChange={(e) => setLojaFiltro(e.target.value === "todas" ? "todas" : Number(e.target.value))}
          >
            <option value="todas">Todas as lojas</option>
            {[...lojasDisponiveis.entries()].map(([id, nome]) => (
              <option key={id} value={id}>
                {nome}
              </option>
            ))}
          </select>
        </div>
      </div>

      {erro && <div className="state-message state-error">{erro}</div>}

      <div className="agente-mesa">
        <IlustracaoAgente alerta={false} />
        <div className="agente-status">
          {pensamentos === null ? (
            <span className="financeiro-td-mudo">Carregando...</span>
          ) : pensamentosDaLoja && pensamentosDaLoja.length > 0 ? (
            <p className="agente-status-pensamento">{pensamentosDaLoja[0].pensamento}</p>
          ) : (
            <span className="financeiro-td-mudo">Ainda sem nenhuma verificação registrada.</span>
          )}
        </div>
      </div>

      <div className="agente-feed">
        <div className="agente-feed-topo">
          <span className="painel-eyebrow">O que ele está pensando</span>
        </div>

        {pensamentosDaLoja !== null && pensamentosDaLoja.length === 0 && (
          <div className="state-message">Nenhuma verificação registrada ainda.</div>
        )}

        {pensamentosDaLoja?.map((p) => <PensamentoCard key={p.id} pensamento={p} />)}
      </div>
    </>
  );
}

function TratarFoto() {
  const [original, setOriginal] = useState<string | null>(null);
  const [base64, setBase64] = useState<string | null>(null);
  const [resultado, setResultado] = useState<string | null>(null);
  const [processando, setProcessando] = useState(false);
  const [erroImg, setErroImg] = useState<string | null>(null);

  function onArquivo(e: ChangeEvent<HTMLInputElement>) {
    const arquivo = e.target.files?.[0];
    if (!arquivo) return;
    setResultado(null);
    setErroImg(null);
    const leitor = new FileReader();
    leitor.onload = () => {
      const dataUrl = leitor.result as string;
      setOriginal(dataUrl);
      setBase64(dataUrl.split(",")[1] ?? null);
    };
    leitor.readAsDataURL(arquivo);
  }

  async function tratar() {
    if (!base64) return;
    setProcessando(true);
    setErroImg(null);
    try {
      setResultado(await tratarFotoProduto(base64));
    } catch (err) {
      setErroImg(err instanceof Error ? err.message : "Falha ao tratar a foto.");
    } finally {
      setProcessando(false);
    }
  }

  return (
    <div className="agente-imagens-painel">
      <p className="painel-sub">Envie a foto real do produto — a IA troca só o fundo, sem alterar o produto.</p>
      <input type="file" accept="image/*" onChange={onArquivo} />

      {erroImg && <div className="state-message state-error">{erroImg}</div>}

      {original && (
        <div className="agente-imagens-comparacao">
          <div className="agente-imagens-coluna">
            <span className="financeiro-td-mudo">Original</span>
            <img src={original} alt="Foto original do produto" className="agente-imagens-preview" />
          </div>
          <div className="agente-imagens-coluna">
            <span className="financeiro-td-mudo">Tratada</span>
            {resultado ? (
              <img
                src={`data:image/png;base64,${resultado}`}
                alt="Foto do produto com fundo tratado"
                className="agente-imagens-preview"
              />
            ) : (
              <div className="agente-imagens-vazio">{processando ? "Tratando..." : "Ainda não tratada"}</div>
            )}
          </div>
        </div>
      )}

      <div className="agente-imagens-acoes">
        <button type="button" className="btn-responder" onClick={tratar} disabled={!base64 || processando}>
          {processando ? "Tratando..." : "Tratar foto"}
        </button>
        {resultado && (
          <a className="btn-secundario" href={`data:image/png;base64,${resultado}`} download="foto-tratada.png">
            Baixar
          </a>
        )}
      </div>
    </div>
  );
}

function CriarArte() {
  const [descricao, setDescricao] = useState("");
  const [resultado, setResultado] = useState<string | null>(null);
  const [gerando, setGerando] = useState(false);
  const [erroArte, setErroArte] = useState<string | null>(null);
  const [perfis, setPerfis] = useState<PerfilImagens[]>([]);
  const [perfilSelecionado, setPerfilSelecionado] = useState<number | "">("");
  const [referenciasGaleria, setReferenciasGaleria] = useState<string[]>([]);
  const [favoritando, setFavoritando] = useState(false);

  useEffect(() => {
    fetchPerfisImagens()
      .then(setPerfis)
      .catch(() => {
        // Silencioso — perfis são só uma conveniência.
      });
  }, []);

  async function selecionarPerfil(id: number | "") {
    setPerfilSelecionado(id);
    setReferenciasGaleria([]);
    if (id === "") return;
    try {
      setReferenciasGaleria(await fetchReferenciasPerfil(id));
    } catch {
      // Silencioso.
    }
  }

  async function gerar() {
    const texto = descricao.trim();
    if (!texto || gerando) return;
    setGerando(true);
    setErroArte(null);
    try {
      setResultado(await criarArtePromocional(texto, referenciasGaleria.length > 0 ? referenciasGaleria : undefined));
    } catch (err) {
      setErroArte(err instanceof Error ? err.message : "Falha ao gerar a arte.");
    } finally {
      setGerando(false);
    }
  }

  async function favoritar() {
    if (perfilSelecionado === "" || !resultado) return;
    setFavoritando(true);
    try {
      await favoritarReferenciaPerfil(perfilSelecionado, resultado);
      setReferenciasGaleria(await fetchReferenciasPerfil(perfilSelecionado));
    } catch (err) {
      setErroArte(err instanceof Error ? err.message : "Falha ao favoritar.");
    } finally {
      setFavoritando(false);
    }
  }

  return (
    <div className="agente-imagens-painel">
      <p className="painel-sub">
        Descreva a arte que você quer — a IA gera uma imagem nova do zero. Escolhendo um perfil de marca com
        referências favoritadas, ela usa artes anteriores como exemplo de estilo em vez de só a descrição em texto.
      </p>

      {perfis.length > 0 && (
        <label className="agente-imagens-campo">
          Perfil de marca (opcional) — usa a galeria de referências favoritadas dele
          <select
            className="pergunta-textarea"
            value={perfilSelecionado}
            onChange={(e) => selecionarPerfil(e.target.value ? Number(e.target.value) : "")}
          >
            <option value="">Nenhum</option>
            {perfis.map((p) => (
              <option key={p.id} value={p.id}>
                {p.nome}
              </option>
            ))}
          </select>
        </label>
      )}

      <textarea
        className="pergunta-textarea"
        rows={3}
        value={descricao}
        onChange={(e) => setDescricao(e.target.value)}
        placeholder="Ex: banner de promoção de tinta acrílica, 20% off, cores vermelho e branco, pra post no Instagram"
        disabled={gerando}
      />

      {erroArte && <div className="state-message state-error">{erroArte}</div>}

      <div className="agente-imagens-acoes">
        <button type="button" className="btn-responder" onClick={gerar} disabled={!descricao.trim() || gerando}>
          {gerando ? "Gerando..." : "Gerar arte"}
        </button>
        {resultado && (
          <a className="btn-secundario" href={`data:image/png;base64,${resultado}`} download="arte-promocional.png">
            Baixar
          </a>
        )}
        {resultado && perfilSelecionado !== "" && (
          <button type="button" className="btn-secundario" onClick={favoritar} disabled={favoritando}>
            {favoritando ? "Favoritando..." : "☆ Favoritar como referência"}
          </button>
        )}
      </div>

      {resultado && (
        <img
          src={`data:image/png;base64,${resultado}`}
          alt="Arte promocional gerada"
          className="agente-imagens-preview agente-imagens-preview-solo"
        />
      )}
    </div>
  );
}

const NOMES_SLIDES = ["Foto limpa (fundo branco)", "Capa", "Benefícios", "Especificações", "Onde aplicar"];

function KitFotos() {
  const [original, setOriginal] = useState<string | null>(null);
  const [base64, setBase64] = useState<string | null>(null);
  const [referenciaOriginal, setReferenciaOriginal] = useState<string | null>(null);
  const [referenciaBase64, setReferenciaBase64] = useState<string | null>(null);
  const [nomeProduto, setNomeProduto] = useState("");
  const [subtitulo, setSubtitulo] = useState("");
  const [cores, setCores] = useState("");
  const [beneficios, setBeneficios] = useState("");
  const [especificacaoPrincipal, setEspecificacaoPrincipal] = useState("");
  const [specsSecundarias, setSpecsSecundarias] = useState("");
  const [ondeAplicar, setOndeAplicar] = useState("");
  const [resultados, setResultados] = useState<string[] | null>(null);
  const [gerando, setGerando] = useState(false);
  const [erroKit, setErroKit] = useState<string | null>(null);
  const [urlAnuncio, setUrlAnuncio] = useState("");
  const [buscandoAnuncio, setBuscandoAnuncio] = useState(false);
  const [erroAnuncio, setErroAnuncio] = useState<string | null>(null);
  const [sugestaoOriginal, setSugestaoOriginal] = useState<SugestaoOriginalKit | null>(null);
  const [perfis, setPerfis] = useState<PerfilImagens[]>([]);
  const [perfilSelecionado, setPerfilSelecionado] = useState<number | "">("");
  const [nomeNovoPerfil, setNomeNovoPerfil] = useState("");
  const [salvandoPerfil, setSalvandoPerfil] = useState(false);
  const [referenciasGaleria, setReferenciasGaleria] = useState<string[]>([]);
  const [favoritando, setFavoritando] = useState<number | null>(null);

  const carregarPerfis = useCallback(async () => {
    try {
      setPerfis(await fetchPerfisImagens());
    } catch {
      // Silencioso — perfis são só uma conveniência, não impede o resto de funcionar.
    }
  }, []);

  useEffect(() => {
    carregarPerfis();
  }, [carregarPerfis]);

  async function aplicarPerfil(id: number | "") {
    setPerfilSelecionado(id);
    setReferenciasGaleria([]);
    if (id === "") return;
    const perfil = perfis.find((p) => p.id === id);
    if (!perfil) return;
    setCores(perfil.cores);
    setBeneficios(perfil.beneficiosPadrao);
    setOndeAplicar(perfil.ondeAplicarPadrao);
    if (perfil.imagemReferenciaBase64) {
      setReferenciaBase64(perfil.imagemReferenciaBase64);
      setReferenciaOriginal(`data:image/png;base64,${perfil.imagemReferenciaBase64}`);
    }
    try {
      setReferenciasGaleria(await fetchReferenciasPerfil(id));
    } catch {
      // Silencioso — galeria é só um bônus, não impede gerar com o resto do perfil.
    }
  }

  async function favoritar(index: number) {
    if (perfilSelecionado === "" || !resultados) return;
    setFavoritando(index);
    try {
      await favoritarReferenciaPerfil(perfilSelecionado, resultados[index]);
      setReferenciasGaleria(await fetchReferenciasPerfil(perfilSelecionado));
    } catch (err) {
      setErroKit(err instanceof Error ? err.message : "Falha ao favoritar.");
    } finally {
      setFavoritando(null);
    }
  }

  async function salvarPerfilAtual() {
    if (!nomeNovoPerfil.trim() || salvandoPerfil) return;
    setSalvandoPerfil(true);
    try {
      await criarPerfilImagens({
        nome: nomeNovoPerfil.trim(),
        cores,
        imagemReferenciaBase64: referenciaBase64,
        beneficiosPadrao: beneficios,
        ondeAplicarPadrao: ondeAplicar,
      });
      setNomeNovoPerfil("");
      await carregarPerfis();
    } catch (err) {
      setErroKit(err instanceof Error ? err.message : "Falha ao salvar perfil.");
    } finally {
      setSalvandoPerfil(false);
    }
  }

  async function removerPerfil(id: number) {
    try {
      await excluirPerfilImagens(id);
      if (perfilSelecionado === id) setPerfilSelecionado("");
      await carregarPerfis();
    } catch (err) {
      setErroKit(err instanceof Error ? err.message : "Falha ao excluir perfil.");
    }
  }

  function onArquivo(e: ChangeEvent<HTMLInputElement>) {
    const arquivo = e.target.files?.[0];
    if (!arquivo) return;
    setResultados(null);
    setErroKit(null);
    const leitor = new FileReader();
    leitor.onload = () => {
      const dataUrl = leitor.result as string;
      setOriginal(dataUrl);
      setBase64(dataUrl.split(",")[1] ?? null);
    };
    leitor.readAsDataURL(arquivo);
  }

  function onArquivoReferencia(e: ChangeEvent<HTMLInputElement>) {
    const arquivo = e.target.files?.[0];
    if (!arquivo) return;
    const leitor = new FileReader();
    leitor.onload = () => {
      const dataUrl = leitor.result as string;
      setReferenciaOriginal(dataUrl);
      setReferenciaBase64(dataUrl.split(",")[1] ?? null);
    };
    leitor.readAsDataURL(arquivo);
  }

  function paraLinhas(texto: string): string[] {
    return texto
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l.length > 0);
  }

  async function buscarDoAnuncio() {
    if (!urlAnuncio.trim() || buscandoAnuncio) return;
    setBuscandoAnuncio(true);
    setErroAnuncio(null);
    try {
      const dados = await buscarDadosAnuncio(urlAnuncio.trim());
      setNomeProduto(dados.titulo);
      if (dados.subtitulo) setSubtitulo(dados.subtitulo);
      if (dados.beneficios.length > 0) setBeneficios(dados.beneficios.join("\n"));
      if (dados.especificacaoPrincipal) setEspecificacaoPrincipal(dados.especificacaoPrincipal);
      if (dados.specsSecundarias.length > 0) setSpecsSecundarias(dados.specsSecundarias.join("\n"));
      if (dados.ondeAplicar.length > 0) setOndeAplicar(dados.ondeAplicar.join("\n"));
      if (dados.fotoBase64) {
        setBase64(dados.fotoBase64);
        setOriginal(`data:image/jpeg;base64,${dados.fotoBase64}`);
      }
      // Guarda o que a IA sugeriu de início — se você editar antes de gerar,
      // essa diferença vira "memória" pra próxima sugestão ficar mais precisa.
      setSugestaoOriginal({
        subtitulo: dados.subtitulo,
        beneficios: dados.beneficios,
        especificacaoPrincipal: dados.especificacaoPrincipal,
        specsSecundarias: dados.specsSecundarias,
        ondeAplicar: dados.ondeAplicar,
      });
    } catch (err) {
      setErroAnuncio(err instanceof Error ? err.message : "Falha ao buscar o anúncio.");
    } finally {
      setBuscandoAnuncio(false);
    }
  }

  async function gerar() {
    if (!base64 || !nomeProduto.trim() || gerando) return;
    setGerando(true);
    setErroKit(null);
    setResultados(null);
    try {
      const todasReferencias = [referenciaBase64, ...referenciasGaleria].filter((v): v is string => !!v);
      const imagens = await gerarKitFotos(
        base64,
        {
          nomeProduto: nomeProduto.trim(),
          subtitulo: subtitulo.trim(),
          cores: cores.trim(),
          beneficios: paraLinhas(beneficios),
          especificacaoPrincipal: especificacaoPrincipal.trim(),
          specsSecundarias: paraLinhas(specsSecundarias),
          ondeAplicar: paraLinhas(ondeAplicar),
        },
        todasReferencias.length > 0 ? todasReferencias : undefined,
        sugestaoOriginal ?? undefined
      );
      setResultados(imagens);
    } catch (err) {
      setErroKit(err instanceof Error ? err.message : "Falha ao gerar o kit.");
    } finally {
      setGerando(false);
    }
  }

  return (
    <div className="agente-imagens-painel">
      <p className="painel-sub">
        Sobe a foto real do produto, preenche as informações abaixo e a IA gera 5 imagens pro anúncio: foto tratada,
        capa, benefícios, especificações e onde aplicar. Confira o texto de cada uma antes de usar — a IA pode errar
        ortografia.
      </p>

      {perfis.length > 0 && (
        <label className="agente-imagens-campo">
          Perfil de marca salvo (opcional) — preenche cores, referência e padrões de uma vez
          <select
            className="pergunta-textarea"
            value={perfilSelecionado}
            onChange={(e) => aplicarPerfil(e.target.value ? Number(e.target.value) : "")}
          >
            <option value="">Nenhum</option>
            {perfis.map((p) => (
              <option key={p.id} value={p.id}>
                {p.nome}
              </option>
            ))}
          </select>
        </label>
      )}
      {perfis.length > 0 && (
        <div className="agente-perfis-lista">
          {perfis.map((p) => (
            <span key={p.id} className="agente-perfil-chip">
              {p.nome}
              <button type="button" onClick={() => removerPerfil(p.id)} aria-label={`Excluir perfil ${p.nome}`}>
                ×
              </button>
            </span>
          ))}
        </div>
      )}

      <label className="agente-imagens-campo">
        Link de um anúncio seu no Mercado Livre (opcional) — preenche nome, foto e todos os campos de texto abaixo
        automaticamente com base no anúncio real (revise antes de gerar — é sugestão da IA)
        <div className="agente-imagens-acoes">
          <input
            type="text"
            className="pergunta-textarea"
            value={urlAnuncio}
            onChange={(e) => setUrlAnuncio(e.target.value)}
            placeholder="Cole o link do anúncio aqui"
            disabled={buscandoAnuncio}
          />
          <button
            type="button"
            className="btn-secundario"
            onClick={buscarDoAnuncio}
            disabled={!urlAnuncio.trim() || buscandoAnuncio}
          >
            {buscandoAnuncio ? "Buscando..." : "Buscar"}
          </button>
        </div>
      </label>
      {erroAnuncio && <div className="state-message state-error">{erroAnuncio}</div>}

      <label className="agente-imagens-campo">
        Foto do produto (obrigatória — ou puxada automaticamente acima)
        <input type="file" accept="image/*" onChange={onArquivo} />
      </label>
      {original && <img src={original} alt="Foto original do produto" className="agente-imagens-preview" />}

      <label className="agente-imagens-campo">
        Foto de referência de estilo (opcional) — um slide que você já gosta, a IA copia o layout/cores dele
        <input type="file" accept="image/*" onChange={onArquivoReferencia} />
      </label>
      {referenciaOriginal && (
        <img src={referenciaOriginal} alt="Referência de estilo" className="agente-imagens-preview" />
      )}

      <label className="agente-imagens-campo">
        Nome do produto
        <input
          type="text"
          className="pergunta-textarea"
          value={nomeProduto}
          onChange={(e) => setNomeProduto(e.target.value)}
          placeholder="Ex: Resiflex Manta Líquida Emborrachada 18kg"
        />
      </label>

      <label className="agente-imagens-campo">
        Subtítulo / uso principal
        <input
          type="text"
          className="pergunta-textarea"
          value={subtitulo}
          onChange={(e) => setSubtitulo(e.target.value)}
          placeholder="Ex: Proteção e impermeabilização para telhados e lajes"
        />
      </label>

      <label className="agente-imagens-campo">
        Cores da marca (opcional)
        <input
          type="text"
          className="pergunta-textarea"
          value={cores}
          onChange={(e) => setCores(e.target.value)}
          placeholder="Ex: preto e amarelo, como no rótulo do produto"
        />
      </label>

      <label className="agente-imagens-campo">
        Benefícios (um por linha)
        <textarea
          className="pergunta-textarea"
          rows={3}
          value={beneficios}
          onChange={(e) => setBeneficios(e.target.value)}
          placeholder={"Impermeável\nResistente a sol e chuva\nFácil aplicação\nSecagem rápida"}
        />
      </label>

      <label className="agente-imagens-campo">
        Especificação principal (número grande em destaque)
        <input
          type="text"
          className="pergunta-textarea"
          value={especificacaoPrincipal}
          onChange={(e) => setEspecificacaoPrincipal(e.target.value)}
          placeholder="Ex: Rende até 150m²"
        />
      </label>

      <label className="agente-imagens-campo">
        Especificações menores (uma por linha)
        <textarea
          className="pergunta-textarea"
          rows={3}
          value={specsSecundarias}
          onChange={(e) => setSpecsSecundarias(e.target.value)}
          placeholder={"Ao toque: 2h\nEntre demãos: 4h\nLiberação: 12-24h"}
        />
      </label>

      <label className="agente-imagens-campo">
        Onde aplicar (um por linha)
        <textarea
          className="pergunta-textarea"
          rows={3}
          value={ondeAplicar}
          onChange={(e) => setOndeAplicar(e.target.value)}
          placeholder={"Telhados\nParedes\nLajes\nConcreto"}
        />
      </label>

      <label className="agente-imagens-campo">
        Salvar cores + referência + benefícios + onde aplicar como um perfil de marca reutilizável
        <div className="agente-imagens-acoes">
          <input
            type="text"
            className="pergunta-textarea"
            value={nomeNovoPerfil}
            onChange={(e) => setNomeNovoPerfil(e.target.value)}
            placeholder="Nome do perfil, ex: Resiflex"
          />
          <button
            type="button"
            className="btn-secundario"
            onClick={salvarPerfilAtual}
            disabled={!nomeNovoPerfil.trim() || salvandoPerfil}
          >
            {salvandoPerfil ? "Salvando..." : "Salvar perfil"}
          </button>
        </div>
      </label>

      {erroKit && <div className="state-message state-error">{erroKit}</div>}

      <div className="agente-imagens-acoes">
        <button type="button" className="btn-responder" onClick={gerar} disabled={!base64 || !nomeProduto.trim() || gerando}>
          {gerando ? "Gerando kit (pode levar um tempinho)..." : "Gerar kit de fotos"}
        </button>
      </div>

      {resultados && (
        <div className="agente-kit-grade">
          {resultados.map((img, i) => (
            <div key={i} className="agente-imagens-coluna">
              <span className="financeiro-td-mudo">{NOMES_SLIDES[i] ?? `Slide ${i + 1}`}</span>
              <img src={`data:image/png;base64,${img}`} alt={NOMES_SLIDES[i] ?? `Slide ${i + 1}`} className="agente-imagens-preview" />
              <div className="agente-imagens-acoes">
                <a
                  className="btn-secundario"
                  href={`data:image/png;base64,${img}`}
                  download={`kit-${i + 1}-${(NOMES_SLIDES[i] ?? "slide").toLowerCase().replace(/[^a-z0-9]+/g, "-")}.png`}
                >
                  Baixar
                </a>
                {perfilSelecionado !== "" && (
                  <button type="button" className="btn-secundario" onClick={() => favoritar(i)} disabled={favoritando === i}>
                    {favoritando === i ? "Favoritando..." : "☆ Favoritar como referência"}
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function AgenteImagens() {
  const [modo, setModo] = useState<"tratar" | "arte" | "kit">("tratar");

  return (
    <>
      <div className="financeiro-topo">
        <div>
          <h1>Agente de Imagens</h1>
          <p className="painel-sub">
            Trata fotos reais de produto (fundo limpo, sem alterar o produto) ou cria artes promocionais do zero a
            partir de uma descrição. Sempre confira o resultado antes de usar num anúncio ou postagem — a IA pode
            alterar pequenos detalhes.
          </p>
        </div>
      </div>

      <div className="agente-tabs agente-tabs-secundaria">
        <button
          type="button"
          className={`agente-tab ${modo === "tratar" ? "agente-tab-ativa" : ""}`}
          onClick={() => setModo("tratar")}
        >
          Tratar foto de produto
        </button>
        <button
          type="button"
          className={`agente-tab ${modo === "arte" ? "agente-tab-ativa" : ""}`}
          onClick={() => setModo("arte")}
        >
          Criar arte promocional
        </button>
        <button
          type="button"
          className={`agente-tab ${modo === "kit" ? "agente-tab-ativa" : ""}`}
          onClick={() => setModo("kit")}
        >
          Kit de fotos p/ anúncio
        </button>
      </div>

      {modo === "tratar" && <TratarFoto />}
      {modo === "arte" && <CriarArte />}
      {modo === "kit" && <KitFotos />}
    </>
  );
}

// Um item do feed unificado do Modo TV — mistura os "pensamentos"
// (raciocínio em texto corrido) do Analista de Ads, do Growth Hacker, do
// Agente de Conversão e do Agente de Catálogo com os achados do Agente de
// Oportunidades E as vendas do dia, tudo numa linha do tempo só, formato
// chat (cada origem com sua cor/bolha). O Agente de Imagens não entra
// aqui: não tem um fluxo de "achados" próprio, é uma ferramenta sob
// demanda (gerar kit/arte), não um agente que observa sozinho.
type ItemFeedTV =
  | {
      chave: string;
      tipo: "pensamento";
      origem: "ads" | "growth" | "conversao" | "catalogo" | "criacaoAds";
      criadoEm: string;
      texto: string;
      janela: string | null;
    }
  | { chave: string; tipo: "oportunidade"; criadoEm: string; sku: string; titulo: string; contexto: string }
  | {
      chave: string;
      tipo: "venda";
      criadoEm: string;
      lojaNome: string;
      titulo: string;
      quantidade: number;
      valor: number;
      negativa: boolean;
    };

// Modo TV do escritório compartilhado — busca o feed dos agentes por conta
// própria (não depende de qual aba está ativa), atualiza sozinho a cada 1
// min e sai com Esc.
export function ModoTVEscritorio({ onSair }: { onSair: () => void }) {
  const [feed, setFeed] = useState<ItemFeedTV[] | null>(null);
  const [atualizandoFeed, setAtualizandoFeed] = useState(false);

  const carregar = useCallback(async (forcar = false) => {
    if (forcar) setAtualizandoFeed(true);
    try {
      const [
        pensamentosAds,
        briefingsGrowth,
        pensamentosConversao,
        pensamentosCatalogo,
        pensamentosCriacaoAds,
        oportunidades,
        vendas,
      ] = await Promise.all([
        fetchPensamentosAds(),
        fetchBriefingsGrowthHacker(),
        fetchPensamentosConversao(),
        fetchPensamentosCatalogo(),
        fetchPensamentosCriacaoAds(),
        fetchOportunidades(),
        fetchVendasRecentes(),
      ]);

      const itens: ItemFeedTV[] = [
        ...pensamentosAds.map(
          (p): ItemFeedTV => ({
            chave: `pensamento-ads-${p.id}`,
            tipo: "pensamento",
            origem: "ads",
            criadoEm: p.criadoEm,
            texto: p.pensamento,
            janela: p.janela,
          }),
        ),
        ...briefingsGrowth.map(
          (b): ItemFeedTV => ({
            chave: `briefing-growth-${b.id}`,
            tipo: "pensamento",
            origem: "growth",
            criadoEm: b.criadoEm,
            texto: b.pensamento,
            janela: null,
          }),
        ),
        ...pensamentosConversao.map(
          (p): ItemFeedTV => ({
            chave: `pensamento-conversao-${p.id}`,
            tipo: "pensamento",
            origem: "conversao",
            criadoEm: p.criadoEm,
            texto: p.pensamento,
            janela: null,
          }),
        ),
        ...pensamentosCatalogo.map(
          (p): ItemFeedTV => ({
            chave: `pensamento-catalogo-${p.id}`,
            tipo: "pensamento",
            origem: "catalogo",
            criadoEm: p.criadoEm,
            texto: p.pensamento,
            janela: null,
          }),
        ),
        ...pensamentosCriacaoAds.map(
          (p): ItemFeedTV => ({
            chave: `pensamento-criacao-ads-${p.id}`,
            tipo: "pensamento",
            origem: "criacaoAds",
            criadoEm: p.criadoEm,
            texto: p.pensamento,
            janela: null,
          }),
        ),
        ...oportunidades.map(
          (op): ItemFeedTV => ({
            chave: `oportunidade-${op.id}`,
            tipo: "oportunidade",
            criadoEm: op.criadoEm,
            sku: op.sku,
            titulo: op.titulo,
            contexto: op.contexto,
          }),
        ),
        ...vendas.map(
          (v): ItemFeedTV => ({
            chave: `venda-${v.chave}`,
            tipo: "venda",
            criadoEm: v.dataCriacao,
            lojaNome: v.lojaNome,
            titulo: v.titulo,
            quantidade: v.quantidade,
            valor: v.valor,
            negativa: v.negativa,
          }),
        ),
      ].sort((a, b) => new Date(b.criadoEm).getTime() - new Date(a.criadoEm).getTime());

      setFeed(itens.slice(0, 30));
    } catch (err) {
      // Modo TV não mostra erro na tela — só mantém o último estado
      // conhecido — mas loga no console pra dar pra diagnosticar se o
      // feed parar de atualizar de novo (senão falha silenciosa demais
      // pra notar de longe).
      console.error("Modo TV: falha ao atualizar feed", err);
    } finally {
      if (forcar) setAtualizandoFeed(false);
    }
  }, []);

  useEffect(() => {
    carregar();
    const intervalo = setInterval(() => carregar(false), 60000);
    const aoTeclar = (e: KeyboardEvent) => {
      if (e.key === "Escape") onSair();
    };
    window.addEventListener("keydown", aoTeclar);
    return () => {
      clearInterval(intervalo);
      window.removeEventListener("keydown", aoTeclar);
    };
  }, [carregar, onSair]);

  return (
    <div className="agente-tv-overlay">
      <button type="button" className="agente-tv-sair" onClick={onSair}>
        Sair (Esc)
      </button>

      <div className="agente-tv-feed-painel">
        <div className="agente-tv-feed-cabecalho">
          <span className="painel-eyebrow">Feed dos agentes</span>
          <button
            type="button"
            className="agente-tv-feed-atualizar"
            onClick={() => carregar(true)}
            disabled={atualizandoFeed}
          >
            {atualizandoFeed ? "Atualizando..." : "Atualizar"}
          </button>
        </div>
        {(!feed || feed.length === 0) && (
          <span className="financeiro-td-mudo">Ainda sem nenhuma atividade registrada.</span>
        )}
        {feed?.map((item) => (
          <ItemFeedTVCard key={item.chave} item={item} />
        ))}
      </div>

      <div className="agente-tv-sala">
        <SalaModoTV alertaAds={false} />
        <ChatGrowthHackerModoTV />
        <ChatDiretorAdsModoTV />
      </div>
    </div>
  );
}

interface PropsChatModoTV {
  titulo: string;
  emoji: string;
  perguntar: (pergunta: string, historico: MensagemChat[]) => Promise<RespostaChatAgente>;
  lado: "esquerda" | "direita";
  extra?: ReactNode;
  mensagensIniciais?: MensagemChat[];
}

// Chat de um agente sobreposto ao vídeo do escritório — estilo caixa de
// chat de jogo (recolhível, pra não tampar a cena quando não estiver em
// uso). Reaproveita o mesmo <ChatAgente /> das abas de cada agente (mesmo
// backend, mesmo histórico de conversa não persistido) — só muda a casca
// visual ao redor. Parametrizado (título/emoji/perguntar/lado) pra
// hospedar mais de um agente ao mesmo tempo, um em cada canto inferior.
// `extra` é um slot opcional pra controles extra (ex.: seletor de loja do
// Diretor de Ads) renderizado logo acima do chat, só quando aberto.
function ChatModoTV({ titulo, emoji, perguntar, lado, extra, mensagensIniciais }: PropsChatModoTV) {
  const [aberto, setAberto] = useState(true);

  return (
    <div className={`agente-tv-chat ${lado === "direita" ? "agente-tv-chat-direita" : ""}`}>
      <button type="button" className="agente-tv-chat-cabecalho" onClick={() => setAberto((v) => !v)}>
        <span>
          {emoji} {titulo}
        </span>
        <span className="agente-tv-chat-toggle">{aberto ? "▾ minimizar" : "▴ abrir"}</span>
      </button>
      {/* display:none em vez de desmontar — minimizar não pode apagar o
          histórico da conversa (o componente teria que remontar do zero). */}
      <div className="agente-tv-chat-corpo" style={{ display: aberto ? undefined : "none" }}>
        {extra}
        <ChatAgente perguntar={perguntar} mensagensIniciais={mensagensIniciais} />
      </div>
    </div>
  );
}

// Wrapper do chat do Growth Hacker no Modo TV — mesmo seletor de período
// (7 dias / 24h) que a aba "Agentes IA" tem, pedido do dono pra poder
// puxar só o dia de hoje quando quiser.
function ChatGrowthHackerModoTV() {
  const [diasPeriodo, setDiasPeriodo] = useState<1 | 7>(7);
  const [mensagensChat, setMensagensChat] = useState<MensagemChat[] | null>(null);

  useEffect(() => {
    fetchMensagensGrowthHacker()
      .then(setMensagensChat)
      .catch(() => setMensagensChat([]));
  }, []);

  const perguntar = useCallback(
    (pergunta: string, _historico: MensagemChat[]) => perguntarGrowthHacker(pergunta, diasPeriodo),
    [diasPeriodo]
  );

  // Só monta depois de carregar o histórico salvo — senão o ChatAgente
  // fixaria vazio (useState só lê o valor inicial na primeira renderização).
  if (mensagensChat === null) return null;

  return (
    <ChatModoTV
      titulo="Growth Hacker"
      emoji="💬"
      perguntar={perguntar}
      lado="esquerda"
      mensagensIniciais={mensagensChat}
      extra={
        <select
          className="dashboard-select"
          value={diasPeriodo}
          onChange={(e) => setDiasPeriodo(Number(e.target.value) === 1 ? 1 : 7)}
        >
          <option value={7}>Últimos 7 dias</option>
          <option value={1}>Últimas 24h</option>
        </select>
      }
    />
  );
}

// Wrapper do chat do Diretor de Ads no Modo TV — igual ao da aba "Agentes
// IA" (mesmo seletor de loja, mesma ideia de foco numa conta só), só que
// dentro da caixa recolhível sobreposta ao vídeo.
function ChatDiretorAdsModoTV() {
  const [lojas, setLojas] = useState<Loja[]>([]);
  const [lojaSelecionada, setLojaSelecionada] = useState<number | "todas">("todas");

  useEffect(() => {
    fetchLojas()
      .then(setLojas)
      .catch(() => {});
  }, []);

  const perguntar = useCallback(
    (pergunta: string, historico: MensagemChat[]) =>
      perguntarDiretorAds(pergunta, historico, lojaSelecionada === "todas" ? undefined : lojaSelecionada),
    [lojaSelecionada]
  );

  return (
    <ChatModoTV
      titulo="Diretor de Ads"
      emoji="📣"
      perguntar={perguntar}
      lado="direita"
      extra={
        <select
          className="dashboard-select"
          value={lojaSelecionada}
          onChange={(e) => setLojaSelecionada(e.target.value === "todas" ? "todas" : Number(e.target.value))}
        >
          <option value="todas">Todas as 16 lojas</option>
          {lojas.map((l) => (
            <option key={l.id} value={l.id}>
              {l.nome}
            </option>
          ))}
        </select>
      }
    />
  );
}

// Posição (em % da largura/altura do vídeo) de cada crachá de nome sobre o
// vídeo do escritório — estimativa inicial de olho na referência, ainda
// precisa de ajuste fino ao vivo (não deu pra tirar print pra calibrar
// pixel a pixel). Pedir pro dono corrigir com "move [nome] mais pra
// [direção]" depois de ver em produção.
const POSICAO_CRACHA_VIDEO: { nome: string; left: string; top: string }[] = [
  { nome: "Planejador", left: "73.6%", top: "28.4%" },
  { nome: "Designer", left: "13.4%", top: "56.8%" },
  { nome: "Analista de Ads", left: "79.2%", top: "64.8%" },
  { nome: "Gestão de Oportunidades", left: "44.6%", top: "62.1%" },
  { nome: "Analista de Catálogo", left: "21.4%", top: "41.1%" },
  { nome: "Analista de Funil", left: "59.7%", top: "48.3%" },
];

// Posição de cada "tela de parede" sobre o vídeo — mesma lógica dos
// crachás: estimativa inicial, ajustada ao vivo com print.
const POSICAO_TELA_PAREDE: { chave: keyof ResumoEscritorio; rotulo: string; formatar: (v: number) => string }[] = [
  { chave: "vendasHoje", rotulo: "Vendas do dia", formatar: (v) => formatCurrency(v) },
  { chave: "conversaoMediaHoje", rotulo: "Conversão média", formatar: (v) => `${v.toFixed(1)}%` },
  { chave: "lucroAdsHoje", rotulo: "Lucro após Ads", formatar: (v) => formatCurrency(v) },
];

// Fundo em vídeo (loop) do escritório compartilhado — pedido do dono pra
// ficar mais próximo de uma referência gerada por IA, com movimento de
// verdade (o SVG desenhado por código não fica parado, mas não tem a
// riqueza visual de vídeo gerado). Cai pra sala desenhada por código
// automaticamente se o vídeo não carregar (reserva, ver EscritorioCompartilhado).
function SalaModoTV({ alertaAds }: { alertaAds: boolean }) {
  const [erroVideo, setErroVideo] = useState(false);
  const [resumo, setResumo] = useState<ResumoEscritorio | null>(null);
  const [atualizando, setAtualizando] = useState(false);

  const carregar = useCallback((forcar: boolean) => {
    if (forcar) setAtualizando(true);
    fetchResumoEscritorio(forcar)
      .then((r) => setResumo(r))
      .catch((err) => console.error("Modo TV: falha ao buscar resumo do escritório", err))
      .finally(() => {
        if (forcar) setAtualizando(false);
      });
  }, []);

  useEffect(() => {
    carregar(false);
    const intervalo = setInterval(() => carregar(false), 60000);
    return () => clearInterval(intervalo);
  }, [carregar]);

  if (erroVideo) {
    return <EscritorioCompartilhado alertaAds={alertaAds} />;
  }

  return (
    <div className="agente-tv-video-wrap">
      <video
        className="agente-tv-video"
        src="/modo-tv-escritorio.mp4"
        autoPlay
        loop
        muted
        playsInline
        onError={() => setErroVideo(true)}
      />
      <div className="agente-tv-video-overlay">
        {POSICAO_CRACHA_VIDEO.map((c) => (
          <div key={c.nome} className="agente-tv-nome-cracha" style={{ left: c.left, top: c.top }}>
            <span>{c.nome}</span>
            <span className="agente-tv-nome-cracha-dot" />
          </div>
        ))}
        {resumo && (
          <div className="agente-tv-parede-pilha">
            {POSICAO_TELA_PAREDE.map((t) => {
              const valor = resumo[t.chave];
              return (
                <div key={t.chave} className="agente-tv-parede-tela">
                  <span className="agente-tv-parede-rotulo">{t.rotulo}</span>
                  <span className="agente-tv-parede-valor">{valor !== null ? t.formatar(valor) : "—"}</span>
                </div>
              );
            })}
            <button
              type="button"
              className="agente-tv-parede-atualizar"
              onClick={() => carregar(true)}
              disabled={atualizando}
              style={{ pointerEvents: "auto" }}
            >
              {atualizando ? "Atualizando..." : "Atualizar valores"}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

const COR_POR_ORIGEM: Record<"ads" | "growth" | "conversao" | "catalogo" | "criacaoAds", string> = {
  ads: COR_ADS,
  growth: COR_GROWTH,
  conversao: COR_CONVERSAO,
  catalogo: COR_CATALOGO,
  criacaoAds: COR_CRIACAO_ADS,
};
const ROTULO_POR_ORIGEM: Record<"ads" | "growth" | "conversao" | "catalogo" | "criacaoAds", string> = {
  ads: "Analista de Ads",
  growth: "Growth Hacker",
  conversao: "Conversão",
  catalogo: "Catálogo",
  criacaoAds: "Criação de Ads",
};
const ICONE_POR_ORIGEM: Record<"ads" | "growth" | "conversao" | "catalogo" | "criacaoAds", string> = {
  ads: "📣",
  growth: "🧠",
  conversao: "🔁",
  catalogo: "🏷️",
  criacaoAds: "🚀",
};

// Texto comprido vira "bolha de chat" recolhida (3 linhas + reticências,
// via -webkit-line-clamp) com um botão pra expandir — pedido explícito do
// dono: o feed não pode virar uma mensagem só ocupando a tela inteira.
const TAMANHO_MINIMO_PARA_TRUNCAR = 140;
const JANELA_ITEM_NOVO_MS = 5 * 60 * 1000;

// Pulso de destaque só na primeira vez que o item aparece na tela (menos
// de 5min de idade) — dá vida ao feed sem precisar de WebSocket/real-time
// de verdade, só olhando o próprio timestamp do item.
function itemEhRecente(criadoEm: string): boolean {
  return Date.now() - new Date(criadoEm).getTime() < JANELA_ITEM_NOVO_MS;
}

function BolhaFeedTV({
  cor,
  icone,
  remetente,
  criadoEm,
  children,
  texto,
}: {
  cor: string;
  icone: string;
  remetente: string;
  criadoEm: string;
  children: ReactNode;
  texto: string;
}) {
  const [expandido, setExpandido] = useState(false);
  return (
    <div
      className={`agente-tv-bolha ${itemEhRecente(criadoEm) ? "agente-tv-bolha-novo" : ""}`}
      style={{ "--cor-origem": cor } as CSSProperties}
    >
      <div className="agente-tv-bolha-topo">
        <span className="agente-tv-bolha-remetente">
          {icone} {remetente}
        </span>
        <span className="agente-tv-bolha-hora">{formatDataHora(criadoEm)}</span>
      </div>
      <div className={`agente-tv-bolha-texto ${expandido ? "agente-tv-bolha-expandida" : ""}`}>{children}</div>
      {texto.length > TAMANHO_MINIMO_PARA_TRUNCAR && (
        <button type="button" className="agente-tv-bolha-toggle" onClick={() => setExpandido((v) => !v)}>
          {expandido ? "mostrar menos" : "ler mais..."}
        </button>
      )}
    </div>
  );
}

function ItemFeedTVCard({ item }: { item: ItemFeedTV }) {
  if (item.tipo === "venda") {
    const cor = item.negativa ? COR_VENDA_NEGATIVA : COR_VENDA;
    return (
      <div
        className={`agente-tv-bolha agente-tv-bolha-venda ${itemEhRecente(item.criadoEm) ? "agente-tv-bolha-novo" : ""}`}
        style={{ "--cor-origem": cor } as CSSProperties}
      >
        <div className="agente-tv-bolha-topo">
          <span className="agente-tv-bolha-remetente">
            {item.negativa ? "⚠️" : "💰"} Venda · {item.lojaNome}
          </span>
          <span className="agente-tv-bolha-hora">{formatDataHora(item.criadoEm)}</span>
        </div>
        {item.negativa && <span className="agente-tv-bolha-tag-negativa">negativa</span>}
        <div className="agente-tv-bolha-texto">
          Vendeu <b>{item.quantidade}x</b> {item.titulo} — <b>{formatCurrency(item.valor)}</b>
        </div>
      </div>
    );
  }

  if (item.tipo === "pensamento") {
    const cor = COR_POR_ORIGEM[item.origem];
    const rotulo =
      item.origem === "ads"
        ? `${ROTULO_POR_ORIGEM.ads} · ${item.janela === "hoje" ? "hoje" : "7 dias"}`
        : ROTULO_POR_ORIGEM[item.origem];
    return (
      <BolhaFeedTV cor={cor} icone={ICONE_POR_ORIGEM[item.origem]} remetente={rotulo} criadoEm={item.criadoEm} texto={item.texto}>
        {item.texto}
      </BolhaFeedTV>
    );
  }

  return (
    <BolhaFeedTV
      cor={COR_OPORTUNIDADES}
      icone="🎯"
      remetente={`Oportunidades · ${item.sku}`}
      criadoEm={item.criadoEm}
      texto={item.contexto}
    >
      <span className="financeiro-td-titulo">{item.titulo}</span> — {item.contexto}
    </BolhaFeedTV>
  );
}

// Sem IA de propósito — o número já conta a história sozinha (vendeu X no
// grupo, você vendeu Y), e a IA seria uma chamada por atualização (1x/dia)
// que não agrega precisão suficiente pra justificar o custo.
function AgenteOportunidades() {
  const [oportunidades, setOportunidades] = useState<Oportunidade[] | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [verificando, setVerificando] = useState(false);

  const carregar = useCallback(async () => {
    try {
      setOportunidades(await fetchOportunidades());
    } catch (err) {
      setErro(err instanceof Error ? err.message : "Erro ao carregar oportunidades.");
    }
  }, []);

  useEffect(() => {
    carregar();
  }, [carregar]);

  async function verificarAgora() {
    setVerificando(true);
    setErro(null);
    try {
      await verificarOportunidadesAgora();
      await carregar();
    } catch (err) {
      setErro(err instanceof Error ? err.message : "Falha ao verificar.");
    } finally {
      setVerificando(false);
    }
  }

  return (
    <>
      <div className="financeiro-topo">
        <div>
          <h1>Agente de Oportunidades</h1>
          <p className="painel-sub">
            Compara vendas por SKU dos últimos 30 dias entre o grupo inteiro (16 lojas) e suas 4 lojas pessoais —
            sinaliza produto que vende bem no grupo mas tem pouca ou nenhuma representação nas suas lojas.
          </p>
        </div>
        <div className="financeiro-filtros">
          <button
            type="button"
            className="btn-responder financeiro-btn-hoje"
            onClick={verificarAgora}
            disabled={verificando}
          >
            {verificando ? "Verificando..." : "Verificar agora"}
          </button>
        </div>
      </div>

      {erro && <div className="state-message state-error">{erro}</div>}

      <div className="agente-feed">
        {oportunidades !== null && oportunidades.length === 0 && (
          <div className="state-message">Nenhuma oportunidade encontrada agora.</div>
        )}
        {oportunidades?.map((o) => (
          <div key={o.id} className="agente-card" style={{ borderLeftColor: "var(--good-text)" }}>
            <div className="agente-card-topo">
              <span className="ads-insight-tag" style={{ color: "var(--good-text)" }}>
                {o.sku}
              </span>
              <span className="financeiro-td-mudo">{formatDataHora(o.criadoEm)}</span>
            </div>
            <div className="financeiro-td-titulo">{o.titulo}</div>
            <p className="ads-insight-contexto">{o.contexto}</p>
          </div>
        ))}
      </div>
    </>
  );
}

// Análise em texto corrido, 1x/dia por loja — mesmo formato do Analista de
// Ads (sem cards por anúncio), comparando a conversão (visitas x vendas) de
// cada anúncio com a média da própria loja.
function AgenteConversao() {
  const [pensamentos, setPensamentos] = useState<PensamentoConversao[] | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [lojaFiltro, setLojaFiltro] = useState<number | "todas">("todas");

  const carregar = useCallback(async () => {
    try {
      setPensamentos(await fetchPensamentosConversao());
    } catch (err) {
      setErro(err instanceof Error ? err.message : "Erro ao carregar o feed.");
    }
  }, []);

  useEffect(() => {
    carregar();
  }, [carregar]);

  const lojasDisponiveis = new Map<number, string>();
  for (const p of pensamentos ?? []) if (p.lojaId !== null && p.lojaNome !== null) lojasDisponiveis.set(p.lojaId, p.lojaNome);

  const pensamentosDaLoja =
    lojaFiltro === "todas" ? pensamentos : (pensamentos?.filter((p) => p.lojaId === lojaFiltro) ?? null);

  return (
    <>
      <div className="financeiro-topo">
        <div>
          <h1>Agente de Conversão</h1>
          <p className="painel-sub">
            Compara visitas e vendas dos últimos 30 dias de cada anúncio com a média da própria loja — aponta quem
            tem muita visita e converte mal (photo/preço/copy) e quem converte bem mas recebe pouco tráfego.
          </p>
        </div>
        <div className="financeiro-filtros">
          <select
            className="dashboard-select"
            value={lojaFiltro}
            onChange={(e) => setLojaFiltro(e.target.value === "todas" ? "todas" : Number(e.target.value))}
          >
            <option value="todas">Todas as lojas</option>
            {[...lojasDisponiveis.entries()].map(([id, nome]) => (
              <option key={id} value={id}>
                {nome}
              </option>
            ))}
          </select>
        </div>
      </div>

      {erro && <div className="state-message state-error">{erro}</div>}

      <div className="agente-feed">
        <div className="agente-feed-topo">
          <span className="painel-eyebrow">O que ele está pensando</span>
        </div>

        {pensamentosDaLoja !== null && pensamentosDaLoja.length === 0 && (
          <div className="state-message">Nenhuma verificação registrada ainda.</div>
        )}

        {pensamentosDaLoja?.map((p) => <PensamentoCard key={p.id} pensamento={p} />)}
      </div>
    </>
  );
}

// Texto corrido, mesmo formato do Analista de Ads e do Agente de Conversão
// — a IA lê o snapshot de catálogo (price_to_win, margem) e escreve o
// resumo por loja, sem card colorido por anúncio.
function AgenteCatalogo() {
  const [pensamentos, setPensamentos] = useState<PensamentoCatalogo[] | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [lojaFiltro, setLojaFiltro] = useState<number | "todas">("todas");

  const carregar = useCallback(async () => {
    try {
      setPensamentos(await fetchPensamentosCatalogo());
    } catch (err) {
      setErro(err instanceof Error ? err.message : "Erro ao carregar o feed.");
    }
  }, []);

  useEffect(() => {
    carregar();
  }, [carregar]);

  const lojasDisponiveis = new Map<number, string>();
  for (const p of pensamentos ?? []) if (p.lojaId !== null && p.lojaNome !== null) lojasDisponiveis.set(p.lojaId, p.lojaNome);

  const pensamentosDaLoja =
    lojaFiltro === "todas" ? pensamentos : (pensamentos?.filter((p) => p.lojaId === lojaFiltro) ?? null);

  return (
    <>
      <div className="financeiro-topo">
        <div>
          <h1>Agente de Catálogo</h1>
          <p className="painel-sub">
            Anúncios de catálogo (concorrência pelo "Comprar") que você não está ganhando agora — resume quais vale a
            pena baixar o preço pra ganhar (ainda sobra margem real) e quais não vale a briga.
          </p>
        </div>
        <div className="financeiro-filtros">
          <select
            className="dashboard-select"
            value={lojaFiltro}
            onChange={(e) => setLojaFiltro(e.target.value === "todas" ? "todas" : Number(e.target.value))}
          >
            <option value="todas">Todas as lojas</option>
            {[...lojasDisponiveis.entries()].map(([id, nome]) => (
              <option key={id} value={id}>
                {nome}
              </option>
            ))}
          </select>
        </div>
      </div>

      {erro && <div className="state-message state-error">{erro}</div>}

      <div className="agente-feed">
        <div className="agente-feed-topo">
          <span className="painel-eyebrow">O que ele está pensando</span>
        </div>

        {pensamentosDaLoja !== null && pensamentosDaLoja.length === 0 && (
          <div className="state-message">Nenhuma verificação registrada ainda.</div>
        )}

        {pensamentosDaLoja?.map((p) => <PensamentoCard key={p.id} pensamento={p} />)}
      </div>
    </>
  );
}

// Texto corrido, 1x/semana por loja — olha anúncios ATIVOS sem nenhuma
// campanha (venda orgânica real + tráfego suficiente) e aponta quais têm
// mais chance de performar bem virando Ads (ver agenteCriacaoAdsService.ts).
// Não cria campanha nenhuma sozinho, só recomenda.
function AgenteCriacaoAds() {
  const [pensamentos, setPensamentos] = useState<PensamentoCriacaoAds[] | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [lojaFiltro, setLojaFiltro] = useState<number | "todas">("todas");
  const [verificando, setVerificando] = useState(false);

  const carregar = useCallback(async () => {
    try {
      setPensamentos(await fetchPensamentosCriacaoAds());
    } catch (err) {
      setErro(err instanceof Error ? err.message : "Erro ao carregar o feed.");
    }
  }, []);

  useEffect(() => {
    carregar();
  }, [carregar]);

  async function verificarAgora() {
    setVerificando(true);
    setErro(null);
    try {
      await verificarCriacaoAdsAgora();
      await carregar();
    } catch (err) {
      setErro(err instanceof Error ? err.message : "Falha ao verificar.");
    } finally {
      setVerificando(false);
    }
  }

  const lojasDisponiveis = new Map<number, string>();
  for (const p of pensamentos ?? []) if (p.lojaId !== null && p.lojaNome !== null) lojasDisponiveis.set(p.lojaId, p.lojaNome);

  const pensamentosDaLoja =
    lojaFiltro === "todas" ? pensamentos : (pensamentos?.filter((p) => p.lojaId === lojaFiltro) ?? null);

  return (
    <>
      <div className="financeiro-topo">
        <div>
          <h1>Agente de Criação de Ads</h1>
          <p className="painel-sub">
            Olha anúncios ativos que ainda não têm nenhuma campanha, mas já vendem organicamente com tráfego real, e
            aponta quais têm mais chance de performar bem virando Ads novo — não cria campanha nenhuma sozinho, só
            recomenda. Roda 1x por semana sozinho (o sinal de 30 dias não muda rápido o bastante pra rodar todo dia),
            mas dá pra forçar uma checagem agora.
          </p>
        </div>
        <div className="financeiro-filtros">
          <select
            className="dashboard-select"
            value={lojaFiltro}
            onChange={(e) => setLojaFiltro(e.target.value === "todas" ? "todas" : Number(e.target.value))}
          >
            <option value="todas">Todas as lojas</option>
            {[...lojasDisponiveis.entries()].map(([id, nome]) => (
              <option key={id} value={id}>
                {nome}
              </option>
            ))}
          </select>
          <button type="button" className="btn-responder financeiro-btn-hoje" onClick={verificarAgora} disabled={verificando}>
            {verificando ? "Verificando..." : "Verificar agora"}
          </button>
        </div>
      </div>

      {erro && <div className="state-message state-error">{erro}</div>}

      <div className="agente-feed">
        <div className="agente-feed-topo">
          <span className="painel-eyebrow">O que ele está pensando</span>
        </div>

        {pensamentosDaLoja !== null && pensamentosDaLoja.length === 0 && (
          <div className="state-message">Nenhuma verificação registrada ainda.</div>
        )}

        {pensamentosDaLoja?.map((p) => <PensamentoCard key={p.id} pensamento={p} />)}
      </div>
    </>
  );
}

// Piloto: responde sozinha (sem revisão humana antes) as mensagens de chat
// da Shopee pendentes, só da Catedral por enquanto — ver
// shopeeChatAutoService.ts. Essa tela é o registro de auditoria de tudo que
// já saiu, já que não existe aprovação prévia.
function AgenteChatShopee() {
  const [historico, setHistorico] = useState<RespostaChatShopee[] | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [verificando, setVerificando] = useState(false);

  const carregar = useCallback(async () => {
    try {
      setHistorico(await fetchHistoricoChatShopee());
    } catch (err) {
      setErro(err instanceof Error ? err.message : "Erro ao carregar o histórico.");
    }
  }, []);

  useEffect(() => {
    carregar();
  }, [carregar]);

  async function verificarAgora() {
    setVerificando(true);
    setErro(null);
    try {
      await verificarChatShopeeAgora();
      await carregar();
    } catch (err) {
      setErro(err instanceof Error ? err.message : "Falha ao verificar.");
    } finally {
      setVerificando(false);
    }
  }

  return (
    <>
      <div className="financeiro-topo">
        <div>
          <h1>Chat Shopee (piloto)</h1>
          <p className="painel-sub">
            Responde sozinha mensagens de chat pendentes na Shopee — sem revisão humana antes de enviar, pra garantir o
            prazo de 5h da Shopee mesmo fora do horário comercial. Roda a cada 5 minutos sozinha, mas dá pra forçar uma
            checagem agora. Piloto restrito à Catedral, só mensagens de texto.
          </p>
        </div>
        <div className="financeiro-filtros">
          <button type="button" className="btn-responder financeiro-btn-hoje" onClick={verificarAgora} disabled={verificando}>
            {verificando ? "Verificando..." : "Verificar agora"}
          </button>
        </div>
      </div>

      {erro && <div className="state-message state-error">{erro}</div>}

      <div className="agente-feed">
        <div className="agente-feed-topo">
          <span className="painel-eyebrow">Mensagens respondidas automaticamente</span>
        </div>

        {historico !== null && historico.length === 0 && (
          <div className="state-message">Nenhuma mensagem respondida automaticamente ainda.</div>
        )}

        {historico?.map((h) => (
          <div key={h.id} className="agente-pensamento-card">
            <div className="pergunta-meta">
              <b>{h.clienteNome ?? "Cliente"}</b> {h.lojaNome ? `(${h.lojaNome})` : ""} — {formatDataHora(h.criadoEm)}
            </div>
            <p className="pergunta-texto">{h.mensagemCliente}</p>
            <p className="pergunta-texto">
              <b>Resposta automática:</b> {h.respostaEnviada}
            </p>
          </div>
        ))}
      </div>
    </>
  );
}

// Cruza as 4 lojas de propósito (ao contrário dos outros agentes, que são
// por loja) — lê o que Ads, Conversão e Catálogo escreveram nas últimas 24h
// mais as Oportunidades em aberto, e prioriza tudo junto num plano do dia
// só. 1x/dia, às 10h (depois que os agentes da manhã já rodaram).
function PlanoDoDia() {
  const [planos, setPlanos] = useState<PlanoDiario[] | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [verificando, setVerificando] = useState(false);

  const carregar = useCallback(async () => {
    try {
      setPlanos(await fetchPlanoDiario());
    } catch (err) {
      setErro(err instanceof Error ? err.message : "Erro ao carregar o plano do dia.");
    }
  }, []);

  useEffect(() => {
    carregar();
  }, [carregar]);

  async function verificarAgora() {
    setVerificando(true);
    setErro(null);
    try {
      await verificarPlanoDiarioAgora();
      await carregar();
    } catch (err) {
      setErro(err instanceof Error ? err.message : "Falha ao verificar.");
    } finally {
      setVerificando(false);
    }
  }

  // Atualização otimista — marca na hora, sem esperar o servidor confirmar
  // (senão o clique parece travado). Se der erro, recarrega pra corrigir.
  async function alternarItem(id: number, concluidoAtual: boolean) {
    setPlanos(
      (atual) =>
        atual?.map((p) => ({
          ...p,
          itens: p.itens.map((i) => (i.id === id ? { ...i, concluido: !concluidoAtual } : i)),
        })) ?? atual
    );
    try {
      await marcarItemPlano(id, !concluidoAtual);
    } catch (err) {
      setErro(err instanceof Error ? err.message : "Falha ao marcar item.");
      await carregar();
    }
  }

  // Os planos de verdade (um por par de lojas) têm itens marcáveis; a cobrança
  // das 18h, que existiu até 21/12/2026, era só texto, sem itens próprios —
  // pega os 2 mais recentes COM itens (um de cada grupo) pra montar a
  // checklist, os outros aparecem só no histórico abaixo.
  const itensChecklist = (planos ?? []).filter((p) => p.itens.length > 0).slice(0, 2).flatMap((p) => p.itens);

  return (
    <>
      <div className="financeiro-topo">
        <div>
          <h1>Plano do Dia</h1>
          <p className="painel-sub">
            Quando você clica em "Verificar agora", cruza tudo que os outros agentes registraram nas últimas 24h de
            cada par de lojas (Inga Collors e Perpétua; Hangar e Catedral Impermeabilizantes) e monta um plano
            priorizado entre elas. Não roda mais sozinho.
          </p>
        </div>
        <div className="financeiro-filtros">
          <button type="button" className="btn-responder financeiro-btn-hoje" onClick={verificarAgora} disabled={verificando}>
            {verificando ? "Verificando..." : "Verificar agora"}
          </button>
        </div>
      </div>

      {erro && <div className="state-message state-error">{erro}</div>}

      {itensChecklist.length > 0 && (
        <div className="agente-feed">
          <div className="agente-feed-topo">
            <span className="painel-eyebrow">Checklist de hoje</span>
          </div>
          <div className="agente-checklist">
            {itensChecklist.map((item) => (
              <label key={item.id} className="agente-checklist-item">
                <input type="checkbox" checked={item.concluido} onChange={() => alternarItem(item.id, item.concluido)} />
                <span className={item.concluido ? "agente-checklist-feito" : ""}>{item.descricao}</span>
              </label>
            ))}
          </div>
        </div>
      )}

      <div className="agente-feed">
        <div className="agente-feed-topo">
          <span className="painel-eyebrow">Plano de hoje</span>
        </div>

        {planos !== null && planos.length === 0 && (
          <div className="state-message">Nenhum plano registrado ainda.</div>
        )}

        {planos?.map((p) => <PensamentoCard key={p.id} pensamento={p} />)}
      </div>
    </>
  );
}

export function AgenciaAgentesIA() {
  const [agente, setAgente] = useState<
    | "plano"
    | "ads"
    | "growth"
    | "diretorAds"
    | "consultorPreco"
    | "relatorioGeral"
    | "imagens"
    | "oportunidades"
    | "catalogo"
    | "conversao"
    | "criacaoAds"
    | "chatShopee"
    | "diretorAdsShopee"
  >("plano");
  const [modoTV, setModoTV] = useState(false);
  // Estável de propósito — se fosse uma arrow function inline no JSX, toda
  // vez que este componente re-renderiza (ex.: algo mudando mais acima na
  // árvore) o ModoTVEscritorio recebia uma prop "onSair" com identidade
  // nova, o que reinicia o useEffect de polling dele (limpa o setInterval
  // de 60s e começa de novo) — na prática o feed nunca chegava a atualizar
  // sozinho, só reabrindo o Modo TV.
  const sairDoModoTV = useCallback(() => setModoTV(false), []);

  return (
    <div className="financeiro-page">
      <div className="agente-topo-hub">
        <span className="painel-eyebrow">Agência de Agentes IA</span>
        <button type="button" className="btn-secundario" onClick={() => setModoTV(true)}>
          Modo TV
        </button>
      </div>

      <div className="agente-tabs">
        <button
          type="button"
          className={`agente-tab ${agente === "plano" ? "agente-tab-ativa" : ""}`}
          onClick={() => setAgente("plano")}
        >
          Plano do Dia
        </button>
        <button
          type="button"
          className={`agente-tab ${agente === "ads" ? "agente-tab-ativa" : ""}`}
          onClick={() => setAgente("ads")}
        >
          Analista de Ads
        </button>
        <button
          type="button"
          className={`agente-tab ${agente === "growth" ? "agente-tab-ativa" : ""}`}
          onClick={() => setAgente("growth")}
        >
          Growth Hacker
        </button>
        <button
          type="button"
          className={`agente-tab ${agente === "diretorAds" ? "agente-tab-ativa" : ""}`}
          onClick={() => setAgente("diretorAds")}
        >
          Diretor de Ads do Grupo
        </button>
        <button
          type="button"
          className={`agente-tab ${agente === "consultorPreco" ? "agente-tab-ativa" : ""}`}
          onClick={() => setAgente("consultorPreco")}
        >
          Consultor de Precificação
        </button>
        <button
          type="button"
          className={`agente-tab ${agente === "relatorioGeral" ? "agente-tab-ativa" : ""}`}
          onClick={() => setAgente("relatorioGeral")}
        >
          Relatório Geral
        </button>
        <button
          type="button"
          className={`agente-tab ${agente === "imagens" ? "agente-tab-ativa" : ""}`}
          onClick={() => setAgente("imagens")}
        >
          Agente de Imagens
        </button>
        <button
          type="button"
          className={`agente-tab ${agente === "oportunidades" ? "agente-tab-ativa" : ""}`}
          onClick={() => setAgente("oportunidades")}
        >
          Agente de Oportunidades
        </button>
        <button
          type="button"
          className={`agente-tab ${agente === "catalogo" ? "agente-tab-ativa" : ""}`}
          onClick={() => setAgente("catalogo")}
        >
          Agente de Catálogo
        </button>
        <button
          type="button"
          className={`agente-tab ${agente === "conversao" ? "agente-tab-ativa" : ""}`}
          onClick={() => setAgente("conversao")}
        >
          Agente de Conversão
        </button>
        <button
          type="button"
          className={`agente-tab ${agente === "criacaoAds" ? "agente-tab-ativa" : ""}`}
          onClick={() => setAgente("criacaoAds")}
        >
          Agente de Criação de Ads
        </button>
        <button
          type="button"
          className={`agente-tab ${agente === "chatShopee" ? "agente-tab-ativa" : ""}`}
          onClick={() => setAgente("chatShopee")}
        >
          Chat Shopee (piloto)
        </button>
        <button
          type="button"
          className={`agente-tab ${agente === "diretorAdsShopee" ? "agente-tab-ativa" : ""}`}
          onClick={() => setAgente("diretorAdsShopee")}
        >
          Diretor de Ads Shopee
        </button>
      </div>

      {agente === "plano" && <PlanoDoDia />}
      {agente === "ads" && <AnalistaAds />}
      {agente === "growth" && <GrowthHacker />}
      {agente === "diretorAds" && <DiretorAdsGrupo />}
      {agente === "consultorPreco" && <ConsultorPreco />}
      {agente === "relatorioGeral" && <RelatorioGeral />}
      {agente === "imagens" && <AgenteImagens />}
      {agente === "oportunidades" && <AgenteOportunidades />}
      {agente === "catalogo" && <AgenteCatalogo />}
      {agente === "conversao" && <AgenteConversao />}
      {agente === "criacaoAds" && <AgenteCriacaoAds />}
      {agente === "chatShopee" && <AgenteChatShopee />}
      {agente === "diretorAdsShopee" && <DiretorAdsShopee />}

      {modoTV && <ModoTVEscritorio onSair={sairDoModoTV} />}
    </div>
  );
}
