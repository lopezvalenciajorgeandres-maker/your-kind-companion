# Eleva System

Plataforma de agendamiento y gestión para clínicas estéticas, spas y negocios de belleza.
Construida con TanStack Start + React + Tailwind y Supabase como backend.

> El proyecto nació en Lovable y ahora se desarrolla localmente con Claude Code.
> La autenticación usa Supabase directamente (correo/contraseña y Google), sin el broker de Lovable.

## Requisitos

- Node.js 20+ y npm
- Un proyecto de Supabase (el actual: `tjiybeymcukkauoyfosd`)

## Puesta en marcha

```sh
npm install
cp .env.local.example .env.local   # y pega tu SUPABASE_SERVICE_ROLE_KEY
npm run dev                        # http://localhost:8080
```

### Variables de entorno

| Archivo        | Contenido                                                | ¿Se sube a GitHub? |
| -------------- | -------------------------------------------------------- | ------------------ |
| `.env`         | URL del proyecto y clave publicable (`sb_publishable_…`) | Sí                 |
| `.env.local`   | `SUPABASE_SERVICE_ROLE_KEY` (clave secreta)              | **No**             |

La clave secreta solo la usan las funciones del servidor (crear el negocio en el onboarding y
registrar reservas desde la página pública). Sin ella, el login funciona pero el onboarding falla.

## Ver la app desde otro dispositivo / compartir un enlace

```sh
npm run share
```

Arranca el servidor y abre un túnel público de Cloudflare. Imprime una URL
`https://xxxx.trycloudflare.com` que puedes pegar en cualquier navegador o compartir para validar.
La URL cambia en cada ejecución y deja de funcionar al cerrar el proceso (Ctrl+C).

En la misma red Wi-Fi también puedes usar `http://<IP-de-tu-PC>:8080` sin túnel.

## Publicar en internet (Vercel)

**La app está publicada en https://your-kind-companion-casami1.vercel.app**
(el subdominio lleva sufijo porque `your-kind-companion.vercel.app` ya estaba tomado).
Cada `git push` a `main` la vuelve a desplegar sola.

`npm run build` compila para Vercel y genera `.vercel/output`, que Vercel detecta
automáticamente. El destino sale de `DEPLOY_TARGET` en `vite.config.ts`, y **Vercel
es el valor por defecto a propósito**: así ni un build de Vercel ni uno de Lovable
pueden producir un bundle de Cloudflare y dejar el sitio tirado (ver la sección
siguiente). Las cabeceras de seguridad en Vercel salen de `vercel.json`.

Vercel **bloquea el despliegue** si alguna dependencia tiene un aviso de seguridad crítico.
Si un deploy falla en 1 segundo con un mensaje tipo `X contains a known …`, hay que actualizar
ese paquete (`npm audit` para ver cuál y a qué versión).

