const { get, all, run } = require('../db');

// ─────────────────────────────────────────────────────────────
// INIT — crea tablas si no existen
// ─────────────────────────────────────────────────────────────
function initPresupuestosSchema() {
  run(`CREATE TABLE IF NOT EXISTS presupuestos (
    id                 INTEGER PRIMARY KEY AUTOINCREMENT,
    numero             TEXT    NOT NULL UNIQUE,
    cliente_nombre     TEXT    NOT NULL DEFAULT '',
    cliente_cuit       TEXT,
    cliente_email      TEXT,
    cliente_tel        TEXT,
    condicion_pago     TEXT    DEFAULT 'Contado',
    condicion_pago_obs TEXT,
    validez_dias       INTEGER DEFAULT NULL,
    notas              TEXT,
    subtotal           REAL    NOT NULL DEFAULT 0,
    descuento_pct      REAL    NOT NULL DEFAULT 0,
    descuento_monto    REAL    NOT NULL DEFAULT 0,
    total              REAL    NOT NULL DEFAULT 0,
    estado             TEXT    NOT NULL DEFAULT 'Borrador' CHECK(estado IN ('Borrador','Enviado','Aprobado','Rechazado')),
    sucursal_id        INTEGER NOT NULL DEFAULT 1,
    user_id            INTEGER,
    created_at         TEXT    NOT NULL DEFAULT (datetime('now','localtime')),
    updated_at         TEXT    NOT NULL DEFAULT (datetime('now','localtime'))
  )`);

  run(`CREATE TABLE IF NOT EXISTS presupuesto_items (
    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
    presupuesto_id      INTEGER NOT NULL REFERENCES presupuestos(id) ON DELETE CASCADE,
    tipo                TEXT    NOT NULL DEFAULT 'producto' CHECK(tipo IN ('producto','servicio','custom')),
    sku                 TEXT,
    nombre              TEXT    NOT NULL,
    descripcion         TEXT,
    cantidad            REAL    NOT NULL DEFAULT 1,
    precio_unitario     REAL    NOT NULL DEFAULT 0,
    descuento_item_pct  REAL    NOT NULL DEFAULT 0,
    pct_iva             REAL    DEFAULT NULL,
    subtotal            REAL    NOT NULL DEFAULT 0
  )`);

  run(`CREATE TABLE IF NOT EXISTS presupuesto_catalogo (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    nombre      TEXT    NOT NULL,
    descripcion TEXT,
    precio      REAL    NOT NULL DEFAULT 0,
    unidad      TEXT    DEFAULT 'unidad',
    activo      INTEGER NOT NULL DEFAULT 1,
    created_at  TEXT    NOT NULL DEFAULT (datetime('now','localtime'))
  )`);

  // ── Migración: si presupuesto_items tiene 'name NOT NULL' (versión vieja)
  // la recrea con la estructura nueva sin perder datos
  try {
    const cols = all(`PRAGMA table_info(presupuesto_items)`);
    const nameCol = cols.find(c => c.name === 'name');
    if (nameCol && nameCol.notnull === 1) {
      run(`CREATE TABLE presupuesto_items_new (
        id                  INTEGER PRIMARY KEY AUTOINCREMENT,
        presupuesto_id      INTEGER NOT NULL REFERENCES presupuestos(id) ON DELETE CASCADE,
        tipo                TEXT    DEFAULT 'producto',
        sku                 TEXT,
        name                TEXT,
        nombre              TEXT,
        descripcion         TEXT,
        cantidad            REAL    DEFAULT 1,
        qty                 REAL    DEFAULT 1,
        price               REAL    DEFAULT 0,
        precio_unitario     REAL    DEFAULT 0,
        descuento_item_pct  REAL    DEFAULT 0,
        pct_iva             REAL    DEFAULT NULL,
        subtotal            REAL    DEFAULT 0
      )`);
      run(`INSERT INTO presupuesto_items_new
           SELECT id, presupuesto_id, tipo, sku, name, nombre, descripcion,
                  cantidad, qty, price, precio_unitario, descuento_item_pct, pct_iva, subtotal
           FROM presupuesto_items`);
      run(`DROP TABLE presupuesto_items`);
      run(`ALTER TABLE presupuesto_items_new RENAME TO presupuesto_items`);
    }
  } catch (e) {}

  // ── Migraciones seguras — no rompen si la columna ya existe ──
  // presupuesto_items
  try { run(`ALTER TABLE presupuesto_items ADD COLUMN pct_iva REAL DEFAULT NULL`); } catch (e) {}
  try { run(`ALTER TABLE presupuesto_items ADD COLUMN descuento_item_pct REAL DEFAULT 0`); } catch (e) {}
  try { run(`ALTER TABLE presupuesto_items ADD COLUMN tipo TEXT DEFAULT 'producto'`); } catch (e) {}
  try { run(`ALTER TABLE presupuesto_items ADD COLUMN sku TEXT`); } catch (e) {}
  try { run(`ALTER TABLE presupuesto_items ADD COLUMN nombre TEXT`); } catch (e) {}
  try { run(`ALTER TABLE presupuesto_items ADD COLUMN descripcion TEXT`); } catch (e) {}
  try { run(`ALTER TABLE presupuesto_items ADD COLUMN cantidad REAL DEFAULT 1`); } catch (e) {}
  try { run(`ALTER TABLE presupuesto_items ADD COLUMN precio_unitario REAL DEFAULT 0`); } catch (e) {}
  try { run(`ALTER TABLE presupuesto_items ADD COLUMN subtotal REAL DEFAULT 0`); } catch (e) {}
  // Unidad de medida del ítem (Litro, m², cm). Vacío = unidad, como siempre
  try { run(`ALTER TABLE presupuesto_items ADD COLUMN unidad TEXT`); } catch (e) {}
  // presupuestos
  try { run(`ALTER TABLE presupuestos ADD COLUMN condicion_pago_obs TEXT`); } catch (e) {}
  try { run(`ALTER TABLE presupuestos ADD COLUMN cliente_nombre TEXT`); } catch (e) {}
  try { run(`ALTER TABLE presupuestos ADD COLUMN cliente_cuit TEXT`); } catch (e) {}
  try { run(`ALTER TABLE presupuestos ADD COLUMN cliente_email TEXT`); } catch (e) {}
  try { run(`ALTER TABLE presupuestos ADD COLUMN cliente_tel TEXT`); } catch (e) {}
  try { run(`ALTER TABLE presupuestos ADD COLUMN cliente_telefono TEXT`); } catch (e) {}
  try { run(`ALTER TABLE presupuestos ADD COLUMN cliente_direccion TEXT`); } catch (e) {}
  try { run(`ALTER TABLE presupuestos ADD COLUMN cliente_localidad TEXT`); } catch (e) {}
  try { run(`ALTER TABLE presupuestos ADD COLUMN condicion_pago TEXT DEFAULT 'Contado'`); } catch (e) {}
  try { run(`ALTER TABLE presupuestos ADD COLUMN validez_dias INTEGER`); } catch (e) {}
  try { run(`ALTER TABLE presupuestos ADD COLUMN notas TEXT`); } catch (e) {}
  try { run(`ALTER TABLE presupuestos ADD COLUMN subtotal REAL DEFAULT 0`); } catch (e) {}
  try { run(`ALTER TABLE presupuestos ADD COLUMN descuento_pct REAL DEFAULT 0`); } catch (e) {}
  try { run(`ALTER TABLE presupuestos ADD COLUMN descuento_monto REAL DEFAULT 0`); } catch (e) {}
  try { run(`ALTER TABLE presupuestos ADD COLUMN total_iva REAL DEFAULT 0`); } catch (e) {}
  try { run(`ALTER TABLE presupuestos ADD COLUMN estado TEXT DEFAULT 'Borrador'`); } catch (e) {}
  try { run(`ALTER TABLE presupuestos ADD COLUMN sucursal_id INTEGER DEFAULT 1`); } catch (e) {}
  try { run(`ALTER TABLE presupuestos ADD COLUMN user_id INTEGER`); } catch (e) {}
  // Recargo general (%) que se funde en el precio de cada ítem, sin línea discriminada
  try { run(`ALTER TABLE presupuestos ADD COLUMN ajuste_pct REAL DEFAULT 0`); } catch (e) {}
  // Condición IVA del cliente (Consumidor Final / Responsable Inscripto / Monotributista / Exento)
  try { run(`ALTER TABLE presupuestos ADD COLUMN cliente_cond_iva TEXT DEFAULT 'Consumidor Final'`); } catch (e) {}
  // products
  try { run(`ALTER TABLE products ADD COLUMN precio_presupuesto REAL DEFAULT NULL`); } catch (e) {}
  // v3.8 — cliente vinculado, cómo se maneja el IVA y lista de precios usada
  try { run(`ALTER TABLE presupuestos ADD COLUMN cliente_id INTEGER`); } catch (e) {}
  try { run(`ALTER TABLE presupuestos ADD COLUMN iva_modo TEXT`); } catch (e) {}       // sin | suma | incluido
  try { run(`ALTER TABLE presupuestos ADD COLUMN iva_pct REAL`); } catch (e) {}
  try { run(`ALTER TABLE presupuestos ADD COLUMN lista_precio TEXT`); } catch (e) {}   // minorista | mayorista
  try { run(`CREATE INDEX IF NOT EXISTS idx_ppto_items_sku ON presupuesto_items(sku)`); } catch (e) {}

  // Memoria de ítems cargados a mano: se guardan solos al guardar un presupuesto/remito
  const existia = !!get(`SELECT name FROM sqlite_master WHERE type='table' AND name='presupuesto_items_memoria'`);
  run(`CREATE TABLE IF NOT EXISTS presupuesto_items_memoria (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    nombre       TEXT    NOT NULL,
    nombre_norm  TEXT    NOT NULL UNIQUE,
    descripcion  TEXT,
    precio       REAL,
    unidad       TEXT,
    usos         INTEGER NOT NULL DEFAULT 1,
    updated_at   TEXT    NOT NULL DEFAULT (datetime('now','localtime'))
  )`);
  if (!existia) {
    // Primera vez: se arma con los ítems a mano de los presupuestos que ya existen
    try {
      const viejos = all(`SELECT nombre, descripcion, precio_unitario, unidad FROM presupuesto_items
                           WHERE (sku IS NULL OR sku = '') AND COALESCE(tipo,'custom') <> 'producto'
                             AND nombre IS NOT NULL AND TRIM(nombre) <> '' ORDER BY id ASC`);
      recordarItems(viejos.map(v => ({ nombre: v.nombre, descripcion: v.descripcion, precio_unitario: v.precio_unitario, unidad: v.unidad })));
    } catch (e) {}
  }
}


