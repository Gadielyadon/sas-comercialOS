// src/services/cobro.service.js
// Cobro del abono mensual de AxSoft, por transferencia (sin tarjeta, sin comisiones).
//
// Dos papeles, en el mismo código:
//  · CENTRAL  (tu sistema): lista de clientes, monto, día de pago, vencimiento, pagos informados.
//               Se activa desde /admin/sistema → "Usar este sistema como Central AxSoft".
//  · CLIENTE  (cada comercio): se conecta a la Central con un código que generás vos,
//               consulta su estado cada 5 minutos y avisa al dueño por notificación al celular.
//  Con CENTRAL_URL y CENTRAL_CLAVE en el .env se da de alta solo en la Central de cobros aparte (sin código).
const crypto = require('crypto');
const { get, all, run } = require('../db');
const push = require('./webpush.service');

// ───────────────────────── utilidades ─────────────────────────
const cfg = k => { const r = get('SELECT value FROM config WHERE key=?', [k]); return r ? r.value : null; };
const setCfg = (k, v) => run('INSERT INTO config (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', [k, v == null ? '' : String(v)]);
const r2 = n => Math.round(Number(n || 0) * 100) / 100;
const sha = s => crypto.createHash('sha256').update(String(s)).digest('hex');
const err = (msg, status = 400) => Object.assign(new Error(msg), { status });

// Fechas en hora de Argentina (UTC-3, sin horario de verano)
const hoyAR = (ms = Date.now()) => new Date(ms - 3 * 3600e3).toISOString().slice(0, 10);
const horaAR = (ms = Date.now()) => new Date(ms - 3 * 3600e3).getUTCHours();
function diasEntre(desde, hasta) { return Math.round((Date.parse(hasta + 'T00:00:00Z') - Date.parse(desde + 'T00:00:00Z')) / 864e5); }
function conDia(iso, dia) { return iso.slice(0, 8) + String(Math.max(1, Math.min(28, dia))).padStart(2, '0'); }
function sumarMes(iso, dia) {
  let [y, m] = iso.split('-').map(Number); m += 1; if (m > 12) { m = 1; y += 1; }
  return `${y}-${String(m).padStart(2, '0')}-${String(Math.max(1, Math.min(28, dia))).padStart(2, '0')}`;
}
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const fechaLinda = iso => { const [y, m, d] = iso.split('-').map(Number); return `${d} de ${MESES[m - 1]}`; };
const mesDe = iso => MESES[Number(iso.slice(5, 7)) - 1];
const pesos = n => '$' + Number(n || 0).toLocaleString('es-AR', { minimumFractionDigits: Number(n) % 1 ? 2 : 0, maximumFractionDigits: 2 });

// ═════════════════════════ CENTRAL ═════════════════════════
function initCentral() {
  run(`CREATE TABLE IF NOT EXISTS cobro_clientes (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    nombre      TEXT NOT NULL,
    url         TEXT,
    token_hash  TEXT NOT NULL UNIQUE,
    monto       REAL NOT NULL DEFAULT 0,
    dia_pago    INTEGER NOT NULL DEFAULT 10,
    dia_fijado  INTEGER NOT NULL DEFAULT 0,
    vence       TEXT NOT NULL,
    activo      INTEGER NOT NULL DEFAULT 1,
    notas       TEXT,
    empresa     TEXT,
    version     TEXT,
    ultimo_sync TEXT,
    created_at  TEXT NOT NULL DEFAULT (datetime('now','localtime'))
  )`);
  run(`CREATE TABLE IF NOT EXISTS cobro_movs (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    cliente_id  INTEGER NOT NULL,
    tipo        TEXT NOT NULL,            -- 'informe' (el cliente avisó) | 'pago' (confirmado por vos)
    periodo     TEXT,                     -- vencimiento que cubre (YYYY-MM-DD)
    monto       REAL,
    comprobante TEXT,
    nota        TEXT,
    estado      TEXT NOT NULL DEFAULT 'pendiente',  -- pendiente | confirmado | rechazado
    created_at  TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    resuelto_at TEXT
  )`);
}
const esCentral = () => cfg('cobro_es_central') === '1';
function activarCentral(si) { if (si) initCentral(); setCfg('cobro_es_central', si ? '1' : '0'); }

