// Configuración leída de variables de entorno. Nada secreto se escribe en el código.
function required(name) {
  const v = process.env[name];
  if (!v) throw new Error(`Falta la variable de entorno ${name} (ver .env.example)`);
  return v;
}

export function loadConfig() {
  return {
    appUrl: (process.env.APP_URL || process.env.RENDER_EXTERNAL_URL || required('APP_URL')).replace(/\/$/, ''),
    port: Number(process.env.PORT || 3000),
    databaseUrl: required('DATABASE_URL'),
    sessionSecret: required('SESSION_SECRET'),
    contactEmail: required('CONTACT_EMAIL'),
    email: {
      apiKey: process.env.RESEND_API_KEY || null,
      from: process.env.EMAIL_FROM || 'ZIGEME <onboarding@resend.dev>',
    },
    tiendanube: {
      appId: required('TIENDANUBE_APP_ID'),
      clientSecret: required('TIENDANUBE_CLIENT_SECRET'),
      apiVersion: process.env.TIENDANUBE_API_VERSION || '2025-03',
    },
  };
}
