import { createServerFn } from "@tanstack/react-start";
import { createClient } from "@supabase/supabase-js";
import { z } from "zod";
import type { Database } from "@/integrations/supabase/types";
import { DEFAULT_TIMEZONE, safeTimezone, timeToMinutes, todayIn, utcToZoned, weekdayOf, zonedToUtc } from "./timezone";

type Tables = Database["public"]["Tables"];
export type PublicBusiness = Pick<
  Tables["businesses"]["Row"],
  | "id" | "slug" | "name" | "description" | "logo_url" | "address" | "city"
  | "country" | "phone" | "whatsapp" | "instagram" | "website" | "currency" | "booking_enabled" | "timezone"
>;
export type PublicService = Pick<
  Tables["services"]["Row"],
  "id" | "name" | "description" | "category" | "duration_min" | "price_cents" | "color"
>;
export type PublicProfessional = Pick<
  Tables["professionals"]["Row"],
  "id" | "full_name" | "specialty" | "photo_url"
>;
export type PublicBusinessPayload = {
  business: PublicBusiness;
  services: PublicService[];
  professionals: PublicProfessional[];
  hours: Tables["business_hours"]["Row"][];
};

/** Minutos que tienen que faltar como minimo para poder reservar una hora. */
const MIN_LEAD_MINUTES = 30;
/** Hasta cuantos dias por delante se puede reservar. */
const MAX_DAYS_AHEAD = 90;
/** Separacion entre las horas que se ofrecen. */
const SLOT_STEP_MINUTES = 15;

function publicClient() {
  const key = process.env.SUPABASE_PUBLISHABLE_KEY!;
  return createClient<Database>(process.env.SUPABASE_URL!, key, {
    auth: { storage: undefined, persistSession: false, autoRefreshToken: false },
    global: {
      fetch: (input, init) => {
        const h = new Headers(init?.headers);
        if (key.startsWith("sb_") && h.get("Authorization") === `Bearer ${key}`) h.delete("Authorization");
        h.set("apikey", key);
        return fetch(input, { ...init, headers: h });
      },
    },
  });
}

export const getPublicBusiness = createServerFn({ method: "GET" })
  .inputValidator((i: unknown) => z.object({ slug: z.string().trim().min(1).max(60) }).parse(i))
  .handler(async ({ data }): Promise<PublicBusinessPayload | null> => {
    const supabase = publicClient();
    const { data: business } = await supabase
      .from("businesses")
      .select("id, slug, name, description, logo_url, address, city, country, phone, whatsapp, instagram, website, currency, booking_enabled, timezone")
      .eq("slug", data.slug)
      .eq("booking_enabled", true)
      .maybeSingle();
    if (!business) return null;

    const [services, professionals, hours] = await Promise.all([
      supabase
        .from("services")
        .select("id, name, description, category, duration_min, price_cents, color")
        .eq("business_id", business.id)
        .eq("active", true)
        .order("name"),
      supabase
        .from("professionals")
        .select("id, full_name, specialty, photo_url")
        .eq("business_id", business.id)
        .eq("active", true)
        .order("full_name"),
      supabase.from("business_hours").select("*").eq("business_id", business.id).is("professional_id", null).order("weekday"),
    ]);

    return {
      business: { ...business, timezone: safeTimezone(business.timezone) } as PublicBusiness,
      services: (services.data ?? []) as PublicService[],
      professionals: (professionals.data ?? []) as PublicProfessional[],
      hours: (hours.data ?? []) as Tables["business_hours"]["Row"][],
    };
  });

type SlotInput = {
  date: string;
  timezone: string;
  durationMin: number;
  professionalId: string | null;
  hours: Array<Pick<Tables["business_hours"]["Row"], "weekday" | "open_time" | "close_time" | "break_start" | "break_end" | "closed">>;
  appointments: Array<Pick<Tables["appointments"]["Row"], "starts_at" | "ends_at" | "professional_id" | "status">>;
  blocks: Array<Pick<Tables["blocked_dates"]["Row"], "starts_at" | "ends_at" | "professional_id">>;
  now: Date;
};

/**
 * Horas libres de un dia, calculadas **en la zona del negocio**.
 *
 * Es la unica fuente de verdad: la pagina publica la usa para pintar los
 * botones y `createPublicBooking` la vuelve a ejecutar antes de guardar. Asi es
 * imposible que una reserva entre por una hora que la pagina no ofrecia, ni
 * saltandose el navegador.
 */
