// src/services/afip.service.js
// Integración con ARCA (ex AFIP) — Factura Electrónica
// Compatible con Windows — usa: soap + node-forge
// Requiere: npm install soap node-forge pdfkit qrcode

const path = require('path');
const fs = require('fs');
const https = require('https');
const forge = require('node-forge');
const soap = require('soap');
const { get, all, run } = require('../db');
const configService = require('./config.service');

const URLS = {
  homo: {
    wsaa: 'https://wsaahomo.afip.gov.ar/ws/services/LoginCms?wsdl',
    wsfe: 'https://wswhomo.afip.gov.ar/wsfev1/service.asmx?WSDL',
  },
  prod: {
    wsaa: 'https://wsaa.afip.gov.ar/ws/services/LoginCms?wsdl',
    wsfe: 'https://servicios1.afip.gov.ar/wsfev1/service.asmx?WSDL',
  },
};

const TIPO_CBTE = {
  A: 1,
  B: 6,
  C: 11,
};

// Nota de Crédito asociada — mismo tipo A/B/C, pero código distinto para AFIP
const TIPO_CBTE_NC = {
  A: 3,
  B: 8,
  C: 13,
};

const DOC_TIPO = {
  CUIT: 80,
  DNI: 96,
  CF: 99,
};

const ALICUOTA_IVA = {
  0: 3,
  2.5: 9,
  5: 8,
  10.5: 4,
  21: 5,
  27: 6,
};

const COND_IVA_RECEPTOR = {
  'iva responsable inscripto': 1,
  'responsable inscripto': 1,
  'iva sujeto exento': 4,
  exento: 4,
  'consumidor final': 5,
  'responsable monotributo': 6,
  monotributo: 6,
  monotributista: 6,
  'monotributo social': 13,
  'iva no alcanzado': 15,
};

let _tokenCache = Object.create(null);

function initAfipSchema() {
  run(`
    CREATE TABLE IF NOT EXISTS config (
      key   TEXT PRIMARY KEY,
      value TEXT
    )
  `);

  run(`
    CREATE TABLE IF NOT EXISTS facturas (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      sale_id         INTEGER NOT NULL,
      tipo_cbte       INTEGER NOT NULL,
      punto_venta     INTEGER NOT NULL,
      nro_cbte        INTEGER NOT NULL,
      cae             TEXT    NOT NULL,
      cae_vto         TEXT    NOT NULL,
      importe_total   REAL    NOT NULL,
      importe_neto    REAL    NOT NULL,
      importe_iva     REAL    NOT NULL,
      cliente_cuit    TEXT,
      cliente_nombre  TEXT,
      created_at      TEXT    NOT NULL DEFAULT (datetime('now','localtime')),
      FOREIGN KEY (sale_id) REFERENCES sales(id)
    )
  `);

  // Migración: si la tabla 'facturas' ya existía con un esquema viejo
  // (de versiones anteriores del sistema), agregar las columnas que
  // falten — evita errores de "no such column" en cualquier cliente
  // que todavía no tenga el esquema actualizado.
  try {
    const cols = all(`PRAGMA table_info(facturas)`).map(c => c.name);
    const faltantes = {
      cliente_cuit:    `ALTER TABLE facturas ADD COLUMN cliente_cuit TEXT`,
      cliente_nombre:  `ALTER TABLE facturas ADD COLUMN cliente_nombre TEXT`,
      importe_total:   `ALTER TABLE facturas ADD COLUMN importe_total REAL NOT NULL DEFAULT 0`,
      importe_neto:    `ALTER TABLE facturas ADD COLUMN importe_neto REAL NOT NULL DEFAULT 0`,
      importe_iva:     `ALTER TABLE facturas ADD COLUMN importe_iva REAL NOT NULL DEFAULT 0`,
      concepto:        `ALTER TABLE facturas ADD COLUMN concepto INTEGER NOT NULL DEFAULT 1`,
      fch_serv_desde:  `ALTER TABLE facturas ADD COLUMN fch_serv_desde TEXT`,
      fch_serv_hasta:  `ALTER TABLE facturas ADD COLUMN fch_serv_hasta TEXT`,
      fch_vto_pago:    `ALTER TABLE facturas ADD COLUMN fch_vto_pago TEXT`,
    };
    for (const [col, sql] of Object.entries(faltantes)) {
      if (!cols.includes(col)) run(sql);
    }
  } catch(e) { console.warn('[afip.service] Migración facturas:', e.message); }

  const defaults = [
    ['facturacion_habilitada', '0'],
    ['afip_cuit', ''],
    ['afip_punto_venta', '1'],
    ['afip_cert_path', 'certs/cert.crt'],
    ['afip_key_path', 'certs/private.key'],
    ['afip_env', 'homologacion'],
    ['empresa_cond_iva', 'Responsable Inscripto'],
    // Válvula de escape: si algún entorno no valida la cadena TLS de AFIP,
    // poner en '1' para bajar la validación SOLO en las llamadas a AFIP.
    ['afip_tls_inseguro', '0'],
  ];

  for (const [k, v] of defaults) {
    try {
      run(`INSERT OR IGNORE INTO config (key, value) VALUES (?, ?)`, [k, v]);
    } catch (_) {}
  }

  // Cache persistente del Ticket de Acceso (TA) de WSAA, para que sobreviva
  // reinicios/deploys y no choque con el "TA ya válido" de AFIP (dura ~12h).
  run(`
    CREATE TABLE IF NOT EXISTS afip_tokens (
      cache_key  TEXT PRIMARY KEY,
      token      TEXT NOT NULL,
      sign       TEXT NOT NULL,
      expira     TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
    )
  `);

  // Notas de Crédito — una por venta facturada que se anula. Referencian el
  // comprobante original vía factura_id (CbtesAsoc ante AFIP).
  run(`
    CREATE TABLE IF NOT EXISTS notas_credito (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      sale_id         INTEGER NOT NULL,
      factura_id      INTEGER NOT NULL,
      tipo_cbte       INTEGER NOT NULL,
      punto_venta     INTEGER NOT NULL,
      nro_cbte        INTEGER NOT NULL,
      cae             TEXT    NOT NULL,
      cae_vto         TEXT    NOT NULL,
      importe_total   REAL    NOT NULL,
      importe_neto    REAL    NOT NULL,
      importe_iva     REAL    NOT NULL,
      motivo          TEXT,
      created_at      TEXT    NOT NULL DEFAULT (datetime('now','localtime')),
      FOREIGN KEY (sale_id)    REFERENCES sales(id),
      FOREIGN KEY (factura_id) REFERENCES facturas(id)
    )
  `);
}

