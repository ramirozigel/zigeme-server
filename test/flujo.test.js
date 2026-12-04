// Prueba de punta a punta contra un Postgres real. Se saltea si no hay TEST_DATABASE_URL.
// Ej: TEST_DATABASE_URL=postgres://postgres@localhost:5433/zigeme_test npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import express from 'express';
import { createPool, migrate } from '../src/db.js';
import { createTiendanube } from '../src/platforms/tiendanube.js';
import { tiendanubeRoutes } from '../src/routes/tiendanube.js';
import { apiRoutes } from '../src/routes/api.js';
import { panelRoutes } from '../src/routes/panel.js';
import { createMailer } from '../src/core/email.js';
import { companyRoutes } from '../src/routes/company.js';

const url = process.env.TEST_DATABASE_URL;

test('instalar, vender, registrarse y canjear', { skip: !url && 'sin TEST_DATABASE_URL' }, async () => {
  const pool = createPool(url);
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await migrate(pool);

  // Simula la API de Tienda Nube.
  const llamadas = [];
  let cuponUsado = '';
  const fakeFetch = async (u, opts = {}) => {
    llamadas.push({ u, method: opts.method || 'GET', body: opts.body });
    const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s });
    if (u.endsWith('/apps/authorize/token')) {
      const otra = JSON.parse(opts.body).code === 'otra';
      return json({ access_token: 'tok', token_type: 'bearer', scope: 'read_orders,write_coupons', user_id: otra ? 777 : 555 });
    }
    if (u.endsWith('/777/store')) return json({ name: { es: 'Segunda Tienda' }, url_with_protocol: 'https://segunda.mitiendanube.com' });
    if (u.endsWith('/777/webhooks') && opts.method === 'GET') return json([]);
    if (u.endsWith('/777/webhooks')) return json({ id: 2 }, 201);
    if (u.endsWith('/555/store')) return json({ name: { es: 'Tienda Demo' }, url_with_protocol: 'https://demo.mitiendanube.com', email: 'demo@x.com' });
    if (u.endsWith('/555/webhooks') && opts.method === 'GET') return json([]);
    if (u.endsWith('/555/webhooks')) return json({ id: 1 }, 201);
    if (u.endsWith('/555/orders/9001')) return json({ id: 9001, number: 100, contact_email: 'Ana@Mail.com', contact_identification: '30.123.456',
      total: '26500.00', shipping_cost_customer: '1500.00', currency: 'ARS', payment_status: 'paid', status: 'open' });
    if (u.endsWith('/555/orders/9002')) return json({ id: 9002, number: 101, contact_email: 'ana@mail.com', contact_identification: '30123456',
      total: '5000.00', shipping_cost_customer: '0', currency: 'ARS', payment_status: 'paid', status: 'open', coupon: [{ id: 77, code: cuponUsado.toLowerCase() }] });
    if (u.endsWith('/555/coupons')) return json({ id: 77, code: JSON.parse(opts.body).code }, 201);
    return json({ error: 'no simulado ' + u }, 404);
  };
  const config = { appUrl: 'https://zigeme.test', sessionSecret: 'secreto-de-prueba' };
  const tn = createTiendanube({ appId: '1', clientSecret: 'app-secret', apiVersion: '2025-03', userAgent: 'ZIGEME (t@t.com)', fetchImpl: fakeFetch });
  const log = { info() {}, warn() {}, error() {} };
  const app = express();
  const tnr = tiendanubeRoutes({ pool, tn, config, log });
  app.use(tnr.router);
  app.use('/api/company', companyRoutes({ pool, config }));
  app.use('/api', apiRoutes({ pool, config, adapterFor: () => tn, mailer: createMailer({}) }));
  app.use(panelRoutes({ pool, config }));
  const server = app.listen(0);
  const base = `http://localhost:${server.address().port}`;

  try {
    // 1. Instalación
    const inst = await fetch(`${base}/tiendanube/callback?code=abc`, { redirect: 'manual' });
    assert.equal(inst.status, 302);
    const cookie = inst.headers.get('set-cookie').split(';')[0];
    assert.equal(llamadas.filter((l) => l.u.endsWith('/webhooks') && l.method === 'POST').length, 6); // 3 de órdenes y app + 3 de cobro

    // 2. Webhook order/paid (y repetido: no debe sumar dos veces)
    const body = JSON.stringify({ store_id: 555, event: 'order/paid', id: 9001 });
    const hmac = crypto.createHmac('sha256', 'app-secret').update(body).digest('hex');
    for (let i = 0; i < 2; i++) {
      const w = await fetch(`${base}/webhooks/tiendanube`, { method: 'POST', body, headers: { 'content-type': 'application/json', 'x-linkedstore-hmac-sha256': hmac } });
      assert.equal(w.status, 200);
    }
    const malo = await fetch(`${base}/webhooks/tiendanube`, { method: 'POST', body, headers: { 'x-linkedstore-hmac-sha256': 'x' } });
    assert.equal(malo.status, 401);
    await new Promise((r) => setTimeout(r, 300));
    const { rows: compras } = await pool.query('SELECT * FROM purchases');
    assert.equal(compras.length, 1);
    assert.equal(compras[0].brand_points, 25); // 26.500 - 1.500 de envío = 25.000
    assert.equal(compras[0].person_id, null); // pendiente

    // 3. Venta manual desde el panel (solo puntos de tienda)
    await fetch(`${base}/panel/ventas`, { method: 'POST', redirect: 'manual', headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' }, body: 'dni=30123456&monto=5000' });
    await fetch(`${base}/panel/premios`, { method: 'POST', redirect: 'manual', headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' }, body: 'title=10%25+off&cost=20&type=percentage&value=10' });
    const panel = await (await fetch(`${base}/panel`, { headers: { cookie } })).text();
    assert.match(panel, /Tienda Demo/);
    assert.match(panel, /Pendiente de registro/);

    // 4. Registro + verificación de email: recién ahí recupera los puntos pendientes por email y DNI
    const reg = await fetch(`${base}/api/people`, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'ana@mail.com', dni: '30123456', name: 'Ana Pérez', password: 'clave-segura', birthDate: '1990-05-10', acceptsPrivacy: true }) });
    assert.equal(reg.status, 201);
    const { token, testCode, emailVerified } = await reg.json();
    assert.equal(emailVerified, false);
    assert.match(testCode, /^\d{6}$/);
    const auth = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
    const antes = await (await fetch(`${base}/api/me/points`, { headers: auth })).json();
    assert.equal(antes.saldos.length, 0);
    const mal = await fetch(`${base}/api/people/verify`, { method: 'POST', headers: auth, body: JSON.stringify({ code: '000000' === testCode ? '111111' : '000000' }) });
    assert.equal(mal.status, 400);
    const ver = await fetch(`${base}/api/people/verify`, { method: 'POST', headers: auth, body: JSON.stringify({ code: testCode }) });
    assert.equal((await ver.json()).comprasRecuperadas, 2);
    const { saldos } = await (await fetch(`${base}/api/me/points`, { headers: auth })).json();
    assert.deepEqual(saldos.map((s) => [s.store_id === null ? 'ZIGEME' : s.store_name, s.points]), [['ZIGEME', 25], ['Tienda Demo', 30]]);
    const me = await (await fetch(`${base}/api/me`, { headers: auth })).json();
    assert.equal(me.name, 'Ana Pérez');
    assert.equal(me.birthDate, '1990-05-10');
    const login = await fetch(`${base}/api/sessions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: '30.123.456', password: 'clave-segura' }) });
    assert.equal(login.status, 200);

    // 5. Canje: crea cupón de uso único y descuenta puntos
    const { premios } = await (await fetch(`${base}/api/rewards`)).json();
    const canje = await fetch(`${base}/api/redemptions`, { method: 'POST', headers: auth, body: JSON.stringify({ rewardId: premios[0].id }) });
    assert.equal(canje.status, 201);
    const c = await canje.json();
    assert.match(c.couponCode, /^ZGM[A-Z0-9]{8}$/);
    const cuponReq = JSON.parse(llamadas.find((l) => l.u.endsWith('/coupons')).body);
    assert.equal(cuponReq.max_uses, 1);
    const despues = await (await fetch(`${base}/api/me/points`, { headers: auth })).json();
    assert.equal(despues.saldos.find((s) => s.store_id !== null).points, 10);
    const sinPuntos = await fetch(`${base}/api/redemptions`, { method: 'POST', headers: auth, body: JSON.stringify({ rewardId: premios[0].id }) });
    assert.equal(sinPuntos.status, 400);

    const { cupones } = await (await fetch(`${base}/api/me/coupons`, { headers: auth })).json();
    assert.equal(cupones.length, 1);
    assert.equal(cupones[0].code, c.couponCode);
    const { movimientos } = await (await fetch(`${base}/api/me/activity`, { headers: auth })).json();
    assert.ok(movimientos.some((m) => m.reason === 'redemption' && m.points === -20));

    // Cupón de bienvenida: solo para quien no compró en esa tienda
    await fetch(`${base}/panel/bienvenida`, { method: 'POST', redirect: 'manual', headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' }, body: 'pct=15' });
    const { tiendas } = await (await fetch(`${base}/api/stores`)).json();
    assert.equal(tiendas[0].welcomePct, 15);
    const wc = await fetch(`${base}/api/stores/${tiendas[0].id}/welcome-coupon`, { method: 'POST', headers: auth });
    assert.equal(wc.status, 400); // Ana ya compró ahí

    // 6. Cancelación: descuenta los puntos de esa venta
    const cb = JSON.stringify({ store_id: 555, event: 'order/cancelled', id: 9001 });
    await fetch(`${base}/webhooks/tiendanube`, { method: 'POST', body: cb, headers: { 'x-linkedstore-hmac-sha256': crypto.createHmac('sha256', 'app-secret').update(cb).digest('hex') } });
    await new Promise((r) => setTimeout(r, 300));
    const fin = await (await fetch(`${base}/api/me/points`, { headers: auth })).json();
    assert.equal(fin.saldos.find((s) => s.store_id === null).points, 0);

    // Cuenta de empresa: entra desde Tienda Nube, crea su acceso, vincula otra tienda y administra.
    assert.match(inst.headers.get('location'), /^\/app#comercio-\d+$/);
    const fp = await fetch(`${base}/api/company/from-panel`, { method: 'POST', headers: { cookie } });
    const { token: ct } = await fp.json();
    const ca = { authorization: `Bearer ${ct}`, 'content-type': 'application/json' };
    const noAuth = await fetch(`${base}/api/company/me`, { headers: { authorization: `Bearer ${token}` } });
    assert.equal(noAuth.status, 401); // un token de cliente no sirve para el panel
    assert.equal((await fetch(`${base}/api/company/credentials`, { method: 'POST', headers: ca, body: JSON.stringify({ name: 'Empresa Demo', email: 'Empresa@Demo.com', password: 'clave-empresa' }) })).status, 200);
    const cl = await fetch(`${base}/api/company/sessions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'empresa@demo.com', password: 'clave-empresa' }) });
    assert.equal(cl.status, 200);
    const { url: linkUrl } = await (await fetch(`${base}/api/company/link`, { method: 'POST', headers: ca })).json();
    const toTn = await fetch(base + linkUrl, { redirect: 'manual' });
    const state = new URL(toTn.headers.get('location')).searchParams.get('state');
    const inst2 = await fetch(`${base}/tiendanube/callback?code=otra&state=${encodeURIComponent(state)}`, { redirect: 'manual' });
    assert.equal(inst2.status, 302);
    const me2 = await (await fetch(`${base}/api/company/me`, { headers: ca })).json();
    assert.deepEqual(me2.tiendas.map((t) => t.name), ['Tienda Demo', 'Segunda Tienda']);
    assert.equal(me2.empresa.loginEmail, 'empresa@demo.com');
    const sid = me2.tiendas[0].id;
    const sum = await (await fetch(`${base}/api/company/stores/${sid}/summary`, { headers: ca })).json();
    assert.equal(sum.indicadores.canjes, 1);
    assert.equal(sum.cupones.length, 1);
    const cli = await (await fetch(`${base}/api/company/stores/${sid}/customers`, { headers: ca })).json();
    assert.equal(cli.clientes[0].registrado, true);
    const nr = await fetch(`${base}/api/company/stores/${sid}/rewards`, { method: 'POST', headers: ca, body: JSON.stringify({ title: 'Envío gratis', cost: 50, type: 'shipping' }) });
    assert.equal(nr.status, 201);
    const { id: rid } = await nr.json();
    assert.equal((await (await fetch(`${base}/api/company/stores/${sid}/rewards/${rid}/toggle`, { method: 'POST', headers: ca })).json()).active, false);
    assert.equal((await fetch(`${base}/api/company/stores/${sid}/sales`, { method: 'POST', headers: ca, body: JSON.stringify({ email: 'nuevo@x.com', amount: 3000 }) })).status, 201);
    const logo = 'data:image/png;base64,iVBORw0KGgo=';
    assert.equal((await fetch(`${base}/api/company/stores/${sid}/settings`, { method: 'POST', headers: ca, body: JSON.stringify({ color: '#123456', logo, welcomePct: 20 }) })).status, 200);
    const malo2 = await fetch(`${base}/api/company/stores/${sid}/settings`, { method: 'POST', headers: ca, body: JSON.stringify({ logo: 'data:text/html;base64,PGI+' }) });
    assert.equal(malo2.status, 400);
    const { tiendas: pub } = await (await fetch(`${base}/api/stores`)).json();
    const t1 = pub.find((t) => Number(t.id) === Number(sid));
    assert.equal(t1.color, '#123456'); assert.equal(t1.logo, logo); assert.equal(t1.welcomePct, 20);
    // Otra empresa no puede ver esta tienda
    // Dashboard: la compra con el cupón del canje lo marca como usado y aparece la recompra
    cuponUsado = c.couponCode;
    const pb = JSON.stringify({ store_id: 555, event: 'order/paid', id: 9002 });
    await fetch(`${base}/webhooks/tiendanube`, { method: 'POST', body: pb, headers: { 'x-linkedstore-hmac-sha256': crypto.createHmac('sha256', 'app-secret').update(pb).digest('hex') } });
    await fetch(`${base}/api/company/stores/${sid}/sales`, { method: 'POST', headers: ca, body: JSON.stringify({ email: 'ana@mail.com', amount: 2000 }) });
    await new Promise((r) => setTimeout(r, 300));
    const dash = (await (await fetch(`${base}/api/company/stores/${sid}/summary`, { headers: ca })).json()).dashboard;
    assert.equal(dash.cupones.usados, 1);
    assert.equal(dash.actual.cuponesUsados, 1);
    assert.equal(dash.recompra.volvieron, 1);
    assert.equal(dash.semanas.length, 12);
    assert.ok(dash.actual.ventas >= 10000);
    const cli2 = await (await fetch(`${base}/api/company/stores/${sid}/customers`, { headers: ca })).json();
    assert.ok(cli2.clientes.find((x) => x.email === 'ana@mail.com').diasRecompra !== null);
    // Tarjeta de sellos: 1 sello por compra de más de $4.000; con 2 sellos se canjea un cupón
    const malSellos = await fetch(`${base}/api/company/stores/${sid}/stamps`, { method: 'POST', headers: ca, body: JSON.stringify({ active: true, minAmount: 4000, needed: 1, title: 'x', type: 'percentage', value: 10 }) });
    assert.equal(malSellos.status, 400);
    assert.equal((await fetch(`${base}/api/company/stores/${sid}/stamps`, { method: 'POST', headers: ca, body: JSON.stringify({ active: true, minAmount: 4000, needed: 2, title: '20% off', type: 'percentage', value: 20, validDays: 15 }) })).status, 200);
    for (const amount of [5000, 1000, 4500]) {
      await fetch(`${base}/api/company/stores/${sid}/sales`, { method: 'POST', headers: ca, body: JSON.stringify({ email: 'ana@mail.com', amount }) });
    }
    const pubS = (await (await fetch(`${base}/api/stores`)).json()).tiendas.find((t) => Number(t.id) === Number(sid));
    assert.deepEqual(pubS.sellos, { minAmount: 4000, needed: 2, title: '20% off' });
    const st1 = (await (await fetch(`${base}/api/me/stamps`, { headers: auth })).json()).sellos.find((x) => Number(x.storeId) === Number(sid));
    assert.equal(st1.have, 2);
    const canjeS = await fetch(`${base}/api/stores/${sid}/stamp-card`, { method: 'POST', headers: auth });
    assert.equal(canjeS.status, 201);
    const cs = await canjeS.json();
    assert.match(cs.couponCode, /^ZGMS/);
    const st2 = (await (await fetch(`${base}/api/me/stamps`, { headers: auth })).json()).sellos.find((x) => Number(x.storeId) === Number(sid));
    assert.equal(st2.have, 0);
    assert.equal((await fetch(`${base}/api/stores/${sid}/stamp-card`, { method: 'POST', headers: auth })).status, 400);
    const misCupones = (await (await fetch(`${base}/api/me/coupons`, { headers: auth })).json()).cupones;
    assert.ok(misCupones.some((k) => k.kind === 'sellos' && k.code === cs.couponCode));
    const ks = (await (await fetch(`${base}/api/company/stores/${sid}/stamps`, { headers: ca })).json());
    assert.equal(ks.indicadores.otorgados, 2); assert.equal(ks.indicadores.completadas, 1); assert.equal(ks.programa.needed, 2);
    // Cobro por Tienda Nube: si deja de pagar (churn) no aparece en la app; al volver a pagar (phoenix) vuelve
    const hook = async (body) => {
      const raw = JSON.stringify(body);
      await fetch(`${base}/webhooks/tiendanube`, { method: 'POST', body: raw, headers: { 'x-linkedstore-hmac-sha256': crypto.createHmac('sha256', 'app-secret').update(raw).digest('hex') } });
      await new Promise((r) => setTimeout(r, 300));
    };
    const enApp = async () => (await (await fetch(`${base}/api/stores`)).json()).tiendas.some((t) => Number(t.id) === Number(sid));
    await hook({ store_id: 555, event: 'app_subscription/updated', id: 1, topic: 'churn' });
    assert.equal(await enApp(), false);
    assert.equal((await (await fetch(`${base}/api/company/me`, { headers: ca })).json()).tiendas.find((t) => Number(t.id) === Number(sid)).suscripcion, 'churn');
    await hook({ store_id: 555, event: 'app_subscription/updated', id: 1, topic: 'phoenix' });
    assert.equal(await enApp(), true);
    await hook({ store_id: 555, event: 'app/suspended', id: 1 });
    assert.equal(await enApp(), false);
    await hook({ store_id: 555, event: 'app/resumed', id: 1 });
    assert.equal(await enApp(), true);
    const otra = await fetch(`${base}/api/company/stores/${sid}/summary`, { headers: { authorization: 'Bearer x' } });
    assert.equal(otra.status, 401);

    // 7. Desinstalación
    const ub = JSON.stringify({ store_id: 555, event: 'app/uninstalled', id: 1 });
    await fetch(`${base}/webhooks/tiendanube`, { method: 'POST', body: ub, headers: { 'x-linkedstore-hmac-sha256': crypto.createHmac('sha256', 'app-secret').update(ub).digest('hex') } });
    await new Promise((r) => setTimeout(r, 300));
    const { rows: [st] } = await pool.query(`SELECT status, access_token FROM stores WHERE platform_store_id = '555'`);
    assert.deepEqual(st, { status: 'uninstalled', access_token: null });
  } finally {
    server.close();
    await pool.end();
  }
});
