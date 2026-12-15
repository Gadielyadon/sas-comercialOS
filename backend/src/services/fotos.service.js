// src/services/fotos.service.js
// Fotos de productos cargadas desde el celular (permiso "Fotos de productos").
// - Solo toca la columna "imagen" del producto: nunca nombre, precio ni stock.
// - Cada cambio queda en productos_fotos_hist con quién y cuándo, y la foto anterior
//   (si había) para poder deshacerlo.
const crypto = require('crypto');
const { get, all, run } = require('../db');

const MAX_BYTES = 2 * 1024 * 1024;   // una foto ya achicada en el celular pesa ~100-300 KB

function initSchema() {
  run(`CREATE TABLE IF NOT EXISTS productos_fotos_hist (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    sku              TEXT    NOT NULL,
    producto         TEXT,
    usuario_id       INTEGER,
    usuario          TEXT,
    imagen_anterior  TEXT,
    hash_nueva       TEXT,
    deshecha         INTEGER NOT NULL DEFAULT 0,
    deshecha_por     TEXT,
    created_at       TEXT    NOT NULL DEFAULT (datetime('now','localtime'))
  )`);
  run(`CREATE INDEX IF NOT EXISTS idx_fotos_hist_fecha ON productos_fotos_hist(created_at)`);
}
initSchema();

const hashDe = s => crypto.createHash('sha1').update(String(s || '')).digest('hex');
const urlFoto = (sku, v) => '/img/p/' + encodeURIComponent(sku) + (v ? '?v=' + v : '');

function _imagenOk(imagen) {
  if (typeof imagen !== 'string') return 'Falta la foto';
  const m = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(imagen);
  if (!m) return 'La foto tiene un formato que no se reconoce';
  if (Math.floor(m[2].length * 3 / 4) > MAX_BYTES) return 'La foto es demasiado pesada';
  return null;
}

// Lista para la pantalla de fotos: SOLO nombre, código y si tiene foto.
function listar({ q = '', filtro = 'sin', offset = 0, limit = 40 } = {}) {
  const lim = Math.max(1, Math.min(Number(limit) || 40, 100));
  const off = Math.max(0, Number(offset) || 0);
  const tiene = `(substr(COALESCE(imagen,''),1,5) = 'data:' OR substr(COALESCE(imagen,''),1,4) = 'http')`;
  const where = [], params = [];
  const texto = String(q || '').trim();
  if (texto) {
    const palabras = texto.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 6);
    palabras.forEach(w => { where.push(`(lower(name) LIKE ? OR lower(sku) LIKE ?)`); params.push('%' + w + '%', '%' + w + '%'); });
  }
  if (filtro === 'sin') where.push(`NOT ${tiene}`);
  else if (filtro === 'con') where.push(tiene);
  const w = where.length ? 'WHERE ' + where.join(' AND ') : '';
  // Coincidencia exacta de código primero (lo que pasa al escanear)
  const orden = texto ? `CASE WHEN sku = ? THEN 0 ELSE 1 END, ` : '';
  const ordenP = texto ? [texto] : [];
  const items = all(
    `SELECT sku, name, ${tiene} AS tiene, imagen_v FROM products ${w}
     ORDER BY ${orden} ${tiene} ASC, name COLLATE NOCASE ASC LIMIT ? OFFSET ?`,
    [...params, ...ordenP, lim, off]
  ).map(r => ({ sku: r.sku, nombre: r.name, tiene_foto: !!r.tiene, foto: r.tiene ? urlFoto(r.sku, r.imagen_v) : null }));
  const tot = get(`SELECT COUNT(*) AS total, SUM(CASE WHEN ${tiene} THEN 0 ELSE 1 END) AS sin_foto FROM products`) || {};
  const coinciden = get(`SELECT COUNT(*) AS n FROM products ${w}`, params) || {};
  return { items, total: tot.total || 0, sin_foto: tot.sin_foto || 0, coinciden: coinciden.n || 0, hay_mas: off + items.length < (coinciden.n || 0) };
}

function buscarCodigo(codigo) {
  const c = String(codigo || '').trim();
  if (!c) return null;
  const r = get(`SELECT sku, name, imagen_v, (substr(COALESCE(imagen,''),1,5) = 'data:' OR substr(COALESCE(imagen,''),1,4) = 'http') AS tiene FROM products WHERE sku = ?`, [c]);
  return r ? { sku: r.sku, nombre: r.name, tiene_foto: !!r.tiene, foto: r.tiene ? urlFoto(r.sku, r.imagen_v) : null } : null;
}

