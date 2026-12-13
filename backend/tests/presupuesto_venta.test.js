// Presupuestos: estado automático, convertir en venta (con cliente opcional),
// PDF con el nombre del cliente y estado de cuenta con el estado de cada compra.
const test   = require('node:test');
const assert = require('node:assert/strict');
const { iniciarServidor } = require('./helpers');

let api, cerrar;
test.before(async () => {
  ({ api, cerrar } = await iniciarServidor());
  api.db.prepare(`INSERT INTO products (sku, name, price, stock, sucursal_id) VALUES ('PV1','Pintura látex 20L',50000,10,1)`).run();
  api.db.prepare(`INSERT OR REPLACE INTO existencias (sku, sucursal_id, stock) VALUES ('PV1',1,10)`).run();
});
test.after(async () => { await cerrar(); });

async function crearPresupuesto(datos) {
  const r = await api.post('/presupuestos/crear', { json: '1', ...datos });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return r.data.presupuesto;
}

test('un presupuesto nuevo queda Pendiente; con la validez vencida pasa a Vencido solo', async () => {
  const p = await crearPresupuesto({ cliente_nombre: 'Municipalidad de Saujil', validez_dias: 15,
    items_json: JSON.stringify([{ sku: 'PV1', nombre: 'Pintura látex 20L', cantidad: 2, precio_unitario: 50000 }]) });
  assert.equal(p.estado_auto, 'Pendiente');
  api.db.prepare(`UPDATE presupuestos SET created_at = datetime('now','-30 days') WHERE id = ?`).run(p.id);
  const lista = await (await api.get('/presupuestos')).text();
  assert.ok(lista.includes('badge-estado badge-Vencido'), 'el listado lo muestra vencido');
  assert.ok(!lista.includes('Marcar enviado') && !lista.includes('Cambiar estado'), 'ya no hay estados manuales');
});

test('el PDF del presupuesto y del remito se descargan con el nombre del cliente', async () => {
  const p = await crearPresupuesto({ cliente_nombre: 'Municipalidad de Saujil',
    items_json: JSON.stringify([{ nombre: 'Mano de obra', cantidad: 1, precio_unitario: 120000 }]) });
  const r = await api.get('/presupuestos/pdf/' + p.id);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-type'), 'application/pdf');
  const disp = r.headers.get('content-disposition');
  assert.ok(disp.includes(`Presupuesto Municipalidad de Saujil ${p.numero}.pdf`), disp);
  const buf = Buffer.from(await r.arrayBuffer());
  assert.equal(buf.slice(0, 5).toString(), '%PDF-');

  const ver = await (await api.get('/presupuestos/ver/' + p.id)).text();
  assert.ok(ver.includes(`Presupuesto Municipalidad de Saujil ${p.numero}`), 'al imprimir también se guarda con ese nombre');

  const rem = await api.texto('POST', '/remitos/crear', { cliente_nombre: 'Municipalidad de Saujil', presupuesto_id: p.id,
    items_json: JSON.stringify([{ nombre: 'Mano de obra', cantidad: 1 }]) });
  const idRem = Number(String(rem.location || '').match(/(\d+)$/)?.[1] || api.db.prepare('SELECT MAX(id) id FROM remitos').get().id);
  const rr = await api.get('/remitos/pdf/' + idRem);
  assert.equal(rr.status, 200);
  assert.match(rr.headers.get('content-disposition'), /Remito Municipalidad de Saujil R-\d+\.pdf/);
});

