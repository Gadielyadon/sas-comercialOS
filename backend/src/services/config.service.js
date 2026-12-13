const { all, get, run } = require('../db');

function getAll() {
  const rows = all('SELECT key, value FROM config');
  const obj = {};
  rows.forEach(r => { obj[r.key] = r.value; });
  return obj;
}

function getValue(key) {
  const row = get('SELECT value FROM config WHERE key = ?', [key]);
  return row ? row.value : null;
}

function setValue(key, value) {
  run('INSERT INTO config (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', [key, value]);
}

function setMany(obj) {
  const keys = Object.keys(obj);
  for (const key of keys) {
    if (String(key).startsWith('sistema_')) continue;   // solo se cambia desde el panel de AxSoft
    const val = obj[key] !== undefined && obj[key] !== null ? String(obj[key]) : '';
    setValue(key, val);
  }

  // El CUIT de la empresa es un único dato — si se guarda "empresa_cuit" y
  // no vino "afip_cuit" en el mismo pedido, lo espejamos para que AFIP
  // siempre use el mismo CUIT que el resto del sistema (tickets, PDFs, etc.)
  // sin tener que cargarlo dos veces en Ajustes.
  if (obj.empresa_cuit !== undefined && obj.afip_cuit === undefined) {
    setValue('afip_cuit', String(obj.empresa_cuit || ''));
  }
}

// Claves y contraseñas del negocio (Gmail, Mercado Pago, certificados de AFIP).
// Solo las necesita la pantalla de Ajustes (administrador). Cualquier otro uso recibe la
// configuración SIN estas claves.
const CLAVE_SECRETA = /(pass|password|token|secret|_key|key_path|cert_path|_pin$)/i;
function sinSecretos(cfg) {
  const out = {};
  for (const [k, v] of Object.entries(cfg || {})) if (!CLAVE_SECRETA.test(k)) out[k] = v;
  return out;
}

module.exports = {
  sinSecretos, CLAVE_SECRETA, getAll, getValue, setValue, setMany };
