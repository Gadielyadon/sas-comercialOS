// src/middlewares/suspension.middleware.js
// Suspendido desde la Central de cobros: no se abren pantallas. Los pedidos que guardan datos (ventas, y las que
// suben después de un corte de internet) pasan siempre, así no se pierde nada que esté a medio hacer.
const LIBRES = /^\/(mi-plan|login|logout|primer-ingreso|api|admin\/sistema|admin\/vidriera|vidriera|central|img|css|js|icons)(\/|$)/;

function paginaSuspendida(motivo, dueno) {
  const t = String(motivo || (dueno ? 'Entrá a Mi plan para ver cómo regularizarlo.' : 'Avisale al dueño para que lo regularice.')).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  return `<!DOCTYPE html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Sistema suspendido</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#EEF2F7;color:#0F1B33;font:500 16px/1.5 system-ui,sans-serif;padding:20px;box-sizing:border-box}main{background:#fff;border-radius:20px;padding:28px 24px;max-width:420px;box-sizing:border-box}h1{font-size:23px;margin:0 0 8px}p{margin:0 0 14px;color:#4A5672}a,button{display:block;box-sizing:border-box;width:100%;text-align:center;padding:13px;border-radius:12px;font:700 16px system-ui,sans-serif;text-decoration:none;border:0;margin-top:8px;cursor:pointer}a{background:#1B4FD8;color:#fff}button{background:#E9EDF3;color:#33405C}</style></head>
<body><main><h1>El sistema está suspendido</h1><p>${t}</p><p>Tus datos están guardados y no se pierde nada.</p>${dueno ? '<a href="/mi-plan">Ver Mi plan y pagar</a>' : ''}<form method="post" action="/logout"><button>Salir</button></form></main></body></html>`;
}

module.exports = function suspension(req, res, next) {
  if (!['GET', 'HEAD'].includes(req.method) || !(req.session && req.session.user) || LIBRES.test(req.path)) return next();
  let s = null; try { s = require('../services/cobro.service').suspendido(); } catch (_) {}
  if (!s) return next();
  const dueno = ['admin', 'administrador'].includes(String(req.session.user.role || '').toLowerCase());
  res.status(403).set('Cache-Control', 'no-store').send(paginaSuspendida(s.motivo, dueno));
};
