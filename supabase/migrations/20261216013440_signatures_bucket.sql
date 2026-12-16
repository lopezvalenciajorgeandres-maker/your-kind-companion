-- Deposito privado para las firmas de consentimiento.
-- Aplicada ya al proyecto tjiybeymcukkauoyfosd.
--
-- Las firmas se guardaban como data URL dentro de appointments.signature_data_url:
-- medido en la base real, entre 10 y 20 kB por firma contra los 182 bytes que
-- ocupa el resto de la cita. Base64 inflado un 33 %, viajando en cada select *
-- de la agenda, y comiendose el medio giga de la base gratuita con imagenes.
--
-- El deposito es privado y storage.objects tiene RLS activa SIN NINGUNA
-- politica, asi que ni anon ni un usuario con sesion pueden leer ni escribir
-- nada aqui. El unico camino es el service_role desde el servidor, que antes
-- comprueba con requireBusinessId que la cita es del negocio que pregunta.
--
-- Solo PNG: el panel de firma dibuja en un canvas y exporta con toDataURL("image/png").
-- Un mega de tope es muy holgado para una firma (son 10-20 kB) y cierra la
-- puerta a que el deposito se use de almacen.
--
-- Las citas antiguas se mueven con: node scripts/migrar-firmas.mjs --aplicar
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('signatures', 'signatures', false, 1048576, array['image/png'])
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;
