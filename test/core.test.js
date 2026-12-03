import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { puntosDeVenta, montoQueSuma, normalizarDni, normalizarEmail } from '../src/core/points.js';
import { generarCodigoCupon } from '../src/core/coupons.js';
import { sign, verify, hashPassword, checkPassword } from '../src/core/auth.js';
import { createTiendanube, normalizeOrder } from '../src/platforms/tiendanube.js';

test('1 punto cada $1.000, online suma marca y ZIGEME', () => {
  assert.deepEqual(puntosDeVenta({ monto: 25999, origen: 'online' }), { puntosMarca: 25, puntosZigeme: 25 });
});

test('venta manual solo suma puntos de la tienda', () => {
  assert.deepEqual(puntosDeVenta({ monto: 5000, origen: 'manual' }), { puntosMarca: 5, puntosZigeme: 0 });
});

test('el envío no suma puntos', () => {
  assert.equal(montoQueSuma({ total: 12500, shippingCost: 2500 }), 10000);
});

test('normaliza DNI y email', () => {
  assert.equal(normalizarDni('30.123.456'), '30123456');
  assert.equal(normalizarDni('12'), null);
  assert.equal(normalizarEmail('  Ana@Mail.COM '), 'ana@mail.com');
});

test('código de cupón alfanumérico y único', () => {
  const a = generarCodigoCupon(); const b = generarCodigoCupon();
  assert.match(a, /^[A-Z0-9]+$/);
  assert.notEqual(a, b);
});

test('firma de sesión válida y adulterada', () => {
  const t = sign('secreto', { storeId: 3 }, 60);
  assert.equal(verify('secreto', t).storeId, 3);
  assert.equal(verify('otro', t), null);
  assert.equal(verify('secreto', t.slice(0, -2) + 'xx'), null);
});

test('clave con scrypt', async () => {
  const h = await hashPassword('clave-segura');
  assert.ok(await checkPassword('clave-segura', h));
  assert.ok(!(await checkPassword('otra', h)));
});

test('verifica la firma HMAC de los webhooks de Tienda Nube', () => {
  const tn = createTiendanube({ appId: '1', clientSecret: 's3cr3t', apiVersion: '2025-03', userAgent: 'x' });
  const body = Buffer.from('{"store_id":1,"event":"order/paid","id":9}');
  const firma = crypto.createHmac('sha256', 's3cr3t').update(body).digest('hex');
  assert.ok(tn.verifyWebhook(body, { 'x-linkedstore-hmac-sha256': firma }));
  assert.ok(!tn.verifyWebhook(body, { 'x-linkedstore-hmac-sha256': 'mala' }));
  assert.ok(!tn.verifyWebhook(body, {}));
});

test('normaliza una orden de Tienda Nube', () => {
  const o = normalizeOrder({ id: 77, number: 101, contact_email: 'X@Y.com', contact_identification: '30.111.222',
    total: '15000.00', shipping_cost_customer: '1500.00', currency: 'ARS', payment_status: 'paid', status: 'open' });
  assert.deepEqual(o, { id: '77', number: 101, email: 'x@y.com', dni: '30111222', total: 15000,
    shippingCost: 1500, currency: 'ARS', coupons: [], paid: true, cancelled: false });
});

test('crea cupón de uso único con los headers que pide Tienda Nube', async () => {
  let req;
  const tn = createTiendanube({ appId: '1', clientSecret: 's', apiVersion: '2025-03', userAgent: 'ZIGEME (a@b.com)',
    fetchImpl: async (url, opts) => { req = { url, opts }; return new Response(JSON.stringify({ id: 5, code: 'ZGMABC' }), { status: 201 }); } });
  const c = await tn.createCoupon({ platformStoreId: '123', accessToken: 'tok' }, { code: 'ZGMABC', type: 'percentage', value: 10, endDate: '2027-01-01' });
  assert.equal(c.id, '5');
  assert.equal(req.url, 'https://api.tiendanube.com/2025-03/123/coupons');
  assert.equal(req.opts.headers['User-Agent'], 'ZIGEME (a@b.com)');
  assert.deepEqual(JSON.parse(req.opts.body), { code: 'ZGMABC', type: 'percentage', max_uses: 1,
    combines_with_other_discounts: false, value: '10.00', end_date: '2027-01-01' });
});
