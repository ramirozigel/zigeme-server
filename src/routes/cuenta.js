// Página mínima de la billetera para probar: registro, login, saldos y canje.
// Usa la API /api. Más adelante la reemplaza la app ZIGEME completa.
import express from 'express';

const html = `<!doctype html><html lang="es"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Mi cuenta · ZIGEME</title>
<link href="https://fonts.googleapis.com/css2?family=Rubik:wght@400;500;700&display=swap" rel="stylesheet">
<style>
:root{--amarillo:#ffcf3f;--marino:#22264b;--gris:#f4f4f6}
*{box-sizing:border-box}body{margin:0;font-family:Rubik,system-ui,sans-serif;color:var(--marino);background:#fff}
header{background:var(--amarillo);padding:16px 20px}header b{font-size:22px;letter-spacing:1px}
main{max-width:520px;margin:0 auto;padding:20px 16px}section{background:var(--gris);border-radius:16px;padding:18px;margin-bottom:16px}
h2{margin:0 0 12px;font-size:18px}label{display:flex;flex-direction:column;font-size:13px;gap:4px;margin-bottom:10px}
input{font:inherit;padding:9px 10px;border:1px solid #cfd0da;border-radius:10px}
button{font:inherit;font-weight:500;background:var(--marino);color:#fff;border:0;border-radius:10px;padding:9px 16px;cursor:pointer}
.saldo{display:flex;justify-content:space-between;padding:8px 0;border-bottom:1px solid #e3e3e8}
.premio{display:flex;justify-content:space-between;align-items:center;gap:8px;padding:8px 0;border-bottom:1px solid #e3e3e8}
.cupon{background:#fff;border:2px dashed var(--marino);border-radius:12px;padding:14px;font-size:20px;font-weight:700;text-align:center;letter-spacing:2px}
.err{color:#b3261e}.oculto{display:none}.check{flex-direction:row;align-items:center}
</style></head><body><header><b>ZIGEME</b></header><main>
<p id="msg" class="err"></p>
<div id="fuera">
<section><h2>Crear cuenta</h2><form id="reg">
<label>Email<input name="email" type="email" required></label>
<label>DNI<input name="dni" inputmode="numeric" required></label>
<label>Fecha de nacimiento<input name="birthDate" type="date" required></label>
<label>Clave (mínimo 8)<input name="password" type="password" minlength="8" required></label>
<label class="check"><input name="acceptsPrivacy" type="checkbox" required> Acepto la política de privacidad</label>
<button>Crear cuenta</button></form></section>
<section><h2>Ya tengo cuenta</h2><form id="login">
<label>Email<input name="email" type="email" required></label>
<label>Clave<input name="password" type="password" required></label>
<button>Entrar</button></form></section>
</div>
<div id="dentro" class="oculto">
<section><h2>Mis puntos</h2><div id="saldos"></div></section>
<section><h2>Premios</h2><div id="premios"></div></section>
<section id="cuponBox" class="oculto"><h2>Tu cupón</h2><div class="cupon" id="cupon"></div>
<p id="cuponInfo"></p></section>
<button id="salir">Salir</button>
</div>
<script>
const $ = (id) => document.getElementById(id);
let token = null; try { token = sessionStorage.getItem('zg_token'); } catch (e) {}
async function api(path, opts = {}) {
  const r = await fetch('/api' + path, { ...opts, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) } });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || 'Error');
  return d;
}
function guardar(t) { token = t; try { sessionStorage.setItem('zg_token', t); } catch (e) {} mostrar(); }
async function mostrar() {
  $('msg').textContent = '';
  if (!token) { $('fuera').classList.remove('oculto'); $('dentro').classList.add('oculto'); return; }
  $('fuera').classList.add('oculto'); $('dentro').classList.remove('oculto');
  try {
    const { saldos } = await api('/me/points');
    $('saldos').innerHTML = saldos.length ? saldos.map((s) => '<div class="saldo"><span>' + (s.store_id === null ? 'Puntos ZIGEME' : esc(s.store_name || 'Tienda')) + '</span><b>' + s.points + ' pts</b></div>').join('') : 'Todavía no tenés puntos.';
    const { premios } = await api('/rewards');
    $('premios').innerHTML = premios.map((p) => '<div class="premio"><span>' + esc(p.title) + ' · ' + esc(p.store_name || 'ZIGEME') + '<br><small>' + p.cost_points + ' pts</small></span><button data-id="' + p.id + '">Canjear</button></div>').join('') || 'No hay premios.';
  } catch (e) { if (/sesi/i.test(e.message)) { token = null; try { sessionStorage.removeItem('zg_token'); } catch (x) {} mostrar(); } else $('msg').textContent = e.message; }
}
function esc(s) { return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function datos(form) { const o = Object.fromEntries(new FormData(form)); if ('acceptsPrivacy' in o) o.acceptsPrivacy = true; return o; }
$('reg').onsubmit = async (e) => { e.preventDefault(); try { const d = await api('/people', { method: 'POST', body: JSON.stringify(datos(e.target)) }); guardar(d.token); } catch (x) { $('msg').textContent = x.message; } };
$('login').onsubmit = async (e) => { e.preventDefault(); try { const d = await api('/sessions', { method: 'POST', body: JSON.stringify(datos(e.target)) }); guardar(d.token); } catch (x) { $('msg').textContent = x.message; } };
$('premios').onclick = async (e) => {
  const id = e.target.dataset.id; if (!id) return;
  e.target.disabled = true;
  try {
    const d = await api('/redemptions', { method: 'POST', body: JSON.stringify({ rewardId: Number(id) }) });
    $('cupon').textContent = d.couponCode; $('cuponBox').classList.remove('oculto');
    $('cuponInfo').textContent = 'Uso único. Vence el ' + new Date(d.endDate + 'T12:00').toLocaleDateString('es-AR') + '.';
    mostrar();
  } catch (x) { $('msg').textContent = x.message; } finally { e.target.disabled = false; }
};
$('salir').onclick = () => { token = null; try { sessionStorage.removeItem('zg_token'); } catch (e) {} mostrar(); };
mostrar();
</script></main></body></html>`;

export function cuentaRoutes() {
  const r = express.Router();
  r.get('/cuenta', (req, res) => res.send(html));
  return r;
}
