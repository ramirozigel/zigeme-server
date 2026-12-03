// Reglas de puntos de ZIGEME. Funciones puras: fáciles de probar y de reutilizar con Shopify.

// Tasa fija para todas las marcas: 1 punto cada $1.000 gastados. El comercio no la cambia.
export const PESOS_POR_PUNTO = 1000;

/**
 * Monto que cuenta para sumar puntos: lo que pagó el comprador sin el envío.
 * El envío no suma puntos (confirmado por Ramiro, 2026-12-03).
 */
export function montoQueSuma({ total, shippingCost = 0 }) {
  const t = Number(total) || 0;
  const s = Number(shippingCost) || 0;
  return Math.max(0, t - s);
}

export function puntosPorMonto(monto) {
  return Math.floor((Number(monto) || 0) / PESOS_POR_PUNTO);
}

/**
 * Cuántos puntos genera una venta.
 * - Venta online (entra por la integración): suma puntos de la tienda y puntos ZIGEME.
 * - Venta cargada a mano por el comercio: solo puntos de la tienda.
 */
export function puntosDeVenta({ monto, origen }) {
  const p = puntosPorMonto(monto);
  return {
    puntosMarca: p,
    puntosZigeme: origen === 'online' ? p : 0,
  };
}

export function normalizarEmail(email) {
  return (email || '').trim().toLowerCase() || null;
}

// DNI argentino: solo dígitos (saca puntos y espacios). Si queda vacío, null.
export function normalizarDni(dni) {
  const d = String(dni || '').replace(/\D/g, '');
  return d.length >= 6 && d.length <= 9 ? d : null;
}
