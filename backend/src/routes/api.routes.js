// src/routes/api.routes.js
const express = require('express');
const router  = express.Router();
const pagos   = require('../services/pagos.service');
const { requireAuth, requireAdmin, requireAccion } = require('../middlewares/auth.middleware');

// Toda la API requiere estar logueado — antes cualquiera que supiera la URL
// (incluso sin sesión) podía leer/crear/borrar clientes, productos, ventas,
// configuración de AFIP, etc. Cada empleado sigue viendo solo lo que su rol
// y sus permisos de sección le permiten (eso se resuelve en cada ruta),
// pero ya no queda nada de esto abierto a cualquiera en internet.
router.use(requireAuth);

const productsCtrl = require('../controllers/products.controller');
const salesCtrl    = require('../controllers/sales.controller');
const cajaCtrl     = require('../controllers/caja.controller');

// ── Migración: columnas de comisiones en payment_methods ──────
// Se ejecuta UNA vez al arrancar. ALTER TABLE falla silenciosamente si ya existe.
let PM_LEGACY_NAME_NOTNULL = false;
try {
  const { db } = require('../db');
  // Columnas nuevas (nombre, tipo, icono, color) por si viene de una DB vieja
  const colsInfo = db.prepare(`PRAGMA table_info(payment_methods)`).all();
  const cols = colsInfo.map(c => c.name);
  if (!cols.includes('nombre'))              db.prepare(`ALTER TABLE payment_methods ADD COLUMN nombre TEXT`).run();
  if (!cols.includes('tipo'))               db.prepare(`ALTER TABLE payment_methods ADD COLUMN tipo TEXT DEFAULT 'otro'`).run();
  if (!cols.includes('icono'))              db.prepare(`ALTER TABLE payment_methods ADD COLUMN icono TEXT DEFAULT 'bi-cash'`).run();
  if (!cols.includes('color'))              db.prepare(`ALTER TABLE payment_methods ADD COLUMN color TEXT DEFAULT 'cyan'`).run();
  if (!cols.includes('recargo_cliente_pct'))  db.prepare(`ALTER TABLE payment_methods ADD COLUMN recargo_cliente_pct  REAL DEFAULT 0`).run();
  if (!cols.includes('comision_interna_pct')) db.prepare(`ALTER TABLE payment_methods ADD COLUMN comision_interna_pct REAL DEFAULT 0`).run();
  // Si la tabla tenía 'name' pero no 'nombre', migrar datos
  if (cols.includes('name') && !cols.includes('nombre_migrado')) {
    db.prepare(`UPDATE payment_methods SET nombre = name WHERE nombre IS NULL OR nombre = ''`).run();
  }
  // Detectar si 'name' sigue existiendo con NOT NULL y sin DEFAULT —
  // en ese caso, los INSERTs nuevos (que no incluyen 'name') deben
  // seguir completando esa columna para no romper la constraint.
  const nameCol = colsInfo.find(c => c.name === 'name');
  if (nameCol && nameCol.notnull && nameCol.dflt_value === null) {
    PM_LEGACY_NAME_NOTNULL = true;
  }
} catch(e) { console.warn('[api.routes] Migración payment_methods:', e.message); }

// ── Health ────────────────────────────────────────────────────
router.get('/health', (req, res) => res.json({ ok: true, time: new Date().toISOString() }));

// ── Products ──────────────────────────────────────────────────
router.get('/products',              productsCtrl.list);
// Crear, editar o borrar productos: solo quien tiene Inventario (o Stock para mover cantidades).
// Antes cualquier usuario con sesión podía hacerlo llamando directo al servidor.
const { requirePermiso: _rp } = require('../middlewares/auth.middleware');
const _inv = _rp('inventario');
const _invStock = _rp('inventario', 'stock');
router.post('/products',             _inv, productsCtrl.create);
// Asignar IVA masivo (una sola operación en el servidor; todo o nada)
router.post('/products/bulk-iva',    _inv, productsCtrl.bulkIva);
router.post('/products/bulk-modo-precio', _inv, productsCtrl.bulkModoPrecio);
// GET /api/products/next-sku — devuelve el próximo SKU corto automático
router.get('/products/next-sku', (req, res) => {
  try {
    const { get: dbGet } = require('../db');

    // Catálogo global: el SKU corto es único en TODO el sistema.
    // Buscamos el número más alto (ignorando códigos de barras largos).
    const row = dbGet(
      `SELECT sku FROM products
       WHERE sku GLOB '[0-9]*'
       AND length(sku) <= 6
       ORDER BY CAST(sku AS INTEGER) DESC LIMIT 1`
    );

    let n = (row && row.sku) ? parseInt(row.sku, 10) + 1 : 1;
    const width = (row && row.sku) ? Math.max(4, row.sku.length) : 4;

    // Asegurar que el SKU no exista ya (nunca devolver uno repetido); sin límite.
    let nextSku = String(n).padStart(width, '0');
    let guard = 0;
    while (dbGet(`SELECT 1 AS x FROM products WHERE sku = ?`, [nextSku]) && guard < 1000000) {
      n++; guard++;
      nextSku = String(n).padStart(Math.max(width, String(n).length), '0');
    }

    res.json({ sku: nextSku });
  } catch(e) { res.status(500).json({ error: e.message, sku: '0001' }); }
});

// GET /api/products/categories — lista de categorías únicas del sistema
router.get('/products/categories', (req, res) => {
  try {
    const { all: dbAll } = require('../db');
    const suc = req.session?.user?.sucursal_id || null;
    const sucFilt = suc ? `AND sucursal_id = ${Number(suc)}` : '';
    const rows = dbAll(
      `SELECT DISTINCT category FROM products
       WHERE category IS NOT NULL AND trim(category) != '' ${sucFilt}
       ORDER BY category ASC`
    );
    res.json(rows.map(r => r.category));
  } catch(e) { res.status(500).json({ error: e.message }); }
});

router.get('/products/:sku',         productsCtrl.getBySku);
router.put('/products/:sku',         _inv, productsCtrl.update);
router.patch('/products/:sku/stock', _invStock, productsCtrl.adjustStock);
router.post('/products/:sku/transfer', _invStock, productsCtrl.transfer);
router.delete('/products/:sku',      _inv, productsCtrl.remove);
router.get('/products.csv',          productsCtrl.exportCsv);
router.get('/products.xlsx',         productsCtrl.exportXlsx);

// ── Sales ─────────────────────────────────────────────────────
router.post('/sales',       salesCtrl.create);
router.get('/sales/recent', salesCtrl.recent);

