// Avisos al celular de cada persona: qué se avisa, con qué texto y a quién.
// - puntos, premio, sello: al entrar una compra. Sale uno solo por compra, el más importante.
// - cupon: cuando a un cupón sin usar le quedan 3 días o menos. Una vez por cupón.
// - promo: cuando una marca donde la persona compró suma un premio o activa la tarjeta de sellos.
//   Solo a quien aceptó promociones, y como mucho uno por semana por marca.
// La tienda prende, apaga o cambia el texto de cada uno; la persona elige qué recibe y de qué marcas.
import { stampCount } from './ledger.js';
import { ZONA } from './resumenCompras.js';

export const MAX_TEXTO = 120;
const DIAS_CUPON = 3;
const DIAS_ENTRE_PROMOS = 7;

// "grupo" es la preferencia de la persona que lo gobierna. "requiere" es el dato que el texto no puede perder.
export const AVISOS = {
  puntos: { grupo: 'puntos', nombre: 'Sumó puntos', cuando: 'Apenas entra la compra.',
    texto: 'Sumaste {puntos} con tu compra. Ya tenés {saldo}.', requiere: 'puntos', variables: ['puntos', 'saldo', 'tienda'] },
  premio: { grupo: 'premios', nombre: 'Ya puede canjear un premio', cuando: 'Cuando una compra le alcanza para un premio o completa la tarjeta de sellos.',
    texto: '¡Ya podés canjear {premio}! Entrá a ZIGEME y pedí tu cupón.', requiere: 'premio', variables: ['premio', 'tienda'] },
  sello: { grupo: 'premios', nombre: 'Le falta 1 sello', cuando: 'Cuando está a una compra de completar la tarjeta.',
    texto: 'Te falta 1 sello para {premio}.', requiere: 'premio', variables: ['premio', 'tienda'] },
  cupon: { grupo: 'cupones', nombre: 'Su cupón está por vencer', cuando: 'Tres días antes, si todavía no lo usó.',
    texto: 'Tu cupón de {premio} vence {vence}. ¡No te lo pierdas!', requiere: 'vence', variables: ['premio', 'vence', 'tienda'] },
  promo: { grupo: 'promos', nombre: 'Sumaste una promoción', cuando: 'A las 10 de la mañana, si cargaste un premio nuevo o activaste la tarjeta de sellos. Como mucho una por semana, solo a quienes aceptaron promociones.',
    texto: 'Novedad para vos: {premio}. Miralo en ZIGEME.', requiere: 'premio', variables: ['premio', 'tienda'] },
};
export const GRUPOS = ['puntos', 'premios', 'cupones', 'promos'];

const pts = (n) => `${Number(n).toLocaleString('es-AR')} punto${Number(n) === 1 ? '' : 's'}`;

/** Revisa el texto que escribió la tienda. Vacío = vuelve al de ZIGEME (null). */
export function validarTexto(kind, texto) {
  const t = String(texto ?? '').replace(/\s+/g, ' ').trim();
  if (!t || t === AVISOS[kind].texto) return { body: null };
  if (t.length > MAX_TEXTO) return { error: `"${AVISOS[kind].nombre}": el texto puede tener hasta ${MAX_TEXTO} letras` };
  const { variables, requiere, nombre } = AVISOS[kind];
  const rara = [...t.matchAll(/\{([^}]*)\}/g)].map((m) => m[1]).find((v) => !variables.includes(v));
  if (rara !== undefined) return { error: `"${nombre}": no existe el dato {${rara}}. Podés usar ${variables.map((v) => `{${v}}`).join(', ')}` };
  if (!t.includes(`{${requiere}}`)) return { error: `"${nombre}": el texto tiene que incluir {${requiere}}` };
  return { body: t };
}

export const armarTexto = (plantilla, datos) =>
  plantilla.replace(/\{(\w+)\}/g, (m, v) => datos[v] ?? m).slice(0, 220);

/** Los avisos de una tienda con lo que haya cambiado. */
export async function avisosDeTienda(pool, storeId) {
  const { rows } = await pool.query(`SELECT kind, active, body FROM store_notifications WHERE store_id = $1`, [storeId]);
  return Object.fromEntries(Object.keys(AVISOS).map((k) => {
    const r = rows.find((x) => x.kind === k);
    return [k, { active: r?.active ?? true, body: r?.body ?? null }];
  }));
}

export async function preferencias(pool, personId) {
  const { rows: [p] } = await pool.query(`SELECT puntos, premios, cupones, promos FROM person_notifications WHERE person_id = $1`, [personId]);
  return p || { puntos: true, premios: true, cupones: true, promos: false };
}

