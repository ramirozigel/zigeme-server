// Niveles de cliente de cada tienda: Bronce, Gold, Platinum y Zafiro (de menor a mayor).
// Se calculan con lo que el cliente gastó en la tienda en los últimos X meses (lo elige la tienda).

export const NIVELES = [
  { key: 'bronce', nombre: 'Bronce' },
  { key: 'gold', nombre: 'Gold' },
  { key: 'platinum', nombre: 'Platinum' },
  { key: 'zafiro', nombre: 'Zafiro' },
];

// Fila de tier_programs -> objeto para la API.
export function programaNiveles(row) {
  if (!row) return null;
  return {
    active: !!row.active,
    months: row.months,
    gold: Number(row.gold_min),
    platinum: Number(row.platinum_min),
    zafiro: Number(row.zafiro_min),
  };
}

// Valida lo que manda el panel. Devuelve el programa normalizado o un texto de error.
export function validarNiveles({ active, months, gold, platinum, zafiro }) {
  const m = Number(months), g = Number(gold), p = Number(platinum), z = Number(zafiro);
  if (!Number.isInteger(m) || m < 1 || m > 24) return { error: 'Los meses tienen que ser entre 1 y 24' };
  if (!(g > 0)) return { error: 'Poné el monto para llegar a Gold' };
  if (!(p > g)) return { error: 'Platinum tiene que pedir más que Gold' };
  if (!(z > p)) return { error: 'Zafiro tiene que pedir más que Platinum' };
  return { programa: { active: !!active, months: m, gold: g, platinum: p, zafiro: z } };
}

/**
 * Nivel según lo gastado en la ventana. Sin compras en la ventana no tiene nivel (null).
 * Devuelve también el próximo nivel y cuánto le falta para llegar.
 */
export function nivelPorGasto(gastado, programa) {
  const g = Number(gastado) || 0;
  if (!programa || g <= 0) {
    return { nivel: null, siguiente: programa ? 'bronce' : null, falta: null };
  }
  const minimos = { bronce: 0, gold: programa.gold, platinum: programa.platinum, zafiro: programa.zafiro };
  let i = 0;
  NIVELES.forEach((n, j) => { if (g >= minimos[n.key]) i = j; });
  const sig = NIVELES[i + 1];
  return {
    nivel: NIVELES[i].key,
    siguiente: sig ? sig.key : null,
    falta: sig ? Math.max(0, minimos[sig.key] - g) : null,
  };
}