test('convertir en venta: crea el cliente con los datos del presupuesto y la venta lo marca Vendido', async () => {
  const p = await crearPresupuesto({ cliente_nombre: 'Juan Pérez Obras', cliente_cuit: '20-30111222-3', cliente_tel: '3834111222',
    items_json: JSON.stringify([
      { sku: 'PV1', nombre: 'Pintura látex 20L', cantidad: 1, precio_unitario: 50000 },
      { nombre: 'Colocación', cantidad: 1, precio_unitario: 30000 },
    ]) });

  const antes = await api.json(`/presupuestos/api/${p.id}/cliente`);
  assert.equal(antes.sugerido, null, 'todavía no existe');
  assert.equal(antes.datos.nombre, 'Juan Pérez Obras');

  const c = await api.post(`/presupuestos/api/${p.id}/crear-cliente`, { nombre: 'Juan Pérez Obras', documento: '20-30111222-3', telefono: '3834111222' });
  assert.equal(c.status, 200);
  const cli = api.db.prepare('SELECT * FROM clientes WHERE id = ?').get(c.data.cliente.id);
  assert.equal(cli.documento, '20-30111222-3');

  const despues = await api.json(`/presupuestos/api/${p.id}/cliente`);
  assert.equal(despues.sugerido.id, cli.id, 'la próxima vez lo encuentra por CUIT');

  // El POS recibe el cliente ya elegido
  const pos = await (await api.get(`/ventas?desde_presupuesto=${p.id}&cliente_id=${cli.id}`)).text();
  assert.ok(pos.includes('"nombre":"Juan Pérez Obras"'));

  // Venta fiada con un ítem que no está en Inventario (antes fallaba con "Producto no existe")
  const v = await api.post('/api/sales', { payment_method: 'Cuenta corriente (fiado)', es_cuenta_corriente: 1, cliente_id: cli.id, presupuesto_id: p.id,
    items: [{ sku: 'PV1', name: 'Pintura látex 20L', qty: 1, price: 50000 }, { sku: `PPTO-${p.id}-1`, name: 'Colocación', qty: 1, price: 30000 }] });
  assert.equal(v.status, 201, JSON.stringify(v.data));
  assert.equal(api.db.prepare(`SELECT stock FROM existencias WHERE sku='PV1'`).get().stock, 9, 'descuenta solo el producto real');
  assert.equal(api.db.prepare(`SELECT COUNT(*) n FROM existencias WHERE sku LIKE 'PPTO-%'`).get().n, 0);

  const ver = await (await api.get('/presupuestos/ver/' + p.id)).text();
  assert.ok(ver.includes('badge-estado badge-Vendido'));
  assert.ok(ver.includes('Venta #' + v.data.sale_id));
});

test('estado de cuenta: muestra todas las compras con su estado (pagada / parcial / pendiente) y se baja en PDF', async () => {
  api.db.prepare(`INSERT INTO clientes (id, nombre, saldo) VALUES (77, 'Ferretería El Tornillo', 0)`).run();
  const vender = (pm, precio, extra = {}) => api.post('/api/sales', { payment_method: pm, cliente_id: 77,
    items: [{ sku: 'PV1', name: 'Pintura látex 20L', qty: 1, price: precio }], ...extra });
  const a = await vender('Efectivo', 10000);
  const b = await vender('Cuenta corriente (fiado)', 20000, { es_cuenta_corriente: 1 });
  const c = await vender('Cuenta corriente (fiado)', 30000, { es_cuenta_corriente: 1 });
  assert.equal(api.db.prepare('SELECT saldo FROM clientes WHERE id=77').get().saldo, 50000);
  // Paga 25.000: cancela la fiada más vieja (20.000) y 5.000 de la otra
  const pago = await api.post('/api/clientes/77/pago', { monto: 25000, metodo: 'Transferencia' });
  assert.equal(pago.status, 200, JSON.stringify(pago.data));

  const html = await (await api.get('/clientes/77/estado-cuenta')).text();
  const estado = id => { const m = html.match(new RegExp(`#${id}<[\\s\\S]*?class="est ([a-z]+)"`)); return m && m[1]; };
  assert.equal(estado(a.data.sale_id), 'pagada');
  assert.equal(estado(b.data.sale_id), 'pagada');
  assert.equal(estado(c.data.sale_id), 'parcial');
  assert.ok(html.includes('debe $25.000,00'));
  assert.ok(html.includes('Transferencia'), 'lista los pagos');

  const r = await api.get('/clientes/77/estado-cuenta.pdf');
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-disposition'), /Estado de cuenta Ferreter/);
  assert.equal(Buffer.from(await r.arrayBuffer()).slice(0, 5).toString(), '%PDF-');
});

test('el cliente escrito en el presupuesto se guarda solo en Clientes (sin duplicarse)', async () => {
  const a = await crearPresupuesto({ cliente_nombre: 'Corralón Los Andes', cliente_cuit: '30-71234567-8', cliente_tel: '383400000', guardar_cliente: '1',
    items_json: JSON.stringify([{ nombre: 'Flete', cantidad: 1, precio_unitario: 1000 }]) });
  assert.ok(a.cliente_id > 1, 'quedó vinculado');
  const b = await crearPresupuesto({ cliente_nombre: 'CORRALON LOS ANDES SRL', cliente_cuit: '30712345678', guardar_cliente: '1',
    items_json: JSON.stringify([{ nombre: 'Flete', cantidad: 1, precio_unitario: 1000 }]) });
  assert.equal(b.cliente_id, a.cliente_id, 'lo reconoce por CUIT');
  assert.equal(api.db.prepare(`SELECT COUNT(*) n FROM clientes WHERE nombre LIKE '%Andes%'`).get().n, 1);
  // Sin tildar "guardar", no crea nada
  const c = await crearPresupuesto({ cliente_nombre: 'Juan de Paso', items_json: JSON.stringify([{ nombre: 'Flete', cantidad: 1, precio_unitario: 1 }]) });
  assert.equal(c.cliente_id, null);
  // El buscador encuentra también nombres usados en presupuestos
  const r = await api.json('/presupuestos/api/clientes-buscar?q=paso');
  assert.ok(r.some(x => x.nombre === 'Juan de Paso' && x.origen === 'presupuesto'));
});

