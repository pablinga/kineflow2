// Genera las piezas estáticas del feed (1080×1350) en public/social/posteos/
// con el mismo render que /social/<id>.jpg (renderPromoJpeg).
//
// Uso:
//   npx tsx --tsconfig scripts/social/tsconfig.json --import ./scripts/social/server-only-stub.mjs scripts/social/render-posts.mts [filtro]
// "filtro" (opcional) genera solo las piezas cuyo nombre lo contiene.
//
// Agregar una pieza con foto = una entrada en POSTS con foto(...). La foto va en
// src/assets/social/fotos/ con nombre "NN-slug.jpg" (4:5, tercio de arriba
// despejado para el titular).
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { normalizePromoFields } from "../../src/lib/content/promo-image.ts";
import { renderPromoJpeg } from "../../src/lib/content/promo-render.tsx";

type Post = { fields: Record<string, unknown>; name: string };

const OUT_DIR = path.join(process.cwd(), "public/social/posteos");

/** Foto a pantalla completa + titular (con resaltado opcional en verde) + subtítulo. */
function foto(name: string, file: string, title: string, subtitle: string, highlight = ""): Post {
  return { fields: { cta: "", foto: { file }, highlight, subtitle, title, visual: "foto" }, name };
}

/** Slide de pasos numerados sobre fondo de marca, con una captura (src/assets/social/capturas) en un celular. */
function pasos(
  name: string,
  eyebrow: string,
  items: Array<{ detail?: string; number: string; text: string }>,
  captura: string,
  note = "",
): Post {
  return { fields: { cta: "", eyebrow, pasos: { captura, items, note }, theme: "azul", visual: "pasos" }, name };
}

const POSTS: Post[] = [
  foto(
    "2027-01-05-firma-sin-papel",
    "01-firma-sin-papel.jpg",
    "La firma del paciente, sin papel.",
    "Firma con el dedo y la sesión queda como asistida.",
    "sin papel.",
  ),
  foto(
    "2027-01-07-quien-no-volvio",
    "02-quien-no-volvio.jpg",
    "¿Quién no volvió?",
    "Mirá los pacientes sin próximo turno y escribiles a tiempo.",
    "no volvió?",
  ),
  foto(
    "2027-01-12-qr-consultorio",
    "03-qr-consultorio.jpg",
    "Un QR en tu consultorio.",
    "Tus pacientes sacan turno desde su celular.",
    "QR",
  ),
  foto(
    "2027-01-14-estudios-ficha",
    "04-estudios-ficha.jpg",
    "Los estudios, en la ficha.",
    "Resonancias, radiografías y PDFs junto al paciente.",
    "en la ficha.",
  ),
  foto(
    "2027-01-19-recepcion-roles",
    "05-recepcion-roles.jpg",
    "Recepción da turnos. Sin ver la plata.",
    "Cada rol ve lo que le corresponde.",
    "Sin ver la plata.",
  ),
  // Precio: el de INDEPENDENT_PLAN_PRICE (src/lib/plans.ts) al 2026-12. Si cambia, regenerar.
  foto(
    "2027-01-21-precio",
    "06-precio.jpg",
    "Cuánto cuesta KineFlow.",
    "$20.000 por mes para kinesiólogos particulares.",
    "KineFlow.",
  ),
  foto(
    "2027-01-26-importar-excel-1",
    "07-importar-excel.jpg",
    "Pasá tus pacientes del Excel en 3 pasos.",
    "Deslizá →",
    "en 3 pasos.",
  ),
  // Capturas armadas con Playwright sobre el modal real de importación, con datos ficticios.
  pasos(
    "2027-01-26-importar-excel-2",
    "Importar pacientes",
    [
      { number: "1", text: "Subí tu Excel o CSV" },
      { number: "2", text: "KineFlow reconoce las columnas" },
    ],
    "importar-columnas.jpg",
  ),
  pasos(
    "2027-01-26-importar-excel-3",
    "Importar pacientes",
    [{ number: "3", text: "Revisá y listo" }],
    "importar-vista-previa.jpg",
    "Hasta 2.000 pacientes por archivo. Hace falta nombre, DNI y teléfono o email.",
  ),
  foto(
    "2027-01-28-febrero-ordenado",
    "08-febrero-ordenado.jpg",
    "Arrancá febrero ordenado.",
    "5 cosas para dejar listas antes del 1° (en el texto del post).",
    "febrero",
  ),
];

const filter = process.argv[2] ?? "";

await mkdir(OUT_DIR, { recursive: true });

for (const post of POSTS.filter((item) => item.name.includes(filter))) {
  const fields = normalizePromoFields(post.fields);
  if (!fields) throw new Error(`Pieza sin título: ${post.name}`);
  if (fields.visual !== post.fields.visual) throw new Error(`Visual inválido en ${post.name} (¿falta la foto?)`);

  const jpeg = await renderPromoJpeg(fields);
  const file = path.join(OUT_DIR, `${post.name}.jpg`);
  await writeFile(file, jpeg);
  console.log(`${path.relative(process.cwd(), file)}  ${(jpeg.length / 1024).toFixed(0)} KB`);
}