function normalizeArray(value) {
  if (Array.isArray(value)) return value;
  if (value === null || value === undefined) return [];
  return [value];
}

function round2(n) {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}

function yyyymmddLocal(date = new Date()) {
  const yyyy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  return `${yyyy}${mm}${dd}`;
}

// Acepta 'YYYY-MM-DD' (formato que manda un <input type="date">) o ya en
// 'YYYYMMDD', y siempre devuelve 'YYYYMMDD' (el formato que pide AFIP).
// Devuelve '' si la fecha no es válida.
function normalizarFechaAfip(fecha) {
  if (!fecha) return '';
  const digits = String(fecha).replace(/\D/g, '');
  return digits.length === 8 ? digits : '';
}

function fmtAfipDateTime(d) {
  const pad = (n, l = 2) => String(n).padStart(l, '0');

  const yyyy = d.getFullYear();
  const mm = pad(d.getMonth() + 1);
  const dd = pad(d.getDate());
  const hh = pad(d.getHours());
  const mi = pad(d.getMinutes());
  const ss = pad(d.getSeconds());

  const offsetMin = -d.getTimezoneOffset();
  const sign = offsetMin >= 0 ? '+' : '-';
  const abs = Math.abs(offsetMin);
  const offH = pad(Math.floor(abs / 60));
  const offM = pad(abs % 60);

  return `${yyyy}-${mm}-${dd}T${hh}:${mi}:${ss}${sign}${offH}:${offM}`;
}

function xmlTagValue(xml, tagName) {
  const re = new RegExp(`<${tagName}>([\\s\\S]*?)<\\/${tagName}>`);
  const match = String(xml || '').match(re);
  return match ? match[1].trim() : '';
}

// Timeout para calls AFIP — evita que bloquee si no hay internet
const AFIP_TIMEOUT_MS = 15000; // 15 segundos

function withAfipTimeout(promise, ms = AFIP_TIMEOUT_MS) {
  return Promise.race([
    promise,
    new Promise((_, reject) =>
      setTimeout(() => reject(new Error('AFIP no responde — verificá tu conexión a internet (timeout 15s)')), ms)
    ),
  ]);
}

// ── TLS: seguro por defecto. Cada llamada a AFIP usa su propio agente HTTPS,
//    sin tocar la configuración TLS del resto del proceso. ────────────────
function afipInseguro() {
  try {
    return String(configService.getAll().afip_tls_inseguro || '0') === '1';
  } catch (_) {
    return false;
  }
}

function afipAgent() {
  // rejectUnauthorized = true (validación normal) salvo que el usuario
  // active explícitamente el modo inseguro en Ajustes.
  return new https.Agent({ rejectUnauthorized: !afipInseguro(), keepAlive: true });
}

// Envuelve una llamada con el timeout de AFIP (sin tocar TLS global).
function afipCall(fn, ms = AFIP_TIMEOUT_MS) {
  return withAfipTimeout(fn(), ms);
}

// Crea el cliente SOAP y devuelve también el agente para reutilizarlo en las
// llamadas. Solo en modo inseguro se baja la validación TLS, y acotada al
// fetch del WSDL (breve), nunca a todo el proceso ni de forma permanente.
async function nuevoClienteAfip(url) {
  const agent = afipAgent();
  const opts = { wsdl_options: { httpsAgent: agent } };

  if (afipInseguro()) {
    const prev = process.env.NODE_TLS_REJECT_UNAUTHORIZED;
    process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
    try {
      const client = await afipCall(() => soap.createClientAsync(url, opts));
      return { client, agent };
    } finally {
      if (prev === undefined) delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
      else process.env.NODE_TLS_REJECT_UNAUTHORIZED = prev;
    }
  }

  const client = await afipCall(() => soap.createClientAsync(url, opts));
  return { client, agent };
}

