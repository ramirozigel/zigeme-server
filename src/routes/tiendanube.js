// Instalación (OAuth) y webhooks de Tienda Nube.
import express from 'express';
import crypto from 'node:crypto';
import { upsertStore, findStore, storeForAdapter, recordSale, reverseSale, hasCreditedSale } from '../core/ledger.js';
import { sign, verify } from '../core/auth.js';
import { normalizarEmail } from '../core/points.js';
import { enSegundoPlano } from '../core/background.js';
import { REFUND_EVENTS } from '../platforms/tiendanube.js';

export function tiendanubeRoutes({ pool, tn, config, log, avisos, mailer = null }) {
  const r = express.Router();

  // Link para instalar desde fuera de Tienda Nube (ej. nuestra web).
  // Si viene ?link=<token firmado> desde el panel de empresa, la tienda nueva se suma a esa empresa.
  r.get('/tiendanube/install', (req, res) => {
    const link = verify(config.sessionSecret, req.query.link);
    const state = link?.companyId
      ? sign(config.sessionSecret, { companyId: link.companyId, n: crypto.randomBytes(6).toString('hex') }, 1800)
      : crypto.randomBytes(16).toString('hex');
    res.redirect(tn.installUrl(state));
  });

  // "URL de redirección" configurada en el Portal de Partners. Tienda Nube vuelve acá con ?code=
  // Sirve para la primera instalación, para reinstalar y para entrar al panel desde el admin.
  r.get('/tiendanube/callback', async (req, res) => {
    const { code } = req.query;
    if (!code) return res.status(400).send('Falta el código de autorización de Tienda Nube.');
    try {
      const auth = await tn.exchangeCode(String(code));
      let store = await upsertStore(pool, { platform: 'tiendanube', ...auth });
      const adapterStore = storeForAdapter(store);
      let info = {};
      try {
        info = await tn.getStoreInfo(adapterStore);
        const { rows } = await pool.query(
          `UPDATE stores SET name = COALESCE($2, name), url = COALESCE($3, url) WHERE id = $1 RETURNING *`,
          [store.id, info.name, info.url]);
        store = rows[0];
      } catch (e) { log.warn('No se pudieron leer los datos de la tienda', e.message); }
      const email = normalizarEmail(info.email);

      // Empresa dueña: la que pidió vincular con "Vincular otra tienda" (state firmado) o la que ya tenía
      // la tienda; si no hay ninguna, se crea una empresa nueva. La sesión abierta en este navegador no
      // cuenta: una agencia puede instalar ZIGEME en tiendas de clientes distintos desde la misma compu.
      const fromState = verify(config.sessionSecret, req.query.state)?.companyId;
      const companyId = fromState || store.company_id;
      let bienvenida = false;
      if (!companyId) {
        const { rows: [c] } = await pool.query(
          `INSERT INTO companies (name, email) VALUES ($1,$2) RETURNING id`, [info.name || null, email]);
        store.company_id = c.id;
        bienvenida = !!email;
      } else {
        store.company_id = companyId;
        // Si al instalar no se pudieron leer los datos de la tienda, se completan ahora.
        if (email) {
          const { rowCount } = await pool.query(
            `UPDATE companies SET email = $2, name = COALESCE(name, $3) WHERE id = $1 AND email IS NULL AND login_email IS NULL`,
            [companyId, email, info.name || null]);
          bienvenida = rowCount > 0;
        }
      }
      await pool.query(`UPDATE stores SET company_id = $2 WHERE id = $1`, [store.id, store.company_id]);
      if (bienvenida && mailer) {
        enSegundoPlano(mailer.sendBienvenidaComercio(email, { tienda: store.name, link: `${config.appUrl}/app#comercio`, soporte: config.supportEmail }),
          log, 'No se pudo mandar el email de bienvenida');
      }
      await tn.registerWebhooks(adapterStore, config.appUrl);

      const session = sign(config.sessionSecret, { storeId: store.id, companyId: Number(store.company_id) || null }, 8 * 3600);
      res.setHeader('Set-Cookie',
        `zg_panel=${encodeURIComponent(session)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=28800`);
      // Entra al panel de empresa de la app (formato celular) con esta tienda elegida.
      res.redirect(`/app#comercio-${store.id}`);
    } catch (e) {
      log.error('Error en la instalación', e);
      res.status(500).send('No pudimos completar la instalación. Probá de nuevo en unos minutos.');
    }
  });

  // Webhooks de órdenes y de la app. Hay que responder 2xx en menos de 3 segundos,
  // por eso se guarda el evento, se responde y se procesa después.
  r.post('/webhooks/tiendanube', express.raw({ type: '*/*' }), async (req, res) => {
    if (!tn.verifyWebhook(req.body, req.headers)) return res.status(401).end();
    const payload = JSON.parse(req.body.toString('utf8'));
    const { rows: [ev] } = await pool.query(
      `INSERT INTO webhook_events (platform, event, store_ref, resource_id, payload)
       VALUES ('tiendanube',$1,$2,$3,$4) RETURNING id`,
      [payload.event, String(payload.store_id), payload.id != null ? String(payload.id) : null, payload]);
    res.status(200).end();
    // De paso reintenta los que hayan fallado antes (en Vercel el cron corre una vez por día).
    enSegundoPlano(processEvent(ev.id).finally(() => retryPending()), log, `Error procesando webhook ${ev.id}`);
  });

  // Webhooks obligatorios de privacidad (se cargan como URLs en el Portal de Partners).
  r.post('/webhooks/tiendanube/store-redact', express.raw({ type: '*/*' }), privacy('store/redact'));
  r.post('/webhooks/tiendanube/customers-redact', express.raw({ type: '*/*' }), privacy('customers/redact'));
  r.post('/webhooks/tiendanube/customers-data-request', express.raw({ type: '*/*' }), privacy('customers/data_request'));

  function privacy(event) {
    return async (req, res) => {
      if (!tn.verifyWebhook(req.body, req.headers)) return res.status(401).end();
      const p = JSON.parse(req.body.toString('utf8'));
      await pool.query(
        `INSERT INTO webhook_events (platform, event, store_ref, payload) VALUES ('tiendanube',$1,$2,$3)`,
        [event, String(p.store_id), p]);
      const store = await findStore(pool, 'tiendanube', p.store_id);
      if (store && event === 'store/redact') {
        // Borra los datos de compradores de esa tienda y el token. Los puntos ya ganados por
        // personas registradas en ZIGEME se mantienen (son datos de la cuenta ZIGEME de la persona).
        await pool.query(
          `UPDATE purchases SET buyer_email = NULL, buyer_dni = NULL WHERE store_id = $1`, [store.id]);
        await pool.query(`UPDATE stores SET access_token = NULL, status = 'uninstalled' WHERE id = $1`, [store.id]);
      }
      if (store && event === 'customers/redact') {
        const orders = (p.orders_to_redact || []).map(String);
        await pool.query(
          `UPDATE purchases SET buyer_email = NULL, buyer_dni = NULL
           WHERE store_id = $1 AND (platform_order_id = ANY($2) OR buyer_email = lower($3))`,
          [store.id, orders, p.customer?.email || null]);
      }
      // customers/data_request: queda registrado; por ahora se responde a mano al comercio
      // con los datos de purchases de ese email/DNI (ver README).
      res.status(200).end();
    };
  }

  async function processEvent(eventId) {
    const { rows: [ev] } = await pool.query(`SELECT * FROM webhook_events WHERE id = $1`, [eventId]);
    if (!ev || ev.processed_at) return;
    try {
      const store = await findStore(pool, 'tiendanube', ev.store_ref);
      if (!store) throw new Error(`Tienda ${ev.store_ref} no instalada`);
      if (ev.event === 'app/uninstalled') {
        await pool.query(
          `UPDATE stores SET status='uninstalled', access_token=NULL, uninstalled_at=now() WHERE id=$1`, [store.id]);
      } else if (['app_subscription/updated', 'app/suspended', 'app/resumed'].includes(ev.event)) {
        // Cobro por Tienda Nube. churn = dejó de pagar; phoenix = volvió a pagar.
        const topic = ev.payload?.topic;
        const estado = ev.event === 'app/suspended' ? 'suspended'
          : ev.event === 'app/resumed' ? 'active'
          : topic === 'churn' ? 'churn'
          : ['phoenix', 'installed', 'plan_changed'].includes(topic) ? 'active' : null;
        if (estado) {
          await pool.query(`UPDATE stores SET tn_subscription = $2, tn_subscription_at = now() WHERE id = $1`, [store.id, estado]);
        }
      } else if (ev.event === 'order/cancelled' && store.status !== 'uninstalled') {
        // También en tiendas suspendidas: una venta anulada siempre descuenta sus puntos.
        await reverseSale(pool, store, ev.resource_id);
      } else if (REFUND_EVENTS.includes(ev.event)) {
        // Devolución de la plata sin cancelar la orden. order/updated llega por cualquier cambio (envío, notas...):
        // solo se consulta la orden si esa venta tiene puntos vigentes.
        // Igual que las canceladas, vale también para tiendas suspendidas o con el abono impago.
        if (store.status !== 'uninstalled' && store.access_token && await hasCreditedSale(pool, store, ev.resource_id)) {
          const order = await tn.getOrder(storeForAdapter(store), ev.resource_id);
          if (order.cancelled) await reverseSale(pool, store, ev.resource_id);
        }
      } else if (store.status === 'active' && store.access_token && !['churn', 'suspended'].includes(store.tn_subscription)) {
        // Tiendas suspendidas o con el abono impago: las ventas no suman puntos (el evento queda registrado igual).
        if (ev.event === 'order/paid') {
          // El webhook solo trae el id: se pide la orden completa a la API.
          const order = await tn.getOrder(storeForAdapter(store), ev.resource_id);
          if (order.paid && !order.cancelled) {
            const { purchase } = await recordSale(pool, store, { ...order, orderId: order.id, origin: 'online' });
            // La venta ya quedó registrada: si el aviso falla, no se reintenta el webhook.
            if (purchase && avisos) await avisos.porCompra(purchase).catch((e) => log.error('No se pudo avisar la compra', e?.message || e));
          }
        }
      }
      await pool.query(`UPDATE webhook_events SET processed_at = now(), error = NULL WHERE id = $1`, [eventId]);
    } catch (e) {
      await pool.query(`UPDATE webhook_events SET error = $2 WHERE id = $1`, [eventId, String(e.message).slice(0, 500)]);
      throw e;
    }
  }

  // Reintenta eventos que fallaron (por ejemplo, si la API de Tienda Nube estaba caída).
  async function retryPending() {
    const { rows } = await pool.query(
      `SELECT id FROM webhook_events WHERE processed_at IS NULL AND platform = 'tiendanube'
         AND event IN ('order/paid','order/cancelled','order/voided','order/updated','app/uninstalled','app_subscription/updated','app/suspended','app/resumed')
         AND received_at < now() - interval '1 minute' AND received_at > now() - interval '3 days'
       ORDER BY id LIMIT 50`);
    for (const { id } of rows) await processEvent(id).catch(() => {});
  }

  return { router: r, retryPending, processEvent };
}
