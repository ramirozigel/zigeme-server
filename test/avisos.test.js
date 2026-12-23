// Notificaciones al celular. La parte con base se saltea si no hay TEST_DATABASE_URL.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import express from 'express';
import { createPool, migrate } from '../src/db.js';
import { sign } from '../src/core/auth.js';
import { recordSale } from '../src/core/ledger.js';
import { createPush, suscripcionValida } from '../src/core/push.js';
import { createAvisos, validarTexto, armarTexto, AVISOS } from '../src/core/avisos.js';
import { apiRoutes } from '../src/routes/api.js';
import { companyRoutes } from '../src/routes/company.js';
import { avisosRoutes } from '../src/routes/avisos.js';

const url = process.env.TEST_DATABASE_URL;
const config = { appUrl: 'https://zigeme.test', sessionSecret: 'secreto-de-prueba' };
const DIA = 86400000;

function celular(n, host = 'fcm.googleapis.com') {
  const ec = crypto.createECDH('prime256v1');
  return { endpoint: `https://${host}/send/${n}`, keys: { p256dh: ec.generateKeys('base64url'), auth: crypto.randomBytes(16).toString('base64url') } };
}

test('textos de la tienda: datos válidos, dato obligatorio y largo', () => {
  assert.deepEqual(validarTexto('puntos', '  '), { body: null });
  assert.deepEqual(validarTexto('puntos', AVISOS.puntos.texto), { body: null });
  assert.equal(validarTexto('puntos', '¡Genia!\n {puntos} más').body, '¡Genia! {puntos} más');
  assert.match(validarTexto('puntos', '20% off hoy').error, /tiene que incluir \{puntos\}/);
  assert.match(validarTexto('puntos', '{puntos} {clave}').error, /no existe el dato \{clave\}/);
  assert.match(validarTexto('puntos', '{puntos}' + 'a'.repeat(120)).error, /hasta 120/);
  for (const k of Object.keys(AVISOS)) assert.ok(AVISOS[k].texto.includes(`{${AVISOS[k].requiere}}`));
  assert.equal(armarTexto('{premio} {vence}', { premio: '$& {vence}', vence: 'hoy' }), '$& {vence} hoy');
});

test('solo se aceptan direcciones de los servicios de notificaciones', () => {
  assert.ok(suscripcionValida(celular(1)));
  assert.ok(suscripcionValida(celular(1, 'web.push.apple.com')));
  assert.ok(suscripcionValida(celular(1, 'updates.push.services.mozilla.com')));
  for (const h of ['169.254.169.254', 'localhost', 'fcm.googleapis.com.malo.com', 'malopush.apple.com', 'fcm.googleapis.com:8080']) assert.equal(suscripcionValida(celular(1, h)), false, h);
  assert.equal(suscripcionValida({ ...celular(1), endpoint: 'http://fcm.googleapis.com/x' }), false);
  assert.equal(suscripcionValida({ endpoint: 'https://fcm.googleapis.com/x' }), false);
  assert.equal(suscripcionValida(null), false);
});

