// src/routes/cobro.routes.js
// Abono de AxSoft: "Mi plan" (cada comercio), API de la Central (con token) y panel de la Central (vos).
const express = require('express');
const router  = express.Router();
const svc  = require('../services/cobro.service');
const push = require('../services/webpush.service');

const esAdmin = req => ['admin', 'administrador'].includes(String(req.session?.user?.role || '').toLowerCase());
const esMaestro = req => !!(req.session && req.session.axsoftMaestro);
const fallo = (res, e) => { if (!e.status) console.error('[cobro]', e); res.status(e.status || 500).json({ ok: false, error: e.status ? e.message : 'No se pudo completar. Probá de nuevo.' }); };
const urlCentral = req => {
  const guardada = (require('../services/config.service').getValue('cobro_url_central') || '').trim();
  if (guardada) return guardada;
  const host = req.get('host') || '';
  const proto = /^(localhost|127\.|\[::1\])/.test(host) ? (req.protocol || 'http') : 'https';
  return `${proto}://${host}`;
};

// ═════════════ Mi plan (administrador de cada comercio) ═════════════
const soloAdmin = (req, res, next) => {
  if (esAdmin(req)) return next();
  if (req.path.startsWith('/api/')) return res.status(403).json({ ok: false, error: 'Solo el administrador' });
  return res.redirect('/dashboard');
};

router.use(['/mi-plan', '/api/mi-plan'], (req, res, next) => { try { if (esAdmin(req)) svc.aprenderUrl(req.get('host'), req.secure || req.get('x-forwarded-proto') === 'https'); } catch (_) {} next(); });

router.get('/mi-plan', soloAdmin, (req, res) => {
  res.render('pages/mi_plan', { title: 'Mi plan AxSoft', active: 'mi-plan', module: 'Mi plan AxSoft', user: req.session.user, conectado: !!svc.conexion() });
});

router.get('/api/mi-plan', soloAdmin, async (req, res) => {
  if (!svc.conexion() && !svc.puedeDarseDeAlta()) return res.json({ ok: true, conectado: false });
  try {
    const e = await svc.estadoActual({ maxEdadMin: req.query.fresco ? 0 : 10 });
    res.json({ ok: true, conectado: e.activo !== false, ...e, avisos: undefined, aviso: svc.aviso(e) });
  } catch (e) { fallo(res, e); }
});

// Franja de respaldo: rápida, sin ir a internet (usa lo último que se sincronizó)
router.get('/api/mi-plan/aviso', soloAdmin, (req, res) => {
  const c = svc.conexion();
  if (!c) return res.json({ ok: true, conectado: false });
  const e = svc.estadoGuardado();
  if (!e || Date.now() - Date.parse(e.sincronizado || 0) > 10 * 60e3) svc.sincronizar().catch(() => {});
  res.json({ ok: true, conectado: !e || e.activo !== false, aviso: svc.aviso(e), mensaje: (e && e.mensaje) || null, elegir_dia: !!(e && e.activo !== false && !e.dia_fijado), celulares: push.contar('admin') });
});

router.post('/api/mi-plan/dia', soloAdmin, async (req, res) => {
  try { const e = await svc.elegirDiaCliente(req.body?.dia); res.json({ ok: true, ...e, avisos: undefined, aviso: svc.aviso(e) }); } catch (e) { fallo(res, e); }
});

router.post('/api/mi-plan/informar', soloAdmin, async (req, res) => {
  try {
    const e = await svc.informarPagoCliente({ comprobante: req.body?.comprobante || null, nota: req.body?.nota || null });
    res.json({ ok: true, ...e, avisos: undefined, aviso: svc.aviso(e) });
  } catch (e) { fallo(res, e); }
});

// ═════════════ Notificaciones al celular ═════════════
router.get('/api/push/clave', (req, res) => {
  if (!esAdmin(req) && !esMaestro(req)) return res.status(403).json({ ok: false });
  res.json({ ok: true, publicKey: push.clavesVapid().publicKey });
});

router.post('/api/push/suscribir', (req, res) => {
  const rol = req.body?.rol === 'central' ? 'central' : 'admin';
  if (rol === 'central' ? !esMaestro(req) : !esAdmin(req)) return res.status(403).json({ ok: false, error: 'No autorizado' });
  try {
    const primero = rol === 'admin' && !push.contar('admin');
    push.guardarSuscripcion(req.body?.subscription || {}, { user_id: req.session?.user?.id || null, rol, equipo: req.get('user-agent') });
    if (primero) svc.marcarAvisosVistos();
    res.json({ ok: true, celulares: push.contar(rol) });
  } catch (e) { fallo(res, e); }
});

router.post('/api/push/baja', (req, res) => {
  if (!esAdmin(req) && !esMaestro(req)) return res.status(403).json({ ok: false });
  push.quitarSuscripcion(req.body?.endpoint); res.json({ ok: true });
});

