// Qué parte de las compras es de personas con cuenta. Se saltea si no hay TEST_DATABASE_URL.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import express from 'express';
import { createPool, migrate } from '../src/db.js';
import { comprasConCuenta, compradores } from '../src/core/cuentas.js';
import { adminRoutes } from '../src/routes/admin.js';

const url = process.env.TEST_DATABASE_URL;

test('compras con cuenta: este mes y desde el inicio, por tienda y en toda la red', { skip: !url && 'sin TEST_DATABASE_URL' }, async () => {
  const pool = createPool(url);
  try {
    await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await migrate(pool);
    const tienda = async (n) => (await pool.query(`INSERT INTO stores (platform, platform_store_id, name) VALUES ('tiendanube',$1,$1) RETURNING id`, [n])).rows[0].id;
    const a = await tienda('a'), b = await tienda('b'), vacia = await tienda('vacia');
    // Fechas relativas al inicio del mes en Argentina; "mes" cae siempre dentro del mes actual.
    const { rows: [f] } = await pool.query(
      `SELECT ini AS mes, ini - interval '1 second' AS borde, ini - interval '20 days' AS antes, ini - interval '40 days' AS viejo
       FROM (SELECT date_trunc('month', now() AT TIME ZONE 'America/Argentina/Buenos_Aires') AT TIME ZONE 'America/Argentina/Buenos_Aires' AS ini) x`);
    const persona = async (n, creada) => (await pool.query(
      `INSERT INTO people (email, dni, password_hash, birth_date, email_verified, created_at) VALUES ($1,$2,'x','1990-01-01',true,$3) RETURNING id`,
      [`${n}@x.com`, `3000000${n}`, creada])).rows[0].id;
    const vieja = await persona(1, f.viejo), nueva = await persona(2, f.mes);
    let orden = 0;
    const compra = (store, cuando, { id = null, email = null, dni = null, status = 'credited', origin = 'online' }) => pool.query(
      `INSERT INTO purchases (store_id, platform_order_id, origin, buyer_email, buyer_dni, person_id, amount, brand_points, zigeme_points, status, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,1000,1,1,$7,$8)`, [store, String(++orden), origin, email, dni, id, status, cuando]);
    await compra(a, f.mes, { id: vieja });                         // ya tenía cuenta
    await compra(a, f.antes, { id: nueva });                       // compró y la creó después
    await compra(a, f.borde, { email: 'sin@x.com' });              // un segundo antes de que empiece el mes
    await compra(a, f.mes, { dni: '28111222', origin: 'manual' }); // sin cuenta, cargada a mano
    await compra(a, f.mes, {});                                    // sin datos del comprador
    await compra(a, f.mes, { id: vieja, status: 'reversed' });     // anulada: no cuenta
    await compra(b, f.mes, { id: vieja });

    const { general, deTienda } = await comprasConCuenta(pool);
    const ta = deTienda(a);
    assert.deepEqual(ta.mes, {
      compras: 3, conCuenta: 1, despues: 0, yaTenian: 1, sinCuenta: 2, sinDatos: 1, personas: 2, personasConCuenta: 1,
      pct: { conCuenta: 33, yaTenian: 33, despues: 0, sinCuenta: 67 },
    });
    assert.deepEqual(ta.total, {
      compras: 5, conCuenta: 2, despues: 1, yaTenian: 1, sinCuenta: 3, sinDatos: 1, personas: 4, personasConCuenta: 2,
      pct: { conCuenta: 40, yaTenian: 20, despues: 20, sinCuenta: 60 },
    });
    // En la red, quien compró en dos tiendas es una sola persona.
    assert.equal(general.total.compras, 6);
    assert.equal(general.total.personasConCuenta, 2);
    assert.equal(deTienda(b).total.pct.conCuenta, 100);
    assert.equal(deTienda(vacia).total.compras, 0);
    // Pidiendo una sola tienda, el general es el de esa tienda y no trae nada de las otras.
    const sola = await comprasConCuenta(pool, a);
    assert.deepEqual(sola.general, ta);
    assert.equal(sola.deTienda(b).total.compras, 0);
    assert.equal((await comprasConCuenta(pool, vacia)).general.mes.pct.conCuenta, 0);

    // La lista de cada grupo coincide con el indicador, en la red y por tienda.
    for (const [storeId, ind] of [[null, general], [a, ta]]) {
      for (const [soloMes, p] of [[true, ind.mes], [false, ind.total]]) {
        const ver = (grupo) => compradores(pool, { grupo, storeId, soloMes });
        const sin = await ver('sin');
        assert.equal((await ver('ya')).compras, p.yaTenian);
        assert.equal((await ver('despues')).compras, p.despues);
        assert.equal(sin.compras, p.sinCuenta);
        assert.equal(sin.personas, p.personas - p.personasConCuenta);
        assert.equal(sin.sinDatos.length, p.sinDatos);
      }
    }
    await pool.query(`INSERT INTO email_opt_outs (email) VALUES ('sin@x.com')`);
    const sin = await compradores(pool, { grupo: 'sin', storeId: a });
    assert.deepEqual(sin.lista.map((p) => [p.email, p.dni, p.personId, p.deBaja, p.marca]).sort(),
      [[null, '28111222', null, false, 1], ['sin@x.com', null, null, true, 1]].sort());
    assert.equal(sin.conEmail, 1);
    assert.equal(sin.deBaja, 1);
    assert.deepEqual((await compradores(pool, { grupo: 'despues' })).lista.map((p) => p.personId), [nueva]);
    // Con límite, los totales siguen siendo los de todo el grupo.
    const corta = await compradores(pool, { grupo: 'sin', storeId: a, limite: 1 });
    assert.equal(corta.lista.length, 1);
    assert.equal(corta.personas, 2);
  } finally { await pool.end(); }
});