function datosCobro() {
  return { alias: cfg('cobro_alias') || '', cvu: cfg('cobro_cvu') || '', titular: cfg('cobro_titular') || '', banco: cfg('cobro_banco') || '' };
}
function guardarDatosCobro(d = {}) {
  ['alias', 'cvu', 'titular', 'banco'].forEach(k => { if (d[k] !== undefined) setCfg('cobro_' + k, String(d[k]).trim().slice(0, 120)); });
  if (d.url_central !== undefined) setCfg('cobro_url_central', String(d.url_central).trim().replace(/\/+$/, ''));
  return datosCobro();
}

// Los centavos identifican al cliente: el cliente 7 transfiere $25.000,07
const centavosDe = id => (Number(id) % 100) || 0;
const montoExacto = c => r2(Number(c.monto || 0) + centavosDe(c.id) / 100);

function pendienteDe(clienteId) {
  return get(`SELECT id, created_at, comprobante IS NOT NULL AS con_comprobante, nota FROM cobro_movs WHERE cliente_id = ? AND tipo = 'informe' AND estado = 'pendiente' ORDER BY id DESC LIMIT 1`, [clienteId]);
}

function estadoDe(c, hoy = hoyAR()) {
  const dias = diasEntre(hoy, c.vence);
  const pend = pendienteDe(c.id);
  let estado = dias > 5 ? 'al_dia' : dias > 0 ? 'por_vencer' : dias === 0 ? 'vence_hoy' : 'vencido';
  if (pend) estado = 'informado';
  return { estado, dias, informe: pend ? { fecha: pend.created_at, con_comprobante: !!pend.con_comprobante } : null };
}

function vistaCliente(c) {
  const e = estadoDe(c);
  return {
    id: c.id, nombre: c.nombre, url: c.url || '', monto: r2(c.monto), monto_exacto: montoExacto(c), centavos: centavosDe(c.id),
    dia_pago: c.dia_pago, dia_fijado: !!c.dia_fijado, vence: c.vence, activo: !!c.activo, notas: c.notas || '',
    empresa: c.empresa || '', version: c.version || '', ultimo_sync: c.ultimo_sync || null, ...e,
  };
}

function listarClientes() {
  initCentral();
  return all('SELECT * FROM cobro_clientes ORDER BY activo DESC, nombre COLLATE NOCASE').map(vistaCliente);
}

function codigoConexion(urlCentral, token) {
  return 'AXC1.' + Buffer.from(JSON.stringify({ u: urlCentral, t: token })).toString('base64url');
}

function crearCliente({ nombre, url, monto, vence, dia_pago }, urlCentral) {
  initCentral();
  if (!String(nombre || '').trim()) throw err('Poné el nombre del cliente');
  const token = crypto.randomBytes(24).toString('base64url');
  const dia = Math.max(1, Math.min(28, Number(dia_pago) || 10));
  const v = /^\d{4}-\d{2}-\d{2}$/.test(String(vence || '')) ? vence : sumarMes(hoyAR(), dia);
  const r = run(`INSERT INTO cobro_clientes (nombre, url, token_hash, monto, dia_pago, vence) VALUES (?,?,?,?,?,?)`,
    [String(nombre).trim().slice(0, 80), String(url || '').trim().slice(0, 200), sha(token), r2(monto), dia, v]);
  const id = Number(r.lastInsertRowid);
  return { cliente: vistaCliente(get('SELECT * FROM cobro_clientes WHERE id=?', [id])), codigo: codigoConexion(urlCentral, token) };
}

function nuevoCodigo(id, urlCentral) {
  const c = get('SELECT id FROM cobro_clientes WHERE id=?', [Number(id)]);
  if (!c) throw err('No existe ese cliente', 404);
  const token = crypto.randomBytes(24).toString('base64url');
  run('UPDATE cobro_clientes SET token_hash=? WHERE id=?', [sha(token), c.id]);
  return codigoConexion(urlCentral, token);
}

