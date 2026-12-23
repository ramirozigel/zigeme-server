// Panel de administrador de ZIGEME (/admin). Solo para los emails cargados en ADMIN_EMAILS.
// - Entrada en dos pasos: email + clave, y después un código de 6 números que llega por email.
//   La clave se crea (o se cambia) con un link que llega por email: nadie la ve ni pasa por un chat.
// - Con ADMIN_HOST (ej. admin.zigeme.com.ar) el panel vive solo en esa dirección.
// - Sesión de 8 horas guardada en la base (se puede cerrar), cookie HttpOnly y SameSite=Strict.
// - Todo lo que hace el administrador queda en admin_audit.
// Funciones: ver todas las tiendas con su pago y actividad, suspender y reactivar,
// entrar como la tienda (solo lectura), y ver socios y movimientos de puntos.
import express from 'express';
import crypto from 'node:crypto';
import { sign, readCookie, hashPassword, checkPassword } from '../core/auth.js';
import { normalizarEmail, normalizarDni } from '../core/points.js';
import { enSegundoPlano } from '../core/background.js';
import { baseUrlFor, crearLinkDeClave, RESET_TTL_MIN } from './password.js';
import { claimPendingPurchases } from '../core/ledger.js';
import { adminCanjesRoutes } from './adminCanjes.js';
import { logoHtml, faviconData } from '../core/marca.js';

export const ADMIN_LINK_MIN = 15;
const SESSION_HOURS = 8;
const SOPORTE_TTL = 3600; // "Entrar como la tienda" dura 1 hora
const COOKIE = 'zg_admin';
const PENDING = 'zg_admin_paso2';
const hash = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');

