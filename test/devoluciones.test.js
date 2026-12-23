// Devolver la plata sin cancelar la orden también descuenta los puntos (de la tienda y ZIGEME).
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import express from 'express';
import { createPool, migrate } from '../src/db.js';
import { createTiendanube } from '../src/platforms/tiendanube.js';
import { tiendanubeRoutes } from '../src/routes/tiendanube.js';
import { upsertStore, recordSale, balances } from '../src/core/ledger.js';

const url = process.env.TEST_DATABASE_URL;

test('devolución sin cancelar la orden', { skip: !url && 'sin TEST_DATABASE_URL' }, async () => {
  const pool = createPool(url);
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await migrate(pool);

  const ordenes = {}; // id -> payment_status
  let consultas = 0;
  const fetchImpl = async (u) => {
    const id = u.match(/\/555\/orders\/(\d+)$/)?.[1];
    if (!id) return new Response('{}', { status: 404 });
    consultas++;
    return new Response(JSON.stringify({ id: Number(id), contact_email: 'ana@mail.com', total: '50000', currency: 'ARS',
      status: 'open', payment_status: ordenes[id] }));
  };
  const tn = createTiendanube({ appId: '1', clientSecret: 'sec', apiVersion: '2025-03', userAgent: 't', fetchImpl });
  const { router } = tiendanubeRoutes({ pool, tn, config: { sessionSecret: 'x' }, log: { info() {}, warn() {}, error() {} } });
  const server = express().use(router).listen(0);

  const avisar = async (event, id) => {
    const body = JSON.stringify({ store_id: 555, event, id });
    const w = await fetch(`http://localhost:${server.address().port}/webhooks/tiendanube`, { method: 'POST', body,
      headers: { 'x-linkedstore-hmac-sha256': crypto.createHmac('sha256', 'sec').update(body).digest('hex') } });
    assert.equal(w.status, 200);
    for (let i = 0; i < 100; i++) {
      const { rows: [{ n }] } = await pool.query(`SELECT COUNT(*)::int AS n FROM webhook_events WHERE processed_at IS NULL`);
      if (!n) return;
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.fail(`el evento ${event} no se procesó`);
  };

  try {
    const store = await upsertStore(pool, { platform: 'tiendanube', platformStoreId: '555', accessToken: 'tok', scopes: '' });
    const { rows: [p] } = await pool.query(
      `INSERT INTO people (email, dni, password_hash, birth_date) VALUES ('ana@mail.com','30123456','x','1990-01-01') RETURNING id`);
    const saldo = async () => {
      const b = await balances(pool, p.id);
      return [b.find((x) => x.store_id !== null)?.points, b.find((x) => x.store_id === null)?.points];
    };
    const venta = (orderId) => recordSale(pool, store, { orderId, origin: 'online', email: 'ana@mail.com', dni: null, total: 50000, currency: 'ARS' });

    await venta('1'); await venta('2');
    assert.deepEqual(await saldo(), [100, 100]);

    // Un cambio cualquiera y una devolución parcial no tocan los puntos.
    ordenes[1] = 'paid'; await avisar('order/updated', 1);
    ordenes[1] = 'partially_refunded'; await avisar('order/updated', 1);
    assert.deepEqual(await saldo(), [100, 100]);

    // Devolución total: descuenta los dos tipos, una sola vez.
    ordenes[1] = 'refunded';
    await avisar('order/updated', 1);
    assert.deepEqual(await saldo(), [50, 50]);
    const antes = consultas;
    await avisar('order/updated', 1);
    await avisar('order/cancelled', 1);
    assert.deepEqual(await saldo(), [50, 50]);
    assert.equal(consultas, antes); // ya anulada: ni siquiera consulta la orden

    // Pago anulado, con la tienda suspendida: también descuenta.
    await pool.query(`UPDATE stores SET status = 'suspended'`);
    ordenes[2] = 'voided'; await avisar('order/voided', 2);
    assert.deepEqual(await saldo(), [0, 0]);

    // Una orden que nunca sumó puntos no se consulta.
    await avisar('order/updated', 99);
    assert.equal(consultas, antes + 1);
  } finally {
    server.close();
    await pool.end();
  }
});
