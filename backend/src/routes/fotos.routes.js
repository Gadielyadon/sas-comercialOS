// src/routes/fotos.routes.js  (montado en /api/fotos)
// Cargar fotos de productos desde el celular. Con el permiso "Fotos de productos"
// (o Inventario) se puede SOLO listar productos (nombre y código) y subir/cambiar su foto.
// Ver el historial y deshacer: administrador o quien tenga Inventario.
const express = require('express');
const router  = express.Router();
const { requireAuth, requirePermiso } = require('../middlewares/auth.middleware');
const svc = require('../services/fotos.service');

router.use(requireAuth, requirePermiso('fotos', 'inventario'));

const err = (res, e) => res.status(e.status || 500).json({ error: e.status ? e.message : 'No se pudo completar. Probá de nuevo.' });

router.get('/productos', (req, res) => {
  try { res.json(svc.listar({ q: req.query.q, filtro: req.query.filtro, offset: req.query.offset, limit: req.query.limit })); }
  catch (e) { console.error('[fotos] listar', e); err(res, e); }
});

router.get('/codigo/:codigo', (req, res) => {
  try {
    const p = svc.buscarCodigo(req.params.codigo);
    if (!p) return res.status(404).json({ error: 'No hay ningún producto con ese código' });
    res.json(p);
  } catch (e) { err(res, e); }
});

router.post('/:sku', (req, res) => {
  try { res.json({ ok: true, ...svc.guardar(req.params.sku, req.body && req.body.imagen, req.session.user) }); }
  catch (e) { if (!e.status) console.error('[fotos] guardar', e); err(res, e); }
});

// ── Para quien administra ──
const admin = requirePermiso('inventario');

router.get('/historial', admin, (req, res) => {
  try { res.json(svc.historial({ dias: req.query.dias })); } catch (e) { err(res, e); }
});

router.get('/historial/:id/anterior', admin, (req, res) => {
  const dato = svc.imagenAnterior(req.params.id);
  const m = typeof dato === 'string' && /^data:(image\/[a-z0-9.+-]+);base64,(.+)$/i.exec(dato);
  if (!m) return res.status(404).end();
  res.set('Cache-Control', 'private, max-age=86400');
  res.type(m[1]).send(Buffer.from(m[2], 'base64'));
});

router.post('/historial/:id/deshacer', admin, (req, res) => {
  try { res.json(svc.deshacer(req.params.id, req.session.user)); } catch (e) { err(res, e); }
});

module.exports = router;
