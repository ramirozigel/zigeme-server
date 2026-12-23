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

// Con storeId, solo esa tienda. Sin storeId, toda la red (en la red, quien compró en dos tiendas es una persona).
// Devuelve { general: { mes, total }, deTienda(id): { mes, total } }.
export async function comprasConCuenta(db, storeId = null) {
  const { rows } = await db.query(
    `WITH b AS (
       SELECT p.store_id, p.person_id IS NOT NULL AS con, COALESCE(pe.created_at > p.created_at, false) AS despues,
              COALESCE('persona:' || p.person_id, p.buyer_email, p.buyer_dni) AS quien,
              p.created_at >= date_trunc('month', now() AT TIME ZONE '${TZ}') AT TIME ZONE '${TZ}' AS del_mes
       FROM purchases p LEFT JOIN people pe ON pe.id = p.person_id
       WHERE p.status = 'credited' AND ($1::bigint IS NULL OR p.store_id = $1))
     SELECT store_id, GROUPING(store_id) AS es_total, ${columnas('mes', 'del_mes')}, ${columnas('total', 'true')}
     FROM b GROUP BY GROUPING SETS ((store_id), ())`, [storeId]);
  const porTienda = new Map(rows.filter((r) => !r.es_total).map((r) => [String(r.store_id), r]));
  return {
    general: periodos(rows.find((r) => r.es_total)),
    deTienda: (id) => periodos(porTienda.get(String(id))),
  };
}
