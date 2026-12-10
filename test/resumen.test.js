// Email del día siguiente a cada compra. La parte con base se saltea si no hay TEST_DATABASE_URL.
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createPool, migrate } from '../src/db.js';
import { createMailer } from '../src/core/email.js';
import { enviarResumenesDeCompras, linkDeBaja } from '../src/core/resumenCompras.js';
import { bajaRoutes } from '../src/routes/baja.js';
import { htmlResumen, asuntoResumen } from '../src/core/emailResumen.js';

const url = process.env.TEST_DATABASE_URL;
const config = { appUrl: 'https://zigeme.test', sessionSecret: 'secreto-de-prueba', supportEmail: 'soporte@zigeme.test' };

const ejemplo = (o = {}) => ({
  registrado: true, nombre: 'Ana <b>', tienda: { nombre: 'Tienda Demo', url: 'https://demo.test', color: '#e0553a' },
  sumados: { marca: 25, zigeme: 25 }, saldos: { marca: 120, zigeme: 85 },
  canjeables: [{ titulo: '10% off', puntos: 100, zigeme: false, falta: 0 }],
  proximo: { titulo: 'Envío gratis', puntos: 200, zigeme: false, falta: 80 },
  appLink: 'https://zigeme.test/app', bajaLink: 'https://zigeme.test/baja?t=x', ...o });

test('el email lleva saldos, sumados, premios y baja en un clic', async () => {
  let enviado;
  const mailer = createMailer({ apiKey: 'k', from: 'ZIGEME <hola@zigeme.com.ar>', fetchImpl: async (u, o) => { enviado = JSON.parse(o.body); return new Response('{}') } });
  await mailer.sendResumenCompra('ana@mail.com', ejemplo());
  assert.equal(enviado.subject, 'Sumaste 50 puntos en Tienda Demo y ya podés canjear');
  assert.match(enviado.html, /Ana &lt;b&gt;/);
  assert.match(enviado.html, /Ya podés canjear/);
  assert.match(enviado.html, /Te faltan <b[^>]*>80 puntos/);
  assert.match(enviado.html, /Dejar de recibir estos emails/);
  assert.equal(enviado.headers['List-Unsubscribe'], '<https://zigeme.test/baja?t=x>');
  assert.match(enviado.text, /120 puntos de Tienda Demo y 85 puntos ZIGEME/);
});

