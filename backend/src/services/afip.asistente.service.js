// src/services/afip.asistente.service.js
// Asistente "Conectar con ARCA": genera la clave y la solicitud (CSR) dentro del
// sistema, valida el certificado, lista los puntos de venta y prueba la conexión.
// Reutiliza el servicio AFIP existente (token, cliente SOAP) sin modificar la
// emisión de facturas.

const fs = require('fs');
const path = require('path');
const forge = require('node-forge');
const configService = require('./config.service');
const afipSvc = require('./afip.service');

const CERTS_DIR = () => path.resolve(process.cwd(), 'certs');

function soloDigitos(v) {
  return String(v || '').replace(/\D/g, '');
}

function envDe(cfg) {
  return cfg.afip_env === 'produccion' ? 'produccion' : 'homologacion';
}

// Nombres de archivo por ambiente (coinciden con los que usa leerConfig por defecto)
function archivosEnv(env) {
  const sufijo = env === 'produccion' ? 'prod' : 'homo';
  return {
    cert: `certs/cert-${sufijo}.crt`,
    key: `certs/private-${sufijo}.key`,
  };
}

function rutasActuales(cfg) {
  const env = envDe(cfg);
  const def = archivosEnv(env);
  return {
    env,
    certRel: cfg.afip_cert_path || def.cert,
    keyRel: cfg.afip_key_path || def.key,
    certAbs: path.resolve(process.cwd(), cfg.afip_cert_path || def.cert),
    keyAbs: path.resolve(process.cwd(), cfg.afip_key_path || def.key),
  };
}

function leerSiExiste(p) {
  try {
    return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '';
  } catch (_) {
    return '';
  }
}

function primerCertificado(pem) {
  const m = String(pem || '').match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/);
  return m ? m[0] : null;
}

function infoCertificado(pem) {
  const bloque = primerCertificado(pem);
  if (!bloque) return null;
  try {
    const cert = forge.pki.certificateFromPem(bloque);
    const vence = cert.validity.notAfter;
    const dias = Math.floor((vence.getTime() - Date.now()) / 86400000);
    const serial = cert.subject.attributes.find((a) => a.type === '2.5.4.5' || a.shortName === 'SN');
    return {
      cert,
      vence,
      diasRestantes: dias,
      vencido: dias < 0,
      cn: cert.subject.getField('CN')?.value || '',
      cuitCertificado: soloDigitos(serial?.value || ''),
    };
  } catch (_) {
    return null;
  }
}

function claveCoincideConCert(keyPem, certInfo) {
  try {
    const priv = forge.pki.privateKeyFromPem(keyPem);
    return priv.n.toString(16) === certInfo.cert.publicKey.n.toString(16);
  } catch (_) {
    return false;
  }
}

