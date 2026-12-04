// Panel de administrador de punta a punta. Se saltea si no hay TEST_DATABASE_URL.
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import http from 'node:http';
import { createPool, migrate } from '../src/db.js';
import { adminRoutes, adminEmailsFrom } from '../src/routes/admin.js';
import { companyRoutes } from '../src/routes/company.js';
import { apiRoutes } from '../src/routes/api.js';
import { upsertStore, recordSale } from '../src/core/ledger.js';

const url = process.env.TEST_DATABASE_URL;

test('ADMIN_EMAILS acepta varios emails y los normaliza', () => {
  assert.deepEqual(adminEmailsFrom(' Rami@Mail.com , otro@mail.com,'), ['rami@mail.com', 'otro@mail.com']);
  assert.deepEqual(adminEmailsFrom(undefined), []);
});

test('panel de administrador: entrada, tiendas, suspensión, soporte y socios', { skip: !url && 'sin TEST_DATABASE_URL' }, async () => {
  const pool = createPool(url);
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await migrate(pool);
  const enviados = [];
  const mailer = {
    testMode: false,
    async sendAdminCode(to, code) { enviados.push({ to, code }) },
    async sendAdminPasswordLink(to, link) { enviados.push({ to, link }) },
    async sendEmailChanged(to, nuevo) { enviados.push({ to, nuevo }) },
    async sendReset(to, link) { enviados.push({ to, reset: link }) },
  };
  const config = { appUrl: 'https://zigeme.test', sessionSecret: 'secreto-de-prueba', adminEmails: ['rami@zigeme.test'], adminHost: '' };
  const app = express();
  app.use('/api/company', companyRoutes({ pool, config }));
  app.use('/api', apiRoutes({ pool, config, adapterFor: () => null, mailer }));
  app.use(adminRoutes({ pool, config, mailer, log: { error() {} } }));
  const server = app.listen(0);
  const base = `http://localhost:${server.address().port}`;
  let cookies = {};
  const guardar = (res) => {
    for (const c of res.headers.getSetCookie()) { const [kv] = c.split(';'); const [k, v] = kv.split('='); cookies[k] = v; }
  };
  const jar = () => Object.entries(cookies).filter(([, v]) => v).map(([k, v]) => `${k}=${v}`).join('; ');
  const post = async (p, body, extra = {}) => {
    const res = await fetch(base + p, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', origin: base, cookie: jar(), ...extra }, body: new URLSearchParams(body) });
    guardar(res); return res;
  };
  const get = async (p) => { const res = await fetch(base + p, { redirect: 'manual', headers: { cookie: jar() } }); guardar(res); return res; };

  try {
    // Sin sesión, manda a la entrada.
    assert.equal((await get('/admin')).headers.get('location'), '/admin/entrar');

    // Un email que no es de administrador no recibe nada (y la respuesta es la misma).
    await post('/admin/clave/pedir', { email: 'intruso@mail.com' });
    await post('/admin/clave/pedir', { email: 'Rami@zigeme.test' });
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(enviados.length, 1);
    const linkClave = enviados[0].link;
    assert.match(linkClave, /\/admin\/clave\?t=/);
    const t = new URL(linkClave).searchParams.get('t');

    // Formulario de otro sitio: rechazado.
    assert.equal((await post('/admin/clave', { t, password: 'una-clave-larga', password2: 'una-clave-larga' }, { origin: 'https://otro.com' })).status, 403);
    assert.equal((await post('/admin/clave', { t, password: 'corta', password2: 'corta' })).status, 400);
    assert.equal((await post('/admin/clave', { t, password: 'una-clave-larga', password2: 'una-clave-larga' })).status, 200);
    // El link sirve una sola vez.
    assert.equal((await post('/admin/clave', { t, password: 'otra-clave-larga', password2: 'otra-clave-larga' })).status, 400);

    // Clave mal: no entra. Clave bien: pide el código.
    assert.equal((await post('/admin/entrar', { email: 'rami@zigeme.test', password: 'equivocada!!' })).status, 401);
    assert.equal((await post('/admin/entrar', { email: 'intruso@mail.com', password: 'una-clave-larga' })).status, 401);
    const paso1 = await post('/admin/entrar', { email: 'rami@zigeme.test', password: 'una-clave-larga' });
    assert.equal(paso1.status, 200);
    assert.match(await paso1.text(), /Revisá tu email/);
    const { code } = enviados.at(-1);
    assert.match(code, /^\d{6}$/);
    assert.equal((await post('/admin/codigo', { code: code === '000000' ? '111111' : '000000' })).status, 401);
    // Sin la cookie del paso 1 (otro navegador) el código no sirve.
    const otro = await fetch(base + '/admin/codigo', { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', origin: base }, body: new URLSearchParams({ code }) });
    assert.equal(otro.status, 400);
    const paso2 = await post('/admin/codigo', { code });
    assert.equal(paso2.status, 303);
    assert.ok(cookies.zg_admin);

    // Datos: una tienda con una venta de una persona registrada y otra pendiente.
    const { rows: [c] } = await pool.query(`INSERT INTO companies (name, email) VALUES ('Morph SA','morph@demo.com') RETURNING id`);
    let store = await upsertStore(pool, { platform: 'tiendanube', platformStoreId: '777', accessToken: 'tok', scopes: 'x' });
    await pool.query(`UPDATE stores SET name = 'Morph', company_id = $2 WHERE id = $1`, [store.id, c.id]);
    const { rows: [persona] } = await pool.query(
      `INSERT INTO people (email, dni, password_hash, birth_date, email_verified, name) VALUES ('ana@mail.com','30123456','x','1990-01-01',true,'Ana') RETURNING id`);
    await recordSale(pool, store, { origin: 'online', orderId: 'A1', email: 'ana@mail.com', total: 50000, currency: 'ARS' });
    await recordSale(pool, store, { origin: 'online', orderId: 'A2', email: 'pepe@mail.com', total: 20000, currency: 'ARS' });

    const lista = await (await get('/admin')).text();
    assert.match(lista, /Morph/);
    assert.match(lista, /Período de prueba/);

    // Ficha del socio: saldos y movimientos, y queda en el registro que se miró.
    const ficha = await (await get(`/admin/socios/${persona.id}`)).text();
    assert.match(ficha, /ZIGEME \(generales\)/);
    assert.match(ficha, /\+50/);
    const busqueda = await (await get('/admin/socios?q=pepe')).text();
    assert.match(busqueda, /pepe@mail\.com/);

    // Pago: marcado como que debe.
    await post(`/admin/tiendas/${store.id}/pago`, { estado: 'debe', hasta: '', nota: 'no pagó diciembre' });
    assert.match(await (await get('/admin?estado=debe')).text(), /Morph/);

    // Suspender: desaparece de la app, no suma puntos y sigue suspendida aunque reinstale.
    assert.equal((await post(`/admin/tiendas/${store.id}/suspender`, { motivo: 'No pagó el fee' })).status, 303);
    store = (await pool.query(`SELECT * FROM stores WHERE id = $1`, [store.id])).rows[0];
    assert.equal(store.status, 'suspended');
    const tiendasApp = await (await fetch(base + '/api/stores')).json();
    assert.equal(JSON.stringify(tiendasApp).includes('Morph'), false);
    store = await upsertStore(pool, { platform: 'tiendanube', platformStoreId: '777', accessToken: 'tok2', scopes: 'x' });
    assert.equal(store.status, 'suspended');

    // Entrar como la tienda: token de solo lectura.
    const imp = await post(`/admin/tiendas/${store.id}/entrar`, {});
    const m = imp.headers.get('location').match(/^\/app#soporte=(\d+):(.+)$/);
    assert.ok(m);
    const auth = { authorization: 'Bearer ' + m[2], 'content-type': 'application/json' };
    const me = await (await fetch(base + '/api/company/me', { headers: auth })).json();
    assert.equal(me.soporte, true);
    assert.equal(me.tiendas[0].status, 'suspended');
    const cambio = await fetch(base + `/api/company/stores/${store.id}/settings`, { method: 'POST', headers: auth, body: JSON.stringify({ color: '#000000' }) });
    assert.equal(cambio.status, 403);

    // Reactivar.
    await post(`/admin/tiendas/${store.id}/reactivar`, {});
    assert.equal((await pool.query(`SELECT status FROM stores WHERE id = $1`, [store.id])).rows[0].status, 'active');

    // Registro completo.
    const { rows: acciones } = await pool.query(`SELECT action FROM admin_audit ORDER BY id`);
    assert.deepEqual(acciones.map((a) => a.action), ['password', 'login', 'view_person', 'billing', 'suspend', 'impersonate', 'reactivate']);

    // Corregir datos de un socio: DNI mal cargado, con una compra pendiente con el DNI correcto.
    await recordSale(pool, store, { origin: 'manual', dni: '30999888', total: 30000, currency: 'ARS' });
    await pool.query(`INSERT INTO people (email, dni, password_hash, birth_date) VALUES ('otra@mail.com','40111222','x','1995-01-01')`);
    const datos = (body) => post(`/admin/socios/${persona.id}/datos`, { name: 'Ana López', email: 'ana@mail.com', dni: '30.999.888', birthDate: '1990-01-01', motivo: 'Llamó: DNI mal', ...body });
    // Sin motivo, o con un DNI de otra cuenta: no cambia nada.
    assert.match((await datos({ motivo: '' })).headers.get('location'), /error=/);
    assert.match(decodeURIComponent((await datos({ dni: '40111222' })).headers.get('location')), /Ese DNI ya es de otra cuenta/);
    assert.match(decodeURIComponent((await datos({ birthDate: '2015-01-01' })).headers.get('location')), /mayor de 18/);
    const corregido = await datos({});
    assert.match(decodeURIComponent(corregido.headers.get('location')), /Se acreditaron 1 compra pendiente/);
    let ana = (await pool.query(`SELECT * FROM people WHERE id = $1`, [persona.id])).rows[0];
    assert.equal(ana.dni, '30999888');
    assert.equal(ana.name, 'Ana López');
    assert.equal(ana.email_verified, true);
    // Cambio de email: hay que volver a verificarlo y se avisa al anterior.
    await datos({ email: 'ana.nueva@mail.com', motivo: 'Cambió de email' });
    ana = (await pool.query(`SELECT * FROM people WHERE id = $1`, [persona.id])).rows[0];
    assert.equal(ana.email, 'ana.nueva@mail.com');
    assert.equal(ana.email_verified, false);
    await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(enviados.at(-1), { to: 'ana@mail.com', nuevo: 'ana.nueva@mail.com' });
    const { rows: ediciones } = await pool.query(`SELECT detail FROM admin_audit WHERE action = 'edit_person' ORDER BY id`);
    assert.equal(ediciones.length, 2);
    assert.equal(ediciones[0].detail.dni, '30123456 → 30999888');
    assert.equal(ediciones[1].detail.email, 'ana@mail.com → ana.nueva@mail.com');
    assert.match(await (await get(`/admin/socios/${persona.id}`)).text(), /Cambios anteriores/);

    // Mandar el link de "cambiar la clave" a un socio y a una empresa.
    await post(`/admin/socios/${persona.id}/clave`, {});
    assert.equal(enviados.at(-1).to, 'ana.nueva@mail.com');
    assert.match(enviados.at(-1).reset, /\/app#clave=[A-Za-z0-9_-]{40,}$/);
    const { rows: [reset] } = await pool.query(`SELECT kind, account_id FROM password_resets ORDER BY id DESC LIMIT 1`);
    assert.deepEqual([reset.kind, Number(reset.account_id)], ['person', Number(persona.id)]);
    await pool.query(`UPDATE companies SET login_email = 'morph@demo.com' WHERE id = $1`, [c.id]);
    await post(`/admin/tiendas/${store.id}/clave`, {});
    assert.equal(enviados.at(-1).to, 'morph@demo.com');
    const { rows: links } = await pool.query(`SELECT detail FROM admin_audit WHERE action = 'send_reset' ORDER BY id`);
    assert.deepEqual(links.map((l) => l.detail.email), ['ana.nueva@mail.com', 'morph@demo.com']);

    // Salir cierra la sesión en el servidor.
    const sesion = cookies.zg_admin;
    await post('/admin/salir', {});
    const despues = await fetch(base + '/admin', { redirect: 'manual', headers: { cookie: `zg_admin=${sesion}` } });
    assert.equal(despues.headers.get('location'), '/admin/entrar');
  } finally {
    server.close();
    await pool.end();
  }
});

test('con ADMIN_HOST el panel solo responde en esa dirección', { skip: !url && 'sin TEST_DATABASE_URL' }, async () => {
  const pool = createPool(url);
  const app = express();
  app.use(adminRoutes({ pool, config: { sessionSecret: 's', adminEmails: ['a@b.c'], adminHost: 'admin.zigeme.test' }, mailer: {} }));
  const server = app.listen(0);
  const base = `http://localhost:${server.address().port}`;
  try {
    assert.equal((await fetch(base + '/admin/entrar')).status, 404);
    // fetch no deja cambiar el Host: se usa http.get.
    const status = await new Promise((ok, mal) => http.get(base + '/admin/entrar', { headers: { host: 'admin.zigeme.test' } }, (r) => { r.resume(); ok(r.statusCode) }).on('error', mal));
    assert.equal(status, 200);
  } finally {
    server.close();
    await pool.end();
  }
});
