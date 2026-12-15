-- El plan es la columna de la que depende el cobro. La politica "admins update
-- business" deja al dueno actualizar su propia fila, y hasta ahora eso incluia
-- cualquier columna: con la llave publicable y su sesion, un cliente escribia
-- update businesses set plan='pro' desde la consola del navegador y se regalaba
-- el plan de pago. Comprobado haciendose pasar por el dueno de un negocio real.
--
-- La politica de RLS sigue decidiendo QUE FILA puede tocar. Lo que se recorta
-- aqui es QUE COLUMNAS, que es un permiso aparte y se revisa igual.
--
-- plan, subscription_status, slug e id quedan fuera: solo se escriben desde el
-- servidor con la llave de servicio (alta del negocio, y manana el webhook de
-- la pasarela de pago). created_at y updated_at los lleva la base, no el cliente.

revoke insert, update on public.businesses from anon, authenticated;

grant update (
  name,
  business_type,
  description,
  city,
  country,
  address,
  phone,
  whatsapp,
  instagram,
  website,
  logo_url,
  timezone,
  currency,
  booking_enabled,
  onboarding_step,
  onboarded
) on public.businesses to authenticated;

-- subscriptions y plan_limits solo tienen politica de lectura, pero los permisos
-- de tabla seguian abiertos de par en par. Que el permiso diga lo mismo que la
-- politica, para que manana nadie anada una politica de escritura por error y
-- se encuentre con que el permiso ya estaba dado.
revoke insert, update, delete, truncate on public.subscriptions from anon, authenticated;
revoke insert, update, delete, truncate on public.plan_limits from anon;
revoke truncate on public.plan_limits from authenticated;
