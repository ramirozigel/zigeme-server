// Una tienda nueva se suma a una empresa existente solo si el comercio tocó "Vincular otra tienda".
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createPool, migrate } from '../src/db.js';
import { createTiendanube } from '../src/platforms/tiendanube.js';
import { tiendanubeRoutes } from '../src/routes/tiendanube.js';
import { companyRoutes } from '../src/routes/company.js';

const url = process.env.TEST_DATABASE_URL;

test('instalar dos tiendas desde el mismo navegador no las junta', { skip: !url && 'sin TEST_DATABASE_URL' }, async () => {
  const pool = createPool(url);
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await migrate(pool);
  const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s });
  // El "code" simulado es el ID de la tienda.
  const fetchImpl = async (u, opts = {}) => {
    if (u.endsWith('/apps/authorize/token')) return json({ access_token: 'tok', scope: '', user_id: JSON.parse(opts.body).code });
    const [, id] = u.match(/\/(\d+)\/store$/) || [];
    if (id) return json({ name: { es: `Tienda ${id}` }, email: `t${id}@x.com` });
    return json([]);
  };
  const config = { appUrl: 'https://zigeme.test', sessionSecret: 'secreto-de-prueba' };
  const tn = createTiendanube({ appId: '1', clientSecret: 's', apiVersion: '2025-03', userAgent: 'ZIGEME', fetchImpl });
  const app = express();
  app.use(tiendanubeRoutes({ pool, tn, config, log: console }).router);
  app.use('/api/company', companyRoutes({ pool, config }));
  const server = app.listen(0);
  const base = `http://localhost:${server.address().port}`;
  const instalar = async (code, { cookie = '', state = 'azar' } = {}) => {
    const r = await fetch(`${base}/tiendanube/callback?code=${code}&state=${encodeURIComponent(state)}`, { redirect: 'manual', headers: { cookie } });
    assert.equal(r.status, 302);
    return r.headers.get('set-cookie').split(';')[0];
  };
  const empresaDe = async (id) => (await pool.query('SELECT company_id FROM stores WHERE platform_store_id = $1', [id])).rows[0].company_id;
  const tiendasDe = async (cookie) => {
    const { token } = await (await fetch(`${base}/api/company/from-panel`, { method: 'POST', headers: { cookie } })).json();
    const headers = { authorization: `Bearer ${token}` };
    const me = await (await fetch(`${base}/api/company/me`, { headers })).json();
    return { headers, nombres: me.tiendas.map((t) => t.name) };
  };

  try {
    const c1 = await instalar('101');
    // Otro cliente, con la sesión de la primera tienda todavía abierta: empresa propia.
    const c2 = await instalar('202', { cookie: c1 });
    assert.notEqual(await empresaDe('202'), await empresaDe('101'));
    assert.deepEqual((await tiendasDe(c1)).nombres, ['Tienda 101']);
    assert.deepEqual((await tiendasDe(c2)).nombres, ['Tienda 202']);

    // Volver a entrar a la primera, con la sesión de la segunda abierta, no la cambia de empresa.
    const antes = await empresaDe('101');
    await instalar('101', { cookie: c2 });
    assert.equal(await empresaDe('101'), antes);

    // Con "Vincular otra tienda" sí se suma.
    const { headers } = await tiendasDe(c1);
    const { url: link } = await (await fetch(`${base}/api/company/link`, { method: 'POST', headers })).json();
    const aTn = await fetch(base + link, { redirect: 'manual' });
    const state = new URL(aTn.headers.get('location')).searchParams.get('state');
    await instalar('303', { cookie: c1, state });
    assert.deepEqual((await tiendasDe(c1)).nombres, ['Tienda 101', 'Tienda 303']);
  } finally {
    server.close();
    await pool.end();
  }
});
