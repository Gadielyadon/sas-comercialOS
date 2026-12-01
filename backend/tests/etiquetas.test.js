// Etiquetado: vista previa (no anota nada como impreso), impresión (sí anota) y opciones nuevas.
const test   = require('node:test');
const assert = require('node:assert/strict');
const { iniciarServidor } = require('./helpers');

let srv, api;
const impresas = () => api.db.prepare('SELECT sku, precio FROM etiquetas_impresas ORDER BY sku').all();
// Saca la lista ITEMS que la plantilla dejó incrustada en la página
const itemsDe = html => JSON.parse(html.match(/const ITEMS = (\[.*?\]);\n/s)[1]);
const pedido = (extra, items) => ({
  formato: 'A4', ancho_mm: 60, alto_mm: 32, mostrar_precio: '1', mostrar_marca: '1', mostrar_codigo: '1', codigo_tipo: 'auto', escala: '1',
  items_json: JSON.stringify(items || [{ sku: 'A1', nombre: 'x', cantidad: 2 }, { sku: 'L1', nombre: 'y', cantidad: 1 }]),
  ...(extra || {}),
});

test.before(async () => {
  srv = await iniciarServidor();
  api = srv.api;
  const ins = api.db.prepare('INSERT INTO products (sku, name, price, category, price_mayorista, qty_mayorista, stock, sucursal_id) VALUES (?,?,?,?,?,?,?,1)');
  ins.run('A1', 'Gaseosa Cola 1.5L', 1250, 'Bebidas', 1100, 6, 10);
  ins.run('A2', 'Agua 500ml', 500.5, 'Bebidas', null, null, 10);
  ins.run('L1', 'Lavandina 1L', 300, 'Limpieza', null, null, 10);
  ins.run('S1', 'Producto suelto', 99, null, null, null, 10);
});
test.after(async () => { await srv.cerrar(); });

test('la pantalla trae el modo por categoría, la vista previa y las opciones nuevas', async () => {
  const r = await api.texto('GET', '/inventario/etiquetas');
  assert.equal(r.status, 200);
  for (const t of ['Por categoría', 'etqCatGrid', 'etqPvCard', 'etqFrame', 'Etiqueta con SOLO el código', 'Mostrar precio por mayor', 'Mostrar decimales']) {
    assert.ok(r.text.includes(t), 'falta: ' + t);
  }
  assert.ok(r.text.includes('"cat":"Bebidas"'));
});

test('la vista previa muestra lo mismo que se imprime pero NO anota nada como impreso', async () => {
  const r = await api.texto('POST', '/inventario/etiquetas/previa', pedido());
  assert.equal(r.status, 200);
  const items = itemsDe(r.text);
  assert.deepEqual(items.map(i => [i.sku, i.cantidad, i.price]), [['A1', 2, 1250], ['L1', 1, 300]]);
  assert.ok(r.text.includes('.toolbar { display: none !important; }'), 'la previa va sin botones');
  assert.equal(impresas().length, 0);
});

test('imprimir sí anota lo impreso, y la hoja real no lleva estilos de previa', async () => {
  const r = await api.texto('POST', '/inventario/etiquetas/imprimir', pedido());
  assert.equal(r.status, 200);
  assert.ok(!r.text.includes('.toolbar { display: none !important; }'));
  assert.deepEqual(impresas().map(x => [x.sku, x.precio]), [['A1', 1250], ['L1', 300]]);
});

test('opciones: solo código, precio por mayor y decimales llegan a la plantilla', async () => {
  const base = (await api.texto('POST', '/inventario/etiquetas/previa', pedido())).text;
  assert.match(base, /SOLO_CODIGO\s+= false/); assert.match(base, /MOSTRAR_MAYOR\s+= false/); assert.match(base, /MOSTRAR_DECIM\s+= true/);
  const r = await api.texto('POST', '/inventario/etiquetas/previa', pedido({ solo_codigo: '1', mostrar_mayorista: '1', mostrar_decimales: '0' }));
  assert.match(r.text, /SOLO_CODIGO\s+= true/); assert.match(r.text, /MOSTRAR_MAYOR\s+= true/); assert.match(r.text, /MOSTRAR_DECIM\s+= false/);
  const a1 = itemsDe(r.text).find(i => i.sku === 'A1');
  assert.equal(a1.price_may, 1100); assert.equal(a1.qty_may, 6);
  assert.equal(itemsDe(r.text).find(i => i.sku === 'L1').price_may, null);
});

test('la vista previa nunca arma más de 150 etiquetas', async () => {
  const r = await api.texto('POST', '/inventario/etiquetas/previa', pedido({}, [{ sku: 'A1', nombre: 'x', cantidad: 999 }, { sku: 'A2', nombre: 'y', cantidad: 999 }]));
  const tot = itemsDe(r.text).reduce((a, i) => a + i.cantidad, 0);
  assert.equal(tot, 150);
});

test('sin productos: la previa queda en blanco y imprimir vuelve a la pantalla', async () => {
  const a = await api.texto('POST', '/inventario/etiquetas/previa', pedido({ items_json: '[]' }));
  assert.equal(a.status, 200); assert.ok(!a.text.includes('etiquetasWrap'));
  const b = await api.texto('POST', '/inventario/etiquetas/imprimir', pedido({ items_json: '[]' }));
  assert.equal(b.status, 302); assert.equal(b.location, '/inventario/etiquetas');
});