1. Entra a [vercel.com](https://vercel.com) y crea la cuenta con **Continue with GitHub**.
2. **Add New → Project** e importa `your-kind-companion`.
3. Antes de pulsar Deploy, abre **Environment Variables** y añade estas tres:

   | Nombre | Valor |
   | --- | --- |
   | `SUPABASE_URL` | `https://tjiybeymcukkauoyfosd.supabase.co` |
   | `SUPABASE_PUBLISHABLE_KEY` | la clave publicable (está en `.env`) |
   | `SUPABASE_SERVICE_ROLE_KEY` | la clave secreta (está en `.env.local`, **no** en el repo) |

   Son obligatorias: las funciones de servidor las leen en tiempo de ejecución y
   `.env` solo existe durante el build.

4. **Deploy**. Al terminar tendrás una URL fija tipo `https://<proyecto>.vercel.app`.
5. En Supabase → **Authentication → URL Configuration** añade esa URL:
   - *Site URL*: `https://<proyecto>.vercel.app`
   - *Redirect URLs*: `https://<proyecto>.vercel.app/**`

   Sin este paso el login con Google falla al volver a la app.

Cada `git push` a `main` vuelve a desplegar solo.

> El proyecto de Supabase en plan gratuito se **pausa** tras unas semanas sin uso y la
> app deja de funcionar hasta reactivarlo desde el panel de Supabase.

## Mudanza a Cloudflare Workers

**Estado: el código está listo, el despliegue no se ha hecho.** Vercel sigue
siendo el sitio vivo y nada de esto lo toca.

Por qué: el plan Hobby de Vercel **prohíbe el uso comercial**, así que cobrar el
plan PRO obliga a los 20 USD/mes de Vercel Pro. Cloudflare Workers de pago son
**5 USD/mes por cuenta** (no por usuario), con 10 M de peticiones y 30 M de ms de
CPU incluidos, los archivos estáticos gratis y sin cargo por salida de datos.

La app ya estaba preparada sin saberlo: el envoltorio de Lovable trae Cloudflare
como destino por defecto. No hace falta tocar código — `node:crypto` funciona con
`nodejs_compat`, y los `process.env` se leen dentro de las funciones, nunca arriba
del archivo, que es justo lo que Workers necesita.

```powershell
npm run build:cloudflare
```

Genera `.output/` con el `wrangler.json` ya hecho: `nodejs_compat`, el enlace
`ASSETS` y `compatibility_date` posterior a abril de 2025 (de ahí en adelante
Cloudflare rellena `process.env` con las variables y los secretos).

### Pasos que faltan, en orden

1. **Crear la cuenta** en [dash.cloudflare.com](https://dash.cloudflare.com).
2. `npx wrangler login` — abre el navegador para autorizar.
3. `npx wrangler deploy` desde `.output/server` (el primer despliegue crea el
   worker; hasta que exista no se le pueden poner secretos).
4. `node scripts/subir-secretos-cloudflare.mjs --aplicar` — sube las tres
   variables leyéndolas de `.env` / `.env.local`, sin imprimir ningún valor.
   Después hay que **volver a desplegar** para que el worker las vea.
5. **Poner un límite de gasto** en el panel, antes de abrir al público.
6. En Supabase → **Authentication → URL Configuration**, añadir la URL nueva
   igual que se hizo con la de Vercel, o el login con Google fallará al volver.
7. Dejar Vercel encendido unos días en paralelo. Se apaga cuando el dominio
   apunte a Cloudflare y esté comprobado.

### Cosas que conviene saber

- **Las cabeceras de seguridad NO se heredan.** En Vercel salen de `vercel.json`;
  en Cloudflare, de `public/_headers`, que lleva las mismas siete. Si tocas una,
  tócala en los dos sitios: nada avisa de que quedaron desparejadas.
- Nitro **añade** su regla de caché de `/assets/*` a ese archivo en vez de
  pisarlo, así que las dos cosas conviven (comprobado en el build).
- `public/_headers` también acaba dentro de `.vercel/output/static`, donde Vercel
  lo ignora y lo sirve como archivo suelto. No tiene secretos —son las mismas
  cabeceras que cualquiera ve en una respuesta— así que se deja.
- **El plan gratuito de Workers da 10 ms de CPU por petición**, y renderizar una
  página de React en el servidor puede pasarse. Cuenta con pagar los 5 USD en vez
  de confiar en el gratuito.
- El dominio conviene comprarlo en Cloudflare: lo venden al coste y de paso
  arregla el `X-Robots-Tag: noindex` que Vercel pone en todos los `*.vercel.app`.

## Autenticación

- **Correo y contraseña**: activo. Supabase envía un correo de confirmación al registrarse.
  Para entrar sin confirmar (útil en pruebas): Supabase → Authentication → Sign In / Providers → Email → desactiva *Confirm email*.
- **Google**: requiere activarlo en Supabase → Authentication → Sign In / Providers → Google, con un
  Client ID / Secret de Google Cloud. En Google Cloud, la URI de redirección autorizada es
  `https://tjiybeymcukkauoyfosd.supabase.co/auth/v1/callback`.
- En Supabase → Authentication → URL Configuration agrega a *Redirect URLs*: `http://localhost:8080/**`
  y la URL pública que uses (por ejemplo `https://*.trycloudflare.com/**`).

## Reserva online (`/booking/<slug>`)

Página pública, sin contraseña: la puede llamar cualquiera en internet. Por eso:

- **Las horas se calculan en la zona del negocio**, nunca en la del servidor.
  Vercel ejecuta en UTC, así que `new Date("2026-12-08T09:00:00")` (sin la `Z`)
  daba las 04:00 de Colombia. La zona vive en `businesses.timezone`, se edita en
  Ajustes → Negocio, y todas las conversiones pasan por `src/lib/timezone.ts`.
  **Nunca** construyas una hora de cita sin pasar por ahí.
- **El servidor vuelve a calcular las horas libres antes de guardar**
  (`computeSlots` en `src/lib/booking.functions.ts`). Si la hora pedida no está
  en la lista, se rechaza. Eso cubre de una vez el horario de atención, el
  descanso, los días bloqueados, las fechas pasadas y los choques con otra cita.
  No hace falta añadir validaciones sueltas: basta con que la hora esté o no.
- **Hay un límite de reservas** en `src/lib/booking-guard.server.ts`, contado en
  la tabla `booking_attempts`. El contador **no puede** vivir en memoria: Vercel
  atiende cada petición en una instancia distinta. De la clienta solo se guarda
  un HMAC del teléfono y de la IP, y se purga a las 48 h.
- **Una reserva solo se engancha a una ficha existente si coinciden teléfono y
  nombre.** Antes bastaba acertar el teléfono para colar una cita en la historia
  clínica de otra paciente.

## Fotos clínicas

Viven en el depósito **`clinical`** de Supabase Storage, que es **privado**, no
en la base de datos. `assessments.photo_front` / `_side` / `_back` guardan la
**ruta** dentro del depósito, no la imagen.

- `storage.objects` tiene RLS activa y **ninguna política**, así que ni `anon`
  ni un usuario con sesión pueden leer el depósito. El único camino es el
  `service_role` desde un servidor, en `src/lib/clinical-photos.server.ts`.
- Para enseñar una foto se firma un enlace que dura **1 hora**, y solo después
  de que `requireBusinessId` haya comprobado de quién es la ficha.
- Al guardar, el servidor distingue tres cosas: un `data:` es una foto nueva que
  sube al depósito; `null` es "quítala"; **cualquier otro valor deja la que ya
  había**. Esa última regla es la que permite que el navegador nos devuelva el
  enlace firmado de una foto que no tocó sin que acabe escrito en la base.
  Si cambias esto, no vuelvas a exigir el prefijo `data:` en el esquema de zod.
- Borrar una ficha borra también sus fotos. La fila y el archivo viven en sitios
  distintos, así que nada los limpia solo.
- Las fichas anteriores a diciembre de 2026 tenían la foto incrustada como
  `data:`. `signPhoto` las devuelve tal cual, y
  `node scripts/migrar-fotos-clinicas.mjs --aplicar` las mueve al depósito
  (sin `--aplicar` solo enseña qué haría).

## Firmas de consentimiento

Mismo esquema que las fotos, en el depósito **`signatures`** (privado, solo PNG,
1 MB de tope). `appointments.signature_data_url` guarda la **ruta**, no la
imagen, pese a lo que diga el nombre de la columna.

Medido en la base real antes de moverlas: entre 10 y 20 kB por firma, contra los
182 bytes que ocupa el resto de la cita. Una fila firmada pesaba unas **cien
veces** más que una sin firmar, y eso viajaba en cada `select *` de la agenda.
Después de moverlas, la fila media de `appointments` pasó de 8.034 a 250 bytes.

- La imagen de la firma **no se enseña en ninguna pantalla**. La historia clínica
  solo imprime «Firmado por X el día Y» con `signed_at` y `signed_by_name`. Por
  eso aquí no hay un `signPhoto` equivalente: nadie pide la imagen para verla.
- En `completeAppointmentSession` el orden importa y es a propósito: primero se
  lee la cita (para saber que es de este negocio y qué firma tenía), luego se
  sube la nueva, luego se actualiza la fila, y **solo al final** se borra la
  anterior. Si el update falla, la firma vieja sigue siendo la buena y sigue ahí.
- **El respaldo lleva la imagen dentro, no la ruta.** El archivo que descarga la
  clínica es su copia legal de los consentimientos, así que `exportFullBackup`
  baja cada firma del depósito y la vuelve a incrustar, troceada en columnas
  `firma_datos_N` de 30.000 caracteres (el tope de una celda de Excel). Si
  cambias esto, el respaldo deja de servir como prueba del consentimiento.
- Al importar un respaldo las firmas entran a la columna como `data:`, así que
  `importFullBackup` llama a `migrateInlineSignatures` justo después de fusionar
  las citas para sacarlas al depósito.
- Las citas firmadas antes de diciembre de 2026 tenían la firma incrustada.
  Todo lo de `signatures.server.ts` acepta las dos formas, y
  `node scripts/migrar-firmas.mjs --aplicar` las mueve (sin `--aplicar` solo
  enseña qué haría).

## Respaldo (exportar / importar)

`exportFullBackup` arma un libro de Excel con una hoja por tabla e
`importFullBackup` lo vuelve a meter. La hoja **Control** lleva
`version_respaldo` (hoy **4**) y una nota de qué viaja dentro y qué no. **Sube la
versión cada vez que añadas o quites una hoja.**

- **Las valoraciones (`assessments`) sí entran**, en la hoja **Valoraciones**: 39
  columnas con las medidas, la composición corporal, los informes, las notas y
  el `details` serializado como JSON en una celda. Antes de diciembre de 2026 la
  tabla no estaba en la lista y la historia clínica **no se respaldaba en
  absoluto**.
- **Las fotos clínicas NO van dentro del archivo.** Pesan unos 300 kB cada una,
  y en base64 troceado en columnas de 30.000 caracteres un negocio con un año de
  historial produciría decenas de megas que `XLSX.writeFile` tiene que armar en
  el navegador. La hoja guarda la **ruta** del depósito, no la imagen, y la hoja
  Control lo dice explícitamente para que nadie crea que las lleva. **Las fotos
  siguen sin respaldo propio: es lo que queda pendiente de este frente.**
- Las firmas de consentimiento sí van dentro (ver la sección anterior): son
  10-20 kB, caben, y son el registro legal.
- Una medida que llega vacía se guarda como `null`, **no como 0**: en una
  valoración corporal el cero es un dato y «sin medir» no. Por eso hay un
  `medidaIn` aparte y no se usa `num`, que convierte el vacío en cero.
- El orden de las fusiones importa: las valoraciones van después de clientes,
  tratamientos y citas porque cuelgan de los tres.

## Cabeceras de seguridad

Van en `vercel.json` y solo se aplican en Vercel (en `npm run dev` no están).
Dos cosas que parecen olvidos y son decisiones:

- El `Content-Security-Policy` **no** lleva `script-src` ni `style-src`. TanStack
  Start hidrata con scripts y estilos en línea; una CSP estricta dejaría la app
  en blanco. Las cuatro directivas que hay (`frame-ancestors`, `base-uri`,
  `object-src`, `form-action`) protegen sin tocar el renderizado.
- El `Permissions-Policy` **no** bloquea `camera`: las fotos clínicas usan
  `<input capture="environment">`.

## Planes (free / pro)

El plan decide qué puede hacer cada negocio, así que es lo primero que alguien
intenta falsear. Hay dos cerrojos, y los dos hacen falta:

**1. La columna `businesses.plan` no la puede escribir el cliente.** La política
de RLS `admins update business` deja al dueño editar su propia fila; hasta
diciembre de 2026 eso incluía *cualquier* columna, así que con la clave
publicable (que va en el código del navegador) y su propia sesión, un cliente
escribía `update businesses set plan='pro'` desde la consola y se regalaba el
plan de pago. La migración `20261215120949_lock_business_plan_column.sql` recorta
el permiso de UPDATE a una lista de columnas concreta. **`plan`,
`subscription_status`, `slug` e `id` solo se escriben con la llave de servicio.**
Si añades una columna a `businesses` que el dueño deba poder editar, acuérdate
de añadirla también a ese `grant update (...)`: si no, la interfaz fallará con
`permission denied for table businesses` al guardar Ajustes.

**2. El plan se comprueba en el servidor, no en la pantalla.** `hasFeature` y
`limitReached` (en `plan.ts`) solo deciden qué se pinta, y eso corre en el
navegador del cliente: cualquiera puede importar una función del servidor desde
la consola y llamarla sin pasar por la interfaz (es justo la técnica con la que
se probaron las reservas hostiles). La puerta real es `plan.server.ts`:

- `requireFeature(businessId, clave)` — corta si el plan no incluye esa función.
- `requireRoomFor(businessId, tabla, cuantas)` — corta si el negocio ya llegó al
  tope de filas de su plan. El tercer parámetro importa: sin él, una importación
  de 5.000 clientes se saltaba el tope de 200 del plan gratis de un solo golpe.

**Regla: toda función del servidor que entregue algo exclusivo de PRO, o que cree
filas con tope por plan, empieza por uno de esos dos.** Hoy las llevan
`getReactivationList`, `profitReport`, `createTreatment`, `createClient`,
`createService`, `createProfessional` e `importData`. Si añades una función PRO
y te olvidas de la puerta, la función es gratis para quien sepa pedirla.

`plan.server.ts` termina en `.server.ts`, así que no llega al navegador; desde un
`*.functions.ts` se carga con `await import("./plan.server")` **dentro** del
handler, nunca arriba del archivo.

Lo que todavía **no** existe: no hay pasarela de pago. La tabla `subscriptions`
tiene las columnas (`provider`, `provider_customer_id`,
`provider_subscription_id`) pero están vacías, y `plan_limits.price_cents` vale
`2900`, que es un número sin moneda decidida. Pasar un negocio a PRO hoy es un
`update` a mano con la llave de servicio.

## Base de datos

El esquema vive en `supabase/migrations/`. Ya está aplicado en el proyecto `tjiybeymcukkauoyfosd`.
Para cambios nuevos, crea una migración y aplícala con el MCP de Supabase desde Claude Code
(o con `supabase db push` si usas la CLI).

## Scripts

| Comando                   | Qué hace                                        |
| ------------------------- | ----------------------------------------------- |
| `npm run dev`             | Servidor de desarrollo en `localhost:8080`      |
| `npm run share`           | Dev server + enlace público para validar        |
| `npm run build`           | Build de producción (Nitro, destino Vercel)     |
| `npm run build:cloudflare`| Igual pero para Cloudflare Workers              |
| `npm run preview`         | Sirve el build de producción                    |
| `npm run lint`            | ESLint                                          |

Y estos, con `node`. Todos aceptan ejecutarse en seco: sin `--aplicar` solo
enseñan qué harían.

| Script                                     | Qué hace                                                        |
| ------------------------------------------ | --------------------------------------------------------------- |
| `scripts/migrar-fotos-clinicas.mjs`        | Mueve al depósito las fotos que quedaron dentro de la base       |
| `scripts/migrar-firmas.mjs`                | Lo mismo con las firmas de consentimiento                        |
| `scripts/subir-secretos-cloudflare.mjs`    | Sube las variables del servidor a Cloudflare sin enseñar valores |
