import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { requireBusinessId } from "./tenant";

export type AssessmentStage = "inicial" | "final";
export type AssessmentCategory = "corporal" | "laser" | "facial" | "postquirurgico";

/** Medidas corporales en centímetros, comunes a todas las especialidades. */
export const MEASURE_FIELDS = [
  "neck_cm",
  "bust_cm",
  "chest_cm",
  "waist_cm",
  "upper_abdomen_cm",
  "lower_abdomen_cm",
  "hip_cm",
  "gluteus_cm",
  "thigh_left_cm",
  "thigh_right_cm",
  "calf_left_cm",
  "calf_right_cm",
  "arm_left_cm",
  "arm_right_cm",
  "back_cm",
] as const;

export type MeasureField = (typeof MEASURE_FIELDS)[number];

export type Assessment = {
  id: string;
  client_id: string;
  treatment_id: string | null;
  appointment_id: string | null;
  stage: AssessmentStage;
  category: AssessmentCategory;
  recorded_at: string;
  weight_kg: number | null;
  height_cm: number | null;
  age_years: number | null;
  sex: "F" | "M" | null;
  body_fat_pct: number | null;
  muscle_mass_pct: number | null;
  blood_pressure: string | null;
  details: Record<string, string>;
  notes: string | null;
  photo_front: string | null;
  photo_side: string | null;
  photo_back: string | null;
  report_client: string | null;
  report_staff: string | null;
  report_at: string | null;
} & Record<MeasureField, number | null>;

// Las fotos se comprimen en el navegador antes de enviarse; el tope evita
// que una imagen sin procesar bloquee la petición.
//
// El valor que llega puede ser de tres clases y el servidor las distingue:
// un `data:` es una foto nueva que hay que subir al depósito; `null` es
// "quítala"; y cualquier otra cosa —normalmente el enlace firmado que le
// dimos al navegador hace un rato— significa "déjala como está". Por eso aquí
// ya no se exige el prefijo `data:`: eso se comprueba al subirla.
const photo = z.string().max(3_000_000).nullable().optional();
const measure = z.number().min(0).max(999).nullable().optional();

const saveSchema = z.object({
  id: z.string().uuid().optional(),
  client_id: z.string().uuid(),
  treatment_id: z.string().uuid().nullable().optional(),
  appointment_id: z.string().uuid().nullable().optional(),
  stage: z.enum(["inicial", "final"]),
  category: z.enum(["corporal", "laser", "facial", "postquirurgico"]),
  weight_kg: z.number().min(0).max(500).nullable().optional(),
  height_cm: z.number().min(0).max(260).nullable().optional(),
  age_years: z.number().int().min(0).max(120).nullable().optional(),
  sex: z.enum(["F", "M"]).nullable().optional(),
  body_fat_pct: z.number().min(0).max(100).nullable().optional(),
  muscle_mass_pct: z.number().min(0).max(100).nullable().optional(),
  blood_pressure: z.string().trim().max(20).nullable().optional(),
  ...Object.fromEntries(MEASURE_FIELDS.map((f) => [f, measure])),
  details: z.record(z.string(), z.string().max(400)).default({}),
  notes: z.string().trim().max(2000).nullable().optional(),
  photo_front: photo,
  photo_side: photo,
  photo_back: photo,
});

/** Fichas de valoración de un tratamiento (inicial y final). */
export const listAssessments = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) =>
    z
      .object({
        treatment_id: z.string().uuid().nullable().optional(),
        client_id: z.string().uuid().nullable().optional(),
      })
      .parse(i),
  )
  .handler(async ({ data, context }): Promise<Assessment[]> => {
    const businessId = await requireBusinessId(context.supabase, context.userId);
    let query = context.supabase
      .from("assessments")
      .select("*")
      .eq("business_id", businessId)
      .order("recorded_at", { ascending: true });

    if (data.treatment_id) query = query.eq("treatment_id", data.treatment_id);
    else if (data.client_id) query = query.eq("client_id", data.client_id);
    else return [];

    const { data: rows, error } = await query;
    if (error) throw new Error(error.message);

    // La columna guarda la ruta dentro del depósito privado, que no se puede
    // abrir sin firma. Se cambia por un enlace temporal justo aquí, después de
    // que requireBusinessId haya comprobado de quién es la ficha.
    const { signAssessmentPhotos } = await import("./clinical-photos.server");
    return (await Promise.all((rows ?? []).map((r) => signAssessmentPhotos(r as any)))) as unknown as Assessment[];
  });

