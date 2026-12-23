// Política de privacidad y términos. BORRADOR: revisar con un abogado antes de abrir a clientes reales.
import express from 'express';
import { logoHtml, faviconLinks } from '../core/marca.js';

const page = (title, body) => `<!doctype html><html lang="es"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} · ZIGEME</title>${faviconLinks}
<link href="https://fonts.googleapis.com/css2?family=Rubik:wght@400;500;700&display=swap" rel="stylesheet">
<style>:root{--ink:#22264b;--bg:#fff;--sun:#ffcf3f}@media (prefers-color-scheme:dark){:root{--ink:#f4f3ee;--bg:#12142b}}
body{margin:0;font-family:Rubik,system-ui,sans-serif;color:var(--ink);background:var(--bg);line-height:1.6}
header{background:var(--sun);color:#22264b;padding:16px 20px;font-weight:800;font-size:22px}
main{max-width:760px;margin:0 auto;padding:20px 16px 60px}h1{font-size:1.7rem}h2{font-size:1.15rem;margin-top:1.6em}
.nota{background:#fff4cc;color:#22264b;border-radius:10px;padding:10px 14px;font-size:.9rem}a{color:inherit}</style></head>
<body><header>${logoHtml({ size: 22 })}</header><main><h1>${title}</h1>${body}</main></body></html>`;

