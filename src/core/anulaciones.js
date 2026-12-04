// Anular un canje: borra el cupón en la tienda y devuelve los puntos (de la marca o ZIGEME, según el premio).
// Lo usan "Arrepentimientos" (Aprobar) y "Canjes" (Anular) del panel de administrador.
import { tx } from '../db.js';
import { storeForAdapter, httpError } from './ledger.js';

export async function cancelRedemption(pool, adapterFor, { redemptionId, admin, reason }) {
  const { rows: [c] } = await pool.query(
    `SELECT r.*, w.cost_points, w.store_id AS points_store_id, w.title, s.platform, s.platform_store_id, s.access_token, s.name AS store_name
     FROM redemptions r JOIN rewards w ON w.id = r.reward_id JOIN stores s ON s.id = r.store_id WHERE r.id = $1`, [redemptionId]);
  if (!c) throw httpError(404, 'No existe ese canje.');
  if (c.cancelled_at) throw httpError(409, 'Ese canje ya estaba anulado.');
  if (c.used_at) throw httpError(409, 'El cupón ya se usó en una compra: no se puede anular.');
  if (c.status === 'failed') throw httpError(409, 'Ese canje falló al crearse y los puntos ya se devolvieron.');

  // Primero el cupón: si la tienda no lo deja borrar, no se devuelven los puntos.
  if (c.platform_coupon_id) {
    const adapter = adapterFor(c.platform);
    if (!adapter?.deleteCoupon) throw httpError(502, 'No se pudo conectar con la tienda para borrar el cupón.');
    try { await adapter.deleteCoupon(storeForAdapter(c), c.platform_coupon_id); }
    catch (e) { throw httpError(502, `La tienda no dejó borrar el cupón (${e.status || 'sin respuesta'}). No se tocaron los puntos.`); }
  }

  return tx(pool, async (client) => {
    const { rowCount } = await client.query(
      `UPDATE redemptions SET cancelled_at = now(), cancelled_by = $2, cancel_reason = $3
       WHERE id = $1 AND cancelled_at IS NULL AND used_at IS NULL`, [c.id, admin, reason || null]);
    if (!rowCount) throw httpError(409, 'Ese canje cambió mientras tanto. Recargá la página.');
    await client.query(
      `INSERT INTO point_movements (person_id, store_id, points, reason) VALUES ($1,$2,$3,'redemption_refund')`,
      [c.person_id, c.points_store_id, c.cost_points]);
    return { personId: c.person_id, storeId: c.store_id, points: c.cost_points, zigeme: c.points_store_id == null,
      title: c.title, storeName: c.store_name, couponCode: c.coupon_code };
  });
}