function computeSlots(input: SlotInput): string[] {
  const tz = safeTimezone(input.timezone);
  const h = input.hours.find((x) => x.weekday === weekdayOf(input.date));
  if (!h || h.closed) return [];

  const open = timeToMinutes(h.open_time);
  const close = timeToMinutes(h.close_time);
  if (open === null || close === null || close <= open) return [];
  const breakStart = timeToMinutes(h.break_start);
  const breakEnd = timeToMinutes(h.break_end);

  const busy: Array<readonly [number, number]> = input.appointments
    .filter((a) => a.status !== "cancelled")
    .filter((a) => !input.professionalId || a.professional_id === input.professionalId || a.professional_id === null)
    .map((a) => [new Date(a.starts_at).getTime(), new Date(a.ends_at).getTime()] as const)
    .concat(
      input.blocks
        .filter((b) => !input.professionalId || !b.professional_id || b.professional_id === input.professionalId)
        .map((b) => [new Date(b.starts_at).getTime(), new Date(b.ends_at).getTime()] as const),
    );

  const earliest = input.now.getTime() + MIN_LEAD_MINUTES * 60_000;
  const slots: string[] = [];
  for (let m = open; m + input.durationMin <= close; m += SLOT_STEP_MINUTES) {
    if (breakStart !== null && breakEnd !== null && m < breakEnd && m + input.durationMin > breakStart) continue;
    const start = zonedToUtc(input.date, m, tz);
    const end = new Date(start.getTime() + input.durationMin * 60_000);
    if (start.getTime() < earliest) continue;
    if (busy.some(([s, e]) => start.getTime() < e && end.getTime() > s)) continue;
    slots.push(start.toISOString());
  }
  return slots;
}

/** Trae de la base todo lo que hace falta para calcular las horas libres de un dia. */
async function loadSlotContext(args: {
  businessId: string;
  serviceId: string;
  professionalId: string | null;
  date: string;
}) {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

  const { data: business } = await supabaseAdmin
    .from("businesses")
    .select("id, name, address, phone, whatsapp, booking_enabled, timezone")
    .eq("id", args.businessId)
    .maybeSingle();
  if (!business || !business.booking_enabled) return null;

  const tz = safeTimezone(business.timezone);
  // La ventana es el dia **del negocio**, no el dia UTC. En Colombia el dia
  // laboral acaba a las 23:00 UTC, pero en Madrid empieza antes de medianoche
  // UTC: con la ventana UTC se perdian citas y se ofrecian horas ya ocupadas.
  const dayStart = zonedToUtc(args.date, 0, tz);
  const dayEnd = zonedToUtc(args.date, 24 * 60, tz);
  // Se mira medio dia antes para no perder una cita larga que empezo ayer.
  const windowStart = new Date(dayStart.getTime() - 12 * 60 * 60_000).toISOString();
  const windowEnd = dayEnd.toISOString();

  const [{ data: service }, { data: hours }, { data: appts }, { data: blocks }] = await Promise.all([
    supabaseAdmin
      .from("services")
      .select("id, name, duration_min, price_cents")
      .eq("id", args.serviceId)
      .eq("business_id", args.businessId)
      .eq("active", true)
      .maybeSingle(),
    supabaseAdmin.from("business_hours").select("*").eq("business_id", args.businessId).is("professional_id", null),
    supabaseAdmin
      .from("appointments")
      .select("starts_at, ends_at, professional_id, status")
      .eq("business_id", args.businessId)
      .gte("starts_at", windowStart)
      .lte("starts_at", windowEnd),
    supabaseAdmin
      .from("blocked_dates")
      .select("starts_at, ends_at, professional_id")
      .eq("business_id", args.businessId)
      .gte("ends_at", windowStart)
      .lte("starts_at", windowEnd),
  ]);
  if (!service) return null;

  // El profesional tiene que ser de este negocio y estar activo.
  if (args.professionalId) {
    const { data: pro } = await supabaseAdmin
      .from("professionals")
      .select("id")
      .eq("id", args.professionalId)
      .eq("business_id", args.businessId)
      .eq("active", true)
      .maybeSingle();
    if (!pro) return null;
  }

  return {
    business,
    timezone: tz,
    service,
    slots: computeSlots({
      date: args.date,
      timezone: tz,
      durationMin: service.duration_min ?? 60,
      professionalId: args.professionalId,
      hours: hours ?? [],
      appointments: appts ?? [],
      blocks: blocks ?? [],
      now: new Date(),
    }),
  };
}

const dateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Fecha no válida");

export const getAvailability = createServerFn({ method: "POST" })
  .inputValidator((i: unknown) =>
    z
      .object({
        business_id: z.string().uuid(),
        professional_id: z.string().uuid().nullable().optional(),
        service_id: z.string().uuid(),
        date: dateSchema,
      })
      .parse(i),
  )
  .handler(async ({ data }) => {
    const ctx = await loadSlotContext({
      businessId: data.business_id,
      serviceId: data.service_id,
      professionalId: data.professional_id ?? null,
      date: data.date,
    });
    if (!ctx) return [];
    // Ni en el pasado ni a tres años vista.
    const today = todayIn(ctx.timezone);
    if (data.date < today) return [];
    const limit = new Date(Date.now() + MAX_DAYS_AHEAD * 24 * 60 * 60_000).toISOString().slice(0, 10);
    if (data.date > limit) return [];
    return ctx.slots;
  });

