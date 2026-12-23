// Borrar la cuenta desde la app y desde la web. Se saltea si no hay TEST_DATABASE_URL.
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createPool, migrate } from '../src/db.js';
import { apiRoutes } from '../src/routes/api.js';
import { companyRoutes } from '../src/routes/company.js';
import { borrarCuentaRoutes } from '../src/routes/borrarCuenta.js';
import { createMailer } from '../src/core/email.js';
import { hashPassword, sign } from '../src/core/auth.js';
import { recordSale, reverseSale } from '../src/core/ledger.js';

const url = process.env.TEST_DATABASE_URL;

test('borrar la cuenta de punta a punta', { skip: !url && 'sin TEST_DATABASE_URL' }, async () => {
  const pool = createPool(url);
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await migrate(pool);
  const config = { appUrl: 'https://zigeme.test', sessionSecret: 'secreto-de-prueba' };
  const mailer = createMailer({});
  const avisos = [];
  mailer.sendCuentaBorrada = async (to) => { avisos.push(to) };
  const app = express();
  app.use('/api/company', companyRoutes({ pool, config }));
  app.use('/api', apiRoutes({ pool, config, adapterFor: () => null, mailer }));
  app.use(borrarCuentaRoutes({ pool, config, mailer, log: { error() {} } }));
  const server = app.listen(0);
  const base = `http://localhost:${server.address().port}`;
  const post = (p, body, token) => fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
  const form = (p, body) => fetch(base + p, { method: 'POST', body: new URLSearchParams(body) });
  const uno = async (sql, args) => (await pool.query(sql, args)).rows[0];

  try {
    const emp = await uno(`INSERT INTO companies (name) VALUES ('E') RETURNING id`);
    const store = await uno(`INSERT INTO stores (company_id, platform, platform_store_id, name) VALUES ($1,'tiendanube','1','Uno') RETURNING *`, [emp.id]);
    const alta = async (email, dni) => (await uno(
      `INSERT INTO people (email, dni, name, password_hash, birth_date, email_verified) VALUES ($1,$2,'Ana',$3,'1990-01-01',true) RETURNING id`,
      [email, dni, await hashPassword('clave-buena')])).id;
    const ana = await alta('ana@mail.com', '30123456');
    const beto = await alta('beto@mail.com', '31123456');
    const venta = (orderId, email, dni) => recordSale(pool, store, { orderId, origin: 'online', email, dni, total: 50000, shippingCost: 0, currency: 'ARS' });
    await venta('1', 'ana@mail.com', '30123456');
    await venta('2', 'ana@mail.com', '30123456');
    await venta('3', 'beto@mail.com', '31123456');
    const w = await uno(`INSERT INTO rewards (store_id, title, cost_points, coupon_type, coupon_value) VALUES ($1,'10%',30,'percentage',10) RETURNING id`, [store.id]);
    await pool.query(`INSERT INTO redemptions (person_id, reward_id, store_id, coupon_code, status) VALUES ($1,$2,$3,'ZG-1','issued')`, [ana, w.id, store.id]);
    await pool.query(`INSERT INTO point_movements (person_id, store_id, points, reason) VALUES ($1,$2,-30,'redemption')`, [ana, store.id]);
    await pool.query(`INSERT INTO welcome_coupons (person_id, store_id, coupon_code, pct) VALUES ($1,$2,'ZGMB-1',10)`, [ana, store.id]);
    await pool.query(`INSERT INTO stamp_cards (person_id, store_id, stamps_used, title) VALUES ($1,$2,6,'P')`, [ana, store.id]);
    await pool.query(`INSERT INTO email_codes (person_id, code_hash, expires_at) VALUES ($1,'x',now())`, [ana]);
    await pool.query(`INSERT INTO password_resets (kind, account_id, token_hash, expires_at) VALUES ('person',$1,'p',now()), ('company',$1,'c',now())`, [ana]);
    await pool.query(`INSERT INTO admin_audit (admin_email, action, person_id, detail) VALUES ('a@a','edit_person',$1,'{"email":"ana@mail.com"}')`, [ana]);

    const { token } = await (await post('/api/sessions', { id: 'ana@mail.com', password: 'clave-buena' })).json();

    // Hace falta la sesión y la clave.
    assert.equal((await post('/api/me/delete', { password: 'clave-buena' })).status, 401);
    assert.equal((await post('/api/me/delete', { password: 'otra-clave' }, token)).status, 403);
    assert.equal((await post('/api/me/delete', {}, token)).status, 403);
    assert.ok(await uno(`SELECT 1 FROM people WHERE id = $1`, [ana]));

    assert.equal((await post('/api/me/delete', { password: 'clave-buena' }, token)).status, 200);
    assert.deepEqual(avisos, ['ana@mail.com']);

    // Ningún dato de Ana queda en ninguna tabla; Beto sigue igual.
    const { rows: tablas } = await pool.query(`SELECT table_name AS t FROM information_schema.tables WHERE table_schema = 'public'`);
    for (const { t } of tablas) {
      const { n } = await uno(`SELECT count(*)::int AS n FROM ${t} x WHERE x::text LIKE '%ana@mail.com%' OR x::text LIKE '%30123456%'`);
      assert.equal(n, 0, `quedaron datos en ${t}`);
    }
    assert.equal((await uno(`SELECT count(*)::int AS n FROM password_resets`)).n, 1); // el de la empresa con el mismo número no se toca
    assert.equal((await uno(`SELECT SUM(points)::int AS n FROM point_movements WHERE person_id = $1`, [beto])).n, 100);

    // La sesión vieja no sirve más y no se puede volver a entrar.
    assert.equal((await fetch(base + '/api/me', { headers: { authorization: `Bearer ${token}` } })).status, 401);
    assert.equal((await post('/api/sessions', { id: 'ana@mail.com', password: 'clave-buena' })).status, 401);

    // La tienda conserva sus totales, sin puntos sin canjear de Ana ni un cliente vacío en la lista.
    const ct = sign(config.sessionSecret, { companyId: Number(emp.id), kind: 'company' }, 60);
    const get = async (p) => (await fetch(`${base}/api/company/stores/${store.id}/${p}`, { headers: { authorization: `Bearer ${ct}` } })).json();
    const s = await get('summary');
    assert.equal(s.indicadores.ventas, 150000);
    assert.equal(s.indicadores.puntosCirculacion, 50);
    assert.equal(s.dashboard.actual.canjeados, 30);
    assert.equal(s.dashboard.actual.nuevos, 1);
    assert.equal(s.dashboard.recompra.total, 1);
    assert.deepEqual(s.cupones.map((c) => c.cliente), ['Cuenta borrada', 'Cuenta borrada']);
    assert.deepEqual((await get('customers')).clientes.map((c) => c.email), ['beto@mail.com']);

    // Devolver después una compra de la cuenta borrada no rompe nada.
    assert.deepEqual(await reverseSale(pool, store, '1'), { reversed: true });

    // Si se registra de nuevo, no recupera los puntos viejos.
    const alta2 = await (await post('/api/people', { email: 'ana@mail.com', dni: '30123456', name: 'Ana', password: 'clave-nueva', birthDate: '1990-01-01', acceptsPrivacy: true })).json();
    assert.equal((await (await post('/api/people/verify', { code: alta2.testCode }, alta2.token)).json()).comprasRecuperadas, 0);

    // Web: misma respuesta exista o no la cuenta, y abrir el link no borra nada.
    assert.match(await (await fetch(base + '/borrar-cuenta')).text(), /ZIGEME/);
    assert.equal((await form('/borrar-cuenta', { id: '' })).status, 400);
    assert.doesNotMatch(await (await form('/borrar-cuenta', { id: 'nadie@mail.com' })).text(), /confirmar\?t=/);
    const html = await (await form('/borrar-cuenta', { id: '31.123.456' })).text();
    const t = decodeURIComponent(html.match(/confirmar\?t=([^"]+)"/)[1]);
    assert.doesNotMatch(await (await form('/borrar-cuenta', { id: 'beto@mail.com' })).text(), /confirmar\?t=/); // uno por minuto
    assert.match(await (await fetch(`${base}/borrar-cuenta/confirmar?t=${encodeURIComponent(t)}`)).text(), /beto@mail\.com/);
    assert.ok(await uno(`SELECT 1 FROM people WHERE id = $1`, [beto]));

    // Un token de sesión no sirve como link, ni el link como sesión.
    const sesion = sign(config.sessionSecret, { personId: beto }, 60);
    assert.equal((await form('/borrar-cuenta/confirmar', { t: sesion })).status, 400);
    assert.equal((await fetch(base + '/api/me', { headers: { authorization: `Bearer ${t}` } })).status, 401);

    assert.equal((await form('/borrar-cuenta/confirmar', { t })).status, 200);
    assert.equal(await uno(`SELECT 1 FROM people WHERE id = $1`, [beto]), undefined);
    assert.equal((await form('/borrar-cuenta/confirmar', { t })).status, 400); // un solo uso
    assert.deepEqual(avisos, ['ana@mail.com', 'beto@mail.com']);
  } finally {
    server.close();
    await pool.end();
  }
});