function columnExists(table, col) {
  try {
    return all(`PRAGMA table_info(${table})`).some((c) => c.name === col);
  } catch (_) {
    return false;
  }
}

function leerConfig() {
  const cfg = configService.getAll();

  // El CUIT es un único dato de la empresa; si por alguna razón afip_cuit
  // quedó vacío (instalaciones viejas), se usa el de "Datos de la empresa".
  const cuit = String(cfg.afip_cuit || cfg.empresa_cuit || '').replace(/\D/g, '');
  const produccion = cfg.afip_env === 'produccion';
  const puntoVenta = parseInt(cfg.afip_punto_venta, 10) || 1;
  const condicionIvaEmisor = String(cfg.empresa_cond_iva || '').trim();

  const certPath = path.resolve(
    process.cwd(),
    cfg.afip_cert_path || (produccion ? 'certs/cert-prod.crt' : 'certs/cert-homo.crt')
  );

  const keyPath = path.resolve(
    process.cwd(),
    cfg.afip_key_path || (produccion ? 'certs/private-prod.key' : 'certs/private-homo.key')
  );

  if (!cuit) throw new Error('CUIT no configurado en Ajustes → AFIP');
  if (!fs.existsSync(certPath)) throw new Error(`Certificado no encontrado: ${certPath}`);
  if (!fs.existsSync(keyPath)) throw new Error(`Clave privada no encontrada: ${keyPath}`);

  return {
    cuit,
    certPath,
    keyPath,
    produccion,
    puntoVenta,
    condicionIvaEmisor,
  };
}

function facturacionHabilitada() {
  const cfg = configService.getAll();
  return String(cfg.facturacion_habilitada || '0') === '1';
}

async function obtenerToken(certPath, keyPath, produccion, servicio = 'wsfe') {
  const cacheKey = `${certPath}|${keyPath}|${produccion ? 'prod' : 'homo'}` + (servicio === 'wsfe' ? '' : `|${servicio}`);
  const margen = new Date(Date.now() + 5 * 60 * 1000); // 5 min de colchón

  // 1) Cache en memoria
  const cached = _tokenCache[cacheKey];
  if (cached && new Date(cached.expira) > margen) {
    return { token: cached.token, sign: cached.sign };
  }

  // 2) Cache persistente (sobrevive reinicios/deploys; evita el "TA ya válido" de AFIP)
  try {
    const row = get(`SELECT token, sign, expira FROM afip_tokens WHERE cache_key = ?`, [cacheKey]);
    if (row && new Date(row.expira) > margen) {
      _tokenCache[cacheKey] = { token: row.token, sign: row.sign, expira: row.expira };
      return { token: row.token, sign: row.sign };
    }
  } catch (_) {}

  const certPem = fs.readFileSync(certPath, 'utf8');
  const keyPem = fs.readFileSync(keyPath, 'utf8');

  const firstCertMatch = certPem.match(
    /-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/
  );
  if (!firstCertMatch) {
    throw new Error('No se encontró un certificado PEM válido en el archivo .crt');
  }

  const now = new Date();
  const generationTime = fmtAfipDateTime(new Date(now.getTime() - 5 * 60 * 1000));
  const expirationTime = fmtAfipDateTime(new Date(now.getTime() + 12 * 60 * 60 * 1000));

  const tra = `<?xml version="1.0" encoding="UTF-8"?>
<loginTicketRequest version="1.0">
  <header>
    <uniqueId>${Math.floor(Date.now() / 1000)}</uniqueId>
    <generationTime>${generationTime}</generationTime>
    <expirationTime>${expirationTime}</expirationTime>
  </header>
  <service>${servicio}</service>
</loginTicketRequest>`;

  const cert = forge.pki.certificateFromPem(firstCertMatch[0]);
  const privKey = forge.pki.privateKeyFromPem(keyPem);
  const p7 = forge.pkcs7.createSignedData();

  p7.content = forge.util.createBuffer(tra, 'utf8');
  p7.addCertificate(cert);
  p7.addSigner({
    key: privKey,
    certificate: cert,
    digestAlgorithm: forge.pki.oids.sha256,
    authenticatedAttributes: [
      { type: forge.pki.oids.contentType, value: forge.pki.oids.data },
      { type: forge.pki.oids.messageDigest },
      { type: forge.pki.oids.signingTime, value: new Date() },
    ],
  });

  p7.sign();

  const der = forge.asn1.toDer(p7.toAsn1()).getBytes();
  const cmsBase64 = forge.util.encode64(der);
  const wsaaUrl = produccion ? URLS.prod.wsaa : URLS.homo.wsaa;

  const { client, agent } = await nuevoClienteAfip(wsaaUrl);
  const [result] = await afipCall(() => client.loginCmsAsync({ in0: cmsBase64 }, { httpsAgent: agent }));

  const xml = result?.loginCmsReturn || '';
  const token = xmlTagValue(xml, 'token');
  const sign = xmlTagValue(xml, 'sign');
  const expira = xmlTagValue(xml, 'expirationTime') || expirationTime;

  if (!token || !sign) {
    throw new Error('WSAA no devolvió token/sign válidos');
  }

  _tokenCache[cacheKey] = { token, sign, expira };
  // Persistir el TA para reutilizarlo entre reinicios
  try {
    run(
      `INSERT INTO afip_tokens (cache_key, token, sign, expira) VALUES (?,?,?,?)
       ON CONFLICT(cache_key) DO UPDATE SET
         token=excluded.token, sign=excluded.sign, expira=excluded.expira,
         updated_at=datetime('now','localtime')`,
      [cacheKey, token, sign, expira]
    );
  } catch (_) {}

  return { token, sign };
}

