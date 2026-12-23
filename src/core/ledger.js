// Lógica de negocio que no depende de la plataforma: tiendas, ventas, puntos y canjes.
import { tx } from '../db.js';
import { montoQueSuma, puntosDeVenta, normalizarEmail, normalizarDni } from './points.js';
import { generarCodigoCupon } from './coupons.js';

export async function upsertStore(pool, { platform, platformStoreId, accessToken, scopes }) {
  const { rows } = await pool.query(
    `INSERT INTO stores (platform, platform_store_id, access_token, scopes, status, uninstalled_at)
     VALUES ($1,$2,$3,$4,'active',NULL)
     ON CONFLICT (platform, platform_store_id)
     DO UPDATE SET access_token = EXCLUDED.access_token, scopes = EXCLUDED.scopes,
                   -- Una tienda suspendida por el administrador sigue suspendida aunque reinstale.
                   status = CASE WHEN stores.suspended_at IS NOT NULL THEN 'suspended' ELSE 'active' END,
                   uninstalled_at = NULL
     RETURNING *`,
    [platform, platformStoreId, accessToken, scopes],
  );
  return rows[0];
}

export async function findStore(pool, platform, platformStoreId) {
  const { rows } = await pool.query(
    `SELECT * FROM stores WHERE platform = $1 AND platform_store_id = $2`,
    [platform, String(platformStoreId)],
  );
  return rows[0] || null;
}

export function storeForAdapter(row) {
  return { platformStoreId: row.platform_store_id, accessToken: row.access_token };
}

async function findPerson(client, { email, dni }) {
  if (!email && !dni) return null;
  const { rows } = await client.query(
    `SELECT id FROM people WHERE (email = $1 AND $1 IS NOT NULL) OR (dni = $2 AND $2 IS NOT NULL)
     ORDER BY (email = $1) DESC LIMIT 1`,
    [email, dni],
  );
  return rows[0]?.id || null;
}

async function creditMovements(client, purchase, personId) {
  if (purchase.brand_points > 0) {
    await client.query(
      `INSERT INTO point_movements (person_id, store_id, points, reason, purchase_id)
       VALUES ($1,$2,$3,'purchase',$4)`,
      [personId, purchase.store_id, purchase.brand_points, purchase.id],
    );
  }
  if (purchase.zigeme_points > 0) {
    await client.query(
      `INSERT INTO point_movements (person_id, store_id, points, reason, purchase_id)
       VALUES ($1,NULL,$2,'purchase',$3)`,
      [personId, purchase.zigeme_points, purchase.id],
    );
  }
}

/**
 * Registra una venta y acredita puntos. Es idempotente: si llega dos veces el mismo
 * webhook (Tienda Nube puede repetirlos), la segunda vez no hace nada.
 * Si el comprador todavía no tiene cuenta, los puntos quedan pendientes en "purchases".
 */
export async function recordSale(pool, store, sale) {
  const monto = montoQueSuma({ total: sale.total, shippingCost: sale.shippingCost });
  const { puntosMarca, puntosZigeme } = puntosDeVenta({ monto, origen: sale.origin });
  return tx(pool, async (client) => {
    const personId = await findPerson(client, sale);
    const { rows: [prog] } = await client.query(
      `SELECT min_amount FROM stamp_programs WHERE store_id = $1 AND active`, [store.id]);
    const stamp = !!prog && monto > 0 && monto >= Number(prog.min_amount);
    const { rows } = await client.query(
      `INSERT INTO purchases (store_id, platform_order_id, origin, buyer_email, buyer_dni, person_id,
                              amount, currency, brand_points, zigeme_points, stamp)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
       ON CONFLICT (store_id, platform_order_id) DO NOTHING
       RETURNING *`,
      [store.id, sale.orderId ?? null, sale.origin, sale.email, sale.dni, personId,
       monto, sale.currency, puntosMarca, puntosZigeme, stamp],
    );
    const purchase = rows[0];
    if (!purchase) return { duplicated: true };
    if (personId) await creditMovements(client, purchase, personId);
    if (sale.coupons?.length) {
      for (const t of ['redemptions', 'welcome_coupons', 'stamp_cards']) {
        await client.query(
          `UPDATE ${t} SET used_at = now(), used_purchase_id = $3
           WHERE store_id = $1 AND upper(coupon_code) = ANY($2) AND used_at IS NULL`,
          [store.id, sale.coupons, purchase.id]);
      }
    }
    return { purchase, pending: !personId };
  });
}

