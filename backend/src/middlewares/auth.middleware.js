// src/middlewares/auth.middleware.js
// Mapa de ruta → clave de permiso
const RUTA_PERMISO = {
  '/ventas':          'ventas',
  '/historial':       'historial',
  '/reportes':        'reportes',
  '/reportes/ventas': 'reportes',
  '/caja':            'caja',
  '/clientes':        'clientes',
  '/presupuestos':    'presupuestos',
  '/inventario':      'inventario',
  '/stock':           'stock',
  '/mermas':          'stock',
  '/proveedores':     'proveedores',
  '/gastos':          'gastos',
  '/importar':        'importar',
};

/* ── Requiere estar logueado ── */
function requireAuth(req, res, next) {
  if (req.session?.user) return next();
  if (req.originalUrl.startsWith('/api/')) {
    return res.status(401).json({ error: 'No autenticado' });
  }
  req.session.returnTo = req.originalUrl;
  res.redirect('/login');
}

/* ── Requiere rol admin ── */
function requireAdmin(req, res, next) {
  const role = String(req.session?.user?.role || '').trim().toLowerCase();
  if (role === 'admin' || role === 'administrador') return next();
  if (req.originalUrl.startsWith('/api/')) {
    return res.status(403).json({ error: 'Acceso denegado' });
  }
  res.status(403).render('pages/403', {
    title: 'Acceso denegado',
    user: req.session?.user || null,
    active: '', module: 'Error'
  });
}

/* ── Verifica permisos de sección para empleados ── */
// Acepta una o varias secciones: alcanza con tener alguna.
function requirePermiso(...secciones) {
  return (req, res, next) => {
    const user = req.session?.user;
    if (!user) return res.redirect('/login');
    if (user.role === 'admin') return next();

    // Usar permisosArray (ya parseado al hacer login) o parsear permisos
    let permisos = [];
    if (Array.isArray(user.permisosArray)) {
      permisos = user.permisosArray;
    } else if (Array.isArray(user.permisos)) {
      permisos = user.permisos;
    } else if (typeof user.permisos === 'string') {
      try { permisos = JSON.parse(user.permisos); } catch(e) { permisos = []; }
    }

    // Sin permisos definidos → acceso libre (empleado nuevo)
    if (permisos.length === 0 || secciones.some(sc => permisos.includes(sc))) return next();

    if (req.originalUrl.startsWith('/api/') || req.originalUrl.includes('/api/') || (req.headers.accept || '').includes('application/json')) {
      return res.status(403).json({ error: 'Acceso denegado' });
    }
    return res.status(403).render('pages/403', {
      title: 'Acceso denegado', user, active: '', module: 'Error'
    });
  };
}

/* ── Verifica una acción sensible puntual (anular ventas, ver costos, dar
   descuentos). A diferencia de requirePermiso, acá "sin nada cargado" NO
   habilita — un empleado nuevo arranca sin poder hacer ninguna de estas ── */
function _accionesDe(user) {
  if (Array.isArray(user.accionesArray)) return user.accionesArray;
  if (typeof user.acciones === 'string') {
    try { return JSON.parse(user.acciones); } catch(e) { return []; }
  }
  if (Array.isArray(user.acciones)) return user.acciones;
  return [];
}

function tieneAccion(user, accion) {
  if (!user) return false;
  if (user.role === 'admin') return true;
  return _accionesDe(user).includes(accion);
}

function requireAccion(accion) {
  return (req, res, next) => {
    const user = req.session?.user;
    if (!user) {
      if (req.originalUrl.startsWith('/api/')) return res.status(401).json({ error: 'No autenticado' });
      return res.redirect('/login');
    }
    if (tieneAccion(user, accion)) return next();

    if (req.originalUrl.startsWith('/api/')) {
      return res.status(403).json({ error: 'No tenés permiso para esta acción — pedile a un administrador que te lo habilite en Ajustes → Usuarios' });
    }
    return res.status(403).render('pages/403', {
      title: 'Acceso denegado', user, active: '', module: 'Error'
    });
  };
}

/* ── Inyecta user y permisos en todas las vistas ── */
function injectUser(req, res, next) {
  // Rol y permisos frescos de la base: si el administrador los cambió, aplican ya.
  if (req.session?.user?.id) {
    try {
      const f = require('../services/auth.service').permisosActuales(req.session.user.id);
      if (f && f.activo) {
        const u = req.session.user;
        const cambio = u.role !== f.role || JSON.stringify(u.permisosArray) !== JSON.stringify(f.permisosArray)
          || JSON.stringify(u.accionesArray) !== JSON.stringify(f.accionesArray);
        if (cambio) req.session.user = { ...u, role: f.role, permisos: f.permisos, acciones: f.acciones, permisosArray: f.permisosArray, accionesArray: f.accionesArray };
      }
    } catch (_) {}
  }
  const user = req.session?.user || null;
  res.locals.currentUser = user;
  if (user) {
    // Usar permisosArray si existe
    let permisos = null;
    if (Array.isArray(user.permisosArray)) {
      permisos = user.permisosArray;
    } else if (typeof user.permisos === 'string') {
      try { permisos = JSON.parse(user.permisos); } catch(e) { permisos = null; }
    } else if (Array.isArray(user.permisos)) {
      permisos = user.permisos;
    }
    res.locals.permisosEmpleado = permisos;
    res.locals.tienePermiso = (sec) => {
      if (user.role === 'admin') return true;
      if (!permisos || permisos.length === 0) return true;
      return Array.isArray(permisos) && permisos.includes(sec);
    };
    res.locals.tieneAccion = (accion) => tieneAccion(user, accion);
  } else {
    res.locals.permisosEmpleado = null;
    res.locals.tienePermiso = () => false;
    res.locals.tieneAccion = () => false;
  }
  next();
}

/* ── "Solo fotos": empleado cuyo ÚNICO permiso es cargar fotos de productos.
   Para él el sistema es una lista blanca: fuera de la pantalla de fotos no puede
   abrir ni llamar nada (lo controla el servidor, no solo lo que muestra la pantalla). ── */
function _permisosDe(user) {
  if (Array.isArray(user.permisosArray)) return user.permisosArray;
  if (Array.isArray(user.permisos)) return user.permisos;
  if (typeof user.permisos === 'string') { try { return JSON.parse(user.permisos) || []; } catch (e) { return []; } }
  return [];
}
function esSoloFotos(user) {
  if (!user) return false;
  const role = String(user.role || '').toLowerCase();
  if (role === 'admin' || role === 'administrador') return false;
  const p = _permisosDe(user);
  return p.length > 0 && p.every(x => x === 'fotos');
}
const SOLO_FOTOS_PERMITIDO = [/^\/movil\/fotos(\/|$)/, /^\/api\/fotos(\/|$)/, /^\/img\//, /^\/logout$/, /^\/login$/, /^\/novedades\/?$/];
function bloqueoSoloFotos(req, res, next) {
  const user = req.session?.user;
  if (!esSoloFotos(user)) return next();
  if (SOLO_FOTOS_PERMITIDO.some(rx => rx.test(req.path))) return next();
  const quiereJson = req.path.startsWith('/api/') || req.xhr || (req.headers.accept || '').includes('application/json');
  if (quiereJson || req.method !== 'GET') return res.status(403).json({ error: 'Tu usuario solo puede cargar fotos de productos' });
  return res.redirect('/movil/fotos');
}

module.exports = { esSoloFotos, bloqueoSoloFotos, requireAuth, requireAdmin, requirePermiso, requireAccion, tieneAccion, injectUser, RUTA_PERMISO };