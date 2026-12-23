// Panel del comercio. Se entra desde el admin de Tienda Nube (pasa por /tiendanube/callback).
import express from 'express';
import { verify, readCookie } from '../core/auth.js';
import { recordSale } from '../core/ledger.js';
import { enSegundoPlano } from '../core/background.js';
import { normalizarEmail, normalizarDni, PESOS_POR_PUNTO } from '../core/points.js';
import { logoHtml, faviconLinks } from '../core/marca.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pesos = (n) => '$ ' + Number(n).toLocaleString('es-AR', { maximumFractionDigits: 0 });

function layout(title, body) {
  return `<!doctype html><html lang="es"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)} · ZIGEME</title>${faviconLinks}
<link href="https://fonts.googleapis.com/css2?family=Rubik:wght@400;500;700&display=swap" rel="stylesheet">
<style>
:root{--amarillo:#ffcf3f;--marino:#22264b;--coral:#e0553a;--fondo:#fff;--gris:#f4f4f6}
*{box-sizing:border-box}body{margin:0;font-family:Rubik,system-ui,sans-serif;background:var(--fondo);color:var(--marino)}
header{background:var(--amarillo);padding:16px 20px;display:flex;justify-content:space-between;align-items:center}
header b{font-size:22px;letter-spacing:1px}main{max-width:860px;margin:0 auto;padding:20px 16px}
section{background:var(--gris);border-radius:16px;padding:18px;margin-bottom:16px}
h2{margin:0 0 12px;font-size:18px}table{width:100%;border-collapse:collapse;font-size:14px}
td,th{text-align:left;padding:8px 4px;border-bottom:1px solid #e3e3e8}
form{display:flex;flex-wrap:wrap;gap:8px;align-items:flex-end}label{display:flex;flex-direction:column;font-size:13px;gap:4px}
input,select{font:inherit;padding:8px 10px;border:1px solid #cfd0da;border-radius:10px;min-width:120px}
button{font:inherit;font-weight:500;background:var(--marino);color:#fff;border:0;border-radius:10px;padding:9px 16px;cursor:pointer}
.nota{font-size:13px;opacity:.75}.ok{background:#e7f6ea;padding:10px;border-radius:10px;margin-bottom:12px}
</style></head><body><header>${logoHtml({ size: 22 })}<span>${esc(title)}</span></header><main>${body}</main></body></html>`;
}