// ───────────────────────────────────────────────────────────
// Estado general (lo que muestra el asistente)
// ───────────────────────────────────────────────────────────
function estado() {
  const cfg = configService.getAll();
  const r = rutasActuales(cfg);
  const cuit = soloDigitos(cfg.afip_cuit || cfg.empresa_cuit);
  const condIva = String(cfg.empresa_cond_iva || '').trim();

  const keyPem = leerSiExiste(r.keyAbs);
  const certPem = leerSiExiste(r.certAbs);
  const ci = certPem ? infoCertificado(certPem) : null;

  const tieneClave = !!keyPem;
  const certOk = !!(ci && !ci.vencido && tieneClave && claveCoincideConCert(keyPem, ci));
  const pvConfirmado = String(cfg.afip_pv_confirmado || '') === `${r.env}:${cfg.afip_punto_venta || ''}`;
  const habilitada = String(cfg.facturacion_habilitada || '0') === '1';

  const datosOk = cuit.length === 11 && !!condIva;
  let pasoActual = 1;
  if (datosOk) pasoActual = 2;
  if (datosOk && tieneClave) pasoActual = 3;
  if (datosOk && tieneClave && certOk) pasoActual = 4;
  if (datosOk && tieneClave && certOk && pvConfirmado) pasoActual = 5;

  const avisos = [];
  if (ci && ci.vencido) avisos.push('El certificado está vencido. Generá uno nuevo desde el paso 2.');
  if (ci && !ci.vencido && ci.diasRestantes <= 30) {
    avisos.push(`El certificado vence en ${ci.diasRestantes} días. Conviene renovarlo pronto.`);
  }
  if (ci && ci.cuitCertificado && cuit && ci.cuitCertificado !== cuit) {
    avisos.push('El CUIT del certificado no coincide con el CUIT cargado en Datos de la empresa.');
  }

  return {
    ambiente: r.env,
    cuit,
    condicionIva: condIva,
    datosOk,
    tieneClave,
    certificado: ci
      ? {
          vence: ci.vence.toISOString().slice(0, 10),
          diasRestantes: ci.diasRestantes,
          vencido: ci.vencido,
          coincideConClave: tieneClave ? claveCoincideConCert(keyPem, ci) : false,
        }
      : null,
    certOk,
    puntoVenta: parseInt(cfg.afip_punto_venta, 10) || null,
    pvConfirmado,
    habilitada,
    pasoActual,
    listo: datosOk && tieneClave && certOk && pvConfirmado,
    avisos,
    // Valores para los campos del formulario viejo de Ajustes (así no se pisan al guardar)
    config: {
      afip_env: r.env,
      afip_cert_path: r.certRel,
      afip_key_path: r.keyRel,
      afip_punto_venta: String(parseInt(cfg.afip_punto_venta, 10) || 1),
    },
  };
}

// ───────────────────────────────────────────────────────────
// Ambiente: homologación (pruebas) o producción (real)
// ───────────────────────────────────────────────────────────
function cambiarAmbiente(env) {
  const nuevo = env === 'produccion' ? 'produccion' : 'homologacion';
  const f = archivosEnv(nuevo);
  configService.setMany({
    afip_env: nuevo,
    afip_cert_path: f.cert,
    afip_key_path: f.key,
    afip_pv_confirmado: '',
  });
  return estado();
}

// ───────────────────────────────────────────────────────────
// Solicitud de certificado (CSR). La clave privada queda en el servidor.
// ───────────────────────────────────────────────────────────
function generarCsr({ regenerar = false } = {}) {
  const cfg = configService.getAll();
  const cuit = soloDigitos(cfg.afip_cuit || cfg.empresa_cuit);
  if (cuit.length !== 11) {
    throw new Error('Primero cargá el CUIT (11 dígitos) en Ajustes → Datos de la empresa.');
  }

  const r = rutasActuales(cfg);
  fs.mkdirSync(CERTS_DIR(), { recursive: true });

  let priv;
  const keyExistente = leerSiExiste(r.keyAbs);
  if (keyExistente && !regenerar) {
    // Se reutiliza la clave: así la solicitud se puede volver a descargar
    // sin invalidar un certificado ya emitido.
    priv = forge.pki.privateKeyFromPem(keyExistente);
  } else {
    priv = forge.pki.rsa.generateKeyPair({ bits: 2048 }).privateKey;
    fs.writeFileSync(r.keyAbs, forge.pki.privateKeyToPem(priv), 'utf8');
    try { fs.chmodSync(r.keyAbs, 0o600); } catch (_) {}
    // Si se generó una clave nueva, el certificado anterior ya no sirve
    try { if (fs.existsSync(r.certAbs)) fs.unlinkSync(r.certAbs); } catch (_) {}
    configService.setMany({ afip_pv_confirmado: '' });
  }

  const pub = forge.pki.setRsaPublicKey(priv.n, priv.e);

  // ARCA exige ASCII simple y sin comas en la organización
  const org = String(cfg.empresa_nombre || 'AXSoft')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9 .\-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60) || 'AXSoft';
  const alias = `axsoft-${r.env === 'produccion' ? 'prod' : 'homo'}`;

  const csr = forge.pki.createCertificationRequest();
  csr.publicKey = pub;
  csr.setSubject([
    { name: 'countryName', value: 'AR' },
    { name: 'organizationName', value: org },
    { name: 'commonName', value: alias },
    { type: '2.5.4.5', value: `CUIT ${cuit}` }, // serialNumber
  ]);
  csr.sign(priv, forge.md.sha256.create());

  return {
    csr: forge.pki.certificationRequestToPem(csr),
    nombreArchivo: `${alias}.csr`,
    alias,
    clavePreexistente: !!keyExistente && !regenerar,
  };
}