function editarCliente(id, d = {}) {
  const c = get('SELECT * FROM cobro_clientes WHERE id=?', [Number(id)]);
  if (!c) throw err('No existe ese cliente', 404);
  const n = {
    nombre: d.nombre !== undefined ? String(d.nombre).trim().slice(0, 80) || c.nombre : c.nombre,
    url: d.url !== undefined ? String(d.url).trim().slice(0, 200) : c.url,
    monto: d.monto !== undefined ? r2(d.monto) : c.monto,
    dia_pago: d.dia_pago !== undefined ? Math.max(1, Math.min(28, Number(d.dia_pago) || c.dia_pago)) : c.dia_pago,
    dia_fijado: d.dia_fijado !== undefined ? (d.dia_fijado ? 1 : 0) : c.dia_fijado,
    vence: /^\d{4}-\d{2}-\d{2}$/.test(String(d.vence || '')) ? d.vence : c.vence,
    activo: d.activo !== undefined ? (d.activo ? 1 : 0) : c.activo,
    notas: d.notas !== undefined ? String(d.notas).slice(0, 500) : c.notas,
  };
  // Si cambiás el día y no tocaste el vencimiento, el vencimiento se mueve a ese día del mismo mes
  if (d.dia_pago !== undefined && d.vence === undefined && n.dia_pago !== c.dia_pago) n.vence = conDia(c.vence, n.dia_pago);
  run(`UPDATE cobro_clientes SET nombre=?, url=?, monto=?, dia_pago=?, dia_fijado=?, vence=?, activo=?, notas=? WHERE id=?`,
    [n.nombre, n.url, n.monto, n.dia_pago, n.dia_fijado, n.vence, n.activo, n.notas, c.id]);
  return vistaCliente(get('SELECT * FROM cobro_clientes WHERE id=?', [c.id]));
}

function borrarCliente(id) {
  run('DELETE FROM cobro_movs WHERE cliente_id=?', [Number(id)]);
  run('DELETE FROM cobro_clientes WHERE id=?', [Number(id)]);
}

// Confirmar el pago (con o sin aviso del cliente): pasa el vencimiento al mes siguiente
function confirmarPago(clienteId, { informe_id = null, monto = null } = {}) {
  const c = get('SELECT * FROM cobro_clientes WHERE id=?', [Number(clienteId)]);
  if (!c) throw err('No existe ese cliente', 404);
  if (informe_id) run(`UPDATE cobro_movs SET estado='confirmado', resuelto_at=datetime('now','localtime') WHERE id=? AND cliente_id=?`, [Number(informe_id), c.id]);
  else run(`UPDATE cobro_movs SET estado='confirmado', resuelto_at=datetime('now','localtime') WHERE cliente_id=? AND tipo='informe' AND estado='pendiente'`, [c.id]);
  run(`INSERT INTO cobro_movs (cliente_id, tipo, periodo, monto, estado, resuelto_at) VALUES (?, 'pago', ?, ?, 'confirmado', datetime('now','localtime'))`,
    [c.id, c.vence, monto != null ? r2(monto) : montoExacto(c)]);
  const nuevo = sumarMes(c.vence, c.dia_pago);
  run('UPDATE cobro_clientes SET vence=? WHERE id=?', [nuevo, c.id]);
  return vistaCliente(get('SELECT * FROM cobro_clientes WHERE id=?', [c.id]));
}

function rechazarInforme(clienteId, informeId, nota) {
  run(`UPDATE cobro_movs SET estado='rechazado', nota=COALESCE(?, nota), resuelto_at=datetime('now','localtime') WHERE id=? AND cliente_id=? AND tipo='informe'`,
    [nota ? String(nota).slice(0, 300) : null, Number(informeId), Number(clienteId)]);
}

function informesPendientes() {
  initCentral();
  return all(`SELECT m.id, m.cliente_id, m.created_at, m.nota, m.comprobante IS NOT NULL AS con_comprobante, c.nombre
              FROM cobro_movs m JOIN cobro_clientes c ON c.id = m.cliente_id
              WHERE m.tipo='informe' AND m.estado='pendiente' ORDER BY m.id DESC`)
    .map(x => ({ ...x, con_comprobante: !!x.con_comprobante }));
}
function comprobante(informeId) { const r = get('SELECT comprobante FROM cobro_movs WHERE id=?', [Number(informeId)]); return r ? r.comprobante : null; }
function historialDe(clienteId, n = 12) {
  return all(`SELECT id, tipo, periodo, monto, estado, nota, created_at, resuelto_at, comprobante IS NOT NULL AS con_comprobante
              FROM cobro_movs WHERE cliente_id=? ORDER BY id DESC LIMIT ?`, [Number(clienteId), n]);
}

