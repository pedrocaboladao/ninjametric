import { Request, Response, NextFunction } from "express";

// Regra do dono (15/12/2026): nas 4 lojas dele só ele muda alguma coisa. Pra
// qualquer outro login (inclusive outros admins) fica liberada só a LEITURA.
//
// Uma exceção só, dita por ele em 23/12/2026 ("eu quero que o hudson tenha
// acesso as 4 contas para trocar o sku, apenas sku!"): o login do Hudson troca
// SKU nessas lojas (QUEM_TROCA_SKU + a lista de exceções que a tela Editar
// anúncio passa no index.ts). Preço, foto, título, peso, cor, promoção e
// exclusão continuam só do dono.
//
// Vale por método: GET e HEAD passam sempre; PUT, PATCH e DELETE são sempre
// barrados nessas lojas; POST é barrado, a não ser que o caminho esteja na lista
// de POSTs que só leem (conferir, margens, procurar...) que cada tela informa.
// Só as 4 lojas do dono são travadas: em todas as outras lojas e telas quem tem
// acesso (o Hudson, por exemplo) segue mexendo normalmente.
//
// Pra liberar de novo alguma coisa, é só tirar a tela daqui (index.ts) ou
// acrescentar o caminho na lista de leituras dela.
export const DONO_DAS_LOJAS = "pedroca";
export const LOJAS_DO_DONO = [1, 2, 3, 4];
export const QUEM_TROCA_SKU = ["hudson"];

// Gravação que alguns logins podem fazer nas lojas do dono, apesar da trava.
export interface ExcecaoDaTrava {
  metodo: string;
  caminho: RegExp;
  usuarios: string[];
}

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

export function somenteDonoMudaNasLojasDele(leituras: RegExp[] = [], excecoes: ExcecaoDaTrava[] = []) {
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
    if (excecoes.some((e) => e.metodo === req.method && e.caminho.test(req.path) && e.usuarios.includes(usuario.username))) {
      next();
      return;
    }

    const { achou, ids } = numerosDeLoja(req);
    // Pedido sem loja clara passa: as rotas já recusam quando falta a loja, e a de
    // Promoções (que aceita "todas" e id de campanha) tira as lojas do dono do
    // alcance dentro dela. Assim quem tem acesso a tudo, como o Hudson, continua
    // mexendo normalmente em todas as outras lojas.
    if (achou && ids.some((id) => LOJAS_DO_DONO.includes(id))) {
      res.status(403).json({
        error: "Nas lojas do dono só ele pode alterar. Para os outros fica liberada apenas a consulta.",
      });
      return;
    }
    next();
  };
}
