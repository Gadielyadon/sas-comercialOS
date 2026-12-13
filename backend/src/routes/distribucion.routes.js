// src/routes/distribucion.routes.js
// Pantallas y API de distribución (montado en /distribucion)
const express = require('express');
const router  = express.Router();
const svc     = require('../services/distribucion.service');
const { requirePermiso } = require('../middlewares/auth.middleware');
const { requireModulo }  = require('../middlewares/modulos.middleware');

const permiso = requirePermiso('distribucion');
const enDistribucion = requireModulo('preventa', 'mapa_clientes', 'hoja_ruta');

function ctx(req, res) {
  const u = req.session?.user || {};
  return {
    vendedor: req.session?.vendedorActivo?.nombre || u.name || u.nombre || u.username || null,
    user_id: u.id || null,
    sucursal_id: res.locals.sucursal_id || u.sucursal_id || 1,
  };
}
function cfg(key, def) {
  try { return require('../services/config.service').getValue(key) || def; } catch (_) { return def; }
}
const err = (res, e, code = 400) => res.status(code).json({ error: e.message || String(e) });

router.use(permiso, enDistribucion);

// ── Pantallas ─────────────────────────────────────────────────
router.get('/', (req, res) => {
  res.redirect(res.locals.moduloOn('preventa') ? '/distribucion/pedidos' : '/distribucion/mapa');
});

router.get('/pedidos', requireModulo('preventa'), (req, res) => {
  res.render('pages/distribucion_pedidos', {
    title: 'Pedidos de clientes', user: req.session.user, active: 'dist_pedidos', module: 'Pedidos de clientes',
    hoy: svc.hoyLocal(),
  });
});

router.get('/mapa', requireModulo('mapa_clientes', 'hoja_ruta'), (req, res) => {
  res.render('pages/distribucion_mapa', {
    title: 'Mapa de clientes', user: req.session.user, active: 'dist_mapa', module: 'Mapa de clientes',
    empresaDireccion: cfg('empresa_direccion', ''),
  });
});

router.get('/hoja-carga', requireModulo('preventa'), (req, res) => {
  const data = svc.hojaDeCarga({ fecha: req.query.fecha, zona: req.query.zona || null });
  res.render('pages/distribucion_hoja_carga', { data, empresa: cfg('empresa_nombre', '') });
});

router.get('/pedidos/:id/imprimir', requireModulo('preventa'), (req, res) => {
  const p = svc.getPedido(req.params.id);
  if (!p) return res.status(404).send('Pedido no encontrado');
  res.render('pages/distribucion_pedido_imprimir', {
    p, empresa: cfg('empresa_nombre', ''), empresaDir: cfg('empresa_direccion', ''), empresaTel: cfg('empresa_telefono', ''),
  });
});

// ── API: pedidos ──────────────────────────────────────────────
router.get('/api/resumen', (req, res) => {
  try { res.json(svc.resumen(req.query.fecha)); } catch (e) { err(res, e, 500); }
});

router.get('/api/pedidos', (req, res) => {
  try {
    const f = { ...req.query };
    if (f.mios === '1') f.user_id = req.session.user.id;
    res.json(svc.listarPedidos(f));
  } catch (e) { err(res, e, 500); }
});

router.get('/api/pedidos/:id', (req, res) => {
  const p = svc.getPedido(req.params.id);
  if (!p) return res.status(404).json({ error: 'Pedido no encontrado' });
  res.json(p);
});

router.post('/api/pedidos', requireModulo('preventa'), (req, res) => {
  try {
    const p = svc.crearPedido(req.body || {}, ctx(req, res));
    if (!p.duplicado) {
      try {
        require('../services/auditoria.service').registrar({
          tipo: 'pedido_cliente', usuario: ctx(req, res).vendedor, sucursal_id: ctx(req, res).sucursal_id,
          detalle: `Pedido #${p.id} · ${p.cliente_nombre} · $${Number(p.total).toLocaleString('es-AR')} · entrega ${p.fecha_entrega}`,
          entidad: `dist_pedido_${p.id}`,
        });
      } catch (_) {}
    }
    res.status(p.duplicado ? 200 : 201).json(p);
  } catch (e) { err(res, e); }
});

router.put('/api/pedidos/:id', requireModulo('preventa'), (req, res) => {
  try { res.json(svc.editarPedido(req.params.id, req.body || {})); } catch (e) { err(res, e); }
});

router.post('/api/pedidos/:id/estado', (req, res) => {
  try { res.json(svc.cambiarEstado(req.params.id, req.body?.estado, req.body?.motivo)); } catch (e) { err(res, e); }
});

router.post('/api/pedidos/estado-masivo', (req, res) => {
  const ids = Array.isArray(req.body?.ids) ? req.body.ids.slice(0, 500) : [];
  const ok = [], fallas = [];
  for (const id of ids) {
    try { svc.cambiarEstado(id, req.body?.estado, req.body?.motivo); ok.push(id); }
    catch (e) { fallas.push({ id, error: e.message }); }
  }
  res.json({ ok, fallas });
});

router.post('/api/pedidos/:id/entregado', (req, res) => {
  try { res.json(svc.marcarEntregado(req.params.id, req.body?.sale_id)); } catch (e) { err(res, e); }
});

router.delete('/api/pedidos/:id', (req, res) => {
  const role = String(req.session?.user?.role || '').toLowerCase();
  if (role !== 'admin' && role !== 'administrador') return res.status(403).json({ error: 'Solo un administrador puede borrar pedidos. Podés cancelarlo.' });
  try { res.json(svc.eliminarPedido(req.params.id)); } catch (e) { err(res, e); }
});

router.get('/api/hoja-carga', (req, res) => {
  try { res.json(svc.hojaDeCarga({ fecha: req.query.fecha, zona: req.query.zona || null })); } catch (e) { err(res, e, 500); }
});

// ── API: clientes, zonas y ruta ───────────────────────────────
router.get('/api/clientes', (req, res) => {
  try { res.json(svc.clientesMapa()); } catch (e) { err(res, e, 500); }
});

router.put('/api/clientes/:id/reparto', (req, res) => {
  try { res.json(svc.actualizarReparto(req.params.id, req.body || {})); } catch (e) { err(res, e); }
});

router.post('/api/clientes/orden', (req, res) => {
  try {
    const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(Number).filter(Boolean).slice(0, 2000) : [];
    svc.guardarOrden(ids);
    res.json({ ok: true, n: ids.length });
  } catch (e) { err(res, e); }
});

router.get('/api/zonas', (req, res) => {
  try { res.json(svc.zonas()); } catch (e) { err(res, e, 500); }
});

router.get('/api/ruta', (req, res) => {
  try { res.json(svc.ruta({ fecha: req.query.fecha, zona: req.query.zona || null })); } catch (e) { err(res, e, 500); }
});

module.exports = router;
