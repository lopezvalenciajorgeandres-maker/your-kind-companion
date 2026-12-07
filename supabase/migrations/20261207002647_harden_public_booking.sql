-- Endurecer la reserva online publica (auditoria de seguridad, 6-dic-2026).
-- Aplicada ya al proyecto tjiybeymcukkauoyfosd.

-- 1) Contador compartido para limitar las reservas publicas.
--    Vercel ejecuta cada peticion en una instancia distinta, asi que un
--    contador en memoria no sirve de nada: el limite tiene que vivir en la
--    base de datos. Se guardan solo huellas (HMAC), nunca el telefono ni la IP.
create table if not exists public.booking_attempts (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  ip_hash text,
  phone_hash text,
  created_at timestamptz not null default now()
);

comment on table public.booking_attempts is
  'Intentos de reserva online, para limitar el abuso. Solo huellas HMAC: ni telefonos ni IPs en claro. Se purga a las 48 h.';

create index if not exists booking_attempts_business_idx on public.booking_attempts (business_id, created_at desc);
create index if not exists booking_attempts_ip_idx on public.booking_attempts (ip_hash, created_at desc) where ip_hash is not null;
create index if not exists booking_attempts_phone_idx on public.booking_attempts (phone_hash, created_at desc) where phone_hash is not null;

-- Sin politicas: solo el service_role (que no pasa por RLS) escribe aqui.
-- anon y authenticated no pueden leer ni escribir nada.
alter table public.booking_attempts enable row level security;
revoke all on table public.booking_attempts from anon, authenticated;

-- 2) Los servicios se leian sin comprobar el negocio: cualquiera con la clave
--    publicable veia el catalogo y los precios de TODOS los negocios de la
--    plataforma, incluso los que tienen las reservas apagadas. Ahora se pide lo
--    mismo que ya pedian los horarios y los profesionales.
drop policy if exists "public read services" on public.services;
create policy "public read services" on public.services
  for select to anon
  using (
    active = true
    and exists (
      select 1 from public.businesses b
      where b.id = services.business_id and b.booking_enabled = true
    )
  );

-- 3) is_active_professional() era la unica funcion SECURITY DEFINER que anon
--    podia llamar por RPC. La comprobacion se escribe directamente en la
--    politica (da el mismo resultado) y se le quita el permiso de ejecucion.
drop policy if exists "public read prof services" on public.professional_services;
create policy "public read prof services" on public.professional_services
  for select to anon
  using (
    exists (
      select 1 from public.businesses b
      where b.id = professional_services.business_id and b.booking_enabled = true
    )
    and exists (
      select 1 from public.professionals p
      where p.id = professional_services.professional_id
        and p.business_id = professional_services.business_id
        and p.active = true
    )
    and exists (
      select 1 from public.services s
      where s.id = professional_services.service_id and s.active = true
    )
  );

revoke execute on function public.is_active_professional(uuid) from anon, authenticated;