function getSaleItemsForAfip(sale_id) {
  const hasSaleItemsIva = columnExists('sale_items', 'iva');
  const hasProductsIva = columnExists('products', 'iva');

  if (hasSaleItemsIva && hasProductsIva) {
    return all(
      `
      SELECT si.*, COALESCE(si.iva, p.iva, 0) AS product_iva
      FROM sale_items si
      LEFT JOIN products p ON p.sku = si.sku
      WHERE si.sale_id = ?
      `,
      [sale_id]
    );
  }

  if (hasSaleItemsIva) {
    return all(
      `
      SELECT si.*, si.iva AS product_iva
      FROM sale_items si
      WHERE si.sale_id = ?
      `,
      [sale_id]
    );
  }

  if (hasProductsIva) {
    return all(
      `
      SELECT si.*, COALESCE(p.iva, 0) AS product_iva
      FROM sale_items si
      LEFT JOIN products p ON p.sku = si.sku
      WHERE si.sale_id = ?
      `,
      [sale_id]
    );
  }

  return all(`SELECT * FROM sale_items WHERE sale_id = ?`, [sale_id]);
}

function resolveItemSubtotal(item) {
  if (item.subtotal !== undefined && item.subtotal !== null && item.subtotal !== '') {
    return round2(Number(item.subtotal));
  }
  return round2(Number(item.price || 0) * Number(item.qty || 0));
}

function resolveItemIvaPct(item) {
  const raw =
    item.iva !== undefined && item.iva !== null && item.iva !== ''
      ? item.iva
      : item.product_iva;

  if (raw === undefined || raw === null || raw === '') {
    throw new Error(
      `El item ${item.sku || item.name || item.description || 'sin identificar'} no tiene IVA definido`
    );
  }

  const ivaPct = Number(raw);
  if (Number.isNaN(ivaPct)) {
    throw new Error(
      `El IVA del item ${item.sku || item.name || item.description || 'sin identificar'} no es válido`
    );
  }

  return ivaPct;
}

// La factura tiene que ser por lo que se COBRÓ. Los ítems se guardan a precio de lista,
// así que si la venta tuvo descuento general, redondeo o recargo, se reparte esa diferencia
// entre los ítems (proporcional) para que la suma dé exactamente el total cobrado.
function ajustarItemsAlTotal(items, totalObjetivo) {
  const T = round2(Number(totalObjetivo));
  if (!items.length || !(T > 0)) return items;
  const subs = items.map(resolveItemSubtotal);
  const S = round2(subs.reduce((a, b) => a + b, 0));
  if (!(S > 0) || Math.abs(S - T) < 0.01) return items;
  const f = T / S;
  let acum = 0;
  const out = items.map((it, i) => {
    const nuevo = round2(subs[i] * f);
    acum += nuevo;
    return { ...it, subtotal: nuevo };
  });
  // Los centavos que sobran o faltan por redondear van al ítem más grande
  const dif = round2(T - acum);
  if (dif !== 0) {
    let k = 0; out.forEach((x, i) => { if (x.subtotal > out[k].subtotal) k = i; });
    out[k] = { ...out[k], subtotal: round2(out[k].subtotal + dif) };
  }
  return out;
}

function calcularImportes(items, tipoCbte) {
  if (tipoCbte === TIPO_CBTE.C) {
    const subtotal = items.reduce((acc, item) => acc + resolveItemSubtotal(item), 0);

    return {
      importeNeto: round2(subtotal),
      importeIva: 0,
      importeExento: 0,
      importeTotal: round2(subtotal),
      ivaArray: [],
      discriminaIva: false,
    };
  }

  let importeNeto = 0;
  let importeIva = 0;
  let importeExento = 0;
  const ivaMap = {};

  for (const item of items) {
    const subtotal = resolveItemSubtotal(item);
    const ivaPct = resolveItemIvaPct(item);

    if (ivaPct === 0) {
      importeExento += subtotal;
      continue;
    }

    // Se asume que el precio/subtotal viene con IVA incluido
    const netoLinea = round2(subtotal / (1 + ivaPct / 100));
    const ivaLinea = round2(subtotal - netoLinea);

    importeNeto += netoLinea;
    importeIva += ivaLinea;

    const alicId = ALICUOTA_IVA[ivaPct];
    if (!alicId) {
      throw new Error(`Alícuota IVA no soportada: ${ivaPct}%`);
    }

    if (!ivaMap[alicId]) {
      ivaMap[alicId] = { Id: alicId, BaseImp: 0, Importe: 0 };
    }

    ivaMap[alicId].BaseImp += netoLinea;
    ivaMap[alicId].Importe += ivaLinea;
  }

  return {
    importeNeto: round2(importeNeto),
    importeIva: round2(importeIva),
    importeExento: round2(importeExento),
    importeTotal: round2(importeNeto + importeIva + importeExento),
    ivaArray: Object.values(ivaMap).map((v) => ({
      Id: v.Id,
      BaseImp: round2(v.BaseImp),
      Importe: round2(v.Importe),
    })),
    discriminaIva: true,
  };
}

