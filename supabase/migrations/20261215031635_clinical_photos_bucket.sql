-- Deposito privado para las fotos clinicas (auditoria de seguridad, punto 6).
-- Aplicada ya al proyecto tjiybeymcukkauoyfosd.
--
-- Las fotos clinicas se guardaban como data URL dentro de una columna de texto
-- de la tabla assessments: cada foto inflada un 33 % por base64, viajando en
-- cada select *, metida en cualquier copia de la base y sin forma de caducarla.
-- Son datos de salud, asi que pasan a un deposito privado.
--
-- El deposito es privado y storage.objects tiene RLS activa SIN NINGUNA
-- politica, asi que ni anon ni un usuario con sesion pueden leer ni escribir
-- nada aqui. El unico camino es el service_role desde el servidor, que antes
-- comprueba que quien pide la foto pertenece al negocio dueño de la ficha.
--
-- Las fichas antiguas se mueven con: node scripts/migrar-fotos-clinicas.mjs --aplicar
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('clinical', 'clinical', false, 5242880, array['image/jpeg','image/png','image/webp'])
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;
