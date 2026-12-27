// Solo para scripts locales: "server-only" lo resuelve Next al compilar; fuera
// de Next no está instalado. Este hook lo reemplaza por un módulo vacío (tanto
// si se carga como ESM como si tsx lo pasa a CommonJS).
// Uso: npx tsx --import ./scripts/social/server-only-stub.mjs <script>
import Module, { register } from "node:module";

const STUB_ID = "\0server-only-stub";

register(
  "data:text/javascript," +
    encodeURIComponent(`
export async function resolve(specifier, context, next) {
  if (specifier === "server-only") return { shortCircuit: true, url: "data:text/javascript,export {};" };
  return next(specifier, context);
}
`),
);

const originalResolve = Module._resolveFilename;
Module._resolveFilename = function resolveFilename(request, ...rest) {
  if (request === "server-only") return STUB_ID;
  return originalResolve.call(this, request, ...rest);
};
const stub = new Module(STUB_ID);
stub.loaded = true;
stub.exports = {};
Module._cache[STUB_ID] = stub;
