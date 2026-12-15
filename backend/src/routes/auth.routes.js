// src/routes/auth.routes.js
const express  = require('express');
const router   = express.Router();
const authSvc  = require('../services/auth.service');
const { requireAuth, requireAdmin } = require('../middlewares/auth.middleware');

const limite = require('../middlewares/limite');

function datosLogin() {
  const { get: dbGet } = require('../db');
  let empresa_logo = '', empresa_nombre = 'ComercialOS', login_foto_url = '', login_subtitulo = '', version = '', login_foto_modo = 'auto';
  try {
    const val = k => { const r = dbGet('SELECT value FROM config WHERE key=?', [k]); return r && r.value ? String(r.value) : ''; };
    empresa_logo   = val('empresa_logo');
    empresa_nombre = val('empresa_nombre') || 'ComercialOS';
    login_subtitulo = val('login_subtitulo');
    login_foto_modo = ['llenar', 'entera'].includes(val('login_foto_modo')) ? val('login_foto_modo') : 'auto';
    const foto = val('login_foto');
    if (foto.startsWith('data:image/')) {
      login_foto_url = '/img/login-foto?v=' + require('crypto').createHash('sha1').update(foto).digest('hex').slice(0, 12);
    }
  } catch (e) {}
  try {
    const cl = JSON.parse(require('fs').readFileSync(require('path').join(__dirname, '../../../changelog.json'), 'utf8'));
    version = (cl.novedades && cl.novedades[0] && cl.novedades[0].version) || '';
  } catch (e) {}
  return { empresa_logo, empresa_nombre, login_foto_url, login_subtitulo, version, login_foto_modo };
}
function auditar(tipo, usuario, detalle, extra = {}) {
  try { require('../services/auditoria.service').registrar({ tipo, usuario, detalle, entidad: 'sesion', ...extra }); } catch (_) {}
}

/* ────────────────────────────────────────
   LOGIN
──────────────────────────────────────── */
router.get('/login', (req, res) => {
  if (req.session?.user) return res.redirect('/dashboard');
  res.render('pages/login', { title: 'Iniciar sesión', error: null, username: '', ...datosLogin() });
});

router.post('/login', (req, res) => {
  const { username, password } = req.body;
  const usuarioN = authSvc.normalizarUsuario(username);
  const ip = req.ip || 'sin-ip';
  const kUsuario = `${usuarioN}|${ip}`;
  const mostrarError = (error) => res.status(error.startsWith('Demasiados') ? 429 : 200).render('pages/login', {
    title: 'Iniciar sesión', error, username: username || '', ...datosLogin(),
  });

  // Freno a los intentos repetidos (adivinar contraseñas)
  const esperaU = limite.loginUsuario.bloqueado(kUsuario), esperaIp = limite.loginIp.bloqueado(ip);
  if (esperaU || esperaIp) {
    return mostrarError(`Demasiados intentos fallidos. Esperá ${limite.textoEspera(Math.max(esperaU, esperaIp))} y volvé a probar.`);
  }

  const user = authSvc.login(username || '', password || '');
  if (!user) {
    const bloq = Math.max(limite.loginUsuario.fallo(kUsuario), limite.loginIp.fallo(ip));
    if (bloq) {
      auditar('login_bloqueado', usuarioN || null, `Ingreso bloqueado por intentos fallidos (usuario "${usuarioN}")`);
      return mostrarError(`Demasiados intentos fallidos. Esperá ${limite.textoEspera(bloq)} y volvé a probar.`);
    }
    return mostrarError('Usuario o contraseña incorrectos');
  }
  limite.loginUsuario.exito(kUsuario);

  const { get: dbGet } = require('../db');
  let sucursal_id = 1;
  try {
    const userFull = dbGet('SELECT sucursal_id FROM users WHERE id = ?', [user.id]);
    if (userFull && userFull.sucursal_id) sucursal_id = userFull.sucursal_id;
  } catch (err) {}

  // Sesión nueva al iniciar (evita que alguien "reutilice" una sesión anterior)
  const returnToPrevio = req.session.returnTo;
  req.session.regenerate((errReg) => {
    if (errReg) console.warn('[auth] regenerate:', errReg.message);
    iniciarSesion(req, res, user, sucursal_id, returnToPrevio, password === authSvc.CLAVE_DE_FABRICA);
  });
});

