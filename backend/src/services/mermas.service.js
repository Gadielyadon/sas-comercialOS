// src/services/mermas.service.js
// ─────────────────────────────────────────────────────────────────────────────
// Merma y Consumo propio.
//
// Toda salida de mercadería que NO es una venta:
//   • merma          → se perdió (vencido, roto, robo/faltante, otro)
//   • consumo_propio → lo usó el dueño/empleados, muestras, regalos, uso interno
//
// El stock sigue viviendo en `existencias`. Acá se descuenta con
// existencias.adjustStock (queda en movimientos_stock y en Auditoría, y gasta
// primero lo que vence antes si el producto tiene lotes). Además se guarda un
// registro propio en `mermas` con el precio y el costo del momento, para poder
// decir cuánta plata se fue en cada período.
// ─────────────────────────────────────────────────────────────────────────────
const { db, get, all, run } = require('../db');
const existencias = require('./existencias.service');

const TIPOS = {
  merma:          { label: 'Merma',          motivos: ['Vencido', 'Roto / dañado', 'Robo / faltante', 'Otro'] },
  consumo_propio: { label: 'Consumo propio', motivos: ['Consumo del dueño', 'Consumo del personal', 'Muestra / degustación', 'Regalo / obsequio', 'Uso interno del local', 'Otro'] },
};

let _listo = false;
function ensureSchema() {
  if (_listo) return;
  run(`CREATE TABLE IF NOT EXISTS mermas (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    sku           TEXT    NOT NULL,
    sucursal_id   INTEGER NOT NULL DEFAULT 1,
    tipo          TEXT    NOT NULL,          -- merma | consumo_propio
    motivo        TEXT    NOT NULL,
    cantidad      REAL    NOT NULL,
    precio_unit   REAL    NOT NULL DEFAULT 0, -- precio de venta al momento
    costo_unit    REAL,                       -- costo al momento (puede ser null)
    nota          TEXT,
    usuario       TEXT,
    created_at    TEXT    NOT NULL DEFAULT (datetime('now','localtime')),
    anulado_at    TEXT,
    anulado_por   TEXT
  )`);
  run(`CREATE INDEX IF NOT EXISTS idx_mermas_suc_fecha ON mermas (sucursal_id, created_at)`);
  run(`CREATE INDEX IF NOT EXISTS idx_mermas_sku ON mermas (sku)`);
  _listo = true;
}

const num = (v, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
const r2  = n => Math.round(n * 100) / 100;
const r3  = n => Math.round(n * 1000) / 1000;

// ── Registrar una merma o un consumo propio (descuenta stock) ───────────────
function registrar({ sku, cantidad, tipo, motivo, nota, sucursal_id = 1, usuario = null } = {}) {
  ensureSchema();
  if (!TIPOS[tipo]) throw new Error('Elegí si es merma o consumo propio');
  const cant = r3(num(cantidad, NaN));
  if (!Number.isFinite(cant) || cant <= 0) throw new Error('La cantidad tiene que ser mayor a cero');
  const prod = get(`SELECT sku, name, price, price_cost FROM products WHERE sku = ?`, [String(sku || '')]);
  if (!prod) throw new Error('Producto no encontrado');
  const mot = String(motivo || '').trim().slice(0, 80) || TIPOS[tipo].motivos[TIPOS[tipo].motivos.length - 1];
  const suc = Number(sucursal_id) || 1;

  return db.transaction(() => {
    const r = existencias.adjustStock(prod.sku, suc, -cant, {
      tipo, motivo: `${TIPOS[tipo].label}: ${mot}`, usuario,
    });
    if (r.error) throw new Error(r.error);        // "Stock insuficiente. Disponible: X"
    const ins = run(
      `INSERT INTO mermas (sku, sucursal_id, tipo, motivo, cantidad, precio_unit, costo_unit, nota, usuario)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [prod.sku, suc, tipo, mot, cant, num(prod.price), prod.price_cost == null ? null : num(prod.price_cost),
       nota ? String(nota).trim().slice(0, 300) : null, usuario]
    );
    return { id: Number(ins.lastInsertRowid), sku: prod.sku, name: prod.name, cantidad: cant, stock: r.stock };
  })();
}

// ── Anular un registro (devuelve las unidades al stock) ─────────────────────
function anular(id, { usuario = null } = {}) {
  ensureSchema();
  const m = get(`SELECT * FROM mermas WHERE id = ?`, [Number(id)]);
  if (!m) throw new Error('Registro no encontrado');
  if (m.anulado_at) throw new Error('Este registro ya estaba anulado');
  db.transaction(() => {
    const r = existencias.adjustStock(m.sku, m.sucursal_id, m.cantidad, {
      tipo: 'ajuste', motivo: `Anulación de ${TIPOS[m.tipo] ? TIPOS[m.tipo].label.toLowerCase() : m.tipo} #${m.id}`, usuario,
    });
    if (r.error) throw new Error(r.error);
    run(`UPDATE mermas SET anulado_at = datetime('now','localtime'), anulado_por = ? WHERE id = ?`, [usuario, m.id]);
  })();
  return { ok: true, id: m.id, unidades: m.cantidad };
}

