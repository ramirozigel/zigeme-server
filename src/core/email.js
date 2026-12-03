// Envío de emails. Con RESEND_API_KEY configurada usa Resend (https://resend.com).
// Sin proveedor, queda en "modo prueba": el código se muestra en pantalla.
// Antes de abrir a clientes reales hay que configurar el proveedor.
export function createMailer({ apiKey, from, fetchImpl = fetch }) {
  const testMode = !apiKey;
  return {
    testMode,
    async sendCode(to, code) {
      if (testMode) return { testCode: code };
      const res = await fetchImpl('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          from, to: [to],
          subject: `Tu código de ZIGEME: ${code}`,
          text: `Tu código para verificar tu email en ZIGEME es ${code}. Vence en 15 minutos.\n\nSi no te registraste en ZIGEME, ignorá este mensaje.`,
          html: codeHtml(code),
        }),
      });
      if (!res.ok) throw new Error(`No se pudo enviar el email (${res.status})`);
      return {};
    },
  };
}

function codeHtml(code) {
  const c = String(code).replace(/[^0-9A-Za-z]/g, '');
  return `<!doctype html><html lang="es"><body style="margin:0;background:#f7f7fb;font-family:Arial,Helvetica,sans-serif;color:#22264b">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f7f7fb;padding:24px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:420px;background:#ffffff;border-radius:16px;padding:28px">
<tr><td style="font-size:22px;font-weight:800;letter-spacing:.04em">ZIGEME</td></tr>
<tr><td style="padding-top:18px;font-size:16px">Tu código para verificar tu email es:</td></tr>
<tr><td style="padding:18px 0"><div style="background:#ffcf3f;border-radius:12px;padding:16px;text-align:center;font-size:32px;font-weight:800;letter-spacing:.3em;font-family:'Courier New',monospace">${c}</div></td></tr>
<tr><td style="font-size:14px;color:#74789a">Vence en 15 minutos. Si no te registraste en ZIGEME, ignorá este mensaje.</td></tr>
</table></td></tr></table></body></html>`;
}
