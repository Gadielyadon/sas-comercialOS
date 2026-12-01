// src/services/dashboard.service.js
// ─────────────────────────────────────────────────────────────────────────────
// Resumen del sistema para el Dashboard.
// Junta en UN solo objeto los datos reales de TODAS las secciones:
// ventas, caja, inventario, vencimientos, clientes, proveedores, gastos,
// pedidos, presupuestos, remitos, facturación, catálogo y sucursales.
//
// Reglas que respeta (para que los números coincidan con el resto del sistema):
//   • Las ventas ANULADAS nunca se suman.
//   • El día corta a las 00:00 hora Argentina (igual que main.routes.js).
//   • El stock sale de `existencias` (fuente de verdad por sucursal).
//   • Si una sección falla o no tiene datos, el resto del dashboard sigue andando.
// ─────────────────────────────────────────────────────────────────────────────
const { get, all } = require('../db');
const pagos = require('./pagos.service');

// ── Utilidades ───────────────────────────────────────────────────────────────
const NO_ANULADA = `COALESCE(s.status,'completada') != 'anulada'`;

function fechaArg(offsetDias = 0) {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Argentina/Buenos_Aires',
      year: 'numeric', month: '2-digit', day: '2-digit',
    }).format(new Date(Date.now() + offsetDias * 86400000));
  } catch (e) {
    return new Date(Date.now() + offsetDias * 86400000 - 3 * 3600000).toISOString().split('T')[0];
  }
}

