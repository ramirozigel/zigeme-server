// Página pública para borrar la cuenta sin tener la app (la pide Google Play en la ficha).
// /borrar-cuenta: explica qué se borra y manda un link al email de la cuenta.
// /borrar-cuenta/confirmar: abre ese link. Recién al tocar el botón (POST) se borra.
import express from 'express';
import { page } from './soporte.js';
import { baseUrlFor } from './password.js';
import { normalizarEmail, normalizarDni } from '../core/points.js';
import { borrarCuenta, linkDeBorrado, personaDelLink, LINK_TTL_MIN } from '../core/borrarCuenta.js';
import { enSegundoPlano } from '../core/background.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const TITULO = 'Borrar mi cuenta';

export function borrarCuentaRoutes({ pool, config, mailer, log = console }) {
  const r = express.Router();
  const soporte = () => config.supportEmail || 'soporte@zigeme.com.ar';
  r.use('/borrar-cuenta', express.urlencoded({ extended: false, limit: '10kb' }));

  const formulario = (err = '') => page(TITULO, `
<h1>Borrar mi cuenta de ZIGEME</h1>
<p>Podés borrar tu cuenta desde la app, en <b>Cuenta → Borrar mi cuenta</b>, o desde acá.</p>
<div class="card"><b>Qué se borra</b>
<ul><li>Tu nombre, DNI, email, fecha de nacimiento y clave.</li>
<li>Todos tus puntos, sellos y niveles. No se pueden recuperar.</li></ul>
<b>Qué queda</b>
<ul><li>Las compras y los canjes, sin ningún dato tuyo, para los totales de cada tienda.</li>
<li>Los cupones que ya canjeaste siguen sirviendo hasta que venzan. Copiá los códigos antes.</li>
<li>Los pedidos de arrepentimiento que hayas hecho, como constancia.</li>
<li>Tu email en la lista de bajas, solo si habías pedido no recibir los resúmenes.</li></ul></div>
<div class="card">${err ? `<p class="err">${esc(err)}</p>` : ''}
<form method="post" action="/borrar-cuenta">
<label>DNI o email de tu cuenta<input name="id" required maxlength="160" autocomplete="username"></label>
<button>Mandarme el link para borrarla</button></form>
<p class="nota">Te mandamos un email para confirmar que sos vos. Al confirmar, la cuenta se borra en el momento.</p></div>
<p class="nota">Consultas: <a href="mailto:${esc(soporte())}">${esc(soporte())}</a>.</p>`);

  const falla = (fn) => (req, res) => fn(req, res).catch((e) => {
    log.error(e);
    res.status(500).send(formulario(`No pudimos completar el pedido. Probá de nuevo o escribinos a ${soporte()}.`));
  });

  r.get('/borrar-cuenta', (req, res) => res.send(formulario()));

  r.post('/borrar-cuenta', falla(async (req, res) => {
    const id = String(req.body.id || '').trim();
    const email = id.includes('@') ? normalizarEmail(id) : null;
    const dni = email ? null : normalizarDni(id);
    if (!email && !dni) return res.status(400).send(formulario('Poné tu DNI o tu email.'));
    // Un email por minuto como mucho, para no llenarle la casilla a nadie.
    const { rows: [p] } = await pool.query(
      `UPDATE people SET delete_link_at = now()
       WHERE (email = $1 OR dni = $2) AND (delete_link_at IS NULL OR delete_link_at < now() - interval '1 minute')
       RETURNING id, email`, [email, dni]);
    let prueba = '';
    if (p) {
      const link = linkDeBorrado(config, baseUrlFor(req, config), p.id);
      const envio = mailer.sendBorrarCuenta(p.email, link, LINK_TTL_MIN);
      if (mailer.testMode) prueba = `<p class="nota">Modo prueba: <a href="${esc((await envio).testLink)}">abrir el link</a></p>`;
      else enSegundoPlano(envio, log, 'No se pudo mandar el link para borrar la cuenta');
    }
    // Misma respuesta exista o no la cuenta: no revela quién está registrado.
    res.send(page(TITULO, `<h1>Revisá tu email</h1>
<div class="card">Si hay una cuenta con esos datos, te mandamos un link para confirmar el borrado. Vence en ${LINK_TTL_MIN} minutos. Mirá también en correo no deseado.</div>${prueba}`));
  }));

  const vencido = () => page(TITULO, `<h1>El link ya no sirve</h1>
<div class="card">Venció, o la cuenta ya se borró. Si todavía la querés borrar, pedí un link nuevo.</div><a class="btn" href="/borrar-cuenta">Pedir otro link</a>`);

  r.get('/borrar-cuenta/confirmar', falla(async (req, res) => {
    const id = personaDelLink(config, String(req.query.t || ''));
    const { rows: [p] } = id ? await pool.query(`SELECT email FROM people WHERE id = $1`, [id]) : { rows: [] };
    if (!p) return res.status(400).send(vencido());
    res.send(page(TITULO, `<h1>¿Borrar tu cuenta?</h1>
<div class="card">Vas a borrar la cuenta de <b>${esc(p.email)}</b> con todos sus puntos, sellos y niveles. No se puede deshacer.</div>
<form method="post" action="/borrar-cuenta/confirmar"><input type="hidden" name="t" value="${esc(req.query.t)}">
<button>Sí, borrar mi cuenta</button></form><p><a href="/app">No, volver a ZIGEME</a></p>`));
  }));

  r.post('/borrar-cuenta/confirmar', falla(async (req, res) => {
    const id = personaDelLink(config, String(req.body.t || ''));
    const email = id ? await borrarCuenta(pool, id) : null;
    if (!email) return res.status(400).send(vencido());
    enSegundoPlano(mailer.sendCuentaBorrada(email, soporte()), log, 'No se pudo avisar el borrado de la cuenta');
    res.send(page(TITULO, `<h1>Borramos tu cuenta</h1>
<div class="card">Ya no guardamos tu nombre, DNI, fecha de nacimiento ni tus puntos. Si más adelante querés volver, podés crear una cuenta nueva.</div>`));
  }));

  return r;
}
