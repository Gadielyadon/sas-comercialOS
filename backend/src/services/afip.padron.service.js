// src/services/afip.padron.service.js
// Consulta del padrón de ARCA por CUIT o DNI para autocompletar datos del cliente.
//  - CUIT → servicio "Constancia de Inscripción" (ws_sr_constancia_inscripcion)
//  - DNI  → "Padrón Alcance 13" (ws_sr_padron_a13) para obtener el CUIT y luego la constancia
// Usa el mismo certificado que la facturación; solo hay que autorizar estos servicios en ARCA.

const fs = require('fs');
const configService = require('./config.service');
const afipSvc = require('./afip.service');
const asistente = require('./afip.asistente.service');

const SVC_CONSTANCIA = 'ws_sr_constancia_inscripcion';
const SVC_A13 = 'ws_sr_padron_a13';

const URLS = {
  homo: {
    constancia: 'https://awshomo.afip.gov.ar/sr-padron/webservices/personaServiceA5?WSDL',
    a13: 'https://awshomo.afip.gov.ar/sr-padron/webservices/personaServiceA13?WSDL',
  },
  prod: {
    constancia: 'https://aws.afip.gov.ar/sr-padron/webservices/personaServiceA5?WSDL',
    a13: 'https://aws.afip.gov.ar/sr-padron/webservices/personaServiceA13?WSDL',
  },
};

const TTL_RESULTADOS = 10 * 60 * 1000;
const TTL_CLIENTES = 30 * 60 * 1000;
const _resultados = new Map();
const _clientes = new Map();

function soloDigitos(v) {
  return String(v || '').replace(/\D/g, '');
}

function cuitValido(cuit) {
  if (!/^\d{11}$/.test(cuit)) return false;
  const pesos = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2];
  const suma = pesos.reduce((acc, p, i) => acc + p * Number(cuit[i]), 0);
  let dv = 11 - (suma % 11);
  if (dv === 11) dv = 0;
  if (dv === 10) return true; // casos especiales: no se rechaza
  return dv === Number(cuit[10]);
}

function contexto() {
  const cfg = configService.getAll();
  const r = asistente.rutasActuales(cfg);
  const cuitEmisor = soloDigitos(cfg.afip_cuit || cfg.empresa_cuit);
  return { cfg, r, cuitEmisor, produccion: r.env === 'produccion' };
}

async function clienteSoap(url) {
  const hit = _clientes.get(url);
  if (hit && Date.now() - hit.t < TTL_CLIENTES) return hit.v;
  const v = await afipSvc._internos.nuevoClienteAfip(url);
  _clientes.set(url, { t: Date.now(), v });
  return v;
}

async function tokenPara(servicio, ctx) {
  if (!fs.existsSync(ctx.r.certAbs) || !fs.existsSync(ctx.r.keyAbs)) {
    const e = new Error('sin_conexion');
    e.motivo = 'sin_conexion';
    throw e;
  }
  return afipSvc._internos.obtenerToken(ctx.r.certAbs, ctx.r.keyAbs, ctx.produccion, servicio);
}

function primero(res) {
  if (!res || typeof res !== 'object') return res;
  return res.personaReturn || res.idPersonaListReturn || res.return || Object.values(res)[0];
}

// ── Constancia de inscripción de un CUIT ──────────────────
async function getPersona(idPersona, ctx) {
  const { token, sign } = await tokenPara(SVC_CONSTANCIA, ctx);
  const { client, agent } = await clienteSoap(ctx.produccion ? URLS.prod.constancia : URLS.homo.constancia);
  const [res] = await afipSvc._internos.afipCall(() =>
    client.getPersona_v2Async(
      { token, sign, cuitRepresentada: Number(ctx.cuitEmisor), idPersona: Number(idPersona) },
      { httpsAgent: agent }
    )
  );
  return primero(res);
}

