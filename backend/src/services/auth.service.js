// src/services/auth.service.js
const bcrypt     = require('bcrypt');
const { get, all, run } = require('../db');

const SALT_ROUNDS = 10;

// Secciones que se pueden restringir a empleados
const SECCIONES = [
  'dashboard', 'ventas', 'historial', 'caja', 'clientes', 'presupuestos',
  'inventario', 'stock', 'proveedores', 'gastos', 'fotos'
];

// Acciones sensibles — a diferencia de las secciones, estas NO se habilitan
// solas: un empleado nuevo arranca SIN ninguna, hay que dárselas a mano.
const ACCIONES = ['anular_ventas', 'ver_costos', 'dar_descuentos'];

// Contraseñas: mínimo para las NUEVAS (las que ya existen siguen funcionando igual)
const CLAVE_MIN = 8;
// Contraseña con la que el sistema crea el primer administrador al instalarse
const CLAVE_DE_FABRICA = 'admin123';

// Nombre de usuario: lo elige el administrador. Sin espacios para que sea fácil de
// tipear en el celular; no distingue mayúsculas ("Maria" = "maria").
function normalizarUsuario(u) {
  return String(u || '').trim().toLowerCase();
}
function validarUsuario(u) {
  const v = normalizarUsuario(u);
  if (v.length < 3 || v.length > 30) throw new Error('El usuario debe tener entre 3 y 30 caracteres');
  if (!/^[a-z0-9ñáéíóúü._-]+$/.test(v)) throw new Error('El usuario solo puede tener letras, números, punto, guion o guion bajo (sin espacios)');
  return v;
}
function validarClave(p) {
  if (typeof p !== 'string' || p.length < CLAVE_MIN) throw new Error(`La contraseña debe tener al menos ${CLAVE_MIN} caracteres`);
  if (p === CLAVE_DE_FABRICA) throw new Error('Elegí una contraseña distinta a la de fábrica');
  return p;
}

// Permisos por defecto para empleados nuevos
const PERMISOS_DEFAULT_EMPLEADO = ['dashboard', 'ventas', 'historial', 'caja', 'pedidos'];

/* ── Crear tabla + usuario admin inicial ── */
function initUsersTable() {
  run(`
    CREATE TABLE IF NOT EXISTS users (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      username   TEXT UNIQUE NOT NULL,
      password   TEXT NOT NULL,
      nombre     TEXT NOT NULL DEFAULT '',
      role       TEXT NOT NULL CHECK(role IN ('admin','empleado')) DEFAULT 'empleado',
      activo     INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
    )
  `);

  // Migraciones
  try { run(`ALTER TABLE users ADD COLUMN permisos    TEXT    DEFAULT NULL`); } catch(e) {}
  try { run(`ALTER TABLE users ADD COLUMN sucursal_id INTEGER DEFAULT 1`);   } catch(e) {}
  try { run(`ALTER TABLE users ADD COLUMN pin         TEXT    DEFAULT NULL`); } catch(e) {}
  // Acciones sensibles (anular ventas, ver costos, dar descuentos) — deniegan
  // por defecto, a diferencia de "permisos" que por defecto dan acceso libre.
  try { run(`ALTER TABLE users ADD COLUMN acciones    TEXT    DEFAULT NULL`); } catch(e) {}

  // "Pedidos de reposición" antes lo veía cualquier empleado; ahora tiene permiso propio.
  // Una sola vez: se lo agregamos a los empleados que ya existen, así a nadie le desaparece.
  try {
    const hecho = get(`SELECT value FROM config WHERE key = 'migr_permiso_pedidos'`);
    if (!hecho) {
      all(`SELECT id, permisos FROM users WHERE role = 'empleado' AND permisos IS NOT NULL AND permisos <> ''`).forEach(u => {
        try {
          const lista = JSON.parse(u.permisos);
          if (Array.isArray(lista) && lista.length && !lista.includes('pedidos')) {
            lista.push('pedidos');
            run(`UPDATE users SET permisos = ? WHERE id = ?`, [JSON.stringify(lista), u.id]);
          }
        } catch (_) {}
      });
      run(`INSERT INTO config (key, value) VALUES ('migr_permiso_pedidos', '1') ON CONFLICT(key) DO UPDATE SET value = '1'`);
    }
  } catch (e) { console.warn('[auth] migración permiso pedidos:', e.message); }

  // Insertar admin inicial solo si no existe ningún usuario
  const existe = get('SELECT id FROM users LIMIT 1');
  if (!existe) {
    const hash = bcrypt.hashSync('admin123', SALT_ROUNDS);
    run(
      `INSERT INTO users (username, password, nombre, role) VALUES (?, ?, ?, ?)`,
      ['admin', hash, 'Administrador', 'admin']
    );
    console.log('[Auth] Usuario admin creado — contraseña: admin123');
  }
}

