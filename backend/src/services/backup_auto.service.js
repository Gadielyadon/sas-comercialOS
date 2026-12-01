// src/services/backup_auto.service.js
// Copias de seguridad AUTOMÁTICAS de la base de datos (se guardan en el servidor).
//
//  · Cada 15 días a las 03:00 (hora de Argentina; se cambia con BACKUP_HORA y BACKUP_CADA_DIAS en el .env):
//    1) copia de la base (misma técnica segura que el botón manual)
//    2) verifica que la copia no esté dañada
//    3) limpia las copias viejas (nunca toca las manuales)
//  · Antes de operaciones riesgosas (importar Excel, actualizar precios/IVA masivo) hace una copia "previa".
//  · Si algo falla, o pasa demasiado tiempo sin copia, avisa en la campana del sistema.
const fs   = require('fs');
const path = require('path');
const backupSvc = require('./backup.service');

const DATA_DIR    = process.env.AXSOFT_DATA_DIR || path.join(__dirname, '..', '..');
const ESTADO_FILE = path.join(DATA_DIR, 'backup-estado.json');

const HORA  = () => { const h = Number(process.env.BACKUP_HORA); return Number.isInteger(h) && h >= 0 && h <= 23 ? h : 3; };
const CADA_DIAS = () => { const n = Number(process.env.BACKUP_CADA_DIAS); return Number.isInteger(n) && n >= 1 && n <= 90 ? n : 15; };

// ── Estado (archivo JSON chico, fuera de la base de datos) ───────────────
function leerJson(file) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return null; } }
function escribirJson(file, obj, modo) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), { mode: modo || 0o644 });
  fs.renameSync(tmp, file);
}
const leerEstado = () => leerJson(ESTADO_FILE) || {};
function guardarEstado(cambios) { const e = { ...leerEstado(), ...cambios }; escribirJson(ESTADO_FILE, e); return e; }