const PHOTO_SLOTS = [
  ["photo_front", "front"],
  ["photo_side", "side"],
  ["photo_back", "back"],
] as const;

/**
 * Deja las columnas de fotos listas para escribir y devuelve las rutas que
 * quedaron huérfanas, para borrarlas del depósito después de guardar.
 *
 * Las tres reglas, en orden: un `data:` se sube y se guarda su ruta; un `null`
 * quita la foto; y cualquier otro valor deja la que ya había. Esa última regla
 * es la que hace que el navegador pueda devolvernos el enlace firmado de una
 * foto que no tocó sin que acabe escrito en la base.
 */
async function resolvePhotos(args: {
  businessId: string;
  assessmentId: string;
  incoming: Record<string, unknown>;
  previous: Record<string, string | null> | null;
}): Promise<{ columns: Record<string, string | null>; orphans: Array<string | null> }> {
  const { storePhoto } = await import("./clinical-photos.server");
  const columns: Record<string, string | null> = {};
  const orphans: Array<string | null> = [];

  for (const [field, slot] of PHOTO_SLOTS) {
    const value = args.incoming[field];
    const old = args.previous?.[field] ?? null;

    if (value === null) {
      columns[field] = null;
      orphans.push(old);
    } else if (typeof value === "string" && value.startsWith("data:")) {
      columns[field] = await storePhoto({
        businessId: args.businessId,
        assessmentId: args.assessmentId,
        slot,
        dataUrl: value,
      });
      orphans.push(old);
    } else {
      columns[field] = old;
    }
  }

  return { columns, orphans };
}

/** Crea o actualiza la ficha. Hay una sola inicial y una sola final por tratamiento. */
export const saveAssessment = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => saveSchema.parse(i))
  .handler(async ({ data, context }) => {
    const businessId = await requireBusinessId(context.supabase, context.userId);
    const { id, ...values } = data;

    // Primero se decide sobre qué fila se escribe, porque la ruta de cada foto
    // dentro del depósito lleva el id de la ficha. Para una ficha nueva el id
    // se genera aquí en vez de dejárselo a la base.
    let targetId = id ?? null;
    if (!targetId && values.treatment_id) {
      // Hay una sola inicial y una sola final por tratamiento: si ya existe la
      // de esa etapa se actualiza en vez de duplicarla.
      const { data: existing } = await context.supabase
        .from("assessments")
        .select("id")
        .eq("business_id", businessId)
        .eq("treatment_id", values.treatment_id)
        .eq("stage", values.stage)
        .maybeSingle();
      if (existing) targetId = existing.id;
    }

    let previous: Record<string, string | null> | null = null;
    if (targetId) {
      const { data: row } = await context.supabase
        .from("assessments")
        .select("photo_front, photo_side, photo_back")
        .eq("id", targetId)
        .eq("business_id", businessId)
        .maybeSingle();
      previous = (row as Record<string, string | null> | null) ?? null;
      // Un id que no es de este negocio no existe para nosotros.
      if (!previous && id) throw new Error("Esa ficha de valoración no existe.");
    }

    const isNew = !targetId;
    const assessmentId = targetId ?? crypto.randomUUID();
    const { columns, orphans } = await resolvePhotos({
      businessId,
      assessmentId,
      incoming: values as Record<string, unknown>,
      previous,
    });
    const payload = { ...values, ...columns };

    if (isNew) {
      const { error } = await context.supabase
        .from("assessments")
        .insert({ ...payload, id: assessmentId, business_id: businessId, created_by: context.userId });
      if (error) throw new Error(error.message);
    } else {
      const { error } = await context.supabase
        .from("assessments")
        .update(payload)
        .eq("id", assessmentId)
        .eq("business_id", businessId);
      if (error) throw new Error(error.message);
    }

    // Se borran al final: si algo falla antes, la foto vieja sigue ahí y la
    // ficha nunca se queda apuntando a un archivo que ya no existe.
    const { removePhotos } = await import("./clinical-photos.server");
    await removePhotos(orphans);

    return { id: assessmentId, created: isNew };
  });

