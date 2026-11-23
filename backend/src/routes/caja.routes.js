const express  = require('express');
const router   = express.Router();
const cajaSvc  = require('../services/caja.service');
const salesSvc = require('../services/sales.service');
const pagos    = require('../services/pagos.service');
const { run, get, all } = require('../db');
const { requireAuth } = require('../middlewares/auth.middleware');

router.use(requireAuth);

const getUser = req => req.session?.user?.name || req.session?.user?.username || 'Admin';

function cajaActual(req) {
  try {
    const r = cajaSvc.getCurrentCaja(req.session?.user?.sucursal_id || 1);
    return r.ok ? r.caja : null;
  } catch (e) {
    try {
      const r = cajaSvc.getCurrentCaja();
      return r.ok ? r.caja : null;
    } catch (e2) {
      return null;
    }
  }
}

function ventasDelTurno(sucursal_id) {
  try {
    return salesSvc.listToday(sucursal_id);
  } catch (e) {
    try {
      return salesSvc.listToday();
    } catch (e2) {
      return [];
    }
  }
}


function nowArgentina() {
  try {
    const str = new Intl.DateTimeFormat('sv-SE', {
      timeZone: 'America/Argentina/Buenos_Aires',
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
      hour12: false
    }).format(new Date()).replace('T', ' ');
    return str.substring(0, 19);
  } catch(e) {
    const local = new Date(Date.now() + (-3 * 60 * 60 * 1000));
    return local.toISOString().replace('T', ' ').substring(0, 19);
  }
}

function enviarResumenCaja(req, res) {
  try {
    const caja_id = Number(req.params.id);
    const caja = get(`SELECT * FROM caja WHERE id = ?`, [caja_id]);
    if (!caja) return res.status(404).json({ error: 'Turno no encontrado' });

    const hasta = caja.closed_at || nowArgentina();

    const ventas = all(`
      SELECT id, total, payment_method, cash_received, monto_mixto2, created_at,
             COALESCE(status,'completada') AS status
      FROM sales
      WHERE created_at >= ? AND created_at <= ?
      ${caja.sucursal_id ? 'AND sucursal_id = ?' : ''}
      ORDER BY id ASC
    `, caja.sucursal_id
      ? [caja.opened_at, hasta, caja.sucursal_id]
      : [caja.opened_at, hasta]
    );

    const desgloseArr = pagos.agruparPorMetodo(ventas).map(m => ({
      metodo: m.payment_method,
      payment_method: m.payment_method,
      total: m.total,
      cantidad: m.count
    }));

    let movimientos = [];
    try {
      movimientos = all(`SELECT * FROM caja_movimientos WHERE caja_id = ? ORDER BY id ASC`, [caja_id]);
    } catch (e) {}

    // Las ventas anuladas no cuentan como venta ni como efectivo
    const ventasVigentes = pagos.vigentes(ventas);
    const totalVentas    = ventasVigentes.reduce((s, v) => s + Number(v.total || 0), 0);
    const totalEfectivo  = ventasVigentes.reduce((s, v) => s + pagos.efectivoDe(v), 0);

    const ingresos = movimientos
      .filter(m => m.tipo === 'ingreso')
      .reduce((s, m) => s + Number(m.monto || 0), 0);

    const retiros = movimientos
      .filter(m => m.tipo === 'retiro')
      .reduce((s, m) => s + Number(m.monto || 0), 0);

    const efectivoEsperado = Number(caja.monto_inicial || 0) + totalEfectivo + ingresos - retiros;

    res.json({
      caja,
      ventas,
      desglose: desgloseArr,
      movimientos,
      totalVentas,
      totalEfectivo,
      efectivoEsperado,
      ingresos,
      retiros
    });
  } catch (e) {
    console.error('resumen caja:', e.message);
    res.status(500).json({ error: e.message });
  }
}

router.get('/resumen/:id', enviarResumenCaja);
router.get('/api/resumen/:id', enviarResumenCaja);

