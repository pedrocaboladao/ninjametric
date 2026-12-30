export interface Modulo {
  chave: string;
  label: string;
}

export const MODULOS: Modulo[] = [
  { chave: "dashboard", label: "Dashboard (Painel ao vivo)" },
  { chave: "perguntas", label: "Perguntas" },
  { chave: "clonar", label: "Clonar Anúncio" },
  { chave: "produtos", label: "Produtos" },
  { chave: "correcoes", label: "Correções" },
  { chave: "ean", label: "Gerador de EAN" },
  { chave: "financeiro", label: "Lojas — Feed de vendas" },
  { chave: "financeiro_shopee", label: "Lojas — Feed de vendas (Shopee)" },
  { chave: "contas", label: "Lojas — Contas a pagar/receber" },
  { chave: "dre", label: "Lojas — DRE" },
  { chave: "ads", label: "Gestão de Ads" },
  { chave: "ads_shopee", label: "Gestão de Ads (Shopee)" },
  { chave: "controle_ads", label: "Controle de Ads (pessoal)" },
  { chave: "jogo", label: "Jogo da Semana" },
  { chave: "fabricacao", label: "Custo de Fabricação" },
  { chave: "fabrica_produtos", label: "Fábrica — Produtos" },
  { chave: "fabrica_clientes", label: "Fábrica — Clientes" },
  { chave: "fabrica_embalagens", label: "Fábrica — Embalagens" },
  { chave: "fabrica_estoque", label: "Fábrica — Estoque" },
  { chave: "fabrica_pedidos", label: "Fábrica — Pedidos de venda" },
  { chave: "fabrica_financeiro", label: "Fábrica — Contas a pagar e DRE" },
  { chave: "promocoes", label: "Promoções" },
  { chave: "repricing", label: "Repricing (precificação automática)" },
  { chave: "curva_abc", label: "Curva ABC" },
  { chave: "pesquisa", label: "Pesquisa de Mercado" },
  { chave: "market_intelligence", label: "Inteligência de Mercado" },
  { chave: "tarefas", label: "Tarefas" },
  { chave: "funcionarios", label: "Funcionários" },
  { chave: "discrepancias", label: "Discrepâncias" },
  { chave: "mensagens", label: "Chat" },
  { chave: "agenda", label: "Agenda" },
  { chave: "pauta", label: "Pauta de Reunião" },
];

export function temPermissao(usuario: { admin: boolean; permissoes: string[] } | null, modulo: string): boolean {
  if (!usuario) return false;
  return usuario.admin || usuario.permissoes.includes(modulo);
}

// "Editar anúncio" e "Central de Promoções" não têm caixinha de módulo na tela
// de Usuários: abrem pra todo usuário que tem pelo menos uma loja marcada no
// cadastro (pedido do dono, 12/2026), e cada um só mexe nas lojas dele. Quem
// barra de verdade é o servidor, loja a loja (temAcessoLoja em cada rota);
// aqui é só pra não mostrar no menu uma tela que abriria sem loja nenhuma.
export function temLojaLiberada(usuario: { admin: boolean; todasLojas: boolean; lojas: number[] }): boolean {
  return usuario.admin || usuario.todasLojas || usuario.lojas.length > 0;
}

// "Excluir anúncios" não tem volta: cada um só nas lojas MARCADAS no cadastro
// (ser admin ou "todas as lojas" não basta); só o dono pode em todas. Sem
// caixinha na tela de Usuários. O servidor confere (routes/excluirAnuncios.ts).
export function podeExcluirNaLoja(usuario: { username: string; lojas: number[] }, lojaId: number): boolean {
  return usuario.username === "pedroca" || usuario.lojas.includes(lojaId);
}

export function podeExcluirAnuncios(usuario: { username: string; lojas: number[] }): boolean {
  return usuario.username === "pedroca" || usuario.lojas.length > 0;
}

// Raio-x das lojas: por enquanto só o dono vê (pedido dele, 11/12/2026). Sem
// caixinha na tela de Usuários. O servidor confere (routes/raioX.ts).
export function podeVerRaioX(usuario: { username: string }): boolean {
  return usuario.username === "pedroca";
}

// Catálogos (entrar em página de catálogo com anúncio novo): por enquanto só o
// dono, porque cria anúncio de verdade e mostra em que páginas cada loja do
// grupo está. Sem caixinha na tela de Usuários. O servidor confere
// (routes/catalogos.ts).
export function podeVerCatalogos(usuario: { username: string }): boolean {
  return usuario.username === "pedroca";
}

// Reclamações do Mercado Livre (etapa 1, só leitura): em teste, só o dono, numa
// loja só. Sem caixinha na tela de Usuários. O servidor confere
// (routes/reclamacoes.ts).
export function podeVerReclamacoes(usuario: { username: string }): boolean {
  return usuario.username === "pedroca";
}
