import { Router, Request, Response, NextFunction } from "express";
import { temAcessoLoja } from "../services/usuariosService";
import {
  DONO_DOS_CATALOGOS,
  pedirMapa,
  estadoDoMapa,
  listarOQueFalta,
  listarTudoQueFalta,
  conferirEntradas,
  previaDaEntrada,
  entrarNoCatalogo,
  listarHistoricoDeEntradas,
  pendenciasDasEntradas,
  reconhecerEntradasPelaMetade,
  colocarNaCampanhaOsDeFora,
  conferirPesosDosCriados,
  corrigirPesosDosCriados,
} from "../services/catalogosService";

// Catálogos: páginas de catálogo em que o grupo vende e a loja ainda não, com
// botão pra criar o anúncio novo, um por vez. Por enquanto só o login do dono
// (cria anúncio de verdade e mostra em que páginas cada loja está).
export const catalogosRouter = Router();

function soODono(req: Request, res: Response, next: NextFunction) {
  if (req.usuario?.username !== DONO_DOS_CATALOGOS) {
    res.status(403).json({ error: "A tela de catálogos ainda não está aberta pra esse usuário." });
    return;
  }
  next();
}

catalogosRouter.use(soODono);

function lojaPermitida(req: Request, res: Response, valor: unknown): number | null {
  const lojaId = Number(valor);
  if (!Number.isInteger(lojaId)) {
    res.status(400).json({ error: "Escolha a loja." });
    return null;
  }
  if (!temAcessoLoja(req.usuario!, lojaId)) {
    res.status(403).json({ error: "Você não tem acesso a essa loja." });
    return null;
  }
  return lojaId;
}

function falhou(res: Response, err: unknown, padrao: string) {
  console.error(padrao, err);
  res.status(400).json({ error: err instanceof Error ? err.message : padrao });
}

// Situação do mapa do grupo. Abrir a tela já põe o mapa pra montar se ele não
// existe ou está velho; só leitura no Mercado Livre.
catalogosRouter.get("/mapa", (_req, res) => {
  pedirMapa(false);
  res.json(estadoDoMapa());
});

catalogosRouter.post("/mapa/atualizar", (_req, res) => {
  pedirMapa(true);
  res.json(estadoDoMapa());
});

catalogosRouter.get("/faltando", async (req, res) => {
  const lojaId = lojaPermitida(req, res, req.query.lojaId);
  if (lojaId === null) return;
  try {
    res.json(await listarOQueFalta(lojaId, req.query.pagina, req.query.busca, req.query.fora));
  } catch (err) {
    falhou(res, err, "Falha ao listar as páginas de catálogo que faltam.");
  }
});

// A lista inteira do que falta, só com o necessário pra entrada em massa.
catalogosRouter.get("/faltando/todas", async (req, res) => {
  const lojaId = lojaPermitida(req, res, req.query.lojaId);
  if (lojaId === null) return;
  try {
    res.json(await listarTudoQueFalta(lojaId, req.query.fora));
  } catch (err) {
    falhou(res, err, "Falha ao listar as páginas de catálogo que faltam.");
  }
});

// Os anúncios que entraram pelo módulo, com a margem de verdade agora. Só leitura.
catalogosRouter.get("/conferencia", async (req, res) => {
  try {
    res.json(await conferirEntradas(req.query.lojaId));
  } catch (err) {
    falhou(res, err, "Falha ao conferir os anúncios que entraram.");
  }
});

// Margem estimada do anúncio novo num preço. Só leitura.
catalogosRouter.post("/previa", async (req, res) => {
  const lojaId = lojaPermitida(req, res, req.body?.lojaId);
  if (lojaId === null) return;
  try {
    res.json(await previaDaEntrada(lojaId, req.body ?? {}));
  } catch (err) {
    falhou(res, err, "Falha ao calcular a margem.");
  }
});

// Cria UM anúncio novo da loja na página de catálogo pedida.
catalogosRouter.post("/entrar", async (req, res) => {
  const lojaId = lojaPermitida(req, res, req.body?.lojaId);
  if (lojaId === null) return;
  if (req.body?.confirmacao !== "ENTRAR") {
    res.status(400).json({ error: "Falta a confirmação." });
    return;
  }
  try {
    res.json(await entrarNoCatalogo(req.usuario!, lojaId, req.body ?? {}));
  } catch (err) {
    falhou(res, err, "Falha ao entrar no catálogo.");
  }
});

// Entradas que ficaram pela metade nessa loja: anúncio criado que o painel
// anotou como falha, e anúncio criado que ficou fora da campanha.
catalogosRouter.get("/pendencias", async (req, res) => {
  const lojaId = lojaPermitida(req, res, req.query.lojaId);
  if (lojaId === null) return;
  try {
    res.json(await pendenciasDasEntradas(lojaId));
  } catch (err) {
    falhou(res, err, "Falha ao conferir as entradas pela metade.");
  }
});

// Acha no Mercado Livre os anúncios criados que o painel anotou como falha e
// anota o código no histórico. Só leitura no Mercado Livre.
catalogosRouter.post("/pendencias/reconhecer", async (req, res) => {
  const lojaId = lojaPermitida(req, res, req.body?.lojaId);
  if (lojaId === null) return;
  try {
    res.json(await reconhecerEntradasPelaMetade(lojaId));
  } catch (err) {
    falhou(res, err, "Falha ao reconhecer os anúncios criados.");
  }
});

// Uma leva dos anúncios criados que ficaram fora da campanha: entram pelo
// preço promocional anotado na entrada, pela gravação da Central de Promoções.
catalogosRouter.post("/pendencias/campanha", async (req, res) => {
  const lojaId = lojaPermitida(req, res, req.body?.lojaId);
  if (lojaId === null) return;
  if (req.body?.confirmacao !== "CAMPANHA") {
    res.status(400).json({ error: "Falta a confirmação." });
    return;
  }
  try {
    res.json(await colocarNaCampanhaOsDeFora(req.usuario!, lojaId, req.body?.depoisDe));
  } catch (err) {
    falhou(res, err, "Falha ao colocar os anúncios na campanha.");
  }
});

// Uma leva da conferência do peso da embalagem dos anúncios criados por aqui,
// contra o peso que está no SKU. Só leitura.
catalogosRouter.get("/pesos", async (req, res) => {
  const lojaId = lojaPermitida(req, res, req.query.lojaId);
  if (lojaId === null) return;
  try {
    res.json(await conferirPesosDosCriados(lojaId, req.query.depoisDe));
  } catch (err) {
    falhou(res, err, "Falha ao conferir o peso dos anúncios criados.");
  }
});

// Troca peso e medidas da embalagem de até 10 anúncios criados por aqui pelo
// cadastro do grupo que bate com o SKU. Com confirmação e histórico.
catalogosRouter.post("/pesos/corrigir", async (req, res) => {
  const lojaId = lojaPermitida(req, res, req.body?.lojaId);
  if (lojaId === null) return;
  if (req.body?.confirmacao !== "CORRIGIR") {
    res.status(400).json({ error: "Falta a confirmação." });
    return;
  }
  try {
    res.json(await corrigirPesosDosCriados(req.usuario!, lojaId, req.body?.entradas));
  } catch (err) {
    falhou(res, err, "Falha ao corrigir o peso dos anúncios.");
  }
});

catalogosRouter.get("/historico", async (_req, res) => {
  try {
    res.json(await listarHistoricoDeEntradas());
  } catch (err) {
    falhou(res, err, "Falha ao carregar o histórico.");
  }
});
