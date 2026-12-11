import { Router, Request, Response, NextFunction } from "express";
import { DONO_DO_RAIO_X, LOJAS_RAIO_X, lerRaioX, pedirRetrato } from "../services/raioXService";

// Raio-x das lojas. Só leitura, e por enquanto só o login do dono enxerga
// (pedido dele, 11/12/2026): nem outro admin entra.
export const raioXRouter = Router();

function soODono(req: Request, res: Response, next: NextFunction) {
  if (req.usuario?.username !== DONO_DO_RAIO_X) {
    res.status(403).json({ error: "O raio-x das lojas ainda não está aberto pra esse usuário." });
    return;
  }
  next();
}

raioXRouter.use(soODono);

raioXRouter.get("/", async (_req, res) => {
  try {
    res.json({ lojas: await lerRaioX() });
  } catch (err) {
    console.error("Falha ao ler o raio-x das lojas:", err);
    res.status(500).json({ error: "Não consegui ler o raio-x das lojas." });
  }
});

// Põe a loja (ou as quatro) na fila pra montar o retrato de novo. Responde na
// hora; a tela acompanha pelo GET.
raioXRouter.post("/atualizar", (req, res) => {
  const pedido = req.body?.lojaId;
  const lojas = pedido === "todas" ? LOJAS_RAIO_X : [Number(pedido)];
  if (lojas.some((id) => !LOJAS_RAIO_X.includes(id))) {
    res.status(400).json({ error: "Essa loja não está no raio-x." });
    return;
  }
  lojas.forEach(pedirRetrato);
  res.status(202).json({ ok: true });
});