// ¿Esa orden tiene una venta registrada que todavía no se anuló?
export async function hasCreditedSale(pool, store, orderId) {
  const { rows } = await pool.query(
    `SELECT 1 FROM purchases WHERE store_id = $1 AND platform_order_id = $2 AND status = 'credited'`,
    [store.id, String(orderId)]);
  return rows.length > 0;
}

// Venta cancelada o reembolsada: se descuentan los puntos que había dado.
export async function reverseSale(pool, store, orderId) {
  return tx(pool, async (client) => {
    const { rows } = await client.query(
      `UPDATE purchases SET status = 'reversed'
       WHERE store_id = $1 AND platform_order_id = $2 AND status = 'credited'
       RETURNING *`,
      [store.id, String(orderId)],
    );
    const p = rows[0];
    if (!p || !p.person_id) return { reversed: !!p };
    await client.query(
      `INSERT INTO point_movements (person_id, store_id, points, reason, purchase_id)
       SELECT person_id, store_id, -points, 'reversal', purchase_id
       FROM point_movements WHERE purchase_id = $1 AND reason = 'purchase'`,
      [p.id],
    );
    return { reversed: true };
  });
}

// Cuando una persona se registra, recibe los puntos pendientes de compras con su email o DNI.
export async function claimPendingPurchases(pool, personId, { email, dni }) {
  email = normalizarEmail(email);
  dni = normalizarDni(dni);
  return tx(pool, async (client) => {
    const { rows } = await client.query(
      `UPDATE purchases SET person_id = $1
       WHERE person_id IS NULL AND status = 'credited'
         AND ((buyer_email = $2 AND $2 IS NOT NULL) OR (buyer_dni = $3 AND $3 IS NOT NULL))
       RETURNING *`,
      [personId, email, dni],
    );
    for (const p of rows) await creditMovements(client, p, personId);
    return rows.length;
  });
}

export async function balances(pool, personId) {
  const { rows } = await pool.query(
    `SELECT m.store_id, s.name AS store_name, SUM(m.points)::int AS points
     FROM point_movements m LEFT JOIN stores s ON s.id = m.store_id
     WHERE m.person_id = $1 GROUP BY m.store_id, s.name ORDER BY m.store_id NULLS FIRST`,
    [personId],
  );
  return rows;
}

/**
 * Canje: descuenta puntos y crea en la tienda un cupón de uso único.
 * Los premios de ZIGEME (store_id null) se canjean en la tienda que elija la persona.
 * Si la tienda rechaza el cupón, se devuelven los puntos.
 */
