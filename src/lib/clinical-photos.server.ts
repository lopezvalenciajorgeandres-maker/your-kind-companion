/**
 * Fotos clinicas: fuera de Postgres, dentro de un deposito privado.
 *
 * Antes cada foto vivia como data URL en una columna de texto de `assessments`.
 * Eso significaba base64 (un 33 % mas de peso), la foto entera viajando en cada
 * `select *` aunque solo se quisieran las medidas, metida en cualquier copia de
 * la base, y sin ninguna forma de caducarla ni de auditar quien la vio. Son
 * datos de salud de pacientes reales.
 *
 * Ahora la columna guarda una **ruta** dentro del deposito `clinical`, que es
 * privado: no se puede abrir con la URL a secas. Para enseñarla se firma un
 * enlace temporal, y solo despues de comprobar que quien lo pide pertenece al
 * negocio dueño de la ficha.
 *
 * Compatibilidad: las fichas viejas siguen teniendo un `data:` en la columna.
 * `signPhoto` las devuelve tal cual, asi que nada se rompe mientras quedan.
 *
 * Este archivo es *.server.ts: nunca llega al navegador.
 */
import { supabaseAdmin } from "@/integrations/supabase/client.server";

export const CLINICAL_BUCKET = "clinical";

/** Cuanto dura el enlace firmado que se le da al navegador. */
const SIGNED_URL_SECONDS = 60 * 60;

/** Tope por foto. El navegador ya las comprime antes de enviarlas. */
const MAX_BYTES = 5 * 1024 * 1024;

const EXTENSION_BY_MIME: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};

/** Una foto de las de antes, incrustada en la propia columna. */
export function isInlinePhoto(value: unknown): value is string {
  return typeof value === "string" && value.startsWith("data:");
}

/** Una foto ya guardada en el deposito: la columna tiene la ruta. */
export function isStoredPhoto(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && !value.startsWith("data:") && !value.startsWith("http");
}

/**
 * Sube una foto recien tomada y devuelve la ruta que se guarda en la columna.
 * El nombre lleva la hora para que reemplazar una foto nunca pise la anterior
 * ni se quede un enlace firmado viejo apuntando a la imagen nueva.
 */
export async function storePhoto(args: {
  businessId: string;
  assessmentId: string;
  slot: "front" | "side" | "back";
  dataUrl: string;
}): Promise<string> {
  const match = /^data:([^;,]+);base64,(.+)$/s.exec(args.dataUrl);
  if (!match) throw new Error("La foto no tiene un formato que podamos guardar.");

  const mime = match[1].toLowerCase();
  const extension = EXTENSION_BY_MIME[mime];
  if (!extension) throw new Error("Solo se aceptan fotos JPG, PNG o WebP.");

  const bytes = Buffer.from(match[2], "base64");
  if (bytes.length === 0) throw new Error("La foto llegó vacía.");
  if (bytes.length > MAX_BYTES) throw new Error("La foto pesa demasiado. Vuelve a tomarla.");

  const path = `${args.businessId}/${args.assessmentId}/${args.slot}-${Date.now()}.${extension}`;
  const { error } = await supabaseAdmin.storage
    .from(CLINICAL_BUCKET)
    .upload(path, bytes, { contentType: mime === "image/jpg" ? "image/jpeg" : mime, upsert: false });
  if (error) throw new Error(`No pudimos guardar la foto: ${error.message}`);
  return path;
}

/**
 * Convierte lo que hay en la columna en algo que el navegador pueda pintar.
 * Si falla la firma devuelve null en vez de reventar la ficha entera: es
 * preferible una ficha sin foto que una ficha que no abre.
 */
export async function signPhoto(value: string | null | undefined): Promise<string | null> {
  if (!value) return null;
  if (isInlinePhoto(value)) return value; // ficha antigua, aun sin migrar
  if (!isStoredPhoto(value)) return null;

  const { data, error } = await supabaseAdmin.storage
    .from(CLINICAL_BUCKET)
    .createSignedUrl(value, SIGNED_URL_SECONDS);
  if (error || !data?.signedUrl) {
    console.error("[fotos] no se pudo firmar", value, error);
    return null;
  }
  return data.signedUrl;
}

/** Firma las tres fotos de una ficha, dejando el resto de la fila intacto. */
export async function signAssessmentPhotos<T extends Record<string, unknown>>(row: T): Promise<T> {
  const [front, side, back] = await Promise.all([
    signPhoto(row.photo_front as string | null),
    signPhoto(row.photo_side as string | null),
    signPhoto(row.photo_back as string | null),
  ]);
  return { ...row, photo_front: front, photo_side: side, photo_back: back };
}

/** Borra del deposito las fotos indicadas. Las rutas vacias o antiguas se ignoran. */
export async function removePhotos(values: Array<string | null | undefined>): Promise<void> {
  const paths = values.filter(isStoredPhoto);
  if (paths.length === 0) return;
  const { error } = await supabaseAdmin.storage.from(CLINICAL_BUCKET).remove(paths);
  // Que no se borre el archivo no debe impedir borrar la ficha: se deja
  // constancia en el registro del servidor y se sigue.
  if (error) console.error("[fotos] no se pudieron borrar", paths, error);
}
