/* ─────────────────────────────────────────────────────────────
   unidades.js — unidades de medida de presupuestos, remitos y
   catálogo propio. UNA sola lista para todo el sistema.

   Sirve en el navegador (window.AxUnidades) y en Node
   (require('../public/js/unidades')), así se ve igual en pantalla,
   en el A4, en el ticket y en el PDF.

   - "Unidad" (valor vacío) es el comportamiento de siempre:
     se muestra solo el número, sin ninguna palabra al lado.
   - Se puede escribir cualquier otra ("balde 20 L"): se muestra tal cual.
   - Los valores viejos (lt, m2, unidad, hora…) se reconocen solos.
───────────────────────────────────────────────────────────── */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.AxUnidades = factory();
})(typeof self !== 'undefined' ? self : this, function () {

  // v = valor guardado · s = singular · p = plural · a = otras formas de escribirla
  const UNIDADES = [
    { v: 'Litro',    s: 'litro',    p: 'litros',    a: ['lt', 'lts', 'l', 'litros', 'litro'] },
    { v: 'kg',       s: 'kg',       p: 'kg',        a: ['kilo', 'kilos', 'kgs'] },
    { v: 'Gramo',    s: 'gramo',    p: 'gramos',    a: ['g', 'gr', 'grs', 'gramos'] },
    { v: 'Metro',    s: 'metro',    p: 'metros',    a: ['m', 'mt', 'mts', 'metros'] },
    { v: 'm²',       s: 'm²',       p: 'm²',        a: ['m2', 'mt2', 'metro cuadrado', 'metros cuadrados'] },
    { v: 'm³',       s: 'm³',       p: 'm³',        a: ['m3', 'mt3', 'metro cubico', 'metros cubicos'] },
    { v: 'cm',       s: 'cm',       p: 'cm',        a: ['centimetro', 'centimetros'] },
    { v: 'Caja',     s: 'caja',     p: 'cajas',     a: ['cajas'] },
    { v: 'Bolsa',    s: 'bolsa',    p: 'bolsas',    a: ['bolsas'] },
    { v: 'Rollo',    s: 'rollo',    p: 'rollos',    a: ['rollos'] },
    { v: 'Balde',    s: 'balde',    p: 'baldes',    a: ['baldes'] },
    { v: 'Lata',     s: 'lata',     p: 'latas',     a: ['latas'] },
    { v: 'Par',      s: 'par',      p: 'pares',     a: ['pares'] },
    { v: 'Paquete',  s: 'paquete',  p: 'paquetes',  a: ['paquetes', 'paq'] },
    { v: 'Hora',     s: 'hora',     p: 'horas',     a: ['horas', 'hs', 'h'] },
    { v: 'Día',      s: 'día',      p: 'días',      a: ['dia', 'dias', 'días'] },
    { v: 'Servicio', s: 'servicio', p: 'servicios', a: ['servicios'] },
    { v: 'Global',   s: 'global',   p: 'global',    a: [] },
  ];
  const SIN_UNIDAD = ['', 'unidad', 'unidades', 'u', 'un', 'und', 'c/u'];

  const sinAcento = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').trim().toLowerCase();

  const fmtNum = (n) =>
    (Math.round(Number(n) * 1000) / 1000).toLocaleString('es-AR', { maximumFractionDigits: 3 });

  function buscar(unidad) {
    const u = sinAcento(unidad);
    if (!u) return null;
    return UNIDADES.find(x => sinAcento(x.v) === u || sinAcento(x.s) === u || x.a.some(a => sinAcento(a) === u)) || null;
  }

  // Valor a guardar: el de la lista si se reconoce; "" si es "unidad"; si no, el texto tal cual
  function normalizar(unidad) {
    const t = String(unidad == null ? '' : unidad).trim();
    if (SIN_UNIDAD.includes(sinAcento(t))) return '';
    const u = buscar(t);
    return u ? u.v : t.slice(0, 30);
  }

  // "litro" / "litros" según la cantidad ('' si el ítem no tiene unidad)
  function nombre(unidad, cantidad) {
    const t = String(unidad == null ? '' : unidad).trim();
    if (SIN_UNIDAD.includes(sinAcento(t))) return '';
    const u = buscar(t);
    if (!u) return t;                       // unidad escrita a mano: tal cual
    return Number(cantidad) === 1 ? u.s : u.p;
  }

  // "40 litros" — o solo "40" si el ítem no tiene unidad
  function etiqueta(cantidad, unidad) {
    const n = nombre(unidad, cantidad);
    return fmtNum(cantidad) + (n ? ' ' + n : '');
  }

  return { UNIDADES, fmtNum, nombre, etiqueta, normalizar, buscar };
});
