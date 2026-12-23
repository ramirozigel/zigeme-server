// Envío de emails. Con RESEND_API_KEY configurada usa Resend (https://resend.com).
// Sin proveedor, queda en "modo prueba": el código (o el link) se muestra en pantalla.
// Antes de abrir a clientes reales hay que configurar el proveedor.
import { asuntoResumen, textoResumen, htmlResumen } from './emailResumen.js';
import { logoEmail } from './marca.js';

export function createMailer({ apiKey, from, fetchImpl = fetch }) {
  const testMode = !apiKey;
  async function send(to, subject, text, html, replyTo, headers) {
    const res = await fetchImpl('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from, to: [to], subject, text, html, ...(replyTo ? { reply_to: replyTo } : {}), ...(headers ? { headers } : {}) }),
    });
    if (!res.ok) throw new Error(`No se pudo enviar el email (${res.status})`);
    return {};
  }
  return {
    testMode,
    async sendCode(to, code) {
      if (testMode) return { testCode: code };
      return send(to, `Tu código de ZIGEME: ${code}`,
        `Tu código para verificar tu email en ZIGEME es ${code}. Vence en 15 minutos.\n\nSi no te registraste en ZIGEME, ignorá este mensaje.`,
        codeHtml(code));
    },
    async sendReset(to, link, minutes) {
      if (testMode) return { testLink: link };
      return send(to, 'Elegí una clave nueva para ZIGEME',
        `Pediste cambiar tu clave de ZIGEME. Entrá a este link para elegir una nueva (vence en ${minutes} minutos y sirve una sola vez):\n\n${link}\n\nSi no lo pediste, ignorá este mensaje: tu clave sigue siendo la misma.`,
        resetHtml(link, minutes));
    },
    // Comercios: código para entrar al panel. En modo prueba queda solo en los registros del servidor,
    // porque mostrarlo en pantalla dejaría entrar a cualquiera que sepa el email.
    async sendCompanyCode(to, code, minutes) {
      if (testMode) { console.warn(`[comercio] Código para ${to}: ${code}`); return {}; }
      return send(to, `Tu código para entrar a ZIGEME: ${code}`,
        `Tu código para entrar al panel de tu tienda en ZIGEME es ${code}. Vence en ${minutes} minutos y sirve una sola vez.\n\nNo se lo pases a nadie. Si no lo pediste, ignorá este mensaje.`,
        companyCodeHtml(code, minutes));
    },
    async sendBienvenidaComercio(to, { tienda, link, soporte }) {
      if (testMode) { console.warn(`[comercio] Bienvenida a ${to}`); return {}; }
      const nombre = tienda || 'tu tienda';
      return send(to, 'Ya instalaste ZIGEME: así entrás a tu panel',
        `ZIGEME ya está instalada en ${nombre}.\n\nPara entrar a tu panel:\n1. Abrí ${link}\n2. Elegí "Soy comercio" y poné este email: ${to}\n3. Te mandamos un código de un solo uso. No necesitás clave.\n\nTambién podés entrar desde Mis aplicaciones en Tienda Nube.\n\n¿Dudas? Escribinos a ${soporte}.`,
        bienvenidaHtml(nombre, to, link, soporte), soporte);
    },
    // Panel de administrador: código de entrada y link para crear la clave.
    // En modo prueba NO se muestran en pantalla: quedan solo en los registros del servidor.
    async sendAdminCode(to, code) {
      if (testMode) { console.warn(`[admin] Código de entrada para ${to}: ${code}`); return {}; }
      return send(to, `Código para entrar al panel de ZIGEME: ${code}`,
        `Tu código para entrar al panel de administrador de ZIGEME es ${code}. Vence en 10 minutos.\n\nSi no fuiste vos, alguien sabe tu clave: cambiala desde "Crear o cambiar mi clave".`,
        adminCodeHtml(code));
    },
    // Aviso al email anterior cuando el administrador corrige el email de un socio.
    async sendEmailChanged(to, nuevo) {
      if (testMode) { console.warn(`[admin] Aviso de cambio de email a ${to}`); return {}; }
      const oculto = String(nuevo).replace(/^(.).*(@.*)$/, '$1***$2');
      return send(to, 'Cambiamos el email de tu cuenta ZIGEME',
        `A pedido tuyo, cambiamos el email de tu cuenta ZIGEME a ${oculto}. Desde ahora entrá con ese email o con tu DNI.\n\nSi no lo pediste vos, respondé este mensaje.`,
        shell(`<tr><td style="padding-top:18px;font-size:16px">A pedido tuyo, cambiamos el email de tu cuenta ZIGEME a <b>${escHtml(oculto)}</b>.</td></tr>
<tr><td style="padding-top:12px;font-size:14px;color:#74789a">Desde ahora entrá con ese email o con tu DNI. Si no lo pediste vos, respondé este mensaje.</td></tr>`));
    },
    async sendAdminPasswordLink(to, link, minutes) {
      if (testMode) { console.warn(`[admin] Link de clave para ${to}: ${link}`); return {}; }
      return send(to, 'Creá tu clave del panel de ZIGEME',
        `Pediste crear o cambiar tu clave del panel de administrador de ZIGEME. Entrá a este link (vence en ${minutes} minutos y sirve una sola vez):\n\n${link}\n\nSi no fuiste vos, ignorá este mensaje.`,
        adminLinkHtml(link, minutes));
    },
    // Botón de arrepentimiento: aviso a la casilla de soporte (responder le escribe a la persona)
    // y constancia con el código para la persona. En modo prueba quedan en los registros del servidor.
    async sendArrepentimiento(supportTo, req) {
      const filas = [['Código', req.code], ['Nombre', req.name], ['Email', req.email], ['DNI', req.dni || '–'],
        ['Cupón', req.couponCode || '–'], ['Tienda', req.storeName || '–'], ['Canje encontrado', req.canje || 'No se encontró con esos datos'],
        ['Detalle', req.detail || '–']];
      const text = `Nuevo pedido de arrepentimiento de canje en ZIGEME.\n\n${filas.map(([k, v]) => `${k}: ${v}`).join('\n')}\n\nRespondé este email para escribirle a la persona. Hay que confirmarle la anulación (o el motivo si no corresponde).`;
      if (testMode) { console.warn(`[soporte] ${text}`); return {}; }
      return send(supportTo, `Arrepentimiento ${req.code} · ${req.name}`, text, supportHtml(filas), req.email);
    },
    // Resultado de un arrepentimiento (aprobado o rechazado) y aviso de canje anulado desde el panel.
    async sendArrepentimientoResultado(to, r, supportTo) {
      const text = r.aprobado
        ? `Aprobamos tu pedido ${r.code}: anulamos el cupón ${r.couponCode} de ${r.storeName} y te devolvimos ${r.points} puntos${r.zigeme ? ' ZIGEME' : ` de ${r.storeName}`}. Ya los ves en tu cuenta.`
        : `Revisamos tu pedido ${r.code} y no pudimos anular el canje. Motivo: ${r.motivo}`;
      if (testMode) { console.warn(`[soporte] ${to}: ${text}`); return {}; }
      return send(to, r.aprobado ? `Anulamos tu canje (${r.code})` : `Tu pedido de arrepentimiento (${r.code})`,
        `${text}\n\nConsultas: ${supportTo}.`, noticeHtml(text, supportTo), supportTo);
    },
    async sendCanjeAnulado(to, a, supportTo) {
      const text = `Anulamos el cupón ${a.couponCode} de ${a.storeName} (${a.title}) y te devolvimos ${a.points} puntos${a.zigeme ? ' ZIGEME' : ` de ${a.storeName}`}. Motivo: ${a.motivo}`;
      if (testMode) { console.warn(`[soporte] ${to}: ${text}`); return {}; }
      return send(to, 'Anulamos un canje de ZIGEME', `${text}\n\nConsultas: ${supportTo}.`, noticeHtml(text, supportTo), supportTo);
    },
    // Resumen del día siguiente a una compra (ver core/resumenCompras.js). Lleva baja en un clic (List-Unsubscribe).
    async sendResumenCompra(to, d) {
      if (testMode) { console.warn(`[resumen] ${to}: ${asuntoResumen(d)}`); return {}; }
      return send(to, asuntoResumen(d), textoResumen(d), htmlResumen(d), undefined, {
        'List-Unsubscribe': `<${d.bajaLink}>`,
        'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
      });
    },
    async sendArrepentimientoAck(to, code, supportTo) {
      if (testMode) { console.warn(`[soporte] Constancia ${code} para ${to}`); return {}; }
      return send(to, `Recibimos tu pedido de arrepentimiento (${code})`,
        `Recibimos tu pedido para anular un canje de ZIGEME. Tu código de seguimiento es ${code}.\n\nLo revisamos y te respondemos a este email. Si el cupón no se usó, lo anulamos y te devolvemos los puntos.\n\nPara cualquier consulta escribinos a ${supportTo} indicando el código.`,
        ackHtml(code, supportTo), supportTo);
    },
  };
}

