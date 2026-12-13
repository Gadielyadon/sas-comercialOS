// src/middlewares/modulos.middleware.js
// Deja disponible en TODAS las vistas qué módulos tiene este cliente,
// y permite bloquear rutas de módulos que no están habilitados.
const modulos = require('../services/modulos.service');

function injectModulos(req, res, next) {
  try {
    const est = modulos.getEstado();
    res.locals.sistemaTipo = est.tipo;
    res.locals.modulos = est.modulos;
    res.locals.moduloOn = (k) => !!est.modulos[k];
    res.locals.esDistribucion = modulos.esDistribucion();
  } catch (_) {
    res.locals.sistemaTipo = 'comercio';
    res.locals.modulos = {};
    res.locals.moduloOn = () => false;
    res.locals.esDistribucion = false;
  }
  next();
}

// Acepta uno o varios módulos: alcanza con que alguno esté activo.
function requireModulo(...keys) {
  return (req, res, next) => {
    if (keys.some(k => modulos.isOn(k))) return next();
    if (req.originalUrl.startsWith('/api/') || req.originalUrl.includes('/api/') || (req.headers.accept || '').includes('application/json')) {
      return res.status(403).json({ error: 'Esta función no está habilitada en tu plan. Consultá con AxSoft para activarla.' });
    }
    return res.status(403).render('pages/403', {
      title: 'Función no habilitada', user: req.session?.user || null, active: '', module: 'No habilitado',
    });
  };
}

module.exports = { injectModulos, requireModulo };
