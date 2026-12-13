const { get, all, run } = require('../db');
const existencias = require('./existencias.service');

function initPromoSchema() {
  try { run(`ALTER TABLE products ADD COLUMN price_promo REAL DEFAULT NULL`); } catch (_) {}
  try { run(`ALTER TABLE products ADD COLUMN en_promo INTEGER DEFAULT 0`); } catch (_) {}
  try { run(`ALTER TABLE products ADD COLUMN descripcion TEXT DEFAULT NULL`); } catch (_) {}
  try { run(`ALTER TABLE products ADD COLUMN sucursal_id INTEGER NOT NULL DEFAULT 1`); } catch (_) {}
  try { run(`ALTER TABLE products ADD COLUMN price_cost REAL DEFAULT NULL`); } catch (_) {}
  try { run(`ALTER TABLE products ADD COLUMN margen REAL DEFAULT NULL`); } catch (_) {}
  try { run(`ALTER TABLE products ADD COLUMN iva REAL DEFAULT 0`); } catch (_) {}
  try { run(`ALTER TABLE products ADD COLUMN precio_mas_iva INTEGER DEFAULT 0`); } catch (_) {}
  try { run(`ALTER TABLE products ADD COLUMN ieps REAL DEFAULT 0`); } catch (_) {}
  try { run(`ALTER TABLE products ADD COLUMN pesable INTEGER DEFAULT 0`); } catch (_) {}
  try { run(`ALTER TABLE products ADD COLUMN imagen TEXT DEFAULT NULL`); } catch (_) {}
  try { run(`ALTER TABLE products ADD COLUMN price_mayorista REAL DEFAULT NULL`); } catch (_) {}
  try { run(`ALTER TABLE products ADD COLUMN qty_mayorista INTEGER DEFAULT NULL`); } catch (_) {}
  try { run(`ALTER TABLE products ADD COLUMN venta_sin_stock INTEGER DEFAULT 0`); } catch (_) {}
  try { run(`ALTER TABLE products ADD COLUMN price_tarjeta REAL DEFAULT NULL`); } catch (_) {}
  // Precios por cantidad (escalones): JSON [{"min":5,"price":21000}, ...]
  try { run(`ALTER TABLE products ADD COLUMN price_tiers TEXT DEFAULT NULL`); } catch (_) {}
  // Vidriera digital: si el producto se muestra en el catálogo público (default: sí)
  try { run(`ALTER TABLE products ADD COLUMN publicar_vidriera INTEGER DEFAULT 1`); } catch (_) {}
  // Índice en sku para acelerar findBySku
  try { run(`CREATE INDEX IF NOT EXISTS idx_products_sku ON products(sku)`); } catch (_) {}
  try { initImagenVersion(); } catch (e) { console.warn('[products] imagen_v:', e.message); }
}

function toNumber(value, fallback = 0) {
  if (value === undefined || value === null || value === '') return fallback;
  const n = Number(value);
  return Number.isNaN(n) ? fallback : n;
}

function toNullableNumber(value) {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  return Number.isNaN(n) ? null : n;
}

function toBoolInt(value, fallback = 0) {
  if (value === undefined || value === null || value === '') return fallback;
  return Number(value) ? 1 : 0;
}

// Normaliza los escalones de precio por cantidad a un JSON válido y ordenado.
// Acepta un array [{min, price}] o un string JSON. Devuelve string JSON o null.
function toTiersJson(value) {
  if (value === undefined || value === null || value === '') return null;
  let arr = value;
  if (typeof value === 'string') {
    try { arr = JSON.parse(value); } catch (_) { return null; }
  }
  if (!Array.isArray(arr)) return null;
  const limpio = arr
    .map(t => ({ min: Number(t.min || t.cantidad || 0), price: Number(t.price || t.precio || 0) }))
    .filter(t => t.min > 0 && t.price > 0)
    .sort((a, b) => a.min - b.min);
  return limpio.length ? JSON.stringify(limpio) : null;
}

