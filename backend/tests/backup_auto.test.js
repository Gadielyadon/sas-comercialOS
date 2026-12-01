// Pruebas de las copias automáticas (cada 15 días, guardadas en el servidor).
const test   = require('node:test');
const assert = require('node:assert/strict');
const fs   = require('fs');
const os   = require('os');
const path = require('path');

// ── Proceso de pruebas "unitarias": base y carpetas propias (no tocan nada real) ──
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'axbk-'));
const mk = n => { const d = path.join(tmp, n); fs.mkdirSync(d, { recursive: true }); return d; };
const U = { data: mk('u-data'), bk: mk('u-bk'), db: path.join(tmp, 'u.sqlite') };
Object.assign(process.env, { AXSOFT_DATA_DIR: U.data, BACKUPS_DIR: U.bk, DB_PATH: U.db, BACKUP_HORA: '0' });
const auto = require('../src/services/backup_auto.service');
const { iniciarServidor } = require('./helpers');

const S = { data: mk('s-data'), bk: mk('s-bk') };
let srv, api;
const haceDias = n => new Date(Date.now() - n * 86400000).toISOString();
const leerEstadoU = () => JSON.parse(fs.readFileSync(path.join(U.data, 'backup-estado.json'), 'utf8'));
const escribirEstadoU = obj => fs.writeFileSync(path.join(U.data, 'backup-estado.json'), JSON.stringify(obj));

test.before(async () => {
  Object.assign(process.env, { AXSOFT_DATA_DIR: S.data, BACKUPS_DIR: S.bk });
  srv = await iniciarServidor(); api = srv.api;
});
test.after(async () => { await srv.cerrar(); fs.rmSync(tmp, { recursive: true, force: true }); });

// ───────────────────────── Nombres y retención ─────────────────────────
test('nombres de copia: se reconocen las automáticas y las previas; las manuales y otros archivos no', () => {
  assert.deepEqual(auto.parsearNombre('auto_2026-10-01_030000.sqlite'), { nombre: 'auto_2026-10-01_030000.sqlite', tipo: 'auto', fecha: '2026-10-01', hora: '030000' });
  assert.equal(auto.parsearNombre('previa_2026-10-01_101010.sqlite').tipo, 'previa');
  assert.equal(auto.parsearNombre('manual_2026-10-01_101010.sqlite'), null);
  assert.equal(auto.parsearNombre('database.sqlite'), null);
  assert.equal(auto.parsearNombre('auto_2026-10-01_030000.axbk'), null);
});

test('retención local: quedan las últimas 7 automáticas (una por día) y las últimas 5 previas; las manuales no se tocan', async () => {
  const nombre = (tipo, n) => `${tipo}_${new Date(Date.UTC(2026, 0, 1) + n * 86400000).toISOString().slice(0, 10)}_030000.sqlite`;
  for (let n = 0; n < 12; n++) fs.writeFileSync(path.join(U.bk, nombre('auto', n)), 'x');
  for (let n = 0; n < 8; n++)  fs.writeFileSync(path.join(U.bk, nombre('previa', n)), 'x');
  fs.writeFileSync(path.join(U.bk, 'manual_2026-01-01_000000.sqlite'), 'x');
  const r = await auto.ejecutarAutomatico({ origen: 'manual' });
  assert.equal(r.ok, true, JSON.stringify(r));
  const archivos = fs.readdirSync(U.bk);
  assert.equal(archivos.filter(f => /^auto_.*\.sqlite$/.test(f)).length, 7, 'quedan 7 automáticas');
  assert.ok(archivos.includes(r.archivo), 'la recién creada queda');
  assert.equal(archivos.filter(f => /^previa_/.test(f)).length, 5, 'quedan 5 previas');
  assert.ok(archivos.includes('manual_2026-01-01_000000.sqlite'), 'la manual no se toca');
  for (const f of archivos) if (f !== 'manual_2026-01-01_000000.sqlite') fs.unlinkSync(path.join(U.bk, f));
  fs.rmSync(path.join(U.data, 'backup-estado.json'), { force: true });
});

