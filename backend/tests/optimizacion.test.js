// Optimizaciones de velocidad: comprueban que el sistema da EXACTAMENTE los mismos resultados
// que antes, solo que más rápido. (Cada prueba compara contra la forma "vieja" de hacer lo mismo.)
const os = require('os'), path = require('path'), fs = require('fs');
const dbPath = path.join(os.tmpdir(), `axsoft-optim-${Date.now()}-${Math.random().toString(36).slice(2)}.sqlite`);
process.env.DB_PATH = dbPath;

const test   = require('node:test');
const assert = require('node:assert/strict');
const { db, all, get, run } = require('../src/db');
const productsService = require('../src/services/products.service');
const { iniciarServidor } = require('./helpers');

test.after(() => {
  try { db.close(); } catch (_) {}
  for (const f of [dbPath, dbPath + '-wal', dbPath + '-shm']) { try { fs.unlinkSync(f); } catch (_) {} }
});

// ── Caché de sentencias ──────────────────────────────────────
test('caché de sentencias: mismos resultados, errores sin guardar y cambios de tabla al vuelo', () => {
  run('CREATE TABLE tcache (a INTEGER)');
  assert.equal(get('SELECT * FROM tcache'), undefined);
  run('INSERT INTO tcache (a) VALUES (?)', [7]);
  for (let i = 0; i < 3; i++) assert.deepEqual({ ...get('SELECT * FROM tcache WHERE a = ?', [7]) }, { a: 7 });   // reutilizada
  assert.deepEqual(all('SELECT ? AS x, ? AS y', [5, 'z']).map(r => ({ ...r })), [{ x: 5, y: 'z' }]);
  // agregar una columna después de haber usado la consulta: la consulta guardada la ve igual
  assert.deepEqual(Object.keys(get('SELECT * FROM tcache')), ['a']);
  run('ALTER TABLE tcache ADD COLUMN b TEXT DEFAULT "nuevo"');
  assert.deepEqual({ ...get('SELECT * FROM tcache') }, { a: 7, b: 'nuevo' });
  // un SQL con error falla siempre (no queda "guardado")
  assert.throws(() => all('SELEC 1'));
  assert.throws(() => all('SELEC 1'));
  // más consultas distintas que el tope: sigue funcionando
  for (let i = 0; i < 700; i++) assert.equal(get(`SELECT ${i} AS n`).n, i);
});

// ── Índices por fecha ─────────────────────────────────────────
test('los reportes por período usan el índice de fecha (no recorren toda la tabla)', () => {
  for (const [tabla, idx] of [['sales', 'idx_sales_fecha'], ['movimientos_stock', 'idx_mov_fecha'], ['cuenta_corriente', 'idx_cc_fecha']]) {
    assert.ok(get(`SELECT name FROM sqlite_master WHERE type='index' AND name=?`, [idx]), 'falta el índice ' + idx);
    const plan = all(`EXPLAIN QUERY PLAN SELECT COUNT(*) FROM ${tabla} WHERE DATE(created_at) BETWEEN ? AND ?`, ['2026-01-01', '2026-01-31']).map(r => r.detail).join(' | ');
    assert.ok(plan.includes(idx), `${tabla}: el plan no usa ${idx} → ${plan}`);
  }
});

test('el índice por fecha da los mismos totales que una lectura completa', () => {
  const ins = db.prepare("INSERT INTO sales (total, payment_method, status, created_at) VALUES (?, 'Efectivo', ?, ?)");
  const fechas = ['2026-03-01 00:00:00', '2026-03-31 23:59:59', '2026-04-01 00:00:00', '2026-03-15T10:30:00', '2026-02-28 23:59:59'];
  fechas.forEach((f, i) => ins.run(100 * (i + 1), i === 1 ? 'anulada' : 'completada', f));
  const conIndice = get(`SELECT COALESCE(SUM(total),0) AS t, COUNT(*) AS n FROM sales WHERE DATE(created_at) BETWEEN '2026-03-01' AND '2026-03-31' AND COALESCE(status,'completada') != 'anulada'`);
  const aMano = all('SELECT total, status, created_at FROM sales').filter(r => String(r.created_at).slice(0, 10) >= '2026-03-01' && String(r.created_at).slice(0, 10) <= '2026-03-31' && r.status !== 'anulada');
  assert.equal(conIndice.n, aMano.length);
  assert.equal(conIndice.t, aMano.reduce((a, r) => a + r.total, 0));
});