// ── CUIT/CUIL a partir de un DNI ──────────────────────────
async function cuitsPorDni(dni, ctx) {
  const { token, sign } = await tokenPara(SVC_A13, ctx);
  const { client, agent } = await clienteSoap(ctx.produccion ? URLS.prod.a13 : URLS.homo.a13);
  const [res] = await afipSvc._internos.afipCall(() =>
    client.getIdPersonaListByDocumentoAsync(
      { token, sign, cuitRepresentada: Number(ctx.cuitEmisor), documento: Number(dni) },
      { httpsAgent: agent }
    )
  );
  const out = primero(res) || {};
  const lista = afipSvc._internos.normalizeArray(out.idPersona !== undefined ? out.idPersona : out);
  return lista.map((x) => soloDigitos(x)).filter((x) => x.length === 11);
}

// ── Interpretación de la respuesta ────────────────────────
function condicionDesdePersona(p) {
  const impuestos = afipSvc._internos
    .normalizeArray(p?.datosRegimenGeneral?.impuesto)
    .map((i) => ({ id: Number(i?.idImpuesto), desc: String(i?.descripcionImpuesto || '').toUpperCase() }));

  const esIva = impuestos.some((i) => i.id === 30 || /^IVA$/.test(i.desc));
  const esExento = impuestos.some((i) => /EXENTO/.test(i.desc));
  const esMono = !!p?.datosMonotributo;

  if (esIva) return 'Responsable Inscripto';
  if (esMono) return 'Monotributista';
  if (esExento) return 'Exento';
  return 'Consumidor Final';
}

function interpretarPersona(p, doc) {
  if (!p) return null;
  if (p.errorConstancia && !p.datosGenerales) {
    const errs = afipSvc._internos.normalizeArray(p.errorConstancia.error).filter(Boolean);
    return { error: errs.join(' ') || 'No figura en el padrón.' };
  }
  const g = p.datosGenerales || {};
  const esJuridica = String(g.tipoPersona || '').toUpperCase() === 'JURIDICA';
  const nombre = esJuridica
    ? String(g.razonSocial || '').trim()
    : [g.apellido, g.nombre].filter(Boolean).join(' ').trim() || String(g.razonSocial || '').trim();
  const d = g.domicilioFiscal || {};

  return {
    cuit: soloDigitos(g.idPersona || doc),
    nombre,
    tipoPersona: esJuridica ? 'JURIDICA' : 'FISICA',
    activo: String(g.estadoClave || '').toUpperCase() === 'ACTIVO',
    condicionIva: condicionDesdePersona(p),
    domicilio: {
      direccion: String(d.direccion || '').trim(),
      localidad: String(d.localidad || '').trim(),
      provincia: String(d.descripcionProvincia || '').trim(),
      codPostal: String(d.codPostal || '').trim(),
    },
  };
}

// Tipo de comprobante sugerido según la condición del emisor y la del receptor
function tipoSugerido(condReceptor, condEmisor) {
  const emisor = String(condEmisor || '').toLowerCase();
  if (!emisor.includes('inscripto')) return 'C';
  return condReceptor === 'Responsable Inscripto' || condReceptor === 'Monotributista' ? 'A' : 'B';
}

function clasificarError(e) {
  if (e && e.motivo) return { motivo: e.motivo };
  const m = String(e?.message || '').toLowerCase();
  if (m.includes('no autorizado') || m.includes('notauthorized') || m.includes('not authorized')) {
    return { motivo: 'no_autorizado' };
  }
  if (m.includes('no existe') || m.includes('no se encontr')) return { motivo: 'no_encontrado' };
  return { motivo: 'error', mensaje: asistente.traducirError(e?.message) };
}

