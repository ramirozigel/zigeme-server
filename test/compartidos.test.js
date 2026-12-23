// Clientes compartidos entre marcas. Se saltea si no hay TEST_DATABASE_URL.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import express from 'express';
import { createPool, migrate } from '../src/db.js';
import { clientesCompartidos } from '../src/core/compartidos.js';
import { adminRoutes } from '../src/routes/admin.js';

const url = process.env.TEST_DATABASE_URL;

test('clientes compartidos: por par de marcas, total de la red y pantalla del administrador', { skip: !url && 'sin TEST_DATABASE_URL' }, async () => {
  const pool = createPool(url);
  let server;
  try {
    await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await migrate(pool);
    assert.deepEqual(await clientesCompartidos(pool), { clientes: 0, compartidos: 0, porCantidad: [], sinDatos: 0, tiendas: [], pares: [] });

    const tienda = async (n) => String((await pool.query(`INSERT INTO stores (platform, platform_store_id, name) VALUES ('tiendanube',$1,$1) RETURNING id`, [n])).rows[0].id);
    const tifox = await tienda('Tifox'), morph = await tienda('Morph'), otra = await tienda('Otra <b>');
    await tienda('Sin ventas');
    const persona = async (email, dni) => (await pool.query(
      `INSERT INTO people (email, dni, password_hash, birth_date) VALUES ($1,$2,'x','1990-01-01') RETURNING id`, [email, dni])).rows[0].id;
    let orden = 0;
    const compra = (store, { id = null, email = null, dni = null, status = 'credited', origin = 'online' }) => pool.query(
      `INSERT INTO purchases (store_id, platform_order_id, origin, buyer_email, buyer_dni, person_id, amount, brand_points, zigeme_points, status)
       VALUES ($1,$2,$3,$4,$5,$6,1000,1,1,$7)`, [store, String(++orden), origin, email, dni, id, status]);

    // 1. Con cuenta, en las tres. En Otra compró con el email de la cuenta, pero sin asociarse todavía.
    const ana = await persona('ana@x.com', '30000001');
    await compra(tifox, { id: ana, email: 'ana@x.com' });
    await compra(tifox, { id: ana, email: 'ana@x.com' }); // dos compras, una sola persona
    await compra(morph, { id: ana, dni: '30000001' });
    await compra(otra, { email: 'ana@x.com' });
    // 2. Sin cuenta: email en una, solo DNI (carga manual) en la otra. Las une la compra que tiene los dos datos.
    await compra(tifox, { email: 'beto@x.com' });
    await compra(tifox, { email: 'beto@x.com', dni: '30000002' });
    await compra(morph, { dni: '30000002', origin: 'manual' });
    // 3. Sin cuenta: mismo DNI con otro email.
    await compra(tifox, { email: 'caro@x.com', dni: '30000003' });
    await compra(morph, { email: 'caro.trabajo@x.com', dni: '30000003' });
    // 4. La compra en la segunda marca se anuló: no la comparten.
    await compra(tifox, { email: 'dani@x.com' });
    await compra(morph, { email: 'dani@x.com', status: 'reversed' });
    // 5. Dos cuentas distintas no se juntan aunque una compra mezcle el email de una y el DNI de la otra.
    const eva = await persona('eva@x.com', '30000005'), fede = await persona('fede@x.com', '30000006');
    await compra(tifox, { id: eva, email: 'eva@x.com', dni: '30000006' });
    await compra(morph, { id: fede, email: 'fede@x.com', dni: '30000006' });
    // 6. Sin datos del comprador: queda afuera.
    await compra(tifox, {});
    await compra(morph, {});

    const d = await clientesCompartidos(pool);
    assert.equal(d.clientes, 6);
    assert.equal(d.compartidos, 3);
    assert.equal(d.sinDatos, 2);
    assert.deepEqual(d.porCantidad, [{ tiendas: 1, personas: 3 }, { tiendas: 2, personas: 2 }, { tiendas: 3, personas: 1 }]);
    assert.deepEqual(d.tiendas.map((s) => [s.name, s.clientes, s.compartidos]), [['Tifox', 5, 3], ['Morph', 4, 3], ['Otra <b>', 1, 1]]);
    assert.deepEqual(d.pares, [{ a: tifox, b: morph, personas: 3 }, { a: tifox, b: otra, personas: 1 }, { a: morph, b: otra, personas: 1 }]);
    assert.doesNotMatch(JSON.stringify(d), /@|3000000/); // no devuelve datos personales

    // Pantalla: sin sesión no se ve; con sesión muestra los números y nunca personas.
    const app = express();
    app.use(adminRoutes({ pool, config: { sessionSecret: 's', adminEmails: ['a@b.c'], adminHost: '' }, mailer: {} }));
    server = app.listen(0);
    const base = `http://localhost:${server.address().port}`;
    const get = (p, cookie = '') => fetch(base + p, { redirect: 'manual', headers: { cookie } });
    assert.equal((await get('/admin/compartidos')).headers.get('location'), '/admin/entrar');
    await pool.query(`INSERT INTO admin_sessions (email, token_hash, expires_at) VALUES ('a@b.c', $1, now() + interval '1 hour')`,
      [crypto.createHash('sha256').update('tok').digest('hex')]);
    const ver = async (p) => { const res = await get(p, 'zg_admin=tok'); assert.equal(res.status, 200); return res.text(); };
    const html = await ver('/admin/compartidos');
    assert.match(html, /60%<div class="nota">de 5 de Tifox/);
    assert.match(html, /75%<div class="nota">de 4 de Morph/);
    assert.doesNotMatch(html, /@x\.com|3000000|Otra <b>/);
    // Con una marca elegida, esa marca va primero y solo se ven sus cruces.
    const deMorph = await ver(`/admin/compartidos?tienda=${morph}`);
    assert.match(deMorph, /Morph tiene 4 clientes y 3 \(75%\) también compraron en otra marca/);
    assert.match(deMorph, /<b>3<\/b><\/td><td class="n">75%.*?<td class="n">60%/);
    assert.match(await ver('/admin/compartidos?tienda=zzz'), /Marca con marca/);
  } finally { server?.close(); await pool.end(); }
});
