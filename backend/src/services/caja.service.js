const { get, all, run } = require('../db');
const pagos = require('./pagos.service');

function initCajaSchema() {
  run(`CREATE TABLE IF NOT EXISTS caja (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    user_open     TEXT    NOT NULL,
    opened_at     TEXT    NOT NULL,
    closed_at     TEXT,
    closed_by     TEXT,
    total_sales   REAL    DEFAULT 0,
    status        TEXT    NOT NULL DEFAULT 'abierta'
  )`);
  try { run(`ALTER TABLE caja ADD COLUMN sucursal_id INTEGER NOT NULL DEFAULT 1`); } catch(e) {}
  try { run(`ALTER TABLE caja ADD COLUMN monto_inicial REAL DEFAULT 0`); } catch(e) {}
  try { run(`ALTER TABLE caja ADD COLUMN monto_final REAL DEFAULT 0`); } catch(e) {}
  try { run(`ALTER TABLE caja ADD COLUMN monto_contado REAL`); } catch(e) {}
  try { run(`ALTER TABLE caja ADD COLUMN diferencia REAL`); } catch(e) {}

  // ── Tabla de movimientos manuales (ingresos/retiros) ──────────
  run(`CREATE TABLE IF NOT EXISTS caja_movimientos (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    caja_id     INTEGER NOT NULL,
    tipo        TEXT    NOT NULL CHECK(tipo IN ('ingreso','retiro')),
    monto       REAL    NOT NULL DEFAULT 0,
    descripcion TEXT,
    created_at  TEXT    NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (caja_id) REFERENCES caja(id)
  )`);

  // ── Nota persistente de caja (una por sucursal) ───────────────
  // Para dejar aviso de "quedaron $40.000 en la caja" entre turnos,
  // fines de semana, etc. No depende de que la caja esté abierta.
  // Columnas agregadas después (si ya existen, se ignora el error)
  [
    `ALTER TABLE caja ADD COLUMN observacion TEXT`,
    `ALTER TABLE caja ADD COLUMN fondo_siguiente REAL`,
    `ALTER TABLE caja_movimientos ADD COLUMN categoria TEXT`,
    `ALTER TABLE caja_movimientos ADD COLUMN usuario TEXT`,
    `ALTER TABLE caja_movimientos ADD COLUMN origen TEXT`,
    `ALTER TABLE caja_movimientos ADD COLUMN origen_id TEXT`,
  ].forEach(q => { try { run(q); } catch (_) {} });

  run(`CREATE TABLE IF NOT EXISTS caja_nota (
    sucursal_id   INTEGER PRIMARY KEY,
    nota          TEXT,
    actualizado_at TEXT,
    actualizado_by TEXT
  )`);
}

function getNota(sucursal_id = 1) {
  const row = get(`SELECT * FROM caja_nota WHERE sucursal_id = ?`, [Number(sucursal_id)]);
  return row || { sucursal_id: Number(sucursal_id), nota: '', actualizado_at: null, actualizado_by: null };
}

function setNota(sucursal_id = 1, nota = '', usuario = null) {
  const fecha = nowArgentina();
  run(
    `INSERT INTO caja_nota (sucursal_id, nota, actualizado_at, actualizado_by)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(sucursal_id) DO UPDATE SET nota = excluded.nota, actualizado_at = excluded.actualizado_at, actualizado_by = excluded.actualizado_by`,
    [Number(sucursal_id), String(nota || ''), fecha, usuario]
  );
  return getNota(sucursal_id);
}

// ── Hora Argentina — funciona en VPS con cualquier timezone ──
// Si el servidor tiene TZ=America/Argentina/Buenos_Aires configurado,
// usamos eso. Si no, forzamos UTC-3 manualmente.
function nowArgentina() {
  try {
    // Intenta con Intl — funciona si el VPS tiene la zona configurada
    const str = new Intl.DateTimeFormat('sv-SE', {
      timeZone: 'America/Argentina/Buenos_Aires',
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
      hour12: false
    }).format(new Date()).replace('T', ' ');
    return str.substring(0, 19);
  } catch(e) {
    // Fallback manual UTC-3
    const now = new Date();
    const local = new Date(now.getTime() + (-3 * 60 * 60 * 1000));
    return local.toISOString().replace('T', ' ').substring(0, 19);
  }
}