function iniciarSesion(req, res, user, sucursal_id, returnToPrevio, claveDeFabrica) {
req.session.user = {
  ...user,
  name: user.nombre || user.username,
  sucursal_id
};
  try {
    require('../services/auditoria.service').registrar({
      tipo: 'login',
      usuario: user.nombre || user.username,
      sucursal_id,
      detalle: `Inicio de sesión de ${user.nombre || user.username}`,
      entidad: 'sesion',
    });
  } catch (_) {}
  // Empleados: van a Ventas como siempre. Un vendedor/repartidor que solo tiene
  // "Distribución" (sin Ventas) entra directo a la pantalla del celular.
  let destinoEmpleado = '/ventas';
  try {
    const u = req.session.user || {};
    let perms = Array.isArray(u.permisosArray) ? u.permisosArray : [];
    if (!perms.length && typeof u.permisos === 'string') { try { perms = JSON.parse(u.permisos) || []; } catch (_) { perms = []; } }
    if (perms.length && !perms.includes('ventas') && perms.includes('distribucion')) destinoEmpleado = '/movil';
    if (perms.length && perms.every(x => x === 'fotos')) destinoEmpleado = '/movil/fotos';
  } catch (_) {}
  // Todavía con la contraseña de fábrica: primero elige su propio usuario y contraseña
  if (claveDeFabrica) {
    req.session.debeConfigurar = true;
    return req.session.save(() => res.redirect('/primer-ingreso'));
  }
  const returnTo = returnToPrevio || (req.session.user?.role !== 'admin' ? destinoEmpleado : '/dashboard');
  req.session.save(() => res.redirect(returnTo));
}

/* ────────────────────────────────────────
   PRIMER INGRESO — el administrador de fábrica (admin / admin123)
   elige su propio usuario y contraseña antes de usar el sistema
──────────────────────────────────────── */
router.get('/primer-ingreso', (req, res) => {
  if (!req.session?.user) return res.redirect('/login');
  if (!req.session.debeConfigurar) return res.redirect('/dashboard');
  res.render('pages/primer_ingreso', { error: null, datos: { nombre: '', username: '' }, CLAVE_MIN: authSvc.CLAVE_MIN, ...datosLogin() });
});

router.post('/primer-ingreso', (req, res) => {
  if (!req.session?.user) return res.redirect('/login');
  if (!req.session.debeConfigurar) return res.redirect('/dashboard');
  const { nombre, username, password, password2 } = req.body || {};
  const volver = (error) => res.render('pages/primer_ingreso', {
    error, datos: { nombre: nombre || '', username: username || '' }, CLAVE_MIN: authSvc.CLAVE_MIN, ...datosLogin(),
  });
  if (password !== password2) return volver('Las contraseñas no coinciden');
  try {
    const u = authSvc.completarPrimerIngreso(req.session.user.id, { username, nombre, password });
    authSvc.cerrarSesionesDe(u.id, req.sessionID);
    req.session.user = { ...req.session.user, username: u.username, nombre: u.nombre, name: u.nombre || u.username };
    delete req.session.debeConfigurar;
    auditar('usuario', u.nombre || u.username, `Primer ingreso: el administrador eligió su usuario "${u.username}" y contraseña nueva`);
    req.session.save(() => res.redirect('/dashboard'));
  } catch (e) {
    volver(e.message);
  }
});

router.post('/logout', requireAuth, (req, res) => {
  req.session.destroy(() => res.redirect('/login'));
});

/* ────────────────────────────────────────
   API USUARIOS (solo admin)
──────────────────────────────────────── */
router.get('/api/users', requireAuth, requireAdmin, (req, res) => {
  res.json(authSvc.listUsers());
});