// Control de coherencia del efectivo + ventas mixtas "raras" en un período
router.get('/control/pagos', (req, res) => {
  try {
    const { all } = require('../db');
    const hoy = new Date(Date.now() - 3 * 3600 * 1000).toISOString().slice(0, 10);
    const desde = req.query.desde || hoy;
    const hasta = req.query.hasta || desde;
    res.json(pagos.controlar(all, desde, hasta));
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Lista de métodos para el filtro del Historial: los configurados + los que ya
// aparecieron en ventas (incluye las partes de pagos mixtos). Sin duplicados.
router.get('/ventas/metodos', (req, res) => {
  try {
    const { all } = require('../db');
    const norm = pagos.norm;
    const vistos = new Map();
    const agregar = n => {
      const nombre = String(n || '').trim();
      if (!nombre) return;
      const k = norm(nombre);
      if (!vistos.has(k)) vistos.set(k, nombre);
    };
    try {
      all(`SELECT COALESCE(NULLIF(nombre,''), name) AS n FROM payment_methods WHERE activo = 1 ORDER BY id ASC`)
        .forEach(r => agregar(r.n));
    } catch (e) {
      try { all(`SELECT nombre AS n FROM payment_methods WHERE activo = 1 ORDER BY id ASC`).forEach(r => agregar(r.n)); } catch (e2) {}
    }
    all(`SELECT DISTINCT payment_method AS pm FROM sales WHERE payment_method IS NOT NULL`)
      .forEach(r => String(r.pm).split('+').forEach(agregar));
    res.json({ metodos: [...vistos.values()] });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

router.get('/ventas/buscar', (req, res) => {
  try {
    const { all } = require('../db');
    const { desde, hasta, metodo, q, page = 1, status, limit: limitParam, facturada, cc } = req.query;
    const limit  = Math.min(Number(limitParam) || 20, 200);
    const offset = (Number(page) - 1) * limit;

    const conditions = [];
    const params     = [];

    if (desde)  { conditions.push(`DATE(s.created_at) >= ?`); params.push(desde); }
    if (hasta)  { conditions.push(`DATE(s.created_at) <= ?`); params.push(hasta); }
    // Incluye pagos simples ("Efectivo") y mixtos ("Efectivo + Débito" / "Transferencia + Efectivo")
    // Incluye pagos mixtos; ignora espacios y mayúsculas ("Mercado Pago" = "MercadoPago").
    if (metodo) {
      const f = pagos.filtroSQL('s.payment_method', metodo);
      conditions.push(f.sql);
      params.push(...f.params);
    }
    if (status && status !== 'todas') {
      conditions.push(`COALESCE(s.status,'completada') = ?`);
      params.push(status);
    }
    // Filtro por estado de facturación: 'si' = ya facturadas, 'no' = pendientes de facturar
    if (facturada === 'si') { conditions.push(`f.id IS NOT NULL`); }
    if (facturada === 'no') { conditions.push(`f.id IS NULL`); }
    // Filtro: solo ventas a cuenta corriente
    if (cc === '1') {
      conditions.push(`EXISTS (SELECT 1 FROM cuenta_corriente ccx WHERE ccx.sale_id = s.id AND ccx.tipo = 'cargo')`);
    }

    if (q) {
      conditions.push(`(
        CAST(s.id AS TEXT) LIKE ?
        OR si.name LIKE ?
        OR CAST(f.nro_cbte AS TEXT) LIKE ?
        OR f.cae LIKE ?
        OR f.cliente_nombre LIKE ?
        OR f.cliente_cuit LIKE ?
      )`);
      params.push(`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`);
    }

    const user = req.session?.user;
    if (user && user.role !== 'admin' && user.sucursal_id) {
      conditions.push(`s.sucursal_id = ?`);
      params.push(Number(user.sucursal_id));
    }

    const where = conditions.length ? 'WHERE ' + conditions.join(' AND ') : '';

    const totalRow = all(`
      SELECT COUNT(DISTINCT s.id) as total
      FROM sales s
      LEFT JOIN sale_items si ON si.sale_id = s.id
      LEFT JOIN facturas f    ON f.sale_id = s.id
      ${where}
    `, params)[0];
    const total = totalRow?.total || 0;

    // Resumen sobre TODO el filtro (no solo la página visible).
    // Si hay filtro por método, calcula cuánto entró realmente por ese método
    // (en pagos mixtos solo la parte que corresponde a ese método).
    const _partePorMetodo = (v, nombre) => pagos.montoEnMetodo(v, nombre);
    const filasResumen = all(`
      SELECT s.id, s.total, s.payment_method, s.cash_received, s.monto_mixto2,
             COALESCE(s.status,'completada') AS status
      FROM sales s
      LEFT JOIN sale_items si ON si.sale_id = s.id
      LEFT JOIN facturas f    ON f.sale_id = s.id
      ${where}
      GROUP BY s.id
    `, params);
    const vigentes = filasResumen.filter(v => v.status !== 'anulada');
    const resumen = {
      total:    vigentes.reduce((a, v) => a + (Number(v.total) || 0), 0),
      cantidad: vigentes.length,
      anuladas: filasResumen.length - vigentes.length,
      total_metodo: metodo ? vigentes.reduce((a, v) => a + _partePorMetodo(v, metodo), 0) : null,
    };

    const ventas = all(`
      SELECT DISTINCT
        s.id, s.total, s.payment_method, s.created_at,
        s.cash_received, s.change_amount,
        COALESCE(s.discount_pct, 0)   AS discount_pct,
        COALESCE(s.discount_fixed, 0) AS discount_fixed,
        COALESCE(s.recargo_pct, 0)    AS recargo_pct,
        COALESCE(s.redondeo, 0)       AS redondeo,
        s.usuario,
        COALESCE(s.monto_mixto2, NULL) AS monto_mixto2,
        COALESCE(s.status,'completada') AS status,
        s.anulacion_motivo, s.anulada_at, s.anulada_by,
        s.cliente_id,
        c.nombre      AS cliente_nombre,
        c.documento   AS cliente_documento,
        f.id          AS factura_id,
        f.tipo_cbte   AS factura_tipo_cbte,
        f.punto_venta AS factura_punto_venta,
        f.nro_cbte    AS factura_nro_cbte,
        f.cae         AS factura_cae,
        f.cae_vto     AS factura_cae_vto,
        f.created_at  AS factura_created_at,
        nc.id         AS nc_id,
        nc.tipo_cbte  AS nc_tipo_cbte,
        nc.nro_cbte   AS nc_nro_cbte,
        nc.cae        AS nc_cae,
        EXISTS (
          SELECT 1 FROM cuenta_corriente ccx
          WHERE ccx.sale_id = s.id AND ccx.tipo = 'cargo'
        ) AS es_cuenta_corriente
      FROM sales s
      LEFT JOIN sale_items si    ON si.sale_id = s.id
      LEFT JOIN facturas f       ON f.sale_id = s.id
      LEFT JOIN clientes c       ON c.id = s.cliente_id
      LEFT JOIN notas_credito nc ON nc.sale_id = s.id
      ${where}
      ORDER BY s.id DESC
      LIMIT ? OFFSET ?
    `, [...params, limit, offset]);

    const ventasConItems = ventas.map(v => {
      const items = all(`SELECT * FROM sale_items WHERE sale_id = ?`, [v.id]);
      const tipoLetra = ({1:'A',6:'B',11:'C'})[Number(v.factura_tipo_cbte)] || null;

      // Subtotal antes del descuento general
      const subtotal = items.reduce((s, i) => s + Number(i.subtotal || (i.price * i.qty) || 0), 0);

      // Monto del descuento general de la venta (sea % o $ fijo)
      let descuento_monto = 0;
      if (Number(v.discount_pct) > 0)        descuento_monto = subtotal * (Math.min(Number(v.discount_pct), 100) / 100);
      else if (Number(v.discount_fixed) > 0) descuento_monto = Math.min(Number(v.discount_fixed), subtotal);
      descuento_monto = Math.round(descuento_monto * 100) / 100;

      // Items cuyo precio se tocó a mano + cuánta plata se resignó en ellos
      const itemsEditados = items.filter(i => Number(i.precio_editado) === 1);
      const ajuste_manual = Math.round(itemsEditados.reduce((s, i) =>
        s + ((Number(i.price_original) || 0) - Number(i.price || 0)) * Number(i.qty || 0), 0) * 100) / 100;

      return {
        ...v,
        monto_metodo: metodo ? _partePorMetodo(v, metodo) : null,
        facturada: !!v.factura_id,
        tiene_nc: !!v.nc_id,
        nc_tipo_letra: ({3:'A',8:'B',13:'C'})[Number(v.nc_tipo_cbte)] || null,
        es_cuenta_corriente: !!v.es_cuenta_corriente,
        factura_tipo_letra: tipoLetra,
        subtotal: Math.round(subtotal * 100) / 100,
        descuento_monto,
        precios_editados: itemsEditados.length,
        ajuste_manual,
        items
      };
    });

    res.json({ ventas: ventasConItems, total, resumen, page: Number(page), limit });
  } catch(e) {
    console.error('Error en /api/ventas/buscar:', e.message);
    res.status(500).json({ error: e.message });
  }
});

// ── POST /api/ventas/:id/anular ────────────────────────────────
router.post('/ventas/:id/anular', requireAccion('anular_ventas'), (req, res) => {
  try {
    const { anularVenta } = require('../services/sales.service');
    const sale_id = Number(req.params.id);
    const { motivo } = req.body;
    const usuario = req.session?.user?.name || 'Admin';

    if (!motivo || !motivo.trim()) {
      return res.status(400).json({ error: 'El motivo de anulación es obligatorio' });
    }

    const result = anularVenta({ sale_id, motivo: motivo.trim(), usuario });
    res.json(result);
  } catch(e) {
    console.error('Anular venta error:', e.message);
    res.status(400).json({ error: e.message });
  }
});

// ── Caja ──────────────────────────────────────────────────────
router.post('/caja/open',    cajaCtrl.open);
router.post('/caja/close',   cajaCtrl.close);
router.get('/caja/current',  cajaCtrl.current);
router.get('/reportes/caja', cajaCtrl.view);

// ── Payment Methods ───────────────────────────────────────────

// Asegurar que la tabla existe con todas las columnas
function ensurePMTable(db) {
  db.prepare(`CREATE TABLE IF NOT EXISTS payment_methods (
    id                   INTEGER PRIMARY KEY AUTOINCREMENT,
    nombre               TEXT    NOT NULL DEFAULT '',
    tipo                 TEXT    NOT NULL DEFAULT 'otro',
    icono                TEXT    NOT NULL DEFAULT 'bi-cash',
    color                TEXT    NOT NULL DEFAULT 'cyan',
    activo               INTEGER NOT NULL DEFAULT 1,
    recargo_cliente_pct  REAL    NOT NULL DEFAULT 0,
    comision_interna_pct REAL    NOT NULL DEFAULT 0
  )`).run();
}

router.get('/payment-methods', (req, res) => {
  try {
    const { all, db } = require('../db');
    ensurePMTable(db);
    const showAll = req.query.all === '1';
    const rows = showAll
      ? all(`SELECT * FROM payment_methods ORDER BY id ASC`)
      : all(`SELECT * FROM payment_methods WHERE activo = 1 ORDER BY id ASC`);

    // Normalizar: si nombre está vacío, usar el campo 'name' legacy
    const normalized = rows.map(r => ({
      ...r,
      nombre: r.nombre || r.name || 'Pago',
      icono:  r.icono  || 'bi-cash',
      tipo:   r.tipo   || 'otro',
      recargo_cliente_pct:  r.recargo_cliente_pct  || 0,
      comision_interna_pct: r.comision_interna_pct || 0,
    }));

    if (normalized.length) return res.json(normalized);

    // Fallback si la tabla está vacía: insertar defaults
    const defaults = [
      { nombre:'Efectivo',     tipo:'efectivo', icono:'bi-cash-stack',          color:'green' },
      { nombre:'Débito',       tipo:'otro',     icono:'bi-credit-card',          color:'blue'  },
      { nombre:'Crédito',      tipo:'otro',     icono:'bi-credit-card-2-front',  color:'purple'},
      { nombre:'Transferencia',tipo:'otro',     icono:'bi-phone',                color:'cyan'  },
    ];
    const cols2 = PM_LEGACY_NAME_NOTNULL
      ? `nombre,name,tipo,icono,color,activo,recargo_cliente_pct,comision_interna_pct`
      : `nombre,tipo,icono,color,activo,recargo_cliente_pct,comision_interna_pct`;
    const vals2 = PM_LEGACY_NAME_NOTNULL
      ? `(?,?,?,?,?,1,0,0)`
      : `(?,?,?,?,1,0,0)`;
    const ins = db.prepare(`INSERT INTO payment_methods (${cols2}) VALUES ${vals2}`);
    defaults.forEach(d => {
      PM_LEGACY_NAME_NOTNULL
        ? ins.run(d.nombre, d.nombre, d.tipo, d.icono, d.color)
        : ins.run(d.nombre, d.tipo, d.icono, d.color);
    });
    res.json(all(`SELECT * FROM payment_methods ORDER BY id ASC`));
  } catch(e) {
    console.error('[GET /payment-methods]', e.message);
    res.status(500).json({ error: e.message });
  }
});

// GET individual (para editar)
router.get('/payment-methods/:id', (req, res) => {
  try {
    const { get } = require('../db');
    const row = get(`SELECT * FROM payment_methods WHERE id = ?`, [Number(req.params.id)]);
    if (!row) return res.status(404).json({ error: 'No encontrado' });
    res.json({
      ...row,
      nombre: row.nombre || row.name || '',
      recargo_cliente_pct:  row.recargo_cliente_pct  || 0,
      comision_interna_pct: row.comision_interna_pct || 0,
    });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

router.post('/payment-methods', (req, res) => {
  try {
    const { run, all, db } = require('../db');
    ensurePMTable(db);
    const {
      nombre, tipo = 'otro', icono = 'bi-cash', color = 'cyan',
      recargo_cliente_pct = 0, comision_interna_pct = 0
    } = req.body;
    if (!nombre) return res.status(400).json({ error: 'nombre es requerido' });
    if (PM_LEGACY_NAME_NOTNULL) {
      run(`INSERT INTO payment_methods (nombre, name, tipo, icono, color, activo, recargo_cliente_pct, comision_interna_pct)
           VALUES (?, ?, ?, ?, ?, 1, ?, ?)`,
        [String(nombre), String(nombre), String(tipo), String(icono), String(color),
         Number(recargo_cliente_pct) || 0, Number(comision_interna_pct) || 0]);
    } else {
      run(`INSERT INTO payment_methods (nombre, tipo, icono, color, activo, recargo_cliente_pct, comision_interna_pct)
           VALUES (?, ?, ?, ?, 1, ?, ?)`,
        [String(nombre), String(tipo), String(icono), String(color),
         Number(recargo_cliente_pct) || 0, Number(comision_interna_pct) || 0]);
    }
    res.json(all(`SELECT * FROM payment_methods ORDER BY id ASC`));
  } catch(e) { res.status(500).json({ error: e.message }); }
});

router.put('/payment-methods/:id', (req, res) => {
  try {
    const { run, all } = require('../db');
    const {
      nombre, tipo = 'otro', icono = 'bi-cash', color = 'cyan', activo,
      recargo_cliente_pct = 0, comision_interna_pct = 0
    } = req.body;
    run(`UPDATE payment_methods
         SET nombre=?, tipo=?, icono=?, color=?, activo=?,
             recargo_cliente_pct=?, comision_interna_pct=?
         WHERE id=?`,
      [String(nombre), String(tipo), String(icono), String(color),
       activo !== undefined ? (activo ? 1 : 0) : 1,
       Number(recargo_cliente_pct) || 0, Number(comision_interna_pct) || 0,
       Number(req.params.id)]);
    res.json(all(`SELECT * FROM payment_methods ORDER BY id ASC`));
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// Toggle activo/inactivo
router.patch('/payment-methods/:id/toggle', (req, res) => {
  try {
    const { run, get } = require('../db');
    const row = get(`SELECT activo FROM payment_methods WHERE id=?`, [Number(req.params.id)]);
    if (!row) return res.status(404).json({ error: 'No encontrado' });
    run(`UPDATE payment_methods SET activo=? WHERE id=?`, [row.activo ? 0 : 1, Number(req.params.id)]);
    res.json({ ok: true });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

router.delete('/payment-methods/:id', (req, res) => {
  try {
    const { run } = require('../db');
    run(`DELETE FROM payment_methods WHERE id=?`, [Number(req.params.id)]);
    res.json({ ok: true });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// ── Clientes ──────────────────────────────────────────────────
router.get('/clientes/buscar', (req, res) => {
  try {
    const { q } = req.query;
    if (!q) return res.json([]);
    res.json(require('../services/clientes.service').search(q));
  } catch(e) { res.status(500).json({ error: e.message }); }
});

router.get('/clientes', (req, res) => {
  try {
    const { q } = req.query;
    const svc = require('../services/clientes.service');
    res.json(q ? svc.search(q) : svc.list());
  } catch(e) { res.status(500).json({ error: e.message }); }
});

router.get('/clientes/:id/movimientos', (req, res) => {
  try {
    const { all } = require('../db');
    res.json(all(`SELECT * FROM cuenta_corriente WHERE cliente_id = ? ORDER BY id DESC`, [Number(req.params.id)]));
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// Historial de ventas del cliente (pagadas + fiadas)
router.get('/clientes/:id/ventas', (req, res) => {
  try {
    const svc = require('../services/clientes.service');
    res.json(svc.getHistorialVentas(Number(req.params.id)));
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// Estadísticas del cliente
router.get('/clientes/:id/estadisticas', (req, res) => {
  try {
    const svc = require('../services/clientes.service');
    res.json(svc.getEstadisticasCliente(Number(req.params.id)));
  } catch(e) { res.status(500).json({ error: e.message }); }
});

router.get('/clientes/:id', (req, res) => {
  try {
    const c = require('../services/clientes.service').findById(req.params.id);
    if (!c) return res.status(404).json({ error: 'No encontrado' });
    res.json(c);
  } catch(e) { res.status(500).json({ error: e.message }); }
});

router.post('/clientes', (req, res) => {
  try {
    const { nombre } = req.body;
    if (!nombre) return res.status(400).json({ error: 'nombre es obligatorio' });
    res.status(201).json(require('../services/clientes.service').create(req.body));
  } catch(e) { res.status(500).json({ error: e.message }); }
});

router.put('/clientes/:id', (req, res) => {
  try {
    const u = require('../services/clientes.service').update(req.params.id, req.body);
    if (!u) return res.status(404).json({ error: 'No encontrado' });
    res.json(u);
  } catch(e) { res.status(500).json({ error: e.message }); }
});

router.delete('/clientes/:id', (req, res) => {
  try {
    const id = Number(req.params.id);
    if (id === 1) return res.status(400).json({ error: 'No se puede eliminar Consumidor Final' });
    const { run } = require('../db');
    // Reasignar a Consumidor Final — cada UPDATE en su propio try por si la columna no existe aún
    const tablas = ['sales', 'clientes_movimientos', 'cuenta_corriente', 'presupuestos'];
    for (const t of tablas) {
      try { run(`UPDATE ${t} SET cliente_id = 1 WHERE cliente_id = ?`, [id]); } catch(_) {}
    }
    const ok = require('../services/clientes.service').remove(id);
    if (!ok) return res.status(400).json({ error: 'No se puede eliminar' });
    res.json({ ok: true });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

router.post('/clientes/:id/check-limite', (req, res) => {
  try {
    const { monto } = req.body;
    if (!monto) return res.status(400).json({ error: 'Falta monto' });
    const result = require('../services/clientes.service').checkLimite(Number(req.params.id), Number(monto));
    res.json(result);
  } catch(e) { res.status(500).json({ error: e.message }); }
});

router.post('/clientes/:id/cargo', (req, res) => {
  try {
    const { run } = require('../db');
    const { monto, descripcion } = req.body;
    if (!monto || monto <= 0) return res.status(400).json({ error: 'monto inválido' });
    run(`INSERT INTO cuenta_corriente (cliente_id, tipo, monto, descripcion) VALUES (?, 'cargo', ?, ?)`,
      [Number(req.params.id), Number(monto), descripcion || 'Cargo manual']);
    run(`UPDATE clientes SET saldo = saldo + ? WHERE id = ?`, [Number(monto), Number(req.params.id)]);
    res.json({ ok: true });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

router.post('/clientes/:id/pago', (req, res) => {
  try {
    const { monto, descripcion, metodo } = req.body;
    const importe = Number(monto);
    if (!Number.isFinite(importe) || importe <= 0) return res.status(400).json({ error: 'Monto inválido' });
    const out = require('../services/clientes.service').registrarPago(
      Number(req.params.id), importe, descripcion || 'Pago manual',
      { metodo, sucursal_id: req.session?.user?.sucursal_id || 1 }
    );
    res.json({ ok: true, ...out });
  } catch(e) { res.status(e.message === 'Cliente no encontrado' ? 404 : 500).json({ error: e.message }); }
});

// ── Sucursales ────────────────────────────────────────────────
router.get('/sucursales', (req, res) => {
  try { res.json(require('../services/sucursales.service').list()); }
  catch(e) { res.json([{ id: 1, nombre: 'Casa Central', activa: 1 }]); }
});
router.post('/sucursales', (req, res) => {
  try { res.status(201).json(require('../services/sucursales.service').create(req.body)); }
  catch(e) { res.status(400).json({ error: e.message }); }
});
router.put('/sucursales/:id', (req, res) => {
  try {
    const u = require('../services/sucursales.service').update(req.params.id, req.body);
    if (!u) return res.status(404).json({ error: 'No encontrada' });
    res.json(u);
  } catch(e) { res.status(400).json({ error: e.message }); }
});
router.delete('/sucursales/:id', (req, res) => {
  try {
    const r = require('../services/sucursales.service').remove(req.params.id);
    if (!r.ok) return res.status(400).json(r);
    res.json({ ok: true });
  } catch(e) { res.status(400).json({ error: e.message }); }
});

// ── Config ────────────────────────────────────────────────────
router.get('/config', (req, res) => {
  try {
    const { all } = require('../db');
    const rows = all(`SELECT key, value FROM config`);
    const cfg  = {};
    // Claves y contraseñas del negocio (Gmail, Mercado Pago, certificados de AFIP):
    // solo las ve el administrador (las usa en Ajustes). Ninguna otra pantalla las necesita.
    const esAdmin = String(req.session?.user?.role || '').toLowerCase() === 'admin';
    const SECRETO = require('../services/config.service').CLAVE_SECRETA;
    rows.forEach(r => { if (esAdmin || !SECRETO.test(r.key)) cfg[r.key] = r.value; });
    // La foto de la pantalla de ingreso es pesada: no viaja acá (se ve en /img/login-foto)
    if ('login_foto' in cfg) { cfg.login_foto_tiene = cfg.login_foto ? '1' : ''; delete cfg.login_foto; }
    // Claves internas de notificaciones y de la conexión con la Central AxSoft: nunca salen por acá
    Object.keys(cfg).forEach(k => { if (/^(vapid_|cobro_)/.test(k)) delete cfg[k]; });
    res.json(cfg);
  } catch(e) { res.json({}); }
});

router.put('/config', requireAdmin, (req, res) => {
  try {
    const { run } = require('../db');
    run(`CREATE TABLE IF NOT EXISTS config (key TEXT PRIMARY KEY, value TEXT)`);
    for (const [key, value] of Object.entries(req.body)) {
      if (String(key).startsWith('sistema_')) continue;   // tipo de negocio y módulos: solo desde el panel de AxSoft
      run(`INSERT INTO config (key, value) VALUES (?, ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
        [String(key), value !== null && value !== undefined ? String(value) : '']);
    }
    const { all } = require('../db');
    const rows = all(`SELECT key, value FROM config`);
    const cfg  = {};
    rows.forEach(r => { cfg[r.key] = r.value; });
    if ('login_foto' in cfg) { cfg.login_foto_tiene = cfg.login_foto ? '1' : ''; delete cfg.login_foto; }
    // Claves internas de notificaciones y de la conexión con la Central AxSoft: nunca salen por acá
    Object.keys(cfg).forEach(k => { if (/^(vapid_|cobro_)/.test(k)) delete cfg[k]; });
    res.json(cfg);
  } catch(e) { res.status(500).json({ error: e.message }); }
});

router.post('/config', requireAdmin, (req, res) => {
  try {
    const { run } = require('../db');
    run(`CREATE TABLE IF NOT EXISTS config (key TEXT PRIMARY KEY, value TEXT)`);
    for (const [key, value] of Object.entries(req.body)) {
      if (String(key).startsWith('sistema_')) continue;   // tipo de negocio y módulos: solo desde el panel de AxSoft
      run(`INSERT INTO config (key, value) VALUES (?, ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
        [String(key), String(value)]);
    }
    try {
      require('../services/auditoria.service').registrar({
        tipo: 'ajuste_config',
        usuario: req.session?.user?.name || req.session?.user?.nombre || null,
        sucursal_id: res.locals?.sucursal_id || null,
        detalle: `Se guardaron cambios en Ajustes: ${Object.keys(req.body).join(', ')}`,
        entidad: 'config',
      });
    } catch (_) {}
    res.json({ ok: true });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// ── Users ─────────────────────────────────────────────────────
router.get('/users', (req, res) => {
  try { res.json(require('../services/auth.service').listUsers()); }
  catch(e) { res.status(500).json({ error: e.message }); }
});

router.post('/users', (req, res) => {
  try {
    const nuevo = require('../services/auth.service').createUser(req.body);
    try {
      require('../services/auditoria.service').registrar({
        tipo: 'ajuste_config',
        usuario: req.session?.user?.name || req.session?.user?.nombre || null,
        sucursal_id: res.locals?.sucursal_id || null,
        detalle: `Nuevo usuario/vendedor creado: ${req.body?.nombre || req.body?.username || ''}`,
        entidad: 'usuarios',
      });
    } catch (_) {}
    res.status(201).json(nuevo);
  }
  catch(e) { res.status(400).json({ error: e.message }); }
});

router.put('/users/:id', (req, res) => {
  try { res.json(require('../services/auth.service').updateUser(Number(req.params.id), req.body)); }
  catch(e) { res.status(400).json({ error: e.message }); }
});

router.delete('/users/:id', (req, res) => {
  try {
    require('../services/auth.service').deleteUser(Number(req.params.id));
    try {
      require('../services/auditoria.service').registrar({
        tipo: 'ajuste_config',
        usuario: req.session?.user?.name || req.session?.user?.nombre || null,
        sucursal_id: res.locals?.sucursal_id || null,
        detalle: `Usuario/vendedor #${req.params.id} eliminado`,
        entidad: 'usuarios',
      });
    } catch (_) {}
    res.json({ ok: true });
  }
  catch(e) { res.status(400).json({ error: e.message }); }
});

router.patch('/users/:id/password', (req, res) => {
  try {
    const { password } = req.body;
    if (!password || password.length < 4) return res.status(400).json({ error: 'Mínimo 4 caracteres' });
    require('../services/auth.service').changePassword(Number(req.params.id), password);
    res.json({ ok: true });
  } catch(e) { res.status(400).json({ error: e.message }); }
});

// ── Reporte métodos de pago ────────────────────────────────────
router.get('/reporte/metodos', (req, res) => {
  try {
    const { all } = require('../db');
    const { desde, hasta } = req.query;
    if (!desde || !hasta) return res.status(400).json({ error: 'desde y hasta son requeridos' });

    const ventas = all(`
      SELECT id, total, payment_method, cash_received, monto_mixto2, created_at
      FROM sales
      WHERE DATE(created_at) >= ? AND DATE(created_at) <= ?
        AND COALESCE(status,'completada') != 'anulada'
      ORDER BY id DESC
    `, [desde, hasta]);

    // Traer comisiones configuradas
    const pms = all(`SELECT nombre, comision_interna_pct FROM payment_methods`);
    const comisionMap = {};
    pms.forEach(p => { comisionMap[p.nombre] = p.comision_interna_pct || 0; });

    const comisionDe = nombre => {
      const k = pagos.norm(nombre);
      const hit = pms.find(p => pagos.norm(p.nombre) === k);
      return hit ? (hit.comision_interna_pct || 0) : 0;
    };
    const mapa = pagos.agruparPorMetodo(ventas).map(m => {
      const comision_pct = comisionDe(m.payment_method);
      const comision_monto = m.total * (comision_pct / 100);
      return { metodo: m.payment_method, total: m.total, cantidad: m.count, comision_pct, comision_monto, neto: m.total - comision_monto };
    });

    res.json({
      metodos: mapa,
      ventas,
      desde,
      hasta,
      totalGeneral: ventas.reduce((s, v) => s + Number(v.total), 0),
    });
  } catch(e) {
    res.status(500).json({ error: e.message });
  }
});

// GET /api/reporte/metodos.xlsx — exportación Excel
router.get('/reporte/metodos.xlsx', (req, res) => {
  try {
    const XLSX = require('xlsx');
    const { all } = require('../db');
    const { desde, hasta } = req.query;
    if (!desde || !hasta) return res.status(400).json({ error: 'desde y hasta son requeridos' });

    const ventas = all(`
      SELECT id, total, payment_method, cash_received, monto_mixto2, created_at
      FROM sales WHERE DATE(created_at) >= ? AND DATE(created_at) <= ?
        AND COALESCE(status,'completada') != 'anulada'
      ORDER BY id DESC
    `, [desde, hasta]);

    const pms = all(`SELECT nombre, comision_interna_pct FROM payment_methods`);
    const comisionMap = {};
    pms.forEach(p => { comisionMap[p.nombre] = p.comision_interna_pct || 0; });

    const comisionDe = nombre => {
      const k = pagos.norm(nombre);
      const hit = pms.find(p => pagos.norm(p.nombre) === k);
      return hit ? (hit.comision_interna_pct || 0) : 0;
    };
    const metodos = pagos.agruparPorMetodo(ventas).map(m => {
      const comision_pct = comisionDe(m.payment_method);
      const comision_monto = m.total * (comision_pct / 100);
      return { metodo: m.payment_method, total: m.total, cantidad: m.count, comision_pct, comision_monto, neto: m.total - comision_monto };
    });
    const totalBruto    = metodos.reduce((s, m) => s + m.total, 0);
    const totalComision = metodos.reduce((s, m) => s + m.comision_monto, 0);
    const totalNeto     = totalBruto - totalComision;
    const fmt = n => Number(n).toLocaleString('es-AR', { minimumFractionDigits: 2 });

    const wb = XLSX.utils.book_new();

    // ── Hoja 1: Resumen ──
    const resumenData = [
      ['REPORTE DE VENTAS POR MÉTODO DE PAGO'],
      [`Período: ${desde} al ${hasta}`],
      [],
      ['TOTAL BRUTO', `$${fmt(totalBruto)}`],
      ['COMISIONES', `- $${fmt(totalComision)}`],
      ['LO QUE TE LLEGA', `$${fmt(totalNeto)}`],
      ['TRANSACCIONES', ventas.length],
      [],
      ['RESUMEN POR MÉTODO'],
      ['Método', 'Transacciones', 'Ticket Promedio', 'Total Bruto', 'Comisión %', 'Comisión $', 'Lo que te llega'],
      ...metodos.map(m => [
        m.metodo,
        m.cantidad,
        m.cantidad > 0 ? Number((m.total / m.cantidad).toFixed(2)) : 0,
        m.total,
        m.comision_pct > 0 ? `${m.comision_pct}%` : '—',
        m.comision_monto > 0 ? -m.comision_monto : '—',
        m.neto,
      ]),
      [],
      ['TOTAL', ventas.length, '—', totalBruto, '—', totalComision > 0 ? -totalComision : '—', totalNeto],
    ];

    const wsResumen = XLSX.utils.aoa_to_sheet(resumenData);
    wsResumen['!cols'] = [{wch:28},{wch:14},{wch:16},{wch:16},{wch:12},{wch:14},{wch:16}];
    XLSX.utils.book_append_sheet(wb, wsResumen, 'Resumen');

    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="reporte-metodos-${desde}-${hasta}.xlsx"`);
    res.send(buf);
  } catch(e) {
    console.error('reporte xlsx =>', e);
    res.status(500).json({ error: e.message });
  }
});

// GET /api/historial.xlsx — exportación Excel completa con categoría, lista de precios y resúmenes
router.get('/historial.xlsx', (req, res) => {
  try {
    const XLSX = require('xlsx');
    const { all } = require('../db');
    const { desde, hasta, metodo, q } = req.query;

    const fmt  = n => Number(n || 0);
    const peso = n => fmt(n); // numérico para que Excel lo tome como número

    // ── Condiciones de filtro ──
    let conditions = ["COALESCE(s.status,'completada') != 'anulada'"];
    let params = [];
    if (desde)  { conditions.push(`DATE(s.created_at) >= ?`); params.push(desde); }
    if (hasta)  { conditions.push(`DATE(s.created_at) <= ?`); params.push(hasta); }
    if (metodo && metodo !== 'todos') { conditions.push(`s.payment_method LIKE ?`); params.push(`%${metodo}%`); }
    if (q)      { conditions.push(`(CAST(s.id AS TEXT) LIKE ? OR si.name LIKE ? OR si.sku LIKE ?)`); params.push(`%${q}%`,`%${q}%`,`%${q}%`); }
    const where = 'WHERE ' + conditions.join(' AND ');

    const ventas = all(`
      SELECT DISTINCT s.id, s.total, s.payment_method, s.created_at,
        s.cash_received, s.monto_mixto2,
        COALESCE(s.status,'completada') AS status,
        c.nombre AS cliente_nombre
      FROM sales s
      LEFT JOIN sale_items si ON si.sale_id = s.id
      LEFT JOIN clientes c ON c.id = s.cliente_id
      ${where}
      ORDER BY s.id DESC
    `, params);

    const wb = XLSX.utils.book_new();

    // ══════════════════════════════════════════════
    // HOJA 1 — Detalle completo por ítem
    // ══════════════════════════════════════════════
    const h1 = [['Venta N°','Fecha','Hora','Método de pago','1° Método','Monto 1°','2° Método','Monto 2°','Cliente','Estado',
      'SKU','Producto','Categoría','Lista de precios',
      'Precio unitario','Precio costo','Margen %','Cantidad','Subtotal','Total venta']];

    ventas.forEach(v => {
      const d     = new Date(v.created_at.replace(' ','T'));
      const fecha = d.toLocaleDateString('es-AR');
      const hora  = d.toLocaleTimeString('es-AR',{hour:'2-digit',minute:'2-digit'});
      const cliente = v.cliente_nombre || 'Consumidor Final';

      const items = all(`
        SELECT si.sku, si.name, si.price, si.qty, si.subtotal,
               p.price_cost, p.margen, p.category,
               p.price        AS p_minorista,
               p.price_mayorista AS p_mayorista,
               p.price_tarjeta AS p_tarjeta
        FROM sale_items si
        LEFT JOIN products p ON p.sku = si.sku
        WHERE si.sale_id = ?
      `, [v.id]);

      if (!items.length) {
        const esMixtoXls = v.payment_method && v.payment_method.includes(' + ');
        const mXls = esMixtoXls ? v.payment_method.split(' + ') : [v.payment_method, ''];
        h1.push([v.id, fecha, hora, v.payment_method,
          mXls[0]||'', esMixtoXls ? peso(v.cash_received||0) : '',
          mXls[1]||'', esMixtoXls ? peso(v.monto_mixto2||0) : '',
          cliente, v.status,
          '—','—','—','—', 0,0,0,0,0, peso(v.total)]);
        return;
      }

      items.forEach((it, idx) => {
        const costo  = fmt(it.price_cost);
        const margen = costo > 0
          ? Number(((fmt(it.price) - costo) / costo * 100).toFixed(1))
          : (it.margen ? fmt(it.margen) : '');

        // Detectar lista de precios comparando precio vendido con precios del producto
        let lista = 'Minorista';
        const pv = fmt(it.price);
        if (it.p_mayorista && Math.abs(pv - fmt(it.p_mayorista)) < 0.01) lista = 'Mayorista';
        else if (it.p_tarjeta && Math.abs(pv - fmt(it.p_tarjeta)) < 0.01) lista = 'Tarjeta';

        const _esMxIt = v.payment_method && v.payment_method.includes(' + ');
        const _mxIt = _esMxIt ? v.payment_method.split(' + ') : [v.payment_method,''];
        h1.push([
          idx === 0 ? v.id        : '',
          idx === 0 ? fecha       : '',
          idx === 0 ? hora        : '',
          idx === 0 ? v.payment_method : '',
          idx === 0 ? (_mxIt[0]||'') : '',
          idx === 0 ? (_esMxIt ? peso(v.cash_received||0) : '') : '',
          idx === 0 ? (_mxIt[1]||'') : '',
          idx === 0 ? (_esMxIt ? peso(v.monto_mixto2||0) : '') : '',
          idx === 0 ? cliente     : '',
          idx === 0 ? v.status    : '',
          it.sku    || '—',
          it.name,
          it.category || 'Sin categoría',
          lista,
          peso(it.price),
          costo  || '',
          margen || '',
          fmt(it.qty),
          peso(it.subtotal),
          idx === 0 ? peso(v.total) : '',
        ]);
      });
    });

    const ws1 = XLSX.utils.aoa_to_sheet(h1);
    ws1['!cols'] = [
      {wch:9},{wch:12},{wch:7},{wch:22},{wch:16},{wch:12},{wch:16},{wch:12},{wch:20},{wch:12},
      {wch:16},{wch:32},{wch:18},{wch:14},
      {wch:14},{wch:13},{wch:10},{wch:10},{wch:12},{wch:13}
    ];
    XLSX.utils.book_append_sheet(wb, ws1, 'Detalle ventas');

    // ══════════════════════════════════════════════
    // HOJA 2 — Resumen por categoría
    // ══════════════════════════════════════════════
    const catMap = {};
    ventas.forEach(v => {
      const items = all(`
        SELECT si.name, si.price, si.qty, si.subtotal, p.category
        FROM sale_items si
        LEFT JOIN products p ON p.sku = si.sku
        WHERE si.sale_id = ?
      `, [v.id]);
      items.forEach(it => {
        const cat = it.category || 'Sin categoría';
        if (!catMap[cat]) catMap[cat] = { unidades: 0, subtotal: 0 };
        catMap[cat].unidades += fmt(it.qty);
        catMap[cat].subtotal += fmt(it.subtotal);
      });
    });
    const h2 = [['Categoría','Unidades vendidas','Total facturado']];
    Object.entries(catMap).sort((a,b) => b[1].subtotal - a[1].subtotal).forEach(([cat, d]) => {
      h2.push([cat, d.unidades, peso(d.subtotal)]);
    });
    h2.push(['TOTAL',
      Object.values(catMap).reduce((s,d)=>s+d.unidades,0),
      peso(Object.values(catMap).reduce((s,d)=>s+d.subtotal,0))
    ]);
    const ws2 = XLSX.utils.aoa_to_sheet(h2);
    ws2['!cols'] = [{wch:24},{wch:18},{wch:18}];
    XLSX.utils.book_append_sheet(wb, ws2, 'Por categoría');

    // ══════════════════════════════════════════════
    // HOJA 3 — Resumen por lista de precios
    // ══════════════════════════════════════════════
    const listaMap = { Minorista:{items:0,subtotal:0}, Mayorista:{items:0,subtotal:0}, Tarjeta:{items:0,subtotal:0} };
    ventas.forEach(v => {
      const items = all(`
        SELECT si.price, si.qty, si.subtotal,
               p.price AS p_minorista, p.price_mayorista AS p_mayorista, p.price_tarjeta AS p_tarjeta
        FROM sale_items si LEFT JOIN products p ON p.sku = si.sku
        WHERE si.sale_id = ?
      `, [v.id]);
      items.forEach(it => {
        const pv = fmt(it.price);
        let lista = 'Minorista';
        if (it.p_mayorista && Math.abs(pv - fmt(it.p_mayorista)) < 0.01) lista = 'Mayorista';
        else if (it.p_tarjeta && Math.abs(pv - fmt(it.p_tarjeta)) < 0.01) lista = 'Tarjeta';
        listaMap[lista].items    += fmt(it.qty);
        listaMap[lista].subtotal += fmt(it.subtotal);
      });
    });
    const h3 = [['Lista de precios','Unidades','Total facturado']];
    Object.entries(listaMap).forEach(([lista, d]) => {
      h3.push([lista, d.items, peso(d.subtotal)]);
    });
    const ws3 = XLSX.utils.aoa_to_sheet(h3);
    ws3['!cols'] = [{wch:18},{wch:12},{wch:18}];
    XLSX.utils.book_append_sheet(wb, ws3, 'Por lista de precios');

    // ══════════════════════════════════════════════
    // HOJA 4 — Resumen por método de pago
    // ══════════════════════════════════════════════
    const _ventasVig = pagos.vigentes(ventas);
    const h4 = [['Método de pago','Cantidad de ventas','Total recaudado']];
    pagos.agruparPorMetodo(ventas).forEach(m => { h4.push([m.payment_method, m.count, peso(m.total)]); });
    h4.push(['TOTAL', _ventasVig.length, peso(_ventasVig.reduce((s,v)=>s+fmt(v.total),0))]);
    const ws4 = XLSX.utils.aoa_to_sheet(h4);
    ws4['!cols'] = [{wch:22},{wch:20},{wch:18}];
    XLSX.utils.book_append_sheet(wb, ws4, 'Por método de pago');

    // ── Enviar ──
    const periodo = desde && hasta ? `${desde}-${hasta}` : new Date().toISOString().split('T')[0];
    const buf = XLSX.write(wb, { type:'buffer', bookType:'xlsx' });
    res.setHeader('Content-Type','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="historial-ventas-${periodo}.xlsx"`);
    res.send(buf);
  } catch(e) {
    console.error('historial xlsx =>', e);
    res.status(500).json({ error: e.message });
  }
});

// GET /api/sidebar/contadores — números chicos para las opciones del menú (vencimientos, stock).
// También hace de "latido": si no responde, el sidebar avisa que no hay conexión con el servidor.
// Cache corto por sucursal; ?fresh=1 lo saltea (lo usan las pantallas después de guardar algo).
const _sbCont = new Map();   // sucursal_id → { at, data }
router.get('/sidebar/contadores', (req, res) => {
  try {
    const suc = Number(res.locals.sucursal_id) || 1;
    const hit = _sbCont.get(suc);
    if (!req.query.fresh && hit && (Date.now() - hit.at) < 20000) return res.json(hit.data);
    const { get: dbGet } = require('../db');
    const data = { vencidos: 0, proximos7: 0, sin_stock: 0, stock_bajo: 0 };
    try {
      const v = require('../services/lotes.service').resumenCorto(suc);
      data.vencidos = Number(v.vencidos) || 0;
      data.proximos7 = Number(v.proximos7) || 0;
    } catch (e) {}
    try {
      // Mismos criterios que las notificaciones de la campanita (no pesables, con control de stock)
      const r = dbGet(`
        SELECT SUM(CASE WHEN stock <= 0 THEN 1 ELSE 0 END) AS sin,
               SUM(CASE WHEN stock > 0 AND stock <= 3 THEN 1 ELSE 0 END) AS bajo
        FROM products
        WHERE pesable = 0 AND COALESCE(venta_sin_stock,0) = 0
      `);
      data.sin_stock = Number(r && r.sin) || 0;
      data.stock_bajo = Number(r && r.bajo) || 0;
    } catch (e) {}
    _sbCont.set(suc, { at: Date.now(), data });
    res.json(data);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// GET /api/notificaciones — chequea stock bajo, pedidos urgentes, recordatorios
// Cache de 30s para no sobrecargar la DB en cada poll del cliente
// Algunas notificaciones (como las de copias de seguridad) son solo para administradores.
// La respuesta se cachea para todos, así que se filtra al responder.
function _paraUsuario(r, req) {
  const esAdmin = req.session?.user?.role === 'admin';
  const notifs = (r.notifs || []).filter(n => esAdmin || !n.soloAdmin);
  return { ...r, notifs, total: notifs.length };
}
let _notifCache = null;
let _notifCacheAt = 0;
const _NOTIF_TTL = 30000;

router.get('/notificaciones', (req, res) => {
  try {
    const now = Date.now();
    if (_notifCache && (now - _notifCacheAt) < _NOTIF_TTL) {
      return res.json(_paraUsuario(_notifCache, req));
    }
    const { all, get: dbGet } = require('../db');
    const notifs = [];

    // ── Problemas con las copias de seguridad ──
    try {
      const al = require('../services/backup_auto.service').alerta();
      if (al) {
        notifs.push({
          tipo: 'backup', icono: 'bi-hdd-fill', color: al.nivel === 'error' ? '#dc2626' : '#f59e0b',
          titulo: al.titulo, detalle: al.detalle, link: '/ajustes#sec-backups', id: 'backup_alerta', soloAdmin: true,
        });
      }
    } catch(e) {}

    // ── Stock bajo (≤ 3 unidades, no pesables, no sin-control-stock) ──
    try {
      const bajos = all(`
        SELECT id, sku, name, stock FROM products
        WHERE pesable = 0 AND COALESCE(venta_sin_stock,0) = 0
          AND stock > 0 AND stock <= 3
        ORDER BY stock ASC LIMIT 10
      `);
      bajos.forEach(p => {
        notifs.push({
          tipo: 'stock_bajo',
          icono: 'bi-exclamation-triangle-fill',
          color: '#f59e0b',
          titulo: `Stock bajo: ${p.name}`,
          detalle: `Solo quedan ${p.stock} unidad${p.stock > 1 ? 'es' : ''}`,
          link: '/inventario',
          id: `stock_${p.id}`,
        });
      });
    } catch(e) {}

    // ── Sin stock (= 0, no pesables) ──
    try {
      const sinStock = all(`
        SELECT id, sku, name FROM products
        WHERE pesable = 0 AND COALESCE(venta_sin_stock,0) = 0 AND stock <= 0
        ORDER BY name ASC LIMIT 8
      `);
      sinStock.forEach(p => {
        notifs.push({
          tipo: 'sin_stock',
          icono: 'bi-x-circle-fill',
          color: '#ef4444',
          titulo: `Sin stock: ${p.name}`,
          detalle: 'Stock agotado',
          link: '/inventario',
          id: `sinstock_${p.id}`,
        });
      });
    } catch(e) {}

    // ── Pedidos urgentes pendientes ──
    try {
      const urgentes = all(`
        SELECT id, titulo, cliente, recordatorio FROM pedidos
        WHERE estado = 'pendiente' AND prioridad = 'urgente'
        ORDER BY created_at ASC LIMIT 5
      `);
      urgentes.forEach(p => {
        notifs.push({
          tipo: 'pedido_urgente',
          icono: 'bi-journal-check',
          color: '#ef4444',
          titulo: `Pedido urgente: ${p.titulo}`,
          detalle: p.cliente ? `Cliente: ${p.cliente}` : 'Sin cliente asignado',
          link: '/pedidos',
          id: `pedido_${p.id}`,
        });
      });
    } catch(e) {}

    // ── Recordatorios vencidos o para hoy ──
    try {
      const hoy = new Date().toISOString().split('T')[0];
      const recordatorios = all(`
        SELECT id, titulo, tipo, recordatorio FROM pedidos
        WHERE estado = 'pendiente' AND recordatorio IS NOT NULL AND recordatorio <= ?
        ORDER BY recordatorio ASC LIMIT 5
      `, [hoy]);
      recordatorios.forEach(p => {
        const vencido = p.recordatorio < hoy;
        notifs.push({
          tipo: 'recordatorio',
          icono: 'bi-bell-fill',
          color: '#d97706',
          titulo: `Recordatorio: ${p.titulo}`,
          detalle: vencido ? `Venció el ${p.recordatorio}` : 'Para hoy',
          link: '/pedidos',
          id: `rec_${p.id}`,
        });
      });
    } catch(e) {}

    // ── Cuenta corriente / fiado pendiente de cobro (fuente real: clientes.saldo) ──
    try {
      const cc = dbGet(`SELECT COUNT(*) as n, COALESCE(SUM(saldo),0) as total FROM clientes WHERE saldo > 0`);
      if (cc?.n > 0) {
        notifs.push({
          tipo: 'fiado',
          icono: 'bi-cash-coin',
          color: '#6366f1',
          titulo: `${cc.n} cliente${cc.n > 1 ? 's' : ''} con cuenta corriente pendiente`,
          detalle: `Total a cobrar: $${Number(cc.total).toLocaleString('es-AR',{minimumFractionDigits:2})}`,
          link: '/reportes/ventas?tab=cuentacorriente',
          id: 'fiados_pendientes',
        });
      }
    } catch(e) {}

    // ── Deuda con proveedores ──
    try {
      const deudaProv = dbGet(`SELECT COALESCE(SUM(saldo),0) as total, COUNT(*) as n FROM proveedores WHERE saldo > 0`);
      if (deudaProv && deudaProv.total > 0) {
        notifs.push({
          tipo: 'deuda_proveedor',
          icono: 'bi-truck',
          color: '#ef4444',
          titulo: `Deuda con ${deudaProv.n} proveedor${deudaProv.n > 1 ? 'es' : ''}`,
          detalle: `Total: $${Number(deudaProv.total).toLocaleString('es-AR',{minimumFractionDigits:2})}`,
          link: '/proveedores',
          id: 'deuda_proveedores',
        });
      }
    } catch(e) {}

    // ── Novedades del sistema (changelog.json) ──
    try {
      const fs = require('fs');
      const path = require('path');
      const changelogPath = path.join(__dirname, '../../../changelog.json');
      if (fs.existsSync(changelogPath)) {
        const changelog = JSON.parse(fs.readFileSync(changelogPath, 'utf8'));
        const novedades = changelog.novedades || [];
        // unshift() invierte el orden, así que recorremos al revés
        // para que la novedad más reciente quede arriba de todo.
        [...novedades].reverse().forEach(n => {
          notifs.unshift({
            tipo: 'novedad',
            icono: n.icono || 'bi-stars',
            color: n.color || '#6366f1',
            titulo: `Novedad v${n.version}: ${n.titulo}`,
            detalle: n.detalle,
            imagen: n.imagen || '',
            link: n.link || '#',
            id: `novedad_${n.id}`,
          });
        });
      }
    } catch(e) {}

    const result = { notifs, total: notifs.length };
    _notifCache = result;
    _notifCacheAt = Date.now();
    res.json(_paraUsuario(result, req));
  } catch(e) {
    res.status(500).json({ error: e.message, notifs: [], total: 0 });
  }
});


// ── Exportar Excel de Gastos ──────────────────────────────────
router.get('/gastos.xlsx', (req, res) => {
  try {
    const XLSX = require('xlsx');
    const gastosService = require('../services/gastos.service');
    const { desde, hasta, categoria } = req.query;
    const hoy = new Date().toISOString().split('T')[0];
    const gastos  = gastosService.list({ desde: desde || hoy, hasta: hasta || hoy, categoria });
    const resumen = gastosService.getResumen({ desde: desde || hoy, hasta: hasta || hoy });
    const fmt = n => Number(n || 0);
    const fmtF = f => f ? new Date(f + 'T00:00:00').toLocaleDateString('es-AR') : '';

    const wb = XLSX.utils.book_new();
    const h1 = [['Fecha','Categoría','Descripción','Forma de pago','Estado','Monto']];
    gastos.forEach(g => {
      h1.push([fmtF(g.fecha), g.categoria||'Otros', g.descripcion||'',
               g.metodo_pago||'-', g.pagado?'Pagado':'Pendiente', fmt(g.monto)]);
    });
    h1.push(['','','','','TOTAL', fmt(resumen.total)]);
    const ws1 = XLSX.utils.aoa_to_sheet(h1);
    ws1['!cols'] = [{wch:12},{wch:18},{wch:36},{wch:16},{wch:12},{wch:14}];
    XLSX.utils.book_append_sheet(wb, ws1, 'Gastos');

    const h2 = [['Categoría','Cantidad','Total']];
    (resumen.porCategoria||[]).forEach(cat => h2.push([cat.categoria, cat.cantidad, fmt(cat.total)]));
    h2.push(['TOTAL', gastos.length, fmt(resumen.total)]);
    const ws2 = XLSX.utils.aoa_to_sheet(h2);
    ws2['!cols'] = [{wch:22},{wch:10},{wch:14}];
    XLSX.utils.book_append_sheet(wb, ws2, 'Por categoría');

    const periodo = desde && hasta ? `${desde}-${hasta}` : hoy;
    const buf = XLSX.write(wb, { type:'buffer', bookType:'xlsx' });
    res.setHeader('Content-Type','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition',`attachment; filename="gastos-${periodo}.xlsx"`);
    res.send(buf);
  } catch(e) {
    console.error('gastos xlsx =>', e);
    res.status(500).json({ error: e.message });
  }
});

module.exports = router;