test('los ítems escritos a mano quedan guardados con su precio y unidad para reutilizarlos', async () => {
  await crearPresupuesto({ cliente_nombre: 'X', items_json: JSON.stringify([
    { tipo: 'custom', nombre: 'Látex suelto blanco', cantidad: 2.5, precio_unitario: 4500, unidad: 'lts' },
    { tipo: 'producto', sku: 'PV1', nombre: 'Pintura látex 20L', cantidad: 1, precio_unitario: 50000 },
  ]) });
  const mem = await api.json('/presupuestos/api/memoria');
  const m = mem.find(x => x.nombre === 'Látex suelto blanco');
  assert.ok(m, 'se guardó');
  assert.equal(m.precio, 4500);
  assert.equal(m.unidad, 'Litro', '"lts" se entiende como litros');
  assert.ok(!mem.some(x => x.nombre === 'Pintura látex 20L'), 'los de Inventario no van a la memoria');
  const del = await api.enviar('DELETE', '/presupuestos/api/memoria/' + m.id);
  assert.equal(del.status, 200);
  assert.ok(!(await api.json('/presupuestos/api/memoria')).some(x => x.id === m.id));
});

test('IVA: "incluido" no suma IVA y lo informa; "suma" lo agrega al total; se puede duplicar', async () => {
  const items = JSON.stringify([{ nombre: 'Servicio', cantidad: 2.5, precio_unitario: 1000, unidad: 'Litro', pct_iva: 21 }]);
  const inc = await crearPresupuesto({ cliente_nombre: 'IVA Inc', iva_modo: 'incluido', iva_pct: 21, items_json: items });
  assert.equal(inc.total, 2500);
  assert.equal(inc.items[0].pct_iva, null);
  const ver = await (await api.get('/presupuestos/ver/' + inc.id)).text();
  assert.ok(ver.includes('IVA incluido (21%)'));
  assert.ok(/2,5\s*litros/.test(ver), 'muestra la unidad');
  const sum = await crearPresupuesto({ cliente_nombre: 'IVA Suma', iva_modo: 'suma', iva_pct: 21, items_json: items });
  assert.equal(sum.total, 3025);

  const d = await api.post('/presupuestos/duplicar/' + sum.id, {});
  assert.equal(d.status, 302);
  const idNuevo = Number(d.location.match(/editar\/(\d+)/)[1]);
  const copia = api.db.prepare('SELECT * FROM presupuestos WHERE id = ?').get(idNuevo);
  assert.notEqual(copia.numero, sum.numero);
  assert.equal(copia.total, 3025);
  assert.equal(copia.iva_modo, 'suma');
});

test('remito: unidad en el impreso, cliente guardado y desde presupuesto mantiene la unidad', async () => {
  const p = await crearPresupuesto({ cliente_nombre: 'Obra Norte', items_json: JSON.stringify([{ nombre: 'Arena', cantidad: 3, precio_unitario: 100, unidad: 'm3' }]) });
  const form = await (await api.get('/remitos/desde-presupuesto/' + p.id)).text();
  assert.ok(form.includes('"unidad":"m³"'), 'el remito arranca con la unidad del presupuesto');
  const r = await api.texto('POST', '/remitos/crear', { cliente_nombre: 'Obra Norte', guardar_cliente: '1', items_json: JSON.stringify([{ nombre: 'Arena', cantidad: 3, unidad: 'm³' }]) });
  const id = Number(r.location.match(/(\d+)$/)[1]);
  const html = await (await api.get('/remitos/ver/' + id)).text();
  assert.ok(html.includes('3 m³'));
  assert.ok(api.db.prepare('SELECT cliente_id FROM remitos WHERE id = ?').get(id).cliente_id > 1);
});
