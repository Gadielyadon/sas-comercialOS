// src/services/clientes.service.js
const { get, all, run, db } = require('../db');

function initClientesSchema() {
  ['documento TEXT', 'saldo REAL NOT NULL DEFAULT 0'].forEach(col => {
    try { run(`ALTER TABLE clientes ADD COLUMN ${col}`); } catch(e) {}
  });
  // Nuevas columnas opcionales
  ['telefono TEXT', 'email TEXT', 'direccion TEXT', 'limite_credito REAL DEFAULT NULL', 'categoria TEXT DEFAULT NULL'].forEach(col => {
    try { run(`ALTER TABLE clientes ADD COLUMN ${col}`); } catch(e) {}
  });
  // Mismos datos que ya se cargaban en Presupuestos, ahora también en la ficha del cliente
  ['cond_iva TEXT DEFAULT NULL', 'localidad TEXT DEFAULT NULL'].forEach(col => {
    try { run(`ALTER TABLE clientes ADD COLUMN ${col}`); } catch(e) {}
  });

  run(`CREATE TABLE IF NOT EXISTS clientes_movimientos (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    cliente_id  INTEGER NOT NULL,
    tipo        TEXT    NOT NULL CHECK(tipo IN ('cargo','pago')),
    monto       REAL    NOT NULL,
    descripcion TEXT    NOT NULL DEFAULT '',
    sale_id     INTEGER,
    saldo_post  REAL    NOT NULL DEFAULT 0,
    created_at  TEXT    NOT NULL DEFAULT (datetime('now','localtime')),
    FOREIGN KEY (cliente_id) REFERENCES clientes(id)
  )`);
  // Medio con el que se cobró un pago ('Efectivo', 'Transferencia'…). 'anulacion' = deuda revertida.
  try { run(`ALTER TABLE clientes_movimientos ADD COLUMN metodo TEXT`); } catch(e) {}
  try { run(`ALTER TABLE cuenta_corriente ADD COLUMN metodo TEXT`); } catch(e) {}
}

function list() {
  return all(`SELECT * FROM clientes ORDER BY CASE WHEN id = 1 THEN 0 ELSE 1 END, nombre ASC`);
}

// Búsqueda por nombre o documento (solo columnas que existen siempre)
function search(q, limit = 8) {
  const term = `%${q}%`;
  return all(
    `SELECT id, nombre, documento, saldo FROM clientes
     WHERE nombre LIKE ? OR documento LIKE ?
     ORDER BY CASE WHEN nombre LIKE ? THEN 0 ELSE 1 END, nombre ASC
     LIMIT ?`,
    [term, term, `${q}%`, limit]
  );
}

function findById(id) {
  return get(`SELECT * FROM clientes WHERE id = ?`, [Number(id)]);
}

