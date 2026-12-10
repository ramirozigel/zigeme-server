// Baja de los emails de resumen de compra. El link llega en cada email (firmado, sin login).
// GET muestra la confirmación; POST da de baja (también lo usa Gmail con "Anular suscripción" en un clic).
import express from 'express';
import { page } from './soporte.js';
import { emailDeBaja } from '../core/resumenCompras.js';

export function bajaRoutes({ pool, config }) {
  const r = express.Router();
  r.use('/baja', express.urlencoded({ extended: false }));

  const vencido = () => page('Baja', `<h1>El link venció</h1><div class="card">Podés dejar de recibir los resúmenes desde <b>Mi cuenta</b> en la <a href="/app">app de ZIGEME</a>, o escribirnos a ${config.supportEmail || 'soporte@zigeme.com.ar'}.</div>`);
  const tok = (req) => String(req.query.t || req.body?.t || '');

  r.get('/baja', async (req, res) => {
    const email = emailDeBaja(config, tok(req));
    if (!email) return res.status(400).send(vencido());
    const { rows: [ya] } = await pool.query(`SELECT 1 FROM email_opt_outs WHERE email = $1`, [email]);
    const t = encodeURIComponent(tok(req));
    res.send(ya ? page('Baja', `<h1>Ya no te mandamos resúmenes</h1>
<div class="card">Este email no recibe los resúmenes de puntos después de cada compra. Tus puntos siguen igual.</div>
<form method="post" action="/baja/volver?t=${t}"><button>Volver a recibirlos</button></form>`)
      : page('Baja', `<h1>¿Dejar de recibir los resúmenes?</h1>
<div class="card">Es el email que te llega el día después de comprar en una tienda adherida, con tus puntos y los premios que podés canjear. Tus puntos no se tocan.</div>
<form method="post" action="/baja?t=${t}"><button>Sí, no quiero recibirlos más</button></form>
<p class="nota">Los emails de seguridad (códigos y cambio de clave) te siguen llegando.</p>`));
  });

  r.post('/baja', async (req, res) => {
    const email = emailDeBaja(config, tok(req));
    if (!email) return res.status(400).send(vencido());
    await pool.query(`INSERT INTO email_opt_outs (email) VALUES ($1) ON CONFLICT DO NOTHING`, [email]);
    res.send(page('Baja', `<h1>Listo, te diste de baja</h1>
<div class="card">No te vamos a mandar más resúmenes de compra. Tus puntos siguen en tu cuenta.</div>
<form method="post" action="/baja/volver?t=${encodeURIComponent(tok(req))}"><button>Me arrepentí, quiero recibirlos</button></form>`));
  });

  r.post('/baja/volver', async (req, res) => {
    const email = emailDeBaja(config, tok(req));
    if (!email) return res.status(400).send(vencido());
    await pool.query(`DELETE FROM email_opt_outs WHERE email = $1`, [email]);
    res.send(page('Baja', `<h1>Listo</h1><div class="card">Vas a volver a recibir el resumen de puntos después de cada compra.</div><a class="btn" href="/app">Ir a ZIGEME</a>`));
  });

  return r;
}