export function panelRoutes({ pool, config, avisos, log = console }) {
  const r = express.Router();
  r.use(express.urlencoded({ extended: false }));

  async function currentStore(req, res) {
    const s = verify(config.sessionSecret, readCookie(req, 'zg_panel'));
    if (!s) { res.status(401).send(layout('Panel', '<section>Entrá desde el admin de tu tienda, en Mis aplicaciones → ZIGEME.</section>')); return null; }
    const { rows: [store] } = await pool.query(`SELECT * FROM stores WHERE id = $1`, [s.storeId]);
    if (store?.status === 'suspended') { res.status(403).send(layout('Panel', '<section>Tu tienda está suspendida en ZIGEME. Comunicate con nosotros para reactivarla.</section>')); return null; }
    if (store?.status !== 'active') { res.status(403).send(layout('Panel', '<section>La app no está instalada en esta tienda.</section>')); return null; }
    return store;
  }

  r.get('/panel', async (req, res) => {
    const store = await currentStore(req, res); if (!store) return;
    const { rows: ventas } = await pool.query(
      `SELECT * FROM purchases WHERE store_id = $1 ORDER BY id DESC LIMIT 20`, [store.id]);
    const { rows: premios } = await pool.query(
      `SELECT * FROM rewards WHERE store_id = $1 AND active ORDER BY cost_points`, [store.id]);
    const msg = req.query.ok ? `<div class="ok">${esc(req.query.ok)}</div>` : '';
    res.send(layout(store.name || 'Tu tienda', `${msg}
<section><h2>Cómo suman tus clientes</h2>
<p>1 punto cada ${pesos(PESOS_POR_PUNTO)} gastados (igual en todas las marcas). Las ventas online suman puntos de tu tienda y puntos ZIGEME. Las que cargás a mano suman solo puntos de tu tienda.</p></section>

<section><h2>Últimas ventas</h2>
<table><tr><th>Fecha</th><th>Origen</th><th>Comprador</th><th>Monto</th><th>Puntos</th><th>Estado</th></tr>
${ventas.map((v) => `<tr><td>${new Date(v.created_at).toLocaleDateString('es-AR')}</td><td>${v.origin === 'online' ? 'Tienda online' : 'Carga manual'}</td>
<td>${esc(v.buyer_email || v.buyer_dni || '—')}</td><td>${pesos(v.amount)}</td><td>${v.status === 'reversed' ? `<s>${v.brand_points}</s>` : v.brand_points}</td>
<td>${v.status === 'reversed' ? 'Anulada' : v.person_id ? 'Acreditada' : 'Pendiente de registro'}</td></tr>`).join('') || '<tr><td colspan="6">Todavía no hay ventas.</td></tr>'}
</table></section>

<section><h2>Cargar una venta a mano</h2>
<form method="post" action="/panel/ventas">
<label>Email del cliente<input name="email" type="email"></label>
<label>o DNI<input name="dni" inputmode="numeric"></label>
<label>Monto ($)<input name="monto" type="number" min="1" required></label>
<button>Sumar puntos</button></form></section>

<section><h2>Premios de tu tienda</h2>
<table><tr><th>Premio</th><th>Cuesta</th><th>Cupón</th></tr>
${premios.map((p) => `<tr><td>${esc(p.title)}</td><td>${p.cost_points} pts</td><td>${p.coupon_type === 'percentage' ? `${Number(p.coupon_value)}%` : p.coupon_type === 'absolute' ? pesos(p.coupon_value) : 'Envío gratis'}</td></tr>`).join('') || '<tr><td colspan="3">Todavía no creaste premios.</td></tr>'}
</table><br>
<form method="post" action="/panel/premios">
<label>Nombre<input name="title" required placeholder="10% off en tu próxima compra"></label>
<label>Puntos<input name="cost" type="number" min="1" required></label>
<label>Tipo<select name="type"><option value="percentage">% de descuento</option><option value="absolute">$ de descuento</option><option value="shipping">Envío gratis</option></select></label>
<label>Valor<input name="value" type="number" min="0" step="0.01"></label>
<button>Crear premio</button></form>
<p class="nota">Cada canje crea en tu tienda un cupón de uso único que vence a los 30 días.</p></section>

<section><h2>Cupón de bienvenida</h2>
<form method="post" action="/panel/bienvenida">
<label>% para socios ZIGEME que nunca compraron<input name="pct" type="number" min="0" max="90" value="${store.welcome_coupon_pct ?? ''}"></label>
<button>Guardar</button></form></section>

<p class="nota">¿Necesitás ayuda? Escribinos a <a href="mailto:${esc(config.supportEmail || 'soporte@zigeme.com.ar')}">${esc(config.supportEmail || 'soporte@zigeme.com.ar')}</a> · <a href="/ayuda">Ayuda</a> · <a href="/arrepentimiento">Botón de arrepentimiento</a></p>`));
  });

  r.post('/panel/ventas', async (req, res) => {
    const store = await currentStore(req, res); if (!store) return;
    const email = normalizarEmail(req.body.email);
    const dni = normalizarDni(req.body.dni);
    const monto = Number(req.body.monto);
    if ((!email && !dni) || !(monto > 0)) return res.redirect('/panel?ok=' + encodeURIComponent('Completá email o DNI y el monto.'));
    const r2 = await recordSale(pool, store, { origin: 'manual', email, dni, total: monto, currency: 'ARS' });
    res.redirect('/panel?ok=' + encodeURIComponent(r2.pending
      ? 'Venta cargada. Los puntos quedan pendientes hasta que el cliente se registre en ZIGEME.'
      : 'Venta cargada y puntos acreditados.'));
    if (avisos && r2.purchase) enSegundoPlano(avisos.porCompra(r2.purchase), log, 'No se pudo avisar la compra');
  });

  r.post('/panel/premios', async (req, res) => {
    const store = await currentStore(req, res); if (!store) return;
    const { title, cost, type, value } = req.body;
    if (!['percentage', 'absolute', 'shipping'].includes(type)) return res.redirect('/panel');
    await pool.query(
      `INSERT INTO rewards (store_id, title, cost_points, coupon_type, coupon_value) VALUES ($1,$2,$3,$4,$5)`,
      [store.id, String(title).slice(0, 120), Number(cost), type, type === 'shipping' ? null : Number(value)]);
    res.redirect('/panel?ok=' + encodeURIComponent('Premio creado.'));
  });

  r.post('/panel/bienvenida', async (req, res) => {
    const store = await currentStore(req, res); if (!store) return;
    const pct = req.body.pct === '' ? null : Math.min(90, Math.max(0, Number(req.body.pct)));
    await pool.query(`UPDATE stores SET welcome_coupon_pct = $2 WHERE id = $1`, [store.id, pct]);
    res.redirect('/panel?ok=' + encodeURIComponent('Cupón de bienvenida guardado.'));
  });

  return r;
}