// ── Productos estancados (dashboard) ─────────────────────────
test('estancados: la consulta nueva da exactamente los mismos productos que la vieja', () => {
  const hoy = new Date(); const dia = n => { const d = new Date(hoy.getTime() - n * 864e5); return d.toISOString().slice(0, 10); };
  const limite = dia(45);
  const ip = db.prepare('INSERT INTO products (sku, name, price, stock, sucursal_id) VALUES (?, ?, ?, ?, 1)');
  const is = db.prepare('INSERT INTO sales (total, payment_method, status, created_at) VALUES (100, ?, ?, ?)');
  const ii = db.prepare('INSERT INTO sale_items (sale_id, sku, name, price, qty, subtotal) VALUES (?, ?, ?, 10, 1, 10)');
  const venta = (sku, status, fecha) => { const r = is.run('Efectivo', status, fecha); ii.run(r.lastInsertRowid, sku, sku); };
  const casos = {
    E_NUNCA: () => {},                                                   // nunca vendido            → estancado
    E_VIEJA: () => venta('E_VIEJA', 'completada', `${dia(100)} 10:00:00`),            // venta vieja              → estancado
    E_ANTES_LIMITE: () => venta('E_ANTES_LIMITE', 'completada', `${dia(46)} 23:59:59`), // justo antes del límite   → estancado
    E_EN_LIMITE: () => venta('E_EN_LIMITE', 'completada', `${limite} 00:00:00`),         // justo en el límite       → NO
    E_EN_LIMITE_T: () => venta('E_EN_LIMITE_T', 'completada', `${limite}T08:00:00`),     // formato con T            → NO
    E_RECIENTE: () => venta('E_RECIENTE', 'completada', `${dia(2)} 12:00:00`),           // reciente                 → NO
    E_RECIENTE_ANULADA: () => venta('E_RECIENTE_ANULADA', 'anulada', `${dia(2)} 12:00:00`), // reciente pero anulada → estancado
    E_ANULADA_Y_VIEJA_OK: () => { venta('E_ANULADA_Y_VIEJA_OK', 'anulada', `${dia(2)} 12:00:00`); venta('E_ANULADA_Y_VIEJA_OK', 'completada', `${dia(1)} 09:00:00`); }, // una válida reciente → NO
  };
  for (const sku of Object.keys(casos)) { ip.run(sku, sku, 50, 5); casos[sku](); }
  ip.run('E_SIN_STOCK', 'x', 50, 0);                                      // sin stock → nunca entra

  // forma VIEJA: la última venta de cada producto, uno por uno
  const viejo = all(`SELECT p.sku, (SELECT MAX(s.created_at) FROM sale_items si JOIN sales s ON s.id = si.sale_id
                       WHERE si.sku = p.sku AND COALESCE(s.status,'completada') != 'anulada') AS ultima
                     FROM products p WHERE p.stock > 0`)
    .filter(p => !p.ultima || String(p.ultima).slice(0, 10) < limite).map(p => p.sku).sort();
  // forma NUEVA (la del dashboard)
  const vend = new Set(all(`SELECT DISTINCT si.sku AS sku FROM sales s CROSS JOIN sale_items si ON si.sale_id = s.id
                            WHERE s.created_at >= ? AND COALESCE(s.status,'completada') != 'anulada'`, [limite]).map(r => r.sku));
  const nuevo = all('SELECT p.sku FROM products p WHERE p.stock > 0').filter(p => !vend.has(p.sku)).map(p => p.sku).sort();

  assert.deepEqual(nuevo, viejo);
  assert.ok(nuevo.includes('E_NUNCA') && nuevo.includes('E_ANTES_LIMITE') && nuevo.includes('E_RECIENTE_ANULADA'));
  assert.ok(!nuevo.includes('E_EN_LIMITE') && !nuevo.includes('E_EN_LIMITE_T') && !nuevo.includes('E_RECIENTE') && !nuevo.includes('E_ANULADA_Y_VIEJA_OK'));
});

