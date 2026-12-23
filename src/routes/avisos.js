// Archivos que necesita el celular para recibir notificaciones: el programa que las muestra (sw.js),
// la ficha de la app para agregarla a la pantalla de inicio y el logo de cada tienda como imagen.
import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const web = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../web');

export function avisosRoutes({ pool }) {
  const r = express.Router();
  r.get('/sw.js', (req, res) => res.set('Cache-Control', 'no-cache').sendFile(path.join(web, 'sw.js')));
  r.get('/app.webmanifest', (req, res) => res.type('application/manifest+json').sendFile(path.join(web, 'app.webmanifest')));

  r.get('/logo-tienda/:id', async (req, res) => {
    if (!/^\d{1,15}$/.test(req.params.id)) return res.status(404).end();
    try {
      const { rows: [s] } = await pool.query(`SELECT logo FROM stores WHERE id = $1 AND status = 'active'`, [req.params.id]);
      const m = String(s?.logo || '').match(/^data:(image\/(?:png|jpeg|webp));base64,(.+)$/);
      if (!m) return res.redirect(302, '/marca/icono-192.png');
      res.set({ 'Content-Type': m[1], 'Cache-Control': 'public, max-age=604800', 'X-Content-Type-Options': 'nosniff' }).send(Buffer.from(m[2], 'base64'));
    } catch { res.status(500).end() }
  });
  return r;
}