/* ── GET /caja ── panel principal (funciona con o sin caja abierta) */
router.get('/', (req, res) => {
  const user   = req.session?.user || { name: 'Admin', role: 'admin' };
  const suc_id = user.sucursal_id || 1;
  const caja   = cajaActual(req);

  // Cuenta única del turno (ventas DESDE que se abrió esta caja, efectivo real, movimientos)
  let resumen = null;
  if (caja) { try { resumen = cajaSvc.resumenTurno(caja.id); } catch (e) { console.error('resumenTurno:', e.message); } }
  const ventas = resumen ? resumen.ventasTodas : [];
  const total  = resumen ? resumen.total : 0;
  const porMetodo = {};
  (resumen ? resumen.porMetodo : []).forEach(m => { porMetodo[m.metodo] = m.total; });
  const movimientos = resumen ? resumen.movimientos : [];
  const totalMov = resumen ? resumen.ingresos - resumen.retiros : 0;

  let historial = [];
  try {
    historial = cajaSvc.getHistorial ? cajaSvc.getHistorial(user.role === 'admin' ? null : suc_id, 20) : [];
  } catch (e) {}

  res.render('pages/caja_turno', {
    title: 'Caja',
    user,
    active: 'caja',
    module: 'Caja',
    cajaActual: caja,
    resumen,
    ventasTurno: ventas,
    totalTurno: total,
    porMetodo,
    movimientos,
    totalMovimientos: totalMov,
    historial,
    nota: cajaSvc.getNota(suc_id),
    sucursal: res.locals?.sucursal || { id: 1, nombre: 'Casa Central' }
  });
});

/* ── GET /caja/abrir ── formulario separado (si no hay caja abierta) */
router.get('/abrir', (req, res) => {
  const user = req.session?.user || { name: 'Admin', role: 'admin' };
  const caja = cajaActual(req);
  if (caja) return res.redirect('/caja');

  const suc = req.session?.user?.sucursal_id || 1;
  const nota = cajaSvc.getNota(suc);

  res.render('pages/caja_abrir', {
    title: 'Abrir Caja',
    user,
    active: 'caja',
    module: 'Caja',
    sucursal: res.locals?.sucursal || { id: 1, nombre: 'Casa Central' },
    nota
  });
});

