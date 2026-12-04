// Tareas que siguen después de responder (procesar un webhook, mandar un email).
// En Render el proceso queda vivo y alcanza con no esperarlas. En Vercel la función se
// congela al responder, así que se le avisa con waitUntil que todavía hay trabajo pendiente.
let waitUntil = null;
if (process.env.VERCEL) ({ waitUntil } = await import('@vercel/functions'));

export function enSegundoPlano(promise, log = console, mensaje = 'Error en tarea de fondo') {
  const p = Promise.resolve(promise).catch((e) => log.error(mensaje, e?.message || e));
  if (waitUntil) waitUntil(p);
  return p;
}
