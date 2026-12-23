# ZIGEME · servidor (Tienda Nube primero, Shopify después)

Servidor Node.js + Postgres que conecta ZIGEME con las tiendas.

## Qué hace hoy
- **Instalación (OAuth)**: `/tiendanube/callback` cambia el `code` por el token, guarda la tienda, crea la cuenta de empresa y registra los webhooks `order/paid`, `order/cancelled`, `order/voided`, `order/updated` y `app/uninstalled`.
- **Puntos**: cada venta pagada suma 1 punto cada $1.000 (sin contar el envío) en puntos de la tienda y puntos ZIGEME. Las ventas cargadas a mano en el panel suman solo puntos de la tienda. Si el comprador no tiene cuenta, los puntos quedan pendientes por email/DNI hasta que se registre.
- **Canjes**: descuenta puntos y crea en la tienda un cupón de **uso único** (`max_uses: 1`) con vencimiento. Si la tienda rechaza el cupón, devuelve los puntos.
- **Cancelaciones y devoluciones**: `order/cancelled` descuenta los puntos de esa venta (los de la tienda y los ZIGEME). Si se devuelve la plata sin cancelar la orden, `order/voided` u `order/updated` avisan y se consulta el estado del pago. Una devolución parcial (`partially_refunded`) no descuenta puntos.
- **Privacidad (obligatorio para homologar)**: `store/redact`, `customers/redact` y `customers/data_request`.
- **App de cliente** (`/app`, formato celular, estilo billetera soleada): registro con verificación de email, puntos por marca y ZIGEME, tarjetas, tiendas adheridas, cupón de bienvenida, canjes y cupones.
- **Entrada del comercio**: desde Mis aplicaciones en Tienda Nube o con un código de 6 números que llega por email (10 minutos, un solo uso, 5 intentos, 5 códigos por hora). Sin clave. Entra con el email que la tienda tiene en Tienda Nube, o con otro que confirma en Tienda. La sesión dura 12 horas, o 30 días si marca la casilla. Al instalar recibe un email de bienvenida que lo explica. En modo prueba (sin `RESEND_API_KEY`) el código queda en los registros del servidor.
- **¿Olvidaste tu clave?** (clientes): manda por email un link de un solo uso que vence en 1 hora. No revela si un email está registrado. El link usa el dominio desde el que se pidió (zigeme.com.ar o el de Render); otros dominios se suman con `PUBLIC_HOSTS`.
- **Privacidad y términos** (`/privacidad`, `/terminos`): borradores a revisar con un abogado.
- **Panel de administrador** (`/admin`, solo para los emails de `ADMIN_EMAILS`): todas las tiendas con estado de pago y actividad, suspender y reactivar (una tienda suspendida no suma puntos, no aparece en la app y sigue suspendida aunque reinstale; no se borra nada), entrar como la tienda en modo solo lectura, socios con saldos, movimientos y cupones, y registro de todo lo que hace el administrador. Entrada sin clave: se pone el email y llega un código de 6 números de un solo uso (vence en 10 minutos, 5 intentos, hasta 5 códigos por hora). Solo los emails de `ADMIN_EMAILS` reciben código; a cualquier otro la pantalla le responde igual. Con `ADMIN_HOST` (ej. `admin.zigeme.com.ar`) el panel solo responde en esa dirección.
- **Email del día después de cada compra** (cron `/cron/resumen-compras`, 10 de Argentina): un email por comprador y tienda con los puntos que sumó, su saldo en la tienda y en ZIGEME, los premios que ya puede canjear y el próximo. Si no tiene cuenta, lo invita a crearla para cobrar los puntos pendientes. La tienda lo apaga desde Puntos en su panel (con vista previa); cada persona se da de baja desde el link del email (`/baja`, también en un clic desde Gmail) o desde Mi cuenta.
- **Compras con cuenta** (`src/core/cuentas.js`): del 100% de las compras, qué porcentaje es de personas con cuenta ZIGEME, este mes (calendario de Argentina) y desde que la tienda instaló la app. Separa quien ya tenía cuenta al comprar de quien la creó después. Cuenta ventas online y manuales, sin las anuladas; las que no tienen datos del comprador cuentan como sin cuenta. Está en el resumen de cada tienda (solo sus datos) y en `/admin` (toda la red y por tienda).
- **Quiénes son los compradores** (`compradores` en `src/core/cuentas.js`, `/admin/compradores`): la lista de personas detrás de cada grupo de "Compras de personas con cuenta" (sin cuenta, la crearon después, ya la tenían), por período y tienda. De los que no tienen cuenta muestra email, DNI, puntos esperando y si ya recibieron el email que los invita o se dieron de baja. Usa el mismo criterio que el indicador, así que los números coinciden. Solo para el administrador; cada consulta queda en el registro.
- **Clientes en común entre marcas** (`src/core/compartidos.js`, `/admin/compartidos`): por cada par de tiendas, cuántas personas compraron en las dos y qué porcentaje es de los clientes de cada una, y cuántas personas de la red compran en 2 tiendas o más. Cuenta compras acreditadas, online y manuales. Reconoce a la misma persona por cuenta, email o DNI. Solo números y solo para el administrador.
- **Panel del comercio** (`/panel`): últimas ventas, carga manual, premios y cupón de bienvenida.
- **API de la billetera** (`/api`): registro de persona (DNI, email, clave, nacimiento, +18), login, saldos, tiendas adheridas, premios y canje.

