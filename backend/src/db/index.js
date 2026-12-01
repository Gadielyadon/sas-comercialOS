// src/db/index.js
const fs   = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

// DB_PATH es opcional (lo usan las pruebas automáticas para no tocar la base real).
// Si no está definida, se usa la base de siempre.
const dbPath     = process.env.DB_PATH || path.join(__dirname, 'database.sqlite');
const schemaPath = path.join(__dirname, 'schema.sql');

const db = new Database(dbPath);

// ── Optimizaciones SQLite para producción ─────────────────────
// DELETE mode: más seguro en VPS — evita corrupción si el servidor
// se reinicia abruptamente (WAL deja archivos -wal/-shm huérfanos)
db.pragma('journal_mode = DELETE');
// Sync FULL: garantiza que cada write quede en disco antes de continuar
db.pragma('synchronous = FULL');
// Cache de 8MB en memoria
db.pragma('cache_size = -8000');
// Temp tables en memoria
db.pragma('temp_store = MEMORY');
// Claves foráneas activas
db.pragma('foreign_keys = ON');

// Schema al iniciar
const schemaSql = fs.readFileSync(schemaPath, 'utf8');
db.exec(schemaSql);

// ── Migración stock por sucursal/depósito (idempotente y no destructiva) ──
// 1) Marcar cada lugar como sucursal o depósito
try { db.exec(`ALTER TABLE sucursales ADD COLUMN tipo TEXT NOT NULL DEFAULT 'sucursal'`); } catch (_) {}
// 2) Pasar el stock actual de cada producto a su sucursal (solo crea filas faltantes; nunca pisa)
try {
  db.exec(`INSERT OR IGNORE INTO existencias (sku, sucursal_id, stock)
           SELECT sku, sucursal_id, stock FROM products`);
} catch (_) {}

// ── Índices por fecha ──────────────────────────────────────────
// Casi todos los reportes filtran con DATE(created_at). Un índice común sobre created_at
// no sirve para eso; uno sobre la expresión DATE(created_at) sí: las consultas son las mismas
// pero buscan directo en el período en lugar de recorrer toda la tabla. (Idempotente.)
for (const [tabla, idx] of [['sales', 'idx_sales_fecha'], ['movimientos_stock', 'idx_mov_fecha'], ['cuenta_corriente', 'idx_cc_fecha']]) {
  try { db.exec(`CREATE INDEX IF NOT EXISTS ${idx} ON ${tabla}(DATE(created_at))`); } catch (_) {}
}

// ── Estadísticas para el planificador de SQLite ────────────────
// Sin estadísticas, SQLite adivina cómo recorrer las tablas y a veces elige mal (por ejemplo,
// leer todo el historial de ventas para un reporte de un solo mes). PRAGMA optimize es la forma
// oficial y liviana de mantenerlas al día: solo analiza lo que cambió, mirando una muestra.
// No cambia ningún resultado, solo hace que las consultas elijan mejor su camino.
function optimizar() {
  try { db.pragma('analysis_limit = 1000'); db.pragma('optimize'); } catch (_) {}
}
optimizar();

// ── Helpers ────────────────────────────────────────────────────
// Preparar una consulta (que SQLite la analice) cuesta más que ejecutarla. Se guardan las
// sentencias ya preparadas para reutilizarlas: mismo resultado, menos trabajo por pedido.
// Tope de 500: si alguna consulta se arma con texto variable, no puede crecer sin límite.
const _stmts = new Map();
const _STMTS_MAX = 500;
function stmt(sql) {
  let st = _stmts.get(sql);
  if (!st) {
    st = db.prepare(sql);                       // si el SQL está mal, falla acá igual que antes (y no se guarda)
    if (_stmts.size >= _STMTS_MAX) _stmts.clear();
    _stmts.set(sql, st);
  }
  return st;
}

function all(sql, params = []) {
  return stmt(sql).all(params);
}

function get(sql, params = []) {
  return stmt(sql).get(params);
}

function run(sql, params = []) {
  return stmt(sql).run(params);
}

module.exports = { all, get, run, db, dbPath, optimizar };