// Redondeo del total en el punto de venta y factura por el total cobrado.
// - El cajero elige a cuánto cobrar: se guarda el redondeo y el total queda redondeado.
// - Un redondeo grande (más del 10%) necesita permiso de descuentos.
// - La factura reparte descuento/redondeo/recargo entre los ítems: suma = total cobrado.
const test   = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcrypt');
const { iniciarServidor } = require('./helpers');
let ajustarItemsAlTotal, calcularImportes;

let api, cerrar;
test.before(async () => {
  ({ api, cerrar } = await iniciarServidor());
  process.env.DB_PATH = api.db.name;   // la base temporal, nunca la real
  ({ ajustarItemsAlTotal, calcularImportes } = require('../src/services/afip.service'));
  api.db.prepare(`INSERT INTO products (sku, name, price, stock, sucursal_id) VALUES ('R1','Queso',1287.5,50,1)`).run();
  api.db.prepare(`INSERT OR REPLACE INTO existencias (sku, sucursal_id, stock) VALUES ('R1',1,50)`).run();
  api.db.prepare(`INSERT INTO users (username, password, nombre, role, permisos, acciones) VALUES ('caja1', ?, 'Caja', 'empleado', '["ventas","caja"]', '[]')`)
    .run(bcrypt.hashSync('empleado123', 4));
});
test.after(async () => { await cerrar(); setTimeout(() => process.exit(0), 200).unref(); });

const venta = (extra) => ({ payment_method: 'Efectivo', items: [{ sku: 'R1', name: 'Queso', price: 1287.5, qty: 2 }], ...extra });
const fila = id => api.db.prepare('SELECT total, redondeo FROM sales WHERE id = ?').get(id);
const idDe = r => r.data?.sale_id || r.data?.id || r.data?.sale?.id;

test('redondeo hacia abajo: el total queda en lo que eligió el cajero', async () => {
  const r = await api.post('/api/sales', venta({ redondeo: -75 }));   // 2575 → 2500
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const f = fila(idDe(r));
  assert.equal(f.total, 2500);
  assert.equal(f.redondeo, -75);
});

test('redondeo hacia arriba también se puede', async () => {
  const r = await api.post('/api/sales', venta({ redondeo: 5 }));      // 2575 → 2580
  assert.equal(fila(idDe(r)).total, 2580);
});

test('sin redondeo la venta queda igual que siempre', async () => {
  const r = await api.post('/api/sales', venta({}));
  const f = fila(idDe(r));
  assert.equal(f.total, 2575);
  assert.equal(f.redondeo, 0);
});

test('redondeo grande: un empleado sin permiso de descuentos no puede', async () => {
  const lr = await fetch(api.base + '/login', { method: 'POST', redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'username=caja1&password=empleado123' });
  const c = (lr.headers.get('set-cookie') || '').split(';')[0];
  const post = body => fetch(api.base + '/api/sales', { method: 'POST', headers: { Cookie: c, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal((await post(venta({ redondeo: -575 }))).status, 403, 'más del 10% → no');
  assert.equal((await post(venta({ redondeo: -75 }))).status, 201, 'redondeo chico → sí');
});

test('el historial muestra el redondeo', async () => {
  const hoy = new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10);
  const r = await api.json(`/api/ventas/buscar?desde=${hoy}&hasta=${hoy}`);
  const v = (r.ventas || []).find(x => Number(x.redondeo) === -75);
  assert.ok(v, 'aparece la venta con redondeo -75');
});

test('factura: los ítems suman exactamente el total cobrado', () => {
  const items = [
    { sku: 'A', qty: 2, price: 1287.5, subtotal: 2575, product_iva: 21 },
    { sku: 'B', qty: 1, price: 333.33, subtotal: 333.33, product_iva: 10.5 },
    { sku: 'C', qty: 3, price: 99.99, subtotal: 299.97, product_iva: 0 },
  ];
  for (const objetivo of [3100, 3208.3, 2887.5, 3500.01]) {
    const aj = ajustarItemsAlTotal(items, objetivo);
    const suma = Math.round(aj.reduce((a, i) => a + i.subtotal, 0) * 100) / 100;
    assert.equal(suma, objetivo);
    for (const t of [1, 6, 11]) {   // A, B, C
      const imp = calcularImportes(aj, t);
      assert.ok(Math.abs(imp.importeTotal - objetivo) < 0.011, `tipo ${t}: ${imp.importeTotal} vs ${objetivo}`);
    }
  }
  // Sin diferencia no toca nada
  assert.strictEqual(ajustarItemsAlTotal(items, 3208.30), items);
});