export function createAvisos({ pool, push, config, log = console }) {
  /**
   * Manda el primero de la lista que la tienda y la persona tengan prendido.
   * "key" identifica el hecho (una compra, un cupón): cada hecho se avisa una sola vez.
   */
  async function avisar({ personId, storeId, key, candidatos }) {
    const { rows: celulares } = await pool.query(
      `SELECT d.* FROM push_devices d JOIN people p ON p.id = d.person_id WHERE d.person_id = $1 AND p.email_verified`, [personId]);
    if (!celulares.length) return false;
    const { rows: mute } = await pool.query(`SELECT 1 FROM person_store_mutes WHERE person_id = $1 AND store_id = $2`, [personId, storeId]);
    if (mute.length) return false;
    const [prefs, tienda] = await Promise.all([preferencias(pool, personId), avisosDeTienda(pool, storeId)]);
    const elegido = candidatos.find((c) => tienda[c.kind].active && prefs[AVISOS[c.kind].grupo]);
    if (!elegido) return false;

    const { rows: [s] } = await pool.query(`SELECT name, md5(logo) AS logo FROM stores WHERE id = $1`, [storeId]);
    const nombre = s.name || 'ZIGEME';
    const body = armarTexto(tienda[elegido.kind].body || AVISOS[elegido.kind].texto, { ...elegido.datos, tienda: nombre });
    // Se anota antes de mandar: si dos procesos llegan juntos, manda uno solo.
    const { rows: [reg] } = await pool.query(
      `INSERT INTO notifications_sent (person_id, store_id, kind, dedupe_key, body) VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (person_id, dedupe_key) DO NOTHING RETURNING id`, [personId, storeId, elegido.kind, key, body]);
    if (!reg) return false;
    const { enviados } = await push.enviar(celulares, {
      title: nombre, body, tag: key, url: `/app#marca-${storeId}`,
      icon: s.logo ? `${config.appUrl}/logo-tienda/${storeId}?v=${s.logo.slice(0, 8)}` : `${config.appUrl}/marca/icono-192.png` });
    // No salió a ningún celular: se borra la anotación para que la próxima corrida pueda probar de nuevo.
    if (!enviados) await pool.query(`DELETE FROM notifications_sent WHERE id = $1`, [reg.id]);
    return enviados > 0;
  }

  /** Después de registrar una venta de alguien con cuenta. "purchase" es la fila que devuelve recordSale. */
  async function porCompra(purchase) {
    const { id, person_id: personId, store_id: storeId, brand_points: sumados } = purchase;
    if (!personId) return false;
    const candidatos = [];
    if (purchase.stamp) {
      const { rows: [prog] } = await pool.query(`SELECT stamps_needed, reward_title FROM stamp_programs WHERE store_id = $1 AND active`, [storeId]);
      const falta = prog ? prog.stamps_needed - await stampCount(pool, personId, storeId) : null;
      if (falta === 0) candidatos.push({ kind: 'premio', datos: { premio: prog.reward_title } });
      if (falta === 1) candidatos.push({ kind: 'sello', datos: { premio: prog.reward_title } });
    }
    if (sumados > 0) {
      const { rows: [{ saldo }] } = await pool.query(
        `SELECT COALESCE(SUM(points),0)::int AS saldo FROM point_movements WHERE person_id = $1 AND store_id = $2`, [personId, storeId]);
      // El premio más grande que recién ahora le alcanza (los que ya podía canjear no se repiten en cada compra).
      const { rows: [w] } = await pool.query(
        `SELECT title FROM rewards WHERE store_id = $1 AND active AND cost_points <= $2 AND cost_points > $3
         ORDER BY cost_points DESC LIMIT 1`, [storeId, saldo, saldo - sumados]);
      if (w) candidatos.unshift({ kind: 'premio', datos: { premio: w.title } });
      candidatos.push({ kind: 'puntos', datos: { puntos: pts(sumados), saldo: pts(saldo) } });
    }
    return candidatos.length ? avisar({ personId, storeId, key: `compra:${id}`, candidatos }) : false;
  }

  // Un aviso que falla no frena a los demás.
  async function mandarTodos(lista) {
    let n = 0;
    for (const a of lista) {
      try { if (await avisar(a)) n++ } catch (e) { log.error('No se pudo mandar un aviso', e?.message || e) }
    }
    return n;
  }

  /** Cupones sin usar que vencen en los próximos días. Un cupón vale hasta el final del día de vencimiento. */
  async function cuponesPorVencer(ahora = new Date()) {
    const { rows } = await pool.query(
      `WITH hoy AS (SELECT ($1::timestamptz AT TIME ZONE '${ZONA}')::date AS d),
       c AS (
         SELECT 'canje:' || r.id AS key, r.person_id, r.store_id, w.title, (r.created_at + make_interval(days => w.valid_days))::date AS vence
         FROM redemptions r JOIN rewards w ON w.id = r.reward_id
         WHERE r.status = 'issued' AND r.used_at IS NULL AND r.cancelled_at IS NULL
         UNION ALL
         SELECT 'sellos:' || k.id, k.person_id, k.store_id, k.title, k.end_date
         FROM stamp_cards k WHERE k.status = 'issued' AND k.used_at IS NULL
         UNION ALL
         SELECT 'bienvenida:' || b.id, b.person_id, b.store_id, b.pct::int || '% de bienvenida', (b.created_at + interval '30 days')::date
         FROM welcome_coupons b WHERE b.used_at IS NULL)
       SELECT c.*, c.vence - hoy.d AS dias FROM c CROSS JOIN hoy JOIN stores s ON s.id = c.store_id AND s.status = 'active'
       WHERE c.vence - hoy.d BETWEEN 0 AND ${DIAS_CUPON}
         AND EXISTS (SELECT 1 FROM push_devices d WHERE d.person_id = c.person_id)
         AND NOT EXISTS (SELECT 1 FROM notifications_sent n WHERE n.person_id = c.person_id AND n.dedupe_key = c.key)
       ORDER BY c.vence`, [ahora]);
    return mandarTodos(rows.map((c) => ({ personId: c.person_id, storeId: c.store_id, key: c.key,
      candidatos: [{ kind: 'cupon', datos: { premio: c.title, vence: c.dias === 0 ? 'hoy' : c.dias === 1 ? 'mañana' : `en ${c.dias} días` } }] })));
  }

  /** Premios nuevos y tarjetas de sellos recién activadas, juntos en un solo aviso por marca. */
  async function promosNuevas(ahora = new Date()) {
    // Reserva la tienda antes de mandar, así dos corridas a la vez no avisan dos veces.
    const { rows: tiendas } = await pool.query(
      `UPDATE stores s SET last_promo_at = $1
       WHERE s.status = 'active' AND COALESCE(s.tn_subscription, 'active') = 'active'
         AND (s.last_promo_at IS NULL OR s.last_promo_at <= $1::timestamptz - make_interval(days => ${DIAS_ENTRE_PROMOS}, hours => -1))
         AND (EXISTS (SELECT 1 FROM rewards w WHERE w.store_id = s.id AND w.active AND w.announced_at IS NULL)
           OR EXISTS (SELECT 1 FROM stamp_programs p WHERE p.store_id = s.id AND p.active AND p.announced_at IS NULL))
       RETURNING s.id`, [ahora]);
    let n = 0;
    for (const { id: storeId } of tiendas) {
      const { rows: premios } = await pool.query(
        `UPDATE rewards SET announced_at = $2 WHERE store_id = $1 AND active AND announced_at IS NULL RETURNING id, title, cost_points`, [storeId, ahora]);
      const { rows: [sellos] } = await pool.query(
        `UPDATE stamp_programs SET announced_at = $2 WHERE store_id = $1 AND active AND announced_at IS NULL RETURNING reward_title`, [storeId, ahora]);
      const partes = [];
      if (premios.length === 1) partes.push(`${premios[0].title} por ${pts(premios[0].cost_points)}`);
      if (premios.length > 1) partes.push(`${premios.length} premios nuevos`);
      if (sellos) partes.push(`tarjeta de sellos con ${sellos.reward_title}`);
      if (!partes.length) continue;
      const { rows: gente } = await pool.query(
        `SELECT n.person_id FROM person_notifications n
         WHERE n.promos AND EXISTS (SELECT 1 FROM push_devices d WHERE d.person_id = n.person_id)
           AND EXISTS (SELECT 1 FROM purchases c WHERE c.person_id = n.person_id AND c.store_id = $1 AND c.status = 'credited')`, [storeId]);
      const dia = ahora.toISOString().slice(0, 10);
      n += await mandarTodos(gente.map((g) => ({ personId: g.person_id, storeId, key: `promo:${storeId}:${dia}`,
        candidatos: [{ kind: 'promo', datos: { premio: partes.join(' y ') } }] })));
    }
    return n;
  }

  return {
    porCompra,
    async diarios(ahora = new Date()) {
      const r = { cupones: 0, promos: 0 };
      try { r.cupones = await cuponesPorVencer(ahora) } catch (e) { log.error('Avisos de cupones por vencer', e?.message || e) }
      try { r.promos = await promosNuevas(ahora) } catch (e) { log.error('Avisos de promociones', e?.message || e) }
      return r;
    },
  };
}