function baseSelect({ imagenLista = false } = {}) {
  return `
    SELECT
      id, sku, name, price,
      COALESCE(price_promo, NULL) AS price_promo,
      COALESCE(en_promo, 0) AS en_promo,
      COALESCE(descripcion, NULL) AS descripcion,
      stock, category, sucursal_id,
      COALESCE(price_cost, NULL) AS price_cost,
      COALESCE(margen, NULL) AS margen,
      COALESCE(iva, 0) AS iva,
      COALESCE(precio_mas_iva, 0) AS precio_mas_iva,
      COALESCE(ieps, 0) AS ieps,
      COALESCE(pesable, 0) AS pesable,
      ${imagenLista ? IMG_LISTA_SQL('') : 'COALESCE(imagen, NULL) AS imagen'},
      COALESCE(price_mayorista, NULL) AS price_mayorista,
      COALESCE(qty_mayorista, NULL) AS qty_mayorista,
      COALESCE(hay, 1) AS hay,
      COALESCE(venta_sin_stock, 0) AS venta_sin_stock,
      COALESCE(price_tarjeta, NULL) AS price_tarjeta,
      COALESCE(price_tiers, NULL) AS price_tiers,
      COALESCE(publicar_vidriera, 1) AS publicar_vidriera
    FROM products
  `;
}

function withPrecioEfectivo(row) {
  if (!row) return null;
  // Cada fila viene recién creada de la base (nadie más la usa), así que se le agrega el campo
  // directamente en vez de copiar las ~25 propiedades a un objeto nuevo en cada producto.
  // El resultado es idéntico (mismas propiedades, mismo orden, precio_efectivo al final).
  row.precio_efectivo = row.en_promo && row.price_promo ? row.price_promo : row.price;
  return row;
}

// ── Fotos de productos ───────────────────────────────────────
// Las fotos se guardan en la base como texto (data:image/...;base64). Mandarlas dentro de
// la LISTA de productos hacía que el punto de venta y el inventario descargaran todas las
// fotos juntas en cada visita (con 500 productos con foto: ~25 MB). Ahora la lista lleva un
// enlace corto (/img/p/SKU?v=...) y cada foto se descarga una vez y queda guardada en el
// navegador. La foto real en la base NO cambia.
// imagen_v: versión corta de la foto. La mantiene la propia base (triggers en initImagenVersion),
// así la lista no tiene que leer las fotos enteras para saber si cambiaron.
const IMG_LISTA_SQL = (a = '') => `
  CASE WHEN substr(${a}imagen, 1, 5) = 'data:' THEN NULL ELSE ${a}imagen END AS imagen,
  CASE WHEN substr(${a}imagen, 1, 5) = 'data:' THEN COALESCE(${a}imagen_v, 'x') END AS _img_v`;

function initImagenVersion() {
  const { db } = require('../db');
  try { db.exec(`ALTER TABLE products ADD COLUMN imagen_v TEXT`); } catch (_) {}
  db.exec(`
    CREATE TRIGGER IF NOT EXISTS trg_products_imagen_v_ins AFTER INSERT ON products
      WHEN NEW.imagen IS NOT NULL
      BEGIN UPDATE products SET imagen_v = lower(hex(randomblob(6))) WHERE rowid = NEW.rowid; END;
    CREATE TRIGGER IF NOT EXISTS trg_products_imagen_v_upd AFTER UPDATE OF imagen ON products
      WHEN NEW.imagen IS NOT OLD.imagen
      BEGIN UPDATE products SET imagen_v = lower(hex(randomblob(6))) WHERE rowid = NEW.rowid; END;
  `);
  db.exec(`UPDATE products SET imagen_v = lower(hex(randomblob(6))) WHERE imagen IS NOT NULL AND imagen_v IS NULL`);
}

function _hashCorto(t) {
  let h = 5381;
  for (let i = 0; i < t.length; i++) h = ((h << 5) + h + t.charCodeAt(i)) >>> 0;
  return h.toString(36);
}
function _conUrlImagen(p) {
  if (p && p._img_v != null) p.imagen = '/img/p/' + encodeURIComponent(p.sku) + '?v=' + _hashCorto(String(p._img_v));
  if (p) delete p._img_v;
  return p;
}
// Si al guardar llega el enlace corto en vez de la foto (porque la pantalla la tomó de la
// lista), se interpreta: mismo producto → la foto no cambia; otro producto (duplicar,
// variantes) → se copia la foto real de ese producto. Así nunca se pisa una foto con el enlace.
function _resolverImagen(imagen, skuDestino) {
  if (typeof imagen !== 'string' || !imagen.startsWith('/img/p/')) return imagen;
  let origen = imagen.slice(7).split('?')[0];
  try { origen = decodeURIComponent(origen); } catch (_) {}
  if (skuDestino != null && origen === String(skuDestino)) return undefined;
  const r = get(`SELECT imagen FROM products WHERE sku = ?`, [origen]);
  return r ? r.imagen : null;
}
// Foto completa de un producto (para /img/p/:sku)
function getImagen(sku) {
  const r = get(`SELECT imagen FROM products WHERE sku = ?`, [String(sku)]);
  return r ? r.imagen : null;
}

