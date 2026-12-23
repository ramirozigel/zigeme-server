// API del panel de empresa: login propio (código de un solo uso por email) y administración de varias tiendas.
// Autenticación: "Authorization: Bearer <token>" con { companyId }.
import express from 'express';
import crypto from 'node:crypto';
import { sign, verify, readCookie } from '../core/auth.js';
import { normalizarEmail, normalizarDni } from '../core/points.js';
import { recordSale, httpError, storeForAdapter } from '../core/ledger.js';
import { htmlResumen, asuntoResumen } from '../core/emailResumen.js';
import { AVISOS, MAX_TEXTO, avisosDeTienda, validarTexto } from '../core/avisos.js';
import { enSegundoPlano } from '../core/background.js';
import { tx } from '../db.js';
import { comprasConCuenta } from '../core/cuentas.js';
import { NIVELES, programaNiveles, validarNiveles, nivelPorGasto } from '../core/niveles.js';

const TOKEN_TTL = 7 * 86400;     // entrada desde Tienda Nube
const SESION_CORTA = 12 * 3600;  // entrada con código
const SESION_LARGA = 30 * 86400; // con "Mantenerme conectado por 30 días"
const CODIGO_MIN = 10;
const CODIGOS_POR_HORA = 5;
const INTENTOS = 5;
const hashCode = (code) => crypto.createHash('sha256').update(String(code)).digest('hex');
const MAX_LOGO = 300 * 1024; // data URL

