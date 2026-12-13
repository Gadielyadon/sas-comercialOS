// src/middlewares/limite.js
// ─────────────────────────────────────────────────────────────
// Freno a los intentos repetidos (contraseñas, PIN).
// Se guarda en memoria: alcanza porque cada cliente corre un solo proceso.
// Si el sistema se reinicia, los contadores vuelven a cero (no pasa nada).
// ─────────────────────────────────────────────────────────────
class Limitador {
  // max: intentos fallidos permitidos dentro de "ventanaMs"; al pasarlos, se bloquea "bloqueoMs".
  constructor({ max, ventanaMs, bloqueoMs }) {
    this.max = max; this.ventanaMs = ventanaMs; this.bloqueoMs = bloqueoMs;
    this.m = new Map();
    // Limpieza periódica para que el mapa no crezca sin límite
    const t = setInterval(() => this._limpiar(), 10 * 60 * 1000);
    if (t.unref) t.unref();
  }
  _limpiar() {
    const ahora = Date.now();
    for (const [k, r] of this.m) if (r.hasta < ahora && ahora - r.desde > this.ventanaMs) this.m.delete(k);
  }
  // Segundos que faltan si está bloqueado; 0 si puede intentar
  bloqueado(clave) {
    const r = this.m.get(clave);
    if (!r) return 0;
    const ahora = Date.now();
    return r.hasta > ahora ? Math.ceil((r.hasta - ahora) / 1000) : 0;
  }
  fallo(clave) {
    const ahora = Date.now();
    let r = this.m.get(clave);
    if (!r || ahora - r.desde > this.ventanaMs) { r = { n: 0, desde: ahora, hasta: 0 }; this.m.set(clave, r); }
    r.n++;
    if (r.n >= this.max) { r.hasta = ahora + this.bloqueoMs; r.n = 0; r.desde = ahora; }
    return this.bloqueado(clave);
  }
  exito(clave) { this.m.delete(clave); }
}

const MIN = 60 * 1000;
module.exports = {
  Limitador,
  // 5 contraseñas mal para el mismo usuario desde la misma conexión → 15 minutos
  loginUsuario: new Limitador({ max: 5, ventanaMs: 15 * MIN, bloqueoMs: 15 * MIN }),
  // 30 contraseñas mal desde la misma conexión (probando muchos usuarios) → 15 minutos
  loginIp: new Limitador({ max: 30, ventanaMs: 15 * MIN, bloqueoMs: 15 * MIN }),
  // 5 PIN mal para el mismo empleado → 5 minutos
  pin: new Limitador({ max: 5, ventanaMs: 5 * MIN, bloqueoMs: 5 * MIN }),
  textoEspera(seg) {
    const m = Math.ceil(seg / 60);
    return m <= 1 ? 'un minuto' : `${m} minutos`;
  },
};