router.post('/api/push/probar', async (req, res) => {
  const rol = req.body?.rol === 'central' ? 'central' : 'admin';
  if (rol === 'central' ? !esMaestro(req) : !esAdmin(req)) return res.status(403).json({ ok: false });
  try {
    const r = await push.enviar(rol, { title: 'AxSoft', body: '¡Listo! Las notificaciones funcionan en este celular.', url: rol === 'central' ? '/central' : '/mi-plan', tag: 'axsoft-prueba' });
    res.json({ ok: true, ...r });
  } catch (e) { fallo(res, e); }
});

// ═════════════ API de la Central (la llaman los sistemas de los clientes) ═════════════
const conToken = (req, res, next) => {
  const t = String(req.get('authorization') || '').replace(/^Bearer\s+/i, '').trim();
  const c = svc.clientePorToken(t);
  if (!c) return res.status(401).json({ ok: false, error: 'Código de conexión inválido o cliente desactivado' });
  req.cobroCliente = c; next();
};
router.get('/api/central/estado', conToken, (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json(svc.estadoParaCliente(req.cobroCliente, { version: req.query.v, empresa: req.query.e }));
});
router.post('/api/central/dia', conToken, (req, res) => {
  try { res.json(svc.estadoParaCliente(svc.elegirDia(req.cobroCliente, req.body?.dia))); } catch (e) { fallo(res, e); }
});
router.post('/api/central/informar', conToken, (req, res) => {
  try { res.json(svc.estadoParaCliente(svc.informarPago(req.cobroCliente, req.body || {}))); } catch (e) { fallo(res, e); }
});

// ═════════════ Panel de la Central (vos, con la clave maestra) ═════════════
const soloCentral = (req, res, next) => {
  if (!esMaestro(req)) return req.path.includes('/api/') ? res.status(401).json({ ok: false, error: 'Entrá con la clave maestra' }) : res.redirect('/admin/sistema?volver=central');
  if (!svc.esCentral()) return req.path.includes('/api/') ? res.status(409).json({ ok: false, error: 'Este sistema no es la Central' }) : res.redirect('/admin/sistema');
  next();
};

router.get('/central', soloCentral, (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.render('pages/central', { url_central: urlCentral(req) });
});
router.get('/central/manifest.json', (req, res) => {
  res.json({ name: 'Central AxSoft', short_name: 'Central AxSoft', start_url: '/central', scope: '/', display: 'standalone', background_color: '#E9EEF5', theme_color: '#1B4FD8',
    icons: [{ src: '/img/axsoft-icon.png', sizes: '512x512', type: 'image/png', purpose: 'any' }] });
});

router.get('/central/api/todo', soloCentral, (req, res) => {
  res.json({ ok: true, resumen: svc.resumenCentral(), clientes: svc.listarClientes(), pendientes: svc.informesPendientes(), datos: { ...svc.datosCobro(), url_central: urlCentral(req) }, celulares: push.contar('central'), hoy: svc.hoyAR() });
});
router.post('/central/api/clientes', soloCentral, (req, res) => {
  try { res.json({ ok: true, ...svc.crearCliente(req.body || {}, urlCentral(req)) }); } catch (e) { fallo(res, e); }
});
router.put('/central/api/clientes/:id', soloCentral, (req, res) => {
  try { res.json({ ok: true, cliente: svc.editarCliente(req.params.id, req.body || {}) }); } catch (e) { fallo(res, e); }
});
router.delete('/central/api/clientes/:id', soloCentral, (req, res) => { svc.borrarCliente(req.params.id); res.json({ ok: true }); });
router.post('/central/api/clientes/:id/codigo', soloCentral, (req, res) => {
  try { res.json({ ok: true, codigo: svc.nuevoCodigo(req.params.id, urlCentral(req)) }); } catch (e) { fallo(res, e); }
});
router.post('/central/api/clientes/:id/confirmar', soloCentral, (req, res) => {
  try { res.json({ ok: true, cliente: svc.confirmarPago(req.params.id, req.body || {}) }); } catch (e) { fallo(res, e); }
});
router.get('/central/api/clientes/:id/historial', soloCentral, (req, res) => res.json({ ok: true, movs: svc.historialDe(req.params.id) }));
router.post('/central/api/informes/:id/rechazar', soloCentral, (req, res) => {
  svc.rechazarInforme(req.body?.cliente_id, req.params.id, req.body?.nota); res.json({ ok: true });
});
router.get('/central/api/informes/:id/comprobante', soloCentral, (req, res) => {
  const d = svc.comprobante(req.params.id);
  const m = typeof d === 'string' && /^data:([a-z]+\/[a-z0-9.+-]+);base64,(.+)$/i.exec(d);
  if (!m) return res.status(404).end();
  res.set('Cache-Control', 'private, no-store');
  res.type(m[1]).send(Buffer.from(m[2], 'base64'));
});
router.put('/central/api/datos', soloCentral, (req, res) => {
  try { res.json({ ok: true, datos: svc.guardarDatosCobro(req.body || {}) }); } catch (e) { fallo(res, e); }
});

module.exports = router;
