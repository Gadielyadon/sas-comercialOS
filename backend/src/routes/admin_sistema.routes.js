// src/routes/admin_sistema.routes.js
// ─────────────────────────────────────────────────────────────
// Panel del dueño de AxSoft (vos):  https://CLIENTE/admin/sistema
//
// Se entra con tu CLAVE MAESTRA, la misma en todos los clientes. Está
// encriptada en src/config/clave-maestra.js y viaja con el código (git),
// así que al crear un cliente nuevo no hay que configurar nada extra.
// Desde acá elegís si el cliente es Comercio o Distribuidora y qué módulos tiene.
//
// (Compatibilidad: si un cliente tiene AXSOFT_ADMIN_KEY en su .env, esa clave también sirve.)
// ─────────────────────────────────────────────────────────────
const express = require('express');
const crypto  = require('crypto');
const bcrypt  = require('bcrypt');
const router  = express.Router();
const modulos = require('../services/modulos.service');

function hashMaestro() {
  try {
    delete require.cache[require.resolve('../config/clave-maestra')];
    const h = require('../config/clave-maestra').hash;
    return (typeof h === 'string' && h.startsWith('$2')) ? h : null;
  } catch (_) { return null; }
}
function claveEnv() {
  const k = process.env.AXSOFT_ADMIN_KEY;
  return (k && String(k).trim().length >= 6) ? String(k).trim() : null;
}
function iguales(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}
function claveCorrecta(dada) {
  if (!dada) return false;
  const h = hashMaestro();
  if (h) { try { if (bcrypt.compareSync(String(dada), h)) return true; } catch (_) {} }
  const e = claveEnv();
  return !!(e && iguales(dada, e));
}
const hayClave = () => !!(hashMaestro() || claveEnv());

// Frena intentos repetidos: 8 por IP cada 15 minutos
const _intentos = new Map();
function bloqueado(ip) {
  const r = _intentos.get(ip); const ahora = Date.now();
  if (!r || ahora - r.t > 15 * 60 * 1000) return false;
  return r.n >= 8;
}
function fallo(ip) {
  const ahora = Date.now(); const r = _intentos.get(ip);
  if (!r || ahora - r.t > 15 * 60 * 1000) _intentos.set(ip, { n: 1, t: ahora }); else r.n++;
}

const autorizado = req => !!(req.session && req.session.axsoftMaestro) || claveCorrecta(req.query.clave);

function render(req, res, extra = {}) {
  let empresa = '';
  try { empresa = require('../services/config.service').getValue('empresa_nombre') || ''; } catch (_) {}
  res.set('Cache-Control', 'no-store');
  let cobro = { esCentral: false, conectado: false };
  try {
    const cs = require('../services/cobro.service');
    const cx = cs.conexion(), e = cs.estadoGuardado();
    cobro = { esCentral: cs.esCentral(), conectado: !!cx, central: cx ? cx.u : '',
      ultimo: e && e.sincronizado ? new Date(e.sincronizado).toLocaleString('es-AR', { timeZone: 'America/Argentina/Buenos_Aires' }) : '' };
  } catch (_) {}
  res.render('pages/admin_sistema', {
    cobro,
    estado: modulos.getEstado(), MODULOS: modulos.MODULOS, TIPOS: modulos.TIPOS, empresa,
    autorizado: false, hayClave: hayClave(), error: null, volver: req.query?.volver === 'central' || req.body?.volver === 'central' ? 'central' : '', ...extra,
  });
}

router.get('/admin/sistema', (req, res) => {
  if (autorizado(req)) {
    if (req.session) req.session.axsoftMaestro = true;
    if (req.query.volver === 'central') return res.redirect('/central');
    return render(req, res, { autorizado: true });
  }
  render(req, res);
});

router.post('/admin/sistema/entrar', (req, res) => {
  const ip = req.ip || 'x';
  if (bloqueado(ip)) return render(req, res, { error: 'Demasiados intentos. Esperá 15 minutos.' });
  if (!claveCorrecta(req.body?.clave)) {
    fallo(ip);
    return render(req, res, { error: 'Clave incorrecta' });
  }
  _intentos.delete(ip);
  req.session.axsoftMaestro = true;
  const volver = req.body?.volver === 'central' ? '/central' : '/admin/sistema';
  req.session.save(() => res.redirect(volver));
});

router.post('/admin/sistema/salir', (req, res) => {
  if (req.session) delete req.session.axsoftMaestro;
  res.redirect('/admin/sistema');
});

router.post('/admin/sistema/guardar', (req, res) => {
  const ok = (req.session && req.session.axsoftMaestro) || claveCorrecta(req.body?.clave);
  if (!ok) return res.status(401).json({ ok: false, error: 'Tu sesión del panel venció. Recargá e ingresá la clave.' });
  try {
    const { tipo, modulos: mods } = req.body || {};
    const estado = modulos.guardar({ tipo, modulos: mods || {} });
    try {
      require('../services/auditoria.service').registrar({
        tipo: 'config', usuario: 'AxSoft (panel del sistema)',
        detalle: `Tipo de sistema: ${estado.tipo} · módulos: ${Object.entries(estado.modulos).filter(([, v]) => v).map(([k]) => k).join(', ') || 'ninguno'}`,
        entidad: 'sistema_modulos',
      });
    } catch (_) {}
    res.json({ ok: true, estado });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// Abono AxSoft: Central y conexión de este sistema
router.post('/admin/sistema/cobro', async (req, res) => {
  if (!(req.session && req.session.axsoftMaestro)) return res.status(401).json({ ok: false, error: 'Tu sesión del panel venció. Recargá e ingresá la clave.' });
  const cs = require('../services/cobro.service');
  try {
    const acc = req.body?.accion;
    if (acc === 'central_on') { cs.activarCentral(true); return res.json({ ok: true, mensaje: 'Listo: este sistema es la Central AxSoft' }); }
    if (acc === 'central_off') { cs.activarCentral(false); return res.json({ ok: true, mensaje: 'Central desactivada' }); }
    if (acc === 'conectar') {
      cs.conectar(req.body?.codigo);
      try { const e = await cs.sincronizar(); return res.json({ ok: true, mensaje: 'Conectado: ' + (e.nombre || 'cliente') }); }
      catch (e) { cs.desconectar(); return res.status(400).json({ ok: false, error: 'El código parece bien pero la Central no respondió: ' + e.message }); }
    }
    if (acc === 'desconectar') { cs.desconectar(); return res.json({ ok: true, mensaje: 'Desconectado' }); }
    if (acc === 'probar') { const e = await cs.sincronizar(); return res.json({ ok: true, mensaje: `Conexión OK · ${e.nombre} · vence ${e.vence}` }); }
    if (acc === 'avisos') { const r = await cs.tareaAvisos({ forzarHora: true }); return res.json({ ok: true, mensaje: r.enviada ? `Aviso enviado (${r.enviada}) a ${r.enviadas} celular(es)` : r.sin_celulares ? 'Todavía ningún celular activó las notificaciones' : r.nada ? 'Hoy no corresponde ningún aviso' : (r.error || r.omitido || 'Listo'), detalle: r }); }
    res.status(400).json({ ok: false, error: 'Acción desconocida' });
  } catch (e) { res.status(e.status && e.status < 500 ? 400 : 500).json({ ok: false, error: e.message }); }
});

module.exports = router;
