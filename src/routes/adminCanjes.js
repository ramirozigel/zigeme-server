// Panel de administrador: "Arrepentimientos" (pedidos del botón de arrepentimiento) y "Canjes"
// (buscar cualquier canje y anularlo). Anular = borrar el cupón en la tienda + devolver los puntos + avisar.
// Se monta desde adminRoutes, que le pasa su diseño, el control de acceso y el registro de auditoría.
import { cancelRedemption } from '../core/anulaciones.js';
import { normalizarDni } from '../core/points.js';

const PLAZO_DIAS = 10;
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const nf = (n) => Number(n || 0).toLocaleString('es-AR', { maximumFractionDigits: 0 });
const TZ = 'America/Argentina/Buenos_Aires';
const fechaHora = (d) => (d ? new Date(d).toLocaleString('es-AR', { timeZone: TZ, day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—');
const dias = (d) => Math.floor((Date.now() - new Date(d)) / 864e5);
const chip = (txt, tipo) => `<span class="chip ${tipo}">${esc(txt)}</span>`;

function estadoCanje(c) {
  if (c.cancelled_at) return chip(`Anulado ${fechaHora(c.cancelled_at)}`, 'gris');
  if (c.status === 'failed') return chip('Falló', 'mal');
  if (c.used_at) return chip(`Usado ${fechaHora(c.used_at)}`, 'mal');
  if (c.status === 'pending') return chip('Creándose', 'gris');
  return chip('Sin usar', 'ok');
}
const anulable = (c) => c && !c.cancelled_at && !c.used_at && c.status === 'issued';
const plazo = (c) => { const d = dias(c.created_at); return d <= PLAZO_DIAS ? chip(`En plazo (${d} d)`, 'ok') : chip(`Fuera de plazo (${d} d)`, 'mal'); };
const puntosTxt = (c) => `${nf(c.cost_points)} pts ${c.points_store_id == null ? 'ZIGEME' : 'de la marca'}`;

const CANJE_SQL = `SELECT r.id, r.created_at, r.status, r.used_at, r.cancelled_at, r.cancelled_by, r.cancel_reason, r.coupon_code, r.person_id, r.store_id,
  w.title, w.cost_points, w.store_id AS points_store_id, s.name AS tienda, COALESCE(pe.name, pe.email) AS socio, pe.email, pe.dni
  FROM redemptions r JOIN rewards w ON w.id = r.reward_id JOIN stores s ON s.id = r.store_id JOIN people pe ON pe.id = r.person_id`;

export function adminCanjesRoutes(r, { pool, adapterFor, mailer, log, config, layout, requireAdmin, audit }) {
  const soporte = () => config.supportEmail || 'soporte@zigeme.com.ar';
  const volver = (res, url, tipo, msg) => res.redirect(303, `${url}${url.includes('?') ? '&' : '?'}${tipo}=${encodeURIComponent(msg)}`);
  const mensajes = (req) => (req.query.ok ? `<div class="ok-msg">${esc(req.query.ok)}</div>` : '') + (req.query.error ? `<div class="error">${esc(req.query.error)}</div>` : '');
  const avisar = (fn) => fn().catch((e) => log.error('No se pudo mandar el aviso al cliente', e));

  /* ---------- Arrepentimientos ---------- */
  r.get('/admin/arrepentimientos', requireAdmin(async (req, res) => {
    const todos = req.query.ver === 'todos';
    const { rows } = await pool.query(
      `SELECT q.*, c.id AS canje_id, c.created_at AS canje_fecha, c.status AS canje_status, c.used_at, c.cancelled_at, c.title, c.cost_points, c.points_store_id, c.tienda, c.coupon_code AS canje_cupon, c.person_id
       FROM support_requests q LEFT JOIN (${CANJE_SQL}) c ON c.id = q.redemption_id
       WHERE q.kind = 'arrepentimiento' ${todos ? '' : `AND q.status = 'open'`} ORDER BY q.id DESC LIMIT 200`);
    const fila = (q) => {
      const c = q.canje_id ? { id: q.canje_id, created_at: q.canje_fecha, status: q.canje_status, used_at: q.used_at, cancelled_at: q.cancelled_at, cost_points: q.cost_points, points_store_id: q.points_store_id } : null;
      const canje = c
        ? `<b>${esc(q.title)}</b> · ${esc(q.tienda)}<div><code>${esc(q.canje_cupon)}</code> · ${puntosTxt(c)}</div><div>${estadoCanje(c)} ${plazo(c)}</div>`
        : `<span class="chip mal">Sin canje encontrado</span><div class="nota">Cupón escrito: ${esc(q.coupon_code || '—')} · Tienda: ${esc(q.store_name || '—')}</div>
           <form class="linea" method="post" action="/admin/arrepentimientos/${q.id}/vincular" style="margin-top:6px"><input name="cupon" placeholder="Código del cupón" required><button>Vincular</button></form>`;
      const acciones = q.status !== 'open'
        ? `${chip(q.status === 'done' ? 'Aprobado' : 'Rechazado', q.status === 'done' ? 'ok' : 'gris')}<div class="nota">${esc(q.resolved_by || '')} · ${fechaHora(q.resolved_at)}${q.resolution ? `<br>${esc(q.resolution)}` : ''}</div>`
        : `<div class="acciones">${anulable(c) ? `<form method="post" action="/admin/arrepentimientos/${q.id}/aprobar"><button class="sol">Aprobar y devolver ${nf(c.cost_points)} pts</button></form>` : ''}
           <form class="linea" method="post" action="/admin/arrepentimientos/${q.id}/rechazar"><input name="motivo" placeholder="Motivo del rechazo" required maxlength="300"><button class="peligro">Rechazar</button></form></div>
           ${c && !anulable(c) ? '<div class="nota">No se puede anular: el cupón ya se usó o ya estaba anulado.</div>' : ''}`;
      return `<tr><td>${fechaHora(q.created_at)}<div><code>${esc(q.code)}</code></div></td>
<td>${q.person_id ? `<a class="fila" href="/admin/socios/${q.person_id}">${esc(q.name)}</a>` : `<b>${esc(q.name)}</b>`}<div class="nota">${esc(q.email)}${q.dni ? ` · DNI ${esc(q.dni)}` : ''}</div>${q.detail ? `<div class="nota">“${esc(q.detail)}”</div>` : ''}</td>
<td>${canje}</td><td>${acciones}</td></tr>`;
    };
    res.send(layout('Arrepentimientos', `<h1>Arrepentimientos</h1>
<p class="sub">Pedidos del botón de arrepentimiento. <b>Aprobar</b> borra el cupón en la tienda, devuelve los puntos y le avisa al cliente por email. <b>Rechazar</b> le avisa el motivo. ${todos ? '<a href="/admin/arrepentimientos">Ver solo pendientes</a>' : '<a href="/admin/arrepentimientos?ver=todos">Ver todos</a>'}</p>
${mensajes(req)}<section><div class="tabla"><table><tr><th>Pedido</th><th>Cliente</th><th>Canje</th><th>Qué hacer</th></tr>
${rows.map(fila).join('') || `<tr><td colspan="4">${todos ? 'Todavía no hubo pedidos.' : 'No hay pedidos pendientes.'}</td></tr>`}</table></div></section>`, req.admin));
  }));

  async function pedido(id) {
    const { rows: [q] } = await pool.query(`SELECT * FROM support_requests WHERE id = $1 AND kind = 'arrepentimiento'`, [Number(id)]);
    return q;
  }

  r.post('/admin/arrepentimientos/:id/vincular', requireAdmin(async (req, res) => {
    const q = await pedido(req.params.id);
    const url = '/admin/arrepentimientos';
    if (!q || q.status !== 'open') return volver(res, url, 'error', 'Ese pedido ya no está pendiente.');
    const { rows: [c] } = await pool.query(`SELECT id FROM redemptions WHERE upper(coupon_code) = upper($1)`, [String(req.body.cupon || '').trim()]);
    if (!c) return volver(res, url, 'error', 'No encontramos un canje con ese código de cupón.');
    await pool.query(`UPDATE support_requests SET redemption_id = $2 WHERE id = $1`, [q.id, c.id]);
    volver(res, url, 'ok', `Pedido ${q.code} vinculado al canje.`);
  }));

  r.post('/admin/arrepentimientos/:id/aprobar', requireAdmin(async (req, res) => {
    const q = await pedido(req.params.id);
    const url = '/admin/arrepentimientos';
    if (!q || q.status !== 'open') return volver(res, url, 'error', 'Ese pedido ya no está pendiente.');
    if (!q.redemption_id) return volver(res, url, 'error', 'Primero vinculá el pedido a un canje.');
    let a;
    try { a = await cancelRedemption(pool, adapterFor, { redemptionId: q.redemption_id, admin: req.admin, reason: `Arrepentimiento ${q.code}` }); }
    catch (e) { if (e.status) return volver(res, url, 'error', e.message); throw e; }
    await pool.query(`UPDATE support_requests SET status = 'done', resolved_at = now(), resolved_by = $2, resolution = $3 WHERE id = $1`,
      [q.id, req.admin, `Cupón anulado y ${a.points} pts devueltos`]);
    await audit(req, 'cancel_redemption', { personId: a.personId, storeId: a.storeId, detail: { pedido: q.code, cupon: a.couponCode, puntos: a.points } });
    await avisar(() => mailer.sendArrepentimientoResultado(q.email, { code: q.code, aprobado: true, ...a }, soporte()));
    volver(res, url, 'ok', `Listo: cupón ${a.couponCode} anulado en ${a.storeName}, ${a.points} pts devueltos y aviso enviado a ${q.email}.`);
  }));

  r.post('/admin/arrepentimientos/:id/rechazar', requireAdmin(async (req, res) => {
    const q = await pedido(req.params.id);
    const url = '/admin/arrepentimientos';
    const motivo = String(req.body.motivo || '').trim().slice(0, 300);
    if (!q || q.status !== 'open') return volver(res, url, 'error', 'Ese pedido ya no está pendiente.');
    if (!motivo) return volver(res, url, 'error', 'Escribí el motivo del rechazo: se lo mandamos al cliente.');
    await pool.query(`UPDATE support_requests SET status = 'rejected', resolved_at = now(), resolved_by = $2, resolution = $3 WHERE id = $1`, [q.id, req.admin, motivo]);
    const { rows: [c] } = q.redemption_id ? await pool.query(`SELECT person_id, store_id FROM redemptions WHERE id = $1`, [q.redemption_id]) : { rows: [] };
    await audit(req, 'reject_withdrawal', { personId: c?.person_id ?? null, storeId: c?.store_id ?? null, detail: { pedido: q.code, motivo } });
    await avisar(() => mailer.sendArrepentimientoResultado(q.email, { code: q.code, aprobado: false, motivo }, soporte()));
    volver(res, url, 'ok', `Pedido ${q.code} rechazado. Le avisamos a ${q.email}.`);
  }));

  /* ---------- Canjes: buscar y anular ---------- */
  r.get('/admin/canjes', requireAdmin(async (req, res) => {
    const q = String(req.query.q || '').trim().slice(0, 120);
    let rows = [];
    if (q) {
      const dni = normalizarDni(q);
      ({ rows } = await pool.query(
        `SELECT * FROM (${CANJE_SQL}) c
         WHERE upper(c.coupon_code) = upper($1) OR lower(c.email) = lower($1) OR c.dni = $2
            OR c.tienda ILIKE '%' || $1 || '%' OR c.socio ILIKE '%' || $1 || '%'
         ORDER BY c.id DESC LIMIT 100`, [q, dni]));
    }
    const vuelta = `/admin/canjes?q=${encodeURIComponent(q)}`;
    res.send(layout('Canjes', `<h1>Canjes</h1>
<p class="sub">Buscá un canje por código de cupón, email, DNI, nombre del socio o tienda. <b>Anular</b> borra el cupón en la tienda, devuelve los puntos y le avisa al socio por email.</p>
${mensajes(req)}<section><form class="linea" method="get" action="/admin/canjes"><label>Buscar<input name="q" value="${esc(q)}" placeholder="ZGM…, email, DNI o tienda" autofocus></label><button>Buscar</button></form></section>
${q ? `<section><div class="tabla"><table><tr><th>Fecha</th><th>Socio</th><th>Tienda y premio</th><th>Cupón</th><th>Estado</th><th></th></tr>
${rows.map((c) => `<tr><td>${fechaHora(c.created_at)}</td><td><a class="fila" href="/admin/socios/${c.person_id}">${esc(c.socio)}</a><div class="nota">${esc(c.email || '')}</div></td>
<td>${esc(c.tienda)}<div class="nota">${esc(c.title)} · ${puntosTxt(c)}</div></td><td><code>${esc(c.coupon_code || '—')}</code></td>
<td>${estadoCanje(c)}${c.cancelled_at ? `<div class="nota">${esc(c.cancelled_by || '')}${c.cancel_reason ? ` · ${esc(c.cancel_reason)}` : ''}</div>` : ` ${plazo(c)}`}</td>
<td>${anulable(c) ? `<form class="linea" method="post" action="/admin/canjes/${c.id}/anular"><input type="hidden" name="volver" value="${esc(vuelta)}"><input name="motivo" placeholder="Motivo" required maxlength="300"><button class="peligro">Anular y devolver ${nf(c.cost_points)} pts</button></form>` : ''}</td></tr>`).join('')
  || '<tr><td colspan="6">No encontramos canjes con esa búsqueda.</td></tr>'}</table></div></section>` : ''}`, req.admin));
  }));

  r.post('/admin/canjes/:id/anular', requireAdmin(async (req, res) => {
    const url = String(req.body.volver || '').startsWith('/admin/canjes') ? String(req.body.volver) : '/admin/canjes';
    const motivo = String(req.body.motivo || '').trim().slice(0, 300);
    if (!motivo) return volver(res, url, 'error', 'Escribí el motivo de la anulación.');
    let a;
    try { a = await cancelRedemption(pool, adapterFor, { redemptionId: Number(req.params.id), admin: req.admin, reason: motivo }); }
    catch (e) { if (e.status) return volver(res, url, 'error', e.message); throw e; }
    // Si había un pedido de arrepentimiento abierto para este canje, queda resuelto.
    await pool.query(`UPDATE support_requests SET status = 'done', resolved_at = now(), resolved_by = $2, resolution = $3 WHERE redemption_id = $1 AND status = 'open'`,
      [Number(req.params.id), req.admin, `Anulado desde Canjes: ${motivo}`]);
    await audit(req, 'cancel_redemption', { personId: a.personId, storeId: a.storeId, detail: { cupon: a.couponCode, puntos: a.points, motivo } });
    const { rows: [p] } = await pool.query(`SELECT email FROM people WHERE id = $1`, [a.personId]);
    if (p?.email) await avisar(() => mailer.sendCanjeAnulado(p.email, { ...a, motivo }, soporte()));
    volver(res, url, 'ok', `Listo: cupón ${a.couponCode} anulado en ${a.storeName} y ${a.points} pts devueltos${p?.email ? `. Aviso enviado a ${p.email}` : ''}.`);
  }));
}
