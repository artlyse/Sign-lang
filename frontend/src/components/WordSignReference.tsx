/**
 * Muestra cómo se hace la seña de una palabra completa (HOLA, BUENOS DIAS...).
 *
 * Busca la imagen en /public/images/lsp/palabras/<NOMBRE>.<ext>, probando en
 * orden .gif (ideal para señas con movimiento), .png, .jpg y .webp.
 * <NOMBRE> es la palabra en mayúsculas, sin tildes y con "_" en lugar de
 * espacios: "CÓMO ESTAS" -> COMO_ESTAS.gif, "MAMÁ" -> MAMA.png. La Ñ se conserva
 * (COMPAÑERO.png).
 *
 * Si no hay imagen, indica qué archivo hay que subir.
 */
import { useEffect, useState } from "react";

const EXTENSIONS = ["gif", "png", "jpg", "webp"] as const;
const FOLDER = "/images/lsp/palabras";

/** Nombre de archivo (sin extensión) que corresponde a una palabra. */
export function wordSignFileName(word: string) {
  return word
    .toUpperCase()
    .replace(/Ñ/g, "\u0000")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/\u0000/g, "Ñ")
    .replace(/[^A-ZÑ0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

interface WordSignReferenceProps {
  word: string;
  size?: number;
}

export default function WordSignReference({ word, size = 180 }: WordSignReferenceProps) {
  const fileName = wordSignFileName(word);
  const display = word.replace(/_/g, " ").toUpperCase();
  // Índice de la extensión que se está probando; EXTENSIONS.length = ninguna existe.
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    setAttempt(0);
  }, [fileName]);

  const missing = attempt >= EXTENSIONS.length;

  return (
    <figure className="sign-reference">
      <div className="sign-reference-art" style={{ width: size, height: size }}>
        {!missing ? (
          <img
            key={`${fileName}.${EXTENSIONS[attempt]}`}
            src={`${FOLDER}/${encodeURIComponent(fileName)}.${EXTENSIONS[attempt]}`}
            alt={`Seña de ${display}`}
            onError={() => setAttempt((value) => value + 1)}
          />
        ) : (
          <span className="sign-reference-empty">{display}</span>
        )}
      </div>
      <figcaption>
        <strong>{display}</strong>
        <small>
          {!missing
            ? "Observa la seña completa y repítela frente a la cámara"
            : `Sin imagen aún: sube ${FOLDER.replace(/^\//, "public/")}/${fileName}.gif (o .png/.jpg/.webp)`}
        </small>
      </figcaption>
    </figure>
  );
}
