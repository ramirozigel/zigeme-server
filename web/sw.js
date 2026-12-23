// Muestra las notificaciones de ZIGEME y abre la marca al tocarlas. No guarda nada sin conexión.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data.json() } catch { /* aviso sin datos */ }
  e.waitUntil(self.registration.showNotification(d.title || 'ZIGEME', {
    body: d.body || 'Tenés novedades en tus marcas.', icon: d.icon || '/marca/icono-192.png',
    badge: '/marca/aviso-96.png', tag: d.tag, data: { url: d.url || '/app' }, lang: 'es' }));
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = new URL(e.notification.data?.url || '/app', self.location.origin);
  if (url.origin !== self.location.origin) return;
  e.waitUntil((async () => {
    const abiertas = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const app = abiertas.find((c) => new URL(c.url).pathname === '/app');
    if (app) { app.postMessage({ abrir: url.hash }); return app.focus() }
    return self.clients.openWindow(url.href);
  })());
});
