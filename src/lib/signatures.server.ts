/**
 * Firmas de consentimiento: fuera de Postgres, dentro de un deposito privado.
 *
 * El panel de firma produce un PNG de canvas que llegaba a la columna de texto
 * `appointments.signature_data_url` como data URL. Medido en la base real eran
 * entre 10 y 20 kB por firma, contra los 182 bytes que ocupa el resto de la
 * cita: una fila con firma pesaba unas cien veces mas que una sin ella. Eso
 * significaba base64 (un 33 % mas de peso), la firma entera viajando en cada
 * `select *` de la agenda aunque nadie la mire, y el medio giga de la base
 * gratuita de Supabase consumido por imagenes.
 *
 * Ahora la columna guarda una **ruta** dentro del deposito `signatures`, que es
 * privado: no se puede abrir con la URL a secas.
 *
 * Compatibilidad: las citas viejas siguen teniendo un `data:` en la columna, y
 * los respaldos que generaron tambien. Todo lo de aqui acepta las dos formas,
 * asi que nada se rompe mientras queden.
 *
 * Este archivo es *.server.ts: nunca llega al navegador.
 */
import { supabaseAdmin } from "@/integrations/supabase/client.server";

export const SIGNATURE_BUCKET = "signatures";

/**
 * Una firma de canvas pesa entre 10 y 20 kB. El tope es holgado para no
 * rechazar una tablet con pantalla muy densa, pero cierra la puerta a que
 * alguien use el deposito de almacen.
 */
const MAX_BYTES = 1024 * 1024;

/** Una firma de las de antes, incrustada en la propia columna. */
export function isInlineSignature(value: unknown): value is string {
  return typeof value === "string" && value.startsWith("data:");
}

/** Una firma ya guardada en el deposito: la columna tiene la ruta. */
export function isStoredSignature(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    !value.startsWith("data:") &&
    !value.startsWith("http")
  );
}

/**
 * Sube una firma recien hecha y devuelve la ruta que se guarda en la columna.
 * El nombre lleva la hora para que volver a firmar una cita nunca pise el
 * archivo anterior: mientras el update no haya pasado, la firma vieja sigue
 * siendo la buena.
 */
export async function storeSignature(args: {
  businessId: string;
  appointmentId: string;
  dataUrl: string;
}): Promise<string> {
  const match = /^data:(image\/png);base64,(.+)$/s.exec(args.dataUrl);
  if (!match) throw new Error("La firma no tiene un formato que podamos guardar.");

  const bytes = Buffer.from(match[2], "base64");
  if (bytes.length === 0) throw new Error("La firma llegó vacía.");
  if (bytes.length > MAX_BYTES) throw new Error("La firma pesa demasiado. Vuelve a firmar.");

  const path = `${args.businessId}/${args.appointmentId}/firma-${Date.now()}.png`;
  const { error } = await supabaseAdmin.storage
    .from(SIGNATURE_BUCKET)
    .upload(path, bytes, { contentType: "image/png", upsert: false });
  if (error) throw new Error(`No pudimos guardar la firma: ${error.message}`);
  return path;
}

/**
 * Devuelve la firma como data URL, bajandola del deposito si hace falta.
 *
 * Es lo que necesita el respaldo: el archivo que descarga la clinica es su
 * copia legal de los consentimientos, asi que tiene que llevar la imagen
 * dentro, no una ruta que solo sirve con nuestras llaves.
 *
 * Si una firma no se puede bajar devuelve null en vez de reventar: es
 * preferible un respaldo al que le falta una firma que ningun respaldo.
 */
export async function inlineSignature(value: string | null | undefined): Promise<string | null> {
  if (!value) return null;
  if (isInlineSignature(value)) return value; // cita antigua, aun sin migrar
  if (!isStoredSignature(value)) return null;

  const { data, error } = await supabaseAdmin.storage.from(SIGNATURE_BUCKET).download(value);
  if (error || !data) {
    console.error("[firmas] no se pudo bajar", value, error);
    return null;
  }
  const bytes = Buffer.from(await data.arrayBuffer());
  return `data:image/png;base64,${bytes.toString("base64")}`;
}

/**
 * Las firmas de varias citas a la vez, para el respaldo. Va de veinte en veinte
 * para no abrir mil descargas de golpe en un negocio con años de historial.
 */
export async function inlineSignatures(
  rows: Array<{ id: string; signature_data_url?: string | null }>,
): Promise<Map<string, string>> {
  const pending = rows.filter((row) => Boolean(row.signature_data_url));
  const out = new Map<string, string>();
  for (let i = 0; i < pending.length; i += 20) {
    const batch = pending.slice(i, i + 20);
    const results = await Promise.all(batch.map((row) => inlineSignature(row.signature_data_url)));
    batch.forEach((row, index) => {
      const value = results[index];
      if (value) out.set(row.id, value);
    });
  }
  return out;
}

/** Borra del deposito las firmas indicadas. Las rutas vacias o antiguas se ignoran. */
export async function removeSignatures(values: Array<string | null | undefined>): Promise<void> {
  const paths = values.filter(isStoredSignature);
  if (paths.length === 0) return;
  const { error } = await supabaseAdmin.storage.from(SIGNATURE_BUCKET).remove(paths);
  // Que no se borre el archivo no debe impedir seguir: se deja constancia en el
  // registro del servidor y la fila ya no lo apunta.
  if (error) console.error("[firmas] no se pudieron borrar", paths, error);
}

/**
 * Mueve al deposito las firmas que hayan quedado dentro de la base para un
 * negocio. Se usa despues de importar un respaldo (el archivo trae la imagen
 * incrustada, asi que entra a la columna y hay que sacarla) y se puede repetir
 * cuantas veces haga falta: solo toca lo que todavia empieza por `data:`.
 */
export async function migrateInlineSignatures(businessId: string): Promise<number> {
  const { data: rows, error } = await supabaseAdmin
    .from("appointments")
    .select("id, signature_data_url")
    .eq("business_id", businessId)
    .like("signature_data_url", "data:%");
  if (error) {
    console.error("[firmas] no se pudieron leer las citas por migrar", error);
    return 0;
  }

  let moved = 0;
  for (const row of rows ?? []) {
    if (!isInlineSignature(row.signature_data_url)) continue;
    try {
      const path = await storeSignature({
        businessId,
        appointmentId: row.id,
        dataUrl: row.signature_data_url,
      });
      const { error: updateError } = await supabaseAdmin
        .from("appointments")
        .update({ signature_data_url: path })
        .eq("id", row.id)
        .eq("business_id", businessId);
      // Si el update falla el archivo queda suelto, pero la columna sigue
      // teniendo la firma buena: al repetir se sube otra copia y se reintenta.
      if (updateError) throw new Error(updateError.message);
      moved++;
    } catch (cause) {
      console.error("[firmas] no se pudo migrar la de la cita", row.id, cause);
    }
  }
  return moved;
}
