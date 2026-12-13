// Seguridad del ingreso: límite de intentos, claves ocultas a empleados, primer ingreso,
// usuarios editables, último administrador y cierre de sesiones.
const test   = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcrypt');
const { iniciarServidor } = require('./helpers');

let api, cerrar;
test.before(async () => {
  ({ api, cerrar } = await iniciarServidor());
  const h = bcrypt.hashSync('empleado123', 4);
  api.db.prepare(`INSERT INTO users (username, password, nombre, role, permisos, pin) VALUES ('cajera', ?, 'Cajera', 'empleado', '["ventas"]', '1234')`).run(h);
  api.db.prepare(`INSERT INTO users (username, password, nombre, role) VALUES ('fabrica', ?, 'De fábrica', 'admin')`).run(bcrypt.hashSync('admin123', 4));
  api.db.prepare(`INSERT INTO config (key, value) VALUES ('mp_access_token','APP-SECRETO'),('email_app_pass','gmail-secreto')
                  ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run();
});
test.after(async () => { await cerrar(); });

// Inicia sesión "a mano" (formulario), devuelve status, destino y cookie
async function login(username, password) {
  const r = await fetch(api.base + '/login', {
    method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ username, password }).toString(),
  });
  return { status: r.status, destino: r.headers.get('location'), cookie: (r.headers.get('set-cookie') || '').split(';')[0], html: r.status === 200 || r.status === 429 ? await r.text() : '' };
}
const con = (cookie, url, opts = {}) => fetch(api.base + url, { redirect: 'manual', ...opts, headers: { Cookie: cookie, ...(url.startsWith('/api/') ? { Accept: 'application/json' } : {}), ...(opts.headers || {}) } });

test('un empleado no ve las claves del negocio; el admin sí', async () => {
  const c = (await login('cajera', 'empleado123')).cookie;
  const cfg = await (await con(c, '/api/config')).json();
  assert.equal(cfg.mp_access_token, undefined);
  assert.equal(cfg.email_app_pass, undefined);
  assert.ok('empresa_nombre' in cfg || Object.keys(cfg).length > 0, 'el resto de la configuración sigue llegando');
  const adm = await api.json('/api/config');
  assert.equal(adm.mp_access_token, 'APP-SECRETO');
});

test('5 contraseñas mal bloquean ese usuario 15 minutos (aunque después pongan la buena)', async () => {
  for (let i = 0; i < 4; i++) assert.match((await login('cajera', 'mal' + i)).html, /incorrectos/);
  const quinto = await login('cajera', 'mal-5');
  assert.equal(quinto.status, 429);
  assert.match(quinto.html, /Demasiados intentos/);
  const buena = await login('cajera', 'empleado123');
  assert.equal(buena.status, 429, 'durante el bloqueo ni la correcta entra');
});

test('5 PIN incorrectos frenan el cambio de vendedor', async () => {
  const id = api.db.prepare(`SELECT id FROM users WHERE username='cajera'`).get().id;
  const estados = [];
  for (let i = 0; i < 6; i++) estados.push((await api.post('/api/vendedor-activo', { user_id: id, pin: String(9000 + i) })).status);
  assert.deepEqual(estados, [401, 401, 401, 401, 401, 429]);
  assert.equal((await api.post('/api/vendedor-activo', { user_id: id, pin: '1234' })).status, 429);
});

test('con la contraseña de fábrica hay que elegir usuario propio antes de usar el sistema', async () => {
  const r = await login('fabrica', 'admin123');
  assert.equal(r.destino, '/primer-ingreso');
  assert.equal((await con(r.cookie, '/dashboard')).headers.get('location'), '/primer-ingreso');
  assert.equal((await con(r.cookie, '/api/products')).status, 403);
  const f = (body) => fetch(api.base + '/primer-ingreso', { method: 'POST', redirect: 'manual',
    headers: { Cookie: r.cookie, 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body).toString() });
  assert.match(await (await f({ nombre: 'Dueño', username: 'admin', password: 'Negocio2026', password2: 'Negocio2026' })).text(), /que no sea/);
  assert.match(await (await f({ nombre: 'Dueño', username: 'dueno', password: 'corta', password2: 'corta' })).text(), /al menos 8/);
  const ok = await f({ nombre: 'Dueño', username: 'Dueno', password: 'Negocio2026', password2: 'Negocio2026' });
  assert.equal(ok.headers.get('location'), '/dashboard');
  assert.equal((await con(r.cookie, '/dashboard')).status, 200);
  assert.match((await login('fabrica', 'admin123')).html, /incorrectos/);
  assert.equal((await login('dueno', 'Negocio2026')).destino, '/dashboard');
});

test('usuarios: nombre editable, mínimo 8 y nunca quedarse sin administrador', async () => {
  assert.equal((await api.post('/api/users', { username: 'corto', password: '1234', role: 'empleado' })).status, 400);
  assert.equal((await api.post('/api/users', { username: 'con espacio', password: 'Valida2026', role: 'empleado' })).status, 400);
  const u = await api.post('/api/users', { username: 'Vendedor.1', password: 'Valida2026', role: 'empleado' });
  assert.equal(u.status, 201); assert.equal(u.data.username, 'vendedor.1');
  const ren = await api.put(`/api/users/${u.data.id}`, { username: 'vende1' });
  assert.equal(ren.data.username, 'vende1');
  assert.equal((await api.put(`/api/users/${u.data.id}`, { username: 'admin' })).status, 400, 'no puede tomar un usuario que ya existe');

  // Dejar solo un administrador activo y probar que no se lo puede degradar ni desactivar
  const yo = api.db.prepare(`SELECT id FROM users WHERE username='admin'`).get().id;
  api.db.prepare(`UPDATE users SET activo = 0 WHERE role='admin' AND id <> ?`).run(yo);
  assert.equal((await api.put(`/api/users/${yo}`, { role: 'empleado' })).status, 400);
  assert.equal((await api.put(`/api/users/${yo}`, { activo: 0 })).status, 400);
});

test('cambiar la contraseña: la propia pide la actual; a un empleado se le cierra la sesión', async () => {
  const yo = api.db.prepare(`SELECT id FROM users WHERE username='admin'`).get().id;
  assert.equal((await api.enviar('PATCH', `/api/users/${yo}/password`, { password: 'NuevaAdmin2026' })).status, 400, 'sin la actual no se cambia');
  const id = api.db.prepare(`SELECT id FROM users WHERE username='vende1'`).get().id;
  const c = (await login('vende1', 'Valida2026')).cookie;
  assert.equal((await con(c, '/ventas')).status, 200);
  const r = await api.enviar('PATCH', `/api/users/${id}/password`, { password: 'OtraClave2026' });
  assert.equal(r.status, 200);
  assert.equal((await con(c, '/ventas')).headers.get('location'), '/login', 'la sesión vieja del empleado se cerró');
});

test('cabeceras de seguridad y cookie', async () => {
  const r = await fetch(api.base + '/login');
  assert.equal(r.headers.get('x-powered-by'), null);
  assert.equal(r.headers.get('x-frame-options'), 'SAMEORIGIN');
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  const l = await fetch(api.base + '/login', { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'username=vende1&password=OtraClave2026' });
  assert.match(l.headers.get('set-cookie'), /HttpOnly/i);
  assert.match(l.headers.get('set-cookie'), /SameSite=Lax/i);
});