// ── Prepared statements para queries frecuentes ──────────────
let _stmtListAll = null;
let _stmtListSuc = null;
let _stmtFindSku = null;

function _getStmtListAll() {
  if (!_stmtListAll) _stmtListAll = require('../db').db.prepare(`${baseSelect({ imagenLista: true })} ORDER BY name ASC`);
  return _stmtListAll;
}
function _getStmtListSuc() {
  if (!_stmtListSuc) _stmtListSuc = require('../db').db.prepare(`${baseSelect()} WHERE sucursal_id = ? ORDER BY name ASC`);
  return _stmtListSuc;
}
function _getStmtFindSku() {
  if (!_stmtFindSku) _stmtFindSku = require('../db').db.prepare(`${baseSelect()} WHERE sku = ? LIMIT 1`);
  return _stmtFindSku;
}

function list(sucursal_id = null) {
  if (sucursal_id) {
    const rows = all(`
      SELECT p.id, p.sku, p.name, p.price,
        p.price_promo, COALESCE(p.en_promo,0) AS en_promo, p.descripcion,
        COALESCE(e.stock, 0) AS stock, p.category, p.sucursal_id,
        p.price_cost, p.margen, COALESCE(p.iva,0) AS iva, COALESCE(p.precio_mas_iva,0) AS precio_mas_iva, COALESCE(p.ieps,0) AS ieps,
        COALESCE(p.pesable,0) AS pesable, ${IMG_LISTA_SQL('p.')}, p.price_mayorista, p.qty_mayorista,
        COALESCE(p.hay,1) AS hay, COALESCE(p.venta_sin_stock,0) AS venta_sin_stock,
        p.price_tarjeta, p.price_tiers, e.stock_min
      FROM products p
      LEFT JOIN existencias e ON e.sku = p.sku AND e.sucursal_id = ?
      ORDER BY p.name ASC`, [Number(sucursal_id)]);
    return rows.map(r => withPrecioEfectivo(_conUrlImagen(r)));
  }
  return _getStmtListAll().all().map(r => withPrecioEfectivo(_conUrlImagen(r)));
}

function search(q, limit = 8, sucursal_id = null) {
  const term = `%${q}%`;
  const suc = sucursal_id ? `AND sucursal_id = ${Number(sucursal_id)}` : '';
  const rows = all(
    `${baseSelect()} WHERE (name LIKE ? OR sku LIKE ?) AND stock > 0 ${suc}
     ORDER BY CASE WHEN name LIKE ? THEN 0 ELSE 1 END, name ASC LIMIT ?`,
    [term, term, `${q}%`, limit]
  );
  return rows.map(withPrecioEfectivo);
}

function findBySku(sku, sucursal_id = null) {
  const p = _getStmtFindSku().get(String(sku));
  if (!p) return null;
  // Catálogo global: el producto existe en todas las sucursales.
  // El stock real viene de existencias para la sucursal pedida.
  if (sucursal_id) {
    p.stock = existencias.getStock(String(sku), Number(sucursal_id));
    p.stock_min = existencias.getStockMin(String(sku), Number(sucursal_id));
  }
  return withPrecioEfectivo(p);
}

