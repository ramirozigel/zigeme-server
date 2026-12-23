// Qué parte de las compras es de personas con cuenta. Se saltea si no hay TEST_DATABASE_URL.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPool, migrate } from '../src/db.js';
import { comprasConCuenta } from '../src/core/cuentas.js';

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
  } finally { await pool.end(); }
});
