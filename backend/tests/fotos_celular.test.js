// Permiso "Fotos de productos": un empleado que SOLO tiene ese permiso puede listar productos
// (nombre y código) y subir/cambiar la foto, y nada más. Nunca toca nombre, precio ni stock.
// El administrador ve quién cargó cada foto y puede deshacerla.
// Además: crear/editar/borrar productos por el servidor exige Inventario (antes alcanzaba con iniciar sesión).
const test   = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcrypt');
const { iniciarServidor } = require('./helpers');

const FOTO  = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const FOTO2 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFklEQVR42mP8z8DwnwEJMDGgAQYGBgDvbAIDZwz0OwAAAABJRU5ErkJggg==';

let api, cerrar;
test.before(async () => {
  ({ api, cerrar } = await iniciarServidor());
  const h = bcrypt.hashSync('empleado123', 4);
  api.db.prepare(`INSERT INTO users (username, password, nombre, role, permisos) VALUES ('fotito', ?, 'Juan Fotos', 'empleado', '["fotos"]')`).run(h);
  api.db.prepare(`INSERT INTO users (username, password, nombre, role, permisos) VALUES ('cajafoto', ?, 'Ana', 'empleado', '["ventas","caja","fotos"]')`).run(h);
  api.db.prepare(`INSERT INTO products (sku, name, price, stock, sucursal_id) VALUES ('P1','Yerba 1kg',1000,5,1)`).run();
  api.db.prepare(`INSERT INTO products (sku, name, price, stock, sucursal_id, imagen) VALUES ('P2','Azúcar',800,3,1,?)`).run(FOTO);
});
test.after(async () => { await cerrar(); });

async function entrar(username) {
  const r = await fetch(api.base + '/login', { method: 'POST', redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ username, password: 'empleado123' }).toString() });
  return { c: (r.headers.get('set-cookie') || '').split(';')[0], destino: r.headers.get('location') };
}
const ir = (c, url, opts = {}) => fetch(api.base + url, { redirect: 'manual', ...opts,
  headers: { Cookie: c, Accept: 'application/json', 'Content-Type': 'application/json', ...(opts.headers || {}) } });
const prod = sku => api.db.prepare('SELECT name, price, stock, imagen FROM products WHERE sku=?').get(sku);

test('solo fotos: entra directo a la pantalla de fotos y no puede ir a otro lado', async () => {
  const { c, destino } = await entrar('fotito');
  assert.equal(destino, '/movil/fotos');
  assert.equal((await ir(c, '/movil/fotos', { headers: { Accept: 'text/html' } })).status, 200);
  for (const url of ['/ventas', '/inventario', '/dashboard', '/movil', '/ajustes']) {
    const r = await ir(c, url, { headers: { Accept: 'text/html' } });
    assert.equal(r.status, 302, url);
    assert.equal(r.headers.get('location'), '/movil/fotos', url);
  }
  assert.equal((await ir(c, '/api/products')).status, 403, 'no ve la lista con precios');
  assert.equal((await ir(c, '/api/products/P1', { method: 'PUT', body: JSON.stringify({ price: 1 }) })).status, 403);
  assert.equal((await ir(c, '/api/products/P1', { method: 'DELETE' })).status, 403);
  assert.equal((await ir(c, '/api/sales', { method: 'POST', body: '{}' })).status, 403);
  assert.equal((await ir(c, '/api/fotos/historial')).status, 403);
});

test('solo fotos: la lista trae únicamente nombre, código y foto', async () => {
  const { c } = await entrar('fotito');
  const d = await (await ir(c, '/api/fotos/productos?filtro=todos')).json();
  assert.ok(d.items.length >= 2);
  for (const it of d.items) assert.deepEqual(Object.keys(it).sort(), ['foto', 'nombre', 'sku', 'tiene_foto']);
  const sin = await (await ir(c, '/api/fotos/productos?filtro=sin')).json();
  assert.ok(sin.items.every(x => !x.tiene_foto));
  assert.equal((await (await ir(c, '/api/fotos/codigo/P2')).json()).nombre, 'Azúcar');
});

test('solo fotos: sube y cambia la foto sin tocar nada más del producto', async () => {
  const { c } = await entrar('fotito');
  const antes = prod('P1');
  assert.equal((await ir(c, '/api/fotos/P1', { method: 'POST', body: JSON.stringify({ imagen: 'hola' }) })).status, 400);
  const r = await ir(c, '/api/fotos/P1', { method: 'POST', body: JSON.stringify({ imagen: FOTO, name: 'HACK', price: 1, stock: 999 }) });
  assert.equal(r.status, 200);
  const desp = prod('P1');
  assert.equal(desp.imagen, FOTO);
  assert.equal(desp.name, antes.name); assert.equal(desp.price, antes.price); assert.equal(desp.stock, antes.stock);
  assert.equal((await ir(c, '/api/fotos/P2', { method: 'POST', body: JSON.stringify({ imagen: FOTO2 }) })).status, 200);
  assert.equal(prod('P2').imagen, FOTO2);
});

test('el administrador ve quién cargó cada foto y la deshace', async () => {
  const h = await api.json('/api/fotos/historial');
  assert.equal(h.length, 2);
  assert.ok(h.every(x => x.usuario === 'Juan Fotos' && x.vigente));
  const p2 = h.find(x => x.sku === 'P2');
  assert.ok(p2.tenia_anterior);
  assert.equal((await api.post(`/api/fotos/historial/${p2.id}/deshacer`, {})).status, 200);
  assert.equal(prod('P2').imagen, FOTO, 'volvió la foto anterior');
  const p1 = h.find(x => x.sku === 'P1');
  assert.equal((await api.post(`/api/fotos/historial/${p1.id}/deshacer`, {})).status, 200);
  assert.equal(prod('P1').imagen, null, 'quedó sin foto, como estaba');
  assert.equal((await api.post(`/api/fotos/historial/${p1.id}/deshacer`, {})).status, 409, 'no se deshace dos veces');
});

test('cajero con fotos: vende como siempre, carga fotos, pero no edita productos', async () => {
  const { c, destino } = await entrar('cajafoto');
  assert.equal(destino, '/ventas');
  assert.equal((await ir(c, '/ventas', { headers: { Accept: 'text/html' } })).status, 200);
  assert.equal((await ir(c, '/movil/fotos', { headers: { Accept: 'text/html' } })).status, 200);
  assert.equal((await ir(c, '/api/products/P1', { method: 'PUT', body: JSON.stringify({ price: 1 }) })).status, 403);
  assert.equal((await ir(c, '/api/fotos/historial')).status, 403);
  assert.equal(prod('P1').price, 1000);
});

test('el administrador sigue editando productos normalmente', async () => {
  const r = await api.put('/api/products/P1', { sku: 'P1', name: 'Yerba 1kg', price: 1100, stock: 5, category: null, iva: 0, ieps: 0, pesable: 0 });
  assert.equal(r.status, 200);
  assert.equal(prod('P1').price, 1100);
});
