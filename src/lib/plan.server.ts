/**
 * La puerta del plan, del lado del servidor.
 *
 * `hasFeature` y `limitReached` (en `plan.ts`) solo deciden lo que se pinta en
 * la pantalla. Eso corre en el navegador del cliente, y el navegador del cliente
 * no manda: cualquiera puede abrir la consola, importar la funcion del servidor
 * y llamarla sin pasar por la interfaz. Asi que el plan de verdad se comprueba
 * aqui dentro, leyendo `businesses.plan` con la llave de servicio.
 *
 * Regla: toda funcion del servidor que entregue algo exclusivo del plan PRO, o
 * que cree filas con tope por plan, empieza por un `requireFeature` o un
 * `requireRoomFor`. Si no lo hace, es gratis para quien sepa pedirla.
 *
 * Este archivo termina en `.server.ts`, asi que nunca llega al navegador. Desde
 * un `*.functions.ts` se carga con `await import("./plan.server")` dentro del
 * handler, igual que `clinical-photos.server` y `booking-guard.server`.
 */
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import {
  FALLBACK_LIMITS,
  FEATURE_LABELS,
  type FeatureKey,
  type PlanLimits,
  type PlanTier,
  hasFeature,
} from "./plan";

/** Error de plan, no de programa. La interfaz lo muestra tal cual al usuario. */
export class PlanError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PlanError";
  }
}

type CountableTable = "clients" | "services" | "professionals";

const LIMIT_BY_TABLE = {
  clients: "max_clients",
  services: "max_services",
  professionals: "max_professionals",
} as const;

/** [singular, plural], para que el mensaje no diga "hasta 1 profesionales". */
const NOUN_BY_TABLE: Record<CountableTable, [string, string]> = {
  clients: ["cliente", "clientes"],
  services: ["servicio", "servicios"],
  professionals: ["profesional", "profesionales"],
};

/**
 * Lee el plan del negocio y los limites de ese plan.
 *
 * Con la llave de servicio a proposito: el plan es el dato que decide si se
 * cobra o no, y leerlo con la sesion del cliente lo deja a merced de sus
 * politicas. Si la tabla `plan_limits` no tiene la fila del plan, se cae a los
 * valores de `FALLBACK_LIMITS`, que son los mismos que usa la interfaz.
 */
export async function loadPlanLimits(businessId: string): Promise<PlanLimits> {
  const { data: business, error } = await supabaseAdmin
    .from("businesses")
    .select("plan")
    .eq("id", businessId)
    .maybeSingle();
  if (error) throw new Error(error.message);

  const plan: PlanTier = business?.plan === "pro" ? "pro" : "free";

  const { data: row } = await supabaseAdmin
    .from("plan_limits")
    .select("*")
    .eq("plan", plan)
    .maybeSingle();

  if (!row) return FALLBACK_LIMITS[plan];

  return {
    plan,
    max_clients: row.max_clients,
    max_services: row.max_services,
    max_professionals: row.max_professionals,
    max_appointments_per_month: row.max_appointments_per_month,
    price_cents: row.price_cents,
    features: (row.features ?? {}) as PlanLimits["features"],
  };
}

/** Corta la llamada si el plan del negocio no incluye esta funcion. */
export async function requireFeature(businessId: string, key: FeatureKey): Promise<PlanLimits> {
  const limits = await loadPlanLimits(businessId);
  if (!hasFeature(limits, key)) {
    throw new PlanError(`${FEATURE_LABELS[key]} es del plan PRO. Mejora tu plan para usarlo.`);
  }
  return limits;
}

/**
 * Corta la llamada si el negocio ya llego al tope de filas de su plan.
 *
 * `adding` son las filas que esta llamada quiere crear: 1 al dar de alta a mano,
 * el total del archivo al importar. Sin ese parametro una importacion de 5.000
 * clientes se saltaba el tope de 200 del plan gratis de un solo golpe.
 */
export async function requireRoomFor(
  businessId: string,
  table: CountableTable,
  adding = 1,
): Promise<void> {
  const limits = await loadPlanLimits(businessId);
  const max = limits[LIMIT_BY_TABLE[table]];
  if (max == null) return;

  const { count, error } = await supabaseAdmin
    .from(table)
    .select("id", { count: "exact", head: true })
    .eq("business_id", businessId);
  if (error) throw new Error(error.message);

  const current = count ?? 0;
  if (current + adding > max) {
    const [one, many] = NOUN_BY_TABLE[table];
    const tope = `${max} ${max === 1 ? one : many}`;
    throw new PlanError(
      adding > 1
        ? `Tu plan ${limits.plan.toUpperCase()} llega hasta ${tope} y ya tienes ${current}. Estás intentando agregar ${adding} de una vez. Mejora a PRO para subirlos todos.`
        : `Tu plan ${limits.plan.toUpperCase()} llega hasta ${tope} y ya los tienes todos. Mejora a PRO para seguir agregando.`,
    );
  }
}