// ── Listado + resumen del período ───────────────────────────────────────────
// desde / hasta: 'YYYY-MM-DD' (inclusive). tipo: null | merma | consumo_propio
function listar({ sucursal_id = 1, desde = null, hasta = null, tipo = null } = {}) {
  ensureSchema();
  const where = [`m.sucursal_id = ?`];
  const args  = [Number(sucursal_id)];
  if (desde) { where.push(`date(m.created_at) >= ?`); args.push(String(desde)); }
  if (hasta) { where.push(`date(m.created_at) <= ?`); args.push(String(hasta)); }
  if (tipo && TIPOS[tipo]) { where.push(`m.tipo = ?`); args.push(tipo); }

  const items = all(
    `SELECT m.id, m.sku, p.name, p.category, m.tipo, m.motivo, m.cantidad, m.precio_unit, m.costo_unit,
            m.nota, m.usuario, m.created_at, m.anulado_at, m.anulado_por
     FROM mermas m LEFT JOIN products p ON p.sku = m.sku
     WHERE ${where.join(' AND ')}
     ORDER BY m.id DESC LIMIT 1000`, args
  ).map(f => ({
    ...f,
    valor_venta: r2(num(f.cantidad) * num(f.precio_unit)),
    valor_costo: f.costo_unit == null ? null : r2(num(f.cantidad) * num(f.costo_unit)),
  }));

  const vacio = () => ({ registros: 0, unidades: 0, venta: 0, costo: 0, costo_completo: true });
  const resumen = { merma: vacio(), consumo_propio: vacio(), total: vacio() };
  const porMotivo = {};
  const porProducto = {};
  for (const f of items) {
    if (f.anulado_at) continue;
    for (const k of [f.tipo, 'total']) {
      const r = resumen[k]; if (!r) continue;
      r.registros++; r.unidades = r3(r.unidades + num(f.cantidad));
      r.venta = r2(r.venta + f.valor_venta);
      if (f.valor_costo == null) r.costo_completo = false; else r.costo = r2(r.costo + f.valor_costo);
    }
    const km = f.tipo + '|' + f.motivo;
    (porMotivo[km] = porMotivo[km] || { tipo: f.tipo, motivo: f.motivo, registros: 0, unidades: 0, venta: 0 });
    porMotivo[km].registros++; porMotivo[km].unidades = r3(porMotivo[km].unidades + num(f.cantidad)); porMotivo[km].venta = r2(porMotivo[km].venta + f.valor_venta);
    const kp = f.sku;
    (porProducto[kp] = porProducto[kp] || { sku: f.sku, name: f.name || f.sku, unidades: 0, venta: 0 });
    porProducto[kp].unidades = r3(porProducto[kp].unidades + num(f.cantidad)); porProducto[kp].venta = r2(porProducto[kp].venta + f.valor_venta);
  }
  return {
    items, resumen,
    porMotivo: Object.values(porMotivo).sort((a, b) => b.venta - a.venta),
    topProductos: Object.values(porProducto).sort((a, b) => b.venta - a.venta).slice(0, 5),
  };
}

module.exports = { TIPOS, ensureSchema, registrar, anular, listar };
