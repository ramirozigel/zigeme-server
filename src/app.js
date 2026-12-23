// Arma el servidor de ZIGEME. Lo usan src/index.js (Render o tu compu) y api/index.js (Vercel).
import express from 'express';
import { loadConfig } from './config.js';
import { createPool, migrate } from './db.js';
import { createTiendanube } from './platforms/tiendanube.js';
import { tiendanubeRoutes } from './routes/tiendanube.js';
import { apiRoutes } from './routes/api.js';
import { panelRoutes } from './routes/panel.js';
import { cuentaRoutes } from './routes/cuenta.js';
import { legalRoutes } from './routes/legal.js';
import { companyRoutes } from './routes/company.js';
import { createMailer } from './core/email.js';
import { createProxiedFetch, describeProxy } from './core/proxy.js';
import { passwordRoutes } from './routes/password.js';
import { adminRoutes } from './routes/admin.js';
import { soporteRoutes } from './routes/soporte.js';
import { bajaRoutes } from './routes/baja.js';
import { enviarResumenesDeCompras } from './core/resumenCompras.js';
import { createPush } from './core/push.js';
import { createAvisos } from './core/avisos.js';
import { avisosRoutes } from './routes/avisos.js';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export async function createApp({ serverless = false } = {}) {
  const config = loadConfig();
  // En Vercel cada copia de la función abre pocas conexiones (la base reparte el resto).
  const pool = createPool(config.databaseUrl, serverless ? { max: 3 } : {});
  await migrate(pool);

  const log = { info: console.log, warn: console.warn, error: console.error };
  // Las llamadas a la API de Tienda Nube salen por el proxy de IP fija si está configurado.
  const tnFetch = createProxiedFetch(config.tiendanube.proxyUrl);
  const tn = createTiendanube({
    ...config.tiendanube,
    userAgent: `ZIGEME (${config.contactEmail})`,
    fetchImpl: tnFetch,
  });
  if (config.tiendanube.proxyUrl) log.info(`Tienda Nube: llamadas por IP fija (${describeProxy(config.tiendanube.proxyUrl)})`);
  else log.warn('Tienda Nube: sin proxy de IP fija (TIENDANUBE_PROXY_URL). Con el bloqueo por IP activo, las llamadas van a fallar.');
  // Cuando esté Shopify: { tiendanube: tn, shopify: createShopify(...) }
  const adapters = { tiendanube: tn };
  const adapterFor = (platform) => adapters[platform];

  const mailer = createMailer(config.email);
  if (mailer.testMode) log.warn('Email en modo prueba: los códigos se muestran en pantalla. Configurá RESEND_API_KEY antes de abrir a clientes reales.');

  const push = createPush({ pool, config, log });
  const avisos = createAvisos({ pool, push, config, log });

  const app = express();
  app.set('trust proxy', 1);
  app.get('/health', (req, res) => res.json({ ok: true }));
  // Logo e íconos (web/marca).
  app.use('/marca', express.static(path.join(path.dirname(fileURLToPath(import.meta.url)), '../web/marca'), { maxAge: '7d' }));
  app.get('/favicon.ico', (req, res) => res.redirect(301, '/marca/favicon-32.png'));

  const tnRoutes = tiendanubeRoutes({ pool, tn, config, log, avisos, mailer });

  // Reintento de webhooks que fallaron. En Render corre cada 5 minutos (src/index.js);
  // en Vercel lo llama el cron de vercel.json, que manda "Authorization: Bearer CRON_SECRET".
  app.get('/cron/reintentar', async (req, res) => {
    const secret = process.env.CRON_SECRET;
    if (!secret || req.get('authorization') !== `Bearer ${secret}`) return res.status(401).end();
    await tnRoutes.retryPending().catch((e) => log.error(e));
    res.json({ ok: true });
  });

  // Envíos de las 10 de Argentina: el email del día siguiente a cada compra y los avisos al celular
  // (cupones por vencer y promociones nuevas). En Vercel los llama el cron de vercel.json; en Render, src/index.js.
  const resumenes = async () => {
    const avisados = await avisos.diarios();
    return { ...(await enviarResumenesDeCompras({ pool, mailer, config, log })), avisos: avisados };
  };
  app.get('/cron/resumen-compras', async (req, res) => {
    const secret = process.env.CRON_SECRET;
    if (!secret || req.get('authorization') !== `Bearer ${secret}`) return res.status(401).end();
    try { res.json({ ok: true, ...(await resumenes()) }) } catch (e) { log.error(e); res.status(500).json({ ok: false }) }
  });

  app.use(tnRoutes.router);
  app.use('/api/company', companyRoutes({ pool, config, adapterFor, avisos, mailer, log }));
  app.use('/api/password', passwordRoutes({ pool, config, mailer, log }));
  app.use('/api', apiRoutes({ pool, config, adapterFor, mailer, push }));
  app.use(adminRoutes({ pool, config, mailer, log, adapterFor }));
  app.use(panelRoutes({ pool, config, avisos, log }));
  app.use(cuentaRoutes());
  app.use(avisosRoutes({ pool }));
  app.use(legalRoutes());
  app.use(soporteRoutes({ pool, config, mailer, log }));
  app.use(bajaRoutes({ pool, config }));

  return { app, config, log, tnRoutes, resumenes };
}
