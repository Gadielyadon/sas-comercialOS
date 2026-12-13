// Fotos de productos: la lista lleva un enlace corto (/img/p/SKU?v=...) en lugar de la foto
// entera, y guardar un producto con ese enlace NUNCA pisa la foto real.
const test   = require('node:test');
const assert = require('node:assert/strict');
const { iniciarServidor } = require('./helpers');

const FOTO  = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const FOTO2 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFklEQVR42mP8z8DwnwEJMDGgAQYGBgDvbAIDZwz0OwAAAABJRU5ErkJggg==';

let api, cerrar;
test.before(async () => {
  ({ api, cerrar } = await iniciarServidor());
  api.db.prepare(`INSERT INTO products (sku, name, price, stock, sucursal_id, imagen) VALUES ('F1','Con foto',100,5,1,?)`).run(FOTO);
  api.db.prepare(`INSERT OR REPLACE INTO existencias (sku, sucursal_id, stock) VALUES ('F1',1,5)`).run();
});
test.after(async () => { await cerrar(); });

const fotoDb = sku => api.db.prepare('SELECT imagen FROM products WHERE sku=?').get(sku).imagen;

test('la lista manda un enlace corto y la foto se sirve aparte', async () => {
  const lista = await api.json('/api/products?sucursal_id=1');
  const p = lista.find(x => x.sku === 'F1');
  assert.match(p.imagen, /^\/img\/p\/F1\?v=/);
  const r = await api.get(p.imagen);
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /image\/png/);
  assert.match(r.headers.get('cache-control'), /max-age=31536000/);
  const html = await (await api.get('/inventario')).text();
  assert.ok(!html.includes('data:image/png;base64,iVBOR'), 'Inventario ya no incrusta las fotos');
});

test('guardar el producto con el enlace corto no toca la foto', async () => {
  const p = (await api.json('/api/products?sucursal_id=1')).find(x => x.sku === 'F1');
  const r = await api.put('/api/products/F1', { name: 'Con foto (editado)', price: 150, imagen: p.imagen });
  assert.ok(r.status < 300, 'guardó');
  assert.equal(fotoDb('F1'), FOTO);
  assert.equal(api.db.prepare(`SELECT price FROM products WHERE sku='F1'`).get().price, 150);
});

test('el enlace cambia solo cuando cambia la foto', async () => {
  const v1 = (await api.json('/api/products?sucursal_id=1')).find(x => x.sku === 'F1').imagen;
  await api.put('/api/products/F1', { price: 160 });
  const v2 = (await api.json('/api/products?sucursal_id=1')).find(x => x.sku === 'F1').imagen;
  assert.equal(v1, v2, 'cambiar el precio no cambia el enlace');
  await api.put('/api/products/F1', { imagen: FOTO2 });
  const v3 = (await api.json('/api/products?sucursal_id=1')).find(x => x.sku === 'F1').imagen;
  assert.notEqual(v2, v3, 'foto nueva → enlace nuevo');
  assert.equal(fotoDb('F1'), FOTO2);
});

test('crear un producto copiando el enlace de otro copia la foto real; quitarla la borra', async () => {
  const p = (await api.json('/api/products?sucursal_id=1')).find(x => x.sku === 'F1');
  const r = await api.post('/api/products', { sku: 'F2', name: 'Variante', price: 100, category: 'X', stock: 1, imagen: p.imagen });
  assert.ok(r.status < 300, 'creó');
  assert.equal(fotoDb('F2'), FOTO2);
  await api.put('/api/products/F2', { imagen: null });
  assert.equal(fotoDb('F2'), null);
});
