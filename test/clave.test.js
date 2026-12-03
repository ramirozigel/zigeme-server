// "¿Olvidaste tu clave?" de punta a punta. Se saltea si no hay TEST_DATABASE_URL.
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createPool, migrate } from '../src/db.js';
import { apiRoutes } from '../src/routes/api.js';
import { companyRoutes } from '../src/routes/company.js';
import { passwordRoutes, baseUrlFor } from '../src/routes/password.js';
import { createMailer } from '../src/core/email.js';
import { hashPassword } from '../src/core/auth.js';

const url = process.env.TEST_DATABASE_URL;

test('el link se arma solo con dominios propios', () => {
  const config = { appUrl: 'https://zigeme-server.onrender.com' };
  const req = (host) => ({ get: () => host, protocol: 'http' });
  assert.equal(baseUrlFor(req('zigeme.com.ar'), config), 'https://zigeme.com.ar');
  assert.equal(baseUrlFor(req('zigeme-server.onrender.com'), config), 'https://zigeme-server.onrender.com');
  assert.equal(baseUrlFor(req('sitio-trucho.com'), config), 'https://zigeme-server.onrender.com');
});

test('el email del link usa Resend y el diseño ZIGEME', async () => {
  let enviado;
  const mailer = createMailer({ apiKey: 'k', from: 'ZIGEME <hola@zigeme.com.ar>', fetchImpl: async (u, o) => { enviado = JSON.parse(o.body); return new Response('{}') } });
  await mailer.sendReset('ana@mail.com', 'https://zigeme.com.ar/app#clave=abc', 60);
  assert.deepEqual(enviado.to, ['ana@mail.com']);
  assert.match(enviado.html, /ZIGEME/);
  assert.match(enviado.html, /href="https:\/\/zigeme\.com\.ar\/app#clave=abc"/);
  assert.match(enviado.text, /60 minutos/);
});

test('olvidé mi clave: cliente y empresa', { skip: !url && 'sin TEST_DATABASE_URL' }, async () => {
  const pool = createPool(url);
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await migrate(pool);
  const config = { appUrl: 'https://zigeme.test', sessionSecret: 'secreto-de-prueba' };
  const mailer = createMailer({});
  const app = express();
  app.use('/api/company', companyRoutes({ pool, config }));
  app.use('/api/password', passwordRoutes({ pool, config, mailer, log: { error() {} } }));
  app.use('/api', apiRoutes({ pool, config, adapterFor: () => null, mailer }));
  const server = app.listen(0);
  const base = `http://localhost:${server.address().port}`;
  const post = (p, body, headers = {}) => fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });

  try {
    await pool.query(`INSERT INTO people (email, dni, password_hash, birth_date, email_verified) VALUES ('ana@mail.com','30123456',$1,'1990-01-01',true)`, [await hashPassword('clave-vieja')]);
    await pool.query(`INSERT INTO companies (name, login_email, password_hash) VALUES ('Empresa','empresa@demo.com',$1)`, [await hashPassword('clave-empresa')]);

    // No revela si la cuenta existe: misma respuesta, sin link.
    const nadie = await post('/api/password/forgot', { kind: 'person', id: 'nadie@mail.com' });
    assert.equal(nadie.status, 200);
    assert.deepEqual(await nadie.json(), { ok: true });

    // Cliente pide el link con su DNI (con puntos). El link sale del dominio permitido.
    const f = await (await post('/api/password/forgot', { kind: 'person', id: '30.123.456' })).json();
    assert.equal(f.ok, true);
    assert.match(f.testLink, /^https:\/\/zigeme\.test\/app#clave=[A-Za-z0-9_-]{40,}$/);
    const token = f.testLink.split('#clave=')[1];
    const { rows: [guardado] } = await pool.query(`SELECT token_hash FROM password_resets`);
    assert.notEqual(guardado.token_hash, token); // se guarda el hash, no el token

    // Pedirlo de nuevo enseguida no manda otro email.
    assert.equal((await (await post('/api/password/forgot', { kind: 'person', id: 'ana@mail.com' })).json()).testLink, undefined);

    assert.equal((await post('/api/password/reset', { token, password: 'corta' })).status, 400);
    const ok = await post('/api/password/reset', { token, password: 'clave-nueva' });
    assert.equal(ok.status, 200);
    const { kind, token: sesion } = await ok.json();
    assert.equal(kind, 'person');
    assert.equal((await fetch(`${base}/api/me`, { headers: { authorization: `Bearer ${sesion}` } })).status, 200);

    // Un solo uso.
    assert.equal((await post('/api/password/reset', { token, password: 'otra-clave-1' })).status, 400);
    assert.equal((await post('/api/sessions', { id: 'ana@mail.com', password: 'clave-vieja' })).status, 401);
    assert.equal((await post('/api/sessions', { id: 'ana@mail.com', password: 'clave-nueva' })).status, 200);

    // Vencido (más de 1 hora).
    await pool.query(`DELETE FROM password_resets`);
    const f2 = await (await post('/api/password/forgot', { kind: 'person', id: 'ana@mail.com' })).json();
    await pool.query(`UPDATE password_resets SET expires_at = now() - interval '1 second'`);
    assert.equal((await post('/api/password/reset', { token: f2.testLink.split('#clave=')[1], password: 'clave-nueva-2' })).status, 400);

    // Empresa: el link de cliente no sirve para la empresa y viceversa.
    assert.deepEqual(await (await post('/api/password/forgot', { kind: 'company', id: 'ana@mail.com' })).json(), { ok: true });
    // Un Host falso no puede cambiar el dominio del link.
    const fc = await (await post('/api/password/forgot', { kind: 'company', id: 'Empresa@Demo.com' }, { 'x-forwarded-host': 'sitio-trucho.com' })).json();
    assert.match(fc.testLink, /^https:\/\/zigeme\.test\//);
    const rc = await (await post('/api/password/reset', { token: fc.testLink.split('#clave=')[1], password: 'empresa-nueva' })).json();
    assert.equal(rc.kind, 'company');
    assert.equal((await fetch(`${base}/api/company/me`, { headers: { authorization: `Bearer ${rc.token}` } })).status, 200);
    assert.equal((await post('/api/company/sessions', { email: 'empresa@demo.com', password: 'empresa-nueva' })).status, 200);
  } finally {
    server.close();
    await pool.end();
  }
});
