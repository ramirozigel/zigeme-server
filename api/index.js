// Entrada para Vercel: todas las direcciones llegan acá (ver vercel.json) y las atiende Express.
import { createApp } from '../src/app.js';

const { app } = await createApp({ serverless: true });

export default app;
