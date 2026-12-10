// Logo de ZIGEME ("Z con punto", elegido el 10/12/2026). Los archivos están en web/marca y se sirven en /marca.
// Colores: amarillo #ffcf3f, azul #22264b, coral #e0553a (sobre claro) y #ff7a59 (sobre azul).

// Para los emails se usan imágenes con dirección completa (Gmail y Outlook no muestran SVG).
export const MARCA_URL = 'https://www.zigeme.com.ar/marca';

// La Z con punto suelta, para usar dentro del HTML. oscuro = sobre fondo azul.
export function zSvg(size = 28, { oscuro = false } = {}) {
  const z = oscuro ? '#ffcf3f' : '#22264b', p = oscuro ? '#ff7a59' : '#e0553a';
  return `<svg width="${size}" height="${Math.round(size * 66 / 72)}" viewBox="14 18 72 66" aria-hidden="true" style="display:block;flex:none"><path d="M22 26H72L26 74H58" fill="none" stroke="${z}" stroke-width="15" stroke-linecap="round" stroke-linejoin="round"/><circle cx="76" cy="74" r="9" fill="${p}"/></svg>`;
}

// Logo completo (Z + ZIGEME + punto) en texto Rubik, para encabezados de páginas.
export function logoHtml({ size = 22, oscuro = false } = {}) {
  const txt = oscuro ? '#ffffff' : '#22264b', p = oscuro ? '#ff7a59' : '#e0553a';
  const dot = Math.round(size * 0.25);
  return `<span style="display:inline-flex;align-items:center;gap:${Math.round(size * 0.36)}px;font-family:Rubik,system-ui,sans-serif;font-weight:800;font-size:${size}px;letter-spacing:.02em;line-height:1;color:${txt}">${zSvg(Math.round(size * 0.78), { oscuro })}<span style="display:inline-flex;align-items:baseline">ZIGEME<span style="display:inline-block;width:${dot}px;height:${dot}px;border-radius:50%;background:${p};margin-left:${Math.round(size * 0.09)}px"></span></span></span>`;
}

// Favicon e ícono para el celular, para el <head> de las páginas.
export const faviconLinks = `<link rel="icon" href="/marca/favicon.svg" type="image/svg+xml"><link rel="icon" href="/marca/favicon-32.png" sizes="32x32"><link rel="apple-touch-icon" href="/marca/apple-touch-icon.png">`;

// Favicon embebido, para páginas con reglas de seguridad que no permiten cargar imágenes externas (admin).
export const faviconData = `<link rel="icon" href="data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" rx="22" fill="#ffcf3f"/><path d="M27 29H71L30 71H56" fill="none" stroke="#22264b" stroke-width="14" stroke-linecap="round" stroke-linejoin="round"/><circle cx="73" cy="71" r="8.5" fill="#e0553a"/></svg>')}">`;

// Logo para el encabezado de los emails.
export const logoEmail = (width = 150) =>
  `<img src="${MARCA_URL}/logo-email.png" width="${width}" height="${Math.round(width * 740 / 5406)}" alt="ZIGEME" style="display:block;border:0;outline:none;text-decoration:none;height:auto;font-family:Arial,sans-serif;font-size:22px;font-weight:800;color:#22264b">`;

// Ícono de app chico para los emails (por ejemplo, al lado de un premio ZIGEME).
export const iconoEmail = (size = 34) =>
  `<img src="${MARCA_URL}/icono-64.png" width="${size}" height="${size}" alt="ZIGEME" style="display:block;border:0;border-radius:${Math.round(size * 0.24)}px">`;
