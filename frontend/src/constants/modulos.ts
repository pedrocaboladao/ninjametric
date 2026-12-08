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

// "Editar anúncio" por enquanto é só de quem o dono liberou pelo nome: não
// entra na lista de módulos da tela de Usuários e não vale a permissão de
// admin. O servidor confere a mesma lista (routes/editarAnuncio.ts).
const USUARIOS_EDITAR_ANUNCIO = ["pedroca", "hudson"];

export function podeEditarAnuncio(usuario: { username: string }): boolean {
  return USUARIOS_EDITAR_ANUNCIO.includes(usuario.username);
}
