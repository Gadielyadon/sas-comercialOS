/* padron.js — Autocompleta datos del cliente consultando el padrón de ARCA.
 * Uso:  AxPadron.auto({ doc: 'idInputDocumento', nombre: 'idInputNombre', onResultado: function (d) {...} });
 * Se activa solo al escribir un DNI (7-8 dígitos) o un CUIT (11 dígitos). Si ARCA no responde,
 * el formulario sigue funcionando a mano. */
(function () {
  var COLOR_OK = '#16a34a', COLOR_AVISO = '#ea580c', COLOR_NEUTRO = 'var(--text-muted)';
  var cache = {};

  function digitos(v) { return String(v || '').replace(/\D/g, ''); }

  function esDocBuscable(d) { return d.length === 7 || d.length === 8 || d.length === 11; }

  function crearEstado(input) {
    var div = document.createElement('div');
    div.className = 'padron-estado';
    div.style.cssText = 'font-size:12.5px;margin-top:4px;line-height:1.35;min-height:0;';
    input.insertAdjacentElement('afterend', div);
    return div;
  }

  function pintar(div, texto, color) {
    div.textContent = texto || '';
    div.style.color = color || COLOR_NEUTRO;
  }

  function formatearCuit(c) {
    c = digitos(c);
    return c.length === 11 ? c.slice(0, 2) + '-' + c.slice(2, 10) + '-' + c.slice(10) : c;
  }

  function enlazar(cfg) {
    var inDoc = document.getElementById(cfg.doc);
    if (!inDoc || inDoc.dataset.padronListo === '1') return;
    inDoc.dataset.padronListo = '1';
    var inNombre = cfg.nombre ? document.getElementById(cfg.nombre) : null;
    var estado = crearEstado(inDoc);
    var timer = null;
    var ultimo = '';

    if (inNombre) {
      // Si la persona escribe el nombre a mano, no se lo pisa más
      inNombre.addEventListener('input', function (ev) {
        if (ev.isTrusted) inNombre.dataset.padronAuto = '';
      });
    }

    function aplicar(d) {
      if (inNombre && d.nombre) {
        var actual = (inNombre.value || '').trim();
        if (!actual || actual === 'Consumidor Final' || inNombre.dataset.padronAuto === '1') {
          inNombre.value = d.nombre;
          inNombre.dataset.padronAuto = '1';
        }
      }
      // Si se buscó por DNI y el comprobante necesita CUIT, se reemplaza por el CUIT encontrado
      if (d.esDni && d.tipoSugerido === 'A' && d.cuit) inDoc.value = formatearCuit(d.cuit);
      if (typeof cfg.onResultado === 'function') cfg.onResultado(d);
    }

    function consultar() {
      var d = digitos(inDoc.value);
      if (!esDocBuscable(d)) { pintar(estado, ''); ultimo = ''; return; }
      if (d === ultimo) return;
      ultimo = d;

      if (cache[d]) { mostrar(cache[d]); return; }
      pintar(estado, 'Buscando en ARCA…', COLOR_NEUTRO);
      fetch('/afip/padron/' + d)
        .then(function (r) { return r.json(); })
        .then(function (r) {
          if (r && (r.ok || r.motivo === 'no_encontrado')) cache[d] = r;
          if (digitos(inDoc.value) !== d) return; // cambió mientras buscaba
          mostrar(r);
        })
        .catch(function () { pintar(estado, ''); });
    }

    function mostrar(r) {
      if (r && r.ok) {
        cache[r.doc] = r; cache[r.cuit] = r;
        var extra = r.condicionIva + (r.activo === false ? ' · CUIT inactivo' : '');
        pintar(estado, '✓ ' + r.nombre + ' — ' + extra, r.activo === false ? COLOR_AVISO : COLOR_OK);
        aplicar(r);
        return;
      }
      var motivo = r && r.motivo;
      if (motivo === 'desactivado' || motivo === 'sin_conexion') { pintar(estado, ''); return; }
      if (motivo === 'no_encontrado') { pintar(estado, (r.mensaje || 'No se encontró en ARCA') + ' Completá los datos a mano.', COLOR_AVISO); return; }
      pintar(estado, (r && r.mensaje) || 'No se pudo consultar ARCA. Completá los datos a mano.', COLOR_AVISO);
    }

    inDoc.addEventListener('input', function () {
      clearTimeout(timer);
      timer = setTimeout(consultar, 600);
    });
    inDoc.addEventListener('blur', function () { clearTimeout(timer); consultar(); });
    inDoc.addEventListener('change', consultar);
    // Por si el campo ya viene cargado (por ejemplo, desde el historial)
    if (esDocBuscable(digitos(inDoc.value))) setTimeout(consultar, 300);
  }

  // Arma el objeto "cliente" que espera POST /afip/emitir
  function cliente(docRaw, nombre) {
    var d = digitos(docRaw);
    var o = { cuit: null, nombre: (nombre || '').trim() || 'Consumidor Final' };
    if (d.length === 11) o.cuit = d;
    else if (d.length === 7 || d.length === 8) o.dni = d;
    else if (d.length > 0) o.cuit = d; // largo inválido: que el servidor avise
    var r = cache[d];
    if (r && r.ok && r.condicionIva) o.condicion_iva = r.condicionIva;
    return o;
  }

  window.AxPadron = {
    auto: function (cfg) {
      if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { enlazar(cfg); });
      else enlazar(cfg);
    },
    refrescar: function (docId) {
      var el = document.getElementById(docId);
      if (el) el.dispatchEvent(new Event('change'));
    },
    cliente: cliente,
    formatearCuit: formatearCuit,
  };
})();
