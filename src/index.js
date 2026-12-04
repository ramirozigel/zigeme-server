// Servidor siempre prendido (Render o tu compu). En Vercel se usa api/index.js.
import { createApp } from './app.js';

const { app, config, log, tnRoutes } = await createApp();

setInterval(() => tnRoutes.retryPending().catch((e) => log.error(e)), 5 * 60 * 1000);

app.listen(config.port, () => log.info(`ZIGEME escuchando en el puerto ${config.port}`));
