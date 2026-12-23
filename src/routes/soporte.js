// Ayuda / soporte y "Botón de arrepentimiento" (Res. 424/2020 de la Secretaría de Comercio Interior).
// /ayuda: cómo contactarnos. /arrepentimiento: formulario sin login para pedir anular un canje.
// Cada pedido queda guardado con un código (ARR-XXXXXX) que se muestra en pantalla y se manda por email.
import express from 'express';
import crypto from 'node:crypto';
import { normalizarEmail, normalizarDni } from '../core/points.js';
import { logoHtml, faviconLinks } from '../core/marca.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const DIAS_ARREPENTIMIENTO = 10; // Ley 24.240 art. 34 y Código Civil y Comercial art. 1110
const MAX_POR_HORA = 5;          // por email, para frenar abusos

export const page = (title, body) => `<!doctype html><html lang="es"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)} · ZIGEME</title>${faviconLinks}
<link href="https://fonts.googleapis.com/css2?family=Rubik:wght@400;500;700&display=swap" rel="stylesheet">
<style>:root{--ink:#22264b;--bg:#fff;--card:#f4f4f6;--line:#cfd0da;--sun:#ffcf3f}@media (prefers-color-scheme:dark){:root{--ink:#f4f3ee;--bg:#12142b;--card:#1d2040;--line:#3a3e66}}
*{box-sizing:border-box}body{margin:0;font-family:Rubik,system-ui,sans-serif;color:var(--ink);background:var(--bg);line-height:1.55}
header{background:var(--sun);color:#22264b;padding:16px 20px;display:flex;justify-content:space-between;align-items:center}
header a{color:#22264b;font-weight:800;font-size:22px;text-decoration:none;letter-spacing:.04em}header>span{font-size:.9rem}
main{max-width:640px;margin:0 auto;padding:20px 16px 60px}h1{font-size:1.6rem;margin:.4em 0}h2{font-size:1.1rem;margin-top:1.4em}
.card{background:var(--card);border-radius:16px;padding:18px;margin:14px 0}a{color:inherit}
form{display:grid;gap:12px}label{display:grid;gap:4px;font-size:.92rem;font-weight:500}.h{font-weight:400;opacity:.7;font-size:.85rem}
input,textarea{font:inherit;padding:10px 12px;border:1px solid var(--line);border-radius:10px;background:var(--bg);color:var(--ink);width:100%}
textarea{min-height:90px}button,.btn{font:inherit;font-weight:700;background:var(--sun);color:#22264b;border:0;border-radius:12px;padding:13px 18px;cursor:pointer;text-decoration:none;display:inline-block;text-align:center}
.nota{font-size:.88rem;opacity:.8}.err{background:#fde2dc;color:#7a1d0c;border-radius:10px;padding:10px 12px}
.code{font-family:'Courier New',monospace;font-size:1.6rem;font-weight:800;letter-spacing:.12em;background:var(--sun);color:#22264b;border-radius:12px;padding:12px;text-align:center}
.trap{position:absolute;left:-9999px}</style></head>
<body><header><a href="/app" aria-label="ZIGEME">${logoHtml({ size: 22 })}</a><span>${esc(title)}</span></header><main>${body}</main></body></html>`;

export function nuevoCodigo() {
  const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // sin 0/O ni 1/I para que no se confundan
  return 'ARR-' + Array.from(crypto.randomBytes(6), (b) => abc[b % abc.length]).join('');
}