function create({
  sku, name, price, category, stock,
  iva = 0, ieps = 0, pesable = 0,
  descripcion = null, sucursal_id = 1,
  price_cost = null, margen = null,
  price_promo = null, en_promo = 0,
  imagen = null, price_mayorista = null,
  qty_mayorista = null, venta_sin_stock = 0, hay = 1,
  price_tarjeta = null, price_tiers = null, publicar_vidriera = 1,
  stock_min = null, precio_mas_iva = 0,
}) {
  const suc = Number(sucursal_id || 1);
  run(
    `INSERT INTO products (
      sku, name, price, category, stock,
      iva, ieps, pesable, descripcion, sucursal_id,
      price_cost, margen, price_promo, en_promo, imagen,
      price_mayorista, qty_mayorista, venta_sin_stock, price_tarjeta, hay, price_tiers,
      publicar_vidriera, precio_mas_iva
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      String(sku), String(name), toNumber(price),
      category || null, toNumber(stock),
      toNumber(iva, 0), toNumber(ieps, 0), toBoolInt(pesable, 0),
      descripcion || null, suc,
      toNullableNumber(price_cost), toNullableNumber(margen),
      toNullableNumber(price_promo), toBoolInt(en_promo, 0),
      (_resolverImagen(imagen, null) ?? null) || null,
      toNullableNumber(price_mayorista), toNullableNumber(qty_mayorista),
      toBoolInt(venta_sin_stock, 0), toNullableNumber(price_tarjeta),
      hay !== undefined ? toBoolInt(hay, 1) : 1,
      toTiersJson(price_tiers),
      toBoolInt(publicar_vidriera, 1),
      toBoolInt(precio_mas_iva, 0),
    ]
  );
  // El alta crea la existencia del producto en su sucursal
  existencias.ensureRow(String(sku), suc, toNumber(stock));
  if (stock_min !== undefined && stock_min !== null && stock_min !== '') {
    existencias.setStockMin(String(sku), suc, stock_min);
  }
  // Una sola findBySku al final — sin verificación previa
  return findBySku(sku, suc);
}

function updateBySku(sku, fields, sucursal_id = null) {
  // Una sola findBySku para leer el estado actual
  const p = findBySku(sku, sucursal_id);
  if (!p) return null;

  const targetSucursal = fields.sucursal_id !== undefined && fields.sucursal_id !== null
    ? Number(fields.sucursal_id) : (p.sucursal_id || 1);

  const newSku = fields.sku !== undefined && fields.sku !== null && String(fields.sku).trim() !== ''
    ? String(fields.sku).trim() : String(sku);

  run(
    `UPDATE products SET
      sku = ?, name = ?, price = ?, category = ?, stock = ?,
      descripcion = ?, price_cost = ?, margen = ?,
      iva = ?, ieps = ?, pesable = ?,
      price_promo = ?, en_promo = ?,
      sucursal_id = ?, imagen = ?,
      price_mayorista = ?, qty_mayorista = ?, venta_sin_stock = ?,
      price_tarjeta = ?, hay = ?, price_tiers = ?, publicar_vidriera = ?,
      precio_mas_iva = ?
    WHERE sku = ? AND sucursal_id = ?`,
    [
      newSku,
      fields.name       !== undefined ? String(fields.name)                 : p.name,
      fields.price      !== undefined ? toNumber(fields.price)               : p.price,
      fields.category   !== undefined ? fields.category                      : p.category,
      fields.stock      !== undefined ? toNumber(fields.stock)               : p.stock,
      fields.descripcion!== undefined ? fields.descripcion                   : p.descripcion,
      fields.price_cost !== undefined ? toNullableNumber(fields.price_cost)  : p.price_cost,
      fields.margen     !== undefined ? toNullableNumber(fields.margen)      : p.margen,
      fields.iva        !== undefined ? toNumber(fields.iva, 0)              : toNumber(p.iva, 0),
      fields.ieps       !== undefined ? toNumber(fields.ieps, 0)             : toNumber(p.ieps, 0),
      fields.pesable    !== undefined ? toBoolInt(fields.pesable, 0)         : toBoolInt(p.pesable, 0),
      fields.price_promo!== undefined ? toNullableNumber(fields.price_promo) : p.price_promo,
      fields.en_promo   !== undefined ? toBoolInt(fields.en_promo, 0)        : toBoolInt(p.en_promo, 0),
      targetSucursal,
      (fields.imagen !== undefined && _resolverImagen(fields.imagen, sku) !== undefined) ? _resolverImagen(fields.imagen, sku) : p.imagen,
      fields.price_mayorista !== undefined ? toNullableNumber(fields.price_mayorista) : p.price_mayorista,
      fields.qty_mayorista   !== undefined ? toNullableNumber(fields.qty_mayorista)   : p.qty_mayorista,
      fields.venta_sin_stock !== undefined ? toBoolInt(fields.venta_sin_stock, 0)     : toBoolInt(p.venta_sin_stock, 0),
      fields.price_tarjeta   !== undefined ? toNullableNumber(fields.price_tarjeta)   : p.price_tarjeta,
      fields.hay             !== undefined ? toBoolInt(fields.hay, 1)                 : (p.hay != null ? toBoolInt(p.hay, 1) : 1),
      fields.price_tiers     !== undefined ? toTiersJson(fields.price_tiers)          : (p.price_tiers || null),
      fields.publicar_vidriera !== undefined ? toBoolInt(fields.publicar_vidriera, 1) : toBoolInt(p.publicar_vidriera, 1),
      fields.precio_mas_iva !== undefined ? toBoolInt(fields.precio_mas_iva, 0) : toBoolInt(p.precio_mas_iva, 0),
      String(sku),
      p.sucursal_id || 1,
    ]
  );

  // Si cambió el SKU, migrar las existencias y movimientos a la nueva clave
  if (newSku !== String(sku)) {
    try { run(`UPDATE existencias SET sku = ? WHERE sku = ?`, [newSku, String(sku)]); } catch (_) {}
    try { run(`UPDATE movimientos_stock SET sku = ? WHERE sku = ?`, [newSku, String(sku)]); } catch (_) {}
  }

  // Si se editó el stock, reflejarlo en existencias (la fuente de verdad por sucursal)
  if (fields.stock !== undefined) {
    existencias.setStock(newSku, targetSucursal, toNumber(fields.stock), { tipo: 'ajuste', motivo: 'Edición de producto' });
  }

  // Umbral de stock mínimo (para la alerta de "stock bajo") — vive en existencias
  if (fields.stock_min !== undefined) {
    existencias.setStockMin(newSku, targetSucursal, fields.stock_min);
  }

  // Una sola findBySku al final — sin segunda verificación
  return findBySku(newSku, targetSucursal);
}

// Asigna IVA en bloque, en UNA sola operación atómica (todo o nada).
// alcance: 'todos' (pisa el IVA de todos) | 'sinIva' (solo los que tienen IVA vacío o 0).
function bulkSetIva({ iva, alcance = 'todos', categoria = '' } = {}) {
  const { db } = require('../db');
  const valor = Number(iva);
  if (!Number.isFinite(valor) || valor < 0 || valor > 100) throw new Error('Alícuota de IVA inválida');
  const conds = [];
  const params = [valor];
  if (categoria) { conds.push('category = ?'); params.push(String(categoria)); }
  if (alcance === 'sinIva') conds.push('(iva IS NULL OR iva <= 0)');
  const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
  const r = db.prepare(`UPDATE products SET iva = ? ${where}`).run(...params);
  const restantes = db.prepare(`SELECT COUNT(*) AS n FROM products WHERE iva IS NULL OR iva <= 0`).get().n;
  return { actualizados: r.changes, sinIvaRestantes: restantes };
}

// Cambia la forma de cargar los precios de TODOS los productos (o de una categoría), de una sola vez.
//  modo 'mas_iva'  : el precio cargado pasa a ser el precio BASE y el sistema le suma el IVA.
//                    Cada precio (minorista, promo, mayorista, tarjeta, presupuesto y escalones)
//                    se multiplica por (1 + IVA/100). Solo se convierten los productos que todavía
//                    no están en este modo y que tienen IVA mayor a 0 (así no se aplica dos veces).
//  modo 'incluido' : vuelve a "IVA incluido". Los precios finales NO cambian.
function bulkSetModoPrecio({ modo, categoria = '' } = {}) {
  const { db } = require('../db');
  if (modo !== 'mas_iva' && modo !== 'incluido') throw new Error('Modo de precio inválido');
  const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
  const catSql = categoria ? ' AND category = ?' : '';
  const catParams = categoria ? [String(categoria)] : [];

  const tx = db.transaction(() => {
    if (modo === 'incluido') {
      const r = db.prepare(`UPDATE products SET precio_mas_iva = 0 WHERE COALESCE(precio_mas_iva,0) = 1${catSql}`).run(...catParams);
      return { convertidos: r.changes, sinIvaOmitidos: 0 };
    }
    const sinIva = db.prepare(`SELECT COUNT(*) AS n FROM products WHERE COALESCE(precio_mas_iva,0) = 0 AND COALESCE(iva,0) <= 0${catSql}`).get(...catParams).n;
    const rows = db.prepare(`SELECT id, iva, price, price_promo, price_mayorista, price_tarjeta, precio_presupuesto, price_tiers
                             FROM products WHERE COALESCE(precio_mas_iva,0) = 0 AND COALESCE(iva,0) > 0${catSql}`).all(...catParams);
    const upd = db.prepare(`UPDATE products SET price = ?, price_promo = ?, price_mayorista = ?, price_tarjeta = ?,
                            precio_presupuesto = ?, price_tiers = ?, precio_mas_iva = 1 WHERE id = ?`);
    for (const r of rows) {
      const f = 1 + (Number(r.iva) || 0) / 100;
      const m = (v) => (v === null || v === undefined) ? v : round2(Number(v) * f);
      let tiers = r.price_tiers;
      if (tiers) {
        try { tiers = JSON.stringify(JSON.parse(tiers).map(t => ({ ...t, price: round2(Number(t.price) * f) }))); } catch (_) {}
      }
      upd.run(m(r.price), m(r.price_promo), m(r.price_mayorista), m(r.price_tarjeta), m(r.precio_presupuesto), tiers, r.id);
    }
    return { convertidos: rows.length, sinIvaOmitidos: sinIva };
  });
  return tx();
}

function adjustStock(sku, delta, sucursal_id = null, opts = {}) {
  const suc = Number(sucursal_id || 1);
  const r = existencias.adjustStock(String(sku), suc, toNumber(delta), opts);
  if (r && r.error) return r;
  return findBySku(sku, suc);
}

function remove(sku, sucursal_id = null) {
  const p = findBySku(sku, sucursal_id);
  if (!p) return false;
  const r = run(
    `DELETE FROM products WHERE sku = ? AND sucursal_id = ?`,
    [String(sku), p.sucursal_id || 1]
  );
  return r.changes > 0;
}

function exportCsv(sucursal_id = null) {
  const rows = list(sucursal_id);
  const header = 'sku,name,price,price_mayorista,price_tarjeta,price_cost,stock,category,iva,ieps,pesable,qty_mayorista,vender_sin_control_de_stock,hay,descripcion';
  return [
    header,
    ...rows.map((r) =>
      [
        r.sku,
        `"${(r.name||'').replace(/"/g,'""')}"`,
        r.price ?? 0,
        r.price_mayorista ?? '',
        r.price_tarjeta ?? '',
        r.price_cost ?? '',
        r.stock ?? 0,
        r.category ?? '',
        r.iva ?? 0,
        r.ieps ?? 0,
        r.pesable ?? 0,
        r.qty_mayorista ?? '',
        r.venta_sin_stock ? 'SI' : 'NO',
        (r.hay == null || r.hay) ? 'SI' : 'NO',
        `"${(r.descripcion||'').replace(/"/g,'""')}"`,
      ].join(',')
    ),
  ].join('\n');
}

