// API para la app de personas (la billetera ZIGEME).
import express from 'express';
import { hashPassword, checkPassword, sign, verify } from '../core/auth.js';
import { normalizarEmail, normalizarDni } from '../core/points.js';
import { claimPendingPurchases, balances, redeem, httpError } from '../core/ledger.js';

export function apiRoutes({ pool, config, adapterFor }) {
  const r = express.Router();
  r.use(express.json());

  const wrap = (fn) => (req, res) => fn(req, res).catch((e) => {
    if (e.code === '23505') return res.status(409).json({ error: 'Ese email o DNI ya tiene una cuenta' });
    res.status(e.status || 500).json({ error: e.status ? e.message : 'Error inesperado' });
  });

  function auth(req) {
    const token = (req.headers.authorization || '').replace(/^Bearer /i, '');
    const data = verify(config.sessionSecret, token);
    if (!data?.personId) throw httpError(401, 'Iniciá sesión');
    return data.personId;
  }

  // Registro de persona: DNI, email, clave y fecha de nacimiento obligatorios. Mayores de 18.
  r.post('/people', wrap(async (req, res) => {
    const email = normalizarEmail(req.body.email);
    const dni = normalizarDni(req.body.dni);
    const { password, birthDate, acceptsPrivacy } = req.body;
    if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw httpError(400, 'Email inválido');
    if (!dni) throw httpError(400, 'DNI inválido');
    if (!password || password.length < 8) throw httpError(400, 'La clave debe tener al menos 8 caracteres');
    const nac = new Date(birthDate);
    if (isNaN(nac)) throw httpError(400, 'Fecha de nacimiento inválida');
    const edad = (Date.now() - nac.getTime()) / (365.25 * 86400000);
    if (edad < 18) throw httpError(400, 'Tenés que ser mayor de 18 años');
    if (!acceptsPrivacy) throw httpError(400, 'Tenés que aceptar la política de privacidad');

    const { rows: [p] } = await pool.query(
      `INSERT INTO people (email, dni, password_hash, birth_date) VALUES ($1,$2,$3,$4) RETURNING id`,
      [email, dni, await hashPassword(password), birthDate]);
    // TODO: verificar el email con un código antes de pasar los puntos pendientes.
    const claimed = await claimPendingPurchases(pool, p.id, { email, dni });
    res.status(201).json({ token: sign(config.sessionSecret, { personId: p.id }, 30 * 86400), comprasRecuperadas: claimed });
  }));

  r.post('/sessions', wrap(async (req, res) => {
    const email = normalizarEmail(req.body.email);
    const { rows: [p] } = await pool.query(`SELECT id, password_hash FROM people WHERE email = $1`, [email]);
    if (!p || !(await checkPassword(req.body.password || '', p.password_hash))) {
      throw httpError(401, 'Email o clave incorrectos');
    }
    res.json({ token: sign(config.sessionSecret, { personId: p.id }, 30 * 86400) });
  }));

  r.get('/me/points', wrap(async (req, res) => {
    res.json({ saldos: await balances(pool, auth(req)) });
  }));

  // Tiendas adheridas (directorio) con su cupón de bienvenida.
  r.get('/stores', wrap(async (req, res) => {
    const { rows } = await pool.query(
      `SELECT id, name, url, welcome_coupon_pct FROM stores WHERE status = 'active' ORDER BY name`);
    res.json({ tiendas: rows });
  }));

  r.get('/rewards', wrap(async (req, res) => {
    const { rows } = await pool.query(
      `SELECT r.*, s.name AS store_name FROM rewards r LEFT JOIN stores s ON s.id = r.store_id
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
