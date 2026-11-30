/**
 * Destino de "volver a" después de iniciar sesión (`/login?redirect=...`).
 *
 * Solo se aceptan rutas internas relativas: empiezan con "/", pero no con
 * "//" ni "/\" (el navegador las toma como otra web), sin esquema
 * ("javascript:", "https:"), sin barras invertidas ni caracteres de control.
 * Cualquier otra cosa cae a `fallback` (por defecto /dashboard).
 */

export const DEFAULT_REDIRECT_PATH = "/dashboard";

const MAX_REDIRECT_LENGTH = 2048;
const BASE_ORIGIN = "https://kineflow.invalid";

export function getSafeRedirectPath(
  value: unknown,
  fallback: string = DEFAULT_REDIRECT_PATH,
): string {
  if (typeof value !== "string") {
    return fallback;
  }

  const path = value.trim();

  if (!path || path.length > MAX_REDIRECT_LENGTH) {
    return fallback;
  }

  if (!path.startsWith("/") || path.startsWith("//")) {
    return fallback;
  }

  // Barras invertidas: "/\evil.com" y variantes que el navegador normaliza a "//".
  if (path.includes("\\")) {
    return fallback;
  }

  // Caracteres de control (incluye tab y saltos de línea, que el parser de URL descarta).
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(path)) {
    return fallback;
  }

  // Doble chequeo: resuelta contra un origen fijo, tiene que quedar en ese origen.
  try {
    const resolved = new URL(path, BASE_ORIGIN);

    if (resolved.origin !== BASE_ORIGIN) {
      return fallback;
    }
  } catch {
    return fallback;
  }

  return path;
}
