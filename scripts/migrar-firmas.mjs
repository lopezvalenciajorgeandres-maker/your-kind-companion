/**
 * Mueve las firmas de consentimiento que quedaron dentro de Postgres al
 * deposito privado `signatures`.
 *
 * Las citas firmadas antes de diciembre de 2026 guardan la firma como data URL
 * en appointments.signature_data_url. Medido en la base real son entre 10 y
 * 20 kB por firma, contra los 182 bytes que ocupa el resto de la cita: una fila
 * firmada pesa unas cien veces mas que una sin firmar. Mientras sigan ahi
 * viajan en cada `select *` de la agenda y se comen el medio giga de la base.
 *
 * Se puede ejecutar las veces que haga falta: solo toca las filas que todavia
 * tienen un `data:`, y si una firma falla sigue con las demas.
 *
 *   node scripts/migrar-firmas.mjs           (muestra que haria)
 *   node scripts/migrar-firmas.mjs --aplicar (lo hace)
 *
 * Necesita SUPABASE_URL y SUPABASE_SERVICE_ROLE_KEY, que ya estan en .env.local.
 */
import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";

const APLICAR = process.argv.includes("--aplicar");
const BUCKET = "signatures";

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

const { data: filas, error } = await sb
  .from("appointments")
  .select("id, business_id, signature_data_url, signed_at, signed_by_name")
  .like("signature_data_url", "data:%");
if (error) {
  console.error("No se pudo leer appointments:", error.message);
  process.exit(1);
}

let movidas = 0;
let fallos = 0;

for (const fila of filas ?? []) {
  const valor = fila.signature_data_url;
  const m = /^data:(image\/png);base64,(.+)$/s.exec(valor ?? "");
  if (!m) {
    // El panel de firma siempre exporta PNG. Cualquier otra cosa es algo que no
    // generamos nosotros, y prefiero dejarla quieta antes que convertirla a
    // ciegas: es parte de un consentimiento firmado.
    console.warn(`  ! ${fila.id}: la firma no es un PNG reconocible, se deja como esta`);
    fallos++;
    continue;
  }

  const bytes = Buffer.from(m[2], "base64");
  const ruta = `${fila.business_id}/${fila.id}/firma-${Date.now()}.png`;
  const quien = fila.signed_by_name ? ` (firmo ${fila.signed_by_name})` : "";
  console.log(`  ${APLICAR ? "subiendo" : "subiria"} ${(bytes.length / 1024).toFixed(1)} kB -> ${ruta}${quien}`);
  if (!APLICAR) continue;

  const subida = await sb.storage
    .from(BUCKET)
    .upload(ruta, bytes, { contentType: "image/png", upsert: false });
  if (subida.error) {
    console.error(`  ! ${fila.id}: ${subida.error.message}`);
    fallos++;
    continue;
  }

  const { error: errorUpdate } = await sb
    .from("appointments")
    .update({ signature_data_url: ruta })
    .eq("id", fila.id);
  if (errorUpdate) {
    // La firma ya esta arriba pero la fila sigue apuntando al data URL. No se
    // pierde nada: al volver a ejecutar el script se sube otra copia y esta vez
    // se intenta de nuevo. El archivo suelto se puede borrar a mano.
    console.error(`  ! ${fila.id}: firma subida pero la cita no se pudo actualizar: ${errorUpdate.message}`);
    fallos++;
    continue;
  }
  movidas++;
}

console.log("");
console.log(`firmas dentro de la base : ${(filas ?? []).length}`);
console.log(APLICAR ? `firmas movidas           : ${movidas}` : "modo prueba: no se ha movido nada (añade --aplicar)");
if (fallos) console.log(`fallos                   : ${fallos}`);