function exportXlsxData(sucursal_id = null) {
  const rows = list(sucursal_id);
  return rows.map(r => ({
    SKU:              r.sku,
    Nombre:           r.name,
    'Precio Minorista': r.price ?? 0,
    'Precio Mayorista': r.price_mayorista ?? '',
    'Precio Tarjeta':   r.price_tarjeta   ?? '',
    'Precio Costo':     r.price_cost      ?? '',
    'Cantidad Min. Mayorista': r.qty_mayorista ?? '',
    Stock:            r.stock ?? 0,
    Categoria:        r.category ?? '',
    IVA:              r.iva ?? 0,
    IEPS:             r.ieps ?? 0,
    Pesable:          r.pesable ? 'SI' : 'NO',
    'Vender sin control de stock': r.venta_sin_stock ? 'SI' : 'NO',
    Hay:              (r.hay == null || r.hay) ? 'SI' : 'NO',
    Descripcion:      r.descripcion ?? '',
    'En Promo':       r.en_promo ? 'SI' : 'NO',
    'Precio Promo':   r.price_promo ?? '',
  }));
}

// Productos en (o por debajo) de su stock mínimo. Usa el umbral configurado
// por producto (existencias.stock_min); si no se configuró ninguno, cae a
// un umbral genérico de 5 unidades para que la alerta siga sirviendo.
function listLowStock(limit = 10, sucursal_id = null) {
  const where = sucursal_id ? `AND e.sucursal_id = ${Number(sucursal_id)}` : '';
  return all(
    `SELECT p.sku, p.name, e.stock, e.stock_min
     FROM existencias e
     JOIN products p ON p.sku = e.sku
     WHERE e.stock <= COALESCE(e.stock_min, 5) ${where}
     ORDER BY (e.stock - COALESCE(e.stock_min, 5)) ASC
     LIMIT ?`,
    [limit]
  );
}

// Productos visibles en la vidriera digital pública de una sucursal:
// publicados, y con stock disponible (o venta sin control de stock activada).
function listVidriera(sucursal_id = 1) {
  const rows = list(sucursal_id);
  return rows.filter(p =>
    (p.hay == null || p.hay) &&
    (p.publicar_vidriera == null || p.publicar_vidriera) &&
    (p.venta_sin_stock || Number(p.stock) > 0)
  );
}

module.exports = {
  initPromoSchema, list, search, findBySku,
  create, updateBySku, bulkSetIva, bulkSetModoPrecio, adjustStock, remove,
  exportCsv, exportXlsxData, listLowStock, listVidriera, getImagen, initImagenVersion,
};