function validarTipoSegunCondicionIVA(tipoLetra, condicionIvaEmisor, produccion) {
  // Antes esto solo corría en producción; ahora se aplica siempre (también
  // en homologación) para que el sistema jamás deje pasar un tipo de
  // comprobante que no corresponde a la condición IVA configurada en Ajustes.
  const tipo = String(tipoLetra || '').toUpperCase();
  const cond = String(condicionIvaEmisor || '').trim().toLowerCase();

  if (cond.includes('responsable inscripto')) {
    if (!['A', 'B'].includes(tipo)) {
      throw new Error('Un emisor Responsable Inscripto solo puede emitir A o B');
    }
    return;
  }

  if (cond.includes('monotrib')) {
    if (tipo !== 'C') {
      throw new Error('Un emisor Monotributista solo puede emitir comprobantes C');
    }
    return;
  }

  if (cond.includes('exento')) {
    if (tipo !== 'C') {
      throw new Error('Un emisor Exento solo puede emitir comprobantes C');
    }
  }
}

function buildDocInfo(cliente = {}) {
  const explicitDocTipo = cliente.docTipo ?? cliente.doc_type ?? cliente.tipoDoc;
  const rawDoc =
    cliente.cuit ??
    cliente.doc_nro ??
    cliente.docNro ??
    cliente.dni ??
    '';

  const digits = String(rawDoc).replace(/\D/g, '');

  if (!digits) {
    return { DocTipo: DOC_TIPO.CF, DocNro: 0 };
  }

  if (explicitDocTipo !== undefined && explicitDocTipo !== null && explicitDocTipo !== '') {
    return {
      DocTipo: Number(explicitDocTipo),
      DocNro: Number(digits),
    };
  }

  if (digits.length === 11) {
    return { DocTipo: DOC_TIPO.CUIT, DocNro: Number(digits) };
  }

  if (digits.length === 7 || digits.length === 8) {
    return { DocTipo: DOC_TIPO.DNI, DocNro: Number(digits) };
  }

  return { DocTipo: DOC_TIPO.CF, DocNro: 0 };
}

function inferCondicionIVAReceptorId(
  tipoLetra,
  cliente = {},
  docInfo = { DocTipo: 99, DocNro: 0 }
) {
  if (
    cliente.condicionIVAReceptorId !== undefined &&
    cliente.condicionIVAReceptorId !== null &&
    cliente.condicionIVAReceptorId !== ''
  ) {
    return Number(cliente.condicionIVAReceptorId);
  }

  const condRaw = String(
    cliente.condicion_iva || cliente.condicionIVA || cliente.cond_iva || ''
  )
    .trim()
    .toLowerCase();

  if (condRaw && COND_IVA_RECEPTOR[condRaw] !== undefined) {
    return COND_IVA_RECEPTOR[condRaw];
  }

  if (tipoLetra === 'A') return 1;
  if (docInfo.DocTipo === DOC_TIPO.CF && docInfo.DocNro === 0) return 5;

  return 5;
}

function validarDatosClienteParaTipo(tipoLetra, cliente, docInfo) {
  if (tipoLetra === 'A') {
    if (docInfo.DocTipo !== DOC_TIPO.CUIT || !docInfo.DocNro) {
      throw new Error('Para Factura A debés informar CUIT del cliente');
    }
  }

  if ((tipoLetra === 'B' || tipoLetra === 'C') && cliente?.cuit) {
    const cuit = String(cliente.cuit).replace(/\D/g, '');
    if (cuit.length !== 11) {
      throw new Error('El CUIT del cliente no es válido');
    }
  }
}

async function validarPuntoVenta(client, agent, Auth, puntoVenta, produccion) {
  const [res] = await afipCall(() =>
    client.FEParamGetPtosVentaAsync({ Auth }, { httpsAgent: agent })
  );

  const resultGet = res?.FEParamGetPtosVentaResult?.ResultGet;
  const puntos = normalizeArray(resultGet);

  const existe = puntos.some((p) => Number(p?.PtoVta) === Number(puntoVenta));
  if (!existe) {
    // En homologación, ARCA suele devolver la lista de puntos de venta
    // vacía o desactualizada aunque el punto de venta exista y esté bien
    // configurado — es una limitación conocida del ambiente de testing,
    // no un error real. Solo bloqueamos en producción.
    if (!produccion) {
      console.warn(
        `[afip] Punto de venta ${puntoVenta} no figura en FEParamGetPtosVenta (homologación) — se continúa igual, es normal en testing.`
      );
      return;
    }
    throw new Error(
      `El punto de venta ${puntoVenta} no está habilitado en ARCA para esta CUIT`
    );
  }
}

function extraerMensajesAfip(resp) {
  const r = resp?.FECAESolicitarResult || {};
  const detResp = r?.FeDetResp?.FECAEDetResponse;
  const det = Array.isArray(detResp) ? detResp[0] : detResp;

  return {
    resultado: r?.FeCabResp?.Resultado || det?.Resultado || '',
    errores: normalizeArray(r?.Errors?.Err).map((e) => `[${e.Code}] ${e.Msg}`),
    eventos: normalizeArray(r?.Events?.Evt).map((e) => `[${e.Code}] ${e.Msg}`),
    observaciones: normalizeArray(det?.Observaciones?.Obs).map((o) => `[${o.Code}] ${o.Msg}`),
    detalle: det || {},
  };
}

