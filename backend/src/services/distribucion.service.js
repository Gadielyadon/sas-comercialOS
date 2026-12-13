// src/services/distribucion.service.js
// ─────────────────────────────────────────────────────────────
// Distribución / preventa:
//   · Pedidos de clientes (los toma el vendedor en la calle o se cargan acá)
//   · Datos de reparto de cada cliente: ubicación, zona, días de visita,
//     lista de precios y orden en el recorrido
//   · Hoja de carga (qué hay que cargar en la camioneta) y hoja de ruta
//
// Un pedido NO descuenta stock ni genera deuda: eso pasa recién cuando
// se entrega y se cobra (o se fía) desde el punto de venta, que usa
// exactamente la misma lógica de ventas de siempre.
// ─────────────────────────────────────────────────────────────
const { all, get, run, db } = require('../db');

const ESTADOS = ['pendiente', 'preparado', 'en_reparto', 'entregado', 'no_entregado', 'cancelado'];
const ESTADOS_ABIERTOS = ['pendiente', 'preparado', 'en_reparto', 'no_entregado'];
const LISTAS = ['minorista', 'mayorista', 'tarjeta'];
const DIAS = ['dom', 'lun', 'mar', 'mie', 'jue', 'vie', 'sab'];

function initSchema() {
  // Datos de reparto en la ficha del cliente (columnas nuevas, opcionales)
  [
    'lat REAL DEFAULT NULL',
    'lng REAL DEFAULT NULL',
    'zona TEXT DEFAULT NULL',
    'dias_visita TEXT DEFAULT NULL',      // "lun,jue"
    'orden_ruta INTEGER DEFAULT NULL',
    'lista_precio TEXT DEFAULT NULL',     // minorista | mayorista | tarjeta
    'notas_reparto TEXT DEFAULT NULL',
  ].forEach(col => { try { run(`ALTER TABLE clientes ADD COLUMN ${col}`); } catch (_) {} });

  run(`CREATE TABLE IF NOT EXISTS dist_pedidos (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    cliente_id     INTEGER NOT NULL,
    cliente_nombre TEXT,
    estado         TEXT NOT NULL DEFAULT 'pendiente',
    fecha_entrega  TEXT,
    lista_precio   TEXT DEFAULT 'minorista',
    total          REAL NOT NULL DEFAULT 0,
    observaciones  TEXT,
    motivo         TEXT,
    vendedor       TEXT,
    user_id        INTEGER,
    sucursal_id    INTEGER DEFAULT 1,
    origen         TEXT DEFAULT 'vendedor',
    sale_id        INTEGER,
    lat            REAL,
    lng            REAL,
    client_uuid    TEXT,
    created_at     TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    updated_at     TEXT,
    entregado_at   TEXT
  )`);
  run(`CREATE TABLE IF NOT EXISTS dist_pedido_items (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    pedido_id INTEGER NOT NULL,
    sku       TEXT,
    nombre    TEXT NOT NULL,
    cantidad  REAL NOT NULL DEFAULT 1,
    precio    REAL NOT NULL DEFAULT 0,
    subtotal  REAL NOT NULL DEFAULT 0,
    FOREIGN KEY (pedido_id) REFERENCES dist_pedidos(id) ON DELETE CASCADE
  )`);
  try { run(`CREATE INDEX IF NOT EXISTS idx_distped_estado ON dist_pedidos(estado, fecha_entrega)`); } catch (_) {}
  try { run(`CREATE INDEX IF NOT EXISTS idx_distped_cliente ON dist_pedidos(cliente_id)`); } catch (_) {}
  try { run(`CREATE UNIQUE INDEX IF NOT EXISTS idx_distped_uuid ON dist_pedidos(client_uuid) WHERE client_uuid IS NOT NULL`); } catch (_) {}
  try { run(`CREATE INDEX IF NOT EXISTS idx_distitems_pedido ON dist_pedido_items(pedido_id)`); } catch (_) {}
}

