// Adaptador de Tienda Nube. Shopify tendrá un archivo hermano con las mismas funciones,
// así el resto del servidor (puntos, canjes) no cambia.
// Docs: https://nuvemshop.dev/en-US/api/authentication  (versión de API 2025-03)
import crypto from 'node:crypto';
import { normalizarEmail, normalizarDni } from '../core/points.js';

export const PLATFORM = 'tiendanube';

// Permisos que pide la app. Mantenerlos al mínimo: Tienda Nube lo revisa en la homologación.
// write_coupons incluye read_coupons. read_customers trae el objeto "customer" en la orden.
export const SCOPES = ['read_orders', 'read_customers', 'write_coupons'];

// Eventos que registramos al instalar.
export const WEBHOOK_EVENTS = ['order/paid', 'order/cancelled', 'app/uninstalled'];

export function createTiendanube({ appId, clientSecret, apiVersion, userAgent, fetchImpl = fetch }) {
  const apiBase = (storeId) => `https://api.tiendanube.com/${apiVersion}/${storeId}`;

  async function api(store, method, path, body) {
    const res = await fetchImpl(apiBase(store.platformStoreId) + path, {
      method,
      headers: {
        // La doc oficial usa Authorization; versiones anteriores usaban Authentication. Mandamos ambos.
        Authorization: `Bearer ${store.accessToken}`,
        Authentication: `bearer ${store.accessToken}`,
        'User-Agent': userAgent,
        'Content-Type': 'application/json; charset=utf-8',
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    if (!res.ok) {
      const err = new Error(`Tienda Nube ${method} ${path} respondió ${res.status}: ${text.slice(0, 300)}`);
      err.status = res.status;
      throw err;
    }
    return text ? JSON.parse(text) : {};
  }

  return {
    platform: PLATFORM,

    // Link de instalación (también es el que se muestra en el video de homologación).
    installUrl(state) {
      return `https://www.tiendanube.com/apps/${appId}/authorize?state=${encodeURIComponent(state)}`;
    },

    // Cambia el "code" (vence en 5 minutos) por el token permanente de la tienda.
    async exchangeCode(code) {
      const res = await fetchImpl('https://www.tiendanube.com/apps/authorize/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'User-Agent': userAgent },
        body: JSON.stringify({
          client_id: appId,
          client_secret: clientSecret,
          grant_type: 'authorization_code',
          code,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.access_token) {
        throw new Error(`No se pudo obtener el token de Tienda Nube (${res.status}): ${data.error_description || data.error || 'sin detalle'}`);
      }
      return {
        accessToken: data.access_token,
        platformStoreId: String(data.user_id ?? data.store_id),
        scopes: data.scope || '',
      };
    },

    // Firma de los webhooks: HMAC-SHA256 del cuerpo crudo con el client secret, en hexadecimal.
    verifyWebhook(rawBody, headers) {
      const recibido = String(headers['x-linkedstore-hmac-sha256'] || '');
      if (!recibido) return false;
      const esperado = crypto.createHmac('sha256', clientSecret).update(rawBody).digest('hex');
      const a = Buffer.from(recibido);
      const b = Buffer.from(esperado);
      return a.length === b.length && crypto.timingSafeEqual(a, b);
    },

    async getStoreInfo(store) {
      const s = await api(store, 'GET', '/store');
      const name = typeof s.name === 'object' ? (s.name.es || Object.values(s.name)[0]) : s.name;
      return { name, url: s.url_with_protocol || s.original_domain || null, email: s.email || null };
    },

    // Devuelve la orden en un formato común para todas las plataformas.
    async getOrder(store, orderId) {
      const o = await api(store, 'GET', `/orders/${orderId}`);
      return normalizeOrder(o);
    },

    // Cupón de uso único (max_uses: 1). El código es aleatorio y no adivinable.
    async createCoupon(store, { code, type, value, endDate, firstPurchase = false }) {
      const body = { code, type, max_uses: 1, combines_with_other_discounts: false };
      if (firstPurchase) body.first_consumer_purchase = true;
      if (type !== 'shipping') body.value = Number(value).toFixed(2);
      if (endDate) body.end_date = endDate;
      const c = await api(store, 'POST', '/coupons', body);
      return { id: String(c.id), code: c.code };
    },

    async registerWebhooks(store, baseUrl) {
      const existentes = await api(store, 'GET', '/webhooks');
      const url = `${baseUrl}/webhooks/tiendanube`;
      for (const event of WEBHOOK_EVENTS) {
        const ya = existentes.find((w) => w.event === event);
        if (ya && ya.url === url) continue;
        if (ya) await api(store, 'PUT', `/webhooks/${ya.id}`, { event, url });
        else await api(store, 'POST', '/webhooks', { event, url });
      }
    },
  };
}

export function normalizeOrder(o) {
  return {
    id: String(o.id),
    number: o.number,
    email: normalizarEmail(o.contact_email || o.customer?.email),
    dni: normalizarDni(o.contact_identification || o.customer?.identification),
    total: Number(o.total) || 0,
    shippingCost: Number(o.shipping_cost_customer) || 0,
    currency: o.currency || 'ARS',
    coupons: (Array.isArray(o.coupon) ? o.coupon : []).map((c) => String(c?.code || '').toUpperCase()).filter(Boolean),
    paid: o.payment_status === 'paid',
    cancelled: o.status === 'cancelled' || o.payment_status === 'refunded' || o.payment_status === 'voided',
  };
}
