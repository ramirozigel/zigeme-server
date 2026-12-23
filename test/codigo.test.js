// Entrada de los comercios con un código de un solo uso que llega por email.
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createPool, migrate } from '../src/db.js';
import { createTiendanube } from '../src/platforms/tiendanube.js';
import { tiendanubeRoutes } from '../src/routes/tiendanube.js';
import { companyRoutes } from '../src/routes/company.js';
import { verify } from '../src/core/auth.js';
import { createMailer } from '../src/core/email.js';

const url = process.env.TEST_DATABASE_URL;

test('los emails del comercio dicen cómo entrar', async () => {
  const enviados = [];
  const mailer = createMailer({ apiKey: 'k', from: 'ZIGEME <hola@z.com>', fetchImpl: async (u, o) => { enviados.push(JSON.parse(o.body)); return new Response('{}') } });
  await mailer.sendCompanyCode('d@x.com', '012345', 10);
  assert.match(enviados[0].subject, /012345/);
  assert.match(enviados[0].html, /012345/);
  await mailer.sendBienvenidaComercio('d@x.com', { tienda: '<b>Mi tienda', link: 'https://z.com/app#comercio', soporte: 's@z.com' });
  assert.match(enviados[1].html, /&lt;b&gt;Mi tienda/);
  assert.match(enviados[1].html, /https:\/\/z\.com\/app#comercio/);
});

test('entrar con código, elegir empresa y cambiar el email', { skip: !url && 'sin TEST_DATABASE_URL' }, async () => {
  const pool = createPool(url);
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await migrate(pool);
  const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s });
  let caida = false;
  const fetchImpl = async (u, opts = {}) => {
    if (u.endsWith('/apps/authorize/token')) return json({ access_token: 'tok', scope: '', user_id: JSON.parse(opts.body).code });
    const [, id] = u.match(/\/(\d+)\/store$/) || [];
    if (id) return caida ? json({}, 500) : json({ name: { es: `Tienda ${id}` }, email: id === '9' ? 'Nueve@X.com' : 'Duena@X.com' });
    return json([]);
  };
  const codigos = [], bienvenidas = [];
  const mailer = { async sendCompanyCode(to, code) { codigos.push({ to, code }) }, async sendBienvenidaComercio(to) { bienvenidas.push(to) } };
  const log = { info() {}, warn() {}, error: console.error };
  const config = { appUrl: 'https://zigeme.test', sessionSecret: 'secreto-de-prueba' };
  const tn = createTiendanube({ appId: '1', clientSecret: 's', apiVersion: '2025-03', userAgent: 'ZIGEME', fetchImpl });
  const app = express();
  app.use(tiendanubeRoutes({ pool, tn, config, log, mailer }).router);
  app.use('/api/company', companyRoutes({ pool, config, mailer, log }));
  const server = app.listen(0);
  const base = `http://localhost:${server.address().port}`;
  const post = (p, body, token) => fetch(`${base}/api/company${p}`, { method: 'POST', body: JSON.stringify(body),
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) } });
  const instalar = (id) => fetch(`${base}/tiendanube/callback?code=${id}`, { redirect: 'manual' });
  const pasaUnRato = () => pool.query(`UPDATE company_codes SET created_at = created_at - interval '2 minutes'`);
  const otro = (c) => (c === '000000' ? '111111' : '000000');

  try {
    // Al instalar llega la bienvenida, una sola vez.
    await instalar('1'); await instalar('1');
    assert.deepEqual(bienvenidas, ['duena@x.com']);

    // Un email desconocido recibe la misma respuesta, sin mandar nada.
    assert.deepEqual(await (await post('/code', { email: 'nadie@x.com' })).json(), { ok: true });
    assert.equal(codigos.length, 0);

    // Entra con el email de Tienda Nube. Pedirlo dos veces seguidas no manda otro.
    assert.deepEqual(await (await post('/code', { email: ' DUENA@x.com ' })).json(), { ok: true });
    await post('/code', { email: 'duena@x.com' });
    assert.equal(codigos.length, 1);
    const { to, code } = codigos[0];
    assert.equal(to, 'duena@x.com');
    assert.equal((await post('/sessions', { email: to, code: otro(code) })).status, 400);
    assert.equal((await post('/sessions', { email: 'nadie@x.com', code })).status, 400);
    const s1 = await (await post('/sessions', { email: to, code, remember: true })).json();
    assert.equal(s1.empresas.length, 1);
    const dias = (t) => (verify(config.sessionSecret, t).exp - Date.now() / 1000) / 86400;
    assert.ok(Math.abs(dias(s1.empresas[0].token) - 30) < 0.01);
    assert.equal((await post('/sessions', { email: to, code })).status, 400); // un solo uso

    // Con dos empresas en el mismo email, elige. Sin la casilla, sesión de 12 horas.
    await instalar('2');
    await post('/code', { email: to });
    const s2 = await (await post('/sessions', { email: to, code: codigos.at(-1).code })).json();
    assert.deepEqual(s2.empresas.map((e) => e.tiendas), ['Tienda 1', 'Tienda 2']);
    assert.ok(Math.abs(dias(s2.empresas[0].token) - 0.5) < 0.01);

    // Cinco intentos fallidos anulan el código, y el sexto no pasa ni con el correcto.
    await post('/code', { email: to });
    const c3 = codigos.at(-1).code;
    for (let i = 0; i < 5; i++) await post('/sessions', { email: to, code: otro(c3) });
    assert.equal((await post('/sessions', { email: to, code: c3 })).status, 400);

    // Vencido.
    await post('/code', { email: to });
    await pool.query(`UPDATE company_codes SET expires_at = now() - interval '1 second'`);
    assert.equal((await post('/sessions', { email: to, code: codigos.at(-1).code })).status, 400);

    // Más de 5 por hora: avisa, también para emails que no existen.
    await pasaUnRato(); await post('/code', { email: to });
    await pasaUnRato();
    assert.equal((await post('/code', { email: to })).status, 429);
    for (let i = 0; i < 4; i++) { await pasaUnRato(); await post('/code', { email: 'nadie@x.com' }) }
    await pasaUnRato();
    assert.equal((await post('/code', { email: 'nadie@x.com' })).status, 429);

    // Cambiar el email: vale recién cuando se confirma, y solo con el código de esa empresa.
    const [t1, t2] = s2.empresas.map((e) => e.token);
    assert.deepEqual(await (await post('/access', { name: 'Mi empresa', email: 'nuevo@x.com' }, t1)).json(), { ok: true, confirmar: 'nuevo@x.com' });
    const cambio = codigos.at(-1);
    assert.equal(cambio.to, 'nuevo@x.com');
    const me = async (t) => (await (await fetch(`${base}/api/company/me`, { headers: { authorization: `Bearer ${t}` } })).json()).empresa;
    assert.equal((await me(t1)).accessEmail, 'duena@x.com');
    assert.equal((await me(t1)).name, 'Mi empresa');
    assert.equal((await post('/access/confirm', { code: cambio.code }, t2)).status, 400);
    assert.equal((await post('/sessions', { email: 'nuevo@x.com', code: cambio.code })).status, 400);
    assert.equal((await post('/access/confirm', { code: cambio.code }, t1)).status, 200);
    assert.equal((await me(t1)).accessEmail, 'nuevo@x.com');
    await post('/code', { email: 'nuevo@x.com' });
    assert.equal((await post('/sessions', { email: 'nuevo@x.com', code: codigos.at(-1).code })).status, 200);

    // Si Tienda Nube falla al instalar, igual entra y el email se completa la próxima vez.
    caida = true;
    const r9 = await instalar('9');
    const fp = await fetch(`${base}/api/company/from-panel`, { method: 'POST', headers: { cookie: r9.headers.get('set-cookie').split(';')[0] } });
    assert.equal(fp.status, 200);
    caida = false;
    await instalar('9');
    assert.equal(bienvenidas.at(-1), 'nueve@x.com');
    assert.equal((await me((await fp.json()).token)).accessEmail, 'nueve@x.com');
  } finally {
    server.close();
    await pool.end();
  }
});
