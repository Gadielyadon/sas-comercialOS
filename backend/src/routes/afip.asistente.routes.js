// src/routes/afip.asistente.routes.js
// Montado en /afip/asistente — asistente "Conectar con ARCA" (solo administradores)
const express = require('express');
const router = express.Router();
const svc = require('../services/afip.asistente.service');
const { requireAuth, requireAdmin } = require('../middlewares/auth.middleware');

router.use(requireAuth, requireAdmin);

function manejar(fn) {
  return async (req, res) => {
    try {
      res.json(await fn(req));
    } catch (e) {
      console.error('AFIP asistente error:', e.message);
      res.status(400).json({ error: svc.traducirError(e.message) });
    }
  };
}

router.get('/estado', manejar(() => svc.estado()));
router.post('/ambiente', manejar((req) => svc.cambiarAmbiente(req.body?.env)));
router.post('/csr', manejar((req) => svc.generarCsr({ regenerar: !!req.body?.regenerar })));
router.post('/certificado', manejar((req) => svc.guardarCertificado(req.body?.cert)));
router.get('/puntos-venta', manejar(() => svc.puntosDeVenta()));
router.post('/punto-venta', manejar((req) => svc.confirmarPuntoVenta(req.body?.pv)));
router.post('/probar', manejar(() => svc.probar()));
router.post('/activar', manejar(() => svc.activar()));

module.exports = router;