// ───────────────────────── Planificador ─────────────────────────
test('el planificador hace UNA copia y no repite hasta que pasen los 15 días si ya salió bien', async () => {
  await auto.tick();
  const e1 = auto.estado().ultimoAuto;
  assert.ok(e1 && e1.ok && e1.localOk, JSON.stringify(e1));
  assert.equal(e1.integridad, 'ok');
  assert.ok(fs.readdirSync(U.bk).some(f => /^auto_\d{4}-\d{2}-\d{2}_\d{6}\.sqlite$/.test(f)));
  await auto.tick();
  assert.equal(auto.estado().ultimoAuto.at, e1.at, 'no debe correr dos veces antes de que pasen los 15 días');
});

test('el planificador espera 15 días: a los 14 no copia, a los 15 sí', async () => {
  const previo = leerEstadoU();
  const at14 = haceDias(14);
  escribirEstadoU({ ...previo, ultimoExitoLocal: at14, ultimoAuto: { ...previo.ultimoAuto, ok: true, at: at14 } });
  await auto.tick();
  assert.equal(leerEstadoU().ultimoAuto.at, at14, 'a los 14 días no corre');

  const at15 = haceDias(15);
  escribirEstadoU({ ...previo, ultimoExitoLocal: at15, ultimoAuto: { ...previo.ultimoAuto, ok: true, at: at15 } });
  await auto.tick();
  const e = leerEstadoU();
  assert.notEqual(e.ultimoAuto.at, at15, 'a los 15 días corre');
  assert.ok(Date.now() - Date.parse(e.ultimoExitoLocal) < 60 * 1000, 'queda registrada la copia nueva');
});

test('si una copia falla se reintenta cada hora (no se espera otros 15 días)', async () => {
  const previo = leerEstadoU();
  const reciente = new Date(Date.now() - 10 * 60 * 1000).toISOString();
  escribirEstadoU({ ...previo, ultimoExitoLocal: haceDias(20), ultimoAuto: { ok: false, at: reciente, error: 'x' } });
  await auto.tick();
  assert.equal(leerEstadoU().ultimoAuto.at, reciente, 'hace 10 minutos falló: todavía espera');

  const vieja = new Date(Date.now() - 2 * 3600 * 1000).toISOString();
  escribirEstadoU({ ...previo, ultimoExitoLocal: haceDias(20), ultimoAuto: { ok: false, at: vieja, error: 'x' } });
  await auto.tick();
  assert.equal(leerEstadoU().ultimoAuto.ok, true, 'hace 2 horas falló: reintenta y sale bien');
});

test('el aviso de "sin copia reciente" salta recién pasados los 15 días', () => {
  const previo = leerEstadoU();
  escribirEstadoU({ ...previo, ultimoExitoLocal: haceDias(10) });
  assert.equal(auto.alerta(), null);
  escribirEstadoU({ ...previo, ultimoExitoLocal: haceDias(20) });
  assert.equal(auto.alerta().nivel, 'error');
  assert.match(auto.alerta().detalle, /15 días/);
});

// ───────────────────────── Servidor real ─────────────────────────
test('la copia automática se hace en el servidor, verificada, y el estado muestra el intervalo de 15 días', async () => {
  const est = await (await api.get('/api/backups/estado')).json();
  assert.equal(est.cadaDias, 15);
  assert.equal(est.drive, undefined, 'ya no hay nada de Drive en el estado');
  const r = await api.post('/api/backups/auto/ejecutar', {});
  assert.equal(r.status, 200);
  assert.equal(r.data.ok, true);
  assert.equal(r.data.integridad, 'ok');
  assert.ok(fs.existsSync(path.join(S.bk, r.data.archivo)));
  const est2 = await (await api.get('/api/backups/estado')).json();
  assert.match(est2.proxima, /^\d{2}\/\d{2}\/\d{4} \d{2}:00$/, 'la próxima copia se muestra con fecha');
});

test('ya no existen las rutas de conexión con Google Drive', async () => {
  assert.equal((await api.get('/api/backups/drive/sondear')).status, 404);
  assert.equal((await api.post('/api/backups/drive/conectar', {})).status, 404);
  assert.equal((await api.post('/api/backups/drive/desconectar', {})).status, 404);
});

test('copia "previa" antes de una operación riesgosa: se hace y no se repite en 10 minutos', async () => {
  const r1 = await api.post('/api/backups/pre-cambio', { motivo: 'iva-masivo' });
  assert.equal(r1.data.ok, true);
  assert.equal(r1.data.omitida, false);
  assert.ok(fs.readdirSync(S.bk).some(f => f.startsWith('previa_')));
  const r2 = await api.post('/api/backups/pre-cambio', { motivo: 'iva-masivo' });
  assert.equal(r2.data.omitida, true);
});