// ── Utilidades ─────────────────────────────────────────────────
const num = (v, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
const r2 = n => Math.round(num(n) * 100) / 100;
const txt = (v, max = 500) => (v === undefined || v === null) ? null : (String(v).trim().slice(0, max) || null);

function hoyLocal() {
  const f = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Argentina/Buenos_Aires', year: 'numeric', month: '2-digit', day: '2-digit' });
  return f.format(new Date());
}
function fechaValida(f) { return typeof f === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(f) ? f : null; }
function diaDeFecha(f) {
  const [y, m, d] = f.split('-').map(Number);
  return DIAS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
}
function normalizarDias(v) {
  const lista = Array.isArray(v) ? v : String(v || '').split(',');
  const set = new Set(lista.map(x => String(x).trim().toLowerCase().slice(0, 3)).filter(x => DIAS.includes(x)));
  return DIAS.filter(d => set.has(d)).join(',') || null;
}

function _items(pedidoId) {
  return all(`SELECT id, sku, nombre, cantidad, precio, subtotal FROM dist_pedido_items WHERE pedido_id = ? ORDER BY id`, [pedidoId]);
}

function _limpiarItems(items) {
  if (!Array.isArray(items) || !items.length) throw new Error('El pedido no tiene productos');
  const out = [];
  for (const it of items) {
    const cantidad = num(it.cantidad ?? it.qty, 0);
    if (!(cantidad > 0)) continue;
    const sku = txt(it.sku, 80);
    let nombre = txt(it.nombre ?? it.name, 200);
    let precio = num(it.precio ?? it.price, NaN);
    if (sku && (!nombre || !Number.isFinite(precio))) {
      const p = get(`SELECT name, price FROM products WHERE sku = ?`, [sku]);
      if (p) { nombre = nombre || p.name; if (!Number.isFinite(precio)) precio = num(p.price); }
    }
    if (!nombre) throw new Error('Hay un producto sin nombre en el pedido');
    if (!Number.isFinite(precio) || precio < 0) precio = 0;
    out.push({ sku, nombre, cantidad, precio: r2(precio), subtotal: r2(precio * cantidad) });
  }
  if (!out.length) throw new Error('El pedido no tiene productos con cantidad');
  return out;
}

function _cliente(id) {
  const c = get(`SELECT * FROM clientes WHERE id = ?`, [Number(id)]);
  if (!c) throw new Error('El cliente no existe');
  return c;
}

// ── Pedidos ────────────────────────────────────────────────────
function getPedido(id) {
  const p = get(`SELECT * FROM dist_pedidos WHERE id = ?`, [Number(id)]);
  if (!p) return null;
  p.items = _items(p.id);
  p.cliente = get(`SELECT id, nombre, documento, telefono, direccion, localidad, saldo, limite_credito, lat, lng, zona,
                          lista_precio, notas_reparto, cond_iva FROM clientes WHERE id = ?`, [p.cliente_id]) || null;
  return p;
}

const _insertar = db.transaction((data, items) => {
  const info = run(`INSERT INTO dist_pedidos
      (cliente_id, cliente_nombre, estado, fecha_entrega, lista_precio, total, observaciones, vendedor, user_id,
       sucursal_id, origen, lat, lng, client_uuid, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?, datetime('now','localtime'))`,
    [data.cliente_id, data.cliente_nombre, 'pendiente', data.fecha_entrega, data.lista_precio, data.total,
     data.observaciones, data.vendedor, data.user_id, data.sucursal_id, data.origen, data.lat, data.lng, data.client_uuid]);
  const id = info.lastInsertRowid;
  for (const it of items) {
    run(`INSERT INTO dist_pedido_items (pedido_id, sku, nombre, cantidad, precio, subtotal) VALUES (?,?,?,?,?,?)`,
      [id, it.sku, it.nombre, it.cantidad, it.precio, it.subtotal]);
  }
  return id;
});

function crearPedido(body = {}, ctx = {}) {
  const uuid = (typeof body.client_uuid === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(body.client_uuid)) ? body.client_uuid : null;
  if (uuid) {
    const previo = get(`SELECT id FROM dist_pedidos WHERE client_uuid = ?`, [uuid]);
    if (previo) return { ...getPedido(previo.id), duplicado: true };
  }
  const clienteId = Number(body.cliente_id);
  if (!clienteId || clienteId === 1) throw new Error('Elegí el cliente del pedido');
  const cli = _cliente(clienteId);
  const items = _limpiarItems(body.items);
  const total = r2(items.reduce((s, i) => s + i.subtotal, 0));
  const lista = LISTAS.includes(body.lista_precio) ? body.lista_precio : (LISTAS.includes(cli.lista_precio) ? cli.lista_precio : 'minorista');
  const lat = Number.isFinite(Number(body.lat)) && body.lat !== null && body.lat !== '' ? Number(body.lat) : null;
  const lng = Number.isFinite(Number(body.lng)) && body.lng !== null && body.lng !== '' ? Number(body.lng) : null;
  const id = _insertar({
    cliente_id: clienteId,
    cliente_nombre: cli.nombre,
    fecha_entrega: fechaValida(body.fecha_entrega) || hoyLocal(),
    lista_precio: lista,
    total,
    observaciones: txt(body.observaciones, 1000),
    vendedor: txt(ctx.vendedor, 80),
    user_id: ctx.user_id || null,
    sucursal_id: ctx.sucursal_id || 1,
    origen: ['vendedor', 'catalogo', 'sistema'].includes(body.origen) ? body.origen : 'vendedor',
    lat, lng, client_uuid: uuid,
  }, items);
  return getPedido(id);
}

const _reemplazarItems = db.transaction((id, items, total) => {
  run(`DELETE FROM dist_pedido_items WHERE pedido_id = ?`, [id]);
  for (const it of items) {
    run(`INSERT INTO dist_pedido_items (pedido_id, sku, nombre, cantidad, precio, subtotal) VALUES (?,?,?,?,?,?)`,
      [id, it.sku, it.nombre, it.cantidad, it.precio, it.subtotal]);
  }
  run(`UPDATE dist_pedidos SET total = ?, updated_at = datetime('now','localtime') WHERE id = ?`, [total, id]);
});

function editarPedido(id, body = {}) {
  const p = getPedido(id);
  if (!p) throw new Error('Pedido no encontrado');
  if (!['pendiente', 'preparado', 'no_entregado'].includes(p.estado)) throw new Error('Este pedido ya no se puede modificar');
  if (body.items) {
    const items = _limpiarItems(body.items);
    _reemplazarItems(p.id, items, r2(items.reduce((s, i) => s + i.subtotal, 0)));
  }
  const sets = [], params = [];
  if (body.fecha_entrega !== undefined) { sets.push('fecha_entrega = ?'); params.push(fechaValida(body.fecha_entrega) || p.fecha_entrega); }
  if (body.observaciones !== undefined) { sets.push('observaciones = ?'); params.push(txt(body.observaciones, 1000)); }
  if (body.lista_precio !== undefined && LISTAS.includes(body.lista_precio)) { sets.push('lista_precio = ?'); params.push(body.lista_precio); }
  if (body.cliente_id !== undefined && Number(body.cliente_id) && Number(body.cliente_id) !== 1) {
    const c = _cliente(body.cliente_id);
    sets.push('cliente_id = ?', 'cliente_nombre = ?'); params.push(c.id, c.nombre);
  }
  if (sets.length) {
    run(`UPDATE dist_pedidos SET ${sets.join(', ')}, updated_at = datetime('now','localtime') WHERE id = ?`, [...params, p.id]);
  }
  return getPedido(p.id);
}

function cambiarEstado(id, estado, motivo) {
  if (!ESTADOS.includes(estado)) throw new Error('Estado inválido');
  const p = get(`SELECT id, estado, sale_id FROM dist_pedidos WHERE id = ?`, [Number(id)]);
  if (!p) throw new Error('Pedido no encontrado');
  if (p.estado === 'entregado' && p.sale_id) throw new Error('El pedido ya fue entregado y cobrado (venta #' + p.sale_id + '). Si hay que corregir, anulá la venta desde Historial.');
  if (estado === 'entregado') throw new Error('Para entregar un pedido, cobralo desde el punto de venta (botón "Entregar y cobrar").');
  run(`UPDATE dist_pedidos SET estado = ?, motivo = ?, updated_at = datetime('now','localtime') WHERE id = ?`,
    [estado, ['no_entregado', 'cancelado'].includes(estado) ? txt(motivo, 300) : null, p.id]);
  return getPedido(p.id);
}

// Se llama cuando la venta del pedido quedó registrada (desde el POS)
function marcarEntregado(id, saleId) {
  const p = get(`SELECT id, estado, sale_id FROM dist_pedidos WHERE id = ?`, [Number(id)]);
  if (!p) throw new Error('Pedido no encontrado');
  if (p.sale_id) return getPedido(p.id);           // ya estaba (reintento)
  const sale = get(`SELECT id FROM sales WHERE id = ?`, [Number(saleId)]);
  if (!sale) throw new Error('La venta no existe');
  run(`UPDATE dist_pedidos SET estado = 'entregado', sale_id = ?, motivo = NULL, entregado_at = datetime('now','localtime'),
       updated_at = datetime('now','localtime') WHERE id = ?`, [sale.id, p.id]);
  return getPedido(p.id);
}

function eliminarPedido(id) {
  const p = get(`SELECT id, estado, sale_id FROM dist_pedidos WHERE id = ?`, [Number(id)]);
  if (!p) throw new Error('Pedido no encontrado');
  if (p.sale_id) throw new Error('No se puede borrar un pedido que ya se cobró');
  run(`DELETE FROM dist_pedido_items WHERE pedido_id = ?`, [p.id]);
  run(`DELETE FROM dist_pedidos WHERE id = ?`, [p.id]);
  return { ok: true };
}

function listarPedidos(f = {}) {
  const where = [], params = [];
  if (f.estado === 'abiertos') { where.push(`p.estado IN (${ESTADOS_ABIERTOS.map(() => '?').join(',')})`); params.push(...ESTADOS_ABIERTOS); }
  else if (f.estado && ESTADOS.includes(f.estado)) { where.push('p.estado = ?'); params.push(f.estado); }
  if (fechaValida(f.fecha)) { where.push('p.fecha_entrega = ?'); params.push(f.fecha); }
  if (fechaValida(f.desde)) { where.push('p.fecha_entrega >= ?'); params.push(f.desde); }
  if (fechaValida(f.hasta)) { where.push('p.fecha_entrega <= ?'); params.push(f.hasta); }
  if (f.cliente_id) { where.push('p.cliente_id = ?'); params.push(Number(f.cliente_id)); }
  if (f.zona) { where.push('c.zona = ?'); params.push(String(f.zona)); }
  if (f.vendedor) { where.push('p.vendedor = ?'); params.push(String(f.vendedor)); }
  if (f.user_id) { where.push('p.user_id = ?'); params.push(Number(f.user_id)); }
  if (f.q) {
    where.push('(p.cliente_nombre LIKE ? OR CAST(p.id AS TEXT) = ? OR c.direccion LIKE ?)');
    params.push(`%${f.q}%`, String(f.q).replace(/^#/, ''), `%${f.q}%`);
  }
  const lim = Math.min(Math.max(parseInt(f.limit, 10) || 300, 1), 1000);
  return all(`
    SELECT p.*, c.direccion, c.localidad, c.telefono, c.zona, c.lat AS cli_lat, c.lng AS cli_lng, c.saldo AS cli_saldo,
           (SELECT COUNT(*) FROM dist_pedido_items i WHERE i.pedido_id = p.id) AS n_items,
           (SELECT COALESCE(SUM(cantidad),0) FROM dist_pedido_items i WHERE i.pedido_id = p.id) AS n_unidades
    FROM dist_pedidos p
    LEFT JOIN clientes c ON c.id = p.cliente_id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY CASE p.estado WHEN 'pendiente' THEN 0 WHEN 'preparado' THEN 1 WHEN 'en_reparto' THEN 2 WHEN 'no_entregado' THEN 3 ELSE 4 END,
             p.fecha_entrega ASC, p.id DESC
    LIMIT ${lim}`, params);
}

function resumen(fecha) {
  const f = fechaValida(fecha) || hoyLocal();
  const porEstado = {};
  all(`SELECT estado, COUNT(*) n, COALESCE(SUM(total),0) t FROM dist_pedidos WHERE fecha_entrega = ? GROUP BY estado`, [f])
    .forEach(r => { porEstado[r.estado] = { n: r.n, total: r2(r.t) }; });
  const atrasados = get(`SELECT COUNT(*) n FROM dist_pedidos WHERE fecha_entrega < ? AND estado IN ('pendiente','preparado','en_reparto','no_entregado')`, [f]).n;
  const abiertos = get(`SELECT COUNT(*) n FROM dist_pedidos WHERE estado IN ('pendiente','preparado','en_reparto','no_entregado')`).n;
  return { fecha: f, porEstado, atrasados, abiertos };
}

// Qué cargar en la camioneta: suma por producto de los pedidos del día
function hojaDeCarga({ fecha, estados, zona } = {}) {
  const f = fechaValida(fecha) || hoyLocal();
  const est = (Array.isArray(estados) && estados.length ? estados : ['pendiente', 'preparado', 'en_reparto']).filter(e => ESTADOS.includes(e));
  const params = [f, ...est];
  let extra = '';
  if (zona) { extra = ' AND c.zona = ?'; params.push(String(zona)); }
  const pedidos = all(`SELECT p.id, p.cliente_nombre, p.total, p.estado, c.direccion, c.zona
                       FROM dist_pedidos p LEFT JOIN clientes c ON c.id = p.cliente_id
                       WHERE p.fecha_entrega = ? AND p.estado IN (${est.map(() => '?').join(',')})${extra}
                       ORDER BY COALESCE(c.orden_ruta, 999999), p.id`, params);
  const ids = pedidos.map(p => p.id);
  let productos = [];
  if (ids.length) {
    productos = all(`SELECT i.sku, i.nombre, SUM(i.cantidad) AS cantidad, SUM(i.subtotal) AS total, COUNT(DISTINCT i.pedido_id) AS pedidos,
                            pr.category AS categoria
                     FROM dist_pedido_items i LEFT JOIN products pr ON pr.sku = i.sku
                     WHERE i.pedido_id IN (${ids.map(() => '?').join(',')})
                     GROUP BY COALESCE(i.sku, i.nombre)
                     ORDER BY COALESCE(pr.category, 'zzz'), i.nombre`, ids);
  }
  return { fecha: f, zona: zona || null, pedidos, productos, total: r2(pedidos.reduce((s, p) => s + p.total, 0)) };
}

// ── Clientes: datos de reparto ─────────────────────────────────
function clientesMapa() {
  return all(`
    SELECT c.id, c.nombre, c.documento, c.telefono, c.direccion, c.localidad, c.saldo, c.limite_credito, c.categoria,
           c.lat, c.lng, c.zona, c.dias_visita, c.orden_ruta, c.lista_precio, c.notas_reparto,
           (SELECT COUNT(*) FROM dist_pedidos p WHERE p.cliente_id = c.id AND p.estado IN ('pendiente','preparado','en_reparto','no_entregado')) AS pedidos_abiertos,
           (SELECT MAX(created_at) FROM sales s WHERE s.cliente_id = c.id) AS ultima_compra
    FROM clientes c
    WHERE c.id <> 1
    ORDER BY COALESCE(c.zona,'~'), COALESCE(c.orden_ruta, 999999), c.nombre`);
}

function actualizarReparto(id, b = {}) {
  const c = _cliente(id);
  if (c.id === 1) throw new Error('Consumidor Final no tiene datos de reparto');
  const sets = [], params = [];
  const coord = (v, lim) => {
    if (v === null || v === '') return null;
    const n = Number(v);
    if (!Number.isFinite(n) || Math.abs(n) > lim) throw new Error('Ubicación inválida');
    return Math.round(n * 1e6) / 1e6;
  };
  if (b.lat !== undefined || b.lng !== undefined) {
    sets.push('lat = ?', 'lng = ?'); params.push(coord(b.lat, 90), coord(b.lng, 180));
  }
  if (b.zona !== undefined) { sets.push('zona = ?'); params.push(txt(b.zona, 60)); }
  if (b.dias_visita !== undefined) { sets.push('dias_visita = ?'); params.push(normalizarDias(b.dias_visita)); }
  if (b.orden_ruta !== undefined) { const n = parseInt(b.orden_ruta, 10); sets.push('orden_ruta = ?'); params.push(Number.isFinite(n) ? n : null); }
  if (b.lista_precio !== undefined) { sets.push('lista_precio = ?'); params.push(LISTAS.includes(b.lista_precio) ? b.lista_precio : null); }
  if (b.notas_reparto !== undefined) { sets.push('notas_reparto = ?'); params.push(txt(b.notas_reparto, 500)); }
  if (b.direccion !== undefined) { sets.push('direccion = ?'); params.push(txt(b.direccion, 200)); }
  if (b.localidad !== undefined) { sets.push('localidad = ?'); params.push(txt(b.localidad, 100)); }
  if (b.telefono !== undefined) { sets.push('telefono = ?'); params.push(txt(b.telefono, 40)); }
  if (!sets.length) return c;
  run(`UPDATE clientes SET ${sets.join(', ')} WHERE id = ?`, [...params, c.id]);
  return get(`SELECT * FROM clientes WHERE id = ?`, [c.id]);
}

// Guarda el orden del recorrido de una lista de clientes (arrastrados en el mapa)
const guardarOrden = db.transaction((ids) => {
  ids.forEach((id, i) => run(`UPDATE clientes SET orden_ruta = ? WHERE id = ? AND id <> 1`, [i + 1, Number(id)]));
});

function zonas() {
  return all(`SELECT zona, COUNT(*) n FROM clientes WHERE zona IS NOT NULL AND zona <> '' GROUP BY zona ORDER BY zona`);
}

// ── Hoja de ruta del día ───────────────────────────────────────
// Entregas: pedidos con fecha de entrega = ese día.
// Visitas: clientes que tienen ese día de visita y todavía no tienen pedido.
function ruta({ fecha, zona } = {}) {
  const f = fechaValida(fecha) || hoyLocal();
  const dia = diaDeFecha(f);
  const pZona = zona ? ' AND c.zona = ?' : '';
  const entregas = all(`
    SELECT p.id AS pedido_id, p.estado, p.total, p.observaciones, p.motivo, p.sale_id, p.lista_precio,
           (SELECT COUNT(*) FROM dist_pedido_items i WHERE i.pedido_id = p.id) AS n_items,
           c.id AS cliente_id, c.nombre, c.direccion, c.localidad, c.telefono, c.saldo, c.lat, c.lng, c.zona,
           c.orden_ruta, c.notas_reparto
    FROM dist_pedidos p JOIN clientes c ON c.id = p.cliente_id
    WHERE p.fecha_entrega = ? AND p.estado <> 'cancelado'${pZona}
    ORDER BY COALESCE(c.orden_ruta, 999999), c.nombre`, zona ? [f, zona] : [f]);
  const conPedido = new Set(entregas.map(e => e.cliente_id));
  const visitas = all(`
    SELECT c.id AS cliente_id, c.nombre, c.direccion, c.localidad, c.telefono, c.saldo, c.lat, c.lng, c.zona,
           c.orden_ruta, c.notas_reparto, c.dias_visita
    FROM clientes c
    WHERE c.id <> 1 AND (',' || COALESCE(c.dias_visita,'') || ',') LIKE ?${pZona}
    ORDER BY COALESCE(c.orden_ruta, 999999), c.nombre`, zona ? [`%,${dia},%`, zona] : [`%,${dia},%`])
    .filter(v => !conPedido.has(v.cliente_id));
  return { fecha: f, dia, entregas, visitas };
}

module.exports = {
  ESTADOS, LISTAS, DIAS, initSchema, hoyLocal,
  crearPedido, editarPedido, getPedido, listarPedidos, cambiarEstado, marcarEntregado, eliminarPedido,
  resumen, hojaDeCarga, clientesMapa, actualizarReparto, guardarOrden, zonas, ruta,
};