router.post('/api/nota', (req, res) => {
  try {
    const suc = req.session?.user?.sucursal_id || 1;
    const nota = cajaSvc.setNota(suc, req.body?.nota || '', getUser(req));
    res.json({ ok: true, nota });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

/* ── POST /caja/api/abrir  →  JSON (usado por el modal en caja_turno) ── */
router.post('/api/abrir', (req, res) => {
  try {
    const monto = parseFloat(req.body.montoInicial) || 0;
    const suc   = req.session?.user?.sucursal_id || 1;

    try {
      cajaSvc.open(getUser(req), suc, monto);
    } catch (e) {
      cajaSvc.open(getUser(req), 1, monto);
    }

    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

/* ── POST /caja/abrir  (form tradicional desde caja_abrir.ejs) ── */
router.post('/abrir', (req, res) => {
  const monto = parseFloat(req.body.monto_inicial) || 0;
  const suc   = req.session?.user?.sucursal_id || 1;

  try {
    cajaSvc.open(getUser(req), suc, monto);
  } catch (e) {
    try { cajaSvc.open(getUser(req)); } catch (e2) {}
  }

  res.redirect('/caja');
});

/* ── POST /caja/cerrar ── */
router.post('/cerrar', (req, res) => {
  const suc = req.session?.user?.sucursal_id || 1;
  const montoContado = req.body?.monto_contado;
  const extra = { observacion: req.body?.observacion, fondo_siguiente: req.body?.fondo_siguiente };

  let resultado = null;
  try {
    resultado = cajaSvc.close(getUser(req), suc, montoContado, extra);
  } catch (e) {
    try { resultado = cajaSvc.close(getUser(req), undefined, montoContado, extra); } catch (e2) {}
  }

  try {
    if (resultado && resultado.ok) {
      const auditoriaSvc = require('../services/auditoria.service');
      const diferencia = resultado.diferencia;
      let detalle = `Caja cerrada por ${getUser(req)}`;
      if (resultado.contado != null) {
        detalle += ` · Contado: $${resultado.contado.toLocaleString('es-AR', { minimumFractionDigits: 2 })}`;
        detalle += ` · Esperado: $${resultado.efectivoEsperado.toLocaleString('es-AR', { minimumFractionDigits: 2 })}`;
        detalle += diferencia === 0
          ? ' · Sin diferencia'
          : ` · Diferencia: ${diferencia > 0 ? '+' : ''}$${diferencia.toLocaleString('es-AR', { minimumFractionDigits: 2 })}`;
      } else {
        detalle += ' · No se registró conteo de efectivo';
      }
      if (extra.observacion && String(extra.observacion).trim()) detalle += ` · Observación: ${String(extra.observacion).trim().slice(0, 200)}`;
      auditoriaSvc.registrar({
        tipo: 'cierre_caja',
        usuario: getUser(req),
        sucursal_id: suc,
        detalle,
        entidad: 'caja',
      });
    }
  } catch (_) {}

  // Después de cerrar: comprobante imprimible
  if (resultado && resultado.ok && resultado.caja_id) return res.redirect('/caja/comprobante/' + resultado.caja_id + '?auto=1');
  res.redirect('/caja');
});

/* ── POST /caja/movimiento ── */
router.post('/movimiento', (req, res) => {
  const caja = cajaActual(req);
  if (!caja) return res.status(400).json({ ok: false, error: 'No hay caja abierta' });

  try {
    const monto = parseFloat(req.body.monto) || 0;
    if (monto <= 0) return res.status(400).json({ ok: false, error: 'El monto debe ser mayor a 0' });
    const tipo = req.body.tipo;
    if (tipo !== 'ingreso' && tipo !== 'retiro') return res.status(400).json({ ok: false, error: 'Tipo de movimiento inválido' });
    const categoria = req.body.categoria ? String(req.body.categoria).slice(0, 40) : null;

    const result = run(
      `INSERT INTO caja_movimientos (caja_id, tipo, monto, descripcion, categoria, usuario, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [caja.id, tipo, monto, req.body.descripcion || '', categoria, getUser(req), nowArgentina()]
    );
    res.json({ ok: true, id: result.lastInsertRowid });
  } catch (e) {
    console.error('movimiento:', e.message);
    res.status(500).json({ ok: false, error: e.message });
  }
});

/* ── Rutas de compatibilidad ── */
router.get('/reporte', (req, res) => res.redirect('/caja'));
router.get('/turno',   (req, res) => res.redirect('/caja'));

/* ── GET /caja/comprobante/:id ── comprobante imprimible del turno (abierto o cerrado) */
router.get('/comprobante/:id', (req, res) => {
  let rs = null;
  try { rs = cajaSvc.resumenTurno(Number(req.params.id)); } catch (e) { console.error('comprobante:', e.message); }
  if (!rs) return res.status(404).send('No se encontró ese turno de caja');
  const user = req.session?.user || { name: 'Admin', role: 'admin' };
  // un usuario que no es admin solo ve los turnos de su sucursal
  if (user.role !== 'admin' && Number(rs.caja.sucursal_id || 1) !== Number(user.sucursal_id || 1)) return res.status(403).send('Sin permiso para ver este turno');
  let config = {};
  try { config = require('../services/config.service').getAll() || {}; } catch (e) {}
  res.render('pages/caja_comprobante', {
    title: 'Comprobante de caja', user, config, rs,
    sucursal: res.locals?.sucursal || { id: 1, nombre: 'Casa Central' },
    auto: req.query.auto === '1',
  });
});

module.exports = router;