// ───────────────────────────────────────────────────────────
// Consulta principal
// ───────────────────────────────────────────────────────────
async function consultar(docRaw) {
  const doc = soloDigitos(docRaw);
  if (![7, 8, 11].includes(doc.length)) {
    return { ok: false, motivo: 'formato', mensaje: 'Ingresá un DNI (7 u 8 dígitos) o un CUIT (11 dígitos).' };
  }
  if (doc.length === 11 && !cuitValido(doc)) {
    return { ok: false, motivo: 'formato', mensaje: 'El CUIT no es válido, revisá los números.' };
  }
  if (!afipSvc.facturacionHabilitada()) return { ok: false, motivo: 'desactivado' };

  const ctx = contexto();
  if (ctx.cuitEmisor.length !== 11) return { ok: false, motivo: 'sin_conexion' };

  const claveCache = `${ctx.r.env}|${doc}`;
  const hit = _resultados.get(claveCache);
  if (hit && Date.now() - hit.t < TTL_RESULTADOS) return hit.v;

  let resultado;
  try {
    let persona = null;
    let cuitFinal = doc;

    if (doc.length === 11) {
      persona = interpretarPersona(await getPersona(doc, ctx), doc);
    } else {
      let cuits;
      try {
        cuits = await cuitsPorDni(doc, ctx);
      } catch (e) {
        const c = clasificarError(e);
        if (c.motivo === 'no_autorizado') {
          return {
            ok: false,
            motivo: 'dni_no_autorizado',
            mensaje: 'Para buscar por DNI falta autorizar el servicio de Padrón Alcance 13 en ARCA. Podés buscar por CUIT.',
          };
        }
        throw e;
      }
      if (!cuits.length) {
        resultado = { ok: false, motivo: 'no_encontrado', mensaje: 'No se encontró ese DNI en el padrón.' };
      } else {
        // Se prueban hasta 3 CUIT/CUIL del mismo DNI y se elige el que tenga actividad registrada
        const candidatos = [];
        for (const c of cuits.slice(0, 3)) {
          try {
            const p = interpretarPersona(await getPersona(c, ctx), c);
            if (p && !p.error) candidatos.push(p);
          } catch (_) { /* se sigue con el siguiente */ }
        }
        persona = candidatos.find((p) => p.condicionIva !== 'Consumidor Final') || candidatos[0] || null;
        if (persona) cuitFinal = persona.cuit;
      }
    }

    if (!resultado) {
      if (!persona || persona.error) {
        resultado = {
          ok: false,
          motivo: 'no_encontrado',
          mensaje: (persona && persona.error) || 'No se encontró en el padrón de ARCA.',
        };
      } else {
        resultado = {
          ok: true,
          doc,
          esDni: doc.length !== 11,
          cuit: cuitFinal,
          nombre: persona.nombre,
          tipoPersona: persona.tipoPersona,
          activo: persona.activo,
          condicionIva: persona.condicionIva,
          domicilio: persona.domicilio,
          tipoSugerido: tipoSugerido(persona.condicionIva, ctx.cfg.empresa_cond_iva),
        };
      }
    }
  } catch (e) {
    const c = clasificarError(e);
    if (c.motivo === 'no_autorizado') {
      return {
        ok: false,
        motivo: 'no_autorizado',
        mensaje: 'Falta autorizar en ARCA el servicio de Constancia de Inscripción para autocompletar clientes.',
      };
    }
    if (c.motivo === 'no_encontrado') {
      resultado = { ok: false, motivo: 'no_encontrado', mensaje: 'No se encontró en el padrón de ARCA.' };
    } else {
      return { ok: false, motivo: c.motivo, mensaje: c.mensaje || '' };
    }
  }

  _resultados.set(claveCache, { t: Date.now(), v: resultado });
  return resultado;
}

// ───────────────────────────────────────────────────────────
// Para el asistente: ¿están autorizados los servicios de padrón?
// ───────────────────────────────────────────────────────────
async function estadoServicios() {
  const ctx = contexto();
  const probar = async (svc) => {
    try {
      await tokenPara(svc, ctx);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: asistente.traducirError(e.message) };
    }
  };
  return {
    constancia: await probar(SVC_CONSTANCIA),
    dni: await probar(SVC_A13),
  };
}

module.exports = { consultar, estadoServicios, cuitValido, tipoSugerido, interpretarPersona };
