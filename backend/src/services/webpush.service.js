// src/services/webpush.service.js
// Notificaciones al celular (iPhone y Android) con el estándar Web Push.
// Sin paquetes externos: VAPID (RFC 8292) + cifrado aes128gcm (RFC 8291) con crypto de Node.
//
// - Cada sistema genera sus propias claves VAPID la primera vez y las guarda en config.
// - Las suscripciones (un celular = una suscripción) van en la tabla push_subs.
// - rol: 'admin' (dueño del comercio) o 'central' (vos, en la Central AxSoft).
const crypto = require('crypto');
const { get, all, run } = require('../db');

const SUBJECT = 'mailto:avisos@comercialos.com';

function initSchema() {
  run(`CREATE TABLE IF NOT EXISTS push_subs (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    endpoint   TEXT NOT NULL UNIQUE,
    p256dh     TEXT NOT NULL,
    auth       TEXT NOT NULL,
    user_id    INTEGER,
    rol        TEXT NOT NULL DEFAULT 'admin',
    equipo     TEXT,
    fallos     INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    ultimo_ok  TEXT
  )`);
}
initSchema();

const b64u = buf => Buffer.from(buf).toString('base64url');
const desdeB64u = s => Buffer.from(String(s || ''), 'base64url');

function _cfg(k) { const r = get('SELECT value FROM config WHERE key=?', [k]); return r ? r.value : null; }
function _setCfg(k, v) { run('INSERT INTO config (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', [k, v]); }

// Claves VAPID de este sistema (se crean solas la primera vez)
function clavesVapid() {
  let pub = _cfg('vapid_public'), priv = _cfg('vapid_private');
  if (!pub || !priv) {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const jPub = publicKey.export({ format: 'jwk' }), jPriv = privateKey.export({ format: 'jwk' });
    pub = b64u(Buffer.concat([Buffer.from([4]), desdeB64u(jPub.x), desdeB64u(jPub.y)]));
    priv = jPriv.d;
    _setCfg('vapid_public', pub); _setCfg('vapid_private', priv);
  }
  return { publicKey: pub, privateKey: priv };
}

function _claveFirmaPrivada() {
  const { publicKey, privateKey } = clavesVapid();
  const p = desdeB64u(publicKey);
  return crypto.createPrivateKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', d: privateKey, x: b64u(p.subarray(1, 33)), y: b64u(p.subarray(33, 65)) } });
}

// Encabezado Authorization (VAPID) para un endpoint
function encabezadoVapid(endpoint, ahoraSeg = Math.floor(Date.now() / 1000)) {
  const aud = new URL(endpoint).origin;
  const h = b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const p = b64u(JSON.stringify({ aud, exp: ahoraSeg + 12 * 3600, sub: SUBJECT }));
  const firma = crypto.sign('sha256', Buffer.from(h + '.' + p), { key: _claveFirmaPrivada(), dsaEncoding: 'ieee-p1363' });
  return `vapid t=${h}.${p}.${b64u(firma)}, k=${clavesVapid().publicKey}`;
}

// Cifra el mensaje para un celular (RFC 8291, aes128gcm, un solo registro)
function cifrar(payload, p256dh, auth, _pruebas = {}) {
  const uaPub = desdeB64u(p256dh), secreto = desdeB64u(auth);
  const ecdh = crypto.createECDH('prime256v1');
  if (_pruebas.privada) ecdh.setPrivateKey(_pruebas.privada); else ecdh.generateKeys();
  const asPub = ecdh.getPublicKey();
  const compartido = ecdh.computeSecret(uaPub);
  const info = Buffer.concat([Buffer.from('WebPush: info\0'), uaPub, asPub]);
  const ikm = Buffer.from(crypto.hkdfSync('sha256', compartido, secreto, info, 32));
  const salt = _pruebas.salt || crypto.randomBytes(16);
  const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const c = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const datos = Buffer.concat([Buffer.from(payload), Buffer.from([2])]);
  const cuerpo = Buffer.concat([c.update(datos), c.final(), c.getAuthTag()]);
  const rs = Buffer.alloc(4); rs.writeUInt32BE(4096);
  return Buffer.concat([salt, rs, Buffer.from([asPub.length]), asPub, cuerpo]);
}

function guardarSuscripcion({ endpoint, keys }, { user_id = null, rol = 'admin', equipo = null } = {}) {
  if (!endpoint || !/^https:\/\//.test(endpoint) || !keys || !keys.p256dh || !keys.auth) throw Object.assign(new Error('Suscripción inválida'), { status: 400 });
  if (desdeB64u(keys.p256dh).length !== 65 || desdeB64u(keys.auth).length < 16) throw Object.assign(new Error('Suscripción inválida'), { status: 400 });
  run(`INSERT INTO push_subs (endpoint, p256dh, auth, user_id, rol, equipo) VALUES (?,?,?,?,?,?)
       ON CONFLICT(endpoint) DO UPDATE SET p256dh=excluded.p256dh, auth=excluded.auth, user_id=excluded.user_id, rol=excluded.rol, equipo=excluded.equipo, fallos=0`,
    [endpoint, keys.p256dh, keys.auth, user_id, rol, equipo ? String(equipo).slice(0, 120) : null]);
}

function quitarSuscripcion(endpoint) { run('DELETE FROM push_subs WHERE endpoint = ?', [String(endpoint || '')]); }
function contar(rol) { const r = get('SELECT COUNT(*) AS n FROM push_subs WHERE rol = ?', [rol]); return r ? r.n : 0; }
function listar(rol) { return all('SELECT id, rol, equipo, created_at, ultimo_ok FROM push_subs WHERE rol = ? ORDER BY id DESC', [rol]); }

// Manda una notificación a todos los celulares de un rol. Devuelve cuántos la recibieron.
async function enviar(rol, { title, body, url = '/', tag = 'axsoft' } = {}) {
  const subs = all('SELECT * FROM push_subs WHERE rol = ?', [rol]);
  const payload = JSON.stringify({ title, body, url, tag });
  let ok = 0;
  for (const s of subs) {
    try {
      const r = await fetch(s.endpoint, {
        method: 'POST',
        headers: { Authorization: encabezadoVapid(s.endpoint), 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', TTL: '86400', Urgency: 'normal' },
        body: cifrar(payload, s.p256dh, s.auth),
        signal: AbortSignal.timeout(10000),
      });
      if (r.status === 404 || r.status === 410) { quitarSuscripcion(s.endpoint); continue; }   // el celular la dio de baja
      if (r.ok) { ok++; run(`UPDATE push_subs SET fallos = 0, ultimo_ok = datetime('now','localtime') WHERE id = ?`, [s.id]); }
      else run('UPDATE push_subs SET fallos = fallos + 1 WHERE id = ?', [s.id]);
    } catch (e) {
      run('UPDATE push_subs SET fallos = fallos + 1 WHERE id = ?', [s.id]);
    }
  }
  run('DELETE FROM push_subs WHERE fallos >= 20');
  return { enviadas: ok, total: subs.length };
}

module.exports = { clavesVapid, encabezadoVapid, cifrar, guardarSuscripcion, quitarSuscripcion, contar, listar, enviar, initSchema };