// ── Lo que la Central atiende de cada sistema (con su token) ──
function clientePorToken(token) {
  if (!esCentral() || !token) return null;
  initCentral();
  return get('SELECT * FROM cobro_clientes WHERE token_hash=? AND activo=1', [sha(token)]) || null;
}

function estadoParaCliente(c, { version, empresa } = {}) {
  run(`UPDATE cobro_clientes SET ultimo_sync=datetime('now','localtime'), version=COALESCE(?, version), empresa=COALESCE(?, empresa) WHERE id=?`,
    [version ? String(version).slice(0, 20) : null, empresa ? String(empresa).slice(0, 80) : null, c.id]);
  const v = vistaCliente(c);
  return {
    ok: true, nombre: v.nombre, monto: v.monto, monto_exacto: v.monto_exacto, centavos: v.centavos,
    dia_pago: v.dia_pago, dia_fijado: v.dia_fijado, vence: v.vence, estado: v.estado, dias: v.dias, informe: v.informe,
    datos: datosCobro(),
    pagos: all(`SELECT periodo, monto, resuelto_at FROM cobro_movs WHERE cliente_id=? AND tipo='pago' ORDER BY id DESC LIMIT 6`, [c.id]),
  };
}

function elegirDia(c, dia) {
  if (c.dia_fijado) throw err('El día de pago ya está elegido. Para cambiarlo, hablalo con AxSoft.', 409);
  const d = Math.max(1, Math.min(28, Number(dia) || 0));
  if (!Number(dia)) throw err('Elegí un día del 1 al 28');
  // Si no está vencido: el próximo día elegido desde hoy. Si ya estaba vencido, sigue vencido
  // (mismo mes): elegir el día no borra lo que debe.
  const hoy = hoyAR();
  let v = conDia(c.vence, d);
  if (c.vence >= hoy) { v = conDia(hoy, d); if (v < hoy) v = sumarMes(hoy, d); }
  run('UPDATE cobro_clientes SET dia_pago=?, dia_fijado=1, vence=? WHERE id=?', [d, v, c.id]);
  return get('SELECT * FROM cobro_clientes WHERE id=?', [c.id]);
}

const MAX_COMPROBANTE = 3 * 1024 * 1024;
function informarPago(c, { comprobante: comp = null, nota = null } = {}) {
  if (comp != null && comp !== '') {
    if (typeof comp !== 'string' || !/^data:(image\/(jpeg|png|webp)|application\/pdf);base64,[A-Za-z0-9+/=]+$/.test(comp)) throw err('El comprobante tiene que ser una foto o un PDF');
    if (comp.length > MAX_COMPROBANTE * 1.37) throw err('El comprobante es muy pesado');
  } else comp = null;
  const pend = pendienteDe(c.id);
  if (pend) run(`UPDATE cobro_movs SET comprobante=COALESCE(?, comprobante), nota=COALESCE(?, nota), created_at=datetime('now','localtime') WHERE id=?`, [comp, nota, pend.id]);
  else run(`INSERT INTO cobro_movs (cliente_id, tipo, periodo, monto, comprobante, nota) VALUES (?, 'informe', ?, ?, ?, ?)`,
    [c.id, c.vence, montoExacto(c), comp, nota ? String(nota).slice(0, 300) : null]);
  // Aviso a tu celular
  push.enviar('central', { title: c.nombre + ' avisó que pagó', body: `${pesos(montoExacto(c))} · ${comp ? 'con comprobante' : 'sin comprobante'}. Fijate que haya entrado y confirmalo.`, url: '/central', tag: 'cobro-' + c.id }).catch(() => {});
  return get('SELECT * FROM cobro_clientes WHERE id=?', [c.id]);
}

function resumenCentral() {
  const cs = listarClientes().filter(c => c.activo);
  const mes = hoyAR().slice(0, 7);
  const cobradoMes = get(`SELECT COALESCE(SUM(monto),0) AS t, COUNT(*) AS n FROM cobro_movs WHERE tipo='pago' AND substr(resuelto_at,1,7)=?`, [mes]) || {};
  const suma = arr => r2(arr.reduce((a, c) => a + c.monto_exacto, 0));
  const ven = cs.filter(c => c.estado === 'vencido'), por = cs.filter(c => ['por_vencer', 'vence_hoy'].includes(c.estado));
  return {
    clientes: cs.length,
    cobrado_mes: r2(cobradoMes.t), pagos_mes: cobradoMes.n || 0,
    para_revisar: cs.filter(c => c.estado === 'informado').length,
    por_vencer: { n: por.length, monto: suma(por) },
    vencidos: { n: ven.length, monto: suma(ven) },
    mensual: suma(cs),
  };
}