function supportHtml(filas) {
  return shell(`<tr><td style="padding-top:18px;font-size:16px"><b>Nuevo pedido de arrepentimiento de canje</b></td></tr>
<tr><td style="padding-top:12px"><table role="presentation" width="100%" cellpadding="6" cellspacing="0" style="font-size:14px">${filas.map(([k, v]) => `<tr><td style="color:#74789a;vertical-align:top;width:120px">${escHtml(k)}</td><td style="white-space:pre-wrap">${escHtml(v)}</td></tr>`).join('')}</table></td></tr>
<tr><td style="padding-top:14px;font-size:13px;color:#74789a">Respondé este email para escribirle a la persona.</td></tr>`);
}

function noticeHtml(text, supportTo) {
  return shell(`<tr><td style="padding-top:18px;font-size:16px;line-height:1.5">${escHtml(text)}</td></tr>
<tr><td style="padding-top:14px;font-size:14px;color:#74789a">Consultas: ${escHtml(supportTo)}.</td></tr>`);
}

function ackHtml(code, supportTo) {
  return shell(`<tr><td style="padding-top:18px;font-size:16px">Recibimos tu pedido para anular un canje. Tu código de seguimiento es:</td></tr>
<tr><td style="padding:18px 0"><div style="background:#ffcf3f;border-radius:12px;padding:16px;text-align:center;font-size:26px;font-weight:800;letter-spacing:.12em;font-family:'Courier New',monospace">${escHtml(code)}</div></td></tr>
<tr><td style="font-size:14px;color:#74789a">Lo revisamos y te respondemos a este email. Si el cupón no se usó, lo anulamos y te devolvemos los puntos. Consultas: ${escHtml(supportTo)}.</td></tr>`);
}

const escHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Diseño común de los emails de ZIGEME.
function shell(rows) {
  return `<!doctype html><html lang="es"><body style="margin:0;background:#f7f7fb;font-family:Arial,Helvetica,sans-serif;color:#22264b">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f7f7fb;padding:24px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:420px;background:#ffffff;border-radius:16px;padding:28px">
<tr><td>${logoEmail(140)}</td></tr>
${rows}
</table></td></tr></table></body></html>`;
}

function codeHtml(code) {
  const c = String(code).replace(/[^0-9A-Za-z]/g, '');
  return shell(`<tr><td style="padding-top:18px;font-size:16px">Tu código para verificar tu email es:</td></tr>
<tr><td style="padding:18px 0"><div style="background:#ffcf3f;border-radius:12px;padding:16px;text-align:center;font-size:32px;font-weight:800;letter-spacing:.3em;font-family:'Courier New',monospace">${c}</div></td></tr>
<tr><td style="font-size:14px;color:#74789a">Vence en 15 minutos. Si no te registraste en ZIGEME, ignorá este mensaje.</td></tr>`);
}

function resetHtml(link, minutes) {
  const l = escHtml(link);
  return shell(`<tr><td style="padding-top:18px;font-size:16px">Pediste cambiar tu clave. Tocá el botón para elegir una nueva:</td></tr>
<tr><td style="padding:22px 0" align="center"><a href="${l}" style="display:inline-block;background:#ffcf3f;color:#22264b;border-radius:12px;padding:14px 26px;font-size:16px;font-weight:800;text-decoration:none">Elegir clave nueva</a></td></tr>
<tr><td style="font-size:14px;color:#74789a">El link vence en ${Number(minutes)} minutos y sirve una sola vez. Si no lo pediste, ignorá este mensaje: tu clave sigue siendo la misma.</td></tr>
<tr><td style="padding-top:14px;font-size:12px;color:#9a9db5;word-break:break-all">Si el botón no funciona, copiá este link: ${l}</td></tr>`);
}

