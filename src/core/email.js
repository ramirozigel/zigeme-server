// Envío de emails. Con RESEND_API_KEY configurada usa Resend (https://resend.com).
// Sin proveedor, queda en "modo prueba": el código (o el link) se muestra en pantalla.
// Antes de abrir a clientes reales hay que configurar el proveedor.
export function createMailer({ apiKey, from, fetchImpl = fetch }) {
  const testMode = !apiKey;
  async function send(to, subject, text, html) {
    const res = await fetchImpl('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from, to: [to], subject, text, html }),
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
  };
}

const escHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Diseño común de los emails de ZIGEME.
function shell(rows) {
  return `<!doctype html><html lang="es"><body style="margin:0;background:#f7f7fb;font-family:Arial,Helvetica,sans-serif;color:#22264b">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f7f7fb;padding:24px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:420px;background:#ffffff;border-radius:16px;padding:28px">
<tr><td style="font-size:22px;font-weight:800;letter-spacing:.04em">ZIGEME</td></tr>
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
