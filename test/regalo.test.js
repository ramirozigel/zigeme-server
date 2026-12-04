// Producto de regalo: la tienda elige del catálogo y el canje crea un cupón limitado a ese producto.
// Se saltea si no hay TEST_DATABASE_URL.
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createPool, migrate } from '../src/db.js';
import { createTiendanube, normalizeProduct } from '../src/platforms/tiendanube.js';
import { apiRoutes } from '../src/routes/api.js';
import { companyRoutes } from '../src/routes/company.js';
import { createMailer } from '../src/core/email.js';
import { sign } from '../src/core/auth.js';

const url = process.env.TEST_DATABASE_URL;

test('normalizeProduct toma nombre, foto, precio más bajo y stock', () => {
  const p = normalizeProduct({ id: 5, name: { es: 'Taza', pt: 'Caneca' }, canonical_url: 'https://t.com/taza', published: true,
    images: [{ src: 'https://img/1.jpg' }], variants: [{ price: '9000.00', promotional_price: '7000.00', stock: 0 }, { price: '8000.00', promotional_price: null, stock: null }] });
  assert.deepEqual(p, { id: '5', name: 'Taza', image: 'https://img/1.jpg', url: 'https://t.com/taza', price: 7000, inStock: true, published: true });
  assert.equal(normalizeProduct({ id: 6, name: 'X', variants: [{ price: '10', stock: 0 }] }).inStock, false);
});

test('producto de regalo de punta a punta', { skip: !url && 'sin TEST_DATABASE_URL' }, async () => {
  const pool = createPool(url);
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await migrate(pool);

  const llamadas = [];
  let stock = 3;
  let permiso = true;
  const taza = () => ({ id: 321, name: { es: 'Taza ZIGEME' }, canonical_url: 'https://demo.mitiendanube.com/productos/taza', published: true,
    images: [{ src: 'https://img/taza.jpg' }], variants: [{ price: '12000.00', promotional_price: '0.00', stock }] });
  const fakeFetch = async (u, opts = {}) => {
    llamadas.push({ u, method: opts.method || 'GET', body: opts.body });
    const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s });
    if (!permiso && u.includes('/products')) return json({ code: 403, message: 'Forbidden' }, 403);
    if (u.includes('/555/products?')) return u.includes('q=nada') ? json([], 404) : json([taza()]);
    if (u.endsWith('/555/products/321')) return json(taza());
    if (u.endsWith('/555/products/999')) return json({ code: 404 }, 404);
    if (u.endsWith('/555/coupons')) return json({ id: 88, code: JSON.parse(opts.body).code }, 201);
    return json({ error: 'no simulado ' + u }, 404);
  };
  const config = { appUrl: 'https://zigeme.test', sessionSecret: 'secreto-de-prueba' };
  const tn = createTiendanube({ appId: '1', clientSecret: 'app-secret', apiVersion: '2025-03', userAgent: 'ZIGEME (t@t.com)', fetchImpl: fakeFetch });
  const app = express();
  app.use('/api/company', companyRoutes({ pool, config, adapterFor: () => tn }));
  app.use('/api', apiRoutes({ pool, config, adapterFor: () => tn, mailer: createMailer({}) }));
  const server = app.listen(0);
  const base = `http://localhost:${server.address().port}`;

  try {
    const { rows: [co] } = await pool.query(`INSERT INTO companies (name) VALUES ('Demo') RETURNING id`);
    const { rows: [st] } = await pool.query(
      `INSERT INTO stores (company_id, platform, platform_store_id, name, url, access_token) VALUES ($1,'tiendanube','555','Tienda Demo','https://demo.mitiendanube.com','tok') RETURNING id`, [co.id]);
    const { rows: [pe] } = await pool.query(
      `INSERT INTO people (email, dni, password_hash, birth_date, email_verified) VALUES ('ana@mail.com','30123456','x','1990-01-01',true) RETURNING id`);
    await pool.query(`INSERT INTO point_movements (person_id, store_id, points, reason) VALUES ($1,$2,250,'purchase')`, [pe.id, st.id]);
    const ca = { authorization: `Bearer ${sign(config.sessionSecret, { companyId: Number(co.id), kind: 'company' }, 600)}`, 'content-type': 'application/json' };
    const pa = { authorization: `Bearer ${sign(config.sessionSecret, { personId: Number(pe.id) }, 600)}`, 'content-type': 'application/json' };

    // Catálogo con buscador
    const cat = await (await fetch(`${base}/api/company/stores/${st.id}/products?q=taza`, { headers: ca })).json();
    assert.equal(cat.productos[0].name, 'Taza ZIGEME');
    assert.match(llamadas.at(-1).u, /\/products\?per_page=30&page=1&published=true&q=taza$/);
    assert.deepEqual((await (await fetch(`${base}/api/company/stores/${st.id}/products?q=nada`, { headers: ca })).json()).productos, []);

    // Crear el premio
    assert.equal((await fetch(`${base}/api/company/stores/${st.id}/rewards`, { method: 'POST', headers: ca, body: JSON.stringify({ type: 'product', productId: '999', cost: 100 }) })).status, 404);
    const nr = await fetch(`${base}/api/company/stores/${st.id}/rewards`, { method: 'POST', headers: ca, body: JSON.stringify({ type: 'product', productId: '321', cost: 120 }) });
    assert.equal(nr.status, 201);
    const { premios } = await (await fetch(`${base}/api/rewards`)).json();
    assert.equal(premios[0].title, 'Taza ZIGEME de regalo');
    assert.equal(premios[0].product_image, 'https://img/taza.jpg');
    assert.equal(premios[0].product_price, 12000);

    // Canje: cupón de monto fijo = precio de hoy, limitado al producto
    stock = 2;
    const canje = await fetch(`${base}/api/redemptions`, { method: 'POST', headers: pa, body: JSON.stringify({ rewardId: premios[0].id }) });
    assert.equal(canje.status, 201);
    const c = await canje.json();
    assert.equal(c.storeUrl, 'https://demo.mitiendanube.com/productos/taza');
    assert.equal(c.product.name, 'Taza ZIGEME');
    const cuerpo = JSON.parse(llamadas.find((l) => l.u.endsWith('/coupons')).body);
    assert.deepEqual({ type: cuerpo.type, value: cuerpo.value, products: cuerpo.products, max_uses: cuerpo.max_uses },
      { type: 'absolute', value: '12000.00', products: [321], max_uses: 1 });
    const { cupones } = await (await fetch(`${base}/api/me/coupons`, { headers: pa })).json();
    assert.equal(cupones[0].storeUrl, 'https://demo.mitiendanube.com/productos/taza');

    // Sin stock: no crea cupón y devuelve los puntos
    stock = 0;
    const sin = await fetch(`${base}/api/redemptions`, { method: 'POST', headers: pa, body: JSON.stringify({ rewardId: premios[0].id }) });
    assert.equal(sin.status, 409);
    const { rows: [{ saldo }] } = await pool.query(`SELECT SUM(points)::int AS saldo FROM point_movements WHERE person_id = $1`, [pe.id]);
    assert.equal(saldo, 130);

    // Tienda sin el permiso de productos: mensaje claro
    permiso = false;
    const np = await fetch(`${base}/api/company/stores/${st.id}/products`, { headers: ca });
    assert.equal(np.status, 409);
    assert.match((await np.json()).error, /permiso/);
  } finally {
    server.close();
    await pool.end();
  }
});
