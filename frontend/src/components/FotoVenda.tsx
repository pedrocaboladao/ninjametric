import { useEffect, useState, type MouseEvent } from "react";
import { createPortal } from "react-dom";

interface Props {
  url: string | null;
  titulo: string;
}

const LADO_AMPLIADA = 260;
const FOLGA = 12;

// Miniatura da linha do feed de vendas. Passando o mouse, abre a foto grande
// logo abaixo — a miniatura sozinha não deixa ver qual cor é.
//
// A foto grande é desenhada direto no <body> (portal) e com posição fixa
// porque a tabela rola de lado (`overflow-x: auto`), e isso cortaria qualquer
// coisa que saísse da célula. O estado mora aqui, em cada miniatura, de
// propósito: se morasse na tela, cada passada de mouse redesenharia a tabela
// inteira, que pode ter milhares de linhas.
export function FotoVenda({ url, titulo }: Props) {
  const [posicao, setPosicao] = useState<{ left: number; top: number } | null>(null);
  const [quebrou, setQuebrou] = useState(false);

  // A posição é calculada uma vez, na entrada do mouse. Se a página rolar com
  // a foto aberta, ela ficaria parada no lugar errado: fecha.
  useEffect(() => {
    if (!posicao) return;
    const fechar = () => setPosicao(null);
    window.addEventListener("scroll", fechar, true);
    return () => window.removeEventListener("scroll", fechar, true);
  }, [posicao]);

  if (!url || quebrou) return <div className="financeiro-foto financeiro-foto-vazia" />;

  const pequena = url.replace(/^http:/, "https:");
  // No Mercado Livre a miniatura termina em "-I.jpg" e a mesma foto em tamanho
  // de galeria (500px) em "-O.jpg".
  const grande = pequena.replace(/-I(\.[a-z]+)$/i, "-O$1");

  function abrir(e: MouseEvent<HTMLImageElement>) {
    // Abre embaixo da linha (ou em cima, se não couber), nunca ao lado: ao
    // lado ela taparia o título e o SKU da própria venda que se está olhando.
    const r = e.currentTarget.getBoundingClientRect();
    const left = Math.max(FOLGA, Math.min(r.left, window.innerWidth - LADO_AMPLIADA - FOLGA));
    const cabeEmbaixo = r.bottom + FOLGA + LADO_AMPLIADA <= window.innerHeight - FOLGA;
    const top = cabeEmbaixo ? r.bottom + FOLGA : Math.max(FOLGA, r.top - FOLGA - LADO_AMPLIADA);
    setPosicao({ left, top });
  }

  return (
    <>
      <img
        className="financeiro-foto"
        src={pequena}
        alt=""
        loading="lazy"
        onMouseEnter={abrir}
        onMouseLeave={() => setPosicao(null)}
        onError={() => setQuebrou(true)}
      />
      {posicao &&
        createPortal(
          // A miniatura (já carregada) fica de fundo enquanto a grande chega,
          // pra não piscar um quadro vazio.
          <div
            className="financeiro-foto-ampliada"
            style={{ left: posicao.left, top: posicao.top, backgroundImage: `url("${pequena}")` }}
          >
            <img src={grande} alt={titulo} />
          </div>,
          document.body
        )}
    </>
  );
}
