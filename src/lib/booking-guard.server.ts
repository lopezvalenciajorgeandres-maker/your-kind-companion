/**
 * Freno para la pagina de reservas publica.
 *
 * `createPublicBooking` no pide contraseña: cualquiera en internet puede
 * llamarla. Sin freno, un script crea mil citas en un minuto, llena la agenda
 * del dia y deja el negocio sin poder atender a nadie.
 *
 * El contador NO puede vivir en memoria: Vercel atiende cada peticion en una
 * instancia distinta y las apaga cuando quiere, asi que un contador local se
 * reinicia solo y no frena nada. Vive en la tabla `booking_attempts`, que todas
 * las instancias comparten.
 *
 * De la clienta no se guarda ni el telefono ni la IP, solo un HMAC-SHA256 de
 * cada uno: sirve para contar, no para identificar a nadie, y se borra a las
 * 48 horas.
 *
 * Este archivo es *.server.ts: nunca llega al navegador, asi que puede importar
 * supabaseAdmin y node:crypto arriba.
 */
import { createHmac } from "node:crypto";
import { getRequest } from "@tanstack/react-start/server";
import { supabaseAdmin } from "@/integrations/supabase/client.server";

/** Cuanto se permite antes de cortar. */
export const BOOKING_LIMITS = {
  /** Reservas con el mismo telefono en 24 h. */
  phonePerDay: 3,
  /** Intentos desde la misma conexion en 1 h. */
  ipPerHour: 8,
  /** Reservas de un mismo negocio en 10 min (freno contra rafagas). */
  businessPer10Min: 25,
};

function hashSecret(): string {
  // La clave de servicio ya es un secreto que solo existe en el servidor, asi
  // que sirve de sal sin tener que configurar nada mas. Si algun dia se rota,
  // los contadores en curso se reinician: es inofensivo.
  return process.env.BOOKING_HASH_SALT || process.env.SUPABASE_SERVICE_ROLE_KEY || "eleva-system";
}

/** Huella corta y estable de un dato, para contar sin guardarlo. */
export function fingerprint(kind: "ip" | "phone", value: string): string {
  const normalized = kind === "phone" ? value.replace(/\D/g, "") : value.trim();
  return createHmac("sha256", hashSecret()).update(`${kind}:${normalized}`).digest("hex").slice(0, 32);
}

/**
 * IP de quien reserva, segun las cabeceras que pone la propia plataforma.
 * `x-vercel-forwarded-for` y `x-real-ip` las escribe Vercel y no se pueden
 * falsear desde el navegador; `x-forwarded-for` es el ultimo recurso y de ahi
 * se toma solo el primer salto.
 */
export function clientIp(request: Request | null | undefined): string | null {
  const h = request?.headers;
  if (!h) return null;
  const direct = h.get("x-vercel-forwarded-for") || h.get("x-real-ip");
  if (direct) return direct.trim();
  const chain = h.get("x-forwarded-for");
  if (chain) return chain.split(",")[0]?.trim() || null;
  return null;
}

/** Error que la pagina de reservas muestra tal cual a la clienta. */
export class BookingRateLimitError extends Error {}

const MIN = 60_000;

/**
 * Comprueba que esta reserva cabe dentro de los limites y la apunta.
 * Lanza BookingRateLimitError con un mensaje para la clienta si no cabe.
 */
export async function assertBookingAllowed(params: {
  businessId: string;
  phone: string;
}): Promise<void> {
  let request: Request | null = null;
  try {
    request = getRequest();
  } catch {
    // Fuera de una peticion (por ejemplo en una prueba) no hay IP que mirar.
  }
  const ip = clientIp(request);
  const ipHash = ip ? fingerprint("ip", ip) : null;
  const phoneHash = fingerprint("phone", params.phone);
  const now = Date.now();

  const since = (ms: number) => new Date(now - ms).toISOString();

  const [byPhone, byIp, byBusiness] = await Promise.all([
    supabaseAdmin
      .from("booking_attempts")
      .select("id", { count: "exact", head: true })
      .eq("phone_hash", phoneHash)
      .gte("created_at", since(24 * 60 * MIN)),
    ipHash
      ? supabaseAdmin
          .from("booking_attempts")
          .select("id", { count: "exact", head: true })
          .eq("ip_hash", ipHash)
          .gte("created_at", since(60 * MIN))
      : Promise.resolve({ count: 0, error: null }),
    supabaseAdmin
      .from("booking_attempts")
      .select("id", { count: "exact", head: true })
      .eq("business_id", params.businessId)
      .gte("created_at", since(10 * MIN)),
  ]);

  // Si el contador falla no se bloquea la reserva de una clienta de verdad:
  // se deja pasar y se anota en el registro del servidor.
  if (byPhone.error || byIp.error || byBusiness.error) {
    console.error("[reservas] no se pudo comprobar el limite:", byPhone.error ?? byIp.error ?? byBusiness.error);
  } else {
    if ((byPhone.count ?? 0) >= BOOKING_LIMITS.phonePerDay) {
      throw new BookingRateLimitError(
        "Ya tienes varias reservas pendientes con este teléfono. Llámanos y te atendemos directamente.",
      );
    }
    if ((byIp.count ?? 0) >= BOOKING_LIMITS.ipPerHour) {
      throw new BookingRateLimitError("Has hecho demasiados intentos. Espera unos minutos e inténtalo de nuevo.");
    }
    if ((byBusiness.count ?? 0) >= BOOKING_LIMITS.businessPer10Min) {
      throw new BookingRateLimitError(
        "Estamos recibiendo muchas reservas en este momento. Inténtalo en unos minutos, por favor.",
      );
    }
  }

  await supabaseAdmin
    .from("booking_attempts")
    .insert({ business_id: params.businessId, ip_hash: ipHash, phone_hash: phoneHash });

  // Purga perezosa: la tabla solo necesita las ultimas 24 h, y hacerlo en una
  // de cada diez llamadas evita un borrado en cada reserva.
  if (Math.random() < 0.1) {
    await supabaseAdmin.from("booking_attempts").delete().lt("created_at", since(48 * 60 * MIN));
  }
}