// ───────────────────────────────────────────────────────────
// Certificado emitido por ARCA (.crt)
// ───────────────────────────────────────────────────────────
function guardarCertificado(certTxt) {
  const txt = String(certTxt || '').trim();
  const bloque = primerCertificado(txt);
  if (!bloque) {
    throw new Error('El archivo no parece un certificado (.crt). Tiene que ser el que descargaste de ARCA.');
  }

  const cfg = configService.getAll();
  const r = rutasActuales(cfg);
  const keyPem = leerSiExiste(r.keyAbs);
  if (!keyPem) {
    throw new Error('Todavía no se generó la solicitud. Hacé primero el paso 2.');
  }

  const ci = infoCertificado(bloque);
  if (!ci) throw new Error('No se pudo leer el certificado. Revisá que sea el archivo correcto.');
  if (ci.vencido) throw new Error('Ese certificado está vencido. Pedí uno nuevo en ARCA.');
  if (!claveCoincideConCert(keyPem, ci)) {
    throw new Error(
      'Este certificado no corresponde a la solicitud generada acá. ' +
      'Tiene que ser el que ARCA emitió a partir del archivo .csr que descargaste de este sistema.'
    );
  }

  fs.mkdirSync(CERTS_DIR(), { recursive: true });
  fs.writeFileSync(r.certAbs, txt + '\n', 'utf8');
  configService.setMany({ afip_pv_confirmado: '' });
  return estado();
}

// ───────────────────────────────────────────────────────────
// Errores de ARCA en lenguaje simple
// ───────────────────────────────────────────────────────────
function traducirError(msg) {
  const m = String(msg || '');
  const l = m.toLowerCase();

  if (l.includes('no autorizado a acceder al servicio') || l.includes('coe.notauthorized') || l.includes('notauthorized')) {
    return 'ARCA no tiene autorizado este certificado para Facturación Electrónica. ' +
      'En ARCA, entrá a "Administrador de Relaciones de Clave Fiscal" y agregá la relación al servicio ' +
      '"Facturación Electrónica" (WSFE) eligiendo el alias de este certificado.';
  }
  if (l.includes('cms.cert.untrusted') || l.includes('no emitido por una ac de confianza')) {
    return 'ARCA no reconoce este certificado para este ambiente. Revisá que el ambiente elegido ' +
      '(pruebas o producción) sea el mismo en el que sacaste el certificado.';
  }
  if (l.includes('cms.cert.expired') || l.includes('certificado expirado')) {
    return 'El certificado está vencido. Generá una solicitud nueva y pedí otro certificado en ARCA.';
  }
  if (l.includes('alreadyauthenticated') || l.includes('ya posee un ta valido') || l.includes('ya posee un ta válido')) {
    return 'ARCA indica que ya hay una sesión activa para este certificado. Esperá unos minutos y volvé a probar.';
  }
  if (l.includes('enotfound') || l.includes('etimedout') || l.includes('econnreset') || l.includes('timeout') || l.includes('econnrefused')) {
    return 'No se pudo conectar con ARCA. Revisá la conexión a internet del servidor y reintentá. ' +
      'A veces los servidores de ARCA tardan o están caídos.';
  }
  if (l.includes('certificado no encontrado') || l.includes('clave privada no encontrada')) {
    return 'Falta el certificado o la clave. Completá los pasos 2 y 3 del asistente de conexión.';
  }
  return m;
}

