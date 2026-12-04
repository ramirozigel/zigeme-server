// Panel de administrador: arrepentimientos (aprobar / rechazar) y anular canjes. Se saltea sin TEST_DATABASE_URL.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import express from 'express';
import { createPool, migrate } from '../src/db.js';
import { adminRoutes } from '../src/routes/admin.js';
import { soporteRoutes } from '../src/routes/soporte.js';

const url = process.env.TEST_DATABASE_URL;

test('arrepentimientos y anulación de canjes', { skip: !url && 'sin TEST_DATABASE_URL' }, async () => {
  const pool = createPool(url);
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await migrate(pool);
  const avisos = [];
  const mailer = {
    async sendArrepentimiento() {}, async sendArrepentimientoAck() {},
    async sendArrepentimientoResultado(to, r) { avisos.push({ to, ...r }) },
    async sendCanjeAnulado(to, a) { avisos.push({ to, anulado: true, ...a }) },
  };
  const borrados = [];
  let tiendaFalla = false;
  const adapterFor = () => ({ async deleteCoupon(store, id) { if (tiendaFalla) { const e = new Error('x'); e.status = 500; throw e; } borrados.push(id) } });
  const config = { supportEmail: 'soporte@zigeme.test', adminEmails: ['rami@zigeme.test'], adminHost: '', appUrl: 'https://zigeme.test', sessionSecret: 's' };
  const app = express();
  app.use(adminRoutes({ pool, config, mailer, adapterFor, log: { error() {} } }));
  app.use(soporteRoutes({ pool, config, mailer, log: { error() {} } }));
  const server = app.listen(0);
  const base = `http://localhost:${server.address().port}`;
  const token = 'token-de-prueba';
  await pool.query(`INSERT INTO admin_sessions (email, token_hash, expires_at) VALUES ('rami@zigeme.test',$1, now() + interval '1 hour')`,
    [crypto.createHash('sha256').update(token).digest('hex')]);
  const headers = { cookie: `zg_admin=${token}`, origin: base };
  const get = async (p) => (await fetch(base + p, { headers })).text();
  const post = (p, body) => fetch(base + p, { method: 'POST', redirect: 'manual', headers: { ...headers, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body) });
  const msg = (res) => decodeURIComponent(res.headers.get('location'));
  const saldo = async (personId, storeId) => (await pool.query(
    `SELECT COALESCE(SUM(points),0)::int n FROM point_movements WHERE person_id = $1 AND store_id IS NOT DISTINCT FROM $2`, [personId, storeId])).rows[0].n;

  try {
    const { rows: [s] } = await pool.query(`INSERT INTO stores (platform, platform_store_id, access_token, name, status) VALUES ('tiendanube','1','t','Morph','active') RETURNING id`);
    const { rows: [p] } = await pool.query(`INSERT INTO people (email, dni, password_hash, birth_date, email_verified, name) VALUES ('ana@mail.com','30123456','x','1990-01-01',true,'Ana') RETURNING id`);
    const { rows: [wMarca] } = await pool.query(`INSERT INTO rewards (store_id, title, cost_points, coupon_type, coupon_value) VALUES ($1,'10% off',50,'percentage',10) RETURNING id`, [s.id]);
    const { rows: [wZig] } = await pool.query(`INSERT INTO rewards (store_id, title, cost_points, coupon_type, coupon_value) VALUES (NULL,'Envío ZIGEME',30,'shipping',NULL) RETURNING id`);
    const canje = async (rewardId, code, extra = '') => (await pool.query(
      `INSERT INTO redemptions (person_id, reward_id, store_id, coupon_code, platform_coupon_id, status${extra ? ', used_at' : ''}) VALUES ($1,$2,$3,$4,$5,'issued'${extra ? ', now()' : ''}) RETURNING id`,
      [p.id, rewardId, s.id, code, 'tn-' + code])).rows[0].id;
    const c1 = await canje(wMarca.id, 'ZGMAAA');
    const c2 = await canje(wZig.id, 'ZGMBBB');
    await canje(wMarca.id, 'ZGMUSADO', 'usado');

    // Pedido del cliente por el botón de arrepentimiento.
    await fetch(base + '/arrepentimiento', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ name: 'Ana', email: 'ana@mail.com', coupon: 'ZGMAAA' }) });
    const { rows: [q] } = await pool.query(`SELECT * FROM support_requests`);
    let html = await get('/admin/arrepentimientos');
    assert.match(html, new RegExp(q.code));
    assert.match(html, /En plazo/);
    assert.match(html, /Aprobar y devolver 50 pts/);

    // Si la tienda no deja borrar el cupón, no se devuelven puntos.
    tiendaFalla = true;
    assert.match(msg(await post(`/admin/arrepentimientos/${q.id}/aprobar`, {})), /no dejó borrar/);
    assert.equal(await saldo(p.id, s.id), 0);
    tiendaFalla = false;

    // Aprobar: borra el cupón, devuelve 50 pts de la marca, avisa y queda en el registro.
    assert.match(msg(await post(`/admin/arrepentimientos/${q.id}/aprobar`, {})), /ok=Listo/);
    assert.deepEqual(borrados, ['tn-ZGMAAA']);
    assert.equal(await saldo(p.id, s.id), 50);
    assert.equal(avisos.at(-1).aprobado, true);
    assert.equal(avisos.at(-1).to, 'ana@mail.com');
    assert.equal((await pool.query(`SELECT status FROM support_requests WHERE id = $1`, [q.id])).rows[0].status, 'done');
    assert.ok((await pool.query(`SELECT cancelled_at FROM redemptions WHERE id = $1`, [c1])).rows[0].cancelled_at);
    // Dos veces no devuelve dos veces.
    assert.match(msg(await post(`/admin/canjes/${c1}/anular`, { motivo: 'otra vez' })), /ya estaba anulado/);
    assert.equal(await saldo(p.id, s.id), 50);

    // Canjes: buscar por email y anular un canje de puntos ZIGEME.
    html = await get('/admin/canjes?q=ana%40mail.com');
    assert.match(html, /ZGMBBB/);
    assert.match(html, /ZGMUSADO/);
    assert.match(msg(await post(`/admin/canjes/${c2}/anular`, {})), /motivo/);
    assert.match(msg(await post(`/admin/canjes/${c2}/anular`, { motivo: 'Reclamo por mail', volver: '/admin/canjes?q=ZGMBBB' })), /^\/admin\/canjes\?q=ZGMBBB&ok=/);
    assert.equal(await saldo(p.id, null), 30);
    assert.equal(avisos.at(-1).anulado, true);

    // Un cupón usado no se puede anular.
    const { rows: [usado] } = await pool.query(`SELECT id FROM redemptions WHERE coupon_code = 'ZGMUSADO'`);
    assert.match(msg(await post(`/admin/canjes/${usado.id}/anular`, { motivo: 'x' })), /ya se usó/);

    // Rechazar pide motivo y avisa.
    await fetch(base + '/arrepentimiento', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ name: 'Ana', email: 'ana@mail.com', coupon: 'ZGMUSADO' }) });
    const { rows: [q2] } = await pool.query(`SELECT * FROM support_requests WHERE status = 'open'`);
    assert.match(msg(await post(`/admin/arrepentimientos/${q2.id}/rechazar`, {})), /motivo/);
    assert.match(msg(await post(`/admin/arrepentimientos/${q2.id}/rechazar`, { motivo: 'El cupón ya se usó' })), /rechazado/);
    assert.deepEqual([avisos.at(-1).aprobado, avisos.at(-1).motivo], [false, 'El cupón ya se usó']);

    const acciones = (await pool.query(`SELECT action FROM admin_audit ORDER BY id`)).rows.map((x) => x.action);
    assert.deepEqual(acciones, ['cancel_redemption', 'cancel_redemption', 'reject_withdrawal']);
    assert.match(await get('/admin/registro'), /Anuló un canje/);
  } finally {
    server.close();
    await pool.end();
  }
});
