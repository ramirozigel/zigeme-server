// Email del día siguiente a una compra: "Tenés X puntos esperándote, sumaste Y y esto podés canjear".
// Lo dispara una vez por día el cron de Vercel (/cron/resumen-compras). Manda un email por comprador y tienda
// con todas las compras del día anterior (hora de Argentina). Cada compra se avisa una sola vez.
// - Socio con cuenta (email verificado): saldos, puntos sumados, premios que ya puede canjear y el próximo.
// - Comprador sin cuenta: los puntos quedan pendientes; el email lo invita a crear su cuenta para cobrarlos.
// No se manda si la tienda lo apagó en su panel, si ese email se dio de baja o si la compra se canceló antes.
import { sign, verify } from './auth.js';
import { normalizarEmail } from './points.js';

export const ZONA = 'America/Argentina/Buenos_Aires';
const BAJA_TTL = 400 * 86400; // el link de baja dura más de un año
const VENTANA_DIAS = 3; // si el cron no corrió algún día, se ponen al día las compras de hasta 3 días atrás

export function linkDeBaja(config, email) {
  return `${config.appUrl}/baja?t=${encodeURIComponent(sign(config.sessionSecret, { email, kind: 'baja' }, BAJA_TTL))}`;
}

export function emailDeBaja(config, token) {
  const d = verify(config.sessionSecret, token);
  return d?.kind === 'baja' && d.email ? normalizarEmail(d.email) : null;
}

/**
 * Busca las compras de ayer sin avisar, las marca como avisadas y manda un email por comprador y tienda.
 * "ahora" se puede pasar en las pruebas. Devuelve cuántos emails se mandaron.
 */
export async function enviarResumenesDeCompras({ pool, mailer, config, log = console, ahora = new Date() }) {
  // Marca primero (así dos corridas a la vez no mandan dos veces) y si el envío falla, desmarca.
  const { rows: compras } = await pool.query(
    `WITH hoy AS (SELECT date_trunc('day', $1::timestamptz AT TIME ZONE '${ZONA}') AT TIME ZONE '${ZONA}' AS d),
     cand AS (
       SELECT p.id, COALESCE(pe.email, p.buyer_email) AS email
       FROM purchases p
       JOIN stores s ON s.id = p.store_id
       LEFT JOIN people pe ON pe.id = p.person_id
       CROSS JOIN hoy
       WHERE p.status = 'credited' AND p.recap_sent_at IS NULL
         AND p.created_at < hoy.d AND p.created_at >= hoy.d - make_interval(days => ${VENTANA_DIAS})
         AND (p.brand_points > 0 OR p.zigeme_points > 0)
         AND s.status = 'active' AND s.purchase_email AND COALESCE(s.tn_subscription, 'active') = 'active'
         AND (pe.id IS NULL OR pe.email_verified)
         AND COALESCE(pe.email, p.buyer_email) IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM email_opt_outs o WHERE o.email = COALESCE(pe.email, p.buyer_email))
       FOR UPDATE OF p SKIP LOCKED)
     UPDATE purchases p SET recap_sent_at = now() FROM cand WHERE cand.id = p.id
     RETURNING p.id, p.person_id, p.store_id, p.brand_points, p.zigeme_points, cand.email`, [ahora]);

  const grupos = new Map();
  for (const c of compras) {
    const k = `${c.email}:${c.store_id}`;
    if (!grupos.has(k)) grupos.set(k, { email: c.email, personId: c.person_id, storeId: c.store_id, ids: [], marca: 0, zigeme: 0 });
    const g = grupos.get(k);
    g.ids.push(c.id); g.marca += c.brand_points; g.zigeme += c.zigeme_points;
  }

  let enviados = 0;
  for (const g of grupos.values()) {
    try {
      const datos = await datosDelResumen(pool, config, g);
      await mailer.sendResumenCompra(g.email, datos);
      enviados++;
    } catch (e) {
      log.error(`No se pudo mandar el resumen de compra (tienda ${g.storeId})`, e?.message || e);
      await pool.query(`UPDATE purchases SET recap_sent_at = NULL WHERE id = ANY($1)`, [g.ids]).catch(() => {});
    }
  }
  return { enviados, compras: compras.length };
}

// Arma todo lo que muestra el email: saldos, puntos sumados, premios que ya puede canjear y el próximo.
export async function datosDelResumen(pool, config, { email, personId, storeId, marca, zigeme }) {
  const { rows: [s] } = await pool.query(`SELECT id, name, url, color FROM stores WHERE id = $1`, [storeId]);
  let nombre = null, saldoMarca = 0, saldoZigeme = 0;
  if (personId) {
    const { rows: [p] } = await pool.query(`SELECT name FROM people WHERE id = $1`, [personId]);
    nombre = (p?.name || '').trim().split(/\s+/)[0] || null;
    const { rows } = await pool.query(
      `SELECT store_id, COALESCE(SUM(points),0)::int AS pts FROM point_movements
       WHERE person_id = $1 AND (store_id = $2 OR store_id IS NULL) GROUP BY store_id`, [personId, storeId]);
    saldoMarca = rows.find((x) => x.store_id !== null)?.pts || 0;
    saldoZigeme = rows.find((x) => x.store_id === null)?.pts || 0;
  } else {
    // Sin cuenta: lo que tiene pendiente con ese email (se acredita al crear la cuenta).
    const { rows: [t] } = await pool.query(
      `SELECT COALESCE(SUM(brand_points) FILTER (WHERE store_id = $2),0)::int AS marca, COALESCE(SUM(zigeme_points),0)::int AS zigeme
       FROM purchases WHERE person_id IS NULL AND status = 'credited' AND buyer_email = $1`, [email, storeId]);
    saldoMarca = t.marca; saldoZigeme = t.zigeme;
  }
  const { rows: premios } = await pool.query(
    `SELECT store_id, title, cost_points FROM rewards
     WHERE active AND (store_id = $1 OR store_id IS NULL) ORDER BY cost_points`, [storeId]);
  const conSaldo = premios.map((w) => {
    const saldo = w.store_id === null ? saldoZigeme : saldoMarca;
    return { titulo: w.title, puntos: w.cost_points, zigeme: w.store_id === null, falta: Math.max(0, w.cost_points - saldo) };
  });
  // Primero los de la marca: el email es de la tienda donde compró.
  const orden = (a, b) => (a.zigeme - b.zigeme) || (a.puntos - b.puntos);
  const canjeables = conSaldo.filter((w) => w.falta === 0).sort(orden).slice(0, 4);
  const proximo = conSaldo.filter((w) => w.falta > 0).sort((a, b) => a.falta - b.falta)[0] || null;
  return {
    registrado: !!personId,
    nombre,
    tienda: { nombre: s.name || 'tu tienda', url: s.url, color: /^#[0-9a-f]{6}$/i.test(s.color || '') ? s.color : '#22264b' },
    sumados: { marca, zigeme },
    saldos: { marca: saldoMarca, zigeme: saldoZigeme },
    canjeables,
    proximo,
    appLink: `${config.appUrl}/app${personId ? '' : '#registro'}`,
    bajaLink: linkDeBaja(config, email),
  };
}