// Guarda la foto. Devuelve la URL nueva. Solo cambia la columna imagen.
function guardar(sku, imagen, usuario) {
  const err = _imagenOk(imagen);
  if (err) { const e = new Error(err); e.status = 400; throw e; }
  const prod = get(`SELECT sku, name, imagen FROM products WHERE sku = ?`, [String(sku)]);
  if (!prod) { const e = new Error('No se encontró ese producto'); e.status = 404; throw e; }
  run(`UPDATE products SET imagen = ? WHERE sku = ?`, [imagen, prod.sku]);
  run(`INSERT INTO productos_fotos_hist (sku, producto, usuario_id, usuario, imagen_anterior, hash_nueva) VALUES (?,?,?,?,?,?)`,
    [prod.sku, prod.name, usuario?.id || null, usuario?.nombre || usuario?.name || usuario?.username || null, prod.imagen || null, hashDe(imagen)]);
  try {
    require('./auditoria.service').registrar({
      tipo: 'foto_producto', usuario: usuario?.username || usuario?.nombre || null,
      detalle: (prod.imagen ? 'Cambió la foto de ' : 'Cargó la foto de ') + prod.name, entidad: prod.sku,
    });
  } catch (_) {}
  const v = get(`SELECT imagen_v FROM products WHERE sku = ?`, [prod.sku]);
  return { sku: prod.sku, foto: urlFoto(prod.sku, v && v.imagen_v), reemplazo: !!prod.imagen };
}

// Fotos cargadas (por defecto, hoy). Para quien administra.
function historial({ dias = 1 } = {}) {
  const d = Math.max(1, Math.min(Number(dias) || 1, 60));
  return all(
    `SELECT h.id, h.sku, h.producto, h.usuario, h.created_at, h.deshecha, h.deshecha_por,
            (h.imagen_anterior IS NOT NULL) AS tenia_anterior, h.hash_nueva, p.imagen_v,
            p.imagen AS actual
     FROM productos_fotos_hist h LEFT JOIN products p ON p.sku = h.sku
     WHERE date(h.created_at) > date('now','localtime', ?)
     ORDER BY h.id DESC LIMIT 300`, [`-${d} days`]
  ).map(r => ({
    id: r.id, sku: r.sku, producto: r.producto, usuario: r.usuario || '—', fecha: r.created_at,
    deshecha: !!r.deshecha, deshecha_por: r.deshecha_por || null, tenia_anterior: !!r.tenia_anterior,
    // Se puede deshacer si la foto que está puesta todavía es la que se cargó acá
    vigente: !r.deshecha && r.actual != null && hashDe(r.actual) === r.hash_nueva,
    foto: r.actual ? urlFoto(r.sku, r.imagen_v) : null,
  }));
}

function imagenAnterior(id) {
  const r = get(`SELECT imagen_anterior FROM productos_fotos_hist WHERE id = ?`, [Number(id)]);
  return r ? r.imagen_anterior : null;
}

// Vuelve a poner la foto que había antes (o deja el producto sin foto si no tenía).
function deshacer(id, usuario) {
  const h = get(`SELECT * FROM productos_fotos_hist WHERE id = ?`, [Number(id)]);
  if (!h) { const e = new Error('No se encontró ese cambio'); e.status = 404; throw e; }
  if (h.deshecha) { const e = new Error('Ese cambio ya se deshizo'); e.status = 409; throw e; }
  const p = get(`SELECT imagen, name FROM products WHERE sku = ?`, [h.sku]);
  if (!p) { const e = new Error('El producto ya no existe'); e.status = 404; throw e; }
  if (hashDe(p.imagen) !== h.hash_nueva) {
    const e = new Error('Después de esta foto se cargó otra. Deshacé primero la más nueva.'); e.status = 409; throw e;
  }
  run(`UPDATE products SET imagen = ? WHERE sku = ?`, [h.imagen_anterior || null, h.sku]);
  const quien = usuario?.nombre || usuario?.name || usuario?.username || null;
  run(`UPDATE productos_fotos_hist SET deshecha = 1, deshecha_por = ? WHERE id = ?`, [quien, h.id]);
  try {
    require('./auditoria.service').registrar({ tipo: 'foto_producto', usuario: usuario?.username || quien,
      detalle: 'Deshizo la foto de ' + (p.name || h.sku) + (h.usuario ? ' cargada por ' + h.usuario : ''), entidad: h.sku });
  } catch (_) {}
  return { ok: true, sin_foto: !h.imagen_anterior };
}

module.exports = { initSchema, listar, buscarCodigo, guardar, historial, deshacer, imagenAnterior, MAX_BYTES };
