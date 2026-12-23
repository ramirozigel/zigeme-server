// Clientes compartidos entre marcas: cuántas personas compraron en dos o más tiendas de la red.
// Solo para el panel de administrador. Devuelve números, nunca personas ni datos de contacto.
// - Cliente = quien tiene al menos una compra acreditada en la tienda (online o cargada a mano), sin las anuladas.
//   Es el mismo criterio que comprasConCuenta (cuentas.js). Las compras sin email ni DNI no se pueden reconocer: van en sinDatos.
// - Es la misma persona si coincide la cuenta ZIGEME, el email o el DNI (la misma regla con la que se acreditan los puntos).
//   También une en cadena: una compra con email y DNI junta a la que solo tiene el email con la que solo tiene el DNI.
// - Dos cuentas ZIGEME distintas nunca se juntan, aunque compartan un email o un DNI en alguna compra.

// Asigna a cada compra la clave de su persona. compras: [{ store_id, person_id, email, dni }]; cuentas: [{ id, email, dni }].
function reconocer(compras, cuentas) {
  const padre = new Map(), cuentaDe = new Map(); // cuentaDe: raíz → cuenta que tiene ese grupo
  const raiz = (x) => {
    if (!padre.has(x)) padre.set(x, x);
    let r = x;
    while (padre.get(r) !== r) r = padre.get(r);
    while (padre.get(x) !== r) { const sig = padre.get(x); padre.set(x, r); x = sig; }
    return r;
  };
  const unir = (x, y) => {
    const a = raiz(x), b = raiz(y);
    if (a === b) return;
    const ca = cuentaDe.get(a), cb = cuentaDe.get(b);
    if (ca && cb) return; // son dos cuentas distintas
    padre.set(b, a);
    if (cb) cuentaDe.set(a, cb);
  };
  const claves = (c) => [c.person_id && `cuenta:${c.person_id}`, c.email && `email:${c.email}`, c.dni && `dni:${c.dni}`].filter(Boolean);
  const enlazar = (c) => { const [primera, ...resto] = claves(c); for (const k of resto) unir(primera, k); };

  // Primero los datos de las cuentas, después las compras de esas cuentas y al final las de personas sin cuenta.
  for (const p of cuentas) cuentaDe.set(raiz(`cuenta:${p.id}`), p.id);
  for (const p of cuentas) enlazar({ person_id: p.id, email: p.email, dni: p.dni });
  for (const c of compras) if (c.person_id) enlazar(c);
  for (const c of compras) if (!c.person_id) enlazar(c);
  return compras.map((c) => raiz(claves(c)[0]));
}

/**
 * Devuelve {
 *   clientes, compartidos,       // personas de la red, y cuántas compraron en 2 o más tiendas
 *   porCantidad: [{ tiendas, personas }], // en cuántas tiendas compra cada persona, de menor a mayor
 *   sinDatos,                    // compras sin email ni DNI, que quedan afuera
 *   tiendas: [{ id, name, status, companyId, clientes, compartidos }], // con ventas, de más a menos clientes
 *   pares: [{ a, b, personas }], // ids de las dos tiendas, de más a menos personas en común; sin los pares en 0
 * }
 */
export async function clientesCompartidos(db) {
  const { rows } = await db.query(
    `SELECT store_id, person_id, buyer_email AS email, buyer_dni AS dni, COUNT(*)::int AS n
     FROM purchases WHERE status = 'credited' GROUP BY 1, 2, 3, 4 ORDER BY 1, 2, 3, 4`);
  const { rows: cuentas } = await db.query(`SELECT id, email, dni FROM people ORDER BY id`);
  const { rows: datos } = await db.query(`SELECT id, name, status, company_id FROM stores`);

  const conDatos = rows.filter((c) => c.person_id || c.email || c.dni);
  const sinDatos = rows.reduce((t, c) => t + (c.person_id || c.email || c.dni ? 0 : c.n), 0);
  const quien = reconocer(conDatos, cuentas);
  const tiendasDe = new Map(); // persona → tiendas donde compró
  conDatos.forEach((c, i) => {
    if (!tiendasDe.has(quien[i])) tiendasDe.set(quien[i], new Set());
    tiendasDe.get(quien[i]).add(String(c.store_id));
  });

  const clientes = new Map(), compartidos = new Map(), pares = new Map(), cantidad = new Map();
  const sumar = (m, k) => m.set(k, (m.get(k) || 0) + 1);
  for (const set of tiendasDe.values()) {
    const ids = [...set].sort((x, y) => x - y);
    sumar(cantidad, ids.length);
    ids.forEach((a, i) => {
      sumar(clientes, a);
      if (ids.length > 1) sumar(compartidos, a);
      for (const b of ids.slice(i + 1)) sumar(pares, `${a}|${b}`);
    });
  }
  return {
    clientes: tiendasDe.size,
    compartidos: tiendasDe.size - (cantidad.get(1) || 0),
    porCantidad: [...cantidad].sort((x, y) => x[0] - y[0]).map(([tiendas, personas]) => ({ tiendas, personas })),
    sinDatos,
    tiendas: datos.map((s) => ({
      id: String(s.id), name: s.name, status: s.status, companyId: s.company_id,
      clientes: clientes.get(String(s.id)) || 0, compartidos: compartidos.get(String(s.id)) || 0,
    })).filter((s) => s.clientes).sort((x, y) => y.clientes - x.clientes || x.id - y.id),
    pares: [...pares].map(([k, personas]) => { const [a, b] = k.split('|'); return { a, b, personas }; })
      .sort((x, y) => y.personas - x.personas || x.a - y.a || x.b - y.b),
  };
}
