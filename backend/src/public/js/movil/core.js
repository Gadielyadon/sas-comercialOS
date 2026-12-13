/* ══════════════════════════════════════════════════════════════════
   AxSoft · núcleo de las pantallas móviles
   - AX.api        → pedidos al servidor con manejo de errores y sesión
   - AX.fmt        → $ 1.234,56 (igual que el punto de venta)
   - AX.toast      → avisos
   - AX.sheet      → hojas que suben desde abajo (o modal en tablet/PC)
   - AX.precios    → MISMAS reglas del punto de venta: listas
                     (minorista / mayorista / tarjeta), escalones por
                     cantidad y mayorista por cantidad
   - AX.balanza    → códigos de balanza (EAN-13 con precio o peso)
   - AX.scanner    → lector de código de barras con la cámara
   ══════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';
  const AX = window.AX = window.AX || {};

  // ── Formato de plata (idéntico al POS) ──────────────────────────
  AX.fmt = n => '$' + Number(n || 0).toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  AX.fmt0 = n => '$' + Math.round(Number(n || 0)).toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  AX.num = v => { const n = parseFloat(String(v ?? '').replace(/\./g, '').replace(',', '.')); return Number.isFinite(n) ? n : 0; };
  AX.esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  AX.norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
  AX.hoy = () => { const d = new Date(), p = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; };
  AX.sumarDias = (ymd, n) => { const [y, m, d] = ymd.split('-').map(Number); const f = new Date(y, m - 1, d + n), p = x => String(x).padStart(2, '0'); return `${f.getFullYear()}-${p(f.getMonth() + 1)}-${p(f.getDate())}`; };
  AX.fechaLarga = ymd => { try { const [y, m, d] = ymd.split('-').map(Number); return new Date(y, m - 1, d).toLocaleDateString('es-AR', { weekday: 'long', day: 'numeric', month: 'long' }); } catch (_) { return ymd; } };
  AX.uuid = () => (window.crypto && crypto.randomUUID) ? crypto.randomUUID() : 'u' + Date.now().toString(36) + Math.random().toString(36).slice(2, 12);
  AX.tel = t => String(t || '').replace(/[^\d+]/g, '');
  AX.wa = (tel, texto) => {
    let n = String(tel || '').replace(/\D/g, '');
    if (n && !n.startsWith('54') && n.length <= 11) n = '549' + n.replace(/^0/, '').replace(/^15/, '');
    return 'https://wa.me/' + n + (texto ? '?text=' + encodeURIComponent(texto) : '');
  };

  // ── API ─────────────────────────────────────────────────────────
  AX.api = async function (url, opts = {}) {
    const o = { method: opts.method || 'GET', headers: { Accept: 'application/json' }, credentials: 'same-origin' };
    if (opts.body !== undefined) { o.headers['Content-Type'] = 'application/json'; o.body = JSON.stringify(opts.body); }
    const ctl = new AbortController();
    const to = setTimeout(() => ctl.abort(), opts.timeout || 15000);
    o.signal = ctl.signal;
    let r;
    try { r = await fetch(url, o); }
    catch (e) {
      const err = new Error(e.name === 'AbortError' ? 'El servidor no responde. Revisá la conexión.' : 'Sin conexión a internet');
      err.red = true; throw err;
    } finally { clearTimeout(to); }
    if (r.status === 401 || (r.redirected && /\/login/.test(r.url))) {
      const err = new Error('Tu sesión venció. Volvé a iniciar sesión.'); err.sesion = true; err.red = true; throw err;
    }
    const raw = await r.text();
    let data = null;
    try { data = raw ? JSON.parse(raw) : null; } catch (_) { data = null; }
    if (!r.ok) {
      const msg = (data && data.error) || (r.status === 403 ? 'No tenés permiso para esto' : `Error ${r.status}`);
      const err = new Error(msg); err.status = r.status; err.data = data; throw err;
    }
    return data;
  };

  // ── Toast / vibración / sonido ──────────────────────────────────
  let _toastEl, _toastT;
  AX.toast = function (msg, tipo) {
    if (!_toastEl) { _toastEl = document.createElement('div'); _toastEl.className = 'mv-toast'; document.body.appendChild(_toastEl); }
    const ic = { ok: 'bi-check-circle-fill', err: 'bi-x-circle-fill', warn: 'bi-exclamation-triangle-fill' }[tipo] || 'bi-info-circle-fill';
    _toastEl.className = 'mv-toast ' + (tipo || '');
    _toastEl.innerHTML = `<i class="bi ${ic}"></i><span>${AX.esc(msg)}</span>`;
    requestAnimationFrame(() => _toastEl.classList.add('show'));
    clearTimeout(_toastT); _toastT = setTimeout(() => _toastEl.classList.remove('show'), tipo === 'err' ? 4200 : 2400);
  };
  AX.vibrar = (ms = 30) => { try { navigator.vibrate && navigator.vibrate(ms); } catch (_) {} };
  let _actx;
  AX.beep = function (tipo) {
    try {
      _actx = _actx || new (window.AudioContext || window.webkitAudioContext)();
      const o = _actx.createOscillator(), g = _actx.createGain(); o.connect(g); g.connect(_actx.destination);
      const t = _actx.currentTime;
      if (tipo === 'err') { o.type = 'sawtooth'; o.frequency.setValueAtTime(200, t); g.gain.setValueAtTime(.06, t); g.gain.exponentialRampToValueAtTime(.001, t + .25); o.start(); o.stop(t + .25); }
      else if (tipo === 'ok') { [660, 880, 1100].forEach((f, i) => o.frequency.setValueAtTime(f, t + i * .08)); g.gain.setValueAtTime(.08, t); g.gain.exponentialRampToValueAtTime(.001, t + .35); o.start(); o.stop(t + .35); }
      else { o.frequency.setValueAtTime(880, t); o.frequency.setValueAtTime(1100, t + .06); g.gain.setValueAtTime(.08, t); g.gain.exponentialRampToValueAtTime(.001, t + .18); o.start(); o.stop(t + .18); }
    } catch (_) {}
  };

  // ── Botón "atrás" del celular ───────────────────────────────────
  // Mientras haya una hoja o la cámara abierta, hay UNA entrada extra en el
  // historial: el "atrás" del celular cierra lo que está abierto en vez de
  // salir de la pantalla. Al cerrar desde un botón, se quita esa entrada.
  const H = { pushed: false, ignorar: 0 };
  AX._histPush = function () { if (H.pushed) return; try { history.pushState({ mv: 1 }, ''); H.pushed = true; } catch (_) {} };
  AX._histPop = function () { if (!H.pushed) return; H.pushed = false; H.ignorar++; try { history.back(); } catch (_) { H.ignorar--; } };

  // ── Hojas (bottom sheet en celular, modal en tablet/PC) ─────────
  let _bg;
  const _abiertas = [];
  function _fondo() {
    if (_bg) return _bg;
    _bg = document.createElement('div'); _bg.className = 'mv-sheet-bg';
    _bg.addEventListener('click', () => { const s = _abiertas[_abiertas.length - 1]; if (s && !s.dataset.fija) AX.sheet.cerrar(s); });
    document.body.appendChild(_bg);
    return _bg;
  }
  AX.sheet = {
    abrir(el) {
      if (typeof el === 'string') el = document.getElementById(el);
      if (!el || el.classList.contains('open')) return;
      _fondo().classList.add('open');
      el.classList.add('open');
      _abiertas.push(el);
      document.body.style.overflow = 'hidden';
      AX._histPush();
    },
    cerrar(el, desdeHistorial) {
      if (typeof el === 'string') el = document.getElementById(el);
      if (!el || !el.classList.contains('open')) return;
      el.classList.remove('open');
      const i = _abiertas.indexOf(el); if (i >= 0) _abiertas.splice(i, 1);
      if (!_abiertas.length) { _fondo().classList.remove('open'); document.body.style.overflow = ''; }
      // Se quita la entrada del historial recién cuando no queda nada abierto
      // (y en el próximo instante, por si enseguida se abre otra hoja)
      if (!desdeHistorial) setTimeout(() => { if (!_abiertas.length && !(AX.scanner && AX.scanner.abierto)) AX._histPop(); }, 0);
      el.dispatchEvent(new CustomEvent('cerrada'));
    },
    abiertas: () => _abiertas.length,
    cerrarTodas() { [..._abiertas].reverse().forEach(s => AX.sheet.cerrar(s)); },
  };
  window.addEventListener('popstate', () => {
    if (H.ignorar > 0) { H.ignorar--; return; }
    if (!H.pushed) return;
    H.pushed = false;
    if (AX.scanner && AX.scanner.abierto) AX.scanner.cerrar(true);
    else {
      const s = _abiertas[_abiertas.length - 1];
      if (s && s.dataset.fija) { AX._histPush(); return; }    // hojas que no se cierran con "atrás"
      if (s) AX.sheet.cerrar(s, true);
    }
    if (_abiertas.length || (AX.scanner && AX.scanner.abierto)) AX._histPush();
  });
  document.addEventListener('click', e => {
    const b = e.target.closest('[data-cerrar]');
    if (b) AX.sheet.cerrar(b.closest('.mv-sheet'));
  });

  // Pide un dato con una hoja simple (reemplaza prompt(), que en celular se ve mal)
  AX.pedirDato = function ({ titulo, label, valor = '', tipo = 'text', ayuda = '', boton = 'Aceptar', inputmode }) {
    return new Promise(resolve => {
      let s = document.getElementById('mvPedirDato');
      if (!s) {
        s = document.createElement('div'); s.className = 'mv-sheet'; s.id = 'mvPedirDato';
        s.innerHTML = `<div class="mv-sheet-h"><h3></h3><button class="mv-x" data-cerrar><i class="bi bi-x-lg"></i></button></div>
          <div class="mv-sheet-b"><div class="mv-field" style="margin-top:0"><label></label><input class="mv-input"></div><div class="mv-muted ayuda" style="font-size:13px;margin-top:8px"></div></div>
          <div class="mv-sheet-f"><button class="mv-btn pri block ok-btn"></button></div>`;
        document.body.appendChild(s);
      }
      s.querySelector('h3').textContent = titulo || '';
      s.querySelector('label').textContent = label || '';
      s.querySelector('.ayuda').textContent = ayuda || '';
      const inp = s.querySelector('input');
      inp.type = tipo; inp.value = valor; inp.inputMode = inputmode || (tipo === 'number' ? 'decimal' : 'text');
      const btn = s.querySelector('.ok-btn'); btn.textContent = boton;
      let hecho = false;
      const fin = v => { if (hecho) return; hecho = true; resolve(v); };
      btn.onclick = () => { fin(inp.value); AX.sheet.cerrar(s); };
      inp.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); btn.click(); } };
      s.addEventListener('cerrada', () => fin(null), { once: true });
      AX.sheet.abrir(s);
      setTimeout(() => { inp.focus(); inp.select(); }, 260);
    });
  };
  AX.confirmar = function (texto, { titulo = 'Confirmar', si = 'Sí', no = 'Cancelar', peligro = false } = {}) {
    return new Promise(resolve => {
      let s = document.getElementById('mvConfirmar');
      if (!s) {
        s = document.createElement('div'); s.className = 'mv-sheet'; s.id = 'mvConfirmar';
        s.innerHTML = `<div class="mv-sheet-h"><h3></h3></div><div class="mv-sheet-b"><p class="txt" style="margin:0;font-size:16px;line-height:1.5"></p></div>
          <div class="mv-sheet-f mv-btns"><button class="mv-btn no-b"></button><button class="mv-btn si-b"></button></div>`;
        document.body.appendChild(s);
      }
      s.querySelector('h3').textContent = titulo;
      s.querySelector('.txt').textContent = texto;
      const bSi = s.querySelector('.si-b'), bNo = s.querySelector('.no-b');
      bSi.textContent = si; bNo.textContent = no; bSi.className = 'mv-btn si-b ' + (peligro ? 'bad' : 'pri');
      let hecho = false; const fin = v => { if (hecho) return; hecho = true; resolve(v); };
      bSi.onclick = () => { fin(true); AX.sheet.cerrar(s); };
      bNo.onclick = () => { fin(false); AX.sheet.cerrar(s); };
      s.addEventListener('cerrada', () => fin(false), { once: true });
      AX.sheet.abrir(s);
    });
  };

  // ── Precios: mismas reglas que el punto de venta ────────────────
  const LISTAS = {
    minorista: { label: 'Minorista', campo: 'price' },
    mayorista: { label: 'Mayorista', campo: 'price_mayorista' },
    tarjeta:   { label: 'Tarjeta',   campo: 'price_tarjeta' },
  };
  function parseTiers(raw) {
    let t = raw;
    if (typeof t === 'string') { try { t = JSON.parse(t); } catch (_) { return null; } }
    if (!Array.isArray(t) || !t.length) return null;
    const r = t.map(x => ({ min: Number(x.min ?? x.cantidad), price: Number(x.price ?? x.precio) }))
      .filter(x => x.min > 0 && x.price > 0).sort((a, b) => a.min - b.min);
    return r.length ? r : null;
  }
  AX.precios = {
    LISTAS,
    parseTiers,
    // Precio de lista (si el producto no tiene precio en esa lista → precio base)
    deLista(p, lista) {
      // Promo: en la lista normal se cobra el precio de promo (igual que la PC y el catálogo)
      if ((lista || 'minorista') === 'minorista' && Number(p.en_promo) && Number(p.price_promo) > 0) return Number(p.price_promo);
      const campo = (LISTAS[lista] || LISTAS.minorista).campo;
      const v = p[campo];
      return (v && Number(v) > 0) ? Number(v) : Number(p.price);
    },
    // Recalcula el precio unitario de un ítem según la cantidad (escalones / mayorista)
    aplicarCantidad(item) {
      if (item.precioEditado) return;
      const tiers = parseTiers(item.price_tiers);
      if (tiers) {
        const ap = tiers.filter(t => item.qty >= t.min);
        const tier = ap.length ? ap[ap.length - 1] : null;
        item.isMayorista = false; item.isTier = !!tier;
        item.price = tier ? tier.price : item.price_base;
        return;
      }
      if (!item.price_mayorista || !item.qty_mayorista) return;
      const es = item.qty >= item.qty_mayorista;
      if (es) { item.price = item.price_mayorista; item.isMayorista = true; item.isTier = false; }
      else if (item.isMayorista) { item.price = item.price_base; item.isMayorista = false; item.isTier = false; }
    },
    sinStock(p) {
      const libre = Number(p.pesable) || Number(p.venta_sin_stock);
      const hay = (p.hay == null || Number(p.hay) === 1);
      return libre ? !hay : Number(p.stock ?? 0) <= 0;
    },
    textoStock(p) {
      const libre = Number(p.pesable) || Number(p.venta_sin_stock);
      if (libre) return (p.hay == null || Number(p.hay) === 1) ? { t: 'Hay', c: 'ok' } : { t: 'No hay', c: 'bad' };
      const s = Number(p.stock ?? 0);
      return s <= 0 ? { t: 'Sin stock', c: 'bad' } : s <= 5 ? { t: 'Quedan ' + s, c: 'warn' } : { t: 'Stock ' + s, c: 'ok' };
    },
    hintCantidad(p, lista) {
      if (lista !== 'minorista') return '';
      const t = parseTiers(p.price_tiers);
      if (t) return t.map(x => `≥${x.min}u ${AX.fmt(x.price)}`).join(' · ');
      if (p.price_mayorista && Number(p.price_mayorista) > 0 && p.qty_mayorista && Number(p.qty_mayorista) > 1)
        return `≥${Number(p.qty_mayorista)}u ${AX.fmt(Number(p.price_mayorista))} c/u`;
      return '';
    },
  };

  // ── Balanza (EAN-13 con PLU + precio o peso) ────────────────────
  AX.balanza = {
    cfg: { habilitada: false, prefijo: 2, modo: 'precio', digitos_plu: 5 },
    configurar(c) {
      this.cfg = {
        habilitada: String(c.balanza_habilitada || '0') === '1',
        prefijo: parseInt(c.balanza_prefijo, 10) || 2,
        modo: c.balanza_modo || 'precio',
        digitos_plu: parseInt(c.balanza_digitos_plu, 10) || 5,
      };
    },
    decodificar(code) {
      const C = this.cfg;
      if (!C.habilitada || !/^\d{13}$/.test(code || '')) return null;
      if (parseInt(code.charAt(0), 10) !== C.prefijo) return null;
      const d = C.digitos_plu || 5;
      const plu = parseInt(code.slice(1, 1 + d), 10);
      const valor = parseInt(code.slice(7, 12), 10);
      if (isNaN(plu) || isNaN(valor)) return null;
      return { sku: String(plu).padStart(d, '0').slice(-5), precio: C.modo === 'precio' ? valor : null, peso: C.modo === 'peso' ? valor / 1000 : null };
    },
  };

  // ── Catálogo de productos (búsqueda rápida en memoria) ─────────
  AX.catalogo = {
    lista: [], porSku: new Map(),
    async cargar(sucursalId) {
      const data = await AX.api('/api/products' + (sucursalId ? '?sucursal_id=' + sucursalId : ''), { timeout: 25000 });
      this.set(Array.isArray(data) ? data : []);
      return this.lista;
    },
    set(arr) {
      this.lista = arr;
      this.porSku = new Map();
      for (const p of arr) { p._n = AX.norm(p.name + ' ' + p.sku + ' ' + (p.category || '')); this.porSku.set(String(p.sku), p); }
    },
    buscarCodigo(code) {
      const c = String(code || '').trim();
      if (!c) return null;
      return this.porSku.get(c) || this.porSku.get(String(parseInt(c, 10))) || null;
    },
    filtrar(q, cat) {
      const palabras = AX.norm(q).split(/\s+/).filter(Boolean);
      let res = this.lista;
      if (cat) res = res.filter(p => (p.category || '') === cat);
      if (palabras.length) res = res.filter(p => palabras.every(w => p._n.includes(w)));
      return res;
    },
    categorias() {
      const m = new Map();
      for (const p of this.lista) if (p.category) m.set(p.category, (m.get(p.category) || 0) + 1);
      return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([c]) => c);
    },
  };

  // ── Escáner de código de barras con la cámara ──────────────────
  // 1) Usa el lector nativo del navegador (Chrome/Android: rapidísimo)
  // 2) Si no existe (iPhone/Safari), carga ZXing desde el CDN
  // También se puede tipear el código a mano o usar un lector bluetooth.
  const ZXING_URL = 'https://cdn.jsdelivr.net/npm/@zxing/library@0.21.3/umd/index.min.js';
  let _zxingProm = null;
  function cargarZXing() {
    if (window.ZXing) return Promise.resolve(window.ZXing);
    if (_zxingProm) return _zxingProm;
    _zxingProm = new Promise((res, rej) => {
      const s = document.createElement('script'); s.src = ZXING_URL; s.async = true;
      s.onload = () => window.ZXing ? res(window.ZXing) : rej(new Error('No se pudo cargar el lector'));
      s.onerror = () => { _zxingProm = null; rej(new Error('No se pudo cargar el lector (sin internet)')); };
      document.head.appendChild(s);
    });
    return _zxingProm;
  }

  AX.scanner = {
    abierto: false,
    _el: null, _stream: null, _det: null, _zx: null, _raf: 0, _onCode: null, _ultimo: '', _ultimoT: 0, _continuo: false, _torch: false,
    _ui() {
      if (this._el) return this._el;
      const el = document.createElement('div'); el.className = 'mv-scan';
      el.innerHTML = `
        <video playsinline muted autoplay></video>
        <div class="frame"></div><div class="flash"></div>
        <div class="bar">
          <button type="button" data-a="x" aria-label="Cerrar"><i class="bi bi-x-lg"></i></button>
          <div class="t">Escaneá el código</div>
          <button type="button" data-a="torch" aria-label="Linterna" style="display:none"><i class="bi bi-lightning-charge-fill"></i></button>
          <button type="button" data-a="cam" aria-label="Cambiar cámara"><i class="bi bi-arrow-repeat"></i></button>
        </div>
        <div class="msg">Apuntá al código de barras</div>
        <form class="last"><input type="text" inputmode="numeric" placeholder="O escribí el código" autocomplete="off"><button type="submit">OK</button></form>`;
      document.body.appendChild(el);
      el.querySelector('[data-a=x]').onclick = () => this.cerrar();
      el.querySelector('[data-a=torch]').onclick = () => this._toggleTorch();
      el.querySelector('[data-a=cam]').onclick = () => { this._frontal = !this._frontal; this._iniciar(); };
      el.querySelector('form').onsubmit = e => { e.preventDefault(); const i = el.querySelector('form input'); const v = i.value.trim(); if (v) { i.value = ''; this._detectado(v, true); } };
      this._el = el;
      return el;
    },
    async abrir(onCode, { continuo = false, titulo } = {}) {
      this._onCode = onCode; this._continuo = continuo;
      const el = this._ui();
      el.querySelector('.t').textContent = titulo || (continuo ? 'Escaneá los productos' : 'Escaneá el código');
      el.classList.add('open'); this.abierto = true;
      AX._histPush();
      if (!window.isSecureContext || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        this._msg('La cámara solo funciona con conexión segura (https). Podés escribir el código abajo.');
        return;
      }
      await this._iniciar();
    },
    _msg(t) { if (this._el) this._el.querySelector('.msg').textContent = t; },
    async _iniciar() {
      this._parar(false);
      const video = this._el.querySelector('video');
      this._msg('Abriendo la cámara…');
      try {
        this._stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: { facingMode: this._frontal ? 'user' : { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
        });
      } catch (e) {
        this._msg(e && e.name === 'NotAllowedError'
          ? 'No diste permiso para usar la cámara. Habilitalo en el candado de la barra de direcciones.'
          : 'No se pudo abrir la cámara. Podés escribir el código abajo.');
        return;
      }
      if (!this.abierto) { this._parar(false); return; }
      video.srcObject = this._stream;
      try { await video.play(); } catch (_) {}
      // Linterna (si el celular la tiene)
      try {
        const track = this._stream.getVideoTracks()[0];
        const caps = track.getCapabilities ? track.getCapabilities() : {};
        this._el.querySelector('[data-a=torch]').style.display = caps.torch ? '' : 'none';
        if (caps.focusMode && caps.focusMode.includes('continuous')) track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(() => {});
      } catch (_) {}
      this._msg('Apuntá al código de barras');

      let nativo = false;
      if ('BarcodeDetector' in window) {
        try {
          const soportados = await window.BarcodeDetector.getSupportedFormats();
          const quiero = ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39', 'code_93', 'itf', 'codabar', 'qr_code'].filter(f => soportados.includes(f));
          if (quiero.length) { this._det = new window.BarcodeDetector({ formats: quiero }); nativo = true; }
        } catch (_) { nativo = false; }
      }
      if (nativo) {
        const loop = async () => {
          if (!this.abierto || !this._det) return;
          if (video.readyState >= 2) {
            try {
              const codes = await this._det.detect(video);
              if (codes && codes.length) this._detectado(codes[0].rawValue);
            } catch (_) {}
          }
          this._raf = setTimeout(loop, 120);
        };
        loop();
        return;
      }
      // Alternativa: ZXing (iPhone, Firefox, PCs)
      try {
        const ZX = await cargarZXing();
        if (!this.abierto) return;
        const hints = new Map();
        hints.set(ZX.DecodeHintType.POSSIBLE_FORMATS, [ZX.BarcodeFormat.EAN_13, ZX.BarcodeFormat.EAN_8, ZX.BarcodeFormat.UPC_A, ZX.BarcodeFormat.UPC_E,
          ZX.BarcodeFormat.CODE_128, ZX.BarcodeFormat.CODE_39, ZX.BarcodeFormat.ITF, ZX.BarcodeFormat.CODABAR, ZX.BarcodeFormat.QR_CODE]);
        hints.set(ZX.DecodeHintType.TRY_HARDER, true);
        this._zx = new ZX.MultiFormatReader();
        this._zx.setHints(hints);
        // Usamos el video que ya está andando: decodifica cuadro por cuadro
        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        const loop = () => {
          if (!this.abierto || !this._zx) return;
          if (video.readyState >= 2 && video.videoWidth) {
            // Solo la franja central (más rápido y más preciso)
            const vw = video.videoWidth, vh = video.videoHeight;
            const w = Math.round(vw * .8), h = Math.round(vh * .45);
            canvas.width = w; canvas.height = h;
            ctx.drawImage(video, (vw - w) / 2, (vh - h) / 2, w, h, 0, 0, w, h);
            try {
              const lum = new ZX.HTMLCanvasElementLuminanceSource(canvas);
              const bmp = new ZX.BinaryBitmap(new ZX.HybridBinarizer(lum));
              const res = this._zx.decode(bmp);
              if (res) this._detectado(res.getText());
            } catch (_) { /* no encontró código en este cuadro */ }
          }
          this._raf = setTimeout(loop, 160);
        };
        loop();
      } catch (e) {
        this._msg('Este navegador no puede leer códigos con la cámara. Escribilo abajo o usá Chrome.');
      }
    },
    _detectado(code, manual) {
      code = String(code || '').trim();
      if (!code) return;
      const ahora = Date.now();
      if (!manual && code === this._ultimo && ahora - this._ultimoT < 1800) return;   // mismo código seguido
      this._ultimo = code; this._ultimoT = ahora;
      AX.vibrar(40);
      const f = this._el.querySelector('.flash'); f.classList.add('on'); setTimeout(() => f.classList.remove('on'), 180);
      const cb = this._onCode;
      if (!this._continuo) this.cerrar();
      else this._msg('Leído: ' + code);
      try { cb && cb(code); } catch (e) { console.error(e); }
    },
    async _toggleTorch() {
      try {
        const track = this._stream.getVideoTracks()[0];
        this._torch = !this._torch;
        await track.applyConstraints({ advanced: [{ torch: this._torch }] });
        this._el.querySelector('[data-a=torch]').classList.toggle('on', this._torch);
      } catch (_) {}
    },
    _parar() {
      clearTimeout(this._raf); this._raf = 0;
      this._det = null;
      if (this._zx) { try { this._zx.reset(); } catch (_) {} this._zx = null; }
      if (this._stream) { this._stream.getTracks().forEach(t => t.stop()); this._stream = null; }
      this._torch = false;
    },
    cerrar(desdeHistorial) {
      if (!this.abierto) return;
      this.abierto = false;
      this._parar();
      if (this._el) this._el.classList.remove('open');
      if (!desdeHistorial && !AX.sheet.abiertas()) setTimeout(() => { if (!AX.sheet.abiertas() && !this.abierto) AX._histPop(); }, 0);
    },
  };

  // Cerrar la cámara si la pantalla pasa a segundo plano
  document.addEventListener('visibilitychange', () => { if (document.hidden && AX.scanner.abierto) AX.scanner.cerrar(); });

  // ── Lector bluetooth / USB (teclado): ráfaga de teclas + Enter ──
  AX.escucharLector = function (cb) {
    let buf = '', t0 = 0;
    document.addEventListener('keydown', e => {
      const tag = (e.target && e.target.tagName) || '';
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;   // ya lo maneja el buscador
      const ahora = Date.now();
      if (ahora - t0 > 60) buf = '';
      t0 = ahora;
      if (e.key === 'Enter') { if (buf.length >= 4) { cb(buf); e.preventDefault(); } buf = ''; return; }
      if (e.key.length === 1) buf += e.key;
    });
  };
})();