// parse local sin forzar UTC
function parseSQLiteDate(str) {
  if (!str) return null;
  if (str.includes('T') || str.endsWith('Z') || str.includes('+')) return new Date(str);
  return new Date(String(str).replace(' ', 'T'));
}

function getCurrentCaja(sucursal_id = 1) {
  const caja = get(
    `SELECT * FROM caja
     WHERE closed_at IS NULL AND sucursal_id = ?
     ORDER BY opened_at DESC
     LIMIT 1`,
    [Number(sucursal_id)]
  );

  if (caja) {
    caja.opened_at = parseSQLiteDate(caja.opened_at)?.toISOString() || caja.opened_at;
  }

  return caja ? { ok: true, caja } : { ok: false };
}

function getLastClosedCaja(sucursal_id = 1) {
  return get(
    `SELECT * FROM caja
     WHERE closed_at IS NOT NULL AND sucursal_id = ?
     ORDER BY closed_at DESC
     LIMIT 1`,
    [Number(sucursal_id)]
  );
}

function getLowStockProducts(limit = 10, sucursal_id = null) {
  if (sucursal_id) {
    return all(
      `SELECT name, stock, sucursal_id
       FROM products
       WHERE stock <= 5 AND sucursal_id = ?
       ORDER BY stock ASC
       LIMIT ?`,
      [Number(sucursal_id), limit]
    );
  }

  return all(
    `SELECT name, stock
     FROM products
     WHERE stock <= 5
     ORDER BY stock ASC
     LIMIT ?`,
    [limit]
  );
}

function open(user, sucursal_id = 1, monto_inicial = 0) {
  const cajaAbierta = get(
    `SELECT * FROM caja WHERE closed_at IS NULL AND sucursal_id = ?`,
    [Number(sucursal_id)]
  );

  if (cajaAbierta) {
    return { ok: false, error: 'Ya hay una caja abierta en esta sucursal' };
  }

  const res = run(
    `INSERT INTO caja (user_open, opened_at, sucursal_id, monto_inicial)
     VALUES (?, ?, ?, ?)`,
    [user, nowArgentina(), Number(sucursal_id), Number(monto_inicial)]
  );

  return { ok: true, caja_id: res.lastInsertRowid };
}

// ── Cuenta única del turno ───────────────────────────────────────────────────
// La usan la pantalla de Caja, el cierre y el comprobante, para que SIEMPRE den lo mismo.
// Ventas = las de ESTE turno (desde que se abrió la caja hasta que se cerró, o hasta ahora).
function resumenTurno(caja_id) {
  const caja = get(`SELECT * FROM caja WHERE id = ?`, [Number(caja_id)]);
  if (!caja) return null;
  const hasta = caja.closed_at || nowArgentina();
  const ventasTodas = all(
    `SELECT id, total, payment_method, cash_received, monto_mixto2, created_at, COALESCE(status,'completada') AS status
       FROM sales
      WHERE sucursal_id = ? AND created_at >= ? AND created_at <= ?
      ORDER BY id ASC`,
    [Number(caja.sucursal_id || 1), caja.opened_at, hasta]
  );
  const vigentes = pagos.vigentes(ventasTodas);
  const total = vigentes.reduce((a, v) => a + (Number(v.total) || 0), 0);
  // Efectivo real (en un pago mixto solo cuenta la parte cobrada en efectivo)
  const efectivoVentas = vigentes.reduce((a, v) => a + pagos.efectivoDe(v), 0);
  const porMetodo = pagos.agruparPorMetodo(ventasTodas)
    .map(m => ({ metodo: m.payment_method, total: m.total, cantidad: m.count }));
  const movimientos = all(`SELECT * FROM caja_movimientos WHERE caja_id = ? ORDER BY id ASC`, [caja.id]);
  const ingresos = movimientos.filter(m => m.tipo === 'ingreso').reduce((a, m) => a + Number(m.monto || 0), 0);
  const retiros  = movimientos.filter(m => m.tipo !== 'ingreso').reduce((a, m) => a + Number(m.monto || 0), 0);
  const apertura = Number(caja.monto_inicial || 0);
  const r2 = n => Math.round(n * 100) / 100;
  return {
    caja, apertura,
    ventasTodas, cantidad: vigentes.length, anuladas: ventasTodas.length - vigentes.length,
    total: r2(total), efectivoVentas: r2(efectivoVentas), porMetodo,
    movimientos, ingresos: r2(ingresos), retiros: r2(retiros),
    esperado: r2(apertura + efectivoVentas + ingresos - retiros),
  };
}