/** Guarda el informe de cierre (versión cliente y versión esteticista). */
export const saveAssessmentReport = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) =>
    z
      .object({
        id: z.string().uuid(),
        report_client: z.string().max(8000).nullable().optional(),
        report_staff: z.string().max(8000).nullable().optional(),
      })
      .parse(i),
  )
  .handler(async ({ data, context }) => {
    const businessId = await requireBusinessId(context.supabase, context.userId);
    const { error } = await context.supabase
      .from("assessments")
      .update({
        report_client: data.report_client ?? null,
        report_staff: data.report_staff ?? null,
        report_at: new Date().toISOString(),
      })
      .eq("id", data.id)
      .eq("business_id", businessId);
    if (error) throw new Error(error.message);
    return { ok: true };
  });

export type ClientAssessmentGroup = {
  treatment_id: string | null;
  service_name: string;
  sessions_total: number | null;
  inicial: Assessment | null;
  final: Assessment | null;
};

/** Valoraciones de un cliente agrupadas por tratamiento, para la ficha del cliente. */
export const listClientAssessments = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => z.object({ client_id: z.string().uuid() }).parse(i))
  .handler(async ({ data, context }): Promise<ClientAssessmentGroup[]> => {
    const businessId = await requireBusinessId(context.supabase, context.userId);
    const { data: rows, error } = await context.supabase
      .from("assessments")
      .select("*, treatment:treatments(id, sessions_total, service:services(name))")
      .eq("business_id", businessId)
      .eq("client_id", data.client_id)
      .order("recorded_at", { ascending: false });
    if (error) throw new Error(error.message);

    const { signAssessmentPhotos } = await import("./clinical-photos.server");
    const signed = await Promise.all((rows ?? []).map((r) => signAssessmentPhotos(r as any)));

    const groups = new Map<string, ClientAssessmentGroup>();
    for (const row of signed as any[]) {
      const key = row.treatment_id ?? `suelta-${row.id}`;
      if (!groups.has(key)) {
        groups.set(key, {
          treatment_id: row.treatment_id ?? null,
          service_name: row.treatment?.service?.name ?? "Sin servicio",
          sessions_total: row.treatment?.sessions_total ?? null,
          inicial: null,
          final: null,
        });
      }
      const g = groups.get(key)!;
      if (row.stage === "inicial") g.inicial = row as Assessment;
      else g.final = row as Assessment;
    }
    return [...groups.values()];
  });

export const deleteAssessment = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => z.object({ id: z.string().uuid() }).parse(i))
  .handler(async ({ data, context }) => {
    const businessId = await requireBusinessId(context.supabase, context.userId);

    // Las fotos viven fuera de la base, asi que borrar la fila no se las lleva:
    // habria que ir a buscarlas a mano y nadie lo haria. Se leen antes de
    // borrar y se quitan del deposito despues.
    const { data: row } = await context.supabase
      .from("assessments")
      .select("photo_front, photo_side, photo_back")
      .eq("id", data.id)
      .eq("business_id", businessId)
      .maybeSingle();

    const { error } = await context.supabase
      .from("assessments")
      .delete()
      .eq("id", data.id)
      .eq("business_id", businessId);
    if (error) throw new Error(error.message);

    if (row) {
      const { removePhotos } = await import("./clinical-photos.server");
      await removePhotos([row.photo_front, row.photo_side, row.photo_back]);
    }
    return { ok: true };
  });