// ═════════════════════════ CLIENTE ═════════════════════════
function leerCodigo(codigo) {
  const m = /^AXC1\.([A-Za-z0-9_-]+)$/.exec(String(codigo || '').trim());
  if (!m) throw err('Ese código no es válido. Copialo entero desde la Central AxSoft.');
  let o; try { o = JSON.parse(Buffer.from(m[1], 'base64url').toString('utf8')); } catch (_) { throw err('Ese código no es válido.'); }
  if (!o || !/^https?:\/\/[^\s]+$/.test(o.u || '') || !o.t) throw err('Ese código no es válido.');
  return { u: String(o.u).replace(/\/+$/, ''), t: String(o.t) };
}
const urlEnv = () => String(process.env.CENTRAL_URL || '').trim().replace(/\/+$/, '');
const claveAlta = () => String(process.env.CENTRAL_CLAVE || '').trim();
// Identifica la carpeta donde está instalado: si se copia la base a otro cliente, ese otro se da de alta aparte
const HUELLA = sha(require('path').join(__dirname, '../..')).slice(0, 24);
function conexion() {
  try {
    const c = JSON.parse(cfg('cobro_conexion') || 'null');
    if (!c || !c.u || !c.t || (c.huella && c.huella !== HUELLA)) return null;
    if (c.auto && !urlEnv()) return null;            // alta automática sin CENTRAL_URL: es una copia para pruebas
    return { ...c, u: urlEnv() || c.u, vieja: !!urlEnv() && c.u !== urlEnv() };
  } catch (_) { return null; }
}
// Mientras no le hayan puesto nombre al comercio, se usa el de la carpeta donde está instalado
const nombreEmpresa = () => { const n = (cfg('empresa_nombre') || '').trim(); return n && n !== 'Mi Comercio' ? n : require('path').basename(require('path').join(__dirname, '../../..')); };
const puedeDarseDeAlta = () => !!(urlEnv() && claveAlta());
// Alta automática en la Central con la clave de instalación
async function darDeAlta() {
  if (!puedeDarseDeAlta()) return null;
  let p = null; try { p = JSON.parse(cfg('cobro_alta') || 'null'); } catch (_) {}
  const instancia = p && p.huella === HUELLA ? p.instancia : crypto.randomUUID();   // si se cortó a mitad del alta, se repite con la misma
  setCfg('cobro_alta', JSON.stringify({ instancia, huella: HUELLA }));
  const d = await _pedir(urlEnv(), claveAlta(), 'POST', '/api/central/registrar',
    { sistema: 'gestion', instancia, nombre: nombreEmpresa(), url: cfg('cobro_mi_url') || null, version: versionSistema() });
  setCfg('cobro_conexion', JSON.stringify({ u: urlEnv(), t: d.token, huella: HUELLA, auto: true })); setCfg('cobro_estado', ''); setCfg('cobro_ultimo_aviso', '0');
  return conexion();
}
// La dirección pública se aprende sola cuando el dueño entra con candado (https)
function aprenderUrl(host, seguro) { if (seguro && host && !cfg('cobro_mi_url')) setCfg('cobro_mi_url', 'https://' + host); }
function conectar(codigo) { const c = leerCodigo(codigo); setCfg('cobro_conexion', JSON.stringify({ ...c, huella: HUELLA })); setCfg('cobro_estado', ''); setCfg('cobro_ultimo_aviso', '0'); return c; }
function desconectar() { setCfg('cobro_conexion', ''); setCfg('cobro_estado', ''); }

function versionSistema() {
  try { const cl = JSON.parse(require('fs').readFileSync(require('path').join(__dirname, '../../../changelog.json'), 'utf8')); return cl.novedades?.[0]?.version || ''; } catch (_) { return ''; }
}