async function emitirFactura({ sale_id, tipo, cliente, servicio }) {
  if (!facturacionHabilitada()) {
    throw new Error('La facturación electrónica está deshabilitada en Ajustes');
  }

  const {
    cuit,
    certPath,
    keyPath,
    produccion,
    puntoVenta,
    condicionIvaEmisor,
  } = leerConfig();

  const tipoLetra = String(tipo || '').trim().toUpperCase();
  const tipoCbte = TIPO_CBTE[tipoLetra];

  if (!tipoCbte) {
    throw new Error(`Tipo inválido: ${tipo}. Usar A, B o C`);
  }

  validarTipoSegunCondicionIVA(tipoLetra, condicionIvaEmisor, produccion);

  const yaFacturado = get(`SELECT id FROM facturas WHERE sale_id = ?`, [sale_id]);
  if (yaFacturado) throw new Error('Esta venta ya tiene factura emitida');

  const sale = get(`SELECT * FROM sales WHERE id = ?`, [sale_id]);
  if (!sale) throw new Error(`Venta #${sale_id} no encontrada`);

  const items = ajustarItemsAlTotal(getSaleItemsForAfip(sale_id), sale.total);
  if (!items.length) {
    throw new Error('La venta no tiene items');
  }

  const docInfo = buildDocInfo(cliente || {});
  validarDatosClienteParaTipo(tipoLetra, cliente || {}, docInfo);

  const { token, sign } = await obtenerToken(certPath, keyPath, produccion);
  const Auth = {
    Token: token,
    Sign: sign,
    Cuit: parseInt(cuit, 10),
  };

  const wsfeUrl = produccion ? URLS.prod.wsfe : URLS.homo.wsfe;
  const { client, agent } = await nuevoClienteAfip(wsfeUrl);

  await validarPuntoVenta(client, agent, Auth, puntoVenta, produccion);

  const [ultimoRes] = await afipCall(() =>
    client.FECompUltimoAutorizadoAsync({
      Auth,
      PtoVta: puntoVenta,
      CbteTipo: tipoCbte,
    }, { httpsAgent: agent })
  );

  const ultimoAutorizado = Number(
    ultimoRes?.FECompUltimoAutorizadoResult?.CbteNro ??
      ultimoRes?.CbteNro ??
      0
  );

  const nroCbte = ultimoAutorizado + 1;
  const hoy = yyyymmddLocal();
  const imp = calcularImportes(items, tipoCbte);

  const srv = servicio || {};
  const esServicio = !!srv.esServicio;

  const detalle = {
    Concepto: esServicio ? 2 : 1,
    DocTipo: docInfo.DocTipo,
    DocNro: docInfo.DocNro,
    CbteDesde: nroCbte,
    CbteHasta: nroCbte,
    CbteFch: hoy,
    ImpTotal: imp.importeTotal,
    ImpTotConc: 0,
    ImpNeto: imp.importeNeto,
    ImpOpEx: imp.importeExento,
    ImpIVA: imp.importeIva,
    ImpTrib: 0,
    MonId: 'PES',
    MonCotiz: 1,
    CondicionIVAReceptorId: inferCondicionIVAReceptorId(tipoLetra, cliente || {}, docInfo),
  };

  let fchServDesde = '';
  let fchServHasta = '';
  let fchVtoPago = '';

  if (esServicio) {
    fchServDesde = normalizarFechaAfip(srv.fchServDesde);
    fchServHasta = normalizarFechaAfip(srv.fchServHasta);
    fchVtoPago   = normalizarFechaAfip(srv.fchVtoPago) || hoy;

    if (!fchServDesde || !fchServHasta) {
      throw new Error('Para facturar un servicio hay que indicar el período facturado (fecha desde y hasta)');
    }

    detalle.FchServDesde = fchServDesde;
    detalle.FchServHasta = fchServHasta;
    detalle.FchVtoPago   = fchVtoPago;
  }

  if (imp.discriminaIva && imp.ivaArray.length > 0) {
    detalle.Iva = { AlicIva: imp.ivaArray };
  }

  const [caeResp] = await afipCall(() =>
    client.FECAESolicitarAsync({
      Auth,
      FeCAEReq: {
        FeCabReq: {
          CantReg: 1,
          PtoVta: puntoVenta,
          CbteTipo: tipoCbte,
        },
        FeDetReq: {
          FECAEDetRequest: [detalle],
        },
      },
    }, { httpsAgent: agent })
  );

  const afipMsg = extraerMensajesAfip(caeResp);
  const det = afipMsg.detalle;

  if (!det?.CAE || afipMsg.resultado === 'R') {
    const mensajes = [
      ...afipMsg.errores,
      ...afipMsg.observaciones,
      ...afipMsg.eventos,
    ].filter(Boolean);

    throw new Error(
      `AFIP rechazó el comprobante: ${mensajes.join(' | ') || 'Sin detalle en respuesta'}`
    );
  }

  run(
    `
    INSERT INTO facturas
      (sale_id, tipo_cbte, punto_venta, nro_cbte, cae, cae_vto,
       importe_total, importe_neto, importe_iva, cliente_cuit, cliente_nombre,
       concepto, fch_serv_desde, fch_serv_hasta, fch_vto_pago)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    `,
    [
      sale_id,
      tipoCbte,
      puntoVenta,
      nroCbte,
      det.CAE,
      det.CAEFchVto,
      imp.importeTotal,
      imp.importeNeto,
      imp.importeIva,
      cliente?.cuit ? String(cliente.cuit).replace(/\D/g, '') : null,
      cliente?.nombre || 'Consumidor Final',
      esServicio ? 2 : 1,
      esServicio ? fchServDesde : null,
      esServicio ? fchServHasta : null,
      esServicio ? fchVtoPago : null,
    ]
  );

  const factura = get(`SELECT * FROM facturas WHERE sale_id = ?`, [sale_id]);

  return {
    ok: true,
    cae: det.CAE,
    cae_vto: det.CAEFchVto,
    nro_cbte: nroCbte,
    punto_venta: puntoVenta,
    tipo_cbte: tipoCbte,
    tipo_letra: tipoLetra,
    importe: imp,
    observaciones_afip: afipMsg.observaciones,
    eventos_afip: afipMsg.eventos,
    factura,
  };
}

