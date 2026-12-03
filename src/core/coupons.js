import crypto from 'node:crypto';

// Tienda Nube exige códigos únicos y solo alfanuméricos.
const ALFABETO = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // sin 0/O ni 1/I para que no se confundan

export function generarCodigoCupon(prefijo = 'ZGM', largo = 8) {
  const bytes = crypto.randomBytes(largo);
  let s = '';
  for (let i = 0; i < largo; i++) s += ALFABETO[bytes[i] % ALFABETO.length];
  return `${prefijo}${s}`.replace(/[^A-Z0-9]/gi, '');
}