const num = (v, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
const redondeo = (n) => Math.round(num(n) * 100) / 100;
const pct = (a, b) => (num(b) > 0 ? Math.round((num(a) / num(b)) * 100) : null);
const diffPct = (act, ant) => (num(ant) > 0 ? Math.round(((num(act) - num(ant)) / num(ant)) * 100) : null);

// Ejecuta una sección: si explota, devuelve el valor por defecto y lo loguea.
function seguro(nombre, fn, porDefecto) {
  try { return fn(); }
  catch (e) { console.error(`[dashboard] sección "${nombre}":`, e.message); return porDefecto; }
}

function whereSuc(sucursal_id, alias = '') {
  const col = alias ? `${alias}.sucursal_id` : 'sucursal_id';
  return sucursal_id ? `AND ${col} = ${Number(sucursal_id)}` : '';
}

// ── VENTAS ───────────────────────────────────────────────────────────────────
function ventas(sucursal_id) {
  const w = whereSuc(sucursal_id, 's');
  const hoy = fechaArg(0);
  const ayer = fechaArg(-1);
  const desdeMes = hoy.slice(0, 8) + '01';

  const dia = (f) => get(
    `SELECT COALESCE(SUM(s.total),0) AS total, COUNT(*) AS n FROM sales s
     WHERE DATE(s.created_at) = ? AND ${NO_ANULADA} ${w}`, [f]) || { total: 0, n: 0 };

  const vHoy = dia(hoy);
  const vAyer = dia(ayer);

  // Cobrado vs fiado de hoy (fiado = ventas que quedaron en cuenta corriente)
  const fiadoHoy = num(get(
    `SELECT COALESCE(SUM(s.total),0) AS t FROM sales s
     WHERE DATE(s.created_at) = ? AND ${NO_ANULADA} ${w}
       AND EXISTS (SELECT 1 FROM cuenta_corriente cc WHERE cc.sale_id = s.id AND cc.tipo = 'cargo')`, [hoy])?.t);

  // Mes actual vs mes anterior "a esta altura"
  const [Y, M, D] = hoy.split('-').map(Number);
  const p2 = (n) => String(n).padStart(2, '0');
  let pY = Y, pM = M - 1; if (pM === 0) { pM = 12; pY = Y - 1; }
  const ultPrev = new Date(pY, pM, 0).getDate();
  const desdeMesAnt = `${pY}-${p2(pM)}-01`;
  const hastaMesAnt = `${pY}-${p2(pM)}-${p2(Math.min(D, ultPrev))}`;
  const diasMes = new Date(Y, M, 0).getDate();

  const rango = (d, h) => get(
    `SELECT COALESCE(SUM(s.total),0) AS total, COUNT(*) AS n FROM sales s
     WHERE DATE(s.created_at) BETWEEN ? AND ? AND ${NO_ANULADA} ${w}`, [d, h]) || { total: 0, n: 0 };

  const mes = rango(desdeMes, hoy);
  const mesAnt = rango(desdeMesAnt, hastaMesAnt);
  const mesAntCompleto = rango(desdeMesAnt, `${pY}-${p2(pM)}-${p2(ultPrev)}`);
  const proyeccion = D > 0 ? Math.round((num(mes.total) / D) * diasMes) : 0;

  // Semana (últimos 7 días) vs los 7 anteriores
  const sem = rango(fechaArg(-6), hoy);
  const semAnt = rango(fechaArg(-13), fechaArg(-7));

  // Serie de 30 días + los 30 anteriores (para la línea punteada de comparación)
  const filas = all(
    `SELECT DATE(s.created_at) AS f, COALESCE(SUM(s.total),0) AS t, COUNT(*) AS n
     FROM sales s WHERE DATE(s.created_at) >= ? AND ${NO_ANULADA} ${w}
     GROUP BY DATE(s.created_at)`, [fechaArg(-59)]);
  const mapa = {}; filas.forEach(r => { mapa[r.f] = r; });
  const serie = [], seriePrev = [];
  for (let i = 29; i >= 0; i--) {
    const f = fechaArg(-i);
    serie.push({ f, t: redondeo(mapa[f]?.t), n: num(mapa[f]?.n) });
    seriePrev.push(redondeo(mapa[fechaArg(-i - 30)]?.t));
  }

  // Actividad por hora y por día de la semana (últimos 30 días)
  const horas = new Array(24).fill(0);
  all(`SELECT CAST(strftime('%H', s.created_at) AS INTEGER) AS h, COUNT(*) AS n
       FROM sales s WHERE DATE(s.created_at) >= ? AND ${NO_ANULADA} ${w} GROUP BY h`, [fechaArg(-29)])
    .forEach(r => { if (r.h >= 0 && r.h < 24) horas[r.h] = num(r.n); });
  const dow = new Array(7).fill(0);
  all(`SELECT CAST(strftime('%w', s.created_at) AS INTEGER) AS d, COALESCE(SUM(s.total),0) AS t
       FROM sales s WHERE DATE(s.created_at) >= ? AND ${NO_ANULADA} ${w} GROUP BY d`, [fechaArg(-29)])
    .forEach(r => { if (r.d >= 0 && r.d < 7) dow[r.d] = redondeo(r.t); });
  const maxHora = Math.max(...horas);
  const horaPico = maxHora > 0 ? horas.indexOf(maxHora) : null;
  const maxDow = Math.max(...dow);
  const mejorDia = maxDow > 0 ? dow.indexOf(maxDow) : null;

  // Métodos de pago (hoy y mes) — respeta pagos mixtos
  const metodos = (desde) => {
    const rows = all(
      `SELECT s.payment_method, s.cash_received, s.monto_mixto2, s.total FROM sales s
       WHERE DATE(s.created_at) >= ? AND ${NO_ANULADA} ${w}`, [desde]);
    const lista = pagos.agruparPorMetodo(rows);
    const tot = lista.reduce((a, m) => a + num(m.total), 0) || 1;
    return lista.map(m => ({
      metodo: m.payment_method, total: redondeo(m.total), count: m.count, pct: Math.round((num(m.total) / tot) * 100),
    }));
  };

  const top = all(
    `SELECT si.name AS name, COALESCE(SUM(si.qty),0) AS cantidad, COALESCE(SUM(si.subtotal),0) AS monto
     FROM sale_items si JOIN sales s ON s.id = si.sale_id
     WHERE DATE(s.created_at) >= ? AND ${NO_ANULADA} ${w}
     GROUP BY si.name ORDER BY cantidad DESC LIMIT 6`, [fechaArg(-29)])
    .map(r => ({ name: r.name, cantidad: num(r.cantidad), monto: redondeo(r.monto) }));

  const porVendedor = all(
    `SELECT COALESCE(NULLIF(s.usuario,''),'Sin asignar') AS vendedor, COUNT(*) AS ventas,
            COALESCE(SUM(s.total),0) AS total, MIN(s.created_at) AS desde, MAX(s.created_at) AS hasta
     FROM sales s WHERE DATE(s.created_at) = ? AND ${NO_ANULADA} ${w}
     GROUP BY vendedor ORDER BY total DESC LIMIT 6`, [hoy])
    .map(r => ({ vendedor: r.vendedor, ventas: r.ventas, total: redondeo(r.total), desde: r.desde, hasta: r.hasta }));

  const anuladas = get(
    `SELECT COUNT(*) AS n, COALESCE(SUM(s.total),0) AS t FROM sales s
     WHERE s.status = 'anulada' AND DATE(s.created_at) >= ? ${w}`, [desdeMes]) || { n: 0, t: 0 };

  return {
    hoy: {
      total: redondeo(vHoy.total), count: num(vHoy.n),
      ticket: vHoy.n > 0 ? redondeo(vHoy.total / vHoy.n) : 0,
      ayer: redondeo(vAyer.total), ayerCount: num(vAyer.n), diffPct: diffPct(vHoy.total, vAyer.total),
      fiado: redondeo(fiadoHoy), cobrado: redondeo(num(vHoy.total) - fiadoHoy),
    },
    mes: {
      total: redondeo(mes.total), count: num(mes.n),
      ticket: mes.n > 0 ? redondeo(mes.total / mes.n) : 0,
      ant: redondeo(mesAnt.total), antCompleto: redondeo(mesAntCompleto.total),
      diffPct: diffPct(mes.total, mesAnt.total), proyeccion,
      diaActual: D, diasMes,
    },
    semana: { total: redondeo(sem.total), ant: redondeo(semAnt.total), diffPct: diffPct(sem.total, semAnt.total) },
    serie, seriePrev, horas, dow, horaPico, mejorDia,
    metodosHoy: metodos(hoy), metodosMes: metodos(desdeMes),
    top, porVendedor,
    anuladas: { count: num(anuladas.n), total: redondeo(anuladas.t) },
  };
}

// Últimas ventas (hoy; si hoy no hay ninguna, las más recientes)
function ultimasVentas(sucursal_id) {
  const w = whereSuc(sucursal_id, 's');
  const rows = all(
    `SELECT s.id, s.total, s.payment_method, s.created_at, s.status, s.usuario,
            EXISTS (SELECT 1 FROM facturas f WHERE f.sale_id = s.id) AS facturada
     FROM sales s WHERE 1=1 ${w} ORDER BY s.created_at DESC, s.id DESC LIMIT 8`);
  return rows.map(r => ({
    id: r.id, total: redondeo(r.total), metodo: r.payment_method, fecha: r.created_at,
    anulada: r.status === 'anulada', facturada: !!r.facturada, usuario: r.usuario || null,
  }));
}

// ── GANANCIA (usa el costo que tenía el producto al venderse; si no, el actual) ──
const COSTO = `COALESCE(NULLIF(si.price_cost,0), p.price_cost)`;
const JOIN_COSTO = `LEFT JOIN (SELECT sku, AVG(price_cost) AS price_cost FROM products
                              WHERE price_cost IS NOT NULL AND price_cost > 0 GROUP BY sku) p ON p.sku = si.sku`;

function ganancia(sucursal_id) {
  const w = whereSuc(sucursal_id, 's');
  const hoy = fechaArg(0);
  const desde = hoy.slice(0, 8) + '01';
  const g = get(`
    SELECT
      COALESCE(SUM(CASE WHEN ${COSTO} IS NOT NULL THEN si.qty*si.price END),0)  AS ingreso_cc,
      COALESCE(SUM(CASE WHEN ${COSTO} IS NOT NULL THEN si.qty*${COSTO} END),0)  AS costo_cc,
      COALESCE(SUM(CASE WHEN ${COSTO} IS NOT NULL THEN si.qty ELSE 0 END),0)    AS u_con_costo,
      COALESCE(SUM(si.qty),0) AS u_total
    FROM sale_items si
    JOIN sales s ON s.id = si.sale_id
    ${JOIN_COSTO}
    WHERE DATE(s.created_at) BETWEEN ? AND ? AND ${NO_ANULADA} ${w}`, [desde, hoy]) || {};
  const gan = num(g.ingreso_cc) - num(g.costo_cc);
  const top = all(`
    SELECT si.name AS name, COALESCE(SUM(si.qty*(si.price - ${COSTO})),0) AS ganancia
    FROM sale_items si
    JOIN sales s ON s.id = si.sale_id
    ${JOIN_COSTO}
    WHERE ${COSTO} IS NOT NULL AND DATE(s.created_at) >= ? AND ${NO_ANULADA} ${w}
    GROUP BY si.name HAVING ganancia > 0 ORDER BY ganancia DESC LIMIT 4`, [fechaArg(-29)])
    .map(r => ({ name: r.name, ganancia: redondeo(r.ganancia) }));
  return {
    mes: redondeo(gan),
    hayCostos: num(g.u_con_costo) > 0,
    cobertura: num(g.u_total) > 0 ? Math.round((num(g.u_con_costo) / num(g.u_total)) * 100) : 0,
    margenPct: num(g.ingreso_cc) > 0 ? Math.round((gan / num(g.ingreso_cc)) * 100) : null,
    top,
  };
}

// ── CAJA ─────────────────────────────────────────────────────────────────────
function caja(sucursal_idActiva) {
  const suc = Number(sucursal_idActiva || 1);
  const abierta = get(
    `SELECT * FROM caja WHERE closed_at IS NULL AND sucursal_id = ? ORDER BY opened_at DESC LIMIT 1`, [suc]);
  const ultimoCierre = get(
    `SELECT closed_at, diferencia, monto_final, total_sales FROM caja
     WHERE closed_at IS NOT NULL AND sucursal_id = ? ORDER BY closed_at DESC LIMIT 1`, [suc]);
  const hoy = fechaArg(0);
  const cierresMes = num(get(
    `SELECT COUNT(*) AS n FROM caja WHERE closed_at IS NOT NULL AND sucursal_id = ? AND DATE(closed_at) >= ?`,
    [suc, hoy.slice(0, 8) + '01'])?.n);
  const dif = get(
    `SELECT COALESCE(SUM(diferencia),0) AS d FROM caja
     WHERE closed_at IS NOT NULL AND sucursal_id = ? AND DATE(closed_at) >= ?`, [suc, hoy.slice(0, 8) + '01'])?.d;

  let turno = null, diasAbierta = null;
  if (abierta) {
    const ventasTurno = get(
      `SELECT COALESCE(SUM(s.total),0) AS t, COUNT(*) AS n FROM sales s
       WHERE s.sucursal_id = ? AND ${NO_ANULADA} AND s.created_at >= ?`, [suc, abierta.opened_at]) || { t: 0, n: 0 };
    turno = {
      id: abierta.id, desde: abierta.opened_at, montoInicial: redondeo(abierta.monto_inicial),
      ventas: redondeo(ventasTurno.t), count: num(ventasTurno.n), usuario: abierta.user_open || null,
    };
    const d1 = String(abierta.opened_at).slice(0, 10);
    if (d1 < hoy) diasAbierta = Math.round((Date.parse(hoy) - Date.parse(d1)) / 86400000);
  }
  return {
    abierta: !!abierta, turno, diasAbierta,
    ultimoCierre: ultimoCierre ? {
      fecha: ultimoCierre.closed_at, diferencia: redondeo(ultimoCierre.diferencia), monto: redondeo(ultimoCierre.monto_final),
    } : null,
    cierresMes, diferenciaMes: redondeo(dif),
  };
}

// ── INVENTARIO ───────────────────────────────────────────────────────────────
function inventario(sucursal_id) {
  const wE = sucursal_id ? `AND e.sucursal_id = ${Number(sucursal_id)}` : '';
  const hoy = fechaArg(0);

  const tot = get(`SELECT COUNT(*) AS n FROM products`)?.n || 0;
  const filas = get(`
    SELECT COUNT(*) AS filas,
           COALESCE(SUM(CASE WHEN e.stock > 0 THEN e.stock END),0) AS unidades,
           COALESCE(SUM(CASE WHEN e.stock <= 0 THEN 1 ELSE 0 END),0) AS sin_stock,
           COALESCE(SUM(CASE WHEN e.stock > 0 AND e.stock <= COALESCE(e.stock_min,5) THEN 1 ELSE 0 END),0) AS bajo,
           COALESCE(SUM(CASE WHEN e.stock > 0 THEN e.stock * COALESCE(p.price_cost, 0) END),0) AS valor_costo,
           COALESCE(SUM(CASE WHEN e.stock > 0 THEN e.stock * COALESCE(p.price, 0) END),0)      AS valor_venta
    FROM existencias e JOIN products p ON p.sku = e.sku
    WHERE 1=1 ${wE}`) || {};

  const filasN = num(filas.filas);
  const saludables = Math.max(0, filasN - num(filas.sin_stock) - num(filas.bajo));

  const criticos = all(`
    SELECT p.name, e.stock, e.stock_min, e.sucursal_id
    FROM existencias e JOIN products p ON p.sku = e.sku
    WHERE e.stock <= COALESCE(e.stock_min, 5) ${wE}
    ORDER BY e.stock ASC, p.name ASC LIMIT 6`)
    .map(r => ({ name: r.name, stock: num(r.stock), min: r.stock_min == null ? 5 : num(r.stock_min) }));

  // Estancados: con stock y sin ventas hace 45+ días
  const limite = fechaArg(-45);
  const wP = sucursal_id ? `AND p.sucursal_id = ${Number(sucursal_id)}` : '';
  // Un producto está estancado si NO tuvo ninguna venta (no anulada) desde `limite`.
  // Antes se buscaba la última venta de cada producto, uno por uno (miles de búsquedas);
  // ahora se busca una sola vez qué se vendió en el período y se descartan esos. Mismo resultado.
  const vendidosRecientes = new Set(all(`
    SELECT DISTINCT si.sku AS sku FROM sales s CROSS JOIN sale_items si ON si.sale_id = s.id
    WHERE s.created_at >= ? AND COALESCE(s.status,'completada') != 'anulada'`, [limite]).map(r => r.sku));
  const estRows = all(`
    SELECT p.sku, p.name, p.stock, p.price
    FROM products p WHERE p.stock > 0 ${wP}`);
  const estancados = estRows
    .filter(p => !vendidosRecientes.has(p.sku))
    .map(p => ({ name: p.name, stock: num(p.stock), valor: redondeo(num(p.stock) * num(p.price)) }))
    .sort((a, b) => b.valor - a.valor);

  const movHoy = num(get(
    `SELECT COUNT(*) AS n FROM movimientos_stock WHERE DATE(created_at) = ? ${sucursal_id ? `AND sucursal_id = ${Number(sucursal_id)}` : ''}`,
    [hoy])?.n);

  return {
    productos: num(tot), unidades: redondeo(filas.unidades),
    sinStock: num(filas.sin_stock), bajo: num(filas.bajo),
    saludablePct: filasN > 0 ? Math.round((saludables / filasN) * 100) : null,
    valorCosto: redondeo(filas.valor_costo), valorVenta: redondeo(filas.valor_venta),
    criticos,
    estancadosN: estancados.length,
    capitalEstancado: redondeo(estancados.reduce((a, p) => a + p.valor, 0)),
    estancados: estancados.slice(0, 5),
    movimientosHoy: movHoy,
  };
}

// ── VENCIMIENTOS (solo si cargaron lotes) ────────────────────────────────────
function vencimientos(sucursalActiva) {
  const L = require('./lotes.service').listar({ sucursal_id: sucursalActiva || 1, dias: null });
  return {
    hayLotes: L.lotes.length > 0,
    vencidos: num(L.resumen?.vencidos?.lotes),
    d7: num(L.resumen?.d7?.lotes),
    lista: L.lotes.filter(l => l.dias <= 15).slice(0, 5)
      .map(l => ({ name: l.name || l.sku, dias: l.dias })),
  };
}

// ── CLIENTES ─────────────────────────────────────────────────────────────────
function clientes() {
  const hoy = fechaArg(0);
  const c = get(`SELECT COUNT(*) AS n, COALESCE(SUM(CASE WHEN saldo > 0 THEN 1 ELSE 0 END),0) AS deudores,
                        COALESCE(SUM(CASE WHEN saldo > 0 THEN saldo ELSE 0 END),0) AS deuda FROM clientes`) || {};
  const nuevosMes = num(get(`SELECT COUNT(*) AS n FROM clientes WHERE DATE(created_at) >= ?`, [hoy.slice(0, 8) + '01'])?.n);
  const top = all(`SELECT nombre, saldo, limite_credito FROM clientes WHERE saldo > 0 ORDER BY saldo DESC LIMIT 4`)
    .map(r => ({ nombre: r.nombre, saldo: redondeo(r.saldo), limite: num(r.limite_credito) || null }));
  const cobradoMes = num(get(
    `SELECT COALESCE(SUM(monto),0) AS t FROM cuenta_corriente WHERE tipo != 'cargo' AND DATE(created_at) >= ?`,
    [hoy.slice(0, 8) + '01'])?.t);
  return { total: num(c.n), deudores: num(c.deudores), deuda: redondeo(c.deuda), nuevosMes, top, cobradoMes: redondeo(cobradoMes) };
}

// ── PROVEEDORES ──────────────────────────────────────────────────────────────
function proveedores() {
  const p = get(`SELECT COUNT(*) AS n, COALESCE(SUM(CASE WHEN saldo > 0 THEN 1 ELSE 0 END),0) AS conDeuda,
                        COALESCE(SUM(CASE WHEN saldo > 0 THEN saldo ELSE 0 END),0) AS deuda FROM proveedores`) || {};
  const top = all(`SELECT nombre, saldo FROM proveedores WHERE saldo > 0 ORDER BY saldo DESC LIMIT 4`)
    .map(r => ({ nombre: r.nombre, saldo: redondeo(r.saldo) }));
  return { total: num(p.n), conDeuda: num(p.conDeuda), deuda: redondeo(p.deuda), top };
}

// ── GASTOS ───────────────────────────────────────────────────────────────────
function gastos(sucursal_id) {
  const w = whereSuc(sucursal_id);
  const hoy = fechaArg(0);
  const desde = hoy.slice(0, 8) + '01';
  const fPago = `COALESCE(fecha_pago, fecha)`;

  const pagadoMes = num(get(
    `SELECT COALESCE(SUM(monto),0) AS t FROM gastos WHERE pagado = 1 AND ${fPago} BETWEEN ? AND ? ${w}`, [desde, hoy])?.t);
  const porCat = all(
    `SELECT categoria, SUM(monto) AS total FROM gastos WHERE pagado = 1 AND ${fPago} BETWEEN ? AND ? ${w}
     GROUP BY categoria ORDER BY total DESC LIMIT 5`, [desde, hoy])
    .map(r => ({ categoria: r.categoria || 'Otros', total: redondeo(r.total) }));

  const pend = get(
    `SELECT COUNT(*) AS n, COALESCE(SUM(monto),0) AS t FROM gastos
     WHERE pagado = 0 AND COALESCE(status,'activo') = 'activo' AND fecha <= ? ${w}`, [hoy]) || { n: 0, t: 0 };
  const pendMes = num(get(
    `SELECT COALESCE(SUM(monto),0) AS t FROM gastos
     WHERE pagado = 0 AND COALESCE(status,'activo') = 'activo' AND fecha BETWEEN ? AND ? ${w}`, [desde, hoy])?.t);
  const proximos = all(
    `SELECT descripcion, categoria, monto, fecha FROM gastos
     WHERE pagado = 0 AND COALESCE(status,'activo') = 'activo' ${w}
     ORDER BY fecha ASC LIMIT 4`)
    .map(r => ({ descripcion: r.descripcion || r.categoria, monto: redondeo(r.monto), fecha: r.fecha, vencido: r.fecha < hoy }));
  const recurrentes = num(get(`SELECT COUNT(*) AS n FROM gastos_recurrentes WHERE COALESCE(activo,1) = 1`)?.n);

  return {
    pagadoMes: redondeo(pagadoMes), pendienteN: num(pend.n), pendienteTotal: redondeo(pend.t),
    pendienteMes: redondeo(pendMes),
    pagadoPct: (pagadoMes + pendMes) > 0 ? Math.round((pagadoMes / (pagadoMes + pendMes)) * 100) : null,
    porCat, proximos, recurrentes,
  };
}

// ── PEDIDOS ──────────────────────────────────────────────────────────────────
function pedidos() {
  const hoy = fechaArg(0);
  const c = get(`
    SELECT COUNT(*) AS total,
      COALESCE(SUM(CASE WHEN estado = 'pendiente' THEN 1 ELSE 0 END),0) AS pendientes,
      COALESCE(SUM(CASE WHEN estado = 'listo' THEN 1 ELSE 0 END),0) AS listos,
      COALESCE(SUM(CASE WHEN estado = 'pendiente' AND prioridad = 'urgente' THEN 1 ELSE 0 END),0) AS urgentes,
      COALESCE(SUM(CASE WHEN estado = 'pendiente' AND fecha_entrega IS NOT NULL AND fecha_entrega != '' AND fecha_entrega < ? THEN 1 ELSE 0 END),0) AS vencidos
    FROM pedidos`, [hoy]) || {};
  const abiertos = num(c.pendientes) + num(c.listos);
  const lista = all(`
    SELECT titulo, cliente, proveedor, prioridad, estado, fecha_entrega FROM pedidos
    WHERE estado IN ('pendiente','listo')
    ORDER BY CASE prioridad WHEN 'urgente' THEN 0 ELSE 1 END,
             CASE WHEN fecha_entrega IS NULL OR fecha_entrega = '' THEN 1 ELSE 0 END, fecha_entrega ASC, id DESC
    LIMIT 4`)
    .map(r => ({
      titulo: r.titulo, quien: r.cliente || r.proveedor || null, urgente: r.prioridad === 'urgente',
      estado: r.estado, entrega: r.fecha_entrega || null,
      vencido: !!(r.fecha_entrega && r.estado === 'pendiente' && r.fecha_entrega < hoy),
    }));
  return {
    total: num(c.total), pendientes: num(c.pendientes), listos: num(c.listos), urgentes: num(c.urgentes),
    vencidos: num(c.vencidos), abiertos,
    alDiaPct: num(c.pendientes) > 0 ? Math.round(((num(c.pendientes) - num(c.vencidos)) / num(c.pendientes)) * 100) : (abiertos > 0 ? 100 : null),
    lista,
  };
}

// ── PRESUPUESTOS ─────────────────────────────────────────────────────────────
function presupuestos(sucursal_id) {
  const w = whereSuc(sucursal_id);
  const desde = fechaArg(0).slice(0, 8) + '01';
  const c = get(`
    SELECT COUNT(*) AS total,
      COALESCE(SUM(CASE WHEN estado='Borrador'  THEN 1 ELSE 0 END),0) AS borrador,
      COALESCE(SUM(CASE WHEN estado='Enviado'   THEN 1 ELSE 0 END),0) AS enviado,
      COALESCE(SUM(CASE WHEN estado='Aprobado'  THEN 1 ELSE 0 END),0) AS aprobado,
      COALESCE(SUM(CASE WHEN estado='Rechazado' THEN 1 ELSE 0 END),0) AS rechazado,
      COALESCE(SUM(CASE WHEN estado='Enviado'   THEN total ELSE 0 END),0) AS monto_enviado,
      COALESCE(SUM(CASE WHEN estado='Aprobado'  THEN total ELSE 0 END),0) AS monto_aprobado
    FROM presupuestos WHERE 1=1 ${w}`) || {};
  const nuevosMes = num(get(`SELECT COUNT(*) AS n FROM presupuestos WHERE DATE(created_at) >= ? ${w}`, [desde])?.n);
  const decididos = num(c.aprobado) + num(c.rechazado);
  return {
    total: num(c.total), borrador: num(c.borrador), enviado: num(c.enviado),
    aprobado: num(c.aprobado), rechazado: num(c.rechazado),
    montoEnviado: redondeo(c.monto_enviado), montoAprobado: redondeo(c.monto_aprobado),
    aprobacionPct: decididos > 0 ? Math.round((num(c.aprobado) / decididos) * 100) : null,
    nuevosMes,
  };
}

// ── REMITOS ──────────────────────────────────────────────────────────────────
function remitos(sucursal_id) {
  const w = whereSuc(sucursal_id);
  const desde = fechaArg(0).slice(0, 8) + '01';
  const c = get(`SELECT COUNT(*) AS total,
                        COALESCE(SUM(CASE WHEN DATE(created_at) >= ? THEN 1 ELSE 0 END),0) AS mes
                 FROM remitos WHERE 1=1 ${w}`, [desde]) || {};
  return { total: num(c.total), mes: num(c.mes) };
}

// ── FACTURACIÓN ELECTRÓNICA ──────────────────────────────────────────────────
function facturacion(sucursal_id) {
  const habilitada = String(get(`SELECT value FROM config WHERE key='facturacion_habilitada'`)?.value || '0') === '1';
  const hoy = fechaArg(0);
  const desde = hoy.slice(0, 8) + '01';
  const f = get(`SELECT COUNT(*) AS n, COALESCE(SUM(importe_total),0) AS t FROM facturas WHERE DATE(created_at) >= ?`, [desde]) || {};
  const nc = num(get(`SELECT COUNT(*) AS n FROM notas_credito WHERE DATE(created_at) >= ?`, [desde])?.n);
  const w = whereSuc(sucursal_id, 's');
  const ventasMes = num(get(`SELECT COUNT(*) AS n FROM sales s WHERE DATE(s.created_at) >= ? AND ${NO_ANULADA} ${w}`, [desde])?.n);
  return {
    habilitada, mes: num(f.n), montoMes: redondeo(f.t), notasCredito: nc,
    cobertura: ventasMes > 0 ? Math.min(100, Math.round((num(f.n) / ventasMes) * 100)) : null,
  };
}

// ── CATÁLOGO / VIDRIERA ──────────────────────────────────────────────────────
function catalogo() {
  const activa = String(get(`SELECT value FROM config WHERE key='vidriera_activa'`)?.value || '0') === '1';
  const publicados = num(get(`SELECT COUNT(*) AS n FROM products WHERE COALESCE(publicar_vidriera,1) = 1 AND COALESCE(hay,1) = 1`)?.n);
  let pedidosNuevos = 0;
  try { pedidosNuevos = num(get(`SELECT COUNT(*) AS n FROM catalogo_pedidos WHERE estado = 'nuevo'`)?.n); } catch (e) { /* tabla opcional */ }
  return { activa, publicados, pedidosNuevos };
}

// ── SUCURSALES (comparativa, solo cuando se ve "todas") ──────────────────────
function sucursales() {
  const hoy = fechaArg(0);
  const desde = hoy.slice(0, 8) + '01';
  const lista = all(`SELECT id, nombre FROM sucursales WHERE activa = 1 ORDER BY id`);
  return lista.map(s => {
    const h = get(`SELECT COALESCE(SUM(total),0) AS t, COUNT(*) AS n FROM sales
                   WHERE sucursal_id = ? AND DATE(created_at) = ? AND COALESCE(status,'completada') != 'anulada'`, [s.id, hoy]) || {};
    const m = get(`SELECT COALESCE(SUM(total),0) AS t, COUNT(*) AS n FROM sales
                   WHERE sucursal_id = ? AND DATE(created_at) >= ? AND COALESCE(status,'completada') != 'anulada'`, [s.id, desde]) || {};
    return { id: s.id, nombre: s.nombre, hoy: redondeo(h.t), hoyN: num(h.n), mes: redondeo(m.t), mesN: num(m.n) };
  });
}

// ── ACTIVIDAD (ventas + eventos del sistema, mezclados por hora) ─────────────
function actividad(sucursal_id) {
  const w = whereSuc(sucursal_id, 's');
  const v = all(
    `SELECT s.id, s.total, s.payment_method, s.created_at, s.status FROM sales s
     WHERE 1=1 ${w} ORDER BY s.created_at DESC LIMIT 6`)
    .map(r => ({
      tipo: r.status === 'anulada' ? 'anulacion' : 'venta',
      titulo: r.status === 'anulada' ? `Venta #${r.id} anulada` : `Venta #${r.id}`,
      detalle: r.payment_method || '', monto: redondeo(r.total), fecha: r.created_at,
    }));
  const a = all(
    `SELECT tipo, usuario, detalle, created_at FROM auditoria_eventos
     WHERE tipo != 'login' ORDER BY created_at DESC LIMIT 6`)
    .map(r => ({ tipo: r.tipo, titulo: r.detalle || r.tipo, detalle: r.usuario || '', monto: null, fecha: r.created_at }));
  return [...v, ...a].sort((x, y) => String(y.fecha).localeCompare(String(x.fecha))).slice(0, 9);
}

// ── ALERTAS: lo que necesita atención, ordenado por gravedad ─────────────────
function armarAlertas(d) {
  const al = [];
  const $ = (n) => '$' + Math.round(num(n)).toLocaleString('es-AR');
  const plural = (n, s, p) => `${n} ${n === 1 ? s : p}`;
  const { caja: cj, vencimientos: vc, inventario: inv, pedidos: pe, gastos: ga, clientes: cl,
          proveedores: pr, presupuestos: pp, catalogo: ca } = d;

  if (cj?.abierta && cj.diasAbierta) {
    al.push({ nivel: 'crit', icono: 'bi-cash-coin', titulo: 'Caja abierta de días anteriores',
      detalle: `Lleva ${plural(cj.diasAbierta, 'día', 'días')} abierta. Conviene cerrarla.`, href: '/caja/turno' });
  }
  if (vc?.hayLotes && vc.vencidos > 0) {
    al.push({ nivel: 'crit', icono: 'bi-hourglass-bottom', titulo: 'Mercadería vencida',
      detalle: `${plural(vc.vencidos, 'lote vencido', 'lotes vencidos')} para dar de baja.`, href: '/vencimientos' });
  }
  if (inv?.sinStock > 0) {
    al.push({ nivel: 'crit', icono: 'bi-box-seam', titulo: 'Productos sin stock',
      detalle: `${plural(inv.sinStock, 'producto', 'productos')} en cero o en negativo.`, href: '/inventario' });
  }
  if (pe?.vencidos > 0) {
    al.push({ nivel: 'crit', icono: 'bi-clipboard-x', titulo: 'Pedidos fuera de fecha',
      detalle: `${plural(pe.vencidos, 'pedido pasó', 'pedidos pasaron')} su fecha de entrega.`, href: '/pedidos' });
  }
  if (ga?.pendienteN > 0) {
    al.push({ nivel: 'warn', icono: 'bi-receipt', titulo: 'Gastos por pagar',
      detalle: `${plural(ga.pendienteN, 'gasto', 'gastos')} impagos por ${$(ga.pendienteTotal)}.`, href: '/gastos' });
  }
  if (inv?.bajo > 0) {
    al.push({ nivel: 'warn', icono: 'bi-exclamation-triangle', titulo: 'Stock bajo',
      detalle: `${plural(inv.bajo, 'producto', 'productos')} en su mínimo o por debajo.`, href: '/inventario' });
  }
  if (pe?.urgentes > 0) {
    al.push({ nivel: 'warn', icono: 'bi-lightning-charge', titulo: 'Pedidos urgentes',
      detalle: `${plural(pe.urgentes, 'pedido urgente', 'pedidos urgentes')} pendientes.`, href: '/pedidos' });
  }
  if (vc?.hayLotes && vc.d7 > 0) {
    al.push({ nivel: 'warn', icono: 'bi-hourglass-split', titulo: 'Vencen esta semana',
      detalle: `${plural(vc.d7, 'lote vence', 'lotes vencen')} en los próximos 7 días.`, href: '/vencimientos' });
  }
  if (cl?.deudores > 0) {
    al.push({ nivel: 'info', icono: 'bi-wallet2', titulo: 'Cuentas por cobrar',
      detalle: `${plural(cl.deudores, 'cliente debe', 'clientes deben')} ${$(cl.deuda)}.`, href: '/clientes' });
  }
  if (pr?.conDeuda > 0) {
    al.push({ nivel: 'info', icono: 'bi-truck', titulo: 'Deuda con proveedores',
      detalle: `${$(pr.deuda)} a ${plural(pr.conDeuda, 'proveedor', 'proveedores')}.`, href: '/proveedores' });
  }
  if (pp?.enviado > 0) {
    al.push({ nivel: 'info', icono: 'bi-file-earmark-text', titulo: 'Presupuestos esperando respuesta',
      detalle: `${plural(pp.enviado, 'presupuesto enviado', 'presupuestos enviados')} por ${$(pp.montoEnviado)}.`, href: '/presupuestos' });
  }
  if (ca?.activa && ca.pedidosNuevos > 0) {
    al.push({ nivel: 'info', icono: 'bi-shop', titulo: 'Pedidos nuevos del catálogo',
      detalle: `${plural(ca.pedidosNuevos, 'pedido nuevo', 'pedidos nuevos')} sin atender.`, href: '/catalogo' });
  }
  const orden = { crit: 0, warn: 1, info: 2 };
  return al.sort((a, b) => orden[a.nivel] - orden[b.nivel]);
}

// ── API PÚBLICA ──────────────────────────────────────────────────────────────
// sucursal_filtro: null = admin viendo todas · número = una sucursal puntual
// sucursal_activa: la sucursal "propia" (para caja y lotes, que siempre son de un lugar)
// permisos: { caja, inventario, stock, clientes, proveedores, gastos, presupuestos, admin }
//           (false = ese usuario no ve la sección; las secciones ocultas salen como null)
function getResumen({ sucursal_filtro = null, sucursal_activa = 1, permisos = null } = {}) {
  const can = (k) => !permisos || permisos[k] !== false;
  const vacioV = { hoy: { total: 0, count: 0, ticket: 0, ayer: 0, ayerCount: 0, diffPct: null, fiado: 0, cobrado: 0 },
    mes: { total: 0, count: 0, ticket: 0, ant: 0, antCompleto: 0, diffPct: null, proyeccion: 0, diaActual: 1, diasMes: 30 },
    semana: { total: 0, ant: 0, diffPct: null }, serie: [], seriePrev: [], horas: new Array(24).fill(0), dow: new Array(7).fill(0),
    horaPico: null, mejorDia: null, metodosHoy: [], metodosMes: [], top: [], porVendedor: [], anuladas: { count: 0, total: 0 } };

  const d = {
    generado: new Date().toISOString(),
    hoy: fechaArg(0),
    ventas: seguro('ventas', () => ventas(sucursal_filtro), vacioV),
    ultimasVentas: seguro('ultimas ventas', () => ultimasVentas(sucursal_filtro), []),
    ganancia: seguro('ganancia', () => ganancia(sucursal_filtro), { mes: 0, hayCostos: false, cobertura: 0, margenPct: null, top: [] }),
    caja: !can('caja') ? null : seguro('caja', () => caja(sucursal_activa), { abierta: false, turno: null, diasAbierta: null, ultimoCierre: null, cierresMes: 0, diferenciaMes: 0 }),
    inventario: !can('inventario') ? null : seguro('inventario', () => inventario(sucursal_filtro), { productos: 0, unidades: 0, sinStock: 0, bajo: 0, saludablePct: null, valorCosto: 0, valorVenta: 0, criticos: [], estancadosN: 0, capitalEstancado: 0, estancados: [], movimientosHoy: 0 }),
    vencimientos: !can('stock') ? null : seguro('vencimientos', () => vencimientos(sucursal_activa), { hayLotes: false, vencidos: 0, d7: 0, lista: [] }),
    clientes: !can('clientes') ? null : seguro('clientes', clientes, { total: 0, deudores: 0, deuda: 0, nuevosMes: 0, top: [], cobradoMes: 0 }),
    proveedores: !can('proveedores') ? null : seguro('proveedores', proveedores, { total: 0, conDeuda: 0, deuda: 0, top: [] }),
    gastos: !can('gastos') ? null : seguro('gastos', () => gastos(sucursal_filtro), { pagadoMes: 0, pendienteN: 0, pendienteTotal: 0, pendienteMes: 0, pagadoPct: null, porCat: [], proximos: [], recurrentes: 0 }),
    pedidos: seguro('pedidos', pedidos, { total: 0, pendientes: 0, listos: 0, urgentes: 0, vencidos: 0, abiertos: 0, alDiaPct: null, lista: [] }),
    presupuestos: !can('presupuestos') ? null : seguro('presupuestos', () => presupuestos(sucursal_filtro), { total: 0, borrador: 0, enviado: 0, aprobado: 0, rechazado: 0, montoEnviado: 0, montoAprobado: 0, aprobacionPct: null, nuevosMes: 0 }),
    remitos: !can('presupuestos') ? null : seguro('remitos', () => remitos(sucursal_filtro), { total: 0, mes: 0 }),
    facturacion: !can('admin') ? null : seguro('facturacion', () => facturacion(sucursal_filtro), { habilitada: false, mes: 0, montoMes: 0, notasCredito: 0, cobertura: null }),
    catalogo: !can('admin') ? null : seguro('catalogo', catalogo, { activa: false, publicados: 0, pedidosNuevos: 0 }),
    sucursales: (sucursal_filtro || !can('admin')) ? [] : seguro('sucursales', sucursales, []),
    actividad: seguro('actividad', () => actividad(sucursal_filtro), []),
  };

  // Resultado del mes: lo que entró por ventas menos lo que se pagó en gastos
  d.resultado = d.gastos ? {
    ingresos: d.ventas.mes.total,
    egresos: d.gastos.pagadoMes,
    neto: redondeo(d.ventas.mes.total - d.gastos.pagadoMes),
    cubrePct: pct(d.ventas.mes.total, d.gastos.pagadoMes),
  } : null;
  d.alertas = armarAlertas(d);
  return d;
}

module.exports = { getResumen, fechaArg };
