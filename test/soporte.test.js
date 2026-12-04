// Ayuda y botón de arrepentimiento. La parte con base se saltea si no hay TEST_DATABASE_URL.
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createPool, migrate } from '../src/db.js';
import { soporteRoutes, nuevoCodigo } from '../src/routes/soporte.js';
import { createMailer } from '../src/core/email.js';

const url = process.env.TEST_DATABASE_URL;

test('el código de seguimiento tiene formato ARR-XXXXXX', () => {
  assert.match(nuevoCodigo(), /^ARR-[A-HJ-NP-Z2-9]{6}$/);
});

test('el aviso a soporte deja responderle a la persona', async () => {
  let enviado;
  const mailer = createMailer({ apiKey: 'k', from: 'ZIGEME <hola@zigeme.com.ar>', fetchImpl: async (u, o) => { enviado = JSON.parse(o.body); return new Response('{}') } });
  await mailer.sendArrepentimiento('soporte@zigeme.com.ar', { code: 'ARR-ABC234', name: 'Ana <b>', email: 'ana@mail.com', couponCode: 'ZG-1' });
  assert.deepEqual(enviado.to, ['soporte@zigeme.com.ar']);
  assert.equal(enviado.reply_to, 'ana@mail.com');
  assert.match(enviado.subject, /ARR-ABC234/);
  assert.match(enviado.html, /Ana &lt;b&gt;/);
});

test('botón de arrepentimiento de punta a punta', { skip: !url && 'sin TEST_DATABASE_URL' }, async () => {
  const pool = createPool(url);
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await migrate(pool);
  const enviados = [];
  const mailer = {
    async sendArrepentimiento(to, req) { enviados.push({ to, ...req }) },
    async sendArrepentimientoAck(to, code) { enviados.push({ to, code }) },
  };
  const app = express();
  app.use(soporteRoutes({ pool, config: { supportEmail: 'soporte@zigeme.test' }, mailer, log: { error() {} } }));
  const server = app.listen(0);
  const base = `http://localhost:${server.address().port}`;
  const post = (body) => fetch(base + '/arrepentimiento', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body) });

  try {
    const ayuda = await (await fetch(base + '/ayuda')).text();
    assert.match(ayuda, /soporte@zigeme\.test/);
    assert.match(await (await fetch(base + '/arrepentimiento?cupon=ZG-XYZ')).text(), /value="ZG-XYZ"/);

    const { rows: [store] } = await pool.query(`INSERT INTO stores (platform, platform_store_id, access_token, name, status) VALUES ('tiendanube','1','t','Tienda Uno','active') RETURNING id`);
    const { rows: [p] } = await pool.query(`INSERT INTO people (email, dni, password_hash, birth_date, email_verified) VALUES ('ana@mail.com','30123456','x','1990-01-01',true) RETURNING id`);
    const { rows: [w] } = await pool.query(`INSERT INTO rewards (store_id, title, cost_points, coupon_type, coupon_value) VALUES ($1,'10% off',50,'percentage',10) RETURNING id`, [store.id]);
    await pool.query(`INSERT INTO redemptions (person_id, reward_id, store_id, coupon_code, status) VALUES ($1,$2,$3,'ZG-ABC','issued')`, [p.id, w.id, store.id]);

    // Faltan datos: vuelve al formulario con el error.
    let res = await post({ name: 'Ana', email: 'no-es-email' });
    assert.equal(res.status, 400);

    // Pedido válido: código en pantalla, emails a soporte y a la persona, canje encontrado.
    res = await post({ name: 'Ana Pérez', email: 'Ana@Mail.com', coupon: 'zg-abc', detail: 'Me equivoqué de premio' });
    const html = await res.text();
    const code = html.match(/ARR-[A-Z0-9]{6}/)[0];
    assert.equal(enviados.length, 2);
    assert.equal(enviados[0].to, 'soporte@zigeme.test');
    assert.match(enviados[0].canje, /10% off en Tienda Uno .* sin usar/);
    assert.deepEqual(enviados[1], { to: 'ana@mail.com', code });
    const { rows: [sr] } = await pool.query(`SELECT * FROM support_requests WHERE code = $1`, [code]);
    assert.equal(sr.email, 'ana@mail.com');
    assert.ok(sr.redemption_id);

    // Un cupón ajeno no se vincula al pedido.
    enviados.length = 0;
    await post({ name: 'Otro', email: 'otro@mail.com', coupon: 'ZG-ABC' });
    assert.equal(enviados[0].canje, null);

    // Robots (campo trampa) no generan pedidos.
    const antes = (await pool.query('SELECT count(*)::int n FROM support_requests')).rows[0].n;
    await post({ name: 'Bot', email: 'bot@mail.com', coupon: 'X', web: 'spam' });
    assert.equal((await pool.query('SELECT count(*)::int n FROM support_requests')).rows[0].n, antes);
  } finally {
    server.close();
    await pool.end();
  }
});
