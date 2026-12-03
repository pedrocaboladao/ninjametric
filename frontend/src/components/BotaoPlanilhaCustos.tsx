import { URL_PLANILHA_CUSTOS } from "../constants/planilhaCustos";
import { IconExternalLink } from "./icons";

// Atalho pra planilha de onde sai o custo de cada venda: quem vê uma venda
// "sem custo" ou com custo errado no feed corrige direto nela.
export function BotaoPlanilhaCustos() {
  return (
    <a
      className="btn-secundario financeiro-link-planilha"
      href={URL_PLANILHA_CUSTOS}
      target="_blank"
      rel="noopener noreferrer"
      title="Abre a planilha de custos oficial (aba Tabela de Preços) numa nova aba"
    >
      <IconExternalLink />
      Planilha master (Tabela de Preços)
    </a>
  );
}