/* ── Parsear permisos JSON → array ── */
function parsePermisos(user) {
  if (user.role === 'admin') return null; // admin ve todo
  try {
    if (!user.permisos) return PERMISOS_DEFAULT_EMPLEADO;
    return JSON.parse(user.permisos);
  } catch(e) {
    return PERMISOS_DEFAULT_EMPLEADO;
  }
}

/* ── Parsear acciones JSON → array — a diferencia de permisos, sin */
/* ninguna cargada significa NINGUNA autorizada (deniega por defecto) ── */
function parseAcciones(user) {
  if (user.role === 'admin') return ACCIONES.slice(); // admin puede todo
  try {
    if (!user.acciones) return [];
    return JSON.parse(user.acciones);
  } catch(e) {
    return [];
  }
}

/* ── Verificar credenciales → devuelve user sin password ── */
function login(username, password) {
  const user = get(
    'SELECT * FROM users WHERE username = ? AND activo = 1',
    [normalizarUsuario(username)]
  );
  if (!user) return null;
  const ok = bcrypt.compareSync(password, user.password);
  if (!ok) return null;
  const { password: _, ...safe } = user;
  safe.permisosArray = parsePermisos(safe);
  safe.accionesArray = parseAcciones(safe);
  return safe;
}

/* ── CRUD usuarios ── */
function listUsers() {
  return all('SELECT id, username, nombre, role, activo, permisos, acciones, sucursal_id, created_at FROM users ORDER BY id');
}

function findById(id) {
  return get('SELECT id, username, nombre, role, activo, permisos, acciones, sucursal_id FROM users WHERE id = ?', [id]);
}

function createUser({ username, password, nombre, role, permisos, acciones, sucursal_id, pin }) {
  username = validarUsuario(username);
  validarClave(password);
  const existing = get('SELECT id FROM users WHERE username = ?', [username]);
  if (existing) throw new Error('El nombre de usuario ya existe');
  const hash = bcrypt.hashSync(password, SALT_ROUNDS);
  const permisosJSON = (role === 'empleado' && Array.isArray(permisos))
    ? JSON.stringify(permisos)
    : null;
  const accionesJSON = (role === 'empleado' && Array.isArray(acciones))
    ? JSON.stringify(acciones)
    : null;
  const sucId = sucursal_id ? Number(sucursal_id) : 1;
  const pinLimpio = normalizarPin(pin);
  const r = run(
    'INSERT INTO users (username, password, nombre, role, permisos, acciones, sucursal_id, pin) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    [username, hash, nombre || username, role === 'admin' ? 'admin' : 'empleado', permisosJSON, accionesJSON, sucId, pinLimpio]
  );
  return findById(r.lastInsertRowid);
}

function updateUser(id, { username, nombre, role, activo, permisos, acciones, sucursal_id, pin }) {
  const actual = get('SELECT id, username, role, activo FROM users WHERE id = ?', [id]);
  if (!actual) throw new Error('Usuario no encontrado');

  // Nunca dejar al negocio sin un administrador activo
  const dejaDeSerAdmin = actual.role === 'admin' && actual.activo &&
    ((role !== undefined && role !== null && role !== 'admin') || (activo !== undefined && activo !== null && !Number(activo)));
  if (dejaDeSerAdmin) {
    const otros = get(`SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND activo = 1 AND id <> ?`, [id]).n;
    if (!otros) throw new Error('Tiene que quedar al menos un administrador activo. Creá otro administrador antes de cambiar este.');
  }

  // Cambio de nombre de usuario
  if (username !== undefined && username !== null && normalizarUsuario(username) !== actual.username) {
    const nuevo = validarUsuario(username);
    const ocupado = get('SELECT id FROM users WHERE username = ? AND id <> ?', [nuevo, id]);
    if (ocupado) throw new Error('Ese nombre de usuario ya lo tiene otra persona');
    run('UPDATE users SET username = ? WHERE id = ?', [nuevo, id]);
  }

  const permisosJSON = (role === 'empleado' && Array.isArray(permisos))
    ? JSON.stringify(permisos)
    : (role === 'admin' ? null : undefined);
  const accionesJSON = (role === 'empleado' && Array.isArray(acciones))
    ? JSON.stringify(acciones)
    : (role === 'admin' ? null : undefined);

  const sucId = sucursal_id !== undefined ? Number(sucursal_id) : null;
  const pinLimpio = pin !== undefined ? normalizarPin(pin) : undefined;
  run(
    `UPDATE users SET
      nombre       = COALESCE(?, nombre),
      role         = COALESCE(?, role),
      activo       = COALESCE(?, activo),
      sucursal_id  = COALESCE(?, sucursal_id),
      permisos = CASE WHEN ? IS NOT NULL THEN ? ELSE permisos END,
      acciones = CASE WHEN ? IS NOT NULL THEN ? ELSE acciones END,
      pin = CASE WHEN ? = 1 THEN ? ELSE pin END
    WHERE id = ?`,
    [
      nombre ?? null,
      role ?? null,
      activo ?? null,
      sucId,
      permisosJSON !== undefined ? permisosJSON : null,
      permisosJSON !== undefined ? permisosJSON : null,
      accionesJSON !== undefined ? accionesJSON : null,
      accionesJSON !== undefined ? accionesJSON : null,
      pinLimpio !== undefined ? 1 : 0,
      pinLimpio !== undefined ? pinLimpio : null,
      id
    ]
  );
  return findById(id);
}