// ─────────────────────────────────────────────────────────────
// MEMORIA DE ÍTEMS CARGADOS A MANO
// ─────────────────────────────────────────────────────────────
const U = require('../public/js/unidades');
const normNombre = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();

// items: [{ nombre, descripcion, precio_unitario, unidad }] — conPrecio=false para remitos (no pisa el precio)
function recordarItems(items = [], { conPrecio = true } = {}) {
  for (const it of items) {
    const nombre = String(it.nombre || '').replace(/\s+/g, ' ').trim();
    const n = normNombre(nombre);
    if (!n || n.length < 2) continue;
    const precio = conPrecio && it.precio_unitario !== undefined && it.precio_unitario !== null && it.precio_unitario !== '' ? Number(it.precio_unitario) : null;
    const unidad = U.normalizar(it.unidad);
    try {
      const ya = get(`SELECT id FROM presupuesto_items_memoria WHERE nombre_norm = ?`, [n]);
      if (ya) {
        run(`UPDATE presupuesto_items_memoria SET nombre = ?, usos = usos + 1,
               descripcion = COALESCE(NULLIF(?, ''), descripcion),
               precio = COALESCE(?, precio),
               unidad = CASE WHEN ? <> '' THEN ? ELSE unidad END,
               updated_at = datetime('now','localtime') WHERE id = ?`,
          [nombre, it.descripcion || '', Number.isFinite(precio) ? precio : null, unidad, unidad, ya.id]);
      } else {
        run(`INSERT INTO presupuesto_items_memoria (nombre, nombre_norm, descripcion, precio, unidad) VALUES (?,?,?,?,?)`,
          [nombre, n, it.descripcion || null, Number.isFinite(precio) ? precio : null, unidad || null]);
      }
    } catch (e) { /* no frena el guardado del presupuesto */ }
  }
}