function getFacturaBySaleId(sale_id) {
  return get(`SELECT * FROM facturas WHERE sale_id = ?`, [Number(sale_id)]);
}

function getNotaCreditoBySaleId(sale_id) {
  return get(`SELECT * FROM notas_credito WHERE sale_id = ?`, [Number(sale_id)]);
}

// Emite una Nota de Crédito TOTAL contra la factura ya emitida de una venta.
// Se usa cuando se anula una venta que ya fue facturada ante AFIP: la
// factura queda "viva" en los registros de AFIP hasta que se emite la NC
// que la cancela — anular solo en el sistema local NO alcanza legalmente.
async function emitirNotaCredito({ sale_id, motivo }) {
  if (!facturacionHabilitada()) {
    throw new Error('La facturación electrónica está deshabilitada en Ajustes');
  }

  const factura = getFacturaBySaleId(sale_id);
  if (!factura) {
    throw new Error(`La venta #${sale_id} no tiene una factura AFIP emitida — no corresponde nota de crédito`);
  }

  const yaTieneNC = getNotaCreditoBySaleId(sale_id);
  if (yaTieneNC) {
    throw new Error(`Ya se emitió la Nota de Crédito N° ${yaTieneNC.nro_cbte} para esta venta`);
  }

  const tipoLetra = Object.keys(TIPO_CBTE).find(k => TIPO_CBTE[k] === Number(factura.tipo_cbte));
  const tipoCbteNC = TIPO_CBTE_NC[tipoLetra];
  if (!tipoCbteNC) {
    throw new Error(`No se pudo determinar el tipo de Nota de Crédito para el comprobante original (tipo ${factura.tipo_cbte})`);
  }

  const { cuit, certPath, keyPath, produccion } = leerConfig();
  // Usamos el mismo punto de venta que la factura original — una NC siempre
  // se emite desde el mismo punto de venta que el comprobante que cancela.
  const puntoVenta = Number(factura.punto_venta);

  // Recalculamos neto/IVA/exento igual que al facturar, a partir de los
  // mismos items de la venta — así el desglose por alícuota coincide
  // exactamente con lo que se le declaró a AFIP en su momento.
  // Por el mismo importe que la factura original (aunque esa factura sea de antes de este ajuste)
  const items = ajustarItemsAlTotal(getSaleItemsForAfip(sale_id), factura.importe_total);
  const imp = calcularImportes(items, Number(factura.tipo_cbte));

  const docInfo = buildDocInfo({ cuit: factura.cliente_cuit || '' });
  const condicionIVAReceptorId = inferCondicionIVAReceptorId(tipoLetra, {}, docInfo);

  const { token, sign } = await obtenerToken(certPath, keyPath, produccion);
  const Auth = { Token: token, Sign: sign, Cuit: parseInt(cuit, 10) };

  const wsfeUrl = produccion ? URLS.prod.wsfe : URLS.homo.wsfe;
  const { client, agent } = await nuevoClienteAfip(wsfeUrl);

  const [ultimoRes] = await afipCall(() =>
    client.FECompUltimoAutorizadoAsync({
      Auth,
      PtoVta: puntoVenta,
      CbteTipo: tipoCbteNC,
    }, { httpsAgent: agent })
  );

  const ultimoAutorizado = Number(
    ultimoRes?.FECompUltimoAutorizadoResult?.CbteNro ?? ultimoRes?.CbteNro ?? 0
  );
  const nroCbte = ultimoAutorizado + 1;
  const hoy = yyyymmddLocal();

  const detalle = {
    Concepto: factura.concepto || 1,
    DocTipo: docInfo.DocTipo,
    DocNro: docInfo.DocNro,
    CbteDesde: nroCbte,
    CbteHasta: nroCbte,
    CbteFch: hoy,
    ImpTotal: imp.importeTotal,
    ImpTotConc: 0,
    ImpNeto: imp.importeNeto,
    ImpOpEx: imp.importeExento,
    ImpIVA: imp.importeIva,
    ImpTrib: 0,
    MonId: 'PES',
    MonCotiz: 1,
    CondicionIVAReceptorId: condicionIVAReceptorId,
    CbtesAsoc: {
      CbteAsoc: [{
        Tipo: Number(factura.tipo_cbte),
        PtoVta: Number(factura.punto_venta),
        Nro: Number(factura.nro_cbte),
      }],
    },
  };

  if (Number(factura.concepto) === 2) {
    detalle.FchServDesde = factura.fch_serv_desde || hoy;
    detalle.FchServHasta = factura.fch_serv_hasta || hoy;
    detalle.FchVtoPago   = factura.fch_vto_pago   || hoy;
  }

  if (imp.discriminaIva && imp.ivaArray.length > 0) {
    detalle.Iva = { AlicIva: imp.ivaArray };
  }

  const [caeResp] = await afipCall(() =>
    client.FECAESolicitarAsync({
      Auth,
      FeCAEReq: {
        FeCabReq: { CantReg: 1, PtoVta: puntoVenta, CbteTipo: tipoCbteNC },
        FeDetReq: { FECAEDetRequest: [detalle] },
      },
    }, { httpsAgent: agent })
  );

  const afipMsg = extraerMensajesAfip(caeResp);
  const det = afipMsg.detalle;

  if (!det?.CAE || afipMsg.resultado === 'R') {
    const mensajes = [...afipMsg.errores, ...afipMsg.observaciones, ...afipMsg.eventos].filter(Boolean);
    throw new Error(`AFIP rechazó la Nota de Crédito: ${mensajes.join(' | ') || 'Sin detalle en respuesta'}`);
  }

  run(
    `
    INSERT INTO notas_credito
      (sale_id, factura_id, tipo_cbte, punto_venta, nro_cbte, cae, cae_vto,
       importe_total, importe_neto, importe_iva, motivo)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)
    `,
    [
      sale_id, factura.id, tipoCbteNC, puntoVenta, nroCbte,
      det.CAE, det.CAEFchVto,
      imp.importeTotal, imp.importeNeto, imp.importeIva,
      motivo || null,
    ]
  );

  const notaCredito = getNotaCreditoBySaleId(sale_id);

  return {
    ok: true,
    cae: det.CAE,
    cae_vto: det.CAEFchVto,
    nro_cbte: nroCbte,
    punto_venta: puntoVenta,
    tipo_cbte: tipoCbteNC,
    tipo_letra: tipoLetra,
    importe: imp,
    observaciones_afip: afipMsg.observaciones,
    eventos_afip: afipMsg.eventos,
    nota_credito: notaCredito,
  };
}