function close(user, sucursal_id = 1, monto_contado = null, extra = {}) {
  const cajaAbierta = get(
    `SELECT * FROM caja WHERE closed_at IS NULL AND sucursal_id = ?`,
    [Number(sucursal_id)]
  );

  if (!cajaAbierta) {
    return { ok: false, error: 'No hay caja abierta en esta sucursal' };
  }

  let rs = null;
  try { rs = resumenTurno(cajaAbierta.id); } catch (e) { rs = null; }
  const totalVentas = rs ? rs.total : 0;
  const efectivoEsperado = rs ? rs.esperado : Number(cajaAbierta.monto_inicial || 0);
  const contado = monto_contado != null && monto_contado !== '' ? Number(monto_contado) : null;
  const diferencia = contado != null ? Math.round((contado - efectivoEsperado) * 100) / 100 : null;
  const observacion = extra && extra.observacion ? String(extra.observacion).trim().slice(0, 500) : null;
  const fondo = extra && extra.fondo_siguiente != null && extra.fondo_siguiente !== '' && Number.isFinite(Number(extra.fondo_siguiente))
    ? Number(extra.fondo_siguiente) : null;

  run(
    `UPDATE caja
     SET closed_at = ?, closed_by = ?, total_sales = ?, status = 'cerrada', monto_final = ?, monto_contado = ?, diferencia = ?,
         observacion = ?, fondo_siguiente = ?
     WHERE id = ?`,
    [nowArgentina(), user, totalVentas, efectivoEsperado, contado, diferencia, observacion, fondo, cajaAbierta.id]
  );

  return { ok: true, caja_id: cajaAbierta.id, efectivoEsperado, contado, diferencia };
}

// Si la caja quedó abierta de un día para otro: { dias, desde } (dias >= 1); si no, null
function diasAbierta(caja_id) {
  const c = get(`SELECT opened_at, closed_at FROM caja WHERE id = ?`, [Number(caja_id)]);
  if (!c || c.closed_at || !c.opened_at) return null;
  const d1 = String(c.opened_at).slice(0, 10), d2 = nowArgentina().slice(0, 10);
  if (d1 >= d2) return null;
  const dias = Math.round((Date.parse(d2) - Date.parse(d1)) / 86400000);
  return { dias, desde: c.opened_at };
}