test('compradores en el panel de administrador: se abre desde cada grupo y queda en el registro', { skip: !url && 'sin TEST_DATABASE_URL' }, async () => {
  const pool = createPool(url);
  let server;
  try {
    await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await migrate(pool);
    const { rows: [t] } = await pool.query(`INSERT INTO stores (platform, platform_store_id, name) VALUES ('tiendanube','1','Otra <b>') RETURNING id`);
    const compra = (orden, email) => pool.query(
      `INSERT INTO purchases (store_id, platform_order_id, origin, buyer_email, amount, brand_points, zigeme_points) VALUES ($1,$2,'online',$3,5000,5,5)`, [t.id, orden, email]);
    await compra('901', '"<i>x"@x.com');
    await compra('902', null);
    const app = express();
    app.use(adminRoutes({ pool, config: { sessionSecret: 's', adminEmails: ['a@b.c'], adminHost: '' }, mailer: {} }));
    server = app.listen(0);
    const base = `http://localhost:${server.address().port}`;
    const get = (p, cookie = '') => fetch(base + p, { redirect: 'manual', headers: { cookie } });
    assert.equal((await get('/admin/compradores')).headers.get('location'), '/admin/entrar');
    await pool.query(`INSERT INTO admin_sessions (email, token_hash, expires_at) VALUES ('a@b.c', $1, now() + interval '1 hour')`,
      [crypto.createHash('sha256').update('tok').digest('hex')]);
    const ver = async (p) => { const res = await get(p, 'zg_admin=tok'); assert.equal(res.status, 200); return res.text(); };
    // El indicador enlaza solo los grupos que tienen compras.
    const inicio = await ver('/admin');
    assert.match(inicio, /periodo=mes&amp;grupo=sin"/);
    assert.doesNotMatch(inicio, /grupo=ya"/);
    assert.match(await ver(`/admin/tiendas/${t.id}`), new RegExp(`compradores\\?tienda=${t.id}&amp;periodo=total&amp;grupo=sin"`));
    const html = await ver(`/admin/compradores?tienda=${t.id}&periodo=mes&grupo=sin`);
    assert.match(html, /&lt;i&gt;x&quot;@x\.com/);
    assert.match(html, /Sin invitar/);
    assert.match(html, /Orden 902/);
    assert.doesNotMatch(html, /Otra <b>|<i>x/);
    // Valores raros en la dirección: vuelve a lo de siempre, sin error.
    assert.match(await ver('/admin/compradores?tienda=zzz&periodo=constructor&grupo=x'), /<h1>Todavía sin cuenta/);
    const { rows } = await pool.query(`SELECT store_id FROM admin_audit WHERE action = 'view_buyers' ORDER BY id`);
    assert.deepEqual(rows.map((x) => x.store_id), [t.id, null]);
  } finally { server?.close(); await pool.end(); }
});
