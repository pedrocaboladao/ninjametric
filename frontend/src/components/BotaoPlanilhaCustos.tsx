import { URL_PLANILHA_CUSTOS } from "../constants/planilhaCustos";
import { IconExternalLink } from "./icons";

// Atalho pra planilha de onde sai o custo de cada venda: quem vê uma venda
// "sem custo" ou com custo errado no feed corrige direto nela.
// "className" troca o visual nas telas de tema claro (.rp), que não usam os
// botões do tema escuro.
export function BotaoPlanilhaCustos({ className = "btn-secundario financeiro-link-planilha" }: { className?: string }) {
  return (
    <a
      className={className}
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