/** "José  Pérez " y "jose perez" son la misma persona. */
function normalizeName(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

export const createPublicBooking = createServerFn({ method: "POST" })
  .inputValidator((i: unknown) =>
    z
      .object({
        business_id: z.string().uuid(),
        service_id: z.string().uuid(),
        professional_id: z.string().uuid().nullable().optional(),
        starts_at: z.string().min(10),
        full_name: z.string().trim().min(1).max(120),
        phone: z.string().trim().min(4).max(40),
        whatsapp: z.string().trim().max(40).optional().nullable(),
        email: z.string().trim().email().max(200).optional().or(z.literal("")).nullable(),
        notes: z.string().trim().max(500).optional().nullable(),
      })
      .parse(i),
  )
  .handler(async ({ data }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { assertBookingAllowed, BookingRateLimitError } = await import("./booking-guard.server");

    const startsAt = new Date(data.starts_at);
    if (Number.isNaN(startsAt.getTime())) throw new Error("La hora elegida no es válida.");

    // Freno antes de tocar nada: los intentos fallidos tambien cuentan.
    try {
      await assertBookingAllowed({ businessId: data.business_id, phone: data.phone });
    } catch (e) {
      if (e instanceof BookingRateLimitError) throw new Error(e.message);
      throw e;
    }

    // La hora pedida se traduce al dia del negocio y se recalculan las horas
    // libres de ese dia. Si la hora no esta en la lista, se rechaza: eso cubre
    // de una vez el horario de atencion, el descanso, los dias bloqueados, las
    // fechas pasadas y los choques con otra cita, tambien cuando no se eligio
    // profesional (antes esa comprobacion era codigo muerto).
    const { data: tzRow } = await supabaseAdmin
      .from("businesses")
      .select("timezone")
      .eq("id", data.business_id)
      .maybeSingle();
    const businessDay = utcToZoned(startsAt, safeTimezone(tzRow?.timezone ?? DEFAULT_TIMEZONE)).date;

    const ctx = await loadSlotContext({
      businessId: data.business_id,
      serviceId: data.service_id,
      professionalId: data.professional_id ?? null,
      date: businessDay,
    });
    if (!ctx) throw new Error("Este negocio no acepta reservas online en este momento.");

    const maxDay = new Date(Date.now() + MAX_DAYS_AHEAD * 24 * 60 * 60_000).toISOString().slice(0, 10);
    if (businessDay < todayIn(ctx.timezone) || businessDay > maxDay) {
      throw new Error("Esa fecha no está disponible. Elige otro día, por favor.");
    }

    const wanted = startsAt.getTime();
    if (!ctx.slots.some((s) => new Date(s).getTime() === wanted)) {
      throw new Error("Ese horario ya no está disponible. Elige otra hora, por favor.");
    }

    const service = ctx.service;
    const endsAt = new Date(startsAt.getTime() + (service.duration_min ?? 60) * 60_000);

    // Antes bastaba acertar un telefono para que la reserva se enganchara a la
    // ficha de otra paciente, con su historia clinica dentro. Ahora tienen que
    // coincidir telefono **y** nombre; si no, se abre una ficha nueva y el
    // negocio decide si las junta.
    let clientId: string;
    const { data: candidates } = await supabaseAdmin
      .from("clients")
      .select("id, full_name, last_name")
      .eq("business_id", data.business_id)
      .eq("phone", data.phone)
      .limit(10);

    const typed = normalizeName(data.full_name);
    const match = (candidates ?? []).find((c) => {
      const full = normalizeName(c.full_name ?? "");
      const withLast = normalizeName(`${c.full_name ?? ""} ${c.last_name ?? ""}`);
      return full === typed || withLast === typed;
    });

    if (match) {
      clientId = match.id;
    } else {
      const { data: created, error } = await supabaseAdmin
        .from("clients")
        .insert({
          business_id: data.business_id,
          full_name: data.full_name,
          phone: data.phone,
          whatsapp: data.whatsapp,
          email: data.email || null,
          source: "Página web",
        })
        .select("id")
        .single();
      if (error) throw new Error(error.message);
      clientId = created.id;
    }

    const { error: apptError } = await supabaseAdmin.from("appointments").insert({
      business_id: data.business_id,
      client_id: clientId,
      service_id: service.id,
      professional_id: data.professional_id ?? null,
      starts_at: startsAt.toISOString(),
      ends_at: endsAt.toISOString(),
      price_cents: service.price_cents,
      status: "pending",
      origin: "reserva_online",
      notes: data.notes ?? null,
    });
    if (apptError) throw new Error(apptError.message);

    await supabaseAdmin.from("notifications").insert({
      business_id: data.business_id,
      kind: "nueva_reserva",
      title: "Nueva reserva online",
      body: `${data.full_name} reservó ${service.name}`,
    });

    return {
      ok: true,
      business: { name: ctx.business.name, address: ctx.business.address },
      service: service.name,
      starts_at: startsAt.toISOString(),
      timezone: ctx.timezone,
    };
  });