router.post('/api/users', requireAuth, requireAdmin, (req, res) => {
  try {
    const user = authSvc.createUser(req.body);
    res.status(201).json(user);
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

router.put('/api/users/:id', requireAuth, requireAdmin, (req, res) => {
  try {
    // No puede degradarse a sí mismo si es el único admin
    const target = authSvc.findById(Number(req.params.id));
    if (!target) return res.status(404).json({ error: 'Usuario no encontrado' });
    const updated = authSvc.updateUser(Number(req.params.id), req.body);
    if (req.body && req.body.activo !== undefined && !Number(req.body.activo)) authSvc.cerrarSesionesDe(updated.id, '');
    if (updated.id === req.session.user.id) {
      req.session.user = { ...req.session.user, username: updated.username, nombre: updated.nombre, name: updated.nombre || updated.username };
    }
    res.json(updated);
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

router.patch('/api/users/:id/password', requireAuth, (req, res) => {
  const id = Number(req.params.id);
  // Solo admin puede cambiar contraseña de otros; cualquiera puede cambiar la suya
  if (req.session.user.role !== 'admin' && req.session.user.id !== id) {
    return res.status(403).json({ error: 'Sin permiso' });
  }
  const { password, actual } = req.body || {};
  try { authSvc.validarClave(password); } catch (e) { return res.status(400).json({ error: e.message }); }
  const propia = req.session.user.id === id;
  // Cambiar la PROPIA contraseña pide la actual (si alguien deja la sesión abierta, no se la pueden cambiar)
  if (propia) {
    const k = `clave:${id}`;
    const espera = limite.loginUsuario.bloqueado(k);
    if (espera) return res.status(429).json({ error: `Demasiados intentos. Esperá ${limite.textoEspera(espera)}.` });
    if (!authSvc.claveCorrecta(id, actual)) { limite.loginUsuario.fallo(k); return res.status(400).json({ error: 'La contraseña actual no es correcta' }); }
    limite.loginUsuario.exito(k);
  }
  authSvc.changePassword(id, password);
  // Se cierran las demás sesiones de ese usuario (en otros equipos)
  authSvc.cerrarSesionesDe(id, propia ? req.sessionID : '');
  auditar('usuario', req.session.user.nombre || req.session.user.username, propia ? 'Cambió su contraseña' : `Cambió la contraseña del usuario #${id}`);
  res.json({ ok: true });
});

router.delete('/api/users/:id', requireAuth, requireAdmin, (req, res) => {
  try {
    if (Number(req.params.id) === req.session.user.id) return res.status(400).json({ error: 'No podés borrar tu propio usuario' });
    authSvc.deleteUser(Number(req.params.id));
    authSvc.cerrarSesionesDe(Number(req.params.id), '');
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

/* ────────────────────────────────────────
   VENDEDOR ACTIVO — cambio rápido de "quién está
   atendiendo" en el POS, sin cerrar sesión ni pedir
   usuario/contraseña completos. Usa PIN corto.
──────────────────────────────────────── */

// Lista liviana de empleados para el selector (sin datos sensibles)
router.get('/api/empleados-activos', requireAuth, (req, res) => {
  const sucursal_id = req.session.user?.sucursal_id;
  res.json(authSvc.listEmpleadosActivos(req.session.user?.role === 'admin' ? null : sucursal_id));
});

// Quién es el vendedor activo ahora mismo (si no eligieron a nadie,
// es el usuario logueado)
router.get('/api/vendedor-activo', requireAuth, (req, res) => {
  const activo = req.session.vendedorActivo || {
    id: req.session.user.id,
    nombre: req.session.user.nombre || req.session.user.username,
  };
  res.json(activo);
});

// Cambiar el vendedor activo verificando su PIN
router.post('/api/vendedor-activo', requireAuth, (req, res) => {
  const { user_id, pin } = req.body;
  if (!user_id || !pin) return res.status(400).json({ error: 'Elegí un empleado e ingresá el PIN' });
  const kPin = `pin:${Number(user_id)}`;
  const espera = limite.pin.bloqueado(kPin);
  if (espera) return res.status(429).json({ error: `Demasiados PIN incorrectos. Esperá ${limite.textoEspera(espera)}.` });
  const user = authSvc.verificarPin(Number(user_id), pin);
  if (!user) {
    limite.pin.fallo(kPin);
    try {
      require('../services/auditoria.service').registrar({
        tipo: 'pin_fallido',
        usuario: req.session?.user?.nombre || req.session?.user?.username || null,
        sucursal_id: res.locals?.sucursal_id || null,
        detalle: `Intento de PIN incorrecto para el empleado #${user_id}`,
        entidad: `user_${user_id}`,
      });
    } catch (_) {}
    return res.status(401).json({ error: 'PIN incorrecto' });
  }
  limite.pin.exito(kPin);
  req.session.vendedorActivo = { id: user.id, nombre: user.nombre };
  res.json(req.session.vendedorActivo);
});

module.exports = router;