function listMemoria() {
  try {
    return all(`SELECT id, nombre, descripcion, precio, unidad, usos, updated_at FROM presupuesto_items_memoria ORDER BY updated_at DESC LIMIT 3000`);
  } catch (e) { return []; }
}
function borrarMemoria(id) { run(`DELETE FROM presupuesto_items_memoria WHERE id = ?`, [Number(id)]); return { ok: true }; }

// Ítems a mano de un presupuesto (sin código de Inventario y que no vienen del catálogo)
function itemsAMano(items) {
  return (items || []).filter(i => !i.sku && (i.tipo || 'custom') === 'custom');
}

// ─────────────────────────────────────────────────────────────
// CLIENTE: guardarlo en Clientes / vincularlo
//   - cliente_id elegido del buscador → se vincula y se completan los datos que le faltaban
//   - guardar=true sin cliente_id → si ya existe (CUIT o nombre) se vincula; si no, se crea
// ─────────────────────────────────────────────────────────────
function vincularCliente(d, { cliente_id = null, guardar = false } = {}) {
  const nombre = String(d.cliente_nombre || '').trim();
  if (!nombre || nombre.toLowerCase() === 'sin nombre' || nombre.toLowerCase() === 'consumidor final') return null;
  const clientes = require('./clientes.service');
  let c = null;
  if (Number(cliente_id) > 1) c = clientes.findById(Number(cliente_id));
  if (!c && guardar) {
    const sug = clienteSugerido({ cliente_nombre: nombre, cliente_cuit: d.cliente_cuit });
    if (sug) c = clientes.findById(sug.id);
  }
  if (!c && guardar) {
    c = clientes.create({
      nombre, documento: d.cliente_cuit || null, telefono: d.cliente_tel || null, email: d.cliente_email || null,
      direccion: d.cliente_direccion || null, localidad: d.cliente_localidad || null, cond_iva: d.cliente_cond_iva || null,
    });
    return c ? c.id : null;
  }
  if (!c) return null;
  // Completar solo lo que el cliente no tenía (no se pisa lo que ya estaba cargado)
  const campos = { documento: d.cliente_cuit, telefono: d.cliente_tel, email: d.cliente_email,
                   direccion: d.cliente_direccion, localidad: d.cliente_localidad, cond_iva: d.cliente_cond_iva };
  for (const [col, val] of Object.entries(campos)) {
    const v = String(val || '').trim();
    if (!v || (col === 'cond_iva' && v === 'Consumidor Final')) continue;
    try { run(`UPDATE clientes SET ${col} = ? WHERE id = ? AND (${col} IS NULL OR TRIM(${col}) = '')`, [v, c.id]); } catch (e) {}
  }
  return c.id;
}

