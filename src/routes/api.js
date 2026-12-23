// API para la app de personas (la billetera ZIGEME).
// Todas las respuestas son JSON. Autenticación: header "Authorization: Bearer <token>".
import express from 'express';
import crypto from 'node:crypto';
import { hashPassword, checkPassword, sign, verify } from '../core/auth.js';
import { normalizarEmail, normalizarDni } from '../core/points.js';
import { nivelPorGasto, programaNiveles } from '../core/niveles.js';
import { borrarCuenta } from '../core/borrarCuenta.js';
import { enSegundoPlano } from '../core/background.js';
import { claimPendingPurchases, balances, redeem, welcomeCoupon, redeemStampCard, httpError } from '../core/ledger.js';

const TOKEN_TTL = 30 * 86400;
const CODE_TTL_MIN = 15;
const hashCode = (code) => crypto.createHash('sha256').update(String(code)).digest('hex');

export function apiRoutes({ pool, config, adapterFor, mailer }) {
  const r = express.Router();

  // CORS: la app de cliente puede estar publicada en otro dominio (ALLOWED_ORIGINS, separados por coma).
  const allowed = (process.env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
  r.use((req, res, next) => {
    const origin = req.headers.origin;
    if (origin && allowed.includes(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    }
    if (req.method === 'OPTIONS') return res.status(204).end();
    next();
  });
  r.use(express.json());

  const wrap = (fn) => (req, res) => fn(req, res).catch((e) => {
    if (e.code === '23505') return res.status(409).json({ error: 'Ese email o DNI ya tiene una cuenta' });
    if (!e.status) console.error(e);
    res.status(e.status || 500).json({ error: e.status ? e.message : 'Error inesperado' });
  });

  function auth(req) {
    const token = (req.headers.authorization || '').replace(/^Bearer /i, '');
    const data = verify(config.sessionSecret, token);
    if (!data?.personId) throw httpError(401, 'Iniciá sesión');
    return data.personId;
  }

  async function sendCode(personId, email) {
    const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
    await pool.query(`UPDATE email_codes SET used_at = now() WHERE person_id = $1 AND used_at IS NULL`, [personId]);
    await pool.query(
      `INSERT INTO email_codes (person_id, code_hash, expires_at) VALUES ($1,$2, now() + ($3 || ' minutes')::interval)`,
      [personId, hashCode(code), String(CODE_TTL_MIN)]);
    return mailer.sendCode(email, code); // en modo prueba devuelve { testCode }
  }

  // Registro: DNI, email, nombre, clave y fecha de nacimiento. Mayores de 18. Luego se verifica el email.
  r.post('/people', wrap(async (req, res) => {
    const email = normalizarEmail(req.body.email);
    const dni = normalizarDni(req.body.dni);
    const name = String(req.body.name || '').trim().slice(0, 80) || null;
    const { password, birthDate, acceptsPrivacy } = req.body;
    if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw httpError(400, 'Email inválido');
    if (!dni) throw httpError(400, 'DNI inválido');
    if (!password || password.length < 8) throw httpError(400, 'La clave debe tener al menos 8 caracteres');
    const nac = new Date(birthDate);
    if (!birthDate || isNaN(nac)) throw httpError(400, 'Fecha de nacimiento inválida');
    if ((Date.now() - nac.getTime()) / (365.25 * 86400000) < 18) throw httpError(400, 'Tenés que ser mayor de 18 años');
    if (!acceptsPrivacy) throw httpError(400, 'Tenés que aceptar la política de privacidad y los términos');

    const { rows: [p] } = await pool.query(
      `INSERT INTO people (email, dni, name, password_hash, birth_date) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
      [email, dni, name, await hashPassword(password), birthDate]);
    // La cuenta ya quedó creada: si el email falla, no se corta el registro (se puede pedir el código de nuevo).
    const sent = await sendCode(p.id, email).catch((e) => {
      console.error('No se pudo mandar el código de verificación', e.message);
      return { emailError: 'No pudimos mandarte el código. Tocá "Reenviar código" en unos minutos.' };
    });
    res.status(201).json({ token: sign(config.sessionSecret, { personId: p.id }, TOKEN_TTL), emailVerified: false, ...sent });
  }));

  // Verificación del email. Recién acá se acreditan los puntos pendientes.
  r.post('/people/verify', wrap(async (req, res) => {
    const personId = auth(req);
    const { rows: [c] } = await pool.query(
      `SELECT * FROM email_codes WHERE person_id = $1 AND used_at IS NULL AND expires_at > now()
       ORDER BY id DESC LIMIT 1`, [personId]);
    if (!c) throw httpError(400, 'El código venció. Pedí uno nuevo.');
    if (c.attempts >= 5) throw httpError(429, 'Demasiados intentos. Pedí un código nuevo.');
    if (c.code_hash !== hashCode(String(req.body.code || '').trim())) {
      await pool.query(`UPDATE email_codes SET attempts = attempts + 1 WHERE id = $1`, [c.id]);
      throw httpError(400, 'Código incorrecto');
    }
    await pool.query(`UPDATE email_codes SET used_at = now() WHERE id = $1`, [c.id]);
    const { rows: [p] } = await pool.query(
      `UPDATE people SET email_verified = true WHERE id = $1 RETURNING email, dni`, [personId]);
    const claimed = await claimPendingPurchases(pool, personId, p);
    res.json({ emailVerified: true, comprasRecuperadas: claimed });
  }));

  r.post('/people/resend', wrap(async (req, res) => {
    const personId = auth(req);
    const { rows: [p] } = await pool.query(`SELECT email, email_verified FROM people WHERE id = $1`, [personId]);
    if (!p) throw httpError(401, 'Iniciá sesión');
    if (p.email_verified) return res.json({ emailVerified: true });
    res.json({ emailVerified: false, ...(await sendCode(personId, p.email)) });
  }));

  // Login con email o DNI.
  r.post('/sessions', wrap(async (req, res) => {
    const id = String(req.body.id || req.body.email || '').trim();
    const email = id.includes('@') ? normalizarEmail(id) : null;
    const dni = email ? null : normalizarDni(id);
    if (!email && !dni) throw httpError(400, 'Escribí tu DNI o tu email');
    const { rows: [p] } = await pool.query(
      `SELECT id, password_hash, email_verified FROM people WHERE email = $1 OR dni = $2`, [email, dni]);
    if (!p || !(await checkPassword(req.body.password || '', p.password_hash))) {
      throw httpError(401, 'Datos o clave incorrectos');
    }
    res.json({ token: sign(config.sessionSecret, { personId: p.id }, TOKEN_TTL), emailVerified: p.email_verified });
  }));

  r.get('/me', wrap(async (req, res) => {
    const { rows: [p] } = await pool.query(
      `SELECT id, email, dni, name, to_char(birth_date, 'YYYY-MM-DD') AS "birthDate",
              email_verified AS "emailVerified", created_at AS "createdAt",
              NOT EXISTS (SELECT 1 FROM email_opt_outs o WHERE o.email = people.email) AS "recibeResumen"
       FROM people WHERE id = $1`, [auth(req)]);
    if (!p) throw httpError(401, 'Iniciá sesión');
    res.json(p);
  }));

  // Preferencias: recibir o no el resumen de puntos el día después de cada compra.
  r.post('/me/preferences', wrap(async (req, res) => {
    const { rows: [p] } = await pool.query(`SELECT email FROM people WHERE id = $1`, [auth(req)]);
    if (!p) throw httpError(401, 'Iniciá sesión');
    if (typeof req.body.recibeResumen !== 'boolean') throw httpError(400, 'Falta recibeResumen');
    if (req.body.recibeResumen) await pool.query(`DELETE FROM email_opt_outs WHERE email = $1`, [p.email]);
    else await pool.query(`INSERT INTO email_opt_outs (email) VALUES ($1) ON CONFLICT DO NOTHING`, [p.email]);
    res.json({ recibeResumen: req.body.recibeResumen });
  }));

  // Borrar la cuenta desde la app. Pide la clave para confirmar que es la persona. No se puede deshacer.
  r.post('/me/delete', wrap(async (req, res) => {
    const personId = auth(req);
    const { rows: [p] } = await pool.query(`SELECT password_hash FROM people WHERE id = $1`, [personId]);
    if (!p) throw httpError(401, 'Iniciá sesión');
    if (!(await checkPassword(String(req.body.password || ''), p.password_hash))) throw httpError(403, 'La clave no es correcta');
    const email = await borrarCuenta(pool, personId);
    if (email) enSegundoPlano(mailer.sendCuentaBorrada(email, config.supportEmail || 'soporte@zigeme.com.ar'), console, 'No se pudo avisar el borrado de la cuenta');
    res.json({ ok: true });
  }));

  r.get('/me/points', wrap(async (req, res) => {
    res.json({ saldos: await balances(pool, auth(req)) });
  }));

  // Compras y movimientos de puntos de la persona.
  r.get('/me/activity', wrap(async (req, res) => {
    const { rows } = await pool.query(
      `SELECT m.id, m.created_at AS date, m.points, m.reason, m.store_id AS "storeId", s.name AS "storeName",
              p.amount, p.origin
       FROM point_movements m
       LEFT JOIN stores s ON s.id = m.store_id
       LEFT JOIN purchases p ON p.id = m.purchase_id
       WHERE m.person_id = $1 ORDER BY m.id DESC LIMIT 100`, [auth(req)]);
    res.json({ movimientos: rows });
  }));

  // Cupones de la persona: los de canjes y los de bienvenida.
  r.get('/me/coupons', wrap(async (req, res) => {
    const personId = auth(req);
    const { rows } = await pool.query(
      `SELECT 'canje' AS kind, r.coupon_code AS code, w.title AS title, r.store_id AS "storeId", s.name AS "storeName",
              COALESCE(w.product_url, s.url) AS "storeUrl", r.created_at AS date, (r.created_at + (w.valid_days || ' days')::interval)::date AS "endDate"
       FROM redemptions r JOIN rewards w ON w.id = r.reward_id JOIN stores s ON s.id = r.store_id
       WHERE r.person_id = $1 AND r.status = 'issued' AND r.cancelled_at IS NULL
       UNION ALL
       SELECT 'bienvenida', c.coupon_code, c.pct::int || '% off en tu primera compra', c.store_id, s.name,
              s.url, c.created_at, (c.created_at + interval '30 days')::date
       FROM welcome_coupons c JOIN stores s ON s.id = c.store_id
       WHERE c.person_id = $1
       UNION ALL
       SELECT 'sellos', k.coupon_code, k.title || ' (tarjeta de sellos)', k.store_id, s.name, s.url, k.created_at, k.end_date
       FROM stamp_cards k JOIN stores s ON s.id = k.store_id
       WHERE k.person_id = $1 AND k.status = 'issued'
       ORDER BY date DESC`, [personId]);
    res.json({ cupones: rows });
  }));

  // Tiendas adheridas (directorio) con su cupón de bienvenida.
  r.get('/stores', wrap(async (req, res) => {
    const { rows } = await pool.query(
      `SELECT s.id, s.name, s.url, s.color, s.logo, s.platform, s.welcome_coupon_pct::float AS "welcomePct",
              CASE WHEN sp.active THEN json_build_object('minAmount', sp.min_amount::float, 'needed', sp.stamps_needed, 'title', sp.reward_title) END AS sellos,
              CASE WHEN tp.active THEN json_build_object('months', tp.months, 'gold', tp.gold_min::float, 'platinum', tp.platinum_min::float, 'zafiro', tp.zafiro_min::float) END AS niveles
       FROM stores s LEFT JOIN stamp_programs sp ON sp.store_id = s.id LEFT JOIN tier_programs tp ON tp.store_id = s.id
       WHERE s.status = 'active' AND COALESCE(s.tn_subscription, 'active') = 'active' ORDER BY s.name`);
    res.json({ tiendas: rows });
  }));

  r.post('/stores/:id/welcome-coupon', wrap(async (req, res) => {
    const personId = auth(req);
    res.status(201).json(await welcomeCoupon(pool, adapterFor, { personId, storeId: Number(req.params.id) }));
  }));

  // Sellos de la persona en cada tienda con tarjeta activa.
  r.get('/me/stamps', wrap(async (req, res) => {
    const personId = auth(req);
    const { rows } = await pool.query(
      `SELECT sp.store_id AS "storeId", sp.stamps_needed AS needed,
              GREATEST(0, (SELECT COUNT(*) FROM purchases p WHERE p.person_id = $1 AND p.store_id = sp.store_id AND p.stamp AND p.status = 'credited')
                        - (SELECT COALESCE(SUM(stamps_used),0) FROM stamp_cards k WHERE k.person_id = $1 AND k.store_id = sp.store_id AND k.status <> 'failed'))::int AS have
       FROM stamp_programs sp JOIN stores s ON s.id = sp.store_id AND s.status = 'active'
       WHERE sp.active`, [personId]);
    res.json({ sellos: rows });
  }));

  // Nivel de la persona (Bronce, Gold, Platinum, Zafiro) en cada tienda con niveles activos.
  r.get('/me/levels', wrap(async (req, res) => {
    const personId = auth(req);
    const { rows } = await pool.query(
      `SELECT tp.*, (SELECT COALESCE(SUM(p.amount),0) FROM purchases p
                     WHERE p.person_id = $1 AND p.store_id = tp.store_id AND p.status = 'credited'
                       AND p.created_at >= now() - make_interval(months => tp.months))::float AS gastado
       FROM tier_programs tp JOIN stores s ON s.id = tp.store_id AND s.status = 'active'
       WHERE tp.active`, [personId]);
    res.json({ niveles: rows.map((t) => ({ storeId: t.store_id, gastado: t.gastado, ...nivelPorGasto(t.gastado, programaNiveles(t)) })) });
  }));

  r.post('/stores/:id/stamp-card', wrap(async (req, res) => {
    const personId = auth(req);
    res.status(201).json(await redeemStampCard(pool, adapterFor, { personId, storeId: Number(req.params.id) }));
  }));

  r.get('/rewards', wrap(async (req, res) => {
    const { rows } = await pool.query(
      `SELECT r.id, r.store_id, r.title, r.cost_points, r.coupon_type, r.coupon_value, r.valid_days, s.name AS store_name,
              r.product_id, r.product_name, r.product_image, r.product_url, r.product_price::float AS product_price
       FROM rewards r LEFT JOIN stores s ON s.id = r.store_id
       WHERE r.active AND (r.store_id IS NULL OR s.status = 'active') ORDER BY r.cost_points`);
    res.json({ premios: rows });
  }));

  r.post('/redemptions', wrap(async (req, res) => {
    const personId = auth(req);
    const result = await redeem(pool, adapterFor, {
      personId, rewardId: Number(req.body.rewardId), storeId: req.body.storeId ? Number(req.body.storeId) : null });
    res.status(201).json(result);
  }));

  return r;
}