function companyCodeHtml(code, minutes) {
  const c = String(code).replace(/[^0-9]/g, '');
  return shell(`<tr><td style="padding-top:18px;font-size:16px">Tu código para entrar al <b>panel de tu tienda</b> es:</td></tr>
<tr><td style="padding:18px 0"><div style="background:#ffcf3f;border-radius:12px;padding:16px;text-align:center;font-size:32px;font-weight:800;letter-spacing:.3em;font-family:'Courier New',monospace">${c}</div></td></tr>
<tr><td style="font-size:14px;color:#74789a">Vence en ${Number(minutes)} minutos y sirve una sola vez. No se lo pases a nadie. Si no lo pediste, ignorá este mensaje.</td></tr>`);
}

function bienvenidaHtml(tienda, email, link, soporte) {
  const l = escHtml(link);
  return shell(`<tr><td style="padding-top:18px;font-size:16px;line-height:1.5"><b>ZIGEME ya está instalada en ${escHtml(tienda)}.</b><br>Para entrar a tu panel no necesitás clave:</td></tr>
<tr><td style="padding-top:12px;font-size:15px;line-height:1.7">1. Tocá el botón y elegí <b>Soy comercio</b>.<br>2. Poné este email: <b>${escHtml(email)}</b>.<br>3. Te mandamos un código de un solo uso para entrar.</td></tr>
<tr><td style="padding:22px 0" align="center"><a href="${l}" style="display:inline-block;background:#ffcf3f;color:#22264b;border-radius:12px;padding:14px 26px;font-size:16px;font-weight:800;text-decoration:none">Entrar a mi panel</a></td></tr>
<tr><td style="font-size:14px;color:#74789a;line-height:1.5">También podés entrar desde Mis aplicaciones en Tienda Nube. ¿Dudas? Escribinos a ${escHtml(soporte)}.</td></tr>`);
}

function adminCodeHtml(code) {
  const c = String(code).replace(/[^0-9]/g, '');
  return shell(`<tr><td style="padding-top:18px;font-size:16px">Tu código para entrar al <b>panel de administrador</b> es:</td></tr>
<tr><td style="padding:18px 0"><div style="background:#22264b;color:#ffffff;border-radius:12px;padding:16px;text-align:center;font-size:32px;font-weight:800;letter-spacing:.3em;font-family:'Courier New',monospace">${c}</div></td></tr>
<tr><td style="font-size:14px;color:#74789a">Vence en 10 minutos. Si no fuiste vos, alguien sabe tu clave: cambiala desde "Crear o cambiar mi clave".</td></tr>`);
}

function adminLinkHtml(link, minutes) {
  const l = escHtml(link);
  return shell(`<tr><td style="padding-top:18px;font-size:16px">Pediste crear o cambiar tu clave del <b>panel de administrador</b>:</td></tr>
<tr><td style="padding:22px 0" align="center"><a href="${l}" style="display:inline-block;background:#22264b;color:#ffffff;border-radius:12px;padding:14px 26px;font-size:16px;font-weight:800;text-decoration:none">Elegir mi clave</a></td></tr>
<tr><td style="font-size:14px;color:#74789a">El link vence en ${Number(minutes)} minutos y sirve una sola vez. Si no fuiste vos, ignorá este mensaje.</td></tr>`);
}