function listFacturas({ limit = 50, offset = 0 } = {}) {
  return all(
    `
    SELECT
      f.*,
      s.payment_method,
      s.created_at as venta_fecha,
      c.nombre as cliente_nombre_db
    FROM facturas f
    LEFT JOIN sales s    ON s.id = f.sale_id
    LEFT JOIN clientes c ON c.id = s.cliente_id
    ORDER BY f.id DESC
    LIMIT ? OFFSET ?
    `,
    [limit, offset]
  );
}

function generarQRData(factura, cuit_emisor) {
  const fecha = String(factura.created_at || '').slice(0, 10);

  const data = {
    ver: 1,
    fecha,
    cuit: parseInt(String(cuit_emisor || '').replace(/\D/g, ''), 10),
    ptoVta: Number(factura.punto_venta),
    tipoCmp: Number(factura.tipo_cbte),
    nroCmp: Number(factura.nro_cbte),
    importe: round2(Number(factura.importe_total)),
    moneda: 'PES',
    ctz: 1,
    tipoDocRec: factura.cliente_cuit ? 80 : 99,
    nroDocRec: factura.cliente_cuit
      ? parseInt(String(factura.cliente_cuit).replace(/\D/g, ''), 10)
      : 0,
    tipoCodAut: 'E',
    codAut: parseInt(factura.cae, 10),
  };

  return `https://www.afip.gob.ar/fe/qr/?p=${Buffer.from(
    JSON.stringify(data)
  ).toString('base64')}`;
}

async function testConexion() {
  try {
    const { produccion } = leerConfig();
    const wsfeUrl = produccion ? URLS.prod.wsfe : URLS.homo.wsfe;

    const { client, agent } = await nuevoClienteAfip(wsfeUrl);
    const [res] = await afipCall(() => client.FEDummyAsync({}, { httpsAgent: agent }));

    const status = res?.FEDummyResult || {};

    return {
      ok: true,
      appserver: status.AppServer,
      dbserver: status.DbServer,
      authserver: status.AuthServer,
    };
  } catch (e) {
    return {
      ok: false,
      error: e.message,
    };
  }
}

module.exports = {
  ajustarItemsAlTotal,
  calcularImportes,
  _internos: { obtenerToken, nuevoClienteAfip, afipCall, normalizeArray, URLS },
  initAfipSchema,
  emitirFactura,
  emitirNotaCredito,
  getFacturaBySaleId,
  getNotaCreditoBySaleId,
  listFacturas,
  generarQRData,
  testConexion,
  facturacionHabilitada,
  TIPO_CBTE,
  TIPO_CBTE_NC,
};