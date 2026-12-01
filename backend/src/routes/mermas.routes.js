// src/routes/mermas.routes.js
// Pantalla "Merma / Consumo propio": mercadería que sale del stock sin ser una venta.
const express = require('express');
const router  = express.Router();
const mermas  = require('../services/mermas.service');
const { requireAuth, requirePermiso, requireAdmin, tieneAccion } = require('../middlewares/auth.middleware');

router.use(requireAuth, requirePermiso('stock'));

const sucursalDe = res => Number(res.locals.sucursal_id) || 1;
const usuarioDe  = req => req.session?.user?.name || 'sistema';

// ── Pantalla ────────────────────────────────────────────────
router.get('/', (req, res) => {
  const user = req.session?.user || { name: 'Admin' };
  const motivos = {};
  Object.keys(mermas.TIPOS).forEach(k => { motivos[k] = mermas.TIPOS[k].motivos; });
  res.render('pages/mermas', { title: 'Merma / Consumo propio', user, active: 'mermas', module: 'Merma / Consumo', motivos });
});

// ── API ─────────────────────────────────────────────────────
// GET /mermas/api/lista?desde=&hasta=&tipo=
router.get('/api/lista', (req, res) => {
  try {
    const out = mermas.listar({
      sucursal_id: sucursalDe(res),
      desde: req.query.desde || null,
      hasta: req.query.hasta || null,
      tipo:  req.query.tipo  || null,
    });
    // Los costos solo los ve quien tiene la acción "ver_costos"
    if (!tieneAccion(req.session?.user, 'ver_costos')) {
      out.items.forEach(i => { i.costo_unit = null; i.valor_costo = null; });
      ['merma', 'consumo_propio', 'total'].forEach(k => { out.resumen[k].costo = null; });
    }
    res.json(out);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// POST /mermas/api   { sku, cantidad, tipo, motivo, nota }
router.post('/api', (req, res) => {
  try {
    const { sku, cantidad, tipo, motivo, nota } = req.body || {};
    const r = mermas.registrar({ sku, cantidad, tipo, motivo, nota, sucursal_id: sucursalDe(res), usuario: usuarioDe(req) });
    res.status(201).json(r);
  } catch (e) { res.status(400).json({ error: e.message }); }
});

// POST /mermas/api/:id/anular   (solo administrador)
router.post('/api/:id/anular', requireAdmin, (req, res) => {
  try { res.json(mermas.anular(req.params.id, { usuario: usuarioDe(req) })); }
  catch (e) { res.status(e.message === 'Registro no encontrado' ? 404 : 400).json({ error: e.message }); }
});

module.exports = router;
