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
import { passwordRoutes } from './routes/password.js';

const config = loadConfig();
const pool = createPool(config.databaseUrl);
await migrate(pool);

const log = { info: console.log, warn: console.warn, error: console.error };
const tn = createTiendanube({
  ...config.tiendanube,
  userAgent: `ZIGEME (${config.contactEmail})`,
});
// Cuando esté Shopify: { tiendanube: tn, shopify: createShopify(...) }
const adapters = { tiendanube: tn };
const adapterFor = (platform) => adapters[platform];

const mailer = createMailer(config.email);
if (mailer.testMode) log.warn('Email en modo prueba: los códigos se muestran en pantalla. Configurá RESEND_API_KEY antes de abrir a clientes reales.');

const app = express();
app.set('trust proxy', 1);
app.get('/health', (req, res) => res.json({ ok: true }));

const tnRoutes = tiendanubeRoutes({ pool, tn, config, log });
app.use(tnRoutes.router);
app.use('/api/company', companyRoutes({ pool, config }));
app.use('/api/password', passwordRoutes({ pool, config, mailer, log }));
app.use('/api', apiRoutes({ pool, config, adapterFor, mailer }));
app.use(panelRoutes({ pool, config }));
app.use(cuentaRoutes());
app.use(legalRoutes());

setInterval(() => tnRoutes.retryPending().catch((e) => log.error(e)), 5 * 60 * 1000);

app.listen(config.port, () => log.info(`ZIGEME escuchando en el puerto ${config.port}`));