export function soporteRoutes({ pool, config, mailer, log }) {
  const r = express.Router();
  const soporte = () => config.supportEmail || 'soporte@zigeme.com.ar';

  r.get('/ayuda', (req, res) => res.send(page('Ayuda', `
<h1>¿Necesitás ayuda?</h1>
<div class="card">
<p>Escribinos a <a href="mailto:${esc(soporte())}"><b>${esc(soporte())}</b></a> y te respondemos por email lo antes posible.</p>
<p class="nota">Contanos tu nombre, tu DNI o el email con el que te registraste y, si es sobre un canje, el código del cupón.</p>
<a class="btn" href="mailto:${esc(soporte())}?subject=${encodeURIComponent('Consulta ZIGEME')}">Escribir a soporte</a>
</div>
<h2>¿Te arrepentiste de un canje?</h2>
<p>Tenés ${DIAS_ARREPENTIMIENTO} días corridos desde el canje para pedir que lo anulemos. Si el cupón no se usó, lo anulamos y te devolvemos los puntos.</p>
<a class="btn" href="/arrepentimiento">Botón de arrepentimiento</a>
<h2>¿Querés borrar tu cuenta?</h2>
<p>Podés hacerlo desde la app, en Cuenta → Borrar mi cuenta, o desde <a href="/borrar-cuenta">esta página</a>.</p>
<h2>¿Tenés una tienda adherida?</h2>
<p>Escribinos al mismo email desde la cuenta con la que instalaste ZIGEME y contanos el nombre de tu tienda.</p>
<h2>Preguntas rápidas</h2>
<ul>
<li><b>No me sumaron puntos de una compra.</b> Revisá que hayas comprado con el mismo email o DNI de tu cuenta ZIGEME. Si igual no aparecen, escribinos con el número de orden.</li>
<li><b>¿Quiero devolver un producto que compré en una tienda?</b> Eso se pide en la tienda donde compraste: cada tienda online tiene su propio botón de arrepentimiento.</li>
<li><b>Olvidé mi clave.</b> En la pantalla de entrada tocá "¿Olvidaste tu clave?".</li>
</ul>
<p class="nota"><a href="/terminos">Términos</a> · <a href="/terminos-comercios">Términos para comercios</a> · <a href="/privacidad">Privacidad</a></p>`)));

  const formulario = (v = {}, err = '') => page('Botón de arrepentimiento', `
<h1>Botón de arrepentimiento</h1>
<p>Si canjeaste puntos por un cupón y te arrepentiste, podés pedir que lo anulemos dentro de los <b>${DIAS_ARREPENTIMIENTO} días corridos</b> desde el canje. No hace falta entrar a tu cuenta.</p>
<p class="nota">Si el cupón todavía no se usó, lo anulamos y te devolvemos los puntos. Si querés devolver un producto que compraste en una tienda, pedilo en el botón de arrepentimiento de esa tienda.</p>
<div class="card">${err ? `<p class="err">${esc(err)}</p>` : ''}
<form method="post" action="/arrepentimiento">
<label>Nombre y apellido<input name="name" required maxlength="120" value="${esc(v.name)}" autocomplete="name"></label>
<label>Email<span class="h">Te mandamos ahí el código de seguimiento</span><input name="email" type="email" required maxlength="160" value="${esc(v.email)}" autocomplete="email"></label>
<label>DNI<input name="dni" inputmode="numeric" maxlength="12" value="${esc(v.dni)}"></label>
<label>Código del cupón<span class="h">Lo ves en Mi cuenta → Mis cupones</span><input name="coupon" maxlength="60" value="${esc(v.coupon)}" style="text-transform:uppercase"></label>
<label>Tienda<input name="store" maxlength="120" value="${esc(v.store)}"></label>
<label>Comentario (opcional)<textarea name="detail" maxlength="2000">${esc(v.detail)}</textarea></label>
<label class="trap" aria-hidden="true">No completar<input name="web" tabindex="-1" autocomplete="off"></label>
<button>Pedir la anulación</button>
</form></div>
<p class="nota">¿Otra consulta? Escribinos a <a href="mailto:${esc(soporte())}">${esc(soporte())}</a>.</p>`);

  r.get('/arrepentimiento', (req, res) => res.send(formulario({ coupon: String(req.query.cupon || '').slice(0, 60) })));

  r.post('/arrepentimiento', express.urlencoded({ extended: false, limit: '20kb' }), async (req, res) => {
    const b = req.body || {};
    const v = {
      name: String(b.name || '').trim().slice(0, 120),
      email: normalizarEmail(b.email),
      dni: normalizarDni(b.dni),
      coupon: String(b.coupon || '').trim().toUpperCase().slice(0, 60),
      store: String(b.store || '').trim().slice(0, 120),
      detail: String(b.detail || '').trim().slice(0, 2000),
    };
    const volver = (msg) => res.status(400).send(formulario({ ...v, email: b.email, dni: b.dni }, msg));
    if (b.web) return res.redirect(303, '/arrepentimiento'); // robot
    if (!v.name || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v.email || '')) return volver('Completá tu nombre y un email válido.');
    if (!v.coupon && !v.dni) return volver('Poné el código del cupón o tu DNI para que encontremos el canje.');

    try {
      const { rows: [{ n }] } = await pool.query(
        `SELECT count(*)::int AS n FROM support_requests WHERE email = $1 AND created_at > now() - interval '1 hour'`, [v.email]);
      if (n >= MAX_POR_HORA) return volver('Ya recibimos varios pedidos desde este email. Esperá un rato o escribinos a ' + soporte() + '.');

      // Buscamos el canje para que soporte lo tenga a mano (no se anula solo: lo revisa una persona).
      let canje = null;
      if (v.coupon) {
        const { rows: [c] } = await pool.query(
          `SELECT r.id, r.created_at, r.used_at, w.title, s.name AS store, p.email, p.dni
           FROM redemptions r JOIN rewards w ON w.id = r.reward_id JOIN stores s ON s.id = r.store_id JOIN people p ON p.id = r.person_id
           WHERE upper(r.coupon_code) = $1 LIMIT 1`, [v.coupon]);
        if (c && (c.email === v.email || (v.dni && c.dni === v.dni))) canje = c;
      }
      const dias = canje ? Math.floor((Date.now() - new Date(canje.created_at)) / 864e5) : null;
      const canjeTxt = canje
        ? `#${canje.id} · ${canje.title} en ${canje.store} · canjeado hace ${dias} día${dias === 1 ? '' : 's'}${dias > DIAS_ARREPENTIMIENTO ? ' (fuera del plazo de 10 días)' : ''} · ${canje.used_at ? 'YA USADO' : 'sin usar'}`
        : null;

      let code;
      for (let i = 0; i < 5 && !code; i++) {
        const intento = nuevoCodigo();
        const { rowCount } = await pool.query(
          `INSERT INTO support_requests (code, kind, name, email, dni, coupon_code, store_name, detail, redemption_id, ip)
           VALUES ($1,'arrepentimiento',$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (code) DO NOTHING`,
          [intento, v.name, v.email, v.dni || null, v.coupon || null, v.store || canje?.store || null, v.detail || null, canje?.id || null, req.ip]);
        if (rowCount) code = intento;
      }
      if (!code) throw new Error('No se pudo generar el código');

      // Los emails no frenan la constancia en pantalla: si fallan, queda guardado y registrado.
      await Promise.allSettled([
        mailer.sendArrepentimiento(soporte(), { code, name: v.name, email: v.email, dni: v.dni, couponCode: v.coupon, storeName: v.store || canje?.store, canje: canjeTxt, detail: v.detail }),
        mailer.sendArrepentimientoAck(v.email, code, soporte()),
      ]).then((rs) => rs.forEach((x) => x.status === 'rejected' && log?.error?.(x.reason)));

      res.send(page('Botón de arrepentimiento', `
<h1>Recibimos tu pedido</h1>
<p>Tu código de seguimiento es:</p><div class="code">${esc(code)}</div>
<div class="card"><p>Te lo mandamos también a <b>${esc(v.email)}</b>. Revisamos el canje y te respondemos por email. Si el cupón no se usó, lo anulamos y te devolvemos los puntos.</p>
<p class="nota">Consultas: <a href="mailto:${esc(soporte())}">${esc(soporte())}</a>, indicando el código.</p></div>
<a class="btn" href="/app">Volver a ZIGEME</a>`));
    } catch (e) {
      log?.error?.(e);
      res.status(500).send(formulario(v, `No pudimos registrar el pedido. Probá de nuevo o escribinos a ${soporte()}.`));
    }
  });

  return r;
}