async function _llamarCentral(metodo, ruta, cuerpo) {
  const c = conexion() || await darDeAlta();
  if (!c) throw err('Este sistema no está conectado a la Central AxSoft', 409);
  try { return await _pedir(c.u, c.t, metodo, ruta, cuerpo); }
  catch (e) {
    // Venía de la Central vieja y la nueva no lo conoce: se da de alta en la nueva
    if (e.status === 401 && c.vieja) { const n = await darDeAlta(); if (n) return _pedir(n.u, n.t, metodo, ruta, cuerpo); }
    throw e;
  }
}
async function _pedir(base, clave, metodo, ruta, cuerpo) {
  const r = await fetch(base + ruta, {
    method: metodo,
    headers: { Authorization: 'Bearer ' + clave, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: cuerpo ? JSON.stringify(cuerpo) : undefined,
    signal: AbortSignal.timeout(15000),
  });
  let d = null; try { d = await r.json(); } catch (_) {}
  if (!r.ok) throw err((d && d.error) || 'No se pudo hablar con la Central AxSoft', r.status >= 400 && r.status < 500 ? r.status : 502);
  return d;
}

function estadoGuardado() { try { return JSON.parse(cfg('cobro_estado') || 'null'); } catch (_) { return null; } }

async function sincronizar({ entregar = true } = {}) {
  const empresa = nombreEmpresa();
  const d = await _llamarCentral('GET', '/api/central/estado?' + new URLSearchParams({ v: versionSistema(), e: empresa, u: cfg('cobro_mi_url') || '', c: String(push.contar('admin')) }));
  d.sincronizado = new Date().toISOString();
  setCfg('cobro_estado', JSON.stringify(d));
  if (entregar && Array.isArray(d.avisos)) entregarAvisos(d).catch(() => {});
  return d;
}

async function estadoActual({ maxEdadMin = 10 } = {}) {
  const g = estadoGuardado();
  if (g && Date.now() - Date.parse(g.sincronizado || 0) < maxEdadMin * 60e3) return g;
  try { return await sincronizar(); } catch (e) { if (g) return { ...g, sin_conexion: true }; throw e; }
}

async function elegirDiaCliente(dia) { const d = await _llamarCentral('POST', '/api/central/dia', { dia }); return sincronizar().catch(() => d); }
async function informarPagoCliente(datos) { await _llamarCentral('POST', '/api/central/informar', datos); return sincronizar(); }

// Franja de respaldo para el administrador (por si no activó las notificaciones)
function aviso(estado, hoy = hoyAR()) {
  if (!estado || !estado.vence || estado.activo === false) return null;
  const dias = diasEntre(hoy, estado.vence), m = pesos(estado.monto_exacto), al = estado.datos?.alias ? ` al alias ${estado.datos.alias}` : '';
  if (estado.informe) return { nivel: 'revision', texto: 'Recibimos tu aviso de pago. Lo estamos confirmando.', cerrable: true };
  if (estado.rechazo) return { nivel: 'vencido', texto: `No pudimos confirmar tu pago: ${estado.rechazo.motivo}.`, cerrable: false };
  if (dias > 5) return null;
  if (dias > 0) return { nivel: 'info', texto: `Tu abono de ${mesDe(estado.vence)} vence el ${fechaLinda(estado.vence)}. ${m}${al}.`, cerrable: true };
  if (dias === 0) return { nivel: 'hoy', texto: `Hoy vence tu abono de ${mesDe(estado.vence)}: ${m}${al}.`, cerrable: true };
  return { nivel: 'vencido', texto: `Tu abono está vencido hace ${-dias} día${dias === -1 ? '' : 's'}. Transferí ${m}${al}.`, cerrable: false };
}

// Qué notificación toca mandar hoy (una sola por etapa y por vencimiento)
function notificacionPendiente(estado, hoy = hoyAR(), enviadas = {}) {
  if (!estado || !estado.vence || estado.informe) return null;
  const dias = diasEntre(hoy, estado.vence), m = pesos(estado.monto_exacto), al = estado.datos?.alias ? ` al alias ${estado.datos.alias}` : '';
  const etapas = [
    { k: 'menos3', cuando: dias <= 3 && dias > 0, title: 'Tu abono AxSoft vence pronto', body: `Vence el ${fechaLinda(estado.vence)}: ${m}${al}.` },
    { k: 'hoy', cuando: dias === 0, title: 'Hoy vence tu abono AxSoft', body: `${m}${al}. Cuando transfieras, tocá "Ya transferí".` },
    { k: 'mas1', cuando: dias <= -1 && dias > -3, title: 'Tu abono AxSoft está vencido', body: `Venció ayer. ${m}${al}. El sistema sigue funcionando normal.` },
    { k: 'mas3', cuando: dias <= -3, title: 'Abono AxSoft vencido', body: `Lleva ${-dias} días vencido. ${m}${al}. Avisanos cuando transfieras.` },
  ];
  for (let i = etapas.length - 1; i >= 0; i--) {
    const e = etapas[i];
    if (e.cuando) return enviadas[estado.vence + ':' + e.k] ? null : { clave: estado.vence + ':' + e.k, title: e.title, body: e.body };
  }
  return null;
}

// La Central de cobros nueva ya manda los avisos escritos (vencimientos, pago recibido, mensajes): acá solo se llevan al celular, una vez cada uno
let _entregando = false;
async function entregarAvisos(estado) {
  if (_entregando) return { nada: true };
  if (!push.contar('admin')) return { sin_celulares: true };
  _entregando = true;
  let enviadas = 0, ultimo = '';
  try {
    for (const v of estado.avisos) {
      if (v.id <= Number(cfg('cobro_ultimo_aviso') || 0)) continue;
      const r = await push.enviar('admin', { title: v.titulo, body: v.texto, url: '/mi-plan', tag: 'abono-' + v.id });
      if (!r.enviadas) break;
      setCfg('cobro_ultimo_aviso', v.id); enviadas = r.enviadas; ultimo = v.titulo;
    }
  } finally { _entregando = false; }
  return enviadas ? { enviada: ultimo, enviadas } : { nada: true };
}
// Al activar el primer celular, lo anterior ya lo está viendo en pantalla
function marcarAvisosVistos() { const a = estadoGuardado()?.avisos; if (a && a.length) setCfg('cobro_ultimo_aviso', a[a.length - 1].id); }
const suspendido = () => { const e = conexion() && estadoGuardado(); return e && e.suspendido ? { motivo: e.suspendido_motivo || '' } : null; };

async function tareaAvisos({ forzarHora = false } = {}) {
  if (!conexion() && !puedeDarseDeAlta()) return { omitido: 'sin conexión' };
  let estado; try { estado = await sincronizar({ entregar: false }); } catch (e) { return { error: e.message }; }
  if (Array.isArray(estado.avisos)) return entregarAvisos(estado);
  const h = horaAR();
  if (!forzarHora && (h < 9 || h >= 21)) return { omitido: 'fuera de horario' };
  let enviadas = {}; try { enviadas = JSON.parse(cfg('cobro_avisos_enviados') || '{}'); } catch (_) {}
  const n = notificacionPendiente(estado, hoyAR(), enviadas);
  if (!n) return { nada: true };
  if (!push.contar('admin')) return { sin_celulares: true };
  const r = await push.enviar('admin', { title: n.title, body: n.body, url: '/mi-plan', tag: 'axsoft-abono' });
  if (r.enviadas > 0) {
    enviadas[n.clave] = new Date().toISOString();
    for (const k of Object.keys(enviadas)) if (k.slice(0, 10) < hoyAR(Date.now() - 120 * 864e5)) delete enviadas[k];
    setCfg('cobro_avisos_enviados', JSON.stringify(enviadas));
  }
  return { enviada: n.clave, ...r };
}

let _timer = null;
function iniciarTareas() {
  if (_timer || process.env.NODE_ENV === 'test') return;
  const t0 = setTimeout(() => tareaAvisos().catch(() => {}), 15e3); if (t0.unref) t0.unref();
  _timer = setInterval(() => tareaAvisos().catch(() => {}), 5 * 60e3);
  if (_timer.unref) _timer.unref();
}

module.exports = {
  // utilidades
  hoyAR, diasEntre, sumarMes, conDia, pesos,
  // central
  initCentral, esCentral, activarCentral, datosCobro, guardarDatosCobro, listarClientes, crearCliente, nuevoCodigo, editarCliente,
  borrarCliente, confirmarPago, rechazarInforme, informesPendientes, comprobante, historialDe, clientePorToken, estadoParaCliente,
  elegirDia, informarPago, resumenCentral, vistaCliente,
  // cliente
  leerCodigo, conexion, conectar, desconectar, sincronizar, estadoGuardado, estadoActual, elegirDiaCliente, informarPagoCliente,
  puedeDarseDeAlta, aprenderUrl, marcarAvisosVistos, suspendido,
  aviso, notificacionPendiente, tareaAvisos, iniciarTareas,
};
