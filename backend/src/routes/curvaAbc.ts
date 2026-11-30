import { Router, Request, Response } from "express";
import { temAcessoLoja, lojasEfetivas } from "../services/usuariosService";
import { obterCurvaAbc, somarDias, DIAS_HISTORICO } from "../services/curvaAbcService";
import { dataISOBR } from "../services/dateUtils";

export const curvaAbcRouter = Router();

const DATA_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const DIAS_PADRAO = 30;
// O período comparado é sempre "o escolhido contra o anterior de mesmo
// tamanho", então metade do histórico guardado é o maior período que ainda
// tem com o que comparar.
const DIAS_MAXIMO = DIAS_HISTORICO / 2;

// Mesmo resolverLojaFiltro das outras rotas (id específico, "todas" ou
// "minhas") — duplicado por arquivo de propósito, ver CLAUDE.md.
function resolverLojaFiltro(req: Request, res: Response): { lojaId?: number; lojasPermitidas?: number[] } | null {
  const lojaIdParam = req.query.lojaId;
  const usuario = req.usuario!;

  if (lojaIdParam === "minhas") {
    return { lojaId: undefined, lojasPermitidas: usuario.lojas };
  }

  const lojaId =
    typeof lojaIdParam === "string" && Number.isInteger(Number(lojaIdParam)) ? Number(lojaIdParam) : undefined;

  if (lojaId !== undefined && !temAcessoLoja(usuario, lojaId)) {
    res.status(403).json({ error: "Você não tem acesso a essa loja." });
    return null;
  }

  return { lojaId, lojasPermitidas: lojasEfetivas(usuario) };
}

curvaAbcRouter.get("/", async (req, res) => {
  const filtro = resolverLojaFiltro(req, res);
  if (!filtro) return;

  const hoje = dataISOBR(new Date());
  const { dataInicio, dataFim } = req.query;
  let de = somarDias(hoje, -(DIAS_PADRAO - 1));
  let ate = hoje;
  if (typeof dataInicio === "string" && typeof dataFim === "string" && DATA_REGEX.test(dataInicio) && DATA_REGEX.test(dataFim)) {
    de = dataInicio;
    ate = dataFim > hoje ? hoje : dataFim;
  }
  if (de > ate) {
    res.status(400).json({ error: "A data inicial é depois da final." });
    return;
  }
  if (de < somarDias(ate, -(DIAS_MAXIMO - 1))) {
    res.status(400).json({ error: `O período máximo é de ${DIAS_MAXIMO} dias.` });
    return;
  }

  try {
    res.json(await obterCurvaAbc(filtro.lojaId, filtro.lojasPermitidas, de, ate));
  } catch (err) {
    console.error("Erro ao montar a Curva ABC:", err);
    res.status(500).json({ error: "Falha ao carregar a Curva ABC." });
  }
});
