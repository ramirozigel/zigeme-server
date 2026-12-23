// Borrado de la cuenta de una persona (lo exigen App Store y Google Play; Ley 25.326, art. 16).
// Se borra la cuenta y todo dato personal. Las compras y los canjes quedan sin nombre, email ni DNI,
// para que los totales de cada tienda no cambien. Los cupones ya emitidos siguen sirviendo en la tienda.
// Se conservan dos cosas: los pedidos de arrepentimiento (constancia de un reclamo) y, si la persona se
// había dado de baja de los resúmenes, su email en esa lista (para no volver a escribirle).
import { sign, verify } from './auth.js';
import { tx } from '../db.js';

export const LINK_TTL_MIN = 60;

export function linkDeBorrado(config, base, personId) {
  return `${base}/borrar-cuenta/confirmar?t=${encodeURIComponent(sign(config.sessionSecret, { borrar: String(personId), kind: 'borrar-cuenta' }, LINK_TTL_MIN * 60))}`;
}

export function personaDelLink(config, token) {
  const d = verify(config.sessionSecret, token);
  return d?.kind === 'borrar-cuenta' && d.borrar ? d.borrar : null;
}

// Devuelve el email de la cuenta borrada, o null si ya no existía.
export async function borrarCuenta(pool, personId) {
  return tx(pool, async (client) => {
    await client.query(`SELECT pg_advisory_xact_lock($1)`, [personId]); // el mismo bloqueo que usan los canjes
    const { rows: [p] } = await client.query(`SELECT id, email, dni FROM people WHERE id = $1 FOR UPDATE`, [personId]);
    if (!p) return null;

    // Los puntos que quedaban se dan de baja, así no figuran como "sin canjear" en la tienda.
    await client.query(
      `INSERT INTO point_movements (person_id, store_id, points, reason)
       SELECT person_id, store_id, -SUM(points), 'account_deleted' FROM point_movements
       WHERE person_id = $1 GROUP BY person_id, store_id HAVING SUM(points) <> 0`, [p.id]);
    // Incluye compras con su email o DNI que no se hubieran acreditado.
    await client.query(
      `UPDATE purchases SET person_id = NULL, buyer_email = NULL, buyer_dni = NULL
       WHERE person_id = $1 OR (person_id IS NULL AND (buyer_email = $2 OR buyer_dni = $3))`, [p.id, p.email, p.dni]);
    for (const t of ['point_movements', 'redemptions', 'welcome_coupons', 'stamp_cards']) {
      await client.query(`UPDATE ${t} SET person_id = NULL WHERE person_id = $1`, [p.id]);
    }
    // El registro del administrador conserva qué se hizo y cuándo, sin los datos de la persona.
    await client.query(`UPDATE admin_audit SET person_id = NULL, detail = '{"cuenta":"borrada"}' WHERE person_id = $1`, [p.id]);
    await client.query(`DELETE FROM email_codes WHERE person_id = $1`, [p.id]);
    await client.query(`DELETE FROM password_resets WHERE kind = 'person' AND account_id = $1`, [p.id]);
    await client.query(`DELETE FROM people WHERE id = $1`, [p.id]);
    return p.email;
  });
}
