// Distribución: panel del sistema (módulos), pedidos de clientes y su cobro.
// Lo importante: un pedido NO toca stock ni deuda; al cobrarlo desde el punto de
// venta se descuenta el stock y se carga la cuenta corriente UNA sola vez.
process.env.AXSOFT_ADMIN_KEY = 'clave-de-prueba-123';
const test   = require('node:test');
const assert = require('node:assert/strict');
const { iniciarServidor } = require('./helpers');

let api, cerrar;
test.before(async () => {
  ({ api, cerrar } = await iniciarServidor());
  api.db.prepare(`INSERT INTO products (sku, name, price, price_mayorista, qty_mayorista, stock, sucursal_id) VALUES ('D1','Gaseosa',1000,800,6,50,1)`).run();
  api.db.prepare(`INSERT OR REPLACE INTO existencias (sku, sucursal_id, stock) VALUES ('D1',1,50)`).run();
  api.db.prepare(`INSERT INTO clientes (id, nombre, saldo) VALUES (50,'Almacén Don José',0)`).run();
});
test.after(async () => { await cerrar(); });

const stock = () => api.db.prepare(`SELECT stock FROM existencias WHERE sku='D1' AND sucursal_id=1`).get().stock;
const saldo = () => api.db.prepare(`SELECT saldo FROM clientes WHERE id=50`).get().saldo;

test('sin módulos de distribución (comercio), las pantallas de pedidos están bloqueadas', async () => {
  const r = await api.get('/distribucion/pedidos');
  assert.equal(r.status, 403);
  assert.equal((await api.get('/movil/vender')).status, 200, 'la venta desde el celular viene habilitada para todos');
});

test('el panel del sistema pide la clave correcta y cambia el tipo de negocio', async () => {
  const sin = await (await api.get('/admin/sistema')).text();
  assert.ok(sin.includes('Clave maestra') && !sin.includes('Módulos habilitados'), 'sin clave muestra solo el ingreso');
  const mala = await api.texto('POST', '/admin/sistema/entrar', { clave: 'otra' });
  assert.ok(mala.text.includes('Clave incorrecta'));
  assert.equal((await api.post('/admin/sistema/guardar', { tipo: 'distribuidora' })).status, 401);
  const r = await api.post('/admin/sistema/guardar', { clave: 'clave-de-prueba-123', tipo: 'distribuidora' });
  assert.equal(r.status, 200);
  assert.equal(r.data.estado.modulos.preventa, true);
  assert.equal((await api.get('/distribucion/pedidos')).status, 200);
});

test('el administrador del negocio no puede cambiarse los módulos desde Ajustes', async () => {
  await api.put('/api/config', { sistema_tipo: 'comercio', sistema_modulos: '{}' });
  const tipo = api.db.prepare(`SELECT value FROM config WHERE key='sistema_tipo'`).get().value;
  assert.equal(tipo, 'distribuidora');
});

test('un pedido no toca stock ni deuda; cobrarlo sí, una sola vez', async () => {
  const s0 = stock(), d0 = saldo();
  const ped = await api.post('/distribucion/api/pedidos', {
    cliente_id: 50, fecha_entrega: '2030-01-10', client_uuid: 'ped-uuid-000001',
    items: [{ sku: 'D1', nombre: 'Gaseosa', cantidad: 6, precio: 800 }],
  });
  assert.equal(ped.status, 201);
  assert.equal(ped.data.total, 4800);
  assert.equal(stock(), s0); assert.equal(saldo(), d0);

  // Reintento del mismo pedido (se cortó internet): no se duplica
  const dup = await api.post('/distribucion/api/pedidos', { cliente_id: 50, client_uuid: 'ped-uuid-000001', items: [{ sku: 'D1', cantidad: 1 }] });
  assert.equal(dup.data.id, ped.data.id);
  assert.equal(api.db.prepare(`SELECT COUNT(*) n FROM dist_pedidos`).get().n, 1);

  // No se puede marcar "entregado" a mano (tiene que pasar por la venta)
  const man = await api.post(`/distribucion/api/pedidos/${ped.data.id}/estado`, { estado: 'entregado' });
  assert.equal(man.status, 400);

  // Se cobra a cuenta corriente desde el punto de venta
  const venta = {
    payment_method: 'Cuenta corriente (fiado)', cliente_id: 50, es_cuenta_corriente: 1,
    items: [{ sku: 'D1', name: 'Gaseosa', price: 800, qty: 6 }],
    client_uuid: 'venta-dist-000001', dist_pedido_id: ped.data.id,
  };
  const v = await api.post('/api/sales', venta);
  assert.equal(v.status, 201);
  assert.equal(stock(), s0 - 6);
  assert.equal(saldo(), d0 + 4800);
  const p = api.db.prepare(`SELECT estado, sale_id FROM dist_pedidos WHERE id=?`).get(ped.data.id);
  assert.equal(p.estado, 'entregado');
  assert.equal(p.sale_id, v.data.sale_id);

  // Reintento de la venta: ni stock ni deuda cambian otra vez
  await api.post('/api/sales', venta);
  assert.equal(stock(), s0 - 6);
  assert.equal(saldo(), d0 + 4800);

  // Un pedido cobrado no se puede reabrir ni borrar
  assert.equal((await api.post(`/distribucion/api/pedidos/${ped.data.id}/estado`, { estado: 'pendiente' })).status, 400);
  assert.equal((await api.enviar('DELETE', `/distribucion/api/pedidos/${ped.data.id}`)).status, 400);
});

test('la hoja de ruta separa entregas y visitas por día', async () => {
  await api.put('/distribucion/api/clientes/50/reparto', { zona: 'Norte', dias_visita: 'jue,lun', lat: -34.6, lng: -58.4 });
  const c = api.db.prepare(`SELECT zona, dias_visita, lat FROM clientes WHERE id=50`).get();
  assert.deepEqual({ ...c }, { zona: 'Norte', dias_visita: 'lun,jue', lat: -34.6 });
  // 2030-01-14 es lunes: el cliente aparece como visita
  const r = await api.json('/distribucion/api/ruta?fecha=2030-01-14');
  assert.equal(r.dia, 'lun');
  assert.ok(r.visitas.some(v => v.cliente_id === 50));
  // 2030-01-10 (jueves) ya tiene su pedido como entrega, no como visita
  const r2 = await api.json('/distribucion/api/ruta?fecha=2030-01-10');
  assert.ok(r2.entregas.some(e => e.cliente_id === 50));
  assert.ok(!r2.visitas.some(v => v.cliente_id === 50));
});
