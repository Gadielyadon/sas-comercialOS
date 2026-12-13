// src/services/modulos.service.js
// ─────────────────────────────────────────────────────────────
// Módulos del sistema: qué funciones tiene habilitadas ESTE cliente.
//
// Lo maneja solo el dueño de AxSoft desde el panel oculto
// /admin/sistema?clave=... (clave AXSOFT_ADMIN_KEY del .env).
// El administrador del negocio NO puede cambiarlo (la API de Ajustes
// ignora cualquier clave que empiece con "sistema_").
//
// Se guarda en la tabla config:
//   sistema_tipo     → 'comercio' | 'distribuidora' | 'personalizado'
//   sistema_modulos  → JSON { movil_vender: true, preventa: false, ... }
//
// Si nunca se configuró nada, el sistema queda como COMERCIO, que es
// exactamente como funcionaba antes + la venta desde el celular.
// ─────────────────────────────────────────────────────────────
const { get, run } = require('../db');

const MODULOS = {
  movil_vender: {
    nombre: 'Venta desde el celular',
    desc: 'Punto de venta pensado para el celular y la tablet, con lector de código de barras por cámara.',
    icono: 'bi-phone',
  },
  preventa: {
    nombre: 'Toma de pedidos (preventa)',
    desc: 'Los vendedores toman pedidos de los clientes desde el celular. Panel de pedidos y hoja de carga.',
    icono: 'bi-clipboard-check',
  },
  mapa_clientes: {
    nombre: 'Mapa de clientes y zonas',
    desc: 'Ubicar a cada cliente en el mapa, asignarle zona, día de visita y lista de precios.',
    icono: 'bi-geo-alt',
  },
  hoja_ruta: {
    nombre: 'Hoja de ruta / reparto',
    desc: 'Recorrido del día ordenado en el mapa: entregar, cobrar y marcar cada parada.',
    icono: 'bi-signpost-split',
  },
};

const TIPOS = {
  comercio: {
    nombre: 'Comercio',
    desc: 'Local con mostrador: venta, caja, stock, AFIP.',
    modulos: { movil_vender: true, preventa: false, mapa_clientes: false, hoja_ruta: false },
  },
  distribuidora: {
    nombre: 'Distribuidora',
    desc: 'Todo lo del comercio + pedidos de clientes, mapa, zonas y reparto.',
    modulos: { movil_vender: true, preventa: true, mapa_clientes: true, hoja_ruta: true },
  },
};

const DEFAULT_TIPO = 'comercio';

// Pequeño caché: se lee en cada pantalla, pero cambia muy de vez en cuando.
let _cache = null;
let _cacheAt = 0;
const TTL = 15000;

function _leerConfig(key) {
  try {
    const r = get('SELECT value FROM config WHERE key = ?', [key]);
    return r ? r.value : null;
  } catch (_) { return null; }
}

function _escribirConfig(key, value) {
  run('INSERT INTO config (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', [key, String(value)]);
}

function getEstado() {
  const ahora = Date.now();
  if (_cache && ahora - _cacheAt < TTL) return _cache;

  let tipo = _leerConfig('sistema_tipo') || DEFAULT_TIPO;
  if (!TIPOS[tipo] && tipo !== 'personalizado') tipo = DEFAULT_TIPO;

  const base = TIPOS[tipo] ? { ...TIPOS[tipo].modulos } : { ...TIPOS[DEFAULT_TIPO].modulos };
  let guardados = {};
  try { guardados = JSON.parse(_leerConfig('sistema_modulos') || '{}') || {}; } catch (_) { guardados = {}; }

  const modulos = {};
  for (const key of Object.keys(MODULOS)) {
    modulos[key] = Object.prototype.hasOwnProperty.call(guardados, key) ? !!guardados[key] : !!base[key];
  }
  _cache = { tipo, modulos };
  _cacheAt = ahora;
  return _cache;
}

function isOn(key) {
  return !!getEstado().modulos[key];
}

// Alguno de los módulos de distribución está activo
function esDistribucion() {
  const m = getEstado().modulos;
  return !!(m.preventa || m.mapa_clientes || m.hoja_ruta);
}

function guardar({ tipo, modulos }) {
  const t = (tipo === 'personalizado' || TIPOS[tipo]) ? tipo : DEFAULT_TIPO;
  const limpio = {};
  const base = TIPOS[t] ? TIPOS[t].modulos : {};
  for (const key of Object.keys(MODULOS)) {
    if (modulos && Object.prototype.hasOwnProperty.call(modulos, key)) limpio[key] = !!modulos[key];
    else limpio[key] = !!base[key];
  }
  _escribirConfig('sistema_tipo', t);
  _escribirConfig('sistema_modulos', JSON.stringify(limpio));
  _cache = null;
  return getEstado();
}

function invalidar() { _cache = null; }

module.exports = { MODULOS, TIPOS, getEstado, isOn, esDistribucion, guardar, invalidar };
