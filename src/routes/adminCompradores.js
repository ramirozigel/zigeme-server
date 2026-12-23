// Panel de administrador: "Compradores", la lista de personas detrás de cada grupo del indicador
// "Compras de personas con cuenta ZIGEME" (ver core/cuentas.js). Se llega tocando un grupo en Tiendas.
// Muestra datos personales: cada consulta queda en el registro. Las marcas no ven esta página.
// Se monta desde adminRoutes, que le pasa su diseño, el control de acceso y el registro de acciones.
import { compradores } from '../core/cuentas.js';

const TZ = 'America/Argentina/Buenos_Aires';
const TOPE = 300;
const GRUPOS = { sin: 'Todavía sin cuenta', despues: 'Compraron y después crearon la cuenta', ya: 'Ya tenían cuenta al comprar' };
const PERIODOS = { mes: 'Este mes', total: 'Desde el inicio' };
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const nf = (n) => Number(n || 0).toLocaleString('es-AR', { maximumFractionDigits: 0 });
const pesos = (n) => '$ ' + nf(n);
const fecha = (d) => new Date(d).toLocaleDateString('es-AR', { timeZone: TZ, day: '2-digit', month: '2-digit', year: 'numeric' });
const elegir = (opciones, v, defecto) => (Object.hasOwn(opciones, v) ? v : defecto);

export function adminCompradoresRoutes(r, { pool, layout, requireAdmin, audit }) {
  r.get('/admin/compradores', requireAdmin(async (req, res) => {
    const grupo = elegir(GRUPOS, req.query.grupo, 'sin');
    const periodo = elegir(PERIODOS, req.query.periodo, 'total');
    const { rows: tiendas } = await pool.query(`SELECT id, name FROM stores ORDER BY lower(name), id`);
    const tienda = tiendas.find((s) => String(s.id) === String(req.query.tienda || '')) || null;
    const d = await compradores(pool, { grupo, storeId: tienda?.id ?? null, soloMes: periodo === 'mes', limite: TOPE });
    await audit(req, 'view_buyers', { storeId: tienda?.id ?? null, detail: { grupo: GRUPOS[grupo], periodo: PERIODOS[periodo] } });

    const sin = grupo === 'sin';
    const select = (name, opciones, elegida) => `<select name="${name}">${opciones.map(([v, l]) => `<option value="${v}" ${String(v) === String(elegida) ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
    const contacto = (p) => (!p.email ? '<span class="chip gris">Sin email</span>'
      : p.deBaja ? '<span class="chip mal">No quiere emails</span>'
        : p.invitada ? `<span class="chip ok">Invitada el ${fecha(p.invitada)}</span>` : '<span class="chip gris">Sin invitar</span>');
    const quien = (p) => (p.personId
      ? `<a class="fila" href="/admin/socios/${p.personId}">${esc(p.nombre || p.email)}</a>${p.nombre ? `<div class="nota">${esc(p.email)}</div>` : ''}`
      : p.email ? `<b>${esc(p.email)}</b>` : '<span class="nota">Compró sin email</span>');
    const escribibles = d.conEmail - d.deBaja;
    const columnas = sin ? 8 : 6;

    res.send(layout('Compradores', `<p class="nota"><a href="${tienda ? `/admin/tiendas/${tienda.id}` : '/admin'}">← ${tienda ? esc(tienda.name || 'Sin nombre') : 'Todas las tiendas'}</a></p>
<h1>${GRUPOS[grupo]}</h1><p class="sub">${PERIODOS[periodo]}, ${tienda ? esc(tienda.name || 'Sin nombre') : 'todas las tiendas'}. Solo lo ves vos y cada consulta queda en el registro.</p>
<section><form class="linea" method="get" action="/admin/compradores">
<label>Grupo${select('grupo', Object.entries(GRUPOS), grupo)}</label>
<label>Período${select('periodo', Object.entries(PERIODOS), periodo)}</label>
<label>Tienda${select('tienda', [['', 'Todas'], ...tiendas.map((s) => [s.id, s.name || 'Sin nombre'])], tienda?.id ?? '')}</label>
<button>Ver</button></form></section>
<div class="kpis">
<div class="kpi sol"><span>Personas</span><b>${nf(d.personas)}</b></div>
<div class="kpi"><span>Compras de este grupo</span><b>${nf(d.compras)}</b></div>
${sin ? `<div class="kpi"><span>Se les puede escribir</span><b>${nf(escribibles)}</b><span>tienen email y no se dieron de baja</span></div>` : ''}
</div>
<section><h2>Quiénes son</h2><div class="tabla"><table>
<tr><th>Persona</th><th>DNI</th><th>Dónde compró</th><th class="n">Compras</th><th class="n">Gastado</th>${sin ? '<th class="n">Puntos esperando</th>' : ''}<th>Última compra</th>${sin ? '<th>Invitación</th>' : ''}</tr>
${d.lista.map((p) => `<tr><td>${quien(p)}</td><td>${esc(p.dni || '—')}</td><td>${esc(p.tiendas.join(', '))}</td><td class="n">${nf(p.compras)}</td><td class="n">${pesos(p.gastado)}</td>
${sin ? `<td class="n">${nf(p.marca)} de marca${p.zigeme ? `<div class="nota">y ${nf(p.zigeme)} ZIGEME</div>` : ''}</td>` : ''}<td>${fecha(p.ultima)}</td>${sin ? `<td>${contacto(p)}</td>` : ''}</tr>`).join('')
  || `<tr><td colspan="${columnas}">No hay personas identificadas en este grupo.</td></tr>`}
</table></div>
${d.personas > d.lista.length ? `<p class="nota">Se muestran las ${TOPE} que más gastaron, de ${nf(d.personas)}. Para ver menos, elegí una tienda.</p>` : ''}
${sin ? '<p class="nota">"Invitada" es el email del día siguiente a la compra, que las invita a crear la cuenta. De quien no tiene cuenta guardamos solo el email y el DNI, no el nombre. Al registrarse con ese email o DNI, los puntos se acreditan solos.</p>' : ''}</section>
${d.sinDatos.length ? `<section><h2>Compras sin datos del comprador</h2>
<p class="nota" style="margin-top:-6px">No tienen email ni DNI, o son de una cuenta borrada. No se puede saber de quién son ni escribirle. Cuentan como sin cuenta.</p>
<div class="tabla"><table><tr><th>Fecha</th><th>Tienda</th><th>Origen</th><th class="n">Monto</th></tr>
${d.sinDatos.map((c) => `<tr><td>${fecha(c.fecha)}</td><td><a href="/admin/tiendas/${c.storeId}">${esc(c.tienda || 'Sin nombre')}</a></td><td>${c.origen === 'manual' ? 'Carga manual' : 'Online'}${c.orden ? `<div class="nota">Orden ${esc(c.orden)}</div>` : ''}</td><td class="n">${pesos(c.monto)}</td></tr>`).join('')}
</table></div></section>` : ''}`, req.admin));
  }));
}
