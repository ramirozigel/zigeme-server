// Salida por IP fija. Tienda Nube exige registrar las IPs desde donde llamamos a su API
// (Portal de Partners → Configuración → IPs permitidas). Vercel no tiene IPs de salida fijas,
// así que las llamadas a Tienda Nube pasan por un proxy con IP fija (Fixie, QuotaGuard u otro).
// Sin la variable de entorno, todo sale directo como siempre (útil en tu compu y en las pruebas).
import { ProxyAgent, fetch as undiciFetch } from 'undici';

export function proxyUrlFromEnv(env = process.env) {
  return env.TIENDANUBE_PROXY_URL || env.FIXIE_URL || env.QUOTAGUARDSTATIC_URL || null;
}

// Devuelve un fetch que sale por el proxy, o el fetch normal si no hay proxy configurado.
export function createProxiedFetch(proxyUrl) {
  if (!proxyUrl) return fetch;
  const dispatcher = new ProxyAgent(proxyUrl);
  return (url, opts = {}) => undiciFetch(url, { ...opts, dispatcher });
}

// Descripción segura para mostrar (sin usuario ni clave).
export function describeProxy(proxyUrl) {
  if (!proxyUrl) return null;
  try { return new URL(proxyUrl).host; } catch { return 'configurado'; }
}
