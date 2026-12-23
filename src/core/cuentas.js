// Qué parte de las compras es de personas con cuenta en ZIGEME: este mes y desde que la tienda instaló la app.
// - Cuenta todas las ventas registradas, online y cargadas a mano. No cuenta las anuladas.
// - "Con cuenta" = la compra está asociada a una persona. Se parte en dos: ya tenía cuenta al comprar,
//   o compró primero y creó la cuenta después.
// - Las compras sin email ni DNI (o de una cuenta borrada) entran como "sin cuenta" y se informan en sinDatos.
// - El mes es el calendario de Argentina.
const TZ = 'America/Argentina/Buenos_Aires';

// Porcentajes enteros que siempre suman 100. Solo da 0 o 100 si de verdad es ninguna o todas.
function porcentajes({ compras, conCuenta, despues }) {
  if (!compras) return { conCuenta: 0, yaTenian: 0, despues: 0, sinCuenta: 0 };
  const con = conCuenta === 0 ? 0 : conCuenta === compras ? 100 : Math.min(99, Math.max(1, Math.round((conCuenta / compras) * 100)));
  const desp = conCuenta ? Math.round((con * despues) / conCuenta) : 0;
  return { conCuenta: con, yaTenian: con - desp, despues: desp, sinCuenta: 100 - con };
}

const armar = (f, k) => {
  const r = {
    compras: f?.[`${k}_compras`] ?? 0, conCuenta: f?.[`${k}_con`] ?? 0, despues: f?.[`${k}_despues`] ?? 0,
    sinDatos: f?.[`${k}_sin_datos`] ?? 0, personas: f?.[`${k}_personas`] ?? 0, personasConCuenta: f?.[`${k}_personas_con`] ?? 0,
  };
  return { ...r, yaTenian: r.conCuenta - r.despues, sinCuenta: r.compras - r.conCuenta, pct: porcentajes(r) };
};
const periodos = (f) => ({ mes: armar(f, 'mes'), total: armar(f, 'total') });

const columnas = (k, filtro) => `
  COUNT(*) FILTER (WHERE ${filtro})::int AS ${k}_compras,
  COUNT(*) FILTER (WHERE ${filtro} AND con)::int AS ${k}_con,
  COUNT(*) FILTER (WHERE ${filtro} AND despues)::int AS ${k}_despues,
  COUNT(*) FILTER (WHERE ${filtro} AND quien IS NULL)::int AS ${k}_sin_datos,
  COUNT(DISTINCT quien) FILTER (WHERE ${filtro})::int AS ${k}_personas,
  COUNT(DISTINCT quien) FILTER (WHERE ${filtro} AND con)::int AS ${k}_personas_con`;

// Compras que cuentan, con su grupo. $1 = tienda (null = toda la red). La usan el indicador y la lista de
// compradores, para que los números de los dos coincidan siempre.
const BASE = `
  SELECT p.*, p.person_id IS NOT NULL AS con, COALESCE(pe.created_at > p.created_at, false) AS despues,
         COALESCE('persona:' || p.person_id, p.buyer_email, p.buyer_dni) AS quien,
         p.created_at >= date_trunc('month', now() AT TIME ZONE '${TZ}') AT TIME ZONE '${TZ}' AS del_mes
  FROM purchases p LEFT JOIN people pe ON pe.id = p.person_id
  WHERE p.status = 'credited' AND ($1::bigint IS NULL OR p.store_id = $1)`;

// Con storeId, solo esa tienda. Sin storeId, toda la red (en la red, quien compró en dos tiendas es una persona).
// Devuelve { general: { mes, total }, deTienda(id): { mes, total } }.
export async function comprasConCuenta(db, storeId = null) {
  const { rows } = await db.query(
    `WITH b AS (${BASE})
     SELECT store_id, GROUPING(store_id) AS es_total, ${columnas('mes', 'del_mes')}, ${columnas('total', 'true')}
     FROM b GROUP BY GROUPING SETS ((store_id), ())`, [storeId]);
  const porTienda = new Map(rows.filter((r) => !r.es_total).map((r) => [String(r.store_id), r]));
  return {
    general: periodos(rows.find((r) => r.es_total)),
    deTienda: (id) => periodos(porTienda.get(String(id))),
  };
}

