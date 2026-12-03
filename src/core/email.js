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
