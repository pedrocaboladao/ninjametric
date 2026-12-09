import { useEffect, useRef, useState } from "react";
import { enviarFoto } from "../api/clonarAnuncio";
import { MAX_FOTOS, mesmasFotos } from "../utils/fotosDoClone";

// Os mesmos limites que o servidor confere antes de mandar pro Mercado Livre.
const FORMATOS_ACEITOS = ["image/jpeg", "image/png", "image/webp"];
const TAMANHO_MAXIMO = 10 * 1024 * 1024;

interface Props {
  titulo: string;
  fotos: string[];
  // Fotos do anúncio original pra esta lista: é pra onde "Voltar às originais" leva.
  originais: string[];
  lojaDestinoId: number | "";
  // Recebe uma função em vez da lista pronta: as fotos enviadas chegam uma a
  // uma, e cada uma precisa entrar na lista como ela está naquele momento.
  onMudar: (atualizar: (atual: string[]) => string[]) => void;
  // +n quando começa a enviar n fotos, -1 a cada uma que termina.
  onEnviando: (delta: number) => void;
  // O Editor de fotos usa este mesmo componente num anúncio que já existe:
  // envia a foto por outra rota, não aceita foto por link e troca dois textos.
  enviar?: (arquivo: File) => Promise<string>;
  semLink?: boolean;
  rotuloVoltar?: string;
  textoSemFoto?: string;
}