// Buscador de clientes del formulario: Clientes + los nombres usados en presupuestos/remitos viejos
function buscarClientes(q = '', limit = 10) {
  const term = `%${String(q).trim()}%`;
  const out = [];
  const vistos = new Set();
  try {
    all(`SELECT id, nombre, documento, telefono, email, direccion, localidad, cond_iva FROM clientes
          WHERE id <> 1 AND (nombre LIKE ? OR COALESCE(documento,'') LIKE ?)
          ORDER BY CASE WHEN nombre LIKE ? THEN 0 ELSE 1 END, nombre LIMIT ?`, [term, term, `${String(q).trim()}%`, limit])
      .forEach(c => { vistos.add(normNombre(c.nombre)); out.push({ origen: 'cliente', ...c }); });
  } catch (e) {}
  if (out.length < limit) {
    try {
      const prev = all(`SELECT cliente_nombre AS nombre, cliente_cuit AS documento, cliente_tel AS telefono, cliente_email AS email,
                               cliente_direccion AS direccion, cliente_localidad AS localidad, cliente_cond_iva AS cond_iva, MAX(id) AS ult
                          FROM presupuestos WHERE cliente_nombre LIKE ? OR COALESCE(cliente_cuit,'') LIKE ?
                         GROUP BY LOWER(TRIM(cliente_nombre)) ORDER BY ult DESC LIMIT 30`, [term, term]);
      for (const p of prev) {
        const n = normNombre(p.nombre);
        if (!n || n === 'sin nombre' || vistos.has(n)) continue;
        vistos.add(n);
        out.push({ origen: 'presupuesto', id: null, nombre: p.nombre, documento: p.documento, telefono: p.telefono, email: p.email,
                   direccion: p.direccion, localidad: p.localidad, cond_iva: p.cond_iva });
        if (out.length >= limit) break;
      }
    } catch (e) {}
  }
  return out;
}

// IVA: presupuestos viejos no tienen iva_modo → se deduce de los ítems
function ivaModoDe(p) {
  if (p && ['sin', 'suma', 'incluido'].includes(p.iva_modo)) return p.iva_modo;
  const conIva = (p?.items || []).some(i => i.pct_iva !== null && i.pct_iva !== undefined && i.pct_iva !== '' && Number(i.pct_iva) > 0);
  return conIva ? 'suma' : 'sin';
}

// Con "sin IVA" o "IVA incluido" los ítems no suman IVA aparte
function prepararItemsIva(items, modo) {
  if (modo === 'sin' || modo === 'incluido') return items.map(i => ({ ...i, pct_iva: null }));
  return items;
}

// ─────────────────────────────────────────────────────────────
// DUPLICAR — copia con número y fecha nuevos (para armar uno parecido)
// ─────────────────────────────────────────────────────────────
function duplicar(id, { sucursal_id, user_id } = {}) {
  const p = findById(id);
  if (!p) throw new Error('Presupuesto no encontrado');
  return create({
    cliente_nombre: p.cliente_nombre, cliente_cuit: p.cliente_cuit, cliente_email: p.cliente_email, cliente_tel: p.cliente_tel,
    cliente_direccion: p.cliente_direccion, cliente_localidad: p.cliente_localidad, cliente_cond_iva: p.cliente_cond_iva,
    cliente_id: p.cliente_id, iva_modo: ivaModoDe(p), iva_pct: p.iva_pct, lista_precio: p.lista_precio,
    condicion_pago: p.condicion_pago, condicion_pago_obs: p.condicion_pago_obs, validez_dias: p.validez_dias, notas: p.notas,
    descuento_pct: p.descuento_pct, descuento_monto: p.descuento_monto, ajuste_pct: p.ajuste_pct,
    sucursal_id: sucursal_id || p.sucursal_id, user_id: user_id || p.user_id,
    items: (p.items || []).map(i => ({ tipo: i.tipo, sku: i.sku, nombre: i.nombre, descripcion: i.descripcion, cantidad: i.cantidad,
      precio_unitario: i.precio_unitario, descuento_item_pct: i.descuento_item_pct, pct_iva: i.pct_iva, unidad: i.unidad })),
  });
}

// ─────────────────────────────────────────────────────────────
// NÚMERO AUTOMÁTICO — P-0001, P-0002...
// ─────────────────────────────────────────────────────────────
function generarNumero() {
  const ultimo = get(`SELECT numero FROM presupuestos ORDER BY id DESC LIMIT 1`);
  if (!ultimo) return 'P-0001';
  const match = ultimo.numero.match(/(\d+)$/);
  const siguiente = match ? parseInt(match[1], 10) + 1 : 1;
  return 'P-' + String(siguiente).padStart(4, '0');
}

