// App de cliente (billetera ZIGEME). Se sirve en /app; /cuenta y / redirigen ahí.
import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const appFile = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../web/app.html');

export function cuentaRoutes() {
  const r = express.Router();
  r.get('/app', (req, res) => res.sendFile(appFile));
  r.get(['/', '/cuenta'], (req, res) => res.redirect(302, '/app'));
  return r;
}
