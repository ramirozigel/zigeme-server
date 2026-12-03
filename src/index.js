import express from 'express';
import { loadConfig } from './config.js';
import { createPool, migrate } from './db.js';
import { createTiendanube } from './platforms/tiendanube.js';
import { tiendanubeRoutes } from './routes/tiendanube.js';
import { apiRoutes } from './routes/api.js';
import { panelRoutes } from './routes/panel.js';
import { cuentaRoutes } from './routes/cuenta.js';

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

const app = express();
app.set('trust proxy', 1);
app.get('/health', (req, res) => res.json({ ok: true }));

const tnRoutes = tiendanubeRoutes({ pool, tn, config, log });
app.use(tnRoutes.router);
app.use('/api', apiRoutes({ pool, config, adapterFor }));
app.use(panelRoutes({ pool, config }));
app.use(cuentaRoutes());

setInterval(() => tnRoutes.retryPending().catch((e) => log.error(e)), 5 * 60 * 1000);

app.listen(config.port, () => log.info(`ZIGEME escuchando en el puerto ${config.port}`));