// ─────────────────────────────────────────────────────────────
// CRUD PRESUPUESTOS
// ─────────────────────────────────────────────────────────────
function list(sucursal_id = null, limit = 100) {
  const where = sucursal_id ? `WHERE p.sucursal_id = ${Number(sucursal_id)}` : '';
  const filas = all(`
    SELECT p.*,
           COALESCE(su.nombre, 'Casa Central') as sucursal_nombre,
           (SELECT COUNT(*) FROM presupuesto_items pi WHERE pi.presupuesto_id = p.id) as cant_items
    FROM presupuestos p
    LEFT JOIN sucursales su ON su.id = p.sucursal_id
    ${where}
    ORDER BY p.id DESC
    LIMIT ?
  `, [limit]);
  const ventas = ventasPorPresupuesto(filas.map(f => f.id));
  return filas.map(f => conEstado(f, ventas[f.id] || null));
}

// ─────────────────────────────────────────────────────────────
// ESTADO AUTOMÁTICO — nadie tiene que tocarlo a mano:
//   Vendido  → se generó una venta desde el presupuesto
//   Vencido  → pasó la validez y no se vendió
//   Pendiente→ todo lo demás
// (la columna vieja "estado" queda en la base, pero ya no se usa)
// ─────────────────────────────────────────────────────────────
function ventasPorPresupuesto(ids) {
  const out = {};
  if (!ids || !ids.length) return out;
  try {
    const marcas = ids.map(() => '?').join(',');
    all(`SELECT id, presupuesto_id, total, created_at FROM sales
          WHERE presupuesto_id IN (${marcas}) AND COALESCE(status,'') <> 'anulada'
          ORDER BY id ASC`, ids.map(Number))
      .forEach(v => { out[v.presupuesto_id] = v; });
  } catch (e) { /* base sin la columna todavía */ }
  return out;
}

