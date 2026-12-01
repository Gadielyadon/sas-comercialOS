// Merma / Consumo propio: descuenta stock, respeta lotes (FEFO), valúa y se puede anular.
// Se prueba directo sobre los servicios, con una base temporal (no toca la real).
const os = require('os'), path = require('path'), fs = require('fs');
const dbPath = path.join(os.tmpdir(), `axsoft-mermas-${Date.now()}-${Math.random().toString(36).slice(2)}.sqlite`);
process.env.DB_PATH = dbPath;

const test   = require('node:test');
const assert = require('node:assert/strict');
const { db, run, get, all } = require('../src/db');
const existencias = require('../src/services/existencias.service');
const lotes       = require('../src/services/lotes.service');
const mermas      = require('../src/services/mermas.service');

test.after(() => {
  try { db.close(); } catch (_) {}
  for (const f of [dbPath, dbPath + '-wal', dbPath + '-shm']) { try { fs.unlinkSync(f); } catch (_) {} }
});

function producto(sku, stock, price = 100, cost = 60) {
  run(`INSERT INTO products (sku, name, price, price_cost, stock, sucursal_id) VALUES (?,?,?,?,?,1)`, [sku, 'Prod ' + sku, price, cost, stock]);
  run(`INSERT OR REPLACE INTO existencias (sku, sucursal_id, stock) VALUES (?,1,?)`, [sku, stock]);
}

test('una merma descuenta el stock y queda en movimientos_stock', () => {
  producto('M1', 10);
  const r = mermas.registrar({ sku: 'M1', cantidad: 3, tipo: 'merma', motivo: 'Roto / dañado', sucursal_id: 1, usuario: 'ana' });
  assert.equal(r.stock, 7);
  assert.equal(existencias.getStock('M1', 1), 7);
  const mov = get(`SELECT tipo, delta FROM movimientos_stock WHERE sku='M1' ORDER BY id DESC LIMIT 1`);
  assert.deepEqual({ ...mov }, { tipo: 'merma', delta: -3 });
});

test('el consumo propio descuenta igual y se separa de las mermas en el resumen', () => {
  producto('M2', 5, 200, 120);
  mermas.registrar({ sku: 'M2', cantidad: 1, tipo: 'consumo_propio', motivo: 'Consumo del dueño', sucursal_id: 1 });
  mermas.registrar({ sku: 'M2', cantidad: 2, tipo: 'merma', motivo: 'Vencido', sucursal_id: 1 });
  assert.equal(existencias.getStock('M2', 1), 2);
  const l = mermas.listar({ sucursal_id: 1 });
  assert.equal(l.resumen.consumo_propio.unidades, 1);
  assert.equal(l.resumen.merma.unidades >= 2, true);
  const soloM2 = mermas.listar({ sucursal_id: 1, tipo: 'consumo_propio' }).items.filter(i => i.sku === 'M2');
  assert.equal(soloM2[0].valor_venta, 200);
  assert.equal(soloM2[0].valor_costo, 120);
});

test('no deja sacar más de lo que hay y no registra nada', () => {
  producto('M3', 2);
  assert.throws(() => mermas.registrar({ sku: 'M3', cantidad: 5, tipo: 'merma', motivo: 'Otro', sucursal_id: 1 }), /Stock insuficiente/);
  assert.equal(existencias.getStock('M3', 1), 2);
  assert.equal(get(`SELECT COUNT(*) n FROM mermas WHERE sku='M3'`).n, 0);
});

test('valida tipo, cantidad y producto', () => {
  producto('M4', 5);
  assert.throws(() => mermas.registrar({ sku: 'M4', cantidad: 1, tipo: 'otro' }), /merma o consumo/);
  assert.throws(() => mermas.registrar({ sku: 'M4', cantidad: 0, tipo: 'merma' }), /mayor a cero/);
  assert.throws(() => mermas.registrar({ sku: 'NOEXISTE', cantidad: 1, tipo: 'merma' }), /no encontrado/);
});

test('si el producto tiene lotes, se gasta primero el que vence antes', () => {
  producto('M5', 10);
  lotes.registrar({ sku: 'M5', sucursal_id: 1, cantidad: 4, vence: '2030-01-10' });
  lotes.registrar({ sku: 'M5', sucursal_id: 1, cantidad: 6, vence: '2030-02-20' });
  mermas.registrar({ sku: 'M5', cantidad: 5, tipo: 'consumo_propio', motivo: 'Uso interno del local', sucursal_id: 1 });
  const ls = all(`SELECT cantidad FROM lotes WHERE sku='M5' ORDER BY vence`).map(x => x.cantidad);
  assert.deepEqual(ls, [0, 5]);
});

test('anular devuelve las unidades al stock y no cuenta en los totales', () => {
  producto('M6', 8, 50, 30);
  const r = mermas.registrar({ sku: 'M6', cantidad: 3, tipo: 'merma', motivo: 'Otro', sucursal_id: 1 });
  assert.equal(existencias.getStock('M6', 1), 5);
  mermas.anular(r.id, { usuario: 'admin' });
  assert.equal(existencias.getStock('M6', 1), 8);
  assert.throws(() => mermas.anular(r.id), /ya estaba anulado/);
  const item = mermas.listar({ sucursal_id: 1 }).items.find(i => i.id === r.id);
  assert.ok(item.anulado_at);
});
