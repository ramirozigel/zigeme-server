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
        }),
      });
      if (!res.ok) throw new Error(`No se pudo enviar el email (${res.status})`);
      return {};
    },
  };
}
