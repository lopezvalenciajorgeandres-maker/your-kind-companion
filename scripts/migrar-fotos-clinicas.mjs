/**
 * Mueve las fotos clinicas que quedaron dentro de Postgres al deposito privado.
 *
 * Las fichas de valoracion antiguas guardan la foto como data URL en las
 * columnas photo_front / photo_side / photo_back. El codigo de la app sabe
 * leerlas asi, pero mientras sigan ahi son datos de salud en base64 dentro de
 * la base, que viajan en cada consulta y acaban en cualquier copia.
 *
 * Se puede ejecutar las veces que haga falta: solo toca las filas que todavia
 * tienen un `data:`, y si una foto falla sigue con las demas.
 *
 *   node scripts/migrar-fotos-clinicas.mjs           (muestra que haria)
 *   node scripts/migrar-fotos-clinicas.mjs --aplicar (lo hace)
 *
 * Necesita SUPABASE_URL y SUPABASE_SERVICE_ROLE_KEY, que ya estan en .env.local.
 */
import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";

const APLICAR = process.argv.includes("--aplicar");
const BUCKET = "clinical";
const EXTENSION = { "image/jpeg": "jpg", "image/jpg": "jpg", "image/png": "png", "image/webp": "webp" };

function cargarEnv(archivo) {
  try {
    for (const linea of readFileSync(archivo, "utf8").split(/\r?\n/)) {
      const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)$/.exec(linea);
      if (!m) continue;
      const valor = m[2].trim().replace(/^["']|["']$/g, "");
      if (!process.env[m[1]]) process.env[m[1]] = valor;
    }
  } catch {
    /* el archivo puede no existir: se usan las variables del entorno */
  }
}
cargarEnv(".env.local");
cargarEnv(".env");

const URL = process.env.SUPABASE_URL;
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!URL || !SERVICE_KEY) {
  console.error("Faltan SUPABASE_URL o SUPABASE_SERVICE_ROLE_KEY (mira .env.local).");
  process.exit(1);
}

const sb = createClient(URL, SERVICE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
  global: {
    fetch: (input, init) => {
      const h = new Headers(init?.headers);
      if (SERVICE_KEY.startsWith("sb_") && h.get("Authorization") === `Bearer ${SERVICE_KEY}`) h.delete("Authorization");
      h.set("apikey", SERVICE_KEY);
      return fetch(input, { ...init, headers: h });
    },
  },
});

const CAMPOS = [
  ["photo_front", "front"],
  ["photo_side", "side"],
  ["photo_back", "back"],
];

const { data: filas, error } = await sb
  .from("assessments")
  .select("id, business_id, photo_front, photo_side, photo_back");
if (error) {
  console.error("No se pudo leer assessments:", error.message);
  process.exit(1);
}

let pendientes = 0;
let movidas = 0;
let fallos = 0;

for (const fila of filas ?? []) {
  const cambios = {};

  for (const [campo, ranura] of CAMPOS) {
    const valor = fila[campo];
    if (typeof valor !== "string" || !valor.startsWith("data:")) continue;
    pendientes++;

    const m = /^data:([^;,]+);base64,(.+)$/s.exec(valor);
    if (!m) {
      console.warn(`  ! ${fila.id} ${campo}: no parece una imagen, se deja como esta`);
      fallos++;
      continue;
    }
    const mime = m[1].toLowerCase();
    const ext = EXTENSION[mime];
    if (!ext) {
      console.warn(`  ! ${fila.id} ${campo}: tipo ${mime} no admitido, se deja como esta`);
      fallos++;
      continue;
    }

    const bytes = Buffer.from(m[2], "base64");
    const ruta = `${fila.business_id}/${fila.id}/${ranura}-${Date.now()}.${ext}`;
    console.log(`  ${APLICAR ? "subiendo" : "subiria"} ${campo} (${(bytes.length / 1024).toFixed(0)} kB) -> ${ruta}`);
    if (!APLICAR) continue;

    const subida = await sb.storage
      .from(BUCKET)
      .upload(ruta, bytes, { contentType: mime === "image/jpg" ? "image/jpeg" : mime, upsert: false });
    if (subida.error) {
      console.error(`  ! ${fila.id} ${campo}: ${subida.error.message}`);
      fallos++;
      continue;
    }
    cambios[campo] = ruta;
    movidas++;
  }

  if (APLICAR && Object.keys(cambios).length > 0) {
    const { error: errorUpdate } = await sb.from("assessments").update(cambios).eq("id", fila.id);
    if (errorUpdate) {
      // La foto ya esta arriba pero la fila sigue apuntando al data URL. No se
      // pierde nada: al volver a ejecutar el script se sube otra copia y esta
      // vez se intenta de nuevo. El archivo suelto se puede borrar a mano.
      console.error(`  ! ${fila.id}: foto subida pero la ficha no se pudo actualizar: ${errorUpdate.message}`);
      fallos++;
    }
  }
}

console.log("");
console.log(`fichas revisadas : ${(filas ?? []).length}`);
console.log(`fotos en la base : ${pendientes}`);
console.log(APLICAR ? `fotos movidas    : ${movidas}` : "modo prueba: no se ha movido nada (añade --aplicar)");
if (fallos) console.log(`fallos           : ${fallos}`);