export async function redeem(pool, adapterFor, { personId, rewardId, storeId }) {
  const prep = await tx(pool, async (client) => {
    const { rows: [reward] } = await client.query(
      `SELECT * FROM rewards WHERE id = $1 AND active`, [rewardId]);
    if (!reward) throw httpError(404, 'Premio inexistente');
    const targetStoreId = reward.store_id ?? storeId;
    if (!targetStoreId) throw httpError(400, 'Elegí en qué tienda usar el cupón');
    const { rows: [store] } = await client.query(
      `SELECT * FROM stores WHERE id = $1 AND status = 'active'`, [targetStoreId]);
    if (!store) throw httpError(400, 'La tienda no está activa');

    const { rows: [persona] } = await client.query(`SELECT email_verified FROM people WHERE id = $1`, [personId]);
    if (!persona?.email_verified) throw httpError(403, 'Verificá tu email para canjear');

    // Bloqueo por persona para que dos canjes simultáneos no gasten los mismos puntos.
    await client.query(`SELECT pg_advisory_xact_lock($1)`, [personId]);
    const { rows: [{ saldo }] } = await client.query(
      `SELECT COALESCE(SUM(points),0)::int AS saldo FROM point_movements
       WHERE person_id = $1 AND store_id IS NOT DISTINCT FROM $2`,
      [personId, reward.store_id],
    );
    if (saldo < reward.cost_points) throw httpError(400, 'No te alcanzan los puntos');

    const { rows: [r] } = await client.query(
      `INSERT INTO redemptions (person_id, reward_id, store_id) VALUES ($1,$2,$3) RETURNING id`,
      [personId, reward.id, store.id]);
    await client.query(
      `INSERT INTO point_movements (person_id, store_id, points, reason) VALUES ($1,$2,$3,'redemption')`,
      [personId, reward.store_id, -reward.cost_points]);
    return { reward, store, redemptionId: r.id };
  });

  const { reward, store, redemptionId } = prep;
  const code = generarCodigoCupon();
  const endDate = new Date(Date.now() + reward.valid_days * 86400000).toISOString().slice(0, 10);
  let sinStock = false;
  try {
    const adapter = adapterFor(store.platform);
    let cupon = { type: reward.coupon_type, value: reward.coupon_value };
    if (reward.product_id) {
      // Producto de regalo: se mira el precio y el stock de hoy, y el cupón vale ese precio
      // solo para ese producto (si lleva dos, paga el segundo).
      const p = await adapter.getProduct(storeForAdapter(store), reward.product_id)
        .catch((e) => { if (e.status === 404) return null; throw e; });
      if (!p || !p.published || !p.inStock || !(p.price > 0)) {
        sinStock = true;
        throw new Error('Producto de regalo sin stock o no publicado');
      }
      cupon = { type: 'absolute', value: p.price, products: [reward.product_id] };
    }
    const c = await adapter.createCoupon(storeForAdapter(store), { code, ...cupon, endDate });
    await pool.query(
      `UPDATE redemptions SET status='issued', coupon_code=$2, platform_coupon_id=$3 WHERE id=$1`,
      [redemptionId, c.code || code, c.id]);
    return { redemptionId, couponCode: c.code || code, endDate, storeUrl: reward.product_url || store.url,
      product: reward.product_id ? { name: reward.product_name, url: reward.product_url } : null };
  } catch (e) {
    await tx(pool, async (client) => {
      await client.query(`UPDATE redemptions SET status='failed', error=$2 WHERE id=$1`,
        [redemptionId, String(e.message).slice(0, 500)]);
      await client.query(
        `INSERT INTO point_movements (person_id, store_id, points, reason) VALUES ($1,$2,$3,'redemption_refund')`,
        [personId, reward.store_id, reward.cost_points]);
    });
    if (sinStock) throw httpError(409, 'Este regalo no tiene stock en este momento. Te devolvimos los puntos.');
    throw httpError(502, 'La tienda no pudo crear el cupón. Te devolvimos los puntos.');
  }
}

// Sellos disponibles de una persona en una tienda: compras con sello (no anuladas) menos los usados en tarjetas canjeadas.
export async function stampCount(db, personId, storeId) {
  const { rows: [r] } = await db.query(
    `SELECT (SELECT COUNT(*) FROM purchases WHERE person_id = $1 AND store_id = $2 AND stamp AND status = 'credited')::int
          - (SELECT COALESCE(SUM(stamps_used),0) FROM stamp_cards WHERE person_id = $1 AND store_id = $2 AND status <> 'failed')::int AS n`,
    [personId, storeId]);
  return Math.max(0, r.n);
}