test('un usuario que NO es admin: puede disparar la copia previa pero no ver ni manejar las copias', async () => {
  const u = await api.post('/api/users', { username: 'luis', password: 'clave-luis-1', nombre: 'Luis', role: 'empleado' });
  assert.equal(u.status, 201);
  const lr = await fetch(api.base + '/login', { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'username=luis&password=clave-luis-1' });
  const cookie = lr.headers.get('set-cookie').split(';')[0];
  const conCookie = (url, m = 'GET') => fetch(api.base + url, { method: m, headers: { Cookie: cookie, 'Content-Type': 'application/json' }, body: m === 'POST' ? '{}' : undefined, redirect: 'manual' });
  assert.equal((await conCookie('/api/backups/pre-cambio', 'POST')).status, 200);
  for (const [url, m] of [['/api/backups/estado', 'GET'], ['/api/backups/auto/ejecutar', 'POST'], ['/api/backups', 'GET']]) {
    const r = await conCookie(url, m);
    assert.ok(r.status === 403 || r.status === 302 || r.status === 401, `${m} ${url} → ${r.status}`);
  }
});

test('si pasan más de 15 días sin copia: se avisa a los admin en la campana (y a los demás no)', async () => {
  const f = path.join(S.data, 'backup-estado.json');
  const previo = JSON.parse(fs.readFileSync(f, 'utf8'));
  fs.writeFileSync(f, JSON.stringify({ ...previo, ultimoExitoLocal: haceDias(30) }));
  const est = await (await api.get('/api/backups/estado')).json();
  assert.equal(est.alerta.nivel, 'error');

  const admin = await (await api.get('/api/notificaciones')).json();
  assert.ok(admin.notifs.some(n => n.tipo === 'backup'), 'el admin ve el aviso en la campana');
  const lr = await fetch(api.base + '/login', { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'username=luis&password=clave-luis-1' });
  const cookie = lr.headers.get('set-cookie').split(';')[0];
  const luis = await (await fetch(api.base + '/api/notificaciones', { headers: { Cookie: cookie } })).json();
  assert.ok(!luis.notifs.some(n => n.tipo === 'backup'), 'un empleado NO ve avisos de copias');

  fs.writeFileSync(f, JSON.stringify(previo));   // se deja el estado como estaba
});

test('la copia manual de siempre sigue funcionando y las copias aparecen en la lista con su nombre', async () => {
  const m = await api.post('/api/backups', {});
  assert.equal(m.status, 200);
  assert.match(m.data.filename, /^manual_/);
  const lista = await (await api.get('/api/backups')).json();
  assert.ok(lista.some(b => b.filename.startsWith('manual_')));
  assert.ok(lista.some(b => b.filename.startsWith('auto_')));
});

test('dos copias pedidas en el mismo segundo (doble clic) NO fallan: cada una queda con su nombre', async () => {
  const [a, b, c] = await Promise.all([api.post('/api/backups', {}), api.post('/api/backups', {}), api.post('/api/backups', {})]);
  for (const r of [a, b, c]) assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(new Set([a, b, c].map(r => r.data.filename)).size, 3, 'los tres nombres son distintos');
  for (const r of [a, b, c]) assert.ok(fs.existsSync(path.join(S.bk, r.data.filename)));
});

test('los nombres de copia siempre son posteriores a los anteriores (la limpieza nunca borra la nueva)', async () => {
  // Varias copias seguidas, algunas "empujadas" al segundo siguiente: el orden por nombre debe ser el de creación
  const nombres = [];
  for (let i = 0; i < 6; i++) nombres.push((await api.post('/api/backups', {})).data.filename);
  assert.deepEqual([...nombres].sort(), nombres, 'orden creciente por nombre');
  // Una copia automática justo después sigue existiendo aunque haya copias "adelantadas" en la carpeta
  const r = await api.post('/api/backups/auto/ejecutar', {});
  assert.equal(r.data.localOk, true);
  assert.ok(fs.existsSync(path.join(S.bk, r.data.archivo)), 'la copia recién creada NO se borra');
});
