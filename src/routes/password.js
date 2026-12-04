// "¿Olvidaste tu clave?" para clientes (app) y empresas (panel).
// 1) POST /api/password/forgot { kind: 'person'|'company', id }  → manda un link por email.
//    Siempre responde lo mismo, exista o no la cuenta (no revela qué emails están registrados).
// 2) POST /api/password/reset { token, password } → cambia la clave y deja la sesión iniciada.
// El link vence en 1 hora y sirve una sola vez. En la base se guarda solo el hash del token.
import express from 'express';
import crypto from 'node:crypto';
import { hashPassword, sign } from '../core/auth.js';
import { normalizarEmail, normalizarDni } from '../core/points.js';
import { httpError } from '../core/ledger.js';
import { enSegundoPlano } from '../core/background.js';

export const RESET_TTL_MIN = 60;
const PERSON_TTL = 30 * 86400;
const COMPANY_TTL = 7 * 86400;
const hashToken = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');

// Dominios desde los que se puede armar el link. Si el pedido llega con otro "Host"
// (por ejemplo, alguien que lo falsifica), se usa APP_URL. Se pueden sumar más con PUBLIC_HOSTS.
function allowedHosts(config) {
  const hosts = new Set(['zigeme.com.ar', 'www.zigeme.com.ar']);
  for (const u of [config.appUrl, process.env.RENDER_EXTERNAL_URL,
    process.env.VERCEL_PROJECT_PRODUCTION_URL && `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`]) {
    try { if (u) hosts.add(new URL(u).host.toLowerCase()) } catch {}
  }
  for (const h of (process.env.PUBLIC_HOSTS || '').split(',')) if (h.trim()) hosts.add(h.trim().toLowerCase());
  return hosts;
}

export function baseUrlFor(req, config) {
  const host = String(req.get('host') || '').toLowerCase();
  if (allowedHosts(config).has(host)) {
    const local = /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host);
    return `${local ? req.protocol : 'https'}://${host}`;
  }
  return config.appUrl;
}

// Crea un link de "elegí una clave nueva" (1 hora, un solo uso) y anula los anteriores.
// Lo usan "¿Olvidaste tu clave?" y el panel de administrador.
export async function crearLinkDeClave(pool, kind, accountId, base) {
  const token = crypto.randomBytes(32).toString('base64url');
  await pool.query(`UPDATE password_resets SET used_at = now() WHERE kind = $1 AND account_id = $2 AND used_at IS NULL`, [kind, accountId]);
  await pool.query(
    `INSERT INTO password_resets (kind, account_id, token_hash, expires_at) VALUES ($1,$2,$3, now() + ($4 || ' minutes')::interval)`,
    [kind, accountId, hashToken(token), String(RESET_TTL_MIN)]);
  // El token va después del "#": así no queda en los registros del servidor.
  return `${base}/app#clave=${token}`;
}

export function passwordRoutes({ pool, config, mailer, log = console }) {
  const r = express.Router();
  r.use(express.json());
  const wrap = (fn) => (req, res) => fn(req, res).catch((e) => {
    if (!e.status) log.error(e);
    res.status(e.status || 500).json({ error: e.status ? e.message : 'Error inesperado' });
  });

  async function findAccount(kind, id) {
    const raw = String(id || '').trim();
    if (kind === 'company') {
      const email = normalizarEmail(raw);
      if (!email) return null;
      const { rows: [c] } = await pool.query(
        `SELECT id, login_email AS email FROM companies WHERE login_email = $1 AND password_hash IS NOT NULL`, [email]);
      return c || null;
    }
    const email = raw.includes('@') ? normalizarEmail(raw) : null;
    const dni = email ? null : normalizarDni(raw);
    if (!email && !dni) return null;
    const { rows: [p] } = await pool.query(`SELECT id, email FROM people WHERE email = $1 OR dni = $2`, [email, dni]);
    return p || null;
  }

  r.post('/forgot', wrap(async (req, res) => {
    const kind = req.body.kind === 'company' ? 'company' : 'person';
    if (!String(req.body.id || '').trim()) throw httpError(400, kind === 'company' ? 'Poné tu email' : 'Poné tu DNI o tu email');
    const done = { ok: true };
    const acc = await findAccount(kind, req.body.id);
    if (!acc) return res.json(done);

    // Para no llenar la casilla: si ya se mandó un link hace menos de 1 minuto, no se manda otro.
    const { rows: [recent] } = await pool.query(
      `SELECT 1 FROM password_resets WHERE kind = $1 AND account_id = $2 AND created_at > now() - interval '1 minute'`,
      [kind, acc.id]);
    if (recent) return res.json(done);

    const link = await crearLinkDeClave(pool, kind, acc.id, baseUrlFor(req, config));

    if (mailer.testMode) return res.json({ ...done, ...(await mailer.sendReset(acc.email, link, RESET_TTL_MIN)) });
    // Se manda sin esperar, para que la respuesta tarde lo mismo exista o no la cuenta.
    enSegundoPlano(mailer.sendReset(acc.email, link, RESET_TTL_MIN), log, 'No se pudo mandar el email de clave');
    res.json(done);
  }));

  r.post('/reset', wrap(async (req, res) => {
    const { token, password } = req.body;
    if (!password || String(password).length < 8) throw httpError(400, 'La clave debe tener al menos 8 caracteres');
    // Se marca como usado en el mismo paso: si se usa dos veces a la vez, solo una funciona.
    const { rows: [t] } = await pool.query(
      `UPDATE password_resets SET used_at = now()
       WHERE token_hash = $1 AND used_at IS NULL AND expires_at > now()
       RETURNING kind, account_id`, [hashToken(token || '')]);
    if (!t) throw httpError(400, 'El link venció o ya se usó. Pedí uno nuevo.');
    const hash = await hashPassword(String(password));
    if (t.kind === 'company') {
      await pool.query(`UPDATE companies SET password_hash = $2 WHERE id = $1`, [t.account_id, hash]);
      return res.json({ kind: 'company', token: sign(config.sessionSecret, { companyId: Number(t.account_id), kind: 'company' }, COMPANY_TTL) });
    }
    await pool.query(`UPDATE people SET password_hash = $2 WHERE id = $1`, [t.account_id, hash]);
    res.json({ kind: 'person', token: sign(config.sessionSecret, { personId: t.account_id }, PERSON_TTL) });
  }));

  return r;
}
