import { proxyUrlFromEnv } from './core/proxy.js';

// Configuración leída de variables de entorno. Nada secreto se escribe en el código.
function required(name) {
  const v = process.env[name];
  if (!v) throw new Error(`Falta la variable de entorno ${name} (ver .env.example)`);
  return v;
}

// En Vercel, la dirección de producción del proyecto (ej. zigeme.vercel.app o zigeme.com.ar).
function vercelUrl() {
  const host = process.env.VERCEL_PROJECT_PRODUCTION_URL;
  return host ? `https://${host}` : null;
}

export function loadConfig() {
  return {
    appUrl: (process.env.APP_URL || process.env.RENDER_EXTERNAL_URL || vercelUrl() || required('APP_URL')).replace(/\/$/, ''),
    port: Number(process.env.PORT || 3000),
    // DATABASE_URL la completa sola la base de Neon conectada desde Vercel (o Render).
    databaseUrl: process.env.DATABASE_URL || process.env.POSTGRES_URL || required('DATABASE_URL'),
    sessionSecret: required('SESSION_SECRET'),
    contactEmail: required('CONTACT_EMAIL'),
    // Casilla de soporte: recibe consultas y pedidos de arrepentimiento (reenvío de Cloudflare a Gmail).
    supportEmail: process.env.SUPPORT_EMAIL || 'soporte@zigeme.com.ar',
    email: {
      apiKey: process.env.RESEND_API_KEY || null,
      from: process.env.EMAIL_FROM || 'ZIGEME <onboarding@resend.dev>',
    },
    tiendanube: {
      appId: required('TIENDANUBE_APP_ID'),
      clientSecret: required('TIENDANUBE_CLIENT_SECRET'),
      apiVersion: process.env.TIENDANUBE_API_VERSION || '2025-03',
      // Proxy con IP fija para la API (ej. la URL que da Fixie). Ver src/core/proxy.js.
      proxyUrl: proxyUrlFromEnv(),
    },
  };
}