// ───────────────────────────────────────────────────────────
// Puntos de venta habilitados para Web Services
// ───────────────────────────────────────────────────────────
async function authWsfe() {
  const cfg = configService.getAll();
  const r = rutasActuales(cfg);
  const cuit = soloDigitos(cfg.afip_cuit || cfg.empresa_cuit);
  if (cuit.length !== 11) throw new Error('CUIT no configurado en Ajustes → Datos de la empresa');
  if (!fs.existsSync(r.certAbs)) throw new Error('Certificado no encontrado');
  if (!fs.existsSync(r.keyAbs)) throw new Error('Clave privada no encontrada');

  const produccion = r.env === 'produccion';
  const { obtenerToken, nuevoClienteAfip, afipCall, URLS } = afipSvc._internos;
  const { token, sign } = await obtenerToken(r.certAbs, r.keyAbs, produccion);
  const Auth = { Token: token, Sign: sign, Cuit: parseInt(cuit, 10) };
  const { client, agent } = await nuevoClienteAfip(produccion ? URLS.prod.wsfe : URLS.homo.wsfe);
  return { Auth, client, agent, afipCall, produccion };
}

async function puntosDeVenta() {
  try {
    const { Auth, client, agent, afipCall } = await authWsfe();
    const [res] = await afipCall(() => client.FEParamGetPtosVentaAsync({ Auth }, { httpsAgent: agent }));
    const lista = afipSvc._internos.normalizeArray(res?.FEParamGetPtosVentaResult?.ResultGet);
    const puntos = lista
      .filter((p) => String(p?.Bloqueado || 'N').toUpperCase() !== 'S')
      .filter((p) => {
        const baja = String(p?.FchBaja || '').trim().toUpperCase();
        return !baja || baja === 'NULL';
      })
      .map((p) => ({ numero: Number(p.PtoVta), tipoEmision: String(p.EmisionTipo || '') }))
      .sort((a, b) => a.numero - b.numero);
    return { ok: true, puntos };
  } catch (e) {
    return { ok: false, error: traducirError(e.message), puntos: [] };
  }
}

function confirmarPuntoVenta(pv) {
  const n = parseInt(pv, 10);
  if (!n || n < 1 || n > 99999) throw new Error('Número de punto de venta inválido');
  const env = envDe(configService.getAll());
  configService.setMany({ afip_punto_venta: n, afip_pv_confirmado: `${env}:${n}` });
  return estado();
}

// ───────────────────────────────────────────────────────────
// Prueba real: pide el token (valida certificado + autorización) y consulta
// los puntos de venta. Más completa que el FEDummy del botón anterior.
// ───────────────────────────────────────────────────────────
async function probar() {
  const r = await puntosDeVenta();
  if (!r.ok) return { ok: false, error: r.error };

  const cfg = configService.getAll();
  const pv = parseInt(cfg.afip_punto_venta, 10) || 0;
  const env = envDe(cfg);
  const existe = r.puntos.some((p) => p.numero === pv);

  if (!existe && env === 'produccion') {
    return {
      ok: false,
      error: `El punto de venta ${pv} no figura habilitado para Web Services en ARCA. ` +
        'Creá uno en "Administración de puntos de venta y domicilios" con el sistema "Factura Electrónica - Web Services".',
    };
  }
  let padron = null;
  try {
    padron = await require('./afip.padron.service').estadoServicios();
  } catch (_) { /* el padrón es opcional */ }

  return { ok: true, ambiente: env, puntoVenta: pv, puntosEncontrados: r.puntos.length, padron };
}

function activar() {
  const e = estado();
  if (!e.listo) throw new Error('Todavía faltan pasos por completar.');
  configService.setMany({ facturacion_habilitada: '1' });
  return estado();
}

module.exports = {
  estado,
  cambiarAmbiente,
  generarCsr,
  guardarCertificado,
  puntosDeVenta,
  confirmarPuntoVenta,
  probar,
  activar,
  traducirError,
  rutasActuales,
};
