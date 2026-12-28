// Notificaciones al celular: el cifrado (RFC 8291) y la firma VAPID (RFC 8292) tienen que ser
// exactamente los del estándar, o Apple/Google las rechazan. Acá hacemos de "celular": desciframos
// lo que manda el servidor y verificamos la firma con la clave pública.
const test   = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const http   = require('http');
const { iniciarServidor } = require('./helpers');

let api, cerrar, push;
test.before(async () => {
  ({ api, cerrar } = await iniciarServidor());
  process.env.DB_PATH = api.db.name;          // la misma base temporal que el servidor de prueba
  push = require('../src/services/webpush.service');
});
test.after(async () => { await cerrar(); setTimeout(() => process.exit(0), 200).unref(); });

function celular() {
  const ecdh = crypto.createECDH('prime256v1'); ecdh.generateKeys();
  const auth = crypto.randomBytes(16);
  return { ecdh, auth, keys: { p256dh: ecdh.getPublicKey().toString('base64url'), auth: auth.toString('base64url') } };
}
function descifrar(cuerpo, cel) {
  const salt = cuerpo.subarray(0, 16), rs = cuerpo.readUInt32BE(16), idlen = cuerpo[20];
  const asPub = cuerpo.subarray(21, 21 + idlen), datos = cuerpo.subarray(21 + idlen);
  assert.equal(rs, 4096); assert.equal(idlen, 65);
  const compartido = cel.ecdh.computeSecret(asPub);
  const info = Buffer.concat([Buffer.from('WebPush: info\0'), cel.ecdh.getPublicKey(), asPub]);
  const ikm = Buffer.from(crypto.hkdfSync('sha256', compartido, cel.auth, info, 32));
  const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const d = crypto.createDecipheriv('aes-128-gcm', cek, nonce);
  d.setAuthTag(datos.subarray(datos.length - 16));
  const plano = Buffer.concat([d.update(datos.subarray(0, datos.length - 16)), d.final()]);
  assert.equal(plano[plano.length - 1], 2, 'delimitador de último registro');
  return plano.subarray(0, plano.length - 1).toString('utf8');
}

test('vector oficial del RFC 8291 (apéndice A)', () => {
  const b = s => Buffer.from(s, 'base64url');
  const out = push.cifrar('When I grow up, I want to be a watermelon',
    'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
    'BTBZMqHH6r4Tts7J_aSIgg',
    { privada: b('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw'), salt: b('DGv6ra1nlYgDCS1FRnbzlw') });
  assert.equal(out.toString('base64url'),
    'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN');
});

test('cifrado de ida y vuelta + firma VAPID válida', () => {
  const cel = celular();
  const msg = JSON.stringify({ title: 'Hoy vence tu abono AxSoft', body: '$25.000,07 al alias axsoft.cobros.mp ñ ✓' });
  assert.equal(descifrar(push.cifrar(msg, cel.keys.p256dh, cel.keys.auth), cel), msg);

  const hdr = push.encabezadoVapid('https://web.push.apple.com/QGuQyavXutnMH...');
  const m = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/.exec(hdr);
  assert.ok(m, hdr);
  const pub = Buffer.from(m[4], 'base64url');
  assert.equal(pub.length, 65);
  const clave = crypto.createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: pub.subarray(1, 33).toString('base64url'), y: pub.subarray(33).toString('base64url') } });
  assert.ok(crypto.verify('sha256', Buffer.from(m[1] + '.' + m[2]), { key: clave, dsaEncoding: 'ieee-p1363' }, Buffer.from(m[3], 'base64url')));
  const p = JSON.parse(Buffer.from(m[2], 'base64url'));
  assert.equal(p.aud, 'https://web.push.apple.com');
  assert.match(p.sub, /^mailto:/);
  assert.ok(p.exp > Date.now() / 1000 && p.exp <= Date.now() / 1000 + 24 * 3600);
});

test('envío real a un "servidor de notificaciones" de prueba; las bajas (410) se borran solas', async () => {
  const cel = celular();
  let recibido = null, responder = 201;
  const srv = http.createServer((req, res) => {
    const partes = []; req.on('data', d => partes.push(d));
    req.on('end', () => { recibido = { headers: req.headers, body: Buffer.concat(partes) }; res.writeHead(responder); res.end(); });
  });
  await new Promise(r => srv.listen(0, r));
  const ep = `http://127.0.0.1:${srv.address().port}/push/abc`;
  // https obligatorio en producción; para la prueba lo metemos directo en la tabla
  api.db.prepare(`INSERT INTO push_subs (endpoint, p256dh, auth, rol) VALUES (?,?,?,'admin')`).run(ep, cel.keys.p256dh, cel.keys.auth);
  const r = await push.enviar('admin', { title: 'Prueba', body: 'Hola', url: '/mi-plan' });
  assert.equal(r.enviadas, 1);
  assert.equal(recibido.headers['content-encoding'], 'aes128gcm');
  assert.match(recibido.headers.authorization, /^vapid t=/);
  assert.ok(Number(recibido.headers.ttl) > 0);
  assert.deepEqual(JSON.parse(descifrar(recibido.body, cel)), { title: 'Prueba', body: 'Hola', url: '/mi-plan', tag: 'axsoft' });
  responder = 410;
  await push.enviar('admin', { title: 'x', body: 'y' });
  assert.equal(push.contar('admin'), 0, 'la suscripción dada de baja se borró');
  srv.close();
});

test('suscribirse exige ser administrador y una suscripción válida', async () => {
  const cel = celular();
  const sub = { endpoint: 'https://fcm.googleapis.com/fcm/send/abc123', keys: cel.keys };
  const r = await api.post('/api/push/suscribir', { subscription: sub });
  assert.equal(r.status, 200);
  assert.equal(push.contar('admin'), 1);
  assert.equal((await api.post('/api/push/suscribir', { subscription: { endpoint: 'http://malo', keys: cel.keys } })).status, 400);
  assert.equal((await api.post('/api/push/suscribir', { subscription: sub, rol: 'central' })).status, 403, 'central solo con clave maestra');
  const k = await api.json('/api/push/clave');
  assert.equal(Buffer.from(k.publicKey, 'base64url').length, 65);
  const cfg = await api.json('/api/config');
  assert.ok(!Object.keys(cfg).some(x => /^vapid_|^cobro_/.test(x)), 'las claves internas no salen por /api/config');
});
