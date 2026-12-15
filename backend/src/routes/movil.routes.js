// src/routes/movil.routes.js
// Pantallas pensadas para el celular y la tablet (montado en /movil)
//   /movil          → inicio con accesos grandes
//   /movil/vender   → punto de venta táctil + lector de código por cámara
//   /movil/pedido   → tomar pedido de un cliente (distribuidora)
//   /movil/ruta     → hoja de ruta del día (distribuidora)
const express = require('express');
const router  = express.Router();
const { requirePermiso, tieneAccion } = require('../middlewares/auth.middleware');
const { requireModulo } = require('../middlewares/modulos.middleware');

function cfgAll() {
  try { return require('../services/config.service').getAll(); } catch (_) { return {}; }
}

function base(req, res, extra) {
  const u = req.session.user || {};
  const c = cfgAll();
  const role = String(u.role || '').toLowerCase();
  return {
    user: u,
    esAdmin: role === 'admin' || role === 'administrador',
    empresa: c.empresa_nombre || '',
    sucursal_id: res.locals.sucursal_id || u.sucursal_id || 1,
    sucursal: res.locals.sucursal || { id: 1, nombre: 'Casa Central' },
    // Solo lo que las pantallas necesitan (nunca claves ni tokens)
    cfgPublica: {
      empresa_nombre: c.empresa_nombre || '',
      empresa_direccion: c.empresa_direccion || '',
      empresa_telefono: c.empresa_telefono || '',
      empresa_cuit: c.empresa_cuit || '',
      empresa_cond_iva: c.empresa_cond_iva || '',
      ticket_footer: c.ticket_footer || '',
      balanza_habilitada: c.balanza_habilitada || '0',
      balanza_prefijo: c.balanza_prefijo || '2',
      balanza_modo: c.balanza_modo || 'precio',
      balanza_digitos_plu: c.balanza_digitos_plu || '5',
      facturacion_habilitada: String(c.facturacion_habilitada || '0') === '1',
    },
    acciones: {
      descuentos: tieneAccion(u, 'dar_descuentos'),
      costos: tieneAccion(u, 'ver_costos'),
      editarPrecio: role === 'admin' || role === 'administrador' || tieneAccion(u, 'dar_descuentos'),
    },
    ...extra,
  };
}

// Inicio móvil: cualquiera con sesión. Cada acceso se muestra según módulos y permisos.
router.get('/', (req, res) => {
  let resumen = null;
  try {
    if (res.locals.moduloOn('preventa') || res.locals.moduloOn('hoja_ruta')) {
      resumen = require('../services/distribucion.service').resumen();
    }
  } catch (_) {}
  res.render('pages/movil_hub', base(req, res, { title: 'Inicio', resumen }));
});

router.get('/vender', requirePermiso('ventas'), requireModulo('movil_vender'), (req, res) => {
  res.render('pages/movil_vender', base(req, res, {
    title: 'Vender', modo: 'venta',
    pedidoId: req.query.pedido ? Number(req.query.pedido) || null : null,
    editarId: null, clienteInicial: null,
  }));
});

// Fotos de productos: con el permiso "Fotos de productos" (o Inventario).
router.get('/fotos', requirePermiso('fotos', 'inventario'), (req, res) => {
  const { esSoloFotos } = require('../middlewares/auth.middleware');
  const u = req.session.user || {};
  const puedeAdministrar = typeof res.locals.tienePermiso === 'function' ? res.locals.tienePermiso('inventario') : false;
  res.render('pages/movil_fotos', base(req, res, { title: 'Fotos de productos', soloFotos: esSoloFotos(u), puedeAdministrar }));
});

router.get('/precio', requireModulo('movil_vender'), (req, res) => {
  res.render('pages/movil_vender', base(req, res, {
    title: 'Consultar precio', modo: 'consulta', pedidoId: null, editarId: null, clienteInicial: null,
  }));
});

router.get('/pedido', requirePermiso('distribucion'), requireModulo('preventa'), (req, res) => {
  res.render('pages/movil_vender', base(req, res, {
    title: 'Tomar pedido', modo: 'pedido', pedidoId: null,
    editarId: req.query.editar ? Number(req.query.editar) || null : null,
    clienteInicial: req.query.cliente ? Number(req.query.cliente) || null : null,
  }));
});

router.get('/ruta', requirePermiso('distribucion'), requireModulo('hoja_ruta'), (req, res) => {
  res.render('pages/movil_ruta', base(req, res, { title: 'Hoja de ruta' }));
});

module.exports = router;
