// Servidor siempre prendido (Render o tu compu). En Vercel se usa api/index.js.
import { createApp } from './app.js';

const { app, config, log, tnRoutes, resumenes } = await createApp();

setInterval(() => tnRoutes.retryPending().catch((e) => log.error(e)), 5 * 60 * 1000);

// Resúmenes de compra: una vez por hora se fija si ya son las 10 de Argentina (manda una sola vez por compra).
setInterval(() => {
  const hora = Number(new Date().toLocaleString('en-US', { timeZone: 'America/Argentina/Buenos_Aires', hour: 'numeric', hour12: false }));
  if (hora === 10) resumenes().catch((e) => log.error(e));
}, 60 * 60 * 1000);

app.listen(config.port, () => log.info(`ZIGEME escuchando en el puerto ${config.port}`));
