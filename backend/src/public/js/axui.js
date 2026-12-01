/* AxSoft UI — avisos (toast), avisos con acción ("Deshacer") y diálogos de confirmación propios.
   Reemplaza a alert() y confirm() del navegador.
     axToast(mensaje, tipo?, opciones?)   tipo: 'success' | 'error' | 'warn' | 'info'
         opciones: { duration, actionText, onAction, onTimeout }
     axAlert(mensaje)                     aviso rápido (elige solo si es error o advertencia)
     axConfirm(mensaje, opciones?)        → Promise<boolean>   opciones: { title, okText, cancelText, danger }
*/
(function () {
  if (window.axui) return;
  window.axui = true;

  var css =
    '#axToasts{position:fixed;top:72px;right:18px;z-index:10100;display:flex;flex-direction:column;gap:8px;align-items:flex-end;pointer-events:none;max-width:calc(100vw - 24px);}' +
    '.ax-toast{pointer-events:auto;display:flex;align-items:center;gap:10px;min-width:260px;max-width:440px;padding:11px 12px 11px 14px;border-radius:12px;background:var(--bg-surface,#fff);color:var(--text-primary,#111);border:1px solid var(--border-color,#e5e7eb);border-left:4px solid #10b981;box-shadow:0 10px 30px rgba(0,0,0,.2);font-size:14px;line-height:1.35;opacity:0;transform:translateX(24px);transition:opacity .18s,transform .18s;}' +
    '.ax-toast.in{opacity:1;transform:none;}' +
    '.ax-toast i.bi{font-size:18px;flex-shrink:0;color:#10b981;}' +
    '.ax-toast.ax-error{border-left-color:#dc2626;}.ax-toast.ax-error i.bi{color:#dc2626;}' +
    '.ax-toast.ax-warn{border-left-color:#d97706;}.ax-toast.ax-warn i.bi{color:#d97706;}' +
    '.ax-toast.ax-info{border-left-color:var(--color-primary,#1B4FD8);}.ax-toast.ax-info i.bi{color:var(--color-primary,#1B4FD8);}' +
    '.ax-toast-msg{flex:1;white-space:pre-line;word-break:break-word;}' +
    '.ax-toast-act{border:none;background:rgba(27,79,216,.12);color:var(--color-primary,#1B4FD8);font-weight:700;font-size:13.5px;padding:6px 12px;border-radius:8px;cursor:pointer;font-family:inherit;white-space:nowrap;}' +
    '.ax-toast-act:hover{background:var(--color-primary,#1B4FD8);color:#fff;}' +
    '.ax-toast-x{border:none;background:none;color:var(--text-muted,#9ca3af);font-size:20px;line-height:1;cursor:pointer;padding:0 2px;}' +
    '.ax-toast-x:hover{color:var(--text-primary,#111);}' +
    '.ax-ov{position:fixed;inset:0;background:rgba(15,23,42,.55);display:flex;align-items:center;justify-content:center;z-index:10200;opacity:0;transition:opacity .15s;padding:16px;}' +
    '.ax-ov.in{opacity:1;}' +
    '.ax-dlg{width:100%;max-width:440px;background:var(--bg-surface,#fff);color:var(--text-primary,#111);border:1px solid var(--border-color,#e5e7eb);border-radius:16px;box-shadow:0 24px 70px rgba(0,0,0,.35);padding:20px 22px;transform:scale(.96);transition:transform .15s;}' +
    '.ax-ov.in .ax-dlg{transform:none;}' +
    '.ax-dlg-h{display:flex;align-items:center;gap:10px;margin-bottom:10px;font-size:17px;font-weight:700;}' +
    '.ax-dlg-h i.bi{font-size:22px;color:var(--color-primary,#1B4FD8);}' +
    '.ax-dlg.ax-danger .ax-dlg-h i.bi{color:#dc2626;}' +
    '.ax-dlg-m{font-size:14.5px;line-height:1.5;color:var(--text-secondary,#4b5563);white-space:pre-line;max-height:50vh;overflow:auto;margin-bottom:18px;}' +
    '.ax-dlg-f{display:flex;gap:10px;justify-content:flex-end;}' +
    '.ax-btn{padding:10px 18px;border-radius:10px;border:1.5px solid var(--border-color,#e5e7eb);background:transparent;color:var(--text-primary,#111);font-size:14.5px;font-weight:700;cursor:pointer;font-family:inherit;}' +
    '.ax-btn:hover{border-color:var(--color-primary,#1B4FD8);}' +
    '.ax-btn.ax-ok{background:var(--color-primary,#1B4FD8);border-color:var(--color-primary,#1B4FD8);color:#fff;}' +
    '.ax-dlg.ax-danger .ax-btn.ax-ok{background:#dc2626;border-color:#dc2626;}' +
    '.ax-btn:focus-visible{outline:3px solid rgba(27,79,216,.35);outline-offset:2px;}' +
    '@media (max-width:600px){#axToasts{top:64px;right:12px;left:12px;align-items:stretch;}.ax-toast{max-width:none;}}';
  var st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);

  var ICONS = { success: 'bi-check-circle-fill', error: 'bi-x-circle-fill', warn: 'bi-exclamation-triangle-fill', info: 'bi-info-circle-fill' };
  var stack = null;
  function getStack() {
    if (!stack || !stack.isConnected) { stack = document.createElement('div'); stack.id = 'axToasts'; document.body.appendChild(stack); }
    return stack;
  }
  function norm(t) { if (t === 'warning') return 'warn'; return ICONS[t] ? t : 'success'; }

  function toast(msg, type, opts) {
    opts = opts || {}; type = norm(type);
    var el = document.createElement('div');
    el.className = 'ax-toast ax-' + type;
    el.setAttribute('role', type === 'error' ? 'alert' : 'status');
    var ic = document.createElement('i'); ic.className = 'bi ' + ICONS[type]; el.appendChild(ic);
    var tx = document.createElement('span'); tx.className = 'ax-toast-msg'; tx.textContent = String(msg == null ? '' : msg); el.appendChild(tx);
    var closed = false, timer = null;
    function close(viaAction) {
      if (closed) return; closed = true; clearTimeout(timer);
      el.classList.remove('in'); setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, 200);
      if (!viaAction && opts.onTimeout) { try { opts.onTimeout(); } catch (e) { console.error(e); } }
    }
    if (opts.actionText) {
      var b = document.createElement('button'); b.type = 'button'; b.className = 'ax-toast-act'; b.textContent = opts.actionText;
      b.onclick = function () { if (closed) return; var cb = opts.onAction; close(true); if (cb) { try { cb(); } catch (e) { console.error(e); } } };
      el.appendChild(b);
    }
    var x = document.createElement('button'); x.type = 'button'; x.className = 'ax-toast-x'; x.setAttribute('aria-label', 'Cerrar'); x.innerHTML = '&times;';
    x.onclick = function () { close(false); }; el.appendChild(x);
    getStack().appendChild(el);
    requestAnimationFrame(function () { el.classList.add('in'); });
    var dur = opts.duration != null ? opts.duration : (type === 'error' ? 6000 : 3500);
    timer = setTimeout(function () { close(false); }, dur);
    return { close: function () { close(false); } };
  }

  function alertLike(msg) {
    var m = String(msg == null ? '' : msg);
    var t = /^✅/.test(m) && !/❌/.test(m) ? 'success' : (/error|no se pudo|fall|sin conexi|❌|inválid|no existe/i.test(m) ? 'error' : 'warn');
    return toast(m, t);
  }

  function confirmDlg(message, o) {
    o = o || {};
    return new Promise(function (resolve) {
      var ov = document.createElement('div'); ov.className = 'ax-ov';
      var dlg = document.createElement('div'); dlg.className = 'ax-dlg' + (o.danger ? ' ax-danger' : '');
      dlg.setAttribute('role', 'dialog'); dlg.setAttribute('aria-modal', 'true');
      var h = document.createElement('div'); h.className = 'ax-dlg-h';
      var ic = document.createElement('i'); ic.className = 'bi ' + (o.danger ? 'bi-exclamation-triangle-fill' : 'bi-question-circle-fill'); h.appendChild(ic);
      var ti = document.createElement('span'); ti.textContent = o.title || 'Confirmar'; h.appendChild(ti);
      var m = document.createElement('div'); m.className = 'ax-dlg-m'; m.textContent = String(message == null ? '' : message);
      var f = document.createElement('div'); f.className = 'ax-dlg-f';
      var bc = document.createElement('button'); bc.type = 'button'; bc.className = 'ax-btn ax-cancel'; bc.textContent = o.cancelText || 'Cancelar';
      var bo = document.createElement('button'); bo.type = 'button'; bo.className = 'ax-btn ax-ok'; bo.textContent = o.okText || 'Aceptar';
      f.appendChild(bc); f.appendChild(bo);
      dlg.appendChild(h); dlg.appendChild(m); dlg.appendChild(f); ov.appendChild(dlg);
      var finished = false;
      function done(v) {
        if (finished) return; finished = true;
        document.removeEventListener('keydown', onKey, true);
        ov.classList.remove('in'); setTimeout(function () { if (ov.parentNode) ov.parentNode.removeChild(ov); }, 160);
        resolve(v);
      }
      function onKey(e) {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(false); }
        else if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); done(document.activeElement === bc ? false : true); }
      }
      document.addEventListener('keydown', onKey, true);
      bc.onclick = function () { done(false); }; bo.onclick = function () { done(true); };
      ov.addEventListener('mousedown', function (e) { if (e.target === ov) done(false); });
      document.body.appendChild(ov);
      requestAnimationFrame(function () { ov.classList.add('in'); });
      setTimeout(function () { (o.danger ? bc : bo).focus(); }, 30);
    });
  }

  // Para formularios con onsubmit="return axConfirmForm(event, 'mensaje', opciones)": pregunta y recién ahí envía
  function confirmForm(ev, message, o) {
    if (ev && ev.preventDefault) ev.preventDefault();
    var form = ev && (ev.target && ev.target.tagName === 'FORM' ? ev.target : (ev.target && ev.target.form) || null);
    confirmDlg(message, o).then(function (ok) { if (ok && form) form.submit(); });
    return false;
  }

  window.axToast = toast;
  window.axConfirmForm = confirmForm;
  window.axAlert = alertLike;
  window.axConfirm = confirmDlg;
  // Las pantallas que no definen su propio showToast usan este
  if (typeof window.showToast !== 'function') window.showToast = function (m, t) { return toast(m, t); };
})();