// Grupos del indicador: filtro sobre BASE.
const GRUPOS = { ya: 'con AND NOT despues', despues: 'despues', sin: 'NOT con' };

/**
 * Quiénes son las personas de un grupo del indicador ('ya', 'despues' o 'sin'), de la que más gastó a la que menos.
 * Solo cuenta las compras de ese grupo y período. Devuelve {
 *   compras, personas, conEmail, deBaja,  // totales, aunque la lista esté cortada por el límite
 *   lista: [{ personId, nombre, email, dni, tiendas, compras, gastado, marca, zigeme, ultima, invitada, deBaja }],
 *   sinDatos: [{ id, storeId, tienda, origen, orden, monto, fecha }], // compras sin email ni DNI: no se sabe de quién son
 * }
 * invitada = última vez que se le mandó el email del día siguiente a la compra (al que no tiene cuenta, lo invita a crearla).
 */
export async function compradores(db, { grupo, storeId = null, soloMes = false, limite = 300 }) {
  const b = `WITH b AS (SELECT * FROM (${BASE}) x WHERE ${GRUPOS[grupo]} ${soloMes ? 'AND del_mes' : ''}),
    g AS (
      SELECT b.quien, b.person_id, MAX(pe.name) AS nombre, COALESCE(MAX(pe.email), MAX(b.buyer_email)) AS email,
             COALESCE(MAX(pe.dni), MAX(b.buyer_dni)) AS dni, array_agg(DISTINCT COALESCE(s.name, 'Sin nombre')) AS tiendas,
             COUNT(*)::int AS compras, SUM(b.amount)::float AS gastado, SUM(b.brand_points)::int AS marca,
             SUM(b.zigeme_points)::int AS zigeme, MAX(b.created_at) AS ultima, MAX(b.recap_sent_at) AS invitada
      FROM b JOIN stores s ON s.id = b.store_id LEFT JOIN people pe ON pe.id = b.person_id
      WHERE b.quien IS NOT NULL GROUP BY b.quien, b.person_id),
    l AS (SELECT g.*, EXISTS (SELECT 1 FROM email_opt_outs o WHERE o.email = g.email) AS de_baja FROM g)`;
  const { rows: [t] } = await db.query(
    `${b} SELECT (SELECT COUNT(*) FROM b)::int AS compras, COUNT(*)::int AS personas, COUNT(email)::int AS con_email,
                 COUNT(*) FILTER (WHERE de_baja)::int AS de_baja FROM l`, [storeId]);
  const { rows: lista } = await db.query(`${b} SELECT * FROM l ORDER BY gastado DESC, quien LIMIT $2`, [storeId, limite]);
  const { rows: sinDatos } = await db.query(
    `${b} SELECT b.id, b.store_id, s.name AS tienda, b.origin, b.platform_order_id, b.amount::float AS monto, b.created_at
     FROM b JOIN stores s ON s.id = b.store_id WHERE b.quien IS NULL ORDER BY b.id DESC LIMIT $2`, [storeId, limite]);
  return {
    compras: t.compras, personas: t.personas, conEmail: t.con_email, deBaja: t.de_baja,
    lista: lista.map((p) => ({
      personId: p.person_id, nombre: p.nombre, email: p.email, dni: p.dni, tiendas: p.tiendas, compras: p.compras,
      gastado: p.gastado, marca: p.marca, zigeme: p.zigeme, ultima: p.ultima, invitada: p.invitada, deBaja: p.de_baja,
    })),
    sinDatos: sinDatos.map((c) => ({
      id: c.id, storeId: c.store_id, tienda: c.tienda, origen: c.origin, orden: c.platform_order_id, monto: c.monto, fecha: c.created_at,
    })),
  };
}