// Lista de fotos de um clone: tira, muda a ordem (setas ou arrastando), envia
// fotos do computador ou junta uma pelo link. A primeira é a capa.
export function FotosDoClone({
  titulo,
  fotos,
  originais,
  lojaDestinoId,
  onMudar,
  onEnviando,
  enviar,
  semLink = false,
  rotuloVoltar = "Voltar às originais",
  textoSemFoto = "Sem foto o anúncio não é publicado. Adicione pelo menos uma.",
}: Props) {
  const [enviando, setEnviando] = useState(0);
  const [avisos, setAvisos] = useState<string[]>([]);
  const [linkAberto, setLinkAberto] = useState(false);
  const [linkTexto, setLinkTexto] = useState("");
  const [arrastando, setArrastando] = useState<number | null>(null);
  const [soltandoArquivo, setSoltandoArquivo] = useState(false);
  const arquivoRef = useRef<HTMLInputElement | null>(null);

  // Trocou de anúncio no meio de um envio: a foto que chegar depois não pode
  // cair na lista do anúncio seguinte.
  const montadoRef = useRef(true);
  useEffect(() => {
    montadoRef.current = true;
    return () => {
      montadoRef.current = false;
    };
  }, []);

  const vagas = Math.max(0, MAX_FOTOS - fotos.length - enviando);
  const mudou = !mesmasFotos(fotos, originais);

  async function adicionarArquivos(arquivos: File[]) {
    if (lojaDestinoId === "" || arquivos.length === 0) return;

    const novosAvisos: string[] = [];
    let aceitos: File[] = [];
    for (const arquivo of arquivos) {
      if (!FORMATOS_ACEITOS.includes(arquivo.type)) {
        novosAvisos.push(`"${arquivo.name}" não entrou: o formato precisa ser JPG, PNG ou WEBP.`);
      } else if (arquivo.size > TAMANHO_MAXIMO) {
        novosAvisos.push(`"${arquivo.name}" não entrou: passa de 10 MB.`);
      } else {
        aceitos.push(arquivo);
      }
    }
    if (aceitos.length > vagas) {
      const sobraram = aceitos.length - vagas;
      novosAvisos.push(
        `Só cabem ${MAX_FOTOS} fotos: ${sobraram === 1 ? "1 ficou de fora" : `${sobraram} ficaram de fora`}.`
      );
      aceitos = aceitos.slice(0, vagas);
    }
    setAvisos(novosAvisos);
    if (aceitos.length === 0) return;

    setEnviando((n) => n + aceitos.length);
    onEnviando(aceitos.length);
    // Uma de cada vez, pra entrarem na ordem em que foram escolhidas.
    for (const arquivo of aceitos) {
      try {
        const url = await (enviar ? enviar(arquivo) : enviarFoto(lojaDestinoId, arquivo));
        if (montadoRef.current) {
          onMudar((atual) => (atual.includes(url) || atual.length >= MAX_FOTOS ? atual : [...atual, url]));
        }
      } catch (err) {
        const motivo = err instanceof Error ? err.message : "erro ao enviar";
        setAvisos((atual) => [...atual, `"${arquivo.name}" não entrou: ${motivo}`]);
      } finally {
        setEnviando((n) => n - 1);
        onEnviando(-1);
      }
    }
  }

  function adicionarLink() {
    const url = linkTexto.trim();
    if (!url) return;
    if (!/^https?:\/\/\S+$/i.test(url)) {
      setAvisos(["O link precisa começar com http:// ou https:// e apontar direto pra imagem."]);
      return;
    }
    if (fotos.includes(url)) {
      setAvisos(["Essa foto já está na lista."]);
      return;
    }
    if (vagas === 0) {
      setAvisos([`Só cabem ${MAX_FOTOS} fotos.`]);
      return;
    }
    setAvisos([]);
    onMudar((atual) => (atual.includes(url) || atual.length >= MAX_FOTOS ? atual : [...atual, url]));
    setLinkTexto("");
    setLinkAberto(false);
  }

  function mover(de: number, para: number) {
    if (para < 0 || para >= fotos.length || de === para) return;
    onMudar((atual) => {
      if (de >= atual.length || para >= atual.length) return atual;
      const nova = [...atual];
      const [foto] = nova.splice(de, 1);
      nova.splice(para, 0, foto);
      return nova;
    });
  }

  function tirar(url: string) {
    onMudar((atual) => atual.filter((u) => u !== url));
  }

  return (
    <div className="cl-fotos">
      <div className="cl-titulo-rotulo">
        <label>
          {titulo} · {fotos.length} de {MAX_FOTOS}
        </label>
        {mudou && (
          <button
            type="button"
            className="cl-link"
            onClick={() => {
              setAvisos([]);
              onMudar(() => originais);
            }}
          >
            {rotuloVoltar}
          </button>
        )}
      </div>

      <ul
        className={soltandoArquivo ? "cl-fotos-grade cl-fotos-soltando" : "cl-fotos-grade"}
        onDragOver={(e) => {
          // Só arquivo vindo de fora; arrastar uma miniatura é mudar a ordem.
          if (arrastando === null && e.dataTransfer.types.includes("Files")) {
            e.preventDefault();
            setSoltandoArquivo(true);
          }
        }}
        onDragLeave={() => setSoltandoArquivo(false)}
        onDrop={(e) => {
          setSoltandoArquivo(false);
          if (arrastando === null && e.dataTransfer.files.length > 0) {
            e.preventDefault();
            void adicionarArquivos(Array.from(e.dataTransfer.files));
          }
        }}
      >
        {fotos.map((url, i) => (
          <li
            key={url}
            className={arrastando === i ? "cl-foto cl-foto-arrastando" : "cl-foto"}
            draggable
            onDragStart={(e) => {
              e.dataTransfer.effectAllowed = "move";
              setArrastando(i);
            }}
            onDragEnd={() => setArrastando(null)}
            onDragOver={(e) => {
              if (arrastando !== null) e.preventDefault();
            }}
            onDrop={(e) => {
              if (arrastando === null) return;
              e.preventDefault();
              e.stopPropagation();
              mover(arrastando, i);
              setArrastando(null);
            }}
          >
            <div className="cl-foto-imagem">
              <img src={url} alt="" loading="lazy" draggable={false} />
              {i === 0 && <span className="cl-foto-capa">Capa</span>}
            </div>
            <div className="cl-foto-acoes">
              <button
                type="button"
                disabled={i === 0}
                onClick={() => mover(i, i - 1)}
                aria-label={`Mover a foto ${i + 1} uma posição pra frente`}
                title="Mover pra frente"
              >
                ‹
              </button>
              <button
                type="button"
                disabled={i === fotos.length - 1}
                onClick={() => mover(i, i + 1)}
                aria-label={`Mover a foto ${i + 1} uma posição pra trás`}
                title="Mover pra trás"
              >
                ›
              </button>
              <button type="button" onClick={() => tirar(url)} aria-label={`Tirar a foto ${i + 1}`} title="Tirar esta foto">
                ×
              </button>
            </div>
          </li>
        ))}

        {Array.from({ length: enviando }, (_, i) => (
          <li key={`enviando-${i}`} className="cl-foto cl-foto-enviando" role="status">
            <span>Enviando…</span>
          </li>
        ))}

        {vagas > 0 && (
          <li className="cl-foto-vaga">
            <button
              type="button"
              className="cl-foto-adicionar"
              disabled={lojaDestinoId === ""}
              onClick={() => arquivoRef.current?.click()}
            >
              <b aria-hidden="true">+</b>
              <span>Adicionar fotos</span>
            </button>
          </li>
        )}
      </ul>

      <input
        ref={arquivoRef}
        type="file"
        accept={FORMATOS_ACEITOS.join(",")}
        multiple
        hidden
        onChange={(e) => {
          const arquivos = Array.from(e.target.files ?? []);
          // Limpa o campo pra escolher o mesmo arquivo de novo funcionar.
          e.target.value = "";
          void adicionarArquivos(arquivos);
        }}
      />

      {fotos.length === 0 && enviando === 0 && (
        <p className="cl-dica cl-dica-alerta">{textoSemFoto}</p>
      )}

      {avisos.length > 0 && (
        <ul className="cl-fotos-avisos" role="alert">
          {avisos.map((aviso, i) => (
            <li key={i}>{aviso}</li>
          ))}
        </ul>
      )}

      {semLink ? null : linkAberto ? (
        <div className="cl-fotos-link">
          <input
            className="cl-entrada"
            placeholder="https://… (endereço direto da imagem)"
            aria-label="Link da imagem"
            value={linkTexto}
            autoFocus
            onChange={(e) => setLinkTexto(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                adicionarLink();
              }
            }}
          />
          <button type="button" className="cl-botao" onClick={adicionarLink}>
            Adicionar
          </button>
          <button
            type="button"
            className="cl-link"
            onClick={() => {
              setLinkAberto(false);
              setLinkTexto("");
            }}
          >
            Cancelar
          </button>
        </div>
      ) : (
        vagas > 0 && (
          <button type="button" className="cl-link cl-link-solto" onClick={() => setLinkAberto(true)}>
            Adicionar por link
          </button>
        )
      )}
    </div>
  );
}