function venceEl(p) {
  const dias = Number(p.validez_dias || 0);
  const m = String(p.created_at || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!dias || !m) return null;
  const d = new Date(+m[1], +m[2] - 1, +m[3] + dias);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function conEstado(p, venta) {
  if (!p) return p;
  const vence = venceEl(p);
  const hoy = new Date();
  const hoyStr = `${hoy.getFullYear()}-${String(hoy.getMonth() + 1).padStart(2, '0')}-${String(hoy.getDate()).padStart(2, '0')}`;
  p.venta = venta || null;
  p.vence_el = vence;
  p.estado_auto = venta ? 'Vendido' : (vence && hoyStr > vence ? 'Vencido' : 'Pendiente');
  if (p.items) p.iva_modo_ef = ivaModoDe(p);
  return p;
}

function findById(id) {
  const p = get(`
    SELECT p.*, COALESCE(su.nombre,'Casa Central') as sucursal_nombre
    FROM presupuestos p
    LEFT JOIN sucursales su ON su.id = p.sucursal_id
    WHERE p.id = ?
  `, [Number(id)]);

  if (!p) return null;

  p.items = all(`
    SELECT *
    FROM presupuesto_items
    WHERE presupuesto_id = ?
    ORDER BY id ASC
  `, [Number(id)]);

  return conEstado(p, ventasPorPresupuesto([p.id])[p.id] || null);
}

// ─────────────────────────────────────────────────────────────
// CLIENTE: buscar si ya existe, o crearlo con los datos del presupuesto
// ─────────────────────────────────────────────────────────────
function soloDigitos(s) { return String(s || '').replace(/\D/g, ''); }

function clienteSugerido(p) {
  if (!p) return null;
  try {
    if (Number(p.cliente_id) > 1) {
      const vinc = get(`SELECT id, nombre, documento, telefono, saldo FROM clientes WHERE id = ?`, [Number(p.cliente_id)]);
      if (vinc) return vinc;
    }
    const doc = soloDigitos(p.cliente_cuit);
    if (doc.length >= 7) {
      const porDoc = all(`SELECT id, nombre, documento, telefono, saldo FROM clientes WHERE id <> 1 AND documento IS NOT NULL AND documento <> ''`)
        .find(c => soloDigitos(c.documento) === doc);
      if (porDoc) return porDoc;
    }
    const nombre = String(p.cliente_nombre || '').trim();
    if (nombre && nombre.toLowerCase() !== 'sin nombre') {
      const porNombre = get(`SELECT id, nombre, documento, telefono, saldo FROM clientes WHERE id <> 1 AND LOWER(TRIM(nombre)) = LOWER(?) LIMIT 1`, [nombre]);
      if (porNombre) return porNombre;
    }
  } catch (e) {}
  return null;
}

function crearClienteDesde(p, datos = {}) {
  const val = (k, alt) => { const v = datos[k] !== undefined ? datos[k] : alt; return (v === null || v === undefined) ? null : (String(v).trim() || null); };
  const nombre = val('nombre', p.cliente_nombre);
  if (!nombre || nombre.toLowerCase() === 'sin nombre') throw new Error('Poné el nombre del cliente');
  const clientes = require('./clientes.service');
  return clientes.create({
    nombre,
    documento: val('documento', p.cliente_cuit),
    telefono:  val('telefono', p.cliente_tel || p.cliente_telefono),
    email:     val('email', p.cliente_email),
    direccion: val('direccion', p.cliente_direccion),
    localidad: val('localidad', p.cliente_localidad),
    cond_iva:  val('cond_iva', p.cliente_cond_iva),
  });
}

function calcularTotales(items = [], descuento_pct = 0, descuento_monto = 0, ajuste_pct = 0) {
  // Recargo general: sube el precio unitario de cada ítem y queda fundido en él.
  const factorAjuste = 1 + (Number(ajuste_pct || 0) / 100);

  const subtotal = items.reduce((s, i) => {
    const precioAj = Number(i.precio_unitario || 0) * factorAjuste;
    const base = Number(i.cantidad || 0) * precioAj;
    const desc = Number(i.descuento_item_pct || 0);
    return s + base * (1 - desc / 100);
  }, 0);

  const totalIva = items.reduce((s, i) => {
    const precioAj = Number(i.precio_unitario || 0) * factorAjuste;
    const base = Number(i.cantidad || 0) * precioAj;
    const desc = Number(i.descuento_item_pct || 0);
    const baseConDesc = base * (1 - desc / 100);
    const pct = (i.pct_iva === null || i.pct_iva === undefined || i.pct_iva === '')
      ? 0 : Number(i.pct_iva || 0);
    return s + baseConDesc * pct / 100;
  }, 0);

  const dPct   = Number(descuento_pct  || 0);
  const dMonto = Number(descuento_monto || 0);
  const descuento = dMonto > 0 ? dMonto : (subtotal * dPct / 100);
  const total = Math.max(0, subtotal - descuento + totalIva);

  return { subtotal, totalIva, descuento_pct: dPct, descuento_monto: dMonto > 0 ? dMonto : descuento, total, ajuste_pct: Number(ajuste_pct || 0) };
}

function create({ cliente_nombre, cliente_cuit, cliente_email, cliente_tel, cliente_direccion, cliente_localidad, cliente_cond_iva, condicion_pago, condicion_pago_obs, validez_dias, notas, descuento_pct, descuento_monto, ajuste_pct, sucursal_id, user_id, items = [], cliente_id = null, guardar_cliente = false, iva_modo = null, iva_pct = null, lista_precio = null }) {
  const numero = generarNumero();
  const modoIva = ['sin', 'suma', 'incluido'].includes(iva_modo) ? iva_modo : null;
  if (modoIva) items = prepararItemsIva(items, modoIva);
  items = items.map(i => ({ ...i, unidad: U.normalizar(i.unidad) || null }));
  const idCliente = vincularCliente({ cliente_nombre, cliente_cuit, cliente_email, cliente_tel, cliente_direccion, cliente_localidad, cliente_cond_iva },
                                    { cliente_id, guardar: guardar_cliente === true || guardar_cliente === '1' || guardar_cliente === 1 || guardar_cliente === 'on' });
  const tot = calcularTotales(items, descuento_pct, descuento_monto, ajuste_pct);

  // Detectamos qué columnas existen para no romper en bases viejas
  const ppCols = all(`PRAGMA table_info(presupuestos)`).map(c => c.name);
  const hasPP  = (c) => ppCols.includes(c);

  const cols = ['numero','cliente_nombre','cliente_cuit','cliente_email','cliente_tel',
                'condicion_pago','condicion_pago_obs','validez_dias','notas',
                'subtotal','descuento_pct','descuento_monto','total','sucursal_id','user_id'];
  const vals = [
    numero, String(cliente_nombre || 'Sin nombre'),
    cliente_cuit || null, cliente_email || null, cliente_tel || null,
    condicion_pago || 'Contado', condicion_pago_obs || null,
    validez_dias ? Number(validez_dias) : null, notas || null,
    tot.subtotal, tot.descuento_pct, tot.descuento_monto, tot.total,
    Number(sucursal_id || 1), user_id ? Number(user_id) : null
  ];
  if (hasPP('ajuste_pct'))         { cols.push('ajuste_pct');         vals.push(Number(ajuste_pct || 0)); }
  if (hasPP('cliente_cond_iva'))   { cols.push('cliente_cond_iva');   vals.push(cliente_cond_iva || 'Consumidor Final'); }
  if (hasPP('cliente_direccion')) { cols.push('cliente_direccion'); vals.push(cliente_direccion || null); }
  if (hasPP('cliente_localidad')) { cols.push('cliente_localidad'); vals.push(cliente_localidad || null); }
  if (hasPP('cliente_id'))   { cols.push('cliente_id');   vals.push(idCliente || null); }
  if (hasPP('iva_modo'))     { cols.push('iva_modo');     vals.push(modoIva); }
  if (hasPP('iva_pct'))      { cols.push('iva_pct');      vals.push(iva_pct !== null && iva_pct !== '' && iva_pct !== undefined ? Number(iva_pct) : null); }
  if (hasPP('lista_precio')) { cols.push('lista_precio'); vals.push(lista_precio === 'mayorista' ? 'mayorista' : 'minorista'); }

  const r = run(
    `INSERT INTO presupuestos (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`,
    vals
  );

  const pid = r.lastInsertRowid;

  // Algunas bases viejas tienen columnas en inglés (name/price/qty) marcadas NOT NULL
  // junto con las nuevas (nombre/precio_unitario/cantidad). Detectamos las columnas
  // reales y llenamos todas las que existan, para que funcione en cualquier base.
  const itemCols = all(`PRAGMA table_info(presupuesto_items)`).map(c => c.name);
  const hasCol = (c) => itemCols.includes(c);

  for (const item of items) {
    const qty      = Number(item.cantidad || 1);
    const precio   = Number(item.precio_unitario || 0);
    const descItem = Number(item.descuento_item_pct || 0);
    const pctIva   = (item.pct_iva !== null && item.pct_iva !== undefined && item.pct_iva !== '') ? Number(item.pct_iva) : null;
    const nombre   = String(item.nombre || item.name || '');
    const sub      = qty * precio * (1 - descItem / 100);

    const cols = ['presupuesto_id'];
    const vals = [pid];
    const add = (col, val) => { if (hasCol(col)) { cols.push(col); vals.push(val); } };
    add('tipo', item.tipo || 'producto');
    add('sku', item.sku || null);
    add('nombre', nombre);
    add('name', nombre);                 // columna vieja en inglés (NOT NULL en bases viejas)
    add('descripcion', item.descripcion || null);
    add('cantidad', qty);
    add('qty', qty);                     // vieja
    add('precio_unitario', precio);
    add('price', precio);                // vieja
    add('descuento_item_pct', descItem);
    add('pct_iva', pctIva);
    add('subtotal', sub);
    add('unidad', item.unidad || null);

    run(`INSERT INTO presupuesto_items (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`, vals);
  }

  recordarItems(itemsAMano(items));
  return findById(pid);
}

function update(id, datos) {
  const p = findById(id);
  if (!p) throw new Error('Presupuesto no encontrado');

  const modoIva = ['sin', 'suma', 'incluido'].includes(datos.iva_modo) ? datos.iva_modo : null;
  if (datos.items) {
    datos.items = datos.items.map(i => ({ ...i, unidad: U.normalizar(i.unidad) || null }));
    if (modoIva) datos.items = prepararItemsIva(datos.items, modoIva);
  }
  const items = datos.items || p.items || [];
  const ajustePct = datos.ajuste_pct ?? p.ajuste_pct ?? 0;
  const tot = calcularTotales(items, datos.descuento_pct ?? p.descuento_pct ?? 0, datos.descuento_monto ?? p.descuento_monto ?? 0, ajustePct);

  const ppCols = all(`PRAGMA table_info(presupuestos)`).map(c => c.name);
  const hasPP  = (c) => ppCols.includes(c);

  const sets = [
    'cliente_nombre=?', 'cliente_cuit=?', 'cliente_email=?', 'cliente_tel=?',
    'condicion_pago=?', 'condicion_pago_obs=?', 'validez_dias=?', 'notas=?',
    'subtotal=?', 'descuento_pct=?', 'descuento_monto=?', 'total=?'
  ];
  const args = [
    datos.cliente_nombre ?? p.cliente_nombre, datos.cliente_cuit ?? p.cliente_cuit,
    datos.cliente_email ?? p.cliente_email, datos.cliente_tel ?? p.cliente_tel,
    datos.condicion_pago ?? p.condicion_pago, datos.condicion_pago_obs ?? p.condicion_pago_obs,
    datos.validez_dias !== undefined ? (datos.validez_dias || null) : p.validez_dias,
    datos.notas ?? p.notas, tot.subtotal, tot.descuento_pct, tot.descuento_monto, tot.total
  ];
  if (hasPP('ajuste_pct'))         { sets.push('ajuste_pct=?');         args.push(Number(ajustePct || 0)); }
  if (hasPP('cliente_cond_iva'))   { sets.push('cliente_cond_iva=?');   args.push(datos.cliente_cond_iva ?? p.cliente_cond_iva ?? 'Consumidor Final'); }
  if (hasPP('cliente_direccion')) { sets.push('cliente_direccion=?'); args.push(datos.cliente_direccion ?? p.cliente_direccion); }
  if (hasPP('cliente_localidad')) { sets.push('cliente_localidad=?'); args.push(datos.cliente_localidad ?? p.cliente_localidad); }
  if (hasPP('cliente_id') && (datos.cliente_id !== undefined || datos.guardar_cliente !== undefined)) {
    const g = datos.guardar_cliente;
    const idCli = vincularCliente({
      cliente_nombre: datos.cliente_nombre ?? p.cliente_nombre, cliente_cuit: datos.cliente_cuit ?? p.cliente_cuit,
      cliente_email: datos.cliente_email ?? p.cliente_email, cliente_tel: datos.cliente_tel ?? p.cliente_tel,
      cliente_direccion: datos.cliente_direccion ?? p.cliente_direccion, cliente_localidad: datos.cliente_localidad ?? p.cliente_localidad,
      cliente_cond_iva: datos.cliente_cond_iva ?? p.cliente_cond_iva,
    }, { cliente_id: datos.cliente_id, guardar: g === true || g === '1' || g === 1 || g === 'on' });
    sets.push('cliente_id=?'); args.push(idCli || null);
  }
  if (hasPP('iva_modo') && modoIva) { sets.push('iva_modo=?'); args.push(modoIva); }
  if (hasPP('iva_pct') && datos.iva_pct !== undefined) { sets.push('iva_pct=?'); args.push(datos.iva_pct !== null && datos.iva_pct !== '' ? Number(datos.iva_pct) : null); }
  if (hasPP('lista_precio') && datos.lista_precio !== undefined) { sets.push('lista_precio=?'); args.push(datos.lista_precio === 'mayorista' ? 'mayorista' : 'minorista'); }
  args.push(Number(id));

  run(`UPDATE presupuestos SET ${sets.join(', ')}, updated_at=datetime('now','localtime') WHERE id=?`, args);

  if (datos.items) {
    run(`DELETE FROM presupuesto_items WHERE presupuesto_id = ?`, [Number(id)]);
    for (const item of datos.items) {
      const qty      = Number(item.cantidad || 1);
      const precio   = Number(item.precio_unitario || 0);
      const descItem = Number(item.descuento_item_pct || 0);
      const pctIva   = (item.pct_iva !== null && item.pct_iva !== undefined && item.pct_iva !== '') ? Number(item.pct_iva) : null;
      run(`INSERT INTO presupuesto_items (presupuesto_id, tipo, sku, nombre, descripcion, cantidad, precio_unitario, descuento_item_pct, pct_iva, subtotal, unidad) VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
        [Number(id), item.tipo || 'custom', item.sku || null, String(item.nombre || ''), item.descripcion || null, qty, precio, descItem, pctIva, qty * precio * (1 - descItem / 100), item.unidad || null]);
    }
    recordarItems(itemsAMano(datos.items));
  }

  return findById(id);
}

function cambiarEstado(id, estado) {
  const estados = ['Borrador', 'Enviado', 'Aprobado', 'Rechazado'];
  if (!estados.includes(estado)) throw new Error('Estado inválido');
  run(`UPDATE presupuestos SET estado=?, updated_at=datetime('now','localtime') WHERE id=?`, [estado, Number(id)]);
  return findById(id);
}

function remove(id) {
  run(`DELETE FROM presupuestos WHERE id = ?`, [Number(id)]);
  return { ok: true };
}

// ─────────────────────────────────────────────────────────────
// CATÁLOGO PROPIO
// ─────────────────────────────────────────────────────────────
function listCatalogo() {
  return all(`SELECT * FROM presupuesto_catalogo WHERE activo=1 ORDER BY nombre ASC`);
}

function createCatalogo({ nombre, descripcion, precio, unidad }) {
  const r = run(`INSERT INTO presupuesto_catalogo (nombre, descripcion, precio, unidad) VALUES (?,?,?,?)`,
    [String(nombre), descripcion || null, Number(precio || 0), unidad || 'unidad']);
  return get(`SELECT * FROM presupuesto_catalogo WHERE id=?`, [r.lastInsertRowid]);
}

function updateCatalogo(id, { nombre, descripcion, precio, unidad, activo }) {
  const c = get(`SELECT * FROM presupuesto_catalogo WHERE id=?`, [Number(id)]);
  if (!c) throw new Error('Ítem no encontrado');
  run(`UPDATE presupuesto_catalogo SET nombre=?, descripcion=?, precio=?, unidad=?, activo=? WHERE id=?`,
    [nombre ?? c.nombre, descripcion ?? c.descripcion, Number(precio ?? c.precio), unidad ?? c.unidad, activo !== undefined ? (activo ? 1 : 0) : c.activo, Number(id)]);
  return get(`SELECT * FROM presupuesto_catalogo WHERE id=?`, [Number(id)]);
}

function deleteCatalogo(id) {
  run(`DELETE FROM presupuesto_catalogo WHERE id=?`, [Number(id)]);
  return { ok: true };
}

function getProductosConPrecioB(sucursal_id = null) {
  // unidad: la última que se usó para ese producto en un presupuesto (así se acuerda de "litros")
  let unidades = {};
  try {
    all(`SELECT sku, unidad FROM presupuesto_items WHERE id IN (
           SELECT MAX(id) FROM presupuesto_items WHERE sku IS NOT NULL AND sku <> '' AND COALESCE(unidad,'') <> '' GROUP BY sku)`)
      .forEach(r => { unidades[r.sku] = r.unidad; });
  } catch (e) {}
  let filas;
  try {
    filas = all(`SELECT id, sku, name, price as precio_venta, COALESCE(precio_presupuesto, price) as precio_presupuesto,
                        price_mayorista, stock, category FROM products WHERE stock >= 0 ORDER BY name ASC`);
  } catch (e) {
    filas = all(`SELECT id, sku, name, price as precio_venta, COALESCE(precio_presupuesto, price) as precio_presupuesto, stock, category FROM products WHERE stock >= 0 ORDER BY name ASC`);
  }
  return filas.map(f => (unidades[f.sku] ? { ...f, unidad: unidades[f.sku] } : f));
}

module.exports = {
  recordarItems, listMemoria, borrarMemoria, buscarClientes, vincularCliente, ivaModoDe, duplicar, normNombre,
  clienteSugerido, crearClienteDesde, conEstado, initPresupuestosSchema, list, findById, create, update, cambiarEstado, remove, listCatalogo, createCatalogo, updateCatalogo, deleteCatalogo, getProductosConPrecioB };