export function companyRoutes({ pool, config, adapterFor = () => null, avisos, mailer, log = console }) {
  const r = express.Router();
  r.use(express.json({ limit: '1mb' }));

  const wrap = (fn) => (req, res) => fn(req, res).catch((e) => {
    if (e.code === '23505') return res.status(409).json({ error: 'Ese email ya está en uso por otra empresa' });
    if (!e.status) console.error(e);
    res.status(e.status || 500).json({ error: e.status ? e.message : 'Error inesperado' });
  });
  const tokenFor = (companyId, ttl = TOKEN_TTL) => sign(config.sessionSecret, { companyId: Number(companyId), kind: 'company' }, ttl);

  function auth(req) {
    const data = verify(config.sessionSecret, (req.headers.authorization || '').replace(/^Bearer /i, ''));
    if (!data?.companyId || data.kind !== 'company') throw httpError(401, 'Iniciá sesión como empresa');
    // Modo soporte (el administrador entró como la tienda desde /admin): solo puede mirar.
    if (data.soporte && req.method !== 'GET') throw httpError(403, 'Modo soporte: solo lectura. No se pueden hacer cambios.');
    return data.companyId;
  }
  async function ownStore(req) {
    const companyId = auth(req);
    const { rows: [s] } = await pool.query(
      `SELECT * FROM stores WHERE id = $1 AND company_id = $2`, [Number(req.params.id), companyId]);
    if (!s) throw httpError(404, 'Esa tienda no es de tu empresa');
    return s;
  }

  // Email con el que entra cada empresa: el que eligió o, si no cambió nada, el que tiene en Tienda Nube.
  const EMAIL_ACCESO = `COALESCE(login_email, lower(trim(email)))`;
  const emailValido = (e) => !!e && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e);

  // Crea y manda un código. Se guarda exista o no la cuenta: así los límites no revelan qué emails están registrados.
  async function mandarCodigo(email, { companyId = null, existe = true } = {}) {
    const { rows: [k] } = await pool.query(
      `SELECT COUNT(*)::int AS hora, COUNT(*) FILTER (WHERE created_at > now() - interval '1 minute'
                AND used_at IS NULL AND attempts < $3 AND company_id IS NOT DISTINCT FROM $2)::int AS reciente
       FROM company_codes WHERE email = $1 AND created_at > now() - interval '1 hour'`, [email, companyId, INTENTOS]);
    if (k.reciente) return; // el que se mandó hace menos de un minuto sigue sirviendo
    if (k.hora >= CODIGOS_POR_HORA) throw httpError(429, 'Pediste varios códigos seguidos. Esperá una hora o entrá con tu Tienda Nube.');
    const code = String(crypto.randomInt(0, 1e6)).padStart(6, '0');
    await pool.query(`DELETE FROM company_codes WHERE created_at < now() - interval '1 day'`);
    await pool.query(
      `INSERT INTO company_codes (company_id, email, code_hash, expires_at) VALUES ($1,$2,$3, now() + make_interval(mins => $4))`,
      [companyId, email, hashCode(code), CODIGO_MIN]);
    // Sin esperar, para que la respuesta tarde lo mismo exista o no la cuenta.
    if (existe) enSegundoPlano(mailer.sendCompanyCode(email, code, CODIGO_MIN), log, 'No se pudo mandar el código al comercio');
  }

  // Revisa el último código pedido. Cada intento cuenta antes de comparar y el código sirve una sola vez.
  async function usarCodigo(code, { email = null, companyId = null }) {
    const { rows: [c] } = await pool.query(
      `UPDATE company_codes SET attempts = attempts + 1
       WHERE id = (SELECT id FROM company_codes WHERE company_id IS NOT DISTINCT FROM $1 AND ($2::text IS NULL OR email = $2) ORDER BY id DESC LIMIT 1)
         AND used_at IS NULL AND expires_at > now() AND attempts < $3
       RETURNING id, email, code_hash`, [companyId, email, INTENTOS]);
    if (!c) throw httpError(400, 'El código venció o ya no sirve. Pedí uno nuevo.');
    if (c.code_hash !== hashCode(String(code || '').replace(/\s/g, ''))) throw httpError(400, 'Código incorrecto');
    const { rowCount } = await pool.query(`UPDATE company_codes SET used_at = now() WHERE id = $1 AND used_at IS NULL`, [c.id]);
    if (!rowCount) throw httpError(400, 'El código venció o ya no sirve. Pedí uno nuevo.');
    return c.email;
  }

  // Entrada del comercio: 1) pide el código con su email.
  r.post('/code', wrap(async (req, res) => {
    const email = normalizarEmail(req.body.email);
    if (!emailValido(email)) throw httpError(400, 'Email inválido');
    const { rowCount } = await pool.query(`SELECT 1 FROM companies WHERE ${EMAIL_ACCESO} = $1`, [email]);
    await mandarCodigo(email, { existe: rowCount > 0 });
    res.json({ ok: true });
  }));

  // 2) entra con el código. Con "remember" queda conectado 30 días en ese dispositivo.
  // Un mismo email puede tener más de una empresa (instaló cada tienda por separado): se devuelven todas para elegir.
  r.post('/sessions', wrap(async (req, res) => {
    const email = normalizarEmail(req.body.email);
    if (!email) throw httpError(400, 'Email inválido');
    await usarCodigo(req.body.code, { email });
    const { rows } = await pool.query(
      `SELECT id, name, (SELECT string_agg(s.name, ', ' ORDER BY s.id) FROM stores s WHERE s.company_id = c.id) AS tiendas
       FROM companies c WHERE ${EMAIL_ACCESO} = $1 ORDER BY id`, [email]);
    if (!rows.length) throw httpError(400, 'El código venció o ya no sirve. Pedí uno nuevo.');
    const ttl = req.body.remember === true ? SESION_LARGA : SESION_CORTA;
    res.json({ empresas: rows.map((c) => ({ name: c.name || c.tiendas || 'Tu empresa', tiendas: c.tiendas, token: tokenFor(c.id, ttl) })) });
  }));

  // Entrada desde "Mis aplicaciones" de Tienda Nube: la instalación dejó una cookie firmada.
  r.post('/from-panel', wrap(async (req, res) => {
    const s = verify(config.sessionSecret, readCookie(req, 'zg_panel'));
    let companyId = s?.companyId;
    if (!companyId && s?.storeId) {
      const { rows: [st] } = await pool.query(`SELECT company_id FROM stores WHERE id = $1`, [s.storeId]);
      companyId = st?.company_id;
    }
    if (!companyId) throw httpError(401, 'Entrá desde Mis aplicaciones en el admin de tu tienda');
    res.json({ token: tokenFor(companyId), storeId: s.storeId || null });
  }));

  r.get('/me', wrap(async (req, res) => {
    const companyId = auth(req);
    const { rows: [c] } = await pool.query(
      `SELECT id, name, ${EMAIL_ACCESO} AS "accessEmail" FROM companies WHERE id = $1`, [companyId]);
    if (!c) throw httpError(401, 'Iniciá sesión como empresa');
    const { rows: stores } = await pool.query(
      `SELECT id, name, url, platform, status, color, logo, welcome_coupon_pct::float AS "welcomePct", purchase_email AS "emailCompra", installed_at AS "installedAt",
              COALESCE(tn_subscription, 'active') AS "suscripcion"
       FROM stores WHERE company_id = $1 ORDER BY id`, [companyId]);
    const data = verify(config.sessionSecret, (req.headers.authorization || '').replace(/^Bearer /i, ''));
    res.json({ empresa: c, tiendas: stores, soporte: data?.soporte ? true : undefined });
  }));

  // Nombre de la empresa y email con el que entra. El email nuevo se guarda recién al confirmarlo con un código.
  r.post('/access', wrap(async (req, res) => {
    const companyId = auth(req);
    const email = normalizarEmail(req.body.email);
    if (!emailValido(email)) throw httpError(400, 'Email inválido');
    const name = String(req.body.name || '').trim().slice(0, 80) || null;
    const { rows: [c] } = await pool.query(
      `UPDATE companies SET name = COALESCE($2, name) WHERE id = $1 RETURNING ${EMAIL_ACCESO} AS email`, [companyId, name]);
    if (c.email === email) return res.json({ ok: true });
    await mandarCodigo(email, { companyId });
    res.json({ ok: true, confirmar: email });
  }));

  r.post('/access/confirm', wrap(async (req, res) => {
    const companyId = auth(req);
    const email = await usarCodigo(req.body.code, { companyId });
    await pool.query(`UPDATE companies SET login_email = $2 WHERE id = $1`, [companyId, email]);
    res.json({ ok: true, email });
  }));

  // Link para vincular otra tienda de Tienda Nube a esta empresa.
  r.post('/link', wrap(async (req, res) => {
    const companyId = auth(req);
    const link = sign(config.sessionSecret, { companyId }, 1800);
    res.json({ url: `/tiendanube/install?link=${encodeURIComponent(link)}` });
  }));

  // Resumen de una tienda: indicadores, últimas ventas y cupones generados.
  r.get('/stores/:id/summary', wrap(async (req, res) => {
    const s = await ownStore(req);
    const { rows: [k] } = await pool.query(
      `SELECT
         (SELECT COUNT(DISTINCT COALESCE(person_id::text, buyer_email, buyer_dni)) FROM purchases WHERE store_id = $1 AND status = 'credited')::int AS clientes,
         (SELECT COALESCE(SUM(points),0) FROM point_movements WHERE store_id = $1)::int AS "puntosCirculacion",
         (SELECT COUNT(*) FROM redemptions WHERE store_id = $1 AND status = 'issued')::int AS canjes,
         (SELECT COALESCE(SUM(amount),0) FROM purchases WHERE store_id = $1 AND status = 'credited')::float AS ventas`, [s.id]);
    const { rows: ventas } = await pool.query(
      `SELECT p.id, p.created_at AS date, p.origin, COALESCE(pe.name, p.buyer_email, p.buyer_dni) AS cliente,
              p.amount::float AS amount, p.brand_points AS "puntosTienda", p.zigeme_points AS "puntosZigeme",
              p.status, p.person_id IS NOT NULL AS registrado
       FROM purchases p LEFT JOIN people pe ON pe.id = p.person_id
       WHERE p.store_id = $1 ORDER BY p.id DESC LIMIT 20`, [s.id]);
    const { rows: cupones } = await pool.query(
      `SELECT r.coupon_code AS code, w.title, COALESCE(pe.name, pe.email) AS cliente, r.created_at AS date, 'canje' AS kind, r.used_at AS "usedAt"
       FROM redemptions r JOIN rewards w ON w.id = r.reward_id JOIN people pe ON pe.id = r.person_id
       WHERE r.store_id = $1 AND r.status = 'issued'
       UNION ALL
       SELECT c.coupon_code, c.pct::int || '% de bienvenida', COALESCE(pe.name, pe.email), c.created_at, 'bienvenida', c.used_at
       FROM welcome_coupons c JOIN people pe ON pe.id = c.person_id WHERE c.store_id = $1
       ORDER BY date DESC LIMIT 50`, [s.id]);
    // Dashboard: últimos 30 días contra los 30 anteriores.
    const { rows: periodos } = await pool.query(
      `WITH b AS (SELECT COALESCE(person_id::text, buyer_email, buyer_dni) AS quien, created_at, amount, brand_points
                  FROM purchases WHERE store_id = $1 AND status = 'credited'),
            primeras AS (SELECT quien, MIN(created_at) AS primera FROM b GROUP BY quien),
            p AS (SELECT 0 AS n, now() - interval '30 days' AS desde, now() AS hasta
                  UNION ALL SELECT 1, now() - interval '60 days', now() - interval '30 days')
       SELECT p.n,
         (SELECT COALESCE(SUM(amount),0)::float FROM b WHERE created_at >= p.desde AND created_at < p.hasta) AS ventas,
         (SELECT COUNT(*)::int FROM b WHERE created_at >= p.desde AND created_at < p.hasta) AS compras,
         (SELECT COALESCE(SUM(brand_points),0)::int FROM b WHERE created_at >= p.desde AND created_at < p.hasta) AS otorgados,
         (SELECT COALESCE(-SUM(points),0)::int FROM point_movements WHERE store_id = $1 AND reason = 'redemption' AND created_at >= p.desde AND created_at < p.hasta) AS canjeados,
         (SELECT COUNT(DISTINCT quien)::int FROM b WHERE created_at >= p.desde AND created_at < p.hasta) AS activos,
         (SELECT COUNT(*)::int FROM primeras WHERE primera >= p.desde AND primera < p.hasta) AS nuevos,
         ((SELECT COUNT(*) FROM redemptions WHERE store_id = $1 AND used_at >= p.desde AND used_at < p.hasta)
          + (SELECT COUNT(*) FROM welcome_coupons WHERE store_id = $1 AND used_at >= p.desde AND used_at < p.hasta))::int AS "cuponesUsados"
       FROM p ORDER BY p.n`, [s.id]);
    // Recompra: días promedio entre una compra y la siguiente del mismo cliente.
    const { rows: [rec] } = await pool.query(
      `WITH b AS (SELECT COALESCE(person_id::text, buyer_email, buyer_dni) AS quien, created_at
                  FROM purchases WHERE store_id = $1 AND status = 'credited'),
            g AS (SELECT quien, created_at - LAG(created_at) OVER (PARTITION BY quien ORDER BY created_at) AS gap FROM b)
       SELECT ROUND(AVG(EXTRACT(EPOCH FROM gap) / 86400)::numeric, 1)::float AS "diasRecompra",
              COUNT(DISTINCT quien) FILTER (WHERE gap IS NOT NULL)::int AS "volvieron",
              COUNT(DISTINCT quien)::int AS "total"
       FROM g`, [s.id]);
    // Evolución semanal de las últimas 12 semanas.
    const { rows: semanas } = await pool.query(
      `WITH w AS (SELECT generate_series(date_trunc('week', now()) - interval '11 weeks', date_trunc('week', now()), interval '1 week') AS ini)
       SELECT to_char(w.ini, 'YYYY-MM-DD') AS semana,
         (SELECT COALESCE(SUM(amount),0)::float FROM purchases WHERE store_id = $1 AND status = 'credited' AND created_at >= w.ini AND created_at < w.ini + interval '1 week') AS ventas,
         (SELECT COALESCE(SUM(brand_points),0)::int FROM purchases WHERE store_id = $1 AND status = 'credited' AND created_at >= w.ini AND created_at < w.ini + interval '1 week') AS otorgados,
         (SELECT COALESCE(-SUM(points),0)::int FROM point_movements WHERE store_id = $1 AND reason = 'redemption' AND created_at >= w.ini AND created_at < w.ini + interval '1 week') AS canjeados
       FROM w ORDER BY w.ini`, [s.id]);
    const { rows: [usados] } = await pool.query(
      `SELECT (SELECT COUNT(*) FROM redemptions WHERE store_id = $1 AND used_at IS NOT NULL)::int
            + (SELECT COUNT(*) FROM welcome_coupons WHERE store_id = $1 AND used_at IS NOT NULL)::int AS usados,
              (SELECT COUNT(*) FROM redemptions WHERE store_id = $1 AND status = 'issued')::int
            + (SELECT COUNT(*) FROM welcome_coupons WHERE store_id = $1)::int AS emitidos`, [s.id]);
    const { general: cuentas } = await comprasConCuenta(pool, s.id);
    res.json({ indicadores: k, ventas, cupones, dashboard: { actual: periodos[0], anterior: periodos[1], recompra: rec, semanas, cupones: usados, cuentas: { ...cuentas, desde: s.installed_at } } });
  }));

  async function nivelesDe(storeId) {
    const { rows: [t] } = await pool.query(`SELECT * FROM tier_programs WHERE store_id = $1`, [storeId]);
    return programaNiveles(t);
  }

  // Clientes de la tienda: compradores (con o sin cuenta ZIGEME) y su saldo en esta tienda.
  // Si la tienda tiene niveles activos, cada cliente trae su nivel (gastado en los últimos X meses).
  r.get('/stores/:id/customers', wrap(async (req, res) => {
    const s = await ownStore(req);
    const prog = await nivelesDe(s.id);
    const { rows } = await pool.query(
      `SELECT COALESCE(pe.email, p.buyer_email) AS email, COALESCE(pe.dni, p.buyer_dni) AS dni, pe.name,
              to_char(pe.birth_date, 'YYYY-MM-DD') AS "birthDate", (p.person_id IS NOT NULL) AS registrado,
              COUNT(*)::int AS compras, SUM(p.amount)::float AS gastado, SUM(p.brand_points)::int AS acumulados,
              MAX(p.created_at) AS ultima,
              COALESCE(SUM(p.amount) FILTER (WHERE p.created_at >= now() - make_interval(months => $2)), 0)::float AS "gastadoNivel",
              COUNT(*) FILTER (WHERE p.stamp)::int AS sellos,
              CASE WHEN COUNT(*) > 1 THEN ROUND((EXTRACT(EPOCH FROM MAX(p.created_at) - MIN(p.created_at)) / 86400 / (COUNT(*) - 1))::numeric, 1)::float END AS "diasRecompra",
              CASE WHEN p.person_id IS NULL THEN SUM(p.brand_points)::int
                   ELSE (SELECT COALESCE(SUM(m.points),0)::int FROM point_movements m WHERE m.person_id = p.person_id AND m.store_id = $1) END AS saldo
       FROM purchases p LEFT JOIN people pe ON pe.id = p.person_id
       WHERE p.store_id = $1 AND p.status = 'credited'
       GROUP BY p.person_id, COALESCE(pe.email, p.buyer_email), COALESCE(pe.dni, p.buyer_dni), pe.name, pe.birth_date
       ORDER BY acumulados DESC LIMIT 500`, [s.id, prog?.months || 12]);
    const conNivel = prog?.active;
    res.json({ clientes: rows.map((c) => ({ ...c, ...(conNivel ? nivelPorGasto(c.gastadoNivel, prog) : { nivel: null }) })) });
  }));

  // Niveles de cliente (Bronce, Gold, Platinum, Zafiro): la tienda elige los montos y los meses.
  r.get('/stores/:id/levels', wrap(async (req, res) => {
    const s = await ownStore(req);
    const prog = await nivelesDe(s.id);
    const meses = prog?.months || 12;
    const { rows } = await pool.query(
      `SELECT SUM(amount)::float AS gastado FROM purchases
       WHERE store_id = $1 AND status = 'credited' AND created_at >= now() - make_interval(months => $2)
       GROUP BY COALESCE(person_id::text, buyer_email, buyer_dni)`, [s.id, meses]);
    const cuantos = Object.fromEntries(NIVELES.map((n) => [n.key, 0]));
    if (prog) for (const c of rows) { const n = nivelPorGasto(c.gastado, prog).nivel; if (n) cuantos[n]++; }
    res.json({ programa: prog, clientes: prog ? cuantos : null });
  }));

  r.post('/stores/:id/levels', wrap(async (req, res) => {
    const s = await ownStore(req);
    const { programa: p, error } = validarNiveles(req.body);
    if (error) throw httpError(400, error);
    await pool.query(
      `INSERT INTO tier_programs (store_id, active, months, gold_min, platinum_min, zafiro_min, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6, now())
       ON CONFLICT (store_id) DO UPDATE SET active=$2, months=$3, gold_min=$4, platinum_min=$5, zafiro_min=$6, updated_at=now()`,
      [s.id, p.active, p.months, p.gold, p.platinum, p.zafiro]);
    res.json({ ok: true });
  }));

  // Tarjeta de sellos de la tienda.
  r.get('/stores/:id/stamps', wrap(async (req, res) => {
    const s = await ownStore(req);
    const { rows: [p] } = await pool.query(`SELECT * FROM stamp_programs WHERE store_id = $1`, [s.id]);
    const { rows: [k] } = await pool.query(
      `SELECT (SELECT COUNT(*) FROM purchases WHERE store_id = $1 AND stamp AND status = 'credited')::int AS otorgados,
              (SELECT COUNT(*) FROM stamp_cards WHERE store_id = $1 AND status = 'issued')::int AS completadas,
              (SELECT COUNT(*) FROM stamp_cards WHERE store_id = $1 AND used_at IS NOT NULL)::int AS usadas`, [s.id]);
    res.json({
      programa: p ? { active: p.active, minAmount: Number(p.min_amount), needed: p.stamps_needed, title: p.reward_title,
        type: p.reward_type, value: p.reward_value == null ? null : Number(p.reward_value), validDays: p.valid_days } : null,
      indicadores: k,
    });
  }));

  r.post('/stores/:id/stamps', wrap(async (req, res) => {
    const s = await ownStore(req);
    const { active, minAmount, needed, title, type, value, validDays } = req.body;
    const min = Number(minAmount), n = Number(needed), dias = Number(validDays || 30), v = Number(value);
    if (!(min >= 0)) throw httpError(400, 'El monto mínimo no es válido');
    if (!Number.isInteger(n) || n < 2 || n > 20) throw httpError(400, 'La tarjeta tiene que tener entre 2 y 20 sellos');
    if (!String(title || '').trim()) throw httpError(400, 'Poné un nombre al premio');
    if (!['percentage', 'absolute', 'shipping'].includes(type)) throw httpError(400, 'Tipo de premio inválido');
    if (type === 'percentage' && !(v > 0 && v <= 100)) throw httpError(400, 'El porcentaje tiene que estar entre 1 y 100');
    if (type === 'absolute' && !(v > 0)) throw httpError(400, 'Poné el monto del descuento');
    if (!(dias >= 1 && dias <= 365)) throw httpError(400, 'La validez del cupón tiene que ser entre 1 y 365 días');
    await pool.query(
      `INSERT INTO stamp_programs (store_id, active, min_amount, stamps_needed, reward_title, reward_type, reward_value, valid_days, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8, now())
       ON CONFLICT (store_id) DO UPDATE SET active=$2, min_amount=$3, stamps_needed=$4, reward_title=$5, reward_type=$6,
         reward_value=$7, valid_days=$8, updated_at=now(),
         -- Al volver a activarla se avisa como novedad, salvo que se haya avisado hace menos de 30 días.
         announced_at = CASE WHEN $2 AND NOT stamp_programs.active AND stamp_programs.announced_at < now() - interval '30 days'
                             THEN NULL ELSE stamp_programs.announced_at END`,
      [s.id, !!active, min, n, String(title).trim().slice(0, 80), type, type === 'shipping' ? null : v, dias]);
    res.json({ ok: true });
  }));

  // Catálogo de la tienda para elegir el producto de regalo. Necesita el permiso read_products.
  async function catalogo(s, fn) {
    const adapter = adapterFor(s.platform);
    if (!adapter?.listProducts) throw httpError(400, 'Esta plataforma todavía no permite productos de regalo');
    try {
      return await fn(adapter, storeForAdapter(s));
    } catch (e) {
      if (e.status === 401 || e.status === 403) {
        throw httpError(409, 'Falta el permiso para ver tus productos. Tocá "Actualizar permisos" y aceptalo en Tienda Nube.');
      }
      throw e;
    }
  }

  r.get('/stores/:id/products', wrap(async (req, res) => {
    const s = await ownStore(req);
    const q = String(req.query.q || '').trim().slice(0, 80);
    const page = Math.min(50, Math.max(1, Number(req.query.page) || 1));
    const productos = await catalogo(s, (a, st) => a.listProducts(st, { q, page }));
    res.json({ productos });
  }));

  r.get('/stores/:id/rewards', wrap(async (req, res) => {
    const s = await ownStore(req);
    const { rows } = await pool.query(
      `SELECT w.id, w.title, w.cost_points, w.coupon_type, w.coupon_value::float AS coupon_value, w.valid_days, w.active,
              w.product_id, w.product_name, w.product_image, w.product_url, w.product_price::float AS product_price,
              (SELECT COUNT(*) FROM redemptions r WHERE r.reward_id = w.id AND r.status = 'issued')::int AS canjes
       FROM rewards w WHERE w.store_id = $1 ORDER BY w.active DESC, w.cost_points`, [s.id]);
    res.json({ premios: rows });
  }));

  r.post('/stores/:id/rewards', wrap(async (req, res) => {
    const s = await ownStore(req);
    const { title, cost, type, value, validDays, productId } = req.body;
    if (!(Number(cost) > 0)) throw httpError(400, 'El costo en puntos tiene que ser mayor a 0');
    const dias = Math.min(365, Math.max(1, Number(validDays) || 30));
    if (type === 'product') {
      // Producto de regalo: se guarda una foto del producto para mostrarlo; el precio se actualiza al canjear.
      if (!/^\d{1,20}$/.test(String(productId || ''))) throw httpError(400, 'Elegí el producto que vas a regalar');
      const p = await catalogo(s, (a, st) => a.getProduct(st, String(productId)).catch((e) => {
        if (e.status === 404) throw httpError(404, 'No encontramos ese producto en tu tienda');
        throw e;
      }));
      if (!(p.price > 0)) throw httpError(400, 'Ese producto no tiene precio cargado');
      const nombre = String(title || '').trim() || `${p.name} de regalo`;
      const { rows: [w] } = await pool.query(
        `INSERT INTO rewards (store_id, title, cost_points, coupon_type, coupon_value, valid_days,
                              product_id, product_name, product_image, product_url, product_price)
         VALUES ($1,$2,$3,'absolute',$4,$5,$6,$7,$8,$9,$4) RETURNING id`,
        [s.id, nombre.slice(0, 120), Math.round(Number(cost)), p.price, dias, p.id, p.name.slice(0, 200), p.image, p.url]);
      return res.status(201).json({ id: w.id });
    }
    if (!String(title || '').trim()) throw httpError(400, 'Poné un nombre al premio');
    if (!['percentage', 'absolute', 'shipping'].includes(type)) throw httpError(400, 'Tipo de premio inválido');
    if (type !== 'shipping' && !(Number(value) > 0)) throw httpError(400, 'Poné el valor del descuento');
    if (type === 'percentage' && Number(value) > 100) throw httpError(400, 'El porcentaje no puede pasar de 100');
    const { rows: [w] } = await pool.query(
      `INSERT INTO rewards (store_id, title, cost_points, coupon_type, coupon_value, valid_days) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
      [s.id, String(title).trim().slice(0, 120), Math.round(Number(cost)), type, type === 'shipping' ? null : Number(value),
       dias]);
    res.status(201).json({ id: w.id });
  }));

  r.post('/stores/:id/rewards/:rid/toggle', wrap(async (req, res) => {
    const s = await ownStore(req);
    const { rows: [w] } = await pool.query(
      `UPDATE rewards SET active = NOT active WHERE id = $1 AND store_id = $2 RETURNING active`, [Number(req.params.rid), s.id]);
    if (!w) throw httpError(404, 'Premio inexistente');
    res.json(w);
  }));

  // Venta cargada a mano (por ejemplo, en el local): solo suma puntos de la tienda.
  r.post('/stores/:id/sales', wrap(async (req, res) => {
    const s = await ownStore(req);
    const email = normalizarEmail(req.body.email);
    const dni = normalizarDni(req.body.dni);
    const monto = Number(req.body.amount);
    if (!email && !dni) throw httpError(400, 'Poné el email o el DNI del cliente');
    if (!(monto > 0)) throw httpError(400, 'Poné el monto');
    const r2 = await recordSale(pool, s, { origin: 'manual', email, dni, total: monto, currency: 'ARS' });
    res.status(201).json({ pendiente: !!r2.pending });
    if (avisos && r2.purchase) enSegundoPlano(avisos.porCompra(r2.purchase), log, 'No se pudo avisar la compra');
  }));

  // Notificaciones al celular de los clientes: la tienda prende, apaga o cambia el texto de cada una.
  r.get('/stores/:id/notifications', wrap(async (req, res) => {
    const s = await ownStore(req);
    const config = await avisosDeTienda(pool, s.id);
    const { rows: [k] } = await pool.query(
      `SELECT COUNT(DISTINCT p.person_id)::int AS total,
              COUNT(DISTINCT p.person_id) FILTER (WHERE COALESCE(n.promos, false))::int AS promos
       FROM purchases p JOIN push_devices d ON d.person_id = p.person_id LEFT JOIN person_notifications n ON n.person_id = p.person_id
       WHERE p.store_id = $1 AND p.status = 'credited'
         AND NOT EXISTS (SELECT 1 FROM person_store_mutes m WHERE m.person_id = p.person_id AND m.store_id = $1)`, [s.id]);
    res.json({ maxTexto: MAX_TEXTO, clientes: k,
      avisos: Object.entries(AVISOS).map(([kind, a]) => ({ kind, nombre: a.nombre, cuando: a.cuando, textoZigeme: a.texto, variables: a.variables,
        active: config[kind].active, texto: config[kind].body || a.texto })) });
  }));

  r.post('/stores/:id/notifications', wrap(async (req, res) => {
    const s = await ownStore(req);
    const lista = Array.isArray(req.body.avisos) ? req.body.avisos : [];
    if (!lista.length) throw httpError(400, 'Faltan los avisos');
    const filas = lista.map(({ kind, active, texto }) => {
      if (!Object.hasOwn(AVISOS, kind)) throw httpError(400, 'Aviso inexistente');
      const { body, error } = validarTexto(kind, texto);
      if (error) throw httpError(400, error);
      return [s.id, kind, !!active, body];
    });
    await tx(pool, async (c) => {
      for (const f of filas) {
        await c.query(`INSERT INTO store_notifications (store_id, kind, active, body) VALUES ($1,$2,$3,$4)
          ON CONFLICT (store_id, kind) DO UPDATE SET active = $3, body = $4`, f);
      }
    });
    res.json({ ok: true });
  }));

  // Logo, color de la tarjeta y cupón de bienvenida.
  r.post('/stores/:id/settings', wrap(async (req, res) => {
    const s = await ownStore(req);
    const sets = []; const vals = [s.id];
    if ('color' in req.body) {
      if (req.body.color && !/^#[0-9a-f]{6}$/i.test(req.body.color)) throw httpError(400, 'Color inválido');
      vals.push(req.body.color || null); sets.push(`color = $${vals.length}`);
    }
    if ('logo' in req.body) {
      const logo = req.body.logo;
      if (logo && (!/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(logo) || logo.length > MAX_LOGO)) {
        throw httpError(400, 'El logo tiene que ser PNG, JPG o WebP de hasta 200 KB');
      }
      vals.push(logo || null); sets.push(`logo = $${vals.length}`);
    }
    if ('welcomePct' in req.body) {
      const v = req.body.welcomePct;
      const pct = v === null || v === '' ? null : Number(v);
      if (pct !== null && !(pct >= 0 && pct <= 90)) throw httpError(400, 'El cupón de bienvenida va de 0 a 90%');
      vals.push(pct || null); sets.push(`welcome_coupon_pct = $${vals.length}`);
    }
    if ('emailCompra' in req.body) {
      vals.push(!!req.body.emailCompra); sets.push(`purchase_email = $${vals.length}`);
    }
    if (sets.length) await pool.query(`UPDATE stores SET ${sets.join(', ')} WHERE id = $1`, vals);
    res.json({ ok: true });
  }));

  // Ejemplo del email que reciben los clientes al día siguiente de comprar, con los premios reales de la tienda.
  r.get('/stores/:id/purchase-email-preview', wrap(async (req, res) => {
    const s = await ownStore(req);
    const { rows: premios } = await pool.query(
      `SELECT store_id, title, cost_points FROM rewards WHERE active AND (store_id = $1 OR store_id IS NULL) ORDER BY cost_points`, [s.id]);
    const saldos = { marca: 120, zigeme: 85 };
    const w = premios.map((p) => ({ titulo: p.title, puntos: p.cost_points, zigeme: p.store_id === null,
      falta: Math.max(0, p.cost_points - (p.store_id === null ? saldos.zigeme : saldos.marca)) }));
    const ejemplo = w.length ? null : [{ titulo: '10% off en tu próxima compra', puntos: 100, zigeme: false, falta: 0 }, { titulo: 'Envío gratis', puntos: 200, zigeme: false, falta: 80 }];
    const lista = ejemplo || w;
    const d = {
      registrado: req.query.sinCuenta ? false : true, nombre: req.query.sinCuenta ? null : 'Ana',
      tienda: { nombre: s.name || 'Tu tienda', url: s.url, color: /^#[0-9a-f]{6}$/i.test(s.color || '') ? s.color : '#22264b' },
      sumados: { marca: 25, zigeme: 25 }, saldos,
      canjeables: lista.filter((x) => x.falta === 0).sort((a, b) => (a.zigeme - b.zigeme) || (a.puntos - b.puntos)).slice(0, 4),
      proximo: lista.filter((x) => x.falta > 0).sort((a, b) => a.falta - b.falta)[0] || null,
      appLink: `${config.appUrl}/app`, bajaLink: `${config.appUrl}/app`,
    };
    res.json({ asunto: asuntoResumen(d), html: htmlResumen(d) });
  }));

  return r;
}