## URLs para cargar en el Portal de Partners de Tienda Nube
| Campo | Valor |
|---|---|
| URL de redirección | `https://TU-SERVIDOR/tiendanube/callback` |
| URL Webhook Store Redact | `https://TU-SERVIDOR/webhooks/tiendanube/store-redact` |
| URL Webhook Customer Redact | `https://TU-SERVIDOR/webhooks/tiendanube/customers-redact` |
| URL Customers Data Request | `https://TU-SERVIDOR/webhooks/tiendanube/customers-data-request` |
| Permisos (scopes) | `read_orders`, `read_customers`, `write_coupons` |

## Publicarlo en Vercel (recomendado)
1. En [Vercel](https://vercel.com): **Add New → Project** y elegí este repositorio. No hay que tocar nada de la configuración: la lee de `vercel.json`.
2. En el proyecto: **Storage → Create Database → Neon** (Postgres gratis) y conectala al proyecto. Eso completa `DATABASE_URL` sola. Las tablas se crean solas al primer pedido.
3. En **Settings → Environment Variables** cargá: `TIENDANUBE_APP_ID` (56032), `TIENDANUBE_CLIENT_SECRET` (solo ahí), `CONTACT_EMAIL`, `SESSION_SECRET` (una clave larga al azar), `CRON_SECRET` (otra clave larga al azar), `ADMIN_EMAILS` (tu email, para el panel de administrador), y si ya están, `RESEND_API_KEY` y `EMAIL_FROM`. `APP_URL` es opcional: si falta, se usa la dirección de producción del proyecto.
4. **Deployments → Redeploy** para que tome las variables, y abrí `https://TU-PROYECTO.vercel.app/health`.
5. Dominio: **Settings → Domains → zigeme.com.ar**, y en Cloudflare cambiar los registros que indique Vercel (DNS only, nube gris).

Cómo funciona en Vercel: `api/index.js` arma el mismo servidor Express y `vercel.json` le manda todas las direcciones. Los webhooks se guardan, se responde enseguida y se procesan con `waitUntil` (Vercel no corta la función hasta que termina). El reintento de webhooks fallidos corre en cada webhook nuevo y además una vez por día con el cron de `vercel.json` (el plan gratis no permite cron más seguido). `helpers: false` es necesario para que la firma de los webhooks se verifique sobre el cuerpo original.

## Publicarlo en Render
1. En [Render](https://render.com): **New → Blueprint** y elegí este repositorio. Usa `render.yaml` y crea el servidor y la base de datos.
2. Render te pide dos datos: `TIENDANUBE_CLIENT_SECRET` (copialo del Portal de Partners y pegalo solo ahí) y `CONTACT_EMAIL`.
3. Cuando termine, copiá la dirección del servidor (por ejemplo `https://zigeme-server.onrender.com`) y cargá las URLs de la tabla de arriba en Configuración del Portal de Partners.
4. Abrí `https://TU-SERVIDOR/health`: tiene que decir `{"ok":true}`.

## Cómo correrlo en tu compu
```bash
cp .env.example .env     # completar (el secreto de la app va SOLO acá o en el hosting)
npm install
npm run dev
```
Pruebas: `npm test`. La prueba de punta a punta necesita un Postgres: `TEST_DATABASE_URL=postgres://... npm test`.

## Estructura
- `src/platforms/tiendanube.js`: todo lo específico de Tienda Nube. Shopify será `src/platforms/shopify.js` con las mismas funciones.
- `src/core/`: reglas de puntos, canjes y cuentas (no dependen de la plataforma).
- `src/routes/`: instalación y webhooks, API de la billetera y panel.
- `src/schema.sql`: tablas (se crean solas al arrancar).

## Emails
Sin `RESEND_API_KEY` el servidor queda en **modo prueba**: el código de verificación se muestra en pantalla. Para enviar emails de verdad, crear una cuenta en [Resend](https://resend.com), verificar el dominio y cargar `RESEND_API_KEY` y `EMAIL_FROM` en Render.

## Pendiente antes de producción
- Configurar el envío de emails (ver arriba).
- Revisar privacidad y términos con un abogado.
- Responder `customers/data_request` (hoy queda registrado y se contesta a mano).
- Probar contra una tienda real: header de autenticación, firma de webhooks y campo `shipping_cost_customer`.
- Sorteos, puntos por cumpleaños, tarjetas de Wallet y la billetera conectada a esta API.

## IP fija para la API de Tienda Nube

Tienda Nube exige registrar las IPs desde donde el servidor llama a su API (Portal de Partners → la app → Configuración → IPs permitidas) y activar "Bloquear llamadas de IPs fuera de la lista". Vercel no tiene IPs de salida fijas, así que las llamadas a Tienda Nube salen por un proxy con IP fija:

1. Crear una cuenta en un proveedor de IP fija (por ejemplo Fixie) y copiar su URL de proxy.
2. Cargarla en Vercel como variable `TIENDANUBE_PROXY_URL` (también sirve `FIXIE_URL` o `QUOTAGUARDSTATIC_URL`) y volver a desplegar.
3. Registrar en el portal las 2 IPs que muestra el proveedor. Recién después, activar el bloqueo.

Sin la variable, las llamadas salen directo (sirve en tu compu y en las pruebas).

## Notificaciones al celular
- `src/core/avisos.js` decide qué se avisa y a quién; `src/core/push.js` lo manda (Web Push). Las apps de App Store y Google Play se suman como otro canal en `push.js`, con su token en `push_devices`.
- Puntos, premios y sellos salen al entrar la compra. Cupones por vencer y promociones nuevas salen con el cron `/cron/resumen-compras` (10 de Argentina).
- No hay nada que configurar: las claves que firman los avisos se crean solas en la tabla `app_keys`. Si se borran, cada persona tiene que volver a activar los avisos.
- En iPhone funcionan solo con ZIGEME agregada a la pantalla de inicio (iOS 16.4 o más nuevo).
