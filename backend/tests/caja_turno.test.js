// Caja: cuenta del turno (efectivo real), movimientos, cierre con arqueo y comprobante.
const test   = require('node:test');
const assert = require('node:assert/strict');
const { iniciarServidor } = require('./helpers');

let srv, api, cajaId;
const html = async url => { const r = await api.get(url); return { status: r.status, html: await r.text() }; };

test.before(async () => {
  srv = await iniciarServidor();
  api = srv.api;
  const db = api.db;
  db.prepare('INSERT INTO products (sku, name, price, stock, sucursal_id) VALUES (?,?,?,?,1)').run('P1', 'P1', 1000, 1000);
  db.prepare('INSERT OR REPLACE INTO existencias (sku, sucursal_id, stock) VALUES (?,1,1000)').run('P1');
  cajaId = db.prepare("INSERT INTO caja (user_open, opened_at, status, sucursal_id, monto_inicial) VALUES ('admin','2000-01-01 00:00:00','abierta',1,20000)").run().lastInsertRowid;
});
test.after(async () => { if (srv) await srv.cerrar(); });

const vender = (monto, metodo) => api.post('/api/sales', { items: [{ sku: 'P1', name: 'P1', price: monto, qty: 1 }], payment_method: metodo, cash_received: metodo === 'Efectivo' ? monto : undefined });
const esperadoEnPantalla = h => (h.match(/class="cj-esp"><span>ESPERADO<\/span><b>([^<]+)<\/b>/) || [])[1];

test('el esperado es SOLO efectivo: apertura + ventas en efectivo (la tarjeta/transferencia no suma)', async () => {
  assert.equal((await vender(10000, 'Efectivo')).status, 201);
  assert.equal((await vender(5000, 'Transferencia')).status, 201);
  const r = await html('/caja');
  assert.equal(r.status, 200);
  assert.equal(esperadoEnPantalla(r.html), '$30.000,00');           // 20.000 + 10.000 (antes mostraba 35.000)
  assert.match(r.html, /Total vendido<\/b><b>\$15\.000,00/);        // pero lo vendido en total sí es 15.000
});

test('movimientos: ingreso y retiro con categoría; tipo inválido se rechaza', async () => {
  const a = await api.post('/caja/movimiento', { tipo: 'ingreso', monto: 5000, descripcion: 'Cobro deuda', categoria: 'cobro_deuda' });
  assert.equal(a.status, 200);
  const b = await api.post('/caja/movimiento', { tipo: 'retiro', monto: 2000, descripcion: 'Flete', categoria: 'gasto' });
  assert.equal(b.status, 200);
  const mala = await api.post('/caja/movimiento', { tipo: 'gasto', monto: 100 });
  assert.equal(mala.status, 400);
  const fila = api.db.prepare("SELECT categoria, usuario FROM caja_movimientos WHERE tipo='retiro' AND caja_id = ?").get(cajaId);
  assert.equal(fila.categoria, 'gasto');
  assert.ok(fila.usuario);
  const r = await html('/caja');
  assert.equal(esperadoEnPantalla(r.html), '$33.000,00');           // 20.000 + 10.000 + 5.000 - 2.000
  assert.match(r.html, /Retiro · Gasto/);
});

test('cerrar con arqueo: guarda contado, diferencia, observación y fondo; redirige al comprobante', async () => {
  const r = await api.post('/caja/cerrar', { monto_contado: 32500, observacion: 'faltó dar un vuelto', fondo_siguiente: 20000 });
  assert.equal(r.status, 302);
  assert.equal(r.location, `/caja/comprobante/${cajaId}?auto=1`);
  const c = api.db.prepare('SELECT * FROM caja WHERE id = ?').get(cajaId);
  assert.equal(c.status, 'cerrada');
  assert.equal(c.monto_final, 33000);            // esperado
  assert.equal(c.monto_contado, 32500);
  assert.equal(c.diferencia, -500);
  assert.equal(c.observacion, 'faltó dar un vuelto');
  assert.equal(c.fondo_siguiente, 20000);
  assert.equal(c.total_sales, 15000);
});

test('el comprobante muestra faltante, observación y cuánto retirar', async () => {
  const r = await html(`/caja/comprobante/${cajaId}`);
  assert.equal(r.status, 200);
  assert.match(r.html, /Faltante/);
  assert.match(r.html, /faltó dar un vuelto/);
  assert.match(r.html, /A retirar \/ depositar/);
  assert.match(r.html, /\$12\.500,00/);          // 32.500 contado - 20.000 que queda
  assert.match(r.html, /Cobro de deuda/);
  assert.equal((await html('/caja/comprobante/99999')).status, 404);
});

test('un segundo turno NO arrastra las ventas del primero (aunque sea el mismo día)', async () => {
  const db = api.db;
  db.prepare("DELETE FROM sales WHERE created_at >= '2020-01-01'").run();   // las ventas de las pruebas anteriores (de 'hoy') no cuentan acá
  const A = db.prepare("INSERT INTO caja (user_open, opened_at, closed_at, status, sucursal_id, monto_inicial, total_sales) VALUES ('admin','2001-01-01 08:00:00','2001-01-01 20:00:00','cerrada',1,0,1000)").run().lastInsertRowid;
  const B = db.prepare("INSERT INTO caja (user_open, opened_at, status, sucursal_id, monto_inicial) VALUES ('admin','2001-01-02 08:00:00','abierta',1,5000)").run().lastInsertRowid;
  const ins = (fecha, total) => db.prepare("INSERT INTO sales (total, payment_method, cash_received, status, sucursal_id, created_at) VALUES (?, 'Efectivo', ?, 'completada', 1, ?)").run(total, total, fecha);
  ins('2001-01-01 10:00:00', 1000);   // turno A
  ins('2001-01-02 10:00:00', 2000);   // turno B
  const a = await html(`/caja/comprobante/${A}`);
  assert.match(a.html, /Total vendido[^$]*<\/td><td class="n">\$1\.000,00/);
  const b = await html(`/caja/comprobante/${B}`);
  assert.match(b.html, /Total vendido[^$]*<\/td><td class="n">\$2\.000,00/);
  assert.match(b.html, /turno todavía abierto/);
});

test('cerrar SIN contar sigue funcionando (sin diferencia)', async () => {
  const r = await api.post('/caja/cerrar', {});
  assert.equal(r.status, 302);
  const c = api.db.prepare("SELECT * FROM caja WHERE status='cerrada' ORDER BY id DESC LIMIT 1").get();
  assert.equal(c.monto_contado, null);
  assert.equal(c.diferencia, null);
});

test('la pantalla de Caja carga con la caja cerrada y con historial', async () => {
  const r = await html('/caja');
  assert.equal(r.status, 200);
  assert.match(r.html, /Comprobante/);
  assert.match(r.html, /Faltante −\$500,00/);
});