// ── Fechas (días calendario, sin depender de la zona horaria del servidor) ──
const diasEntre = (desde, hasta) => Math.round((Date.parse(hasta + 'T00:00:00Z') - Date.parse(desde + 'T00:00:00Z')) / 86400000);
function sumarDias(fecha, n) { const d = new Date(fecha + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
const fmtFechaCorta = f => f.slice(8, 10) + '/' + f.slice(5, 7) + '/' + f.slice(0, 4);

// ── Retención ────────────────────────────────────────────────────────────
const RE_NOMBRE = /^(auto|previa)_(\d{4}-\d{2}-\d{2})_(\d{6})\.sqlite$/;
function parsearNombre(nombre) {
  const m = RE_NOMBRE.exec(nombre);
  return m ? { nombre, tipo: m[1], fecha: m[2], hora: m[3] } : null;
}
const claveOrden = it => it.fecha + it.hora;

// `proteger`: nombre de una copia que NO se puede borrar (la que se acaba de crear)
function aplicarRetencionLocal(proteger) {
  const dir = backupSvc.BACKUPS_DIR;
  if (!fs.existsSync(dir)) return 0;
  const items = fs.readdirSync(dir).map(parsearNombre).filter(Boolean);
  // Se guardan las últimas 7 copias automáticas (una por día) y las últimas 5 previas
  const auto = items.filter(i => i.tipo === 'auto').sort((a, b) => claveOrden(b).localeCompare(claveOrden(a)));
  const porDia = new Map(); for (const it of auto) if (!porDia.has(it.fecha)) porDia.set(it.fecha, it);
  const guardar = new Set([...porDia.values()].slice(0, 7).map(i => i.nombre));
  const previas = items.filter(i => i.tipo === 'previa').sort((a, b) => claveOrden(b).localeCompare(claveOrden(a))).slice(0, 5);
  previas.forEach(i => guardar.add(i.nombre));
  if (proteger) guardar.add(proteger);
  let borradas = 0;
  for (const it of items) if (!guardar.has(it.nombre)) { try { fs.unlinkSync(path.join(dir, it.nombre)); borradas++; } catch (_) {} }
  return borradas;
}

// ── Verificación de la copia ─────────────────────────────────────────────
function verificarIntegridad(ruta) {
  const fd = fs.openSync(ruta, 'r');
  const cab = Buffer.alloc(16);
  try { fs.readSync(fd, cab, 0, 16, 0); } finally { fs.closeSync(fd); }
  if (cab.toString('latin1', 0, 15) !== 'SQLite format 3') return { ok: false, detalle: 'el archivo no es una base SQLite' };
  const Database = require('better-sqlite3');
  const d = new Database(ruta, { readonly: true });
  try {
    const rows = d.pragma('integrity_check');
    const valores = (Array.isArray(rows) ? rows : [rows]).map(r => String(typeof r === 'object' ? Object.values(r)[0] : r).toLowerCase());
    const ok = valores.length === 1 && valores[0] === 'ok';
    return { ok, detalle: ok ? 'ok' : valores.join('; ').slice(0, 200) };
  } finally { d.close(); }
}

// ── Estado hacia la pantalla / alertas ───────────────────────────────────
const HORAS = 3600 * 1000;
function alerta() {
  const e = leerEstado();
  const ref = e.ultimoExitoLocal ? Date.parse(e.ultimoExitoLocal) : (e.creado ? Date.parse(e.creado) : null);
  if (ref && Date.now() - ref > (CADA_DIAS() * 24 + 26) * HORAS) {
    return { nivel: 'error', titulo: 'No hay copia de seguridad reciente', detalle: e.ultimoError ? `Última falla: ${e.ultimoError.mensaje}` : `Pasaron más de ${CADA_DIAS()} días sin una copia automática.` };
  }
  return null;
}
function estado() {
  const e = leerEstado(); const { fecha, hora } = backupSvc.ahoraAR(); const h = HORA();
  let proxima;
  const hh = String(h).padStart(2, '0') + ':00';
  const ult = e.ultimoExitoLocal ? backupSvc.ahoraAR(new Date(e.ultimoExitoLocal)).fecha : null;
  const toca = ult ? sumarDias(ult, CADA_DIAS()) : fecha;
  if (toca > fecha) proxima = `${fmtFechaCorta(toca)} ${hh}`;
  else proxima = hora < h ? `hoy ${hh}` : 'en breve';
  return {
    hora: h, cadaDias: CADA_DIAS(), proxima,
    ultimoAuto: e.ultimoAuto || null, ultimoExitoLocal: e.ultimoExitoLocal || null,
    ultimoError: e.ultimoError || null, corriendo: _corriendo, alerta: alerta(),
  };
}

// ── Ejecución ────────────────────────────────────────────────────────────
let _corriendo = false;
async function ejecutarAutomatico({ origen = 'programada' } = {}) {
  if (_corriendo) return { ok: false, ocupado: true, error: 'Ya hay una copia en curso' };
  _corriendo = true;
  const { fecha } = backupSvc.ahoraAR();
  const res = { at: new Date().toISOString(), fechaDia: fecha, origen, ok: false, localOk: false, archivo: null, tamano: null, integridad: null };
  try {
    const info = backupSvc.crearBackup('auto');
    res.archivo = info.filename; res.tamano = info.size;
    const ruta = path.join(backupSvc.BACKUPS_DIR, info.filename);
    const v = verificarIntegridad(ruta);
    res.integridad = v.ok ? 'ok' : v.detalle;
    if (!v.ok) { try { fs.renameSync(ruta, ruta.replace(/\.sqlite$/, '.DANADA')); } catch (_) {} throw new Error('La copia salió dañada y se descartó: ' + v.detalle); }
    res.localOk = true;
    aplicarRetencionLocal(info.filename);
    res.ok = true;
  } catch (e) {
    res.error = e.message;
  } finally {
    _corriendo = false;
  }
  const cambios = { ultimoAuto: res };
  if (res.localOk) cambios.ultimoExitoLocal = res.at;
  if (!res.ok) cambios.ultimoError = { at: res.at, mensaje: res.error };
  else cambios.ultimoError = null;
  guardarEstado(cambios);
  if (!res.ok) console.error('[backup] falló:', res.error);
  return res;
}

// Copia "previa" antes de una operación riesgosa (como mucho una cada 10 minutos).
function antesDeCambioGrande(motivo) {
  const e = leerEstado();
  if (e.ultimaPrevia && Date.now() - Date.parse(e.ultimaPrevia.at) < 10 * 60 * 1000) return { omitida: true };
  const info = backupSvc.crearBackup('previa');
  guardarEstado({ ultimaPrevia: { at: new Date().toISOString(), archivo: info.filename, motivo: String(motivo || '').slice(0, 60) } });
  aplicarRetencionLocal(info.filename);
  return { omitida: false, archivo: info.filename };
}

// ── Planificador ─────────────────────────────────────────────────────────
let _timer = null;
async function tick() {
  if (_corriendo) return;
  const e = leerEstado(); const { fecha, hora } = backupSvc.ahoraAR();
  if (hora < HORA()) return;
  const u = e.ultimoAuto;
  if (u && !u.ok && u.at && Date.now() - Date.parse(u.at) < 60 * 60 * 1000) return;   // falló hace poco: se reintenta cada hora
  const ult = e.ultimoExitoLocal ? backupSvc.ahoraAR(new Date(e.ultimoExitoLocal)).fecha : null;
  if (ult && diasEntre(ult, fecha) < CADA_DIAS()) return;                              // todavía no pasaron los días
  await ejecutarAutomatico({ origen: 'programada' });
}
function iniciarPlanificador() {
  if (_timer) return;
  if (!leerEstado().creado) guardarEstado({ creado: new Date().toISOString() });
  _timer = setInterval(() => tick().catch(e => console.error('[backup] planificador:', e.message)), 60 * 1000);
  if (_timer.unref) _timer.unref();
  const t = setTimeout(() => tick().catch(() => {}), 30 * 1000);
  if (t.unref) t.unref();
  console.log(`✅  Copias automáticas: cada ${CADA_DIAS()} días a las ${String(HORA()).padStart(2, '0')}:00 (hora Argentina)`);
}

module.exports = {
  iniciarPlanificador, ejecutarAutomatico, antesDeCambioGrande, estado, alerta,
  // expuestos para pruebas
  parsearNombre, verificarIntegridad, tick,
};