// ── Egresos de efectivo que vienen de otros módulos (ej. Gastos pagados en efectivo) ──
// Solo afectan a la caja ABIERTA: los turnos ya cerrados no se tocan nunca.
function registrarEgresoEfectivo({ sucursal_id = 1, monto, descripcion = '', categoria = 'gasto', origen = null, origen_id = null, usuario = null }) {
  const m = Math.round(Number(monto) * 100) / 100;
  if (!(m > 0)) return { ok: false, motivo: 'monto' };
  const caja = get(`SELECT * FROM caja WHERE closed_at IS NULL AND sucursal_id = ?`, [Number(sucursal_id || 1)]);
  if (!caja) return { ok: false, motivo: 'sin_caja' };
  if (origen && origen_id != null) {
    const ya = get(`SELECT id FROM caja_movimientos WHERE caja_id = ? AND origen = ? AND origen_id = ?`, [caja.id, origen, String(origen_id)]);
    if (ya) {
      run(`UPDATE caja_movimientos SET monto = ?, descripcion = ? WHERE id = ?`, [m, descripcion, ya.id]);
      return { ok: true, caja_id: caja.id, actualizado: true };
    }
  }
  run(
    `INSERT INTO caja_movimientos (caja_id, tipo, monto, descripcion, categoria, usuario, origen, origen_id, created_at) VALUES (?, 'retiro', ?, ?, ?, ?, ?, ?, ?)`,
    [caja.id, m, descripcion, categoria, usuario, origen, origen_id != null ? String(origen_id) : null, nowArgentina()]
  );
  return { ok: true, caja_id: caja.id };
}
function actualizarMovimientoOrigen(origen, origen_id, monto) {
  run(`UPDATE caja_movimientos SET monto = ? WHERE origen = ? AND origen_id = ? AND caja_id IN (SELECT id FROM caja WHERE closed_at IS NULL)`,
    [Math.round(Number(monto) * 100) / 100, origen, String(origen_id)]);
}
function quitarMovimientoOrigen(origen, origen_id) {
  const r = run(`DELETE FROM caja_movimientos WHERE origen = ? AND origen_id = ? AND caja_id IN (SELECT id FROM caja WHERE closed_at IS NULL)`, [origen, String(origen_id)]);
  return (r && r.changes) || 0;
}

// Registra un ingreso de efectivo en la caja ABIERTA de la sucursal (ej: cobro de una deuda).
// Si no hay caja abierta no hace nada y lo informa (ok:false) — no rompe el cobro.
function registrarIngreso(sucursal_id, monto, descripcion, extra = {}) {
  const cur = getCurrentCaja(sucursal_id);
  if (!cur.ok) return { ok: false, motivo: 'sin_caja_abierta' };
  const r = run(
    `INSERT INTO caja_movimientos (caja_id, tipo, monto, descripcion, categoria, usuario, origen, origen_id, created_at) VALUES (?, 'ingreso', ?, ?, ?, ?, ?, ?, ?)`,
    [cur.caja.id, Number(monto), descripcion || '', extra.categoria || null, extra.usuario || null,
     extra.origen || null, extra.origen_id != null ? String(extra.origen_id) : null, nowArgentina()]
  );
  return { ok: true, caja_id: cur.caja.id, id: r.lastInsertRowid };
}

function getMovimientos(caja_id) {
  return all(
    `SELECT * FROM caja_movimientos WHERE caja_id = ? ORDER BY id ASC`,
    [Number(caja_id)]
  );
}

function getHistorial(sucursal_id = null, limit = 50) {
  const where = sucursal_id ? `AND c.sucursal_id = ${Number(sucursal_id)}` : '';

  const rows = all(
    `SELECT c.*,
            COALESCE(su.nombre, 'Casa Central') AS sucursal_nombre
     FROM caja c
     LEFT JOIN sucursales su ON su.id = c.sucursal_id
     WHERE c.closed_at IS NOT NULL ${where}
     ORDER BY c.closed_at DESC
     LIMIT ?`,
    [limit]
  );

  return rows.map(r => ({
    ...r,
    opened_at: r.opened_at ? (parseSQLiteDate(r.opened_at)?.toISOString() || r.opened_at) : null,
    closed_at: r.closed_at ? (parseSQLiteDate(r.closed_at)?.toISOString() || r.closed_at) : null,
  }));
}

module.exports = {
  initCajaSchema,
  getNota,
  setNota,
  getCurrentCaja,
  getLastClosedCaja,
  getLowStockProducts,
  registrarIngreso,
  open,
  close,
  resumenTurno,
  registrarEgresoEfectivo, actualizarMovimientoOrigen, quitarMovimientoOrigen, diasAbierta,
  getMovimientos,
  getHistorial
};