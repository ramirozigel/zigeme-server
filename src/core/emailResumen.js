// Diseño del email "resumen de compra" (estilo billetera soleada). HTML de tablas para que se vea bien
// en Gmail, Outlook y el Mail del celular. Lo usa createMailer().sendResumenCompra.

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const nf = (n) => Number(n || 0).toLocaleString('es-AR');
const pts = (n) => `${nf(n)} ${Number(n) === 1 ? 'punto' : 'puntos'}`;

const SOL = '#ffcf3f', SOL_SUAVE = '#fff4cc', TINTA = '#22264b', GRIS = '#74789a', LINEA = '#e6e8f1', FONDO = '#f7f7fb';
const FUENTE = "'Rubik','Segoe UI',Arial,Helvetica,sans-serif";

// Texto blanco o tinta según qué tan claro es el color de la tienda.
function tintaSobre(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.45 ? TINTA : '#ffffff';
}

export function asuntoResumen(d) {
  const total = d.sumados.marca + d.sumados.zigeme;
  if (!d.registrado) return `Tenés ${pts(d.saldos.marca + d.saldos.zigeme)} esperándote en ZIGEME`;
  return `Sumaste ${pts(total)} en ${d.tienda.nombre}${d.canjeables.length ? ' y ya podés canjear' : ''}`;
}

export function textoResumen(d) {
  const l = [];
  l.push(d.nombre ? `¡Hola ${d.nombre}!` : '¡Hola!');
  l.push(`Gracias por tu compra en ${d.tienda.nombre}. Sumaste ${pts(d.sumados.marca)} de ${d.tienda.nombre}${d.sumados.zigeme ? ` y ${pts(d.sumados.zigeme)} ZIGEME` : ''}.`);
  l.push('');
  l.push(`${d.registrado ? 'Tenés' : 'Tenés guardados'}: ${pts(d.saldos.marca)} de ${d.tienda.nombre} y ${pts(d.saldos.zigeme)} ZIGEME.`);
  if (d.canjeables.length) {
    l.push('', 'Ya podés canjear:');
    for (const w of d.canjeables) l.push(`- ${w.titulo} (${pts(w.puntos)}${w.zigeme ? ' ZIGEME' : ''})`);
  }
  if (d.proximo) l.push('', `Te faltan ${pts(d.proximo.falta)} para: ${d.proximo.titulo}.`);
  l.push('');
  if (d.registrado) l.push(`Canjeá tus puntos en ${d.appLink}`);
  else l.push(`Todavía no tenés cuenta en ZIGEME. Creala gratis con este email (o tu DNI) y los puntos se acreditan solos: ${d.appLink}`);
  l.push('', `Recibís este email porque compraste en ${d.tienda.nombre}, tienda adherida a ZIGEME.`, `Dejar de recibirlos: ${d.bajaLink}`);
  return l.join('\n');
}

