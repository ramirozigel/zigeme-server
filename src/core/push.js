// Envío de notificaciones al celular. Hoy hay un canal, 'web' (Web Push: Android, compu y iPhone con ZIGEME
// agregada a la pantalla de inicio). Las apps de App Store y Google Play suman su canal en "canales".
import { generateVAPIDKeys, sendNotification } from 'web-push';

const TTL = 2 * 86400; // si el celular está apagado, el aviso espera hasta 2 días

// Solo se le manda a los servicios de notificaciones de los navegadores: la dirección la informa el
// celular, y sin este control alguien podría hacer que el servidor llame a cualquier lado.
const SERVICIOS = [/^fcm\.googleapis\.com$/, /(^|\.)push\.services\.mozilla\.com$/, /(^|\.)push\.apple\.com$/, /(^|\.)notify\.windows\.com$/];

export function suscripcionValida(s) {
  let u;
  try { u = new URL(s?.endpoint) } catch { return false }
  const b64 = (v, min, max) => typeof v === 'string' && v.length >= min && v.length <= max && /^[A-Za-z0-9_=-]+$/.test(v);
  return u.protocol === 'https:' && !u.port && u.href.length <= 1000 && SERVICIOS.some((r) => r.test(u.hostname))
    && b64(s.keys?.p256dh, 80, 100) && b64(s.keys?.auth, 16, 40);
}

/** Claves que firman las notificaciones: se crean una sola vez y quedan en la base. Si cambian, hay que reactivar en cada celular. */
export async function clavesPush(pool) {
  const leer = async () => (await pool.query(`SELECT value FROM app_keys WHERE name = 'vapid'`)).rows[0]?.value;
  const ya = await leer();
  if (ya) return ya;
  await pool.query(`INSERT INTO app_keys (name, value) VALUES ('vapid', $1) ON CONFLICT DO NOTHING`, [generateVAPIDKeys()]);
  return leer();
}

export function createPush({ pool, config, log = console, enviarWeb = sendNotification }) {
  let claves;
  const vapid = () => (claves ||= clavesPush(pool).catch((e) => { claves = null; throw e }));

  const canales = {
    async web(d, mensaje) {
      const k = await vapid();
      await enviarWeb({ endpoint: d.endpoint, keys: d.keys }, JSON.stringify(mensaje), {
        TTL, timeout: 8000, urgency: 'normal',
        vapidDetails: { subject: config.appUrl, publicKey: k.publicKey, privateKey: k.privateKey } });
    },
  };

  return {
    clavePublica: async () => (await vapid()).publicKey,
    /** Manda a todos los celulares. Devuelve cuántos salieron y si alguno falló de forma pasajera. */
    async enviar(dispositivos, mensaje) {
      let enviados = 0, reintentar = false;
      await Promise.all(dispositivos.map(async (d) => {
        try {
          await canales[d.channel](d, mensaje);
          enviados++;
          await pool.query(`UPDATE push_devices SET last_ok_at = now() WHERE id = $1`, [d.id]);
        } catch (e) {
          // 404 y 410: la persona sacó el permiso o desinstaló. Ese celular ya no existe.
          if (e?.statusCode === 404 || e?.statusCode === 410) await pool.query(`DELETE FROM push_devices WHERE id = $1`, [d.id]);
          else { reintentar = true; log.error(`No se pudo mandar la notificación (${d.channel})`, e?.statusCode || e?.message || e) }
        }
      }));
      return { enviados, reintentar };
    },
  };
}
