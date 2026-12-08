// O Mercado Livre limita a 12 fotos por anúncio.
export const MAX_FOTOS = 12;

// Mesmas fotos, na mesma ordem (a ordem conta: a primeira é a capa).
export function mesmasFotos(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((url, i) => url === b[i]);
}