test('avisos de punta a punta', { skip: !url && 'sin TEST_DATABASE_URL' }, async () => {
  const pool = createPool(url);
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await migrate(pool);
  const q = async (sql, v) => (await pool.query(sql, v)).rows;

  let salidas = [], falla = null;
  const enviarWeb = async (sub, cuerpo, opts) => {
    if (falla) throw Object.assign(new Error('x'), { statusCode: falla });
    salidas.push({ endpoint: sub.endpoint, opts, ...JSON.parse(cuerpo) });
  };
  const tomar = () => { const s = salidas; salidas = []; return s };
  const log = { error() {} };
  const push = createPush({ pool, config, log, enviarWeb });
  const avisos = createAvisos({ pool, push, config, log });
  const app = express();
  app.use('/api/company', companyRoutes({ pool, config, avisos, log }));
  app.use('/api', apiRoutes({ pool, config, push }));
  app.use(avisosRoutes({ pool }));
  const server = app.listen(0);
  const base = `http://localhost:${server.address().port}`;
  const http = (token) => async (path, body) => {
    const r = await fetch(base + '/api' + path, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: body && JSON.stringify(body) });
    return { status: r.status, ...(await r.json()) };
  };

  try {
    const [emp] = await q(`INSERT INTO companies (name) VALUES ('E') RETURNING id`);
    const logo = 'data:image/png;base64,' + Buffer.from('png').toString('base64');
    const [t] = await q(`INSERT INTO stores (company_id, platform, platform_store_id, name, logo) VALUES ($1,'tiendanube','1','La Casa',$2) RETURNING *`, [emp.id, logo]);
    const persona = async (n) => (await q(`INSERT INTO people (email, dni, password_hash, birth_date, email_verified) VALUES ($1,$2,'x','1990-01-01',true) RETURNING id`, [`p${n}@mail.com`, `3000000${n}`]))[0].id;
    const ana = await persona(1), beto = await persona(2);
    const deAna = http(sign(config.sessionSecret, { personId: ana }, 600)), deBeto = http(sign(config.sessionSecret, { personId: beto }, 600));
    const deTienda = http(sign(config.sessionSecret, { companyId: Number(emp.id), kind: 'company' }, 600));
    let orden = 0;
    const comprar = async (n, monto, fecha) => {
      const { purchase } = await recordSale(pool, t, { origin: 'online', orderId: String(++orden), email: `p${n}@mail.com`, total: monto });
      if (fecha) await q(`UPDATE purchases SET created_at = $2 WHERE id = $1`, [purchase.id, fecha]);
      await avisos.porCompra(purchase);
      return purchase;
    };
    await q(`INSERT INTO rewards (store_id, title, cost_points, coupon_type, coupon_value, announced_at) VALUES ($1,'10% off',50,'percentage',10,now()), ($1,'20% off',100,'percentage',20,now())`, [t.id]);

    // Sin celulares activados no sale ni se anota nada.
    await comprar(1, 5000);
    assert.equal(tomar().length, 0);
    assert.equal((await q(`SELECT 1 FROM notifications_sent`)).length, 0);

    // La clave que firma se crea una vez y no cambia.
    const { publicKey } = await deAna('/push/key');
    assert.equal(publicKey.length, 87);
    assert.equal(await createPush({ pool, config }).clavePublica(), publicKey);
    assert.equal((await http('')('/push/key')).status, 401);

    // Activar: las promociones arrancan apagadas.
    assert.equal((await deAna('/me/push', { subscription: celular(1, 'localhost') })).status, 400);
    const cel = celular('ana');
    const alta = await deAna('/me/push', { subscription: cel });
    assert.equal(alta.celulares, 1);
    assert.deepEqual(alta.avisos, { puntos: true, premios: true, cupones: true, promos: false });
    await deBeto('/me/push', { subscription: celular('beto') });

    // Puntos, con el nombre y el logo de la tienda. La misma compra no se avisa dos veces.
    const p = await comprar(1, 1000);
    let [a] = tomar();
    assert.equal(a.title, 'La Casa');
    assert.equal(a.body, 'Sumaste 1 punto con tu compra. Ya tenés 6 puntos.');
    assert.equal(a.url, `/app#marca-${t.id}`);
    assert.match(a.icon, /^https:\/\/zigeme\.test\/logo-tienda\/\d+\?v=/);
    assert.equal(a.opts.vapidDetails.publicKey, publicKey);
    await avisos.porCompra(p);
    assert.equal(tomar().length, 0);
    const img = await fetch(`${base}/logo-tienda/${t.id}`);
    assert.equal(img.headers.get('content-type'), 'image/png');
    assert.equal(await img.text(), 'png');
    await comprar(1, 900); // no llega a un punto
    assert.equal(tomar().length, 0);

    // Le alcanza para un premio: un solo aviso, y no se repite en la compra siguiente.
    await comprar(1, 50000);
    [a] = tomar(); assert.match(a.body, /Ya podés canjear 10% off/);
    await comprar(1, 1000);
    [a] = tomar(); assert.match(a.body, /^Sumaste 1 punto/);

    // La tienda cambia textos y apaga avisos.
    assert.equal((await deTienda(`/company/stores/${t.id}/notifications`, { avisos: [{ kind: 'puntos', active: true, texto: 'Promo!' }] })).status, 400);
    assert.equal((await deTienda(`/company/stores/${t.id}/notifications`, { avisos: [{ kind: 'toString', active: true }] })).status, 400);
    await deTienda(`/company/stores/${t.id}/notifications`, { avisos: [{ kind: 'puntos', active: true, texto: '¡Gracias por elegir {tienda}! {puntos} más.' }, { kind: 'premio', active: false, texto: '' }] });
    const panel = await deTienda(`/company/stores/${t.id}/notifications`);
    assert.deepEqual(panel.clientes, { total: 1, promos: 0 });
    assert.equal(panel.avisos.find((x) => x.kind === 'premio').active, false);
    await comprar(1, 50000); // llega a 100, pero el aviso de premio está apagado: sale el de puntos
    [a] = tomar(); assert.equal(a.body, '¡Gracias por elegir La Casa! 50 puntos más.');
    await deTienda(`/company/stores/${t.id}/notifications`, { avisos: [{ kind: 'puntos', active: true, texto: '' }, { kind: 'premio', active: true, texto: '' }] });

    // Sellos: falta uno, y tarjeta completa.
    await q(`INSERT INTO stamp_programs (store_id, active, min_amount, stamps_needed, reward_title, announced_at) VALUES ($1,true,2000,3,'un bolso',now())`, [t.id]);
    await comprar(2, 2000); assert.match(tomar()[0].body, /^Sumaste 2 puntos/);
    await comprar(2, 2000); assert.equal(tomar()[0].body, 'Te falta 1 sello para un bolso.');
    await comprar(2, 2000); assert.match(tomar()[0].body, /Ya podés canjear un bolso/);

    // Lo que elige la persona: apagar puntos y silenciar la marca.
    assert.equal((await deAna('/me/notifications', { avisos: { puntos: false } })).avisos.puntos, false);
    await comprar(1, 1000); assert.equal(tomar().length, 0);
    await deAna('/me/notifications', { avisos: { puntos: true } });
    assert.deepEqual((await deAna('/me/notifications', { marca: Number(t.id), recibe: false })).silenciadas, [Number(t.id)]);
    await comprar(1, 1000); assert.equal(tomar().length, 0);
    await deAna('/me/notifications', { marca: Number(t.id), recibe: true });

    // Cupones: solo el que vence pronto y no se usó, una vez.
    const [w] = await q(`SELECT id FROM rewards WHERE title = '10% off'`);
    const ahora = new Date('2027-01-20T13:00:00Z');
    const canje = (vence, extra = '') => q(`INSERT INTO redemptions (person_id, reward_id, store_id, coupon_code, status, created_at ${extra && ', ' + extra}) VALUES ($1,$2,$3,'C','issued',$4 ${extra && ', now()'})`, [ana, w.id, t.id, new Date(+ahora + (vence - 30) * DIA)]);
    await canje(3); await canje(10); await canje(-1); await canje(2, 'used_at'); await canje(2, 'cancelled_at');
    falla = 503; // servicio caído: queda para la próxima corrida
    assert.equal((await avisos.diarios(ahora)).cupones, 0);
    falla = null;
    assert.equal((await avisos.diarios(ahora)).cupones, 1);
    assert.equal(tomar()[0].body, 'Tu cupón de 10% off vence en 3 días. ¡No te lo pierdas!');
    assert.equal((await avisos.diarios(ahora)).cupones, 0);

    // Promociones: solo a quien aceptó, los premios nuevos juntos, y como mucho una por semana.
    const nuevo = (title) => deTienda(`/company/stores/${t.id}/rewards`, { title, cost: 30, type: 'shipping' });
    await deBeto('/me/notifications', { avisos: { promos: true } });
    assert.ok((await q(`SELECT promos_at FROM person_notifications WHERE person_id = $1`, [beto]))[0].promos_at);
    await nuevo('Envío gratis');
    await migrate(pool); // reiniciar el servidor no marca el premio como avisado
    assert.equal((await avisos.diarios(ahora)).promos, 1);
    [a] = tomar();
    assert.match(a.endpoint, /beto$/);
    assert.equal(a.body, 'Novedad para vos: Envío gratis por 30 puntos. Miralo en ZIGEME.');
    await nuevo('A'); await nuevo('B');
    assert.equal((await avisos.diarios(new Date(+ahora + DIA))).promos, 0);
    assert.equal((await avisos.diarios(new Date(+ahora + 7 * DIA))).promos, 1);
    // (ese día sale también el aviso del cupón que vencía en 10 días)
    assert.deepEqual(tomar().map((x) => x.body).sort(), ['Novedad para vos: 2 premios nuevos. Miralo en ZIGEME.', 'Tu cupón de 10% off vence en 3 días. ¡No te lo pierdas!']);

    // El celular pasa a otra cuenta: la anterior deja de recibir ahí.
    await deBeto('/me/push', { subscription: cel });
    assert.equal((await deAna('/me/notifications')).celulares, 0);
    assert.equal((await deBeto('/me/push/remove', { endpoint: cel.endpoint })).celulares, 1);

    // Venta cargada a mano desde el panel.
    await deTienda(`/company/stores/${t.id}/sales`, { email: 'p2@mail.com', amount: 1500 });
    await new Promise((r) => setTimeout(r, 200));
    assert.match(tomar()[0].body, /^Sumaste 1 punto /);

    // Desinstaló o sacó el permiso (410): el celular se borra.
    falla = 410;
    await comprar(2, 1000);
    assert.equal((await q(`SELECT 1 FROM push_devices WHERE person_id = $1`, [beto])).length, 0);

  } finally {
    server.close();
    await pool.end();
  }
});