// Tarjeta llena: gasta los sellos y crea en la tienda un cupón de uso único con el premio.
export async function redeemStampCard(pool, adapterFor, { personId, storeId }) {
  const prep = await tx(pool, async (client) => {
    const { rows: [store] } = await client.query(`SELECT * FROM stores WHERE id = $1 AND status = 'active'`, [storeId]);
    if (!store) throw httpError(400, 'La tienda no está activa');
    const { rows: [prog] } = await client.query(`SELECT * FROM stamp_programs WHERE store_id = $1 AND active`, [storeId]);
    if (!prog) throw httpError(404, 'Esta tienda no tiene tarjeta de sellos');
    const { rows: [persona] } = await client.query(`SELECT email_verified FROM people WHERE id = $1`, [personId]);
    if (!persona?.email_verified) throw httpError(403, 'Verificá tu email para canjear');
    await client.query(`SELECT pg_advisory_xact_lock($1)`, [personId]);
    if (await stampCount(client, personId, storeId) < prog.stamps_needed) throw httpError(400, 'Todavía no completaste la tarjeta');
    const endDate = new Date(Date.now() + prog.valid_days * 86400000).toISOString().slice(0, 10);
    const { rows: [card] } = await client.query(
      `INSERT INTO stamp_cards (person_id, store_id, stamps_used, title, end_date) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
      [personId, storeId, prog.stamps_needed, prog.reward_title, endDate]);
    return { store, prog, cardId: card.id, endDate };
  });
  const { store, prog, cardId, endDate } = prep;
  const code = generarCodigoCupon('ZGMS');
  try {
    const c = await adapterFor(store.platform).createCoupon(storeForAdapter(store), {
      code, type: prog.reward_type, value: prog.reward_value, endDate });
    await pool.query(`UPDATE stamp_cards SET status='issued', coupon_code=$2, platform_coupon_id=$3 WHERE id=$1`,
      [cardId, c.code || code, c.id]);
    return { couponCode: c.code || code, endDate, title: prog.reward_title, storeUrl: store.url };
  } catch (e) {
    await pool.query(`UPDATE stamp_cards SET status='failed' WHERE id=$1`, [cardId]);
    throw httpError(502, 'La tienda no pudo crear el cupón. Tus sellos siguen en la tarjeta.');
  }
}

export function httpError(status, message) {
  const e = new Error(message);
  e.status = status;
  return e;
}

// Cupón de bienvenida: % para socios que todavía no compraron en esa tienda. Uno por persona y tienda.
export async function welcomeCoupon(pool, adapterFor, { personId, storeId }) {
  const { rows: [ya] } = await pool.query(
    `SELECT coupon_code, pct FROM welcome_coupons WHERE person_id = $1 AND store_id = $2`, [personId, storeId]);
  if (ya) return { couponCode: ya.coupon_code, pct: Number(ya.pct), existing: true };
  const { rows: [p] } = await pool.query(`SELECT email_verified FROM people WHERE id = $1`, [personId]);
  if (!p?.email_verified) throw httpError(403, 'Verificá tu email para pedir el cupón');
  const { rows: [store] } = await pool.query(
    `SELECT * FROM stores WHERE id = $1 AND status = 'active' AND welcome_coupon_pct > 0`, [storeId]);
  if (!store) throw httpError(404, 'Esta tienda no tiene cupón de bienvenida');
  const { rows: [compro] } = await pool.query(
    `SELECT 1 FROM purchases WHERE store_id = $1 AND person_id = $2 LIMIT 1`, [storeId, personId]);
  if (compro) throw httpError(400, 'El cupón de bienvenida es para tu primera compra en esta tienda');
  const code = generarCodigoCupon('ZGMB');
  const adapter = adapterFor(store.platform);
  let c;
  try {
    c = await adapter.createCoupon(storeForAdapter(store), {
      code, type: 'percentage', value: store.welcome_coupon_pct,
      endDate: new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10), firstPurchase: true });
  } catch (e) {
    throw httpError(502, 'La tienda no pudo crear el cupón. Probá más tarde.');
  }
  await pool.query(
    `INSERT INTO welcome_coupons (person_id, store_id, coupon_code, platform_coupon_id, pct) VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT (person_id, store_id) DO NOTHING`,
    [personId, storeId, c.code || code, c.id, store.welcome_coupon_pct]);
  return { couponCode: c.code || code, pct: Number(store.welcome_coupon_pct) };
}