test('sin cuenta: invita a registrarse', () => {
  const d = ejemplo({ registrado: false, nombre: null, saldos: { marca: 25, zigeme: 25 }, appLink: 'https://zigeme.test/app#registro' });
  assert.equal(asuntoResumen(d), 'Tenés 50 puntos esperándote en ZIGEME');
  const html = htmlResumen(d);
  assert.match(html, /Crear mi cuenta y cobrar mis puntos/);
  assert.match(html, /app#registro/);
});

test('el diseño sobrevive al filtro de Gmail: fondos con bgcolor, sin "background:" ni opacity', () => {
  for (const html of [htmlResumen(ejemplo()), htmlResumen(ejemplo({ registrado: false }))]) {
    assert.doesNotMatch(html, /background:/);
    assert.doesNotMatch(html, /opacity/);
    assert.doesNotMatch(html, /<(div|span|a)\b[^>]*background/);
    for (const m of html.matchAll(/background-color:(#[0-9a-f]{6})/gi)) assert.ok(html.includes(`bgcolor="${m[1]}"`));
  }
});

test('resúmenes de compra de punta a punta', { skip: !url && 'sin TEST_DATABASE_URL' }, async () => {
  const pool = createPool(url);
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await migrate(pool);
  const enviados = [];
  let falla = false;
  const mailer = { async sendResumenCompra(to, d) { if (falla) throw new Error('caído'); enviados.push({ to, ...d }) } };
  const log = { error() {} };
  const ahora = new Date('2026-12-10T13:00:00Z'); // 10 de Argentina
  const ayer = '2026-12-09T20:00:00Z', hoy = '2026-12-10T12:00:00Z', viejo = '2026-12-01T12:00:00Z';

  const { rows: [t1] } = await pool.query(`INSERT INTO stores (platform, platform_store_id, name, color, status) VALUES ('tiendanube','1','Tienda Uno','#e0553a','active') RETURNING id`);
  const { rows: [t2] } = await pool.query(`INSERT INTO stores (platform, platform_store_id, name, status, purchase_email) VALUES ('tiendanube','2','Tienda Apagada','active',false) RETURNING id`);
  const { rows: [ana] } = await pool.query(`INSERT INTO people (email, dni, name, password_hash, birth_date, email_verified) VALUES ('ana@mail.com','1','Ana Pérez','x','1990-01-01',true) RETURNING id`);
  const { rows: [beto] } = await pool.query(`INSERT INTO people (email, dni, password_hash, birth_date, email_verified) VALUES ('beto@mail.com','2','x','1990-01-01',false) RETURNING id`);
  await pool.query(`INSERT INTO rewards (store_id, title, cost_points, coupon_type, coupon_value) VALUES ($1,'10% off',100,'percentage',10), ($1,'Envío gratis',200,'shipping',null), (NULL,'ZIGEME 5%',50,'percentage',5)`, [t1.id]);
  const compra = async (store, person, email, pts, fecha, estado = 'credited') => {
    const { rows: [c] } = await pool.query(
      `INSERT INTO purchases (store_id, platform_order_id, origin, buyer_email, person_id, amount, brand_points, zigeme_points, status, created_at)
       VALUES ($1, gen_random_uuid()::text, 'online', $2, $3, $4, $5, $5, $6, $7) RETURNING id`, [store, email, person, pts * 1000, pts, estado, fecha]);
    if (person && estado === 'credited') await pool.query(`INSERT INTO point_movements (person_id, store_id, points, reason, purchase_id) VALUES ($1,$2,$3,'purchase',$4), ($1,NULL,$3,'purchase',$4)`, [person, store, pts, c.id]);
  };
  await pool.query(`INSERT INTO point_movements (person_id, store_id, points, reason) VALUES ($1,$2,90,'purchase')`, [ana.id, t1.id]); // saldo anterior
  await compra(t1.id, ana.id, 'ana@mail.com', 25, ayer);
  await compra(t1.id, ana.id, 'ana@mail.com', 5, ayer);     // dos compras ayer: un solo email
  await compra(t1.id, ana.id, 'ana@mail.com', 7, hoy);      // de hoy: mañana
  await compra(t1.id, ana.id, 'ana@mail.com', 9, viejo);    // muy vieja: no
  await compra(t1.id, ana.id, 'ana@mail.com', 4, ayer, 'reversed'); // cancelada: no
  await compra(t2.id, ana.id, 'ana@mail.com', 10, ayer);    // tienda con el email apagado: no
  await compra(t1.id, beto.id, 'beto@mail.com', 10, ayer);  // email sin verificar: no
  await compra(t1.id, null, 'caro@mail.com', 12, ayer);     // sin cuenta: invitación
  await compra(t1.id, null, 'dani@mail.com', 12, ayer);     // se dio de baja: no
  await pool.query(`INSERT INTO email_opt_outs (email) VALUES ('dani@mail.com')`);

  const app = express();
  app.use(bajaRoutes({ pool, config }));
  const server = app.listen(0);
  const base = `http://localhost:${server.address().port}`;
  try {
    // Si el envío falla, la compra queda para la próxima corrida.
    falla = true;
    assert.equal((await enviarResumenesDeCompras({ pool, mailer, config, log, ahora })).enviados, 0);
    falla = false;

    const r = await enviarResumenesDeCompras({ pool, mailer, config, log, ahora });
    assert.equal(r.enviados, 2);
    const a = enviados.find((e) => e.to === 'ana@mail.com');
    assert.equal(a.registrado, true);
    assert.equal(a.nombre, 'Ana');
    assert.deepEqual(a.sumados, { marca: 30, zigeme: 30 });
    assert.equal(a.saldos.marca, 90 + 25 + 5 + 7 + 9); // todo lo acreditado
    assert.deepEqual(a.canjeables.map((w) => w.titulo), ['10% off', 'ZIGEME 5%']);
    assert.equal(a.proximo.titulo, 'Envío gratis');
    const c = enviados.find((e) => e.to === 'caro@mail.com');
    assert.equal(c.registrado, false);
    assert.deepEqual(c.saldos, { marca: 12, zigeme: 12 });
    assert.match(c.appLink, /#registro$/);

    // Segunda corrida el mismo día: no repite.
    assert.equal((await enviarResumenesDeCompras({ pool, mailer, config, log, ahora })).enviados, 0);
    // Al otro día sale la compra de hoy.
    assert.equal((await enviarResumenesDeCompras({ pool, mailer, config, log, ahora: new Date('2026-12-11T13:00:00Z') })).enviados, 1);

    // Baja desde el link del email (y volver a recibirlos).
    const link = new URL(linkDeBaja(config, 'ana@mail.com'));
    assert.match(await (await fetch(base + link.pathname + link.search)).text(), /Dejar de recibir|no quiero recibirlos/);
    assert.equal((await fetch(base + link.pathname + link.search, { method: 'POST', body: 'List-Unsubscribe=One-Click', headers: { 'content-type': 'application/x-www-form-urlencoded' } })).status, 200);
    assert.equal((await pool.query(`SELECT 1 FROM email_opt_outs WHERE email = 'ana@mail.com'`)).rowCount, 1);
    await compra(t1.id, ana.id, 'ana@mail.com', 3, '2026-12-11T15:00:00Z');
    assert.equal((await enviarResumenesDeCompras({ pool, mailer, config, log, ahora: new Date('2026-12-12T13:00:00Z') })).enviados, 0);
    await fetch(base + '/baja/volver' + link.search, { method: 'POST' });
    assert.equal((await pool.query(`SELECT 1 FROM email_opt_outs WHERE email = 'ana@mail.com'`)).rowCount, 0);
    assert.equal((await fetch(base + '/baja?t=trucho')).status, 400);
  } finally {
    server.close();
    await pool.end();
  }
});
