/* ─────────────────────────────────────────────────────────────
   compartir-pdf.js — bajar o compartir un PDF del sistema.
   En el celular, "Compartir" abre la hoja de compartir del
   teléfono (WhatsApp, mail, Drive…) con el PDF adjunto.
   Si el navegador no lo permite, lo descarga.
   Uso: AxPdf.descargar('/presupuestos/pdf/12', 'Presupuesto Juan P-0012.pdf')
        AxPdf.compartir(url, nombre, 'Te paso el presupuesto')
───────────────────────────────────────────────────────────── */
(function () {
  function aviso(msg) {
    if (window.showToast) return window.showToast(msg, 'error');
    if (window.axToast) return window.axToast(msg, 'error');
    alert(msg);
  }

  async function traer(url) {
    const r = await fetch(url, { credentials: 'same-origin' });
    if (!r.ok) throw new Error('No se pudo generar el PDF');
    return r.blob();
  }

  function bajarBlob(blob, nombre) {
    const u = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = u; a.download = nombre; a.rel = 'noopener';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(u), 60000);
  }

  function puedeCompartirArchivos() {
    try {
      return !!(navigator.canShare && navigator.share &&
        navigator.canShare({ files: [new File([new Blob(['x'], { type: 'application/pdf' })], 'x.pdf', { type: 'application/pdf' })] }));
    } catch (e) { return false; }
  }

  async function conEspera(btn, fn) {
    const txt = btn ? btn.innerHTML : '';
    if (btn) { btn.disabled = true; btn.innerHTML = '<i class="bi bi-hourglass-split"></i> Preparando…'; }
    try { await fn(); }
    catch (e) { if (e && e.name !== 'AbortError') aviso(e.message || 'No se pudo generar el PDF'); }
    finally { if (btn) { btn.disabled = false; btn.innerHTML = txt; } }
  }

  window.AxPdf = {
    puedeCompartir: puedeCompartirArchivos,
    descargar(url, nombre, btn) {
      return conEspera(btn, async () => bajarBlob(await traer(url), nombre));
    },
    compartir(url, nombre, texto, btn) {
      return conEspera(btn, async () => {
        const blob = await traer(url);
        const file = new File([blob], nombre, { type: 'application/pdf' });
        if (puedeCompartirArchivos() && navigator.canShare({ files: [file] })) {
          await navigator.share({ files: [file], title: nombre.replace(/\.pdf$/i, ''), text: texto || '' });
        } else {
          bajarBlob(blob, nombre);
        }
      });
    },
    // Muestra los botones "Compartir" solo donde el teléfono lo permite
    prepararBotones() {
      const si = puedeCompartirArchivos();
      document.querySelectorAll('[data-solo-compartir]').forEach(b => { b.style.display = si ? '' : 'none'; });
    },
  };
  document.addEventListener('DOMContentLoaded', () => window.AxPdf.prepararBotones());
})();