export function adminEmailsFrom(value) {
  return String(value || '').split(',').map((e) => normalizarEmail(e)).filter(Boolean);
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const nf = (n) => Number(n || 0).toLocaleString('es-AR', { maximumFractionDigits: 0 });
const pesos = (n) => '$ ' + nf(n);
const TZ = 'America/Argentina/Buenos_Aires';
const fecha = (d) => (d ? new Date(d).toLocaleDateString('es-AR', { timeZone: TZ, day: '2-digit', month: '2-digit', year: 'numeric' }) : '—');
const fechaHora = (d) => (d ? new Date(d).toLocaleString('es-AR', { timeZone: TZ, day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—');
const fechaISO = (d) => (d instanceof Date ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` : String(d || '').slice(0, 10));
const hoyAR = () => new Date().toLocaleDateString('en-CA', { timeZone: TZ }); // YYYY-MM-DD

const ESTADO = { active: ['Activa', 'ok'], suspended: ['Suspendida', 'mal'], uninstalled: ['Desinstalada', 'gris'] };
const PAGO = { prueba: 'Período de prueba', al_dia: 'Al día', debe: 'Debe', sin_cargo: 'Sin cargo' };
// Los puntos de una venta anulada van tachados: ya se descontaron.
const puntosVenta = (v, puntos) => (v.status === 'reversed' ? `<s>${nf(puntos)}</s>` : nf(puntos));
const MOTIVO = { purchase: 'Compra', reversal: 'Venta anulada', redemption: 'Canje', redemption_refund: 'Devolución de canje', birthday: 'Cumpleaños', welcome: 'Bienvenida' };
const ACCION = {
  login: 'Entró al panel', password: 'Cambió su clave', logout: 'Salió del panel', suspend: 'Suspendió la tienda', reactivate: 'Reactivó la tienda',
  billing: 'Cambió el pago', impersonate: 'Entró como la tienda', view_person: 'Miró un socio', edit_person: 'Corrigió datos de un socio', send_reset: 'Mandó link para cambiar la clave',
  cancel_redemption: 'Anuló un canje y devolvió los puntos', reject_withdrawal: 'Rechazó un arrepentimiento',
};
const PLATAFORMA = { tiendanube: 'Tienda Nube', shopify: 'Shopify' };

const chip = (txt, tipo) => `<span class="chip ${tipo}">${esc(txt)}</span>`;
function pagoChip(s) {
  const vencido = s.paid_until && String(s.paid_until) < hoyAR();
  if (s.billing_status === 'debe') return chip('Debe', 'mal');
  if (s.billing_status === 'al_dia' && vencido) return chip(`Vencido el ${fecha(s.paid_until + 'T12:00:00')}`, 'mal');
  if (s.billing_status === 'al_dia') return chip(s.paid_until ? `Al día hasta ${fecha(s.paid_until + 'T12:00:00')}` : 'Al día', 'ok');
  return chip(PAGO[s.billing_status] || s.billing_status, 'gris');
}

function layout(title, body, admin) {
  return `<!doctype html><html lang="es"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>${esc(title)} · Administrador · ZIGEME</title>${faviconData}
<link href="https://fonts.googleapis.com/css2?family=Rubik:wght@400;500;700;800&display=swap" rel="stylesheet">
<style>
:root{--amarillo:#ffcf3f;--marino:#22264b;--coral:#e0553a;--gris:#f4f4f6;--linea:#e3e3e8;--suave:#74789a}
*{box-sizing:border-box}body{margin:0;font-family:Rubik,system-ui,sans-serif;background:#fff;color:var(--marino)}
header{background:var(--marino);color:#fff;padding:14px 20px;display:flex;gap:18px;align-items:center;flex-wrap:wrap}
header .logo{font-weight:800;font-size:22px;letter-spacing:1px;display:flex;align-items:center;gap:8px}
header .logo i{font-style:normal;background:var(--amarillo);color:var(--marino);border-radius:8px;padding:2px 8px;font-size:12px;letter-spacing:.5px}
header nav{display:flex;gap:4px;flex:1;flex-wrap:wrap}header nav a{color:#fff;text-decoration:none;padding:6px 12px;border-radius:999px;font-weight:500}
header nav a.on,header nav a:hover{background:rgba(255,255,255,.14)}header .yo{font-size:13px;opacity:.8}
header form{margin:0}header button{background:transparent;border:1px solid rgba(255,255,255,.4);padding:6px 12px}
main{max-width:1120px;margin:0 auto;padding:22px 16px 60px}
h1{font-size:26px;margin:0 0 4px}h2{margin:0 0 12px;font-size:18px}.sub{color:var(--suave);margin:0 0 18px}
section{background:var(--gris);border-radius:16px;padding:18px;margin-bottom:16px}
.kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px;margin-bottom:16px}
.kpi{background:var(--gris);border-radius:16px;padding:14px 16px}.kpi span{font-size:13px;color:var(--suave)}.kpi b{display:block;font-size:24px;margin-top:4px}
.kpi.sol{background:var(--amarillo)}.kpi.sol span{color:var(--marino)}
.tabla{overflow-x:auto}table{width:100%;border-collapse:collapse;font-size:14px;background:#fff;border-radius:12px;overflow:hidden}
td,th{text-align:left;padding:9px 10px;border-bottom:1px solid var(--linea);vertical-align:top}th{font-size:12px;text-transform:uppercase;letter-spacing:.04em;color:var(--suave);font-weight:500}
tr:last-child td{border-bottom:0}td.n{text-align:right;white-space:nowrap}th.n{text-align:right}
a{color:var(--marino)}a.fila{font-weight:700;text-decoration:none}a.fila:hover{text-decoration:underline}
form.linea{display:flex;flex-wrap:wrap;gap:8px;align-items:flex-end}label{display:flex;flex-direction:column;font-size:13px;gap:4px}
input,select,textarea{font:inherit;padding:8px 10px;border:1px solid #cfd0da;border-radius:10px;min-width:120px;background:#fff;color:var(--marino)}
button,.btn{font:inherit;font-weight:500;background:var(--marino);color:#fff;border:0;border-radius:10px;padding:9px 16px;cursor:pointer;text-decoration:none;display:inline-block}
button.peligro{background:var(--coral)}button.sol,.btn.sol{background:var(--amarillo);color:var(--marino)}
.chip{display:inline-block;border-radius:999px;padding:2px 10px;font-size:12px;font-weight:500;white-space:nowrap}
.chip.ok{background:#e7f6ea;color:#1f6b35}.chip.mal{background:#fde7e2;color:#a8361f}.chip.gris{background:#e9e9ee;color:#55597a}
.nota{font-size:13px;color:var(--suave)}.aviso{background:#fff4cc;border-radius:12px;padding:12px 14px;margin-bottom:16px}
.ok-msg{background:#e7f6ea;border-radius:12px;padding:12px 14px;margin-bottom:16px}.error{background:#fde7e2;border-radius:12px;padding:12px 14px;margin-bottom:16px}
.dos{display:grid;grid-template-columns:1fr 1fr;gap:16px}@media(max-width:760px){.dos{grid-template-columns:1fr}}
.acciones{display:flex;flex-wrap:wrap;gap:10px;align-items:center}
.login{max-width:400px;margin:60px auto}.login section{padding:26px}.login input{width:100%}.login button{width:100%;margin-top:12px;padding:12px}
.mas{color:#1f6b35;font-weight:500}.menos{color:#a8361f;font-weight:500}
</style></head><body>
<header><span class="logo">${logoHtml({ size: 22, oscuro: true })} <i>ADMIN</i></span>${admin ? `<nav>
<a href="/admin" class="${title === 'Tiendas' ? 'on' : ''}">Tiendas</a>
<a href="/admin/socios" class="${title === 'Socios' ? 'on' : ''}">Socios</a>
<a href="/admin/canjes" class="${title === 'Canjes' ? 'on' : ''}">Canjes</a>
<a href="/admin/arrepentimientos" class="${title === 'Arrepentimientos' ? 'on' : ''}">Arrepentimientos</a>
<a href="/admin/registro" class="${title === 'Registro' ? 'on' : ''}">Registro</a></nav>
<span class="yo">${esc(admin)}</span><form method="post" action="/admin/salir"><button>Salir</button></form>` : ''}</header>
<main>${body}</main></body></html>`;
}

export function adminRoutes({ pool, config, mailer, log = console, adapterFor = () => null }) {
  const r = express.Router();
  const admins = () => config.adminEmails ?? adminEmailsFrom(process.env.ADMIN_EMAILS);
  const esAdmin = (email) => !!email && admins().includes(normalizarEmail(email));
  // Si está ADMIN_HOST (ej. admin.zigeme.com.ar), el panel solo responde en esa dirección.
  const adminHost = () => (config.adminHost ?? process.env.ADMIN_HOST ?? '').trim().toLowerCase() || null;

  r.get('/', (req, res, next) => (adminHost() && req.get('host') === adminHost() ? res.redirect(302, '/admin') : next()));

  r.use('/admin', express.urlencoded({ extended: false, limit: '20kb' }));
  r.use('/admin', (req, res, next) => {
    if (adminHost() && String(req.get('host')).toLowerCase() !== adminHost()) return res.status(404).send('Not found');
    res.set({
      'Cache-Control': 'no-store',
      'X-Frame-Options': 'DENY',
      'X-Robots-Tag': 'noindex, nofollow',
      // same-origin: el link con el token no se filtra a otros sitios, y el navegador sigue mandando Origin en los formularios.
      'Referrer-Policy': 'same-origin',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src data:; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
    });
    // Los formularios solo se aceptan si vienen de esta misma página (protección CSRF, además de SameSite=Strict).
    if (req.method === 'POST') {
      const origen = req.get('origin') || req.get('referer');
      let host = null; try { host = new URL(origen).host } catch {}
      if (!host || host !== req.get('host')) return res.status(403).send(layout('Panel', '<div class="error">Pedido rechazado.</div>'));
    }
    next();
  });

  const wrap = (fn) => (req, res) => fn(req, res).catch((e) => {
    log.error('Error en el panel de administrador', e);
    res.status(500).send(layout('Error', '<div class="error">Algo salió mal. Probá de nuevo.</div>'));
  });

  async function audit(req, action, { storeId = null, personId = null, detail = null } = {}) {
    await pool.query(
      `INSERT INTO admin_audit (admin_email, action, store_id, person_id, detail, ip) VALUES ($1,$2,$3,$4,$5,$6)`,
      [req.admin, action, storeId, personId, detail, req.ip || null]);
  }

  // Sesión: cookie con un token al azar; en la base se guarda su hash.
  async function sessionEmail(req) {
    const t = readCookie(req, COOKIE);
    if (!t) return null;
    const { rows: [s] } = await pool.query(
      `SELECT email FROM admin_sessions WHERE token_hash = $1 AND closed_at IS NULL AND expires_at > now()`, [hash(t)]);
    // Si el email se saca de ADMIN_EMAILS, la sesión deja de servir en el acto.
    return s && esAdmin(s.email) ? s.email : null;
  }
  const requireAdmin = (fn) => wrap(async (req, res) => {
    req.admin = await sessionEmail(req);
    if (!req.admin) return res.redirect(303, '/admin/entrar');
    return fn(req, res);
  });

  /* ---------- Entrada: email + clave, y después un código que llega por email ---------- */
  const LOCK_FAILS = 8; // intentos fallidos en 15 minutos que bloquean ese email
  const errorMsg = (t) => `<div class="error">${t}</div>`;
  const okMsg = (t) => `<div class="ok-msg">${t}</div>`;
  const linkBase = (req) => (adminHost() ? `https://${adminHost()}` : baseUrlFor(req, config));
  // Links para clientes y comercios: siempre el dominio público (nunca la dirección del panel).
  const publicBase = (req) => (adminHost() ? config.appUrl : baseUrlFor(req, config));
  async function mandarLinkDeClave(req, kind, accountId, email) {
    const link = await crearLinkDeClave(pool, kind, accountId, publicBase(req));
    await mailer.sendReset(email, link, RESET_TTL_MIN);
  }

  function loginPage(msg = '') {
    if (!admins().length) {
      return layout('Entrar', `<div class="login"><section><h1>Panel de administrador</h1>
<p class="sub">Todavía no está configurado. Cargá la variable <b>ADMIN_EMAILS</b> en Vercel con tu email y volvé a publicar.</p></section></div>`);
    }
    return layout('Entrar', `<div class="login"><section><h1>Panel de administrador</h1>
<p class="sub">Entrá con tu email y tu clave. Después te mandamos un código por email.</p>${msg}
<form method="post" action="/admin/entrar">
<label>Email<input name="email" type="email" required autocomplete="username" autofocus></label>
<label style="margin-top:10px">Clave<input name="password" type="password" required autocomplete="current-password"></label>
<button>Seguir</button></form>
<p class="nota" style="margin-top:16px"><a href="/admin/clave">Crear o cambiar mi clave</a></p></section></div>`);
  }
  function codePage(msg = '') {
    return layout('Entrar', `<div class="login"><section><h1>Revisá tu email</h1>
<p class="sub">Te mandamos un código de 6 números. Vence en 10 minutos.</p>${msg}
<form method="post" action="/admin/codigo"><label>Código<input name="code" inputmode="numeric" pattern="[0-9 ]{6,7}" required autocomplete="one-time-code" autofocus></label>
<button class="sol">Entrar al panel</button></form>
<p class="nota" style="margin-top:16px"><a href="/admin/entrar">Volver a empezar</a></p></section></div>`);
  }
  const cookie = (name, value, maxAge) => `${name}=${value}; Path=/admin; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAge}`;

  r.get('/admin/entrar', wrap(async (req, res) => {
    if (await sessionEmail(req)) return res.redirect(303, '/admin');
    res.send(loginPage());
  }));

  // Paso 1: email y clave. Siempre el mismo mensaje de error (no revela qué emails son de administrador).
  r.post('/admin/entrar', wrap(async (req, res) => {
    const email = normalizarEmail(req.body.email);
    const malo = () => res.status(401).send(loginPage(errorMsg('Email o clave incorrectos.')));
    if (!email) return malo();
    const { rows: [f] } = await pool.query(
      `SELECT COUNT(*)::int AS n FROM admin_login_attempts WHERE email = $1 AND NOT ok AND created_at > now() - interval '15 minutes'`, [email]);
    if (f.n >= LOCK_FAILS) return res.status(429).send(loginPage(errorMsg('Demasiados intentos. Esperá 15 minutos y probá de nuevo.')));
    const { rows: [a] } = await pool.query(`SELECT password_hash FROM admin_accounts WHERE email = $1`, [email]);
    const ok = esAdmin(email) && !!a && await checkPassword(String(req.body.password || ''), a.password_hash);
    await pool.query(`INSERT INTO admin_login_attempts (email, ok, ip) VALUES ($1,$2,$3)`, [email, ok, req.ip || null]);
    if (!ok) return malo();
    // Paso 2: código de 6 números por email, atado a este navegador con una cookie temporal.
    const code = String(crypto.randomInt(0, 1e6)).padStart(6, '0');
    const pending = crypto.randomBytes(32).toString('base64url');
    await pool.query(`UPDATE admin_codes SET used_at = now() WHERE email = $1 AND used_at IS NULL`, [email]);
    await pool.query(
      `INSERT INTO admin_codes (email, pending_hash, code_hash, expires_at) VALUES ($1,$2,$3, now() + interval '10 minutes')`,
      [email, hash(pending), hash(code)]);
    await mailer.sendAdminCode(email, code);
    res.setHeader('Set-Cookie', cookie(PENDING, pending, 600));
    res.send(codePage());
  }));

  r.post('/admin/codigo', wrap(async (req, res) => {
    const pending = readCookie(req, PENDING);
    const code = String(req.body.code || '').replace(/\D/g, '');
    const { rows: [c] } = await pool.query(
      `UPDATE admin_codes SET attempts = attempts + 1
       WHERE pending_hash = $1 AND used_at IS NULL AND expires_at > now() AND attempts < 5 RETURNING id, email, code_hash`,
      [hash(pending || '')]);
    if (!c) return res.status(400).send(loginPage(errorMsg('El código venció o se probó demasiadas veces. Entrá de nuevo.')));
    const a = Buffer.from(hash(code)), b = Buffer.from(c.code_hash);
    if (!(a.length === b.length && crypto.timingSafeEqual(a, b))) return res.status(401).send(codePage(errorMsg('Código incorrecto.')));
    const { rowCount } = await pool.query(`UPDATE admin_codes SET used_at = now() WHERE id = $1 AND used_at IS NULL`, [c.id]);
    if (!rowCount || !esAdmin(c.email)) return res.status(400).send(loginPage(errorMsg('Entrá de nuevo.')));
    const token = crypto.randomBytes(32).toString('base64url');
    await pool.query(
      `INSERT INTO admin_sessions (email, token_hash, expires_at) VALUES ($1,$2, now() + ($3 || ' hours')::interval)`,
      [c.email, hash(token), String(SESSION_HOURS)]);
    req.admin = c.email;
    await audit(req, 'login');
    res.setHeader('Set-Cookie', [cookie(COOKIE, token, SESSION_HOURS * 3600), cookie(PENDING, '', 0)]);
    res.redirect(303, '/admin');
  }));

  // Crear o cambiar la clave: llega un link por email (solo a los emails de ADMIN_EMAILS).
  r.get('/admin/clave', wrap(async (req, res) => {
    const t = String(req.query.t || '');
    if (!t) {
      return res.send(layout('Entrar', `<div class="login"><section><h1>Crear o cambiar mi clave</h1>
<p class="sub">Poné tu email de administrador y te mandamos un link para elegir la clave.</p>
<form method="post" action="/admin/clave/pedir"><label>Email<input name="email" type="email" required autocomplete="username" autofocus></label>
<button>Mandarme el link</button></form><p class="nota" style="margin-top:16px"><a href="/admin/entrar">Volver</a></p></section></div>`));
    }
    res.send(layout('Entrar', `<div class="login"><section><h1>Elegí tu clave</h1>
<p class="sub">Mínimo 12 caracteres. Usá una que no uses en otro lado.</p>
<form method="post" action="/admin/clave"><input type="hidden" name="t" value="${esc(t)}">
<label>Clave nueva<input name="password" type="password" minlength="12" required autocomplete="new-password" autofocus></label>
<label style="margin-top:10px">Repetila<input name="password2" type="password" minlength="12" required autocomplete="new-password"></label>
<button class="sol">Guardar clave</button></form></section></div>`));
  }));

  r.post('/admin/clave/pedir', wrap(async (req, res) => {
    const email = normalizarEmail(req.body.email);
    const listo = okMsg(`Si ese email es de un administrador, te mandamos un link. Revisá tu correo: vence en ${ADMIN_LINK_MIN} minutos.`);
    const volver = (m) => res.send(layout('Entrar', `<div class="login"><section><h1>Crear o cambiar mi clave</h1>${m}<p class="nota"><a href="/admin/entrar">Volver</a></p></section></div>`));
    if (!esAdmin(email)) return volver(listo);
    const { rows: [reciente] } = await pool.query(
      `SELECT 1 FROM admin_login_links WHERE email = $1 AND created_at > now() - interval '1 minute'`, [email]);
    if (reciente) return volver(listo);
    const token = crypto.randomBytes(32).toString('base64url');
    await pool.query(`UPDATE admin_login_links SET used_at = now() WHERE email = $1 AND used_at IS NULL`, [email]);
    await pool.query(
      `INSERT INTO admin_login_links (email, token_hash, expires_at) VALUES ($1,$2, now() + ($3 || ' minutes')::interval)`,
      [email, hash(token), String(ADMIN_LINK_MIN)]);
    enSegundoPlano(mailer.sendAdminPasswordLink(email, `${linkBase(req)}/admin/clave?t=${token}`, ADMIN_LINK_MIN), log, 'No se pudo mandar el link de clave del panel');
    volver(listo);
  }));

  r.post('/admin/clave', wrap(async (req, res) => {
    const pw = String(req.body.password || '');
    const t = String(req.body.t || '');
    const otraVez = (m) => res.status(400).send(layout('Entrar', `<div class="login"><section><h1>Elegí tu clave</h1>${errorMsg(m)}
<form method="post" action="/admin/clave"><input type="hidden" name="t" value="${esc(t)}">
<label>Clave nueva<input name="password" type="password" minlength="12" required autocomplete="new-password" autofocus></label>
<label style="margin-top:10px">Repetila<input name="password2" type="password" minlength="12" required autocomplete="new-password"></label>
<button class="sol">Guardar clave</button></form></section></div>`));
    if (pw.length < 12) return otraVez('La clave tiene que tener al menos 12 caracteres.');
    if (pw !== String(req.body.password2 || '')) return otraVez('Las dos claves no son iguales.');
    const { rows: [l] } = await pool.query(
      `UPDATE admin_login_links SET used_at = now()
       WHERE token_hash = $1 AND used_at IS NULL AND expires_at > now() RETURNING email`, [hash(t)]);
    if (!l || !esAdmin(l.email)) return res.status(400).send(loginPage(errorMsg('El link venció o ya se usó. Pedí uno nuevo.')));
    await pool.query(
      `INSERT INTO admin_accounts (email, password_hash) VALUES ($1,$2)
       ON CONFLICT (email) DO UPDATE SET password_hash = EXCLUDED.password_hash, updated_at = now()`,
      [l.email, await hashPassword(pw)]);
    // Cambiar la clave cierra todas las sesiones abiertas.
    await pool.query(`UPDATE admin_sessions SET closed_at = now() WHERE email = $1 AND closed_at IS NULL`, [l.email]);
    req.admin = l.email;
    await audit(req, 'password');
    res.send(loginPage(okMsg('Clave guardada. Ya podés entrar.')));
  }));

  r.post('/admin/salir', wrap(async (req, res) => {
    const t = readCookie(req, COOKIE);
    if (t) {
      const { rows: [s] } = await pool.query(
        `UPDATE admin_sessions SET closed_at = now() WHERE token_hash = $1 AND closed_at IS NULL RETURNING email`, [hash(t)]);
      if (s) { req.admin = s.email; await audit(req, 'logout'); }
    }
    res.setHeader('Set-Cookie', cookie(COOKIE, '', 0));
    res.redirect(303, '/admin/entrar');
  }));

  /* ---------- Tiendas ---------- */
  r.get('/admin', requireAdmin(async (req, res) => {
    const q = String(req.query.q || '').trim().slice(0, 80);
    const estado = ['active', 'suspended', 'uninstalled', 'debe'].includes(req.query.estado) ? req.query.estado : '';
    const { rows: tiendas } = await pool.query(
      `SELECT s.id, s.name, s.url, s.platform, s.status, s.billing_status, to_char(s.paid_until, 'YYYY-MM-DD') AS paid_until,
              s.installed_at, c.name AS empresa, COALESCE(c.login_email, c.email) AS empresa_email,
              (SELECT MAX(created_at) FROM purchases p WHERE p.store_id = s.id) AS ultima_venta,
              (SELECT COALESCE(SUM(amount),0) FROM purchases p WHERE p.store_id = s.id AND p.status = 'credited' AND p.created_at > now() - interval '30 days')::float AS ventas30,
              (SELECT COUNT(*) FROM purchases p WHERE p.store_id = s.id AND p.status = 'credited' AND p.created_at > now() - interval '30 days')::int AS compras30,
              (SELECT COUNT(DISTINCT COALESCE(p.person_id::text, p.buyer_email, p.buyer_dni)) FROM purchases p WHERE p.store_id = s.id AND p.status = 'credited')::int AS socios
       FROM stores s LEFT JOIN companies c ON c.id = s.company_id
       WHERE ($1 = '' OR s.name ILIKE '%' || $1 || '%' OR s.url ILIKE '%' || $1 || '%' OR c.name ILIKE '%' || $1 || '%'
              OR c.email ILIKE '%' || $1 || '%' OR c.login_email ILIKE '%' || $1 || '%' OR s.platform_store_id = $1)
         AND ($2 = '' OR s.status = $2 OR ($2 = 'debe' AND s.status <> 'uninstalled'
              AND (s.billing_status = 'debe' OR (s.billing_status = 'al_dia' AND s.paid_until < $3::date))))
       ORDER BY (s.status = 'active') DESC, (s.status = 'suspended') DESC, lower(s.name) LIMIT 500`, [q, estado, hoyAR()]);
    const { rows: [k] } = await pool.query(
      `SELECT (SELECT COUNT(*) FROM stores WHERE status = 'active')::int AS activas,
              (SELECT COUNT(*) FROM stores WHERE status = 'suspended')::int AS suspendidas,
              (SELECT COUNT(*) FROM stores WHERE status <> 'uninstalled' AND (billing_status = 'debe' OR (billing_status = 'al_dia' AND paid_until < $1::date)))::int AS deben,
              (SELECT COUNT(*) FROM people)::int AS personas,
              (SELECT COALESCE(SUM(amount),0) FROM purchases WHERE status = 'credited' AND created_at > now() - interval '30 days')::float AS ventas30,
              (SELECT COALESCE(SUM(points),0) FROM point_movements WHERE store_id IS NULL)::int AS zigeme`, [hoyAR()]);
    const opt = (v, l) => `<option value="${v}" ${estado === v ? 'selected' : ''}>${l}</option>`;
    res.send(layout('Tiendas', `<h1>Tiendas</h1><p class="sub">Todas las tiendas que instalaron ZIGEME.</p>
<div class="kpis">
<div class="kpi sol"><span>Tiendas activas</span><b>${nf(k.activas)}</b></div>
<div class="kpi"><span>Suspendidas</span><b>${nf(k.suspendidas)}</b></div>
<div class="kpi"><span>Con pago atrasado</span><b>${nf(k.deben)}</b></div>
<div class="kpi"><span>Personas registradas</span><b>${nf(k.personas)}</b></div>
<div class="kpi"><span>Ventas con puntos (30 días)</span><b>${pesos(k.ventas30)}</b></div>
<div class="kpi"><span>Puntos ZIGEME en circulación</span><b>${nf(k.zigeme)}</b></div>
</div>
<section><form class="linea" method="get" action="/admin">
<label>Buscar<input name="q" value="${esc(q)}" placeholder="Nombre, web, email o ID de la tienda" style="min-width:280px"></label>
<label>Mostrar<select name="estado">${opt('', 'Todas')}${opt('active', 'Activas')}${opt('suspended', 'Suspendidas')}${opt('uninstalled', 'Desinstaladas')}${opt('debe', 'Con pago atrasado')}</select></label>
<button>Buscar</button></form></section>
<div class="tabla"><table><tr><th>Tienda</th><th>Empresa</th><th>Estado</th><th>Pago</th><th>Última venta</th><th class="n">Ventas 30 días</th><th class="n">Socios</th></tr>
${tiendas.map((s) => `<tr><td><a class="fila" href="/admin/tiendas/${s.id}">${esc(s.name || 'Sin nombre')}</a><div class="nota">${PLATAFORMA[s.platform] || esc(s.platform)} · desde ${fecha(s.installed_at)}</div></td>
<td>${esc(s.empresa || '—')}<div class="nota">${esc(s.empresa_email || '')}</div></td>
<td>${chip(...ESTADO[s.status])}</td><td>${pagoChip(s)}</td>
<td>${s.ultima_venta ? fecha(s.ultima_venta) : '<span class="nota">Sin ventas</span>'}</td>
<td class="n">${pesos(s.ventas30)}<div class="nota">${nf(s.compras30)} compra${s.compras30 === 1 ? '' : 's'}</div></td><td class="n">${nf(s.socios)}</td></tr>`).join('')
  || '<tr><td colspan="7">No hay tiendas que coincidan.</td></tr>'}
</table></div>`, req.admin));
  }));

  async function storeById(id) {
    const { rows: [s] } = await pool.query(
      `SELECT s.*, to_char(s.paid_until, 'YYYY-MM-DD') AS paid_until, c.name AS empresa, c.email AS empresa_email, c.login_email
       FROM stores s LEFT JOIN companies c ON c.id = s.company_id WHERE s.id = $1`, [Number(req_id(id))]);
    return s || null;
  }
  const req_id = (v) => (/^\d{1,12}$/.test(String(v)) ? v : 0);

  r.get('/admin/tiendas/:id', requireAdmin(async (req, res) => {
    const s = await storeById(req.params.id);
    if (!s) return res.status(404).send(layout('Tiendas', '<div class="error">Esa tienda no existe.</div>', req.admin));
    const { rows: [k] } = await pool.query(
      `SELECT (SELECT COUNT(DISTINCT person_id) FROM purchases WHERE store_id = $1 AND person_id IS NOT NULL AND status = 'credited')::int AS registrados,
              (SELECT COUNT(DISTINCT COALESCE(person_id::text, buyer_email, buyer_dni)) FROM purchases WHERE store_id = $1 AND status = 'credited')::int AS compradores,
              (SELECT COALESCE(SUM(amount),0) FROM purchases WHERE store_id = $1 AND status = 'credited')::float AS ventas,
              (SELECT COALESCE(SUM(amount),0) FROM purchases WHERE store_id = $1 AND status = 'credited' AND created_at > now() - interval '30 days')::float AS ventas30,
              (SELECT COALESCE(SUM(points),0) FROM point_movements WHERE store_id = $1)::int AS puntos,
              (SELECT COUNT(*) FROM redemptions WHERE store_id = $1 AND status = 'issued')::int AS canjes,
              (SELECT MAX(received_at) FROM webhook_events WHERE platform = $2 AND store_ref = $3) AS ultimo_aviso,
              (SELECT COUNT(*) FROM webhook_events WHERE platform = $2 AND store_ref = $3 AND processed_at IS NULL AND error IS NOT NULL)::int AS avisos_con_error`,
      [s.id, s.platform, s.platform_store_id]);
    const { rows: socios } = await pool.query(
      `SELECT p.person_id, COALESCE(pe.name, '') AS name, COALESCE(pe.email, p.buyer_email) AS email, COALESCE(pe.dni, p.buyer_dni) AS dni,
              COUNT(*)::int AS compras, SUM(p.amount)::float AS gastado, MAX(p.created_at) AS ultima,
              CASE WHEN p.person_id IS NULL THEN SUM(p.brand_points)::int
                   ELSE (SELECT COALESCE(SUM(m.points),0)::int FROM point_movements m WHERE m.person_id = p.person_id AND m.store_id = $1) END AS saldo
       FROM purchases p LEFT JOIN people pe ON pe.id = p.person_id
       WHERE p.store_id = $1 AND p.status = 'credited'
         AND COALESCE(p.person_id::text, p.buyer_email, p.buyer_dni) IS NOT NULL -- sin las de cuentas borradas
       GROUP BY p.person_id, COALESCE(pe.name, ''), COALESCE(pe.email, p.buyer_email), COALESCE(pe.dni, p.buyer_dni)
       ORDER BY gastado DESC LIMIT 200`, [s.id]);
    const { rows: ventas } = await pool.query(
      `SELECT p.*, pe.name AS persona FROM purchases p LEFT JOIN people pe ON pe.id = p.person_id
       WHERE p.store_id = $1 ORDER BY p.id DESC LIMIT 30`, [s.id]);
    const { rows: registro } = await pool.query(
      `SELECT a.*, s.name AS tienda, COALESCE(pe.name, pe.email) AS persona FROM admin_audit a
       LEFT JOIN stores s ON s.id = a.store_id LEFT JOIN people pe ON pe.id = a.person_id
       WHERE a.store_id = $1 ORDER BY a.id DESC LIMIT 30`, [s.id]);
    const msg = req.query.ok ? `<div class="ok-msg">${esc(req.query.ok)}</div>` : req.query.error ? `<div class="error">${esc(req.query.error)}</div>` : '';
    const suspendida = s.status === 'suspended';
    const popt = (v) => `<option value="${v}" ${s.billing_status === v ? 'selected' : ''}>${PAGO[v]}</option>`;

    res.send(layout('Tiendas', `${msg}
<p class="nota"><a href="/admin">← Todas las tiendas</a></p>
<h1>${esc(s.name || 'Sin nombre')} ${chip(...ESTADO[s.status])} ${pagoChip(s)}</h1>
<p class="sub">${PLATAFORMA[s.platform] || esc(s.platform)} · ID ${esc(s.platform_store_id)} · ${s.url ? `<a href="${esc(s.url)}" target="_blank" rel="noopener noreferrer">${esc(s.url)}</a> · ` : ''}instalada el ${fecha(s.installed_at)}${s.uninstalled_at ? ` · desinstalada el ${fecha(s.uninstalled_at)}` : ''}<br>
Empresa: <b>${esc(s.empresa || '—')}</b> ${esc(s.login_email || s.empresa_email || '')}</p>
${['churn', 'suspended'].includes(s.tn_subscription) ? `<div class="aviso"><b>Abono de Tienda Nube impago</b> desde el ${fechaHora(s.tn_subscription_at)} (${s.tn_subscription === 'churn' ? 'la suscripción terminó' : 'Tienda Nube suspendió la app'}).<br>Sus ventas no suman puntos y no aparece en la app hasta que vuelva a pagar. Se reactiva sola.</div>` : ''}
${suspendida ? `<div class="aviso"><b>Suspendida el ${fechaHora(s.suspended_at)}</b> · Motivo: ${esc(s.suspended_reason || '—')}<br>Sus ventas no suman puntos, no aparece en la app y sus clientes no pueden canjear. Los datos y los puntos ya ganados se conservan.</div>` : ''}

<div class="kpis">
<div class="kpi sol"><span>Ventas con puntos (30 días)</span><b>${pesos(k.ventas30)}</b></div>
<div class="kpi"><span>Ventas totales</span><b>${pesos(k.ventas)}</b></div>
<div class="kpi"><span>Compradores</span><b>${nf(k.compradores)}</b><span>${nf(k.registrados)} con cuenta ZIGEME</span></div>
<div class="kpi"><span>Puntos de la tienda en circulación</span><b>${nf(k.puntos)}</b></div>
<div class="kpi"><span>Canjes</span><b>${nf(k.canjes)}</b></div>
<div class="kpi"><span>Último aviso de ${PLATAFORMA[s.platform] || 'la plataforma'}</span><b style="font-size:16px">${fechaHora(k.ultimo_aviso)}</b>${k.avisos_con_error ? `<span class="menos">${k.avisos_con_error} con error</span>` : ''}</div>
</div>

<div class="dos">
<section><h2>Soporte</h2>
<p class="nota">Abre el panel del comercio tal como lo ve él, en modo <b>solo lectura</b> y por 1 hora. Queda anotado en el registro.</p>
<div class="acciones">
<form method="post" action="/admin/tiendas/${s.id}/entrar"><button class="sol" ${s.company_id ? '' : 'disabled'}>Entrar como la tienda</button></form>
${s.login_email ? `<form method="post" action="/admin/tiendas/${s.id}/clave"><button>Mandar link para cambiar la clave</button></form>` : ''}
</div>
<p class="nota">${s.login_email ? `El link llega a ${esc(s.login_email)}, vence en 1 hora y sirve una sola vez.` : 'La empresa todavía no creó email y clave: entra desde el admin de Tienda Nube.'}</p>
<h2 style="margin-top:20px">${suspendida ? 'Reactivar' : 'Suspender'}</h2>
${suspendida
    ? `<form class="linea" method="post" action="/admin/tiendas/${s.id}/reactivar"><button>Reactivar la tienda</button></form>
<p class="nota">Vuelve a sumar puntos y a aparecer en la app desde ese momento. Las ventas del tiempo suspendido no suman.</p>`
    : s.status === 'active'
      ? `<form class="linea" method="post" action="/admin/tiendas/${s.id}/suspender">
<label style="flex:1">Motivo<input name="motivo" required maxlength="200" placeholder="Ej.: no pagó el fee de diciembre"></label>
<button class="peligro">Suspender</button></form>
<p class="nota">Deja de sumar puntos y desaparece de la app. No se borra nada y la podés reactivar cuando pague.</p>`
      : '<p class="nota">La app no está instalada en esta tienda.</p>'}
</section>

<section><h2>Pago del fee mensual</h2>
<form method="post" action="/admin/tiendas/${s.id}/pago" style="display:grid;gap:10px">
<label>Estado<select name="estado">${popt('prueba')}${popt('al_dia')}${popt('debe')}${popt('sin_cargo')}</select></label>
<label>Pagado hasta<input name="hasta" type="date" value="${esc(s.paid_until || '')}"></label>
<label>Nota<input name="nota" maxlength="300" value="${esc(s.billing_note || '')}" placeholder="Ej.: paga por transferencia el día 10"></label>
<div><button>Guardar</button></div></form>
<p class="nota">Si está "Al día" y pasa la fecha de "pagado hasta", aparece como vencido.</p></section>
</div>

<section><h2>Socios y compradores (${nf(socios.length)})</h2><div class="tabla"><table>
<tr><th>Cliente</th><th>DNI</th><th class="n">Compras</th><th class="n">Gastado</th><th class="n">Saldo en la tienda</th><th>Última compra</th></tr>
${socios.map((c) => `<tr><td>${c.person_id ? `<a class="fila" href="/admin/socios/${c.person_id}">${esc(c.name || c.email)}</a><div class="nota">${esc(c.name ? c.email : '')}</div>` : `${esc(c.email || '—')}<div class="nota">Sin cuenta ZIGEME (puntos pendientes)</div>`}</td>
<td>${esc(c.dni || '—')}</td><td class="n">${nf(c.compras)}</td><td class="n">${pesos(c.gastado)}</td><td class="n">${nf(c.saldo)} pts</td><td>${fecha(c.ultima)}</td></tr>`).join('')
  || '<tr><td colspan="6">Todavía no hay compras.</td></tr>'}
</table></div></section>

<section><h2>Últimas ventas</h2><div class="tabla"><table>
<tr><th>Fecha</th><th>Origen</th><th>Comprador</th><th class="n">Monto</th><th class="n">Puntos tienda</th><th class="n">Puntos ZIGEME</th><th>Estado</th></tr>
${ventas.map((v) => `<tr><td>${fechaHora(v.created_at)}</td><td>${v.origin === 'online' ? 'Online' : 'Carga manual'}${v.platform_order_id ? `<div class="nota">Orden ${esc(v.platform_order_id)}</div>` : ''}</td>
<td>${v.person_id ? `<a href="/admin/socios/${v.person_id}">${esc(v.persona || v.buyer_email || v.buyer_dni)}</a>` : esc(v.buyer_email || v.buyer_dni || '—')}</td>
<td class="n">${pesos(v.amount)}</td><td class="n">${puntosVenta(v, v.brand_points)}</td><td class="n">${puntosVenta(v, v.zigeme_points)}</td>
<td>${v.status === 'reversed' ? chip('Anulada', 'mal') : v.person_id ? chip('Acreditada', 'ok') : v.buyer_email || v.buyer_dni ? chip('Pendiente de registro', 'gris') : chip('Sin datos', 'gris')}</td></tr>`).join('')
  || '<tr><td colspan="7">Todavía no hay ventas.</td></tr>'}
</table></div></section>

<section><h2>Registro de esta tienda</h2>${tablaRegistro(registro)}</section>`, req.admin));
  }));

  r.post('/admin/tiendas/:id/suspender', requireAdmin(async (req, res) => {
    const motivo = String(req.body.motivo || '').trim().slice(0, 200);
    const id = Number(req_id(req.params.id));
    if (!motivo) return res.redirect(303, `/admin/tiendas/${id}?error=` + encodeURIComponent('Poné el motivo de la suspensión.'));
    const { rowCount } = await pool.query(
      `UPDATE stores SET status = 'suspended', suspended_at = now(), suspended_reason = $2 WHERE id = $1 AND status = 'active'`, [id, motivo]);
    if (rowCount) await audit(req, 'suspend', { storeId: id, detail: { motivo } });
    res.redirect(303, `/admin/tiendas/${id}?ok=` + encodeURIComponent(rowCount ? 'Tienda suspendida.' : 'La tienda no estaba activa.'));
  }));

  r.post('/admin/tiendas/:id/reactivar', requireAdmin(async (req, res) => {
    const id = Number(req_id(req.params.id));
    const { rowCount } = await pool.query(
      `UPDATE stores SET status = 'active', suspended_at = NULL, suspended_reason = NULL WHERE id = $1 AND status = 'suspended'`, [id]);
    if (rowCount) await audit(req, 'reactivate', { storeId: id });
    res.redirect(303, `/admin/tiendas/${id}?ok=` + encodeURIComponent(rowCount ? 'Tienda reactivada.' : 'La tienda no estaba suspendida.'));
  }));

  r.post('/admin/tiendas/:id/pago', requireAdmin(async (req, res) => {
    const id = Number(req_id(req.params.id));
    const estado = Object.hasOwn(PAGO, req.body.estado) ? req.body.estado : null;
    const hasta = /^\d{4}-\d{2}-\d{2}$/.test(req.body.hasta || '') ? req.body.hasta : null;
    const nota = String(req.body.nota || '').trim().slice(0, 300) || null;
    if (!estado) return res.redirect(303, `/admin/tiendas/${id}?error=` + encodeURIComponent('Elegí el estado del pago.'));
    const { rowCount } = await pool.query(
      `UPDATE stores SET billing_status = $2, paid_until = $3, billing_note = $4 WHERE id = $1`, [id, estado, hasta, nota]);
    if (rowCount) await audit(req, 'billing', { storeId: id, detail: { estado, hasta, nota } });
    res.redirect(303, `/admin/tiendas/${id}?ok=` + encodeURIComponent('Pago guardado.'));
  }));

  // Entrar como la tienda: token de empresa marcado como "soporte" (solo lectura, 1 hora).
  r.post('/admin/tiendas/:id/entrar', requireAdmin(async (req, res) => {
    const s = await storeById(req.params.id);
    if (!s?.company_id) return res.redirect(303, `/admin/tiendas/${s?.id || ''}?error=` + encodeURIComponent('La tienda no tiene empresa asociada.'));
    await audit(req, 'impersonate', { storeId: s.id });
    const token = sign(config.sessionSecret, { companyId: Number(s.company_id), kind: 'company', soporte: req.admin }, SOPORTE_TTL);
    res.redirect(303, `/app#soporte=${s.id}:${token}`);
  }));

  /* ---------- Socios ---------- */
  r.get('/admin/socios', requireAdmin(async (req, res) => {
    const q = String(req.query.q || '').trim().slice(0, 80);
    let personas = [], pendientes = [];
    if (q) {
      const dni = normalizarDni(q);
      ({ rows: personas } = await pool.query(
        `SELECT pe.id, pe.name, pe.email, pe.dni, pe.created_at, pe.email_verified,
                (SELECT COALESCE(SUM(points),0) FROM point_movements m WHERE m.person_id = pe.id AND m.store_id IS NULL)::int AS zigeme
         FROM people pe WHERE pe.email ILIKE '%' || $1 || '%' OR pe.name ILIKE '%' || $1 || '%' OR pe.dni = $2
         ORDER BY pe.id DESC LIMIT 50`, [q, dni]));
      ({ rows: pendientes } = await pool.query(
        `SELECT p.*, s.name AS tienda FROM purchases p JOIN stores s ON s.id = p.store_id
         WHERE p.person_id IS NULL AND (p.buyer_email ILIKE '%' || $1 || '%' OR p.buyer_dni = $2)
         ORDER BY p.id DESC LIMIT 50`, [q, dni]));
    }
    res.send(layout('Socios', `<h1>Socios</h1><p class="sub">Buscá una persona para ver sus puntos, movimientos y cupones. Sirve para resolver reclamos.</p>
<section><form class="linea" method="get" action="/admin/socios">
<label>Buscar<input name="q" value="${esc(q)}" placeholder="Email, DNI o nombre" style="min-width:280px" autofocus></label><button>Buscar</button></form></section>
${q ? `<section><h2>Personas con cuenta ZIGEME</h2><div class="tabla"><table>
<tr><th>Persona</th><th>DNI</th><th>Registrada</th><th class="n">Puntos ZIGEME</th></tr>
${personas.map((p) => `<tr><td><a class="fila" href="/admin/socios/${p.id}">${esc(p.name || p.email)}</a><div class="nota">${esc(p.email)}${p.email_verified ? '' : ' · email sin verificar'}</div></td>
<td>${esc(p.dni)}</td><td>${fecha(p.created_at)}</td><td class="n">${nf(p.zigeme)}</td></tr>`).join('') || '<tr><td colspan="4">Nadie con cuenta coincide.</td></tr>'}
</table></div></section>
<section><h2>Compras sin cuenta ZIGEME (puntos pendientes)</h2>
<p class="nota">Compras con ese email o DNI que todavía no tienen una persona registrada. Los puntos se acreditan solos cuando se registra con el mismo email o DNI.</p><div class="tabla"><table>
<tr><th>Fecha</th><th>Tienda</th><th>Email / DNI</th><th class="n">Monto</th><th class="n">Puntos</th><th>Estado</th></tr>
${pendientes.map((v) => `<tr><td>${fechaHora(v.created_at)}</td><td><a href="/admin/tiendas/${v.store_id}">${esc(v.tienda)}</a></td><td>${esc(v.buyer_email || '')} ${esc(v.buyer_dni || '')}</td>
<td class="n">${pesos(v.amount)}</td><td class="n">${puntosVenta(v, v.brand_points)}</td><td>${v.status === 'reversed' ? chip('Anulada', 'mal') : chip('Pendiente', 'gris')}</td></tr>`).join('') || '<tr><td colspan="6">No hay compras pendientes con esos datos.</td></tr>'}
</table></div></section>` : ''}`, req.admin));
  }));

  r.get('/admin/socios/:id', requireAdmin(async (req, res) => {
    const id = Number(req_id(req.params.id));
    const { rows: [p] } = await pool.query(`SELECT * FROM people WHERE id = $1`, [id]);
    if (!p) return res.status(404).send(layout('Socios', '<div class="error">Esa persona no existe.</div>', req.admin));
    await audit(req, 'view_person', { personId: id });
    const { rows: saldos } = await pool.query(
      `SELECT m.store_id, s.name, s.status, SUM(m.points)::int AS saldo, COUNT(*)::int AS movimientos
       FROM point_movements m LEFT JOIN stores s ON s.id = m.store_id WHERE m.person_id = $1
       GROUP BY m.store_id, s.name, s.status ORDER BY m.store_id NULLS FIRST`, [id]);
    const { rows: movs } = await pool.query(
      `SELECT m.*, s.name AS tienda, pu.amount, pu.platform_order_id, pu.origin
       FROM point_movements m LEFT JOIN stores s ON s.id = m.store_id LEFT JOIN purchases pu ON pu.id = m.purchase_id
       WHERE m.person_id = $1 ORDER BY m.id DESC LIMIT 300`, [id]);
    const { rows: cupones } = await pool.query(
      `SELECT r.created_at, s.name AS tienda, w.title, r.coupon_code AS code, r.status, r.used_at, r.cancelled_at, r.error FROM redemptions r
         JOIN rewards w ON w.id = r.reward_id JOIN stores s ON s.id = r.store_id WHERE r.person_id = $1
       UNION ALL
       SELECT c.created_at, s.name, c.pct::int || '% de bienvenida', c.coupon_code, 'issued', c.used_at, NULL, NULL FROM welcome_coupons c
         JOIN stores s ON s.id = c.store_id WHERE c.person_id = $1
       UNION ALL
       SELECT k.created_at, s.name, k.title || ' (tarjeta de sellos)', k.coupon_code, k.status, k.used_at, NULL, NULL FROM stamp_cards k
         JOIN stores s ON s.id = k.store_id WHERE k.person_id = $1
       ORDER BY created_at DESC LIMIT 100`, [id]);
    const { rows: cambios } = await pool.query(
      `SELECT * FROM admin_audit WHERE person_id = $1 AND action = 'edit_person' ORDER BY id DESC LIMIT 20`, [id]);
    const zig = saldos.find((x) => x.store_id == null)?.saldo || 0;
    const msg = req.query.ok ? `<div class="ok-msg">${esc(req.query.ok)}</div>` : req.query.error ? `<div class="error">${esc(req.query.error)}</div>` : '';
    const nombre = (x) => (x.store_id == null ? 'ZIGEME (generales)' : `<a href="/admin/tiendas/${x.store_id}">${esc(x.name || 'Tienda')}</a>${x.status !== 'active' ? ' ' + chip(ESTADO[x.status]?.[0] || x.status, 'gris') : ''}`);
    const estadoCupon = (c) => (c.cancelled_at ? chip(`Anulado el ${fecha(c.cancelled_at)}`, 'gris') : c.status === 'failed' ? chip('Falló', 'mal') : c.status === 'pending' ? chip('Pendiente', 'gris') : c.used_at ? chip(`Usado el ${fecha(c.used_at)}`, 'ok') : chip('Sin usar', 'gris'));
    res.send(layout('Socios', `${msg}<p class="nota"><a href="/admin/socios">← Buscar socios</a></p>
<h1>${esc(p.name || p.email)}</h1>
<p class="sub">${esc(p.email)} ${p.email_verified ? chip('Email verificado', 'ok') : chip('Email sin verificar', 'mal')} · DNI ${esc(p.dni)} · nació el ${fecha(fechaISO(p.birth_date) + 'T12:00:00')} · registrada el ${fecha(p.created_at)}</p>
<div class="kpis"><div class="kpi sol"><span>Puntos ZIGEME</span><b>${nf(zig)}</b></div>
<div class="kpi"><span>Tiendas donde tiene puntos</span><b>${nf(saldos.filter((x) => x.store_id != null).length)}</b></div>
<div class="kpi"><span>Cupones</span><b>${nf(cupones.length)}</b></div></div>
<section><h2>Saldos</h2><div class="tabla"><table><tr><th>Dónde</th><th class="n">Movimientos</th><th class="n">Saldo</th></tr>
${saldos.map((x) => `<tr><td>${nombre(x)}</td><td class="n">${nf(x.movimientos)}</td><td class="n"><b>${nf(x.saldo)} pts</b></td></tr>`).join('') || '<tr><td colspan="3">Todavía no tiene puntos.</td></tr>'}
</table></div></section>
<section><h2>Movimientos de puntos</h2><div class="tabla"><table><tr><th>Fecha</th><th>Dónde</th><th>Motivo</th><th>Detalle</th><th class="n">Puntos</th></tr>
${movs.map((m) => `<tr><td>${fechaHora(m.created_at)}</td><td>${m.store_id == null ? 'ZIGEME' : `<a href="/admin/tiendas/${m.store_id}">${esc(m.tienda || 'Tienda')}</a>`}</td>
<td>${esc(MOTIVO[m.reason] || m.reason)}</td>
<td class="nota">${m.amount != null ? `${m.origin === 'manual' ? 'Carga manual' : 'Compra online'} de ${pesos(m.amount)}${m.platform_order_id ? ` · orden ${esc(m.platform_order_id)}` : ''}` : ''}</td>
<td class="n ${m.points >= 0 ? 'mas' : 'menos'}">${m.points >= 0 ? '+' : ''}${nf(m.points)}</td></tr>`).join('') || '<tr><td colspan="5">Sin movimientos.</td></tr>'}
</table></div></section>
<section><h2>Cupones</h2><div class="tabla"><table><tr><th>Fecha</th><th>Tienda</th><th>Premio</th><th>Código</th><th>Estado</th></tr>
${cupones.map((c) => `<tr><td>${fechaHora(c.created_at)}</td><td>${esc(c.tienda)}</td><td>${esc(c.title)}${c.error ? `<div class="nota">${esc(c.error)}</div>` : ''}</td><td><code>${esc(c.code || '—')}</code></td><td>${estadoCupon(c)}</td></tr>`).join('') || '<tr><td colspan="5">Todavía no canjeó nada.</td></tr>'}
</table></div></section>
<section><h2>Clave</h2>
<p class="nota">Si el cliente no puede entrar, mandale el link para elegir una clave nueva. Llega a ${esc(p.email)}, vence en 1 hora y sirve una sola vez. No ves ni elegís su clave.</p>
<form method="post" action="/admin/socios/${p.id}/clave"><button>Mandar link para cambiar la clave</button></form></section>
<section><h2>Corregir datos</h2>
<p class="nota">Para cuando un cliente llama porque se equivocó al registrarse. Si cambiás el email, tiene que volver a verificarlo en la app y le avisamos al email anterior. Todo queda en el registro.</p>
<form method="post" action="/admin/socios/${p.id}/datos" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:10px;align-items:end">
<label>Nombre<input name="name" maxlength="80" value="${esc(p.name || '')}"></label>
<label>Email<input name="email" type="email" required value="${esc(p.email)}"></label>
<label>DNI<input name="dni" inputmode="numeric" required value="${esc(p.dni)}"></label>
<label>Fecha de nacimiento<input name="birthDate" type="date" required value="${esc(fechaISO(p.birth_date))}"></label>
<label style="grid-column:1/-1">Motivo del cambio<input name="motivo" required maxlength="200" placeholder="Ej.: llamó por teléfono, había puesto mal el DNI"></label>
<div><button>Guardar cambios</button></div></form>
${cambios.length ? `<h2 style="margin-top:20px">Cambios anteriores</h2>${tablaRegistro(cambios)}` : ''}</section>`, req.admin));
  }));

  // Corregir datos de un socio (nombre, email, DNI, fecha de nacimiento).
  r.post('/admin/socios/:id/datos', requireAdmin(async (req, res) => {
    const id = Number(req_id(req.params.id));
    const volver = (k, t) => res.redirect(303, `/admin/socios/${id}?${k}=` + encodeURIComponent(t));
    const { rows: [p] } = await pool.query(`SELECT * FROM people WHERE id = $1`, [id]);
    if (!p) return res.status(404).send(layout('Socios', '<div class="error">Esa persona no existe.</div>', req.admin));
    const name = String(req.body.name || '').trim().slice(0, 80) || null;
    const email = normalizarEmail(req.body.email);
    const dni = normalizarDni(req.body.dni);
    const birthDate = String(req.body.birthDate || '');
    const motivo = String(req.body.motivo || '').trim().slice(0, 200);
    if (!motivo) return volver('error', 'Poné el motivo del cambio.');
    if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return volver('error', 'El email no es válido.');
    if (!dni) return volver('error', 'El DNI no es válido (tiene que tener entre 6 y 9 números).');
    const nac = new Date(birthDate + 'T12:00:00Z');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(birthDate) || isNaN(nac)) return volver('error', 'La fecha de nacimiento no es válida.');
    if ((Date.now() - nac.getTime()) / (365.25 * 86400000) < 18) return volver('error', 'Tiene que ser mayor de 18 años.');

    const antes = { nombre: p.name || '', email: p.email, dni: p.dni, nacimiento: fechaISO(p.birth_date) };
    const despues = { nombre: name || '', email, dni, nacimiento: birthDate };
    const cambios = Object.keys(antes).filter((k) => antes[k] !== despues[k]);
    if (!cambios.length) return volver('ok', 'No había nada para cambiar.');

    const { rows: [otro] } = await pool.query(
      `SELECT id, email = $2 AS mismo_email FROM people WHERE id <> $1 AND (email = $2 OR dni = $3) LIMIT 1`, [id, email, dni]);
    if (otro) return volver('error', `${otro.mismo_email ? 'Ese email' : 'Ese DNI'} ya es de otra cuenta (socio ${otro.id}). Revisá con el cliente antes de cambiarlo.`);

    const cambiaEmail = cambios.includes('email');
    await pool.query(
      `UPDATE people SET name = $2, email = $3, dni = $4, birth_date = $5,
              email_verified = CASE WHEN $6 THEN false ELSE email_verified END WHERE id = $1`,
      [id, name, email, dni, birthDate, cambiaEmail]);
    if (cambiaEmail) await pool.query(`UPDATE email_codes SET used_at = now() WHERE person_id = $1 AND used_at IS NULL`, [id]);
    const detalle = { motivo };
    for (const k of cambios) detalle[k] = `${antes[k] || '(vacío)'} → ${despues[k] || '(vacío)'}`;
    await audit(req, 'edit_person', { personId: id, detail: detalle });

    // Si el DNI corregido tiene compras con puntos pendientes, se acreditan ahora (si el email ya está verificado).
    let recuperadas = 0;
    if (cambios.includes('dni') && !cambiaEmail && p.email_verified) recuperadas = await claimPendingPurchases(pool, id, { email, dni });
    if (cambiaEmail) enSegundoPlano(mailer.sendEmailChanged(p.email, email), log, 'No se pudo avisar el cambio de email');
    volver('ok', 'Datos guardados.'
      + (cambiaEmail ? ' El email nuevo tiene que verificarse: la app le va a pedir el código cuando entre. Le avisamos al email anterior.' : '')
      + (recuperadas ? ` Se acreditaron ${recuperadas} compra${recuperadas === 1 ? '' : 's'} pendiente${recuperadas === 1 ? '' : 's'} con ese DNI.` : ''));
  }));

  r.post('/admin/socios/:id/clave', requireAdmin(async (req, res) => {
    const id = Number(req_id(req.params.id));
    const { rows: [p] } = await pool.query(`SELECT id, email FROM people WHERE id = $1`, [id]);
    if (!p) return res.status(404).send(layout('Socios', '<div class="error">Esa persona no existe.</div>', req.admin));
    try { await mandarLinkDeClave(req, 'person', p.id, p.email); } catch (e) {
      log.error('No se pudo mandar el link de clave', e.message);
      return res.redirect(303, `/admin/socios/${id}?error=` + encodeURIComponent('No se pudo mandar el email. Probá de nuevo en unos minutos.'));
    }
    await audit(req, 'send_reset', { personId: id, detail: { email: p.email } });
    res.redirect(303, `/admin/socios/${id}?ok=` + encodeURIComponent(`Le mandamos el link a ${p.email}. Vence en 1 hora.`));
  }));

  r.post('/admin/tiendas/:id/clave', requireAdmin(async (req, res) => {
    const s = await storeById(req.params.id);
    if (!s) return res.status(404).send(layout('Tiendas', '<div class="error">Esa tienda no existe.</div>', req.admin));
    if (!s.login_email) return res.redirect(303, `/admin/tiendas/${s.id}?error=` + encodeURIComponent('La empresa no tiene email de acceso.'));
    try { await mandarLinkDeClave(req, 'company', s.company_id, s.login_email); } catch (e) {
      log.error('No se pudo mandar el link de clave', e.message);
      return res.redirect(303, `/admin/tiendas/${s.id}?error=` + encodeURIComponent('No se pudo mandar el email. Probá de nuevo en unos minutos.'));
    }
    await audit(req, 'send_reset', { storeId: s.id, detail: { email: s.login_email } });
    res.redirect(303, `/admin/tiendas/${s.id}?ok=` + encodeURIComponent(`Le mandamos el link a ${s.login_email}. Vence en 1 hora.`));
  }));

  /* ---------- Registro ---------- */
  function tablaRegistro(rows) {
    return `<div class="tabla"><table><tr><th>Fecha</th><th>Quién</th><th>Qué</th><th>Sobre</th><th>Detalle</th></tr>
${rows.map((a) => `<tr><td>${fechaHora(a.created_at)}</td><td>${esc(a.admin_email)}</td><td>${esc(ACCION[a.action] || a.action)}</td>
<td>${a.store_id ? `<a href="/admin/tiendas/${a.store_id}">${esc(a.tienda || `Tienda ${a.store_id}`)}</a>` : ''}${a.person_id ? `<a href="/admin/socios/${a.person_id}">${esc(a.persona || `Socio ${a.person_id}`)}</a>` : ''}</td>
<td class="nota">${a.detail ? esc(Object.entries(a.detail).filter(([, v]) => v != null && v !== '').map(([k2, v]) => `${k2}: ${v}`).join(' · ')) : ''}</td></tr>`).join('')
  || '<tr><td colspan="5">Sin acciones registradas.</td></tr>'}</table></div>`;
  }

  r.get('/admin/registro', requireAdmin(async (req, res) => {
    const { rows } = await pool.query(
      `SELECT a.*, s.name AS tienda, COALESCE(pe.name, pe.email) AS persona FROM admin_audit a
       LEFT JOIN stores s ON s.id = a.store_id LEFT JOIN people pe ON pe.id = a.person_id
       ORDER BY a.id DESC LIMIT 300`);
    res.send(layout('Registro', `<h1>Registro</h1><p class="sub">Todo lo que se hizo desde este panel: entradas, suspensiones, cambios de pago, entradas como tienda y socios consultados.</p>
<section>${tablaRegistro(rows)}</section>`, req.admin));
  }));

  adminCanjesRoutes(r, { pool, adapterFor, mailer, log, config, layout, requireAdmin, audit });

  return r;
}
