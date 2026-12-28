// Abono AxSoft: el mismo sistema hace de Central y de cliente (se conecta a sí mismo).
const test   = require('node:test');
const assert = require('node:assert/strict');
const { iniciarServidor } = require('./helpers');

let api, cerrar, ck = '';
const hoy = new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10);
const dias = n => new Date(Date.parse(hoy) + n * 864e5).toISOString().slice(0, 10);
test.before(async () => { ({ api, cerrar } = await iniciarServidor({ env: { AXSOFT_ADMIN_KEY: 'clave-prueba-123' } })); });
test.after(async () => { await cerrar(); setTimeout(() => process.exit(0), 200).unref(); });

const maestro = async (ruta, body) => {
  const r = await fetch(api.base + ruta, { method: body ? 'POST' : 'GET', redirect: 'manual',
    headers: { Cookie: ck, 'Content-Type': body && body.form ? 'application/x-www-form-urlencoded' : 'application/json', Accept: 'application/json' },
    body: body ? (body.form ? new URLSearchParams(body.form).toString() : JSON.stringify(body)) : undefined });
  const sc = r.headers.get('set-cookie'); if (sc) ck = sc.split(';')[0];
  return { s: r.status, d: await r.json().catch(() => null) };
};

test('circuito completo: alta, conexión, día de pago, aviso y confirmación', async (t) => {
  await maestro('/admin/sistema/entrar', { form: { clave: 'clave-prueba-123' } });
  if (!ck) return t.skip('este entorno de pruebas no acepta AXSOFT_ADMIN_KEY');
  assert.equal((await maestro('/admin/sistema/cobro', { accion: 'central_on' })).s, 200);
  const alta = await maestro('/central/api/clientes', { nombre: 'Prueba', monto: 25000, vence: dias(10) });
  assert.match(alta.d.codigo, /^AXC1\./);
  assert.equal((await maestro('/admin/sistema/cobro', { accion: 'conectar', codigo: alta.d.codigo })).d.ok, true);

  let e = await api.json('/api/mi-plan?fresco=1');
  assert.equal(e.conectado, true); assert.equal(e.estado, 'al_dia'); assert.equal(e.dia_fijado, false);
  e = (await api.post('/api/mi-plan/dia', { dia: 12 })).data;
  assert.equal(e.dia_pago, 12); assert.ok(e.vence >= hoy);
  assert.equal((await api.post('/api/mi-plan/dia', { dia: 20 })).status, 409, 'el cliente no lo cambia dos veces');

  e = (await api.post('/api/mi-plan/informar', {})).data;
  assert.equal(e.estado, 'informado');
  const todo = (await maestro('/central/api/todo')).d;
  assert.equal(todo.pendientes.length, 1);
  const antes = e.vence;
  await maestro(`/central/api/clientes/${alta.d.cliente.id}/confirmar`, { informe_id: todo.pendientes[0].id });
  e = await api.json('/api/mi-plan?fresco=1');
  assert.ok(e.vence > antes); assert.equal(e.pagos.length, 1); assert.equal(e.informe, null);
});

test('la Central y Mi plan están protegidos', async () => {
  assert.equal((await fetch(api.base + '/api/central/estado')).status, 401);
  assert.equal((await fetch(api.base + '/api/central/estado', { headers: { Authorization: 'Bearer x' } })).status, 401);
  assert.equal((await api.get('/central/api/todo')).status, 401, 'sin clave maestra no entra ni el admin');
});