// ── Lista de productos ───────────────────────────────────────
test('productos: precio efectivo y campos idénticos a antes (mismo orden, precio_efectivo al final)', () => {
  productsService.initPromoSchema();
  db.prepare('INSERT INTO products (sku, name, price, stock, price_promo, en_promo, sucursal_id) VALUES (?,?,?,?,?,?,1)').run('PR1', 'Con promo', 100, 3, 80, 1);
  db.prepare('INSERT INTO products (sku, name, price, stock, price_promo, en_promo, sucursal_id) VALUES (?,?,?,?,?,?,1)').run('PR2', 'Promo apagada', 100, 3, 80, 0);
  db.prepare('INSERT INTO products (sku, name, price, stock, sucursal_id) VALUES (?,?,?,?,1)').run('PR3', 'Sin promo', 120, 3);
  const efectivo = Object.fromEntries(productsService.list().map(p => [p.sku, p.precio_efectivo]));
  assert.deepEqual([efectivo.PR1, efectivo.PR2, efectivo.PR3], [80, 100, 120]);
  const p = productsService.findBySku('PR1');
  const claves = Object.keys(p);
  assert.equal(claves[claves.length - 1], 'precio_efectivo');
  assert.equal(new Set(claves).size, claves.length);                     // sin duplicados
  const base = Object.keys(get('SELECT * FROM products LIMIT 1'));
  assert.ok(['sku', 'name', 'price', 'stock', 'price_promo', 'en_promo'].every(k => claves.includes(k)) && base.length > 5);
  // lo que devuelve es independiente entre llamadas (no se comparte ni se acumula nada)
  assert.notEqual(productsService.findBySku('PR1'), productsService.findBySku('PR1'));
});

// ── Sesiones ──────────────────────────────────────────────────
test('sesiones: no se reescriben en cada pedido, siguen vigentes y el cierre de sesión las borra', async () => {
  const srv = await iniciarServidor();
  try {
    const api = srv.api;
    const filas = () => api.db.prepare('SELECT sid, sess, expired FROM sessions').all();
    assert.equal((await api.texto('GET', '/novedades')).status, 200);
    const antes = filas();
    assert.ok(antes.length >= 1);
    for (let i = 0; i < 6; i++) assert.equal((await api.texto('GET', '/novedades')).status, 200);
    assert.deepEqual(filas(), antes, 'la sesión no debería reescribirse si no cambió nada');
    assert.ok(antes[0].expired > Date.now(), 'sigue vigente');

    // si la sesión SÍ cambia (cambiar de sucursal), se guarda como siempre
    const cambio = await api.post('/api/cambiar-sucursal', { sucursal_id: 1 });
    assert.ok(cambio.status < 500);
    const despues = filas();
    assert.ok(despues.length === antes.length);
    assert.equal(JSON.parse(despues[0].sess).sucursal_activa, 1, 'el cambio de sucursal tiene que quedar guardado en la sesión');
    assert.equal((await api.texto('GET', '/novedades')).status, 200);

    // cerrar sesión: la borra y el pedido siguiente va al login
    await api.texto('GET', '/logout');
    const r = await api.texto('GET', '/novedades');
    assert.equal(r.status, 302); assert.equal(r.location, '/login');
  } finally { await srv.cerrar(); }
});