// Deja solo dígitos, entre 4 y 6 números. Si no cumple, no se guarda (null).
function normalizarPin(pin) {
  if (pin === undefined || pin === null || pin === '') return null;
  const limpio = String(pin).replace(/\D/g, '');
  return (limpio.length >= 4 && limpio.length <= 6) ? limpio : null;
}

// ── Empleados activos, para el selector rápido "¿quién está vendiendo?" ──
// No devuelve nada sensible (ni password ni pin), solo lo necesario para
// armar la lista de nombres a elegir.
function listEmpleadosActivos(sucursal_id) {
  const suc = sucursal_id ? Number(sucursal_id) : null;
  const rows = suc
    ? all(`SELECT id, nombre, role, sucursal_id, (pin IS NOT NULL) AS tiene_pin FROM users WHERE activo = 1 AND (sucursal_id = ? OR role = 'admin') ORDER BY role = 'admin', nombre`, [suc])
    : all(`SELECT id, nombre, role, sucursal_id, (pin IS NOT NULL) AS tiene_pin FROM users WHERE activo = 1 ORDER BY role = 'admin', nombre`);
  return rows;
}

// Verifica el PIN de un usuario puntual (para el cambio rápido de vendedor).
// Si el usuario no tiene PIN cargado, no se puede elegir por este medio
// (evita que cualquiera se "convierta" en un usuario sin querer poner PIN).
function verificarPin(userId, pin) {
  const user = get('SELECT id, nombre, role, pin FROM users WHERE id = ? AND activo = 1', [userId]);
  if (!user || !user.pin) return null;
  if (String(pin || '').trim() !== user.pin) return null;
  const { pin: _, ...safe } = user;
  return safe;
}

function changePassword(id, newPassword) {
  const hash = bcrypt.hashSync(newPassword, SALT_ROUNDS);
  run('UPDATE users SET password = ? WHERE id = ?', [hash, id]);
}

// Rol y permisos actuales del usuario, leídos de la base (para que un cambio del
// administrador aplique enseguida, sin que el empleado tenga que volver a entrar).
function permisosActuales(id) {
  const u = get('SELECT id, role, activo, permisos, acciones FROM users WHERE id = ?', [id]);
  if (!u) return null;
  return { role: u.role, activo: u.activo, permisos: u.permisos, acciones: u.acciones,
           permisosArray: parsePermisos(u), accionesArray: parseAcciones(u) };
}

// Cierra las sesiones abiertas de un usuario en todos sus equipos (menos "exceptoSid").
// Se usa al cambiarle la contraseña, desactivarlo o borrarlo.
function cerrarSesionesDe(userId, exceptoSid) {
  try {
    run(`DELETE FROM sessions WHERE json_extract(sess, '$.user.id') = ? AND sid <> ?`, [Number(userId), String(exceptoSid || '')]);
  } catch (e) { console.warn('[auth] cerrarSesionesDe:', e.message); }
}

function claveCorrecta(id, password) {
  const u = get('SELECT password FROM users WHERE id = ?', [id]);
  try { return !!(u && bcrypt.compareSync(String(password || ''), u.password)); } catch (_) { return false; }
}

// Primer ingreso: el administrador de fábrica elige su propio usuario y contraseña
function completarPrimerIngreso(id, { username, nombre, password }) {
  const v = validarUsuario(username);
  if (v === 'admin') throw new Error('Elegí un usuario propio (que no sea "admin")');
  validarClave(password);
  const ocupado = get('SELECT id FROM users WHERE username = ? AND id <> ?', [v, id]);
  if (ocupado) throw new Error('Ese nombre de usuario ya existe');
  const nom = String(nombre || '').trim().slice(0, 80) || v;
  run('UPDATE users SET username = ?, nombre = ?, password = ? WHERE id = ?', [v, nom, bcrypt.hashSync(password, SALT_ROUNDS), id]);
  return findById(id);
}

function deleteUser(id) {
  const admins = all("SELECT id FROM users WHERE role = 'admin' AND activo = 1");
  const target = findById(id);
  if (target?.role === 'admin' && admins.length <= 1) {
    throw new Error('No podés eliminar el único administrador');
  }
  run('DELETE FROM users WHERE id = ?', [id]);
}

module.exports = {
  initUsersTable, login, listUsers, findById,
  createUser, updateUser, changePassword, deleteUser,
  parsePermisos, parseAcciones, SECCIONES, ACCIONES, PERMISOS_DEFAULT_EMPLEADO,
  listEmpleadosActivos, verificarPin,
  validarUsuario, validarClave, normalizarUsuario, permisosActuales, cerrarSesionesDe, claveCorrecta, completarPrimerIngreso,
  CLAVE_MIN, CLAVE_DE_FABRICA,
};