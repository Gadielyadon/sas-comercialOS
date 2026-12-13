// Permisos por sección: un empleado no entra por la dirección a lo que no tiene marcado,
// los cambios del administrador aplican sin volver a iniciar sesión, y el Punto de Venta
// puede seguir guardando un presupuesto.
const test   = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcrypt');
const { iniciarServidor } = require('./helpers');

let api, cerrar, idCaja;
test.before(async () => {
  ({ api, cerrar } = await iniciarServidor());
  idCaja = api.db.prepare(`INSERT INTO users (username, password, nombre, role, permisos) VALUES ('soloventa', ?, 'Solo venta', 'empleado', '["ventas"]')`)
    .run(bcrypt.hashSync('empleado123', 4)).lastInsertRowid;
});
test.after(async () => { await cerrar(); });

async function entrar(username, password) {
  const r = await fetch(api.base + '/login', { method: 'POST', redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ username, password }).toString() });
  return (r.headers.get('set-cookie') || '').split(';')[0];
}
const ver = (c, url, opts = {}) => fetch(api.base + url, { redirect: 'manual', ...opts, headers: { Cookie: c, ...(opts.headers || {}) } });

test('sin el permiso, no entra escribiendo la dirección', async () => {
  const c = await entrar('soloventa', 'empleado123');
  assert.equal((await ver(c, '/ventas')).status, 200);
  for (const url of ['/caja/turno', '/presupuestos', '/remitos', '/pedidos', '/proveedores', '/clientes']) {
    assert.equal((await ver(c, url)).status, 403, url);
  }
});

test('desde el Punto de Venta puede guardar y ver un presupuesto', async () => {
  const c = await entrar('soloventa', 'empleado123');
  const r = await ver(c, '/presupuestos/crear', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ cliente_nombre: 'Prueba', items: [{ name: 'Algo', price: 100, qty: 1 }] }) });
  assert.ok([200, 201, 302].includes(r.status), 'creó el presupuesto (' + r.status + ')');
  const id = api.db.prepare('SELECT MAX(id) AS id FROM presupuestos').get().id;
  assert.equal((await ver(c, '/presupuestos/ver/' + id)).status, 200);
});

test('los cambios del administrador aplican sin volver a entrar', async () => {
  const c = await entrar('soloventa', 'empleado123');
  assert.equal((await ver(c, '/clientes')).status, 403);
  await api.put(`/api/users/${idCaja}`, { role: 'empleado', permisos: ['ventas', 'clientes'] });
  assert.equal((await ver(c, '/clientes')).status, 200);
  const html = await (await ver(c, '/ventas')).text();
  assert.ok(html.includes('href="/clientes"'), 'el menú ya muestra Clientes');
});

test('Pedidos de reposición: a los empleados de antes no les desaparece', async () => {
  const { permisosActuales, PERMISOS_DEFAULT_EMPLEADO } = require('../src/services/auth.service');
  assert.ok(PERMISOS_DEFAULT_EMPLEADO.includes('pedidos'), 'un empleado nuevo sin cambios lo sigue viendo');
  assert.equal(typeof permisosActuales, 'function');
});
