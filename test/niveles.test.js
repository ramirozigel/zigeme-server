// Niveles de cliente por tienda (Bronce, Gold, Platinum, Zafiro). La parte con base se saltea sin TEST_DATABASE_URL.
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createPool, migrate } from '../src/db.js';
import { apiRoutes } from '../src/routes/api.js';
import { companyRoutes } from '../src/routes/company.js';
import { createMailer } from '../src/core/email.js';
import { sign } from '../src/core/auth.js';
import { nivelPorGasto, validarNiveles } from '../src/core/niveles.js';

const url = process.env.TEST_DATABASE_URL;
const prog = { months: 6, gold: 100000, platinum: 300000, zafiro: 600000 };

test('nivelPorGasto ubica al cliente y dice cuánto le falta', () => {
  assert.deepEqual(nivelPorGasto(0, prog), { nivel: null, siguiente: 'bronce', falta: null });
  assert.deepEqual(nivelPorGasto(1, prog), { nivel: 'bronce', siguiente: 'gold', falta: 99999 });
  assert.deepEqual(nivelPorGasto(100000, prog), { nivel: 'gold', siguiente: 'platinum', falta: 200000 });
  assert.deepEqual(nivelPorGasto(450000, prog), { nivel: 'platinum', siguiente: 'zafiro', falta: 150000 });
  assert.deepEqual(nivelPorGasto(2e6, prog), { nivel: 'zafiro', siguiente: null, falta: null });
  assert.equal(nivelPorGasto(5000, null).nivel, null);
});

test('validarNiveles exige montos crecientes y meses entre 1 y 24', () => {
  assert.ok(validarNiveles({ active: true, ...prog }).programa);
  assert.match(validarNiveles({ ...prog, months: 0 }).error, /meses/);
  assert.match(validarNiveles({ ...prog, months: 25 }).error, /meses/);
  assert.match(validarNiveles({ ...prog, gold: 0 }).error, /Gold/);
  assert.match(validarNiveles({ ...prog, platinum: 100000 }).error, /Platinum/);
  assert.match(validarNiveles({ ...prog, zafiro: 300000 }).error, /Zafiro/);
});

test('niveles de punta a punta', { skip: !url && 'sin TEST_DATABASE_URL' }, async () => {
  const pool = createPool(url);
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await migrate(pool);
  const config = { appUrl: 'https://zigeme.test', sessionSecret: 'secreto-de-prueba' };
  const app = express();
  app.use('/api/company', companyRoutes({ pool, config }));
  app.use('/api', apiRoutes({ pool, config, adapterFor: () => null, mailer: createMailer({}) }));
  const server = app.listen(0);
  const base = `http://localhost:${server.address().port}`;
  try {
    const { rows: [co] } = await pool.query(`INSERT INTO companies (name) VALUES ('Demo') RETURNING id`);
    const { rows: [st] } = await pool.query(
      `INSERT INTO stores (company_id, platform, platform_store_id, name, url) VALUES ($1,'tiendanube','555','Tienda Demo','https://demo.com') RETURNING id`, [co.id]);
    const { rows: [ana] } = await pool.query(
      `INSERT INTO people (email, dni, password_hash, birth_date, email_verified, name) VALUES ('ana@mail.com','30123456','x','1990-01-01',true,'Ana') RETURNING id`);
    const compra = (dias, monto, extra = {}) => pool.query(
      `INSERT INTO purchases (store_id, platform_order_id, origin, buyer_email, person_id, amount, brand_points, zigeme_points, status, created_at)
       VALUES ($1,$2,'online',$3,$4,$5,0,0,$6, now() - make_interval(days => $7))`,
      [st.id, String(Math.random()), extra.email || 'ana@mail.com', extra.person === undefined ? ana.id : extra.person, monto, extra.status || 'credited', dias]);
    await compra(10, 250000);
    await compra(40, 80000);
    await compra(400, 900000);                        // fuera de la ventana de 6 meses
    await compra(5, 500000, { status: 'reversed' });  // cancelada: no cuenta
    await compra(3, 20000, { email: 'beto@mail.com', person: null }); // sin cuenta todavía

    const ca = { authorization: `Bearer ${sign(config.sessionSecret, { companyId: Number(co.id), kind: 'company' }, 600)}`, 'content-type': 'application/json' };
    const pa = { authorization: `Bearer ${sign(config.sessionSecret, { personId: Number(ana.id) }, 600)}` };
    const get = (p, h) => fetch(base + p, { headers: h }).then((r) => r.json());

    // Sin configurar: no hay niveles en ningún lado.
    assert.equal((await get(`/api/company/stores/${st.id}/levels`, ca)).programa, null);
    assert.equal((await get('/api/me/levels', pa)).niveles.length, 0);

    const mal = await fetch(`${base}/api/company/stores/${st.id}/levels`, { method: 'POST', headers: ca, body: JSON.stringify({ active: true, months: 6, gold: 300000, platinum: 300000, zafiro: 600000 }) });
    assert.equal(mal.status, 400);
    const ok = await fetch(`${base}/api/company/stores/${st.id}/levels`, { method: 'POST', headers: ca, body: JSON.stringify({ active: true, ...prog }) });
    assert.equal(ok.status, 200);

    const lv = await get(`/api/company/stores/${st.id}/levels`, ca);
    assert.deepEqual(lv.programa, { active: true, ...prog });
    assert.deepEqual(lv.clientes, { bronce: 1, gold: 0, platinum: 1, zafiro: 0 });

    const { clientes } = await get(`/api/company/stores/${st.id}/customers`, ca);
    const a = clientes.find((c) => c.email === 'ana@mail.com');
    assert.equal(a.gastadoNivel, 330000);
    assert.equal(a.nivel, 'platinum');
    assert.equal(clientes.find((c) => c.email === 'beto@mail.com').nivel, 'bronce');

    const yo = await get('/api/me/levels', pa);
    assert.deepEqual(yo.niveles, [{ storeId: String(st.id), gastado: 330000, nivel: 'platinum', siguiente: 'zafiro', falta: 270000 }]);
    const tienda = (await get('/api/stores')).tiendas[0];
    assert.deepEqual(tienda.niveles, { months: 6, gold: 100000, platinum: 300000, zafiro: 600000 });

    // Apagados: la persona deja de verlos y el panel no muestra nivel.
    await fetch(`${base}/api/company/stores/${st.id}/levels`, { method: 'POST', headers: ca, body: JSON.stringify({ active: false, ...prog }) });
    assert.equal((await get('/api/me/levels', pa)).niveles.length, 0);
    assert.equal((await get('/api/stores')).tiendas[0].niveles, null);
    assert.equal((await get(`/api/company/stores/${st.id}/customers`, ca)).clientes[0].nivel, null);
  } finally {
    server.close();
    await pool.end();
  }
});