const esc = (v) => String(v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export function legalRoutes() {
  const r = express.Router();
  const contacto = () => process.env.SUPPORT_EMAIL || 'soporte@zigeme.com.ar';
  // Responsable de los datos: se completa con variables de entorno (LEGAL_NAME, LEGAL_CUIT, LEGAL_ADDRESS).
  const responsable = () => {
    const { LEGAL_NAME: n, LEGAL_CUIT: c, LEGAL_ADDRESS: d } = process.env;
    if (!n) return '';
    return `<p>Responsable: <b>${esc(n)}</b>${c ? `, CUIT ${esc(c)}` : ''}${d ? `, con domicilio en ${esc(d)}` : ''}.</p>`;
  };

  r.get('/privacidad', (req, res) => res.send(page('Política de privacidad', `
<p class="nota">Versión preliminar del 3 de diciembre de 2026.</p>
<h2>Quién es responsable de tus datos</h2>
<p>ZIGEME es un programa de fidelización que funciona en tiendas online adheridas. Para consultas sobre tus datos escribinos a <a href="mailto:${contacto()}">${contacto()}</a>.</p>${responsable()}
<h2>Qué datos guardamos</h2>
<ul><li>Los que cargás al registrarte: nombre, DNI, email, fecha de nacimiento y clave (guardada cifrada).</li>
<li>Los de tus compras en tiendas adheridas que nos envía cada tienda: email y DNI del comprador, monto, fecha y número de orden.</li>
<li>Tus puntos, canjes y cupones.</li></ul>
<h2>Para qué los usamos</h2>
<ul><li>Asociar tus compras a tu cuenta y calcular tus puntos.</li>
<li>Crear los cupones que canjeás en cada tienda.</li>
<li>Verificar que seas mayor de 18 años y darte beneficios por tu cumpleaños.</li>
<li>Avisarte sobre tu cuenta, por ejemplo con el código para verificar tu email.</li></ul>
<h2>Con quién los compartimos</h2>
<p>Cada tienda adherida ve las compras que hiciste en ella y los puntos y cupones de esa tienda. No vendemos tus datos ni los compartimos con otras tiendas. Usamos proveedores para alojar el servicio y enviar emails, que solo los tratan para prestarnos ese servicio.</p>
<h2>Cuánto tiempo los guardamos</h2>
<p>Mientras tengas tu cuenta. La podés borrar cuando quieras desde la app, en Cuenta → Borrar mi cuenta, o desde <a href="/borrar-cuenta">esta página</a>. En ese momento eliminamos tu nombre, DNI, email, fecha de nacimiento, clave y puntos. Las compras y los canjes quedan sin ningún dato tuyo. Conservamos los pedidos de arrepentimiento que hayas hecho, como constancia, y tu email en la lista de bajas si pediste no recibir los resúmenes. Si una tienda deja de usar ZIGEME o te pide borrar tus datos, eliminamos los datos de compra que recibimos de ella.</p>
<h2>Tus derechos</h2>
<p>Podés pedir acceder, corregir o borrar tus datos escribiendo a <a href="mailto:${contacto()}">${contacto()}</a>. Te respondemos dentro de los plazos de la Ley 25.326 de Protección de Datos Personales. La Agencia de Acceso a la Información Pública, órgano de control de la Ley 25.326, atiende las denuncias y reclamos por incumplimiento de las normas de protección de datos personales.</p>`)));

  r.get('/terminos', (req, res) => res.send(page('Términos y condiciones', `
<p class="nota">Versión preliminar del 3 de diciembre de 2026.</p>
<h2>Qué es ZIGEME</h2>
<p>ZIGEME es un programa de puntos gratuito para clientes de las tiendas adheridas. Para usarlo tenés que ser mayor de 18 años y registrarte con tus datos reales.</p>
<h2>Cómo sumás puntos</h2>
<ul><li>Sumás 1 punto cada $ 1.000 gastados en una tienda adherida, sin contar el envío.</li>
<li>Las compras online suman puntos de la tienda y puntos ZIGEME. Las compras que la tienda carga a mano suman solo puntos de la tienda.</li>
<li>Si una compra se cancela o se devuelve, se descuentan los puntos que generó.</li>
<li>Las compras hechas antes de registrarte con el mismo email o DNI se suman cuando verificás tu email.</li></ul>
<h2>Canjes y cupones</h2>
<ul><li>Cada tienda define sus premios y cuántos puntos cuestan.</li>
<li>Al canjear se descuentan los puntos y se crea un cupón de uso único en la tienda, con fecha de vencimiento.</li>
<li>Los puntos y cupones no se pueden cambiar por dinero ni transferir a otra persona.</li></ul>
<h2>Arrepentimiento de un canje</h2>
<p>Tenés 10 días corridos desde el canje para pedir que lo anulemos, desde el <a href="/arrepentimiento">botón de arrepentimiento</a>, sin entrar a tu cuenta. Te damos un código de seguimiento en el momento y por email. Si el cupón no se usó, lo anulamos y te devolvemos los puntos. Para devolver un producto comprado en una tienda adherida, usá el botón de arrepentimiento de esa tienda.</p>
<h2>Cambios y baja</h2>
<p>Podemos cambiar estas condiciones avisándote antes. Podés borrar tu cuenta cuando quieras desde la app o desde <a href="/borrar-cuenta">esta página</a>. Al borrarla perdés tus puntos. Si una tienda deja ZIGEME, sus puntos y premios dejan de estar disponibles.</p>${responsable()}
<p>¿Tenés una tienda? Mirá los <a href="/terminos-comercios">términos para comercios</a>.</p>`)));

  r.get('/terminos-comercios', (req, res) => res.send(page('Términos para comercios', `
<p class="nota">Versión preliminar del 4 de diciembre de 2026.</p>
<h2>El servicio</h2>
<p>ZIGEME es un programa de fidelización para tiendas de Tiendanube. Al instalar la app, tu tienda suma puntos a tus clientes por cada compra pagada, les permite canjearlos por cupones de uso único que ZIGEME crea en tu tienda y aparece en la red de tiendas adheridas de la app ZIGEME.</p>
<h2>Abono</h2>
<p>El abono mensual se cobra a través de Tiendanube, en la factura de tu tienda, según el precio publicado en la Tienda de Aplicaciones. Para dejar de pagar, desinstalá la app. Si el abono queda impago, tus ventas dejan de sumar puntos y tu tienda deja de aparecer en la app hasta que se regularice. Los puntos que tus clientes ya ganaron se conservan.</p>
<h2>Reglas del programa</h2>
<ul><li>Cada compra pagada suma 1 punto cada $ 1.000, sin contar el envío. La tasa es igual para todas las tiendas.</li>
<li>Vos definís los premios, la tarjeta de sellos y el cupón de bienvenida, y sos responsable de honrar los cupones que se crean en tu tienda.</li>
<li>Las ventas que cargás a mano suman solo puntos de tu tienda.</li></ul>
<h2>Datos de tus clientes</h2>
<p>ZIGEME recibe de Tiendanube el email, el DNI y el monto de las órdenes para calcular los puntos. Los usa solo para prestar el servicio y no los comparte con otras tiendas. Al desinstalar la app, Tiendanube nos avisa y borramos los datos de compradores de tu tienda que no correspondan a socios registrados. Más detalle en la <a href="/privacidad">política de privacidad</a>.</p>
<h2>Baja y cambios</h2>
<p>Podés desinstalar ZIGEME cuando quieras desde tu admin de Tiendanube. Podemos cambiar estos términos avisándote con 30 días de anticipación. Consultas: <a href="mailto:${contacto()}">${contacto()}</a>.</p>${responsable()}`)));

  return r;
}