export function htmlResumen(d) {
  const color = d.tienda.color, sobre = tintaSobre(color);
  const preheader = d.registrado
    ? `Ya tenés ${pts(d.saldos.marca)} de ${d.tienda.nombre} y ${pts(d.saldos.zigeme)} ZIGEME.`
    : `Creá tu cuenta gratis y cobralos: se acreditan solos.`;
  const saludo = d.nombre ? `¡Hola ${esc(d.nombre)}!` : '¡Hola!';

  // Gmail descarta "background" en divs y spans: los fondos van en celdas con bgcolor + background-color.
  const fondo = (c) => `bgcolor="${c}" style="background-color:${c};`;
  const pastilla = (txt, bg, fg, pad = '5px 11px', size = 13) => `<td ${fondo(bg)}color:${fg};border-radius:99px;padding:${pad};font-size:${size}px;font-weight:700;white-space:nowrap">${txt}</td>`;
  const circulo = (txt, bg, fg, tam, size) => `<table role="presentation" cellpadding="0" cellspacing="0"><tr><td width="${tam}" height="${tam}" align="center" valign="middle" ${fondo(bg)}width:${tam}px;height:${tam}px;border-radius:50%;color:${fg};font-size:${size}px;font-weight:800;line-height:${tam}px;text-align:center">${txt}</td></tr></table>`;

  const hero = `<tr><td style="padding:18px 0 0">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" ${fondo(SOL)}border-radius:22px">
    <tr><td style="padding:24px 24px 22px">
      <div style="font-size:15px;color:${TINTA}">${saludo} Gracias por tu compra en <b>${esc(d.tienda.nombre)}</b>.</div>
      <div style="padding-top:14px;font-size:13px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:#5a5c78">${d.registrado ? 'Sumaste' : 'Ganaste'}</div>
      <div style="font-size:46px;line-height:1.05;font-weight:800;color:${TINTA};letter-spacing:-.02em">+${nf(d.sumados.marca + d.sumados.zigeme)} <span style="font-size:20px;font-weight:700">puntos</span></div>
      <table role="presentation" cellpadding="0" cellspacing="0" style="margin-top:10px"><tr>${pastilla(`+${nf(d.sumados.marca)} ${esc(d.tienda.nombre)}`, '#ffffff', TINTA)}${d.sumados.zigeme ? `<td width="6" style="font-size:0">&nbsp;</td>${pastilla(`+${nf(d.sumados.zigeme)} ZIGEME`, TINTA, SOL)}` : ''}</tr></table>
    </td></tr>
  </table></td></tr>`;

  const tarjeta = (titulo, valor, bg, fg, sub, lado) => `<td width="50%" valign="top" style="padding-${lado}:5px">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" ${fondo(bg)}border-radius:18px"><tr><td ${fondo(bg)}border-radius:18px;padding:16px 16px 18px;color:${fg}">
      <div style="font-size:12px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:${fg};white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${titulo}</div>
      <div style="padding-top:10px;font-size:32px;line-height:1;font-weight:800;color:${fg}">${nf(valor)}</div>
      <div style="padding-top:4px;font-size:13px;color:${fg}">${sub}</div>
    </td></tr></table></td>`;

  const saldos = `<tr><td style="padding:26px 0 10px;font-size:19px;font-weight:800;color:${TINTA}">${d.registrado ? `Tenés ${pts(d.saldos.marca + d.saldos.zigeme)} esperándote` : `Tenés ${pts(d.saldos.marca + d.saldos.zigeme)} guardados para vos`}</td></tr>
  <tr><td><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
    ${tarjeta(esc(d.tienda.nombre), d.saldos.marca, color, sobre, 'puntos de la marca', 'right')}
    ${tarjeta('ZIGEME', d.saldos.zigeme, TINTA, SOL, 'puntos en toda la red', 'left')}
  </tr></table></td></tr>`;

  const filaPremio = (w) => `<tr><td style="padding:10px 0;border-top:1px solid ${LINEA}">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
      <td width="44" valign="middle">${circulo(w.zigeme ? 'Z' : '★', w.zigeme ? TINTA : SOL, w.zigeme ? SOL : TINTA, 34, 15)}</td>
      <td valign="middle" style="font-size:15px;color:${TINTA};font-weight:600">${esc(w.titulo)}<div style="font-size:12px;color:${GRIS};font-weight:400">${w.zigeme ? 'Premio ZIGEME' : `Premio de ${esc(d.tienda.nombre)}`}</div></td>
      <td valign="middle" align="right" style="font-size:14px;font-weight:800;color:${TINTA};white-space:nowrap">${nf(w.puntos)} pts</td>
    </tr></table></td></tr>`;

  const canjes = d.canjeables.length ? `<tr><td style="padding:26px 0 4px">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" ${fondo('#ffffff')}border:1px solid ${LINEA};border-radius:18px"><tr><td style="padding:16px 18px 6px">
      <div style="font-size:17px;font-weight:800;color:${TINTA};padding-bottom:6px">${d.registrado ? 'Ya podés canjear' : 'Con tus puntos ya te alcanza para'}</div>
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0">${d.canjeables.map(filaPremio).join('')}</table>
    </td></tr></table></td></tr>` : '';

  let proximo = '';
  if (d.proximo) {
    const saldo = d.proximo.zigeme ? d.saldos.zigeme : d.saldos.marca;
    const pct = Math.max(4, Math.min(96, Math.round((saldo / d.proximo.puntos) * 100)));
    proximo = `<tr><td style="padding:16px 0 0">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" ${fondo(SOL_SUAVE)}border-radius:18px"><tr><td ${fondo(SOL_SUAVE)}border-radius:18px;padding:16px 18px">
      <div style="font-size:14px;color:${TINTA}">${d.canjeables.length ? 'Y el próximo:' : 'Te falta poco para'} <b>${esc(d.proximo.titulo)}</b></div>
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" ${fondo('#ffffff')}margin-top:10px;border-radius:99px"><tr>
        <td width="${pct}%" height="10" ${fondo(SOL)}height:10px;border-radius:99px;font-size:0;line-height:0">&nbsp;</td><td height="10" ${fondo('#ffffff')}border-radius:99px;font-size:0;line-height:0">&nbsp;</td>
      </tr></table>
      <div style="padding-top:8px;font-size:13px;color:${GRIS}">Te faltan <b style="color:${TINTA}">${pts(d.proximo.falta)}${d.proximo.zigeme ? ' ZIGEME' : ''}</b> · ${nf(saldo)} de ${nf(d.proximo.puntos)}</div>
    </td></tr></table></td></tr>`;
  }

  const invitacion = d.registrado ? '' : `<tr><td style="padding:26px 0 0">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" ${fondo(TINTA)}border-radius:18px"><tr><td ${fondo(TINTA)}border-radius:18px;padding:20px 20px 18px;color:#ffffff">
      <div style="font-size:18px;font-weight:800;color:#ffffff">Todavía no tenés cuenta en ZIGEME</div>
      <div style="padding-top:6px;font-size:14px;color:#d8daea">Tus puntos están guardados a tu nombre. Para usarlos, creá tu cuenta gratis:</div>
      ${[['1', 'Registrate con <b>este email</b> o tu DNI'], ['2', 'Confirmá el código que te mandamos'], ['3', 'Tus puntos aparecen solos y ya podés canjear']].map(([n, t]) => `
      <table role="presentation" cellpadding="0" cellspacing="0" style="margin-top:10px"><tr>
        <td width="32" valign="top">${circulo(n, SOL, TINTA, 22, 12)}</td>
        <td style="font-size:14px;color:#ffffff;line-height:22px;padding-left:6px">${t}</td></tr></table>`).join('')}
    </td></tr></table></td></tr>`;

  const boton = `<tr><td align="center" style="padding:26px 0 6px">
    <table role="presentation" cellpadding="0" cellspacing="0"><tr><td align="center" ${fondo(d.registrado ? TINTA : SOL)}border-radius:99px">
      <a href="${esc(d.appLink)}" style="display:inline-block;color:${d.registrado ? '#ffffff' : TINTA};border-radius:99px;padding:15px 30px;font-size:16px;font-weight:800;text-decoration:none">${d.registrado ? 'Canjear mis puntos' : 'Crear mi cuenta y cobrar mis puntos'}</a>
    </td></tr></table>
  </td></tr>
  ${d.tienda.url ? `<tr><td align="center" style="padding:6px 0 0;font-size:14px"><a href="${esc(d.tienda.url)}" style="color:${GRIS};text-decoration:underline">Volver a ${esc(d.tienda.nombre)}</a></td></tr>` : ''}`;

  return `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light only"><meta name="supported-color-schemes" content="light">
<title>${esc(asuntoResumen(d))}</title></head>
<body bgcolor="${FONDO}" style="margin:0;padding:0;background-color:${FONDO};font-family:${FUENTE};color:${TINTA};-webkit-text-size-adjust:100%">
<div style="display:none;max-height:0;overflow:hidden;mso-hide:all">${esc(preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" ${fondo(FONDO)}"><tr><td align="center" ${fondo(FONDO)}padding:24px 12px 32px">
<table role="presentation" align="center" width="480" cellpadding="0" cellspacing="0" style="width:100%;max-width:480px;margin:0 auto">
  <tr><td>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
      <td valign="middle"><table role="presentation" cellpadding="0" cellspacing="0"><tr>
        <td valign="middle">${circulo('Z', SOL, TINTA, 30, 14)}</td>
        <td valign="middle" style="padding-left:8px;font-size:22px;font-weight:800;letter-spacing:.02em;color:${TINTA}">ZIGEME</td></tr></table></td>
      <td valign="middle" align="right"><table role="presentation" cellpadding="0" cellspacing="0" align="right"><tr>${pastilla(esc(d.tienda.nombre), color, sobre, '5px 12px', 12)}</tr></table></td>
    </tr></table>
  </td></tr>
  <tr><td ${fondo('#ffffff')}border-radius:26px;padding:6px 20px 24px">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
      ${hero}
      ${saldos}
      ${canjes}
      ${proximo}
      ${invitacion}
      ${boton}
    </table>
  </td></tr>
  <tr><td style="padding:20px 12px 0;font-size:12px;line-height:1.6;color:${GRIS};text-align:center">
    Recibís este email porque compraste en ${esc(d.tienda.nombre)}, tienda adherida a ZIGEME.<br>
    1 punto cada $1.000 de compra, sin contar el envío.<br>
    <a href="${esc(d.bajaLink)}" style="color:${GRIS};text-decoration:underline">Dejar de recibir estos emails</a>
  </td></tr>
</table></td></tr></table></body></html>`;
}
