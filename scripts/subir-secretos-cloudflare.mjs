/**
 * Carga en Cloudflare Workers las variables que necesita el servidor.
 *
 * Las lee de .env / .env.local y se las pasa a `wrangler secret put` por la
 * entrada estandar, asi que **ningun valor se imprime en pantalla, ni queda en
 * el historial del terminal, ni hay que copiarlo y pegarlo a mano**.
 *
 *   node scripts/subir-secretos-cloudflare.mjs           (muestra que haria)
 *   node scripts/subir-secretos-cloudflare.mjs --aplicar (lo hace)
 *
 * Antes hay que haber hecho `npx wrangler login` una vez, y haber desplegado al
 * menos una vez para que el worker exista (si no, wrangler no sabe a quien
 * ponerle el secreto).
 *
 * Por que secretos y no variables normales: SUPABASE_URL y la llave
 * publicable no son secretas (la segunda viaja al navegador), pero el
 * wrangler.json lo regenera nitro en cada compilacion, asi que no hay donde
 * escribirlas de forma permanente. Como secretos sobreviven a los builds.
 */
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";

const APLICAR = process.argv.includes("--aplicar");

/** Nombre -> si la app se cae sin ella. */
const VARIABLES = [
  ["SUPABASE_URL", true],
  ["SUPABASE_PUBLISHABLE_KEY", true],
  ["SUPABASE_SERVICE_ROLE_KEY", true],
  // Opcional: sin ella se usa la llave de servicio como sal del limitador de
  // reservas, que es lo que hace hoy en Vercel.
  ["BOOKING_HASH_SALT", false],
  // Solo si algun dia se usan los cron de Lovable.
  ["LOVABLE_CRON_SECRET", false],
];

const valores = {};
for (const archivo of [".env", ".env.local"]) {
  try {
    for (const linea of readFileSync(archivo, "utf8").split(/\r?\n/)) {
      const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)$/.exec(linea);
      if (!m) continue;
      // .env.local va despues y pisa a .env, igual que en Vite.
      valores[m[1]] = m[2].trim().replace(/^["']|["']$/g, "");
    }
  } catch {
    /* puede no existir */
  }
}

let subidas = 0;
let faltan = 0;

for (const [nombre, obligatoria] of VARIABLES) {
  const valor = valores[nombre];
  if (!valor) {
    if (obligatoria) {
      console.error(`  ! ${nombre}: NO esta en .env ni en .env.local, y hace falta`);
      faltan++;
    } else {
      console.log(`  - ${nombre}: no esta, se omite (es opcional)`);
    }
    continue;
  }

  // Lo unico que se enseña es cuantos caracteres tiene, para poder comprobar a
  // ojo que no se colo una linea vacia o cortada.
  console.log(`  ${APLICAR ? "subiendo" : "subiria"} ${nombre} (${valor.length} caracteres)`);
  if (!APLICAR) continue;

  const r = spawnSync("npx", ["wrangler", "secret", "put", nombre], {
    input: valor,
    stdio: ["pipe", "inherit", "inherit"],
    shell: true,
  });
  if (r.status !== 0) {
    console.error(`  ! ${nombre}: wrangler devolvio ${r.status}`);
    faltan++;
    continue;
  }
  subidas++;
}

console.log("");
if (faltan) {
  console.log(`faltan o fallaron: ${faltan}`);
  process.exit(1);
}
console.log(APLICAR ? `subidas: ${subidas}` : "modo prueba: no se ha subido nada (añade --aplicar)");
