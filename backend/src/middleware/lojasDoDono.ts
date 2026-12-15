import { Request, Response, NextFunction } from "express";
import { temAcessoLoja } from "../services/usuariosService";

// Regra do dono (15/12/2026): nas 4 lojas dele só ele muda alguma coisa. Pra
// qualquer outro login (inclusive o Hudson e outros admins) fica liberada só a
// LEITURA, sem exceção, nem pra coisa leve como trocar SKU.
//
// Vale por método: GET e HEAD passam sempre; PUT, PATCH e DELETE são sempre
// barrados nessas lojas; POST é barrado, a não ser que o caminho esteja na lista
// de POSTs que só leem (conferir, margens, procurar...) que cada tela informa.
// Quando o pedido não diz de que loja é (ou diz "todas"/"minhas"), quem tem acesso
// a alguma das 4 lojas é barrado também, por precaução: melhor negar do que deixar
// passar uma mudança numa loja do dono.
//
// Pra liberar de novo alguma coisa, é só tirar a tela daqui (index.ts) ou
// acrescentar o caminho na lista de leituras dela.
export const DONO_DAS_LOJAS = "pedroca";
export const LOJAS_DO_DONO = [1, 2, 3, 4];

const CAMPOS_DE_LOJA = ["lojaId", "lojaDestinoId"];

function numerosDeLoja(req: Request): { achou: boolean; ids: number[] } {
  const ids: number[] = [];
  let achou = false;
  const olhar = (valor: unknown) => {
    if (valor === undefined || valor === null || valor === "") return;
    const n = Number(valor);
    if (Number.isInteger(n)) {
      achou = true;
      ids.push(n);
    }
  };
  for (const campo of CAMPOS_DE_LOJA) {
    olhar((req.query as Record<string, unknown>)?.[campo]);
    olhar(req.body?.[campo]);
  }
  if (Array.isArray(req.body?.registros)) {
    for (const r of req.body.registros) olhar(r?.lojaId);
  }
  return { achou, ids };
}

export function somenteDonoMudaNasLojasDele(leituras: RegExp[] = []) {
  return (req: Request, res: Response, next: NextFunction) => {
    const usuario = req.usuario;
    if (!usuario || usuario.username === DONO_DAS_LOJAS) {
      next();
      return;
    }
    if (req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS") {
      next();
      return;
    }
    if (req.method === "POST" && leituras.some((r) => r.test(req.path))) {
      next();
      return;
    }

    const { achou, ids } = numerosDeLoja(req);
    const mexeNasDoDono = achou
      ? ids.some((id) => LOJAS_DO_DONO.includes(id))
      : LOJAS_DO_DONO.some((id) => temAcessoLoja(usuario, id));

    if (mexeNasDoDono) {
      res.status(403).json({
        error: "Nas lojas do dono só ele pode alterar. Para os outros fica liberada apenas a consulta.",
      });
      return;
    }
    next();
  };
}