function create({ nombre, documento, telefono, email, direccion, limite_credito, categoria, cond_iva, localidad }) {
  const r = run(
    `INSERT INTO clientes (nombre, documento, telefono, email, direccion, limite_credito, categoria, cond_iva, localidad) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [String(nombre), documento || null, telefono || null, email || null, direccion || null,
     limite_credito != null && limite_credito !== '' ? Number(limite_credito) : null,
     categoria || null, cond_iva || null, localidad || null]
  );
  return findById(r.lastInsertRowid);
}

function update(id, fields) {
  const c = findById(id);
  if (!c) return null;
  run(`UPDATE clientes SET nombre=?, documento=?, telefono=?, email=?, direccion=?, limite_credito=?, categoria=?, cond_iva=?, localidad=? WHERE id=?`,
    [
      fields.nombre     ?? c.nombre,
      fields.documento  ?? c.documento,
      fields.telefono   !== undefined ? (fields.telefono  || null) : c.telefono,
      fields.email      !== undefined ? (fields.email     || null) : c.email,
      fields.direccion  !== undefined ? (fields.direccion || null) : c.direccion,
      fields.limite_credito !== undefined
        ? (fields.limite_credito === '' || fields.limite_credito === null ? null : Number(fields.limite_credito))
        : c.limite_credito,
      fields.categoria !== undefined ? (fields.categoria || null) : (c.categoria || null),
      fields.cond_iva   !== undefined ? (fields.cond_iva  || null) : (c.cond_iva || null),
      fields.localidad  !== undefined ? (fields.localidad || null) : (c.localidad || null),
      Number(id)
    ]);
  return findById(id);
}

// Verifica si una venta supera el límite de crédito
// Retorna { ok: true } o { ok: false, saldo, limite, disponible }
function checkLimite(clienteId, montoVenta) {
  const c = findById(clienteId);
  if (!c || c.limite_credito == null) return { ok: true };
  const saldoActual   = c.saldo || 0;
  const disponible    = c.limite_credito - saldoActual;
  if (montoVenta > disponible) {
    return { ok: false, saldo: saldoActual, limite: c.limite_credito, disponible };
  }
  return { ok: true };
}

// Importación masiva — recibe array de objetos normalizados
// Retorna { creados, actualizados, errores }
function importMasivo(rows) {
  let creados = 0, actualizados = 0, errores = 0;
  for (const r of rows) {
    try {
      if (!r.nombre) { errores++; continue; }
      // Buscar duplicado por documento o nombre exacto
      let existente = null;
      if (r.documento) {
        existente = get(`SELECT * FROM clientes WHERE documento = ?`, [String(r.documento)]);
      }
      if (!existente) {
        existente = get(`SELECT * FROM clientes WHERE LOWER(nombre) = LOWER(?)`, [String(r.nombre)]);
      }
      if (existente) {
        update(existente.id, r);
        actualizados++;
      } else {
        create(r);
        creados++;
      }
    } catch(e) { errores++; }
  }
  return { creados, actualizados, errores };
}

function remove(id) {
  if (Number(id) === 1) return false;
  const r = run(`DELETE FROM clientes WHERE id = ?`, [Number(id)]);
  return r.changes > 0;
}

function getMovimientos(clienteId) {
  // Todos los movimientos manuales + ventas pagadas registradas
  const movs = all(
    `SELECT * FROM clientes_movimientos WHERE cliente_id = ? ORDER BY created_at ASC`,
    [Number(clienteId)]
  );

  // Ventas fiadas ya están en clientes_movimientos
  // Ventas pagadas también (tipo='venta_pagada')
  // Agregar items a cada movimiento que tenga sale_id
  return movs.map(m => {
    if (m.sale_id) {
      const items = all(
        `SELECT name as nombre, qty as cantidad, price as precio_unitario FROM sale_items WHERE sale_id = ?`,
        [m.sale_id]
      );
      return { ...m, items };
    }
    return m;
  });
}

function registrarCargo(clienteId, monto, descripcion = 'Cargo', saleId = null) {
  const c = findById(clienteId);
  if (!c) throw new Error('Cliente no encontrado');
  const nuevoSaldo = (c.saldo || 0) + Number(monto);
  run(`UPDATE clientes SET saldo = ? WHERE id = ?`, [nuevoSaldo, Number(clienteId)]);
  run(
    `INSERT INTO clientes_movimientos (cliente_id, tipo, monto, descripcion, sale_id, saldo_post)
     VALUES (?, 'cargo', ?, ?, ?, ?)`,
    [Number(clienteId), Number(monto), descripcion, saleId || null, nuevoSaldo]
  );
  return findById(clienteId);
}

// Registra un pago (o recarga de saldo a favor) del cliente.
//  • metodo: con qué pagó ('Efectivo' por defecto). Se guarda para poder rendir cuentas.
//  • Si pagó en EFECTIVO y hay caja abierta, el efectivo entra a la caja (así el cierre cuadra).
//  • Devuelve el cliente actualizado + { caja_ingreso, movimiento_id }.
// ─────────────────────────────────────────────────────────────
// Cobranzas: antigüedad de la deuda, último pago y totales (para la pantalla de Clientes)
// La deuda actual se arma con los cargos MÁS NUEVOS hasta completar el saldo
// (equivale a imputar los pagos a las deudas más viejas primero).
// ─────────────────────────────────────────────────────────────
function getResumenCobranza() {
  const hoy = new Date();
  const hoy0 = new Date(hoy.getFullYear(), hoy.getMonth(), hoy.getDate());
  const fecha = s => { const m = String(s || '').match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null; };
  const dias = s => { const d = fecha(s); return d ? Math.max(0, Math.round((hoy0 - d) / 86400000)) : null; };
  const r2 = n => Math.round(n * 100) / 100;
  const porCliente = {};
  const k = { total_adeudado: 0, clientes_deudores: 0, vencida30: 0, clientes_vencida30: 0, vencida60: 0, clientes_vencida60: 0,
              a_favor: 0, clientes_a_favor: 0, cobrado_mes: 0, cobros_mes: 0 };

  const deudores = all(`SELECT id, saldo FROM clientes WHERE saldo > 0.005 AND id <> 1`);
  if (deudores.length) {
    const cargos = {};
    all(`SELECT cliente_id, monto, created_at FROM clientes_movimientos
          WHERE tipo = 'cargo' AND cliente_id IN (SELECT id FROM clientes WHERE saldo > 0.005 AND id <> 1)
          ORDER BY cliente_id, id DESC`).forEach(m => { (cargos[m.cliente_id] = cargos[m.cliente_id] || []).push(m); });
    deudores.forEach(cl => {
      let resto = cl.saldo, masVieja = null, v30 = 0, v60 = 0;
      for (const m of (cargos[cl.id] || [])) {
        if (resto <= 0.005) break;
        const toma = Math.min(m.monto, resto); resto -= toma;
        masVieja = m.created_at;
        const d = dias(m.created_at);
        if (d != null && d > 30) v30 += toma;
        if (d != null && d > 60) v60 += toma;
      }
      porCliente[cl.id] = { dias: masVieja ? dias(masVieja) : null, desde: masVieja };
      k.total_adeudado += cl.saldo; k.clientes_deudores++;
      if (v30 > 0.005) { k.vencida30 += v30; k.clientes_vencida30++; }
      if (v60 > 0.005) { k.vencida60 += v60; k.clientes_vencida60++; }
    });
  }

  // Último pago real de cada cliente (las anulaciones de deuda no cuentan como pago)
  all(`SELECT cliente_id, monto, metodo, created_at FROM clientes_movimientos
        WHERE id IN (SELECT MAX(id) FROM clientes_movimientos
                      WHERE tipo = 'pago' AND LOWER(COALESCE(metodo, '')) <> 'anulacion' GROUP BY cliente_id)`)
    .forEach(p => {
      const o = porCliente[p.cliente_id] = porCliente[p.cliente_id] || {};
      o.ultimo_pago = { fecha: p.created_at, dias: dias(p.created_at), monto: p.monto, metodo: p.metodo || '' };
    });

  const fav = get(`SELECT COUNT(*) n, COALESCE(SUM(-saldo), 0) t FROM clientes WHERE saldo < -0.005`);
  k.a_favor = fav.t; k.clientes_a_favor = fav.n;
  const mes = `${hoy.getFullYear()}-${String(hoy.getMonth() + 1).padStart(2, '0')}-01`;
  const cob = get(`SELECT COUNT(*) n, COALESCE(SUM(monto), 0) t FROM clientes_movimientos
                    WHERE tipo = 'pago' AND LOWER(COALESCE(metodo, '')) <> 'anulacion' AND created_at >= ?`, [mes]);
  k.cobrado_mes = cob.t; k.cobros_mes = cob.n;
  Object.keys(k).forEach(x => { if (typeof k[x] === 'number') k[x] = r2(k[x]); });
  return { porCliente, kpis: k };
}

function registrarPago(clienteId, monto, descripcion = 'Pago', opts = {}) {
  const importe = Number(monto);
  if (!Number.isFinite(importe) || importe <= 0) throw new Error('Monto inválido');
  const c = findById(clienteId);
  if (!c) throw new Error('Cliente no encontrado');

  const metodo = String(opts.metodo || 'Efectivo').trim() || 'Efectivo';
  const esEfectivo = metodo.toLowerCase().replace(/\s+/g, '') === 'efectivo';
  let cajaIngreso = false;
  let movId = null;

  const tx = db.transaction(() => {
    const nuevoSaldo = Math.round(((c.saldo || 0) - importe) * 100) / 100;
    run(`UPDATE clientes SET saldo = ? WHERE id = ?`, [nuevoSaldo, Number(clienteId)]);
    const r = run(
      `INSERT INTO clientes_movimientos (cliente_id, tipo, monto, descripcion, saldo_post, metodo)
       VALUES (?, 'pago', ?, ?, ?, ?)`,
      [Number(clienteId), importe, descripcion, nuevoSaldo, metodo]
    );
    movId = r.lastInsertRowid;
    // Libro "Cuenta" (es el que muestra la pantalla de cuenta corriente)
    run(
      `INSERT INTO cuenta_corriente (cliente_id, tipo, monto, descripcion, metodo) VALUES (?, 'pago', ?, ?, ?)`,
      [Number(clienteId), importe, `${descripcion} (${metodo})`, metodo]
    );
    if (esEfectivo) {
      const caja = require('./caja.service');
      const ing = caja.registrarIngreso(
        opts.sucursal_id || 1, importe,
        `Cobro de cuenta corriente — ${c.nombre}`,
        { categoria: 'cobro_deuda', origen: 'cliente_pago', origen_id: movId, usuario: opts.usuario || null }
      );
      cajaIngreso = !!ing.ok;
    }
  });
  tx();

  return { ...findById(clienteId), caja_ingreso: cajaIngreso, movimiento_id: movId, metodo };
}

// ─────────────────────────────────────────────────────────────
// Historial de ventas del cliente (pagadas + fiadas)
// ─────────────────────────────────────────────────────────────
function getHistorialVentas(clienteId, limit = 200) {
  const ventas = all(
    `SELECT
       s.id,
       s.total,
       s.payment_method,
       s.status,
       s.discount_pct,
       s.discount_fixed,
       s.created_at
     FROM sales s
     WHERE s.cliente_id = ?
       AND s.status != 'anulada'
     ORDER BY s.created_at DESC
     LIMIT ?`,
    [Number(clienteId), limit]
  );

  return ventas.map(v => {
    const items = all(
      `SELECT name, qty, price, subtotal FROM sale_items WHERE sale_id = ?`,
      [v.id]
    );
    return { ...v, items };
  });
}

// Estadísticas resumidas del cliente
function getEstadisticasCliente(clienteId) {
  const row = get(
    `SELECT
       COUNT(*)                          AS total_ventas,
       COALESCE(SUM(total), 0)           AS total_comprado,
       COALESCE(AVG(total), 0)           AS ticket_promedio,
       COALESCE(MAX(total), 0)           AS venta_maxima,
       MAX(created_at)                   AS ultima_compra
     FROM sales
     WHERE cliente_id = ?
       AND status != 'anulada'`,
    [Number(clienteId)]
  );

  const topProducto = get(
    `SELECT si.name, SUM(si.qty) AS veces
     FROM sale_items si
     JOIN sales s ON s.id = si.sale_id
     WHERE s.cliente_id = ?
       AND s.status != 'anulada'
     GROUP BY si.name
     ORDER BY veces DESC
     LIMIT 1`,
    [Number(clienteId)]
  );

  return { ...row, top_producto: topProducto || null };
}

// ─────────────────────────────────────────────────────────────
// ESTADO DE CUENTA para mandarle al cliente: todas sus compras
// (pagadas y fiadas) con el estado de cada una, y los pagos.
// Lo que se debe se imputa a los cargos MÁS NUEVOS hasta completar
// el saldo (= los pagos cancelan primero las deudas más viejas),
// igual que en el resumen de cobranzas.
// ─────────────────────────────────────────────────────────────
function estadoDeCuenta(clienteId, { desde = null, hasta = null } = {}) {
  const cliente = findById(clienteId);
  if (!cliente) throw new Error('Cliente no encontrado');
  const id = Number(clienteId);
  const okFecha = f => /^\d{4}-\d{2}-\d{2}$/.test(String(f || ''));
  desde = okFecha(desde) ? desde : null;
  hasta = okFecha(hasta) ? hasta : null;
  const enRango = s => { const d = String(s || '').slice(0, 10); return (!desde || d >= desde) && (!hasta || d <= hasta); };
  const r2 = n => Math.round(Number(n || 0) * 100) / 100;

  // Libro de la deuda: cuenta_corriente (ventas fiadas, cargos manuales y pagos).
  // Bases viejas sin ese libro: se usa clientes_movimientos, sin los "cargos" informativos
  // que dejan las ventas pagadas.
  let libro = [];
  try { libro = all(`SELECT id, tipo, monto, descripcion, sale_id, created_at, metodo FROM cuenta_corriente WHERE cliente_id = ? ORDER BY id ASC`, [id]); } catch (e) {}
  if (!libro.length) {
    libro = all(`SELECT id, tipo, monto, descripcion, sale_id, created_at, metodo FROM clientes_movimientos WHERE cliente_id = ? ORDER BY id ASC`, [id])
      .filter(m => m.tipo === 'pago' || !m.sale_id || /fiado/i.test(m.descripcion || ''));
  }
  const cargos = libro.filter(m => m.tipo === 'cargo');

  // Imputación: el saldo actual se reparte entre los cargos más nuevos
  let resto = Math.max(0, Number(cliente.saldo || 0));
  const pendientePorCargo = {};
  for (let i = cargos.length - 1; i >= 0; i--) {
    const toma = Math.min(Number(cargos[i].monto || 0), resto);
    pendientePorCargo[cargos[i].id] = toma;
    resto -= toma;
  }
  const fiadoPorVenta = {}, pendientePorVenta = {};
  cargos.forEach(c => {
    if (!c.sale_id) return;
    fiadoPorVenta[c.sale_id] = (fiadoPorVenta[c.sale_id] || 0) + Number(c.monto || 0);
    pendientePorVenta[c.sale_id] = (pendientePorVenta[c.sale_id] || 0) + (pendientePorCargo[c.id] || 0);
  });

  const estadoDe = (total, fiado, pendiente) => {
    if (!fiado || pendiente <= 0.005) return { estado: 'pagada', estado_txt: 'Pagada' };
    if (pendiente >= total - 0.005) return { estado: 'pendiente', estado_txt: 'Pendiente' };
    return { estado: 'parcial', estado_txt: 'Pago parcial' };
  };

  const ventas = all(`SELECT id, total, payment_method, created_at FROM sales
                       WHERE cliente_id = ? AND COALESCE(status,'') <> 'anulada'
                       ORDER BY created_at ASC, id ASC`, [id])
    .filter(v => enRango(v.created_at))
    .map(v => {
      const fiado = r2(fiadoPorVenta[v.id] || 0), pendiente = r2(pendientePorVenta[v.id] || 0);
      const items = all(`SELECT name, qty, price, subtotal FROM sale_items WHERE sale_id = ?`, [v.id]);
      return { ...v, tipo: 'venta', numero: '#' + v.id, items, fiado, pendiente, ...estadoDe(Number(v.total || 0), fiado, pendiente) };
    });

  // Cargos manuales (deudas cargadas a mano, sin venta)
  const manuales = cargos.filter(c => !c.sale_id && enRango(c.created_at)).map(c => {
    const pendiente = r2(pendientePorCargo[c.id] || 0);
    return { id: null, tipo: 'cargo', numero: '—', created_at: c.created_at, total: Number(c.monto || 0),
             payment_method: 'Cuenta corriente', items: [{ name: c.descripcion || 'Cargo', qty: 1 }],
             fiado: Number(c.monto || 0), pendiente, ...estadoDe(Number(c.monto || 0), Number(c.monto || 0), pendiente) };
  });

  const filas = [...ventas, ...manuales].sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));

  const pagos = libro.filter(m => m.tipo === 'pago' && enRango(m.created_at))
    .map(p => ({ ...p, metodo: String(p.metodo || '').toLowerCase() === 'anulacion' ? 'Anulación de deuda' : (p.metodo || '') }));

  return {
    cliente, desde, hasta,
    ventas: filas,
    pagos,
    resumen: {
      cant_ventas: ventas.length,
      total_comprado: r2(filas.reduce((s, v) => s + Number(v.total || 0), 0)),
      total_pagos: r2(pagos.reduce((s, p) => s + Number(p.monto || 0), 0)),
      pendientes: filas.filter(v => v.estado !== 'pagada').length,
      saldo: r2(cliente.saldo || 0),
    },
  };
}

module.exports = {
  estadoDeCuenta,
  getResumenCobranza,
  initClientesSchema, list, search, findById,
  create, update, remove,
  getMovimientos, registrarCargo, registrarPago,
  checkLimite, importMasivo,
  getHistorialVentas, getEstadisticasCliente,
};