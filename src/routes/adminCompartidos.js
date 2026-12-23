// Panel de administrador: "Clientes en común" (cuántas personas compran en más de una marca).
// Solo números: no lista personas. Las marcas no ven nada de esto.
// Se monta desde adminRoutes, que le pasa su diseño y el control de acceso.
import { clientesCompartidos } from '../core/compartidos.js';

const TOPE = 50; // pares que se muestran sin elegir una marca
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const nf = (n) => Number(n || 0).toLocaleString('es-AR', { maximumFractionDigits: 0 });
const personas = (n) => `${nf(n)} persona${n === 1 ? '' : 's'}`;
// Entero, pero 0% y 100% solo si de verdad es ninguna o todas.
const pct = (n, total) => (!n || !total ? '0%' : n === total ? '100%' : n / total < 0.01 ? 'menos de 1%' : `${Math.min(99, Math.round((n / total) * 100))}%`);

export function adminCompartidosRoutes(r, { pool, layout, requireAdmin }) {
  r.get('/admin/compartidos', requireAdmin(async (req, res) => {
    const d = await clientesCompartidos(pool);
    const porId = new Map(d.tiendas.map((s) => [s.id, s]));
    const elegida = porId.get(String(req.query.tienda || '')) || null;
    const nombre = (s) => esc(s.name || 'Sin nombre');
    const marca = (s) => `<a class="fila" href="/admin/compartidos?tienda=${s.id}">${nombre(s)}</a>${s.status === 'active' ? '' : ` <span class="chip gris">${s.status === 'suspended' ? 'Suspendida' : 'Desinstalada'}</span>`}`;
    const misma = (a, b) => (a.companyId && a.companyId === b.companyId ? '<div class="nota">Son de la misma empresa</div>' : '');
    const celda = (n, s) => `${pct(n, s.clientes)}<div class="nota">de ${nf(s.clientes)} de ${nombre(s)}</div>`;

    // Con una marca elegida, esa marca va siempre primero y se ven todos sus cruces.
    const pares = d.pares.filter((p) => !elegida || p.a === elegida.id || p.b === elegida.id)
      .map((p) => { const [a, b] = [porId.get(p.a), porId.get(p.b)]; return elegida?.id === p.b ? { ...p, a: b, b: a } : { ...p, a, b }; });
    const visibles = elegida ? pares : pares.slice(0, TOPE);

    const grupos = [1, 2, 3].map((n) => [n === 1 ? 'En una sola marca' : `En ${n} marcas`, d.porCantidad.find((c) => c.tiendas === n)?.personas || 0]);
    grupos.push(['En 4 marcas o más', d.porCantidad.filter((c) => c.tiendas > 3).reduce((t, c) => t + c.personas, 0)]);
    const opciones = [...d.tiendas].sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'es'))
      .map((s) => `<option value="${s.id}" ${s === elegida ? 'selected' : ''}>${nombre(s)}</option>`).join('');

    const tablaPares = elegida
      ? `<tr><th>Marca</th><th class="n">Clientes en común</th><th class="n">% de ${nombre(elegida)}</th><th class="n">% de la otra marca</th></tr>
${visibles.map((p) => `<tr><td>${marca(p.b)}${misma(p.a, p.b)}</td><td class="n"><b>${nf(p.personas)}</b></td><td class="n">${celda(p.personas, p.a)}</td><td class="n">${celda(p.personas, p.b)}</td></tr>`).join('')
  || '<tr><td colspan="4">Esta marca todavía no comparte clientes con ninguna otra.</td></tr>'}`
      : `<tr><th>Marcas</th><th class="n">Clientes en común</th><th class="n">% de la primera</th><th class="n">% de la segunda</th></tr>
${visibles.map((p) => `<tr><td>${marca(p.a)} y ${marca(p.b)}${misma(p.a, p.b)}</td><td class="n"><b>${nf(p.personas)}</b></td><td class="n">${celda(p.personas, p.a)}</td><td class="n">${celda(p.personas, p.b)}</td></tr>`).join('')
  || '<tr><td colspan="4">Todavía no hay clientes que hayan comprado en dos marcas.</td></tr>'}`;

    res.send(layout('Clientes en común', `<h1>Clientes en común</h1>
<p class="sub">Cuántas personas compran en más de una marca de la red. Solo lo ves vos: las marcas no tienen acceso.</p>
<div class="kpis">
<div class="kpi sol"><span>Compran en 2 marcas o más</span><b>${nf(d.compartidos)}</b><span>${pct(d.compartidos, d.clientes)} de los clientes de la red</span></div>
<div class="kpi"><span>Clientes de la red</span><b>${nf(d.clientes)}</b><span>cada persona cuenta una vez</span></div>
<div class="kpi"><span>Marcas con ventas</span><b>${nf(d.tiendas.length)}</b></div>
</div>
<section><h2>En cuántas marcas compra cada persona</h2><div class="tabla"><table>
${grupos.map(([t, n]) => `<tr><td>${t}</td><td class="n">${personas(n)}</td><td class="n">${pct(n, d.clientes)}</td></tr>`).join('')}
</table></div></section>
<section><h2>${elegida ? `${nombre(elegida)} con las otras marcas` : 'Marca con marca'}</h2>
<form class="linea" method="get" action="/admin/compartidos" style="margin-bottom:14px">
<label>Ver los cruces de<select name="tienda"><option value="">Todas las marcas</option>${opciones}</select></label><button>Ver</button></form>
${elegida ? `<p class="nota">${nombre(elegida)} tiene ${nf(elegida.clientes)} cliente${elegida.clientes === 1 ? '' : 's'} y ${nf(elegida.compartidos)} (${pct(elegida.compartidos, elegida.clientes)}) también ${elegida.compartidos === 1 ? 'compró' : 'compraron'} en otra marca. Si alguien compra en tres marcas aparece en más de una fila, por eso las filas pueden sumar más que ese total.</p>` : ''}
<div class="tabla"><table>${tablaPares}</table></div>
${visibles.length < pares.length ? `<p class="nota">Se muestran los ${TOPE} cruces con más clientes en común, de ${nf(pares.length)}. Para ver el resto, elegí una marca.</p>` : ''}</section>
<section><h2>Cómo se cuenta</h2>
<p class="nota">Cliente es quien tiene al menos una compra en la marca desde que instaló ZIGEME, online o cargada a mano, sin contar las anuladas. Es la misma persona si coincide la cuenta ZIGEME, el email o el DNI, tenga cuenta o no. Si alguien compró con otro email y otro DNI, cuenta como dos personas. Al unir por email y DNI, el total de una marca puede dar un poco menos que en Tiendas.${d.sinDatos ? ` Quedan afuera ${nf(d.sinDatos)} compra${d.sinDatos === 1 ? '' : 's'} sin email ni DNI.` : ''}</p></section>`, req.admin));
  }));
}
