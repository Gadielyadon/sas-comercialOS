/* ─────────────────────────────────────────────────────────────
   carga-items.js — carga rápida de ítems y buscador de clientes,
   compartido por Presupuestos y Remitos.

   Carga rápida (todo con teclado):
     Cantidad ─Tab→ Producto (buscá o escribí lo que quieras)
       ─Enter→ Precio ─Enter→ se agrega y vuelve a Cantidad.
   Busca a la vez en: Inventario, Catálogo propio y los ítems que
   ya cargaste a mano otras veces (se guardan solos).
───────────────────────────────────────────────────────────── */
(function () {
  const esc = s => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const norm = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
  const fmt = n => '$' + (Number(n) || 0).toLocaleString('es-AR', { maximumFractionDigits: 2 });
  const num = v => { const n = parseFloat(String(v == null ? '' : v).replace(',', '.')); return Number.isFinite(n) ? n : NaN; };

  // ══════════════════════════════════════════════════════════
  // CARGA RÁPIDA
  // opts: { cant, prod, uni, precio, btn, drop, fuentes(): {productos, catalogo, memoria},
  //         precioDe(prod) → número, conPrecio: bool, onAgregar(item), onBorrarMemoria(id) }
  // ══════════════════════════════════════════════════════════
  function CargaRapida(o) {
    const $ = id => document.getElementById(id);
    const eCant = $(o.cant), eProd = $(o.prod), eUni = $(o.uni), ePre = o.precio ? $(o.precio) : null, eBtn = $(o.btn), eDrop = $(o.drop);
    let elegido = null;        // lo que se eligió del buscador (o null = escrito a mano)
    let res = [], idx = -1, timer = null;

    function buscar(q) {
      const f = o.fuentes();
      const t = norm(q);
      if (t.length < 1) return [];
      const palabras = t.split(/\s+/).filter(Boolean);
      const coincide = (...campos) => { const h = norm(campos.join(' ')); return palabras.every(p => h.includes(p)); };
      const empieza = s => norm(s).startsWith(t) ? 0 : 1;
      const out = [];
      (f.productos || []).forEach(p => { if (coincide(p.name, p.sku, p.category)) out.push({ fuente: 'producto', nombre: p.name, sku: p.sku, descripcion: p.category || '', precio: o.precioDe ? o.precioDe(p) : Number(p.precio_presupuesto || 0), unidad: p.unidad || '', extra: 'Stock ' + Number(p.stock || 0), orden: empieza(p.name) }); });
      (f.catalogo || []).forEach(c => { if (coincide(c.nombre, c.descripcion)) out.push({ fuente: 'catalogo', nombre: c.nombre, sku: null, descripcion: c.descripcion || '', precio: Number(c.precio || 0), unidad: AxUnidades.normalizar(c.unidad), id: c.id, orden: empieza(c.nombre) }); });
      const yaNombres = new Set(out.map(x => norm(x.nombre)));
      (f.memoria || []).forEach(m => { if (!yaNombres.has(norm(m.nombre)) && coincide(m.nombre, m.descripcion)) out.push({ fuente: 'memoria', nombre: m.nombre, sku: null, descripcion: m.descripcion || '', precio: m.precio, unidad: m.unidad || '', id: m.id, extra: m.usos > 1 ? 'usado ' + m.usos + ' veces' : '', orden: empieza(m.nombre) }); });
      out.sort((a, b) => a.orden - b.orden);
      return out.slice(0, 12);
    }

    const ETIQ = { producto: ['Inventario', 'ci-b-inv'], catalogo: ['Catálogo', 'ci-b-cat'], memoria: ['Cargado a mano', 'ci-b-mem'] };
    function pintar() {
      if (!res.length) {
        const t = eProd.value.trim();
        eDrop.innerHTML = t ? `<div class="ci-vacio">No está cargado: se agrega como ítem nuevo <b>"${esc(t)}"</b> y queda guardado para la próxima.</div>` : '';
        eDrop.classList.toggle('open', !!t);
        return;
      }
      eDrop.innerHTML = res.map((r, i) => {
        const e = ETIQ[r.fuente];
        const uni = r.unidad ? ' · ' + esc(AxUnidades.nombre(r.unidad, 1)) : '';
        return `<div class="ci-op${i === idx ? ' on' : ''}" data-i="${i}" role="option">
          <div class="ci-op-txt"><div class="ci-op-nom">${esc(r.nombre)}</div>
            <div class="ci-op-meta"><span class="ci-b ${e[1]}">${e[0]}</span>${r.sku ? ' ' + esc(r.sku) : ''}${uni}${r.extra ? ' · ' + esc(r.extra) : ''}</div></div>
          ${o.conPrecio && r.precio != null ? `<div class="ci-op-pre">${fmt(r.precio)}</div>` : ''}
          ${r.fuente === 'memoria' && o.onBorrarMemoria ? `<button type="button" class="ci-op-x" data-borrar="${r.id}" title="Quitar de la lista" aria-label="Quitar ${esc(r.nombre)} de la lista">×</button>` : ''}
        </div>`;
      }).join('');
      eDrop.classList.add('open');
      const on = eDrop.querySelector('.ci-op.on'); if (on) on.scrollIntoView({ block: 'nearest' });
    }
    function cerrar() { eDrop.classList.remove('open'); idx = -1; }

    function elegir(r) {
      elegido = r;
      eProd.value = r.nombre;
      if (r.unidad) eUni.value = AxUnidades.normalizar(r.unidad);
      if (ePre && r.precio != null) ePre.value = r.precio;
      cerrar();
      if (ePre) { ePre.focus(); ePre.select(); } else agregar();
    }

    function agregar() {
      const nombre = eProd.value.trim();
      if (!nombre) { eProd.focus(); return; }
      let cant = num(eCant.value); if (!(cant > 0)) cant = 1;
      const precio = ePre ? num(ePre.value) : NaN;
      const r = elegido && norm(elegido.nombre) === norm(nombre) ? elegido : null;
      o.onAgregar({
        tipo: r ? (r.fuente === 'producto' ? 'producto' : r.fuente === 'catalogo' ? 'servicio' : 'custom') : 'custom',
        sku: r && r.fuente === 'producto' ? r.sku : null,
        nombre,
        descripcion: r ? (r.descripcion || '') : '',
        cantidad: cant,
        precio_unitario: Number.isFinite(precio) ? precio : 0,
        unidad: AxUnidades.normalizar(eUni.value) || null,
      });
      // Lo escrito a mano se suma a la memoria en el momento (el servidor la guarda al grabar)
      if (!r && o.fuentes().memoria) {
        const mem = o.fuentes().memoria;
        const ya = mem.find(m => norm(m.nombre) === norm(nombre));
        if (ya) { if (Number.isFinite(precio)) ya.precio = precio; ya.unidad = AxUnidades.normalizar(eUni.value) || ya.unidad; }
        else mem.unshift({ id: null, nombre, precio: Number.isFinite(precio) ? precio : null, unidad: AxUnidades.normalizar(eUni.value), usos: 1 });
      }
      elegido = null;
      eProd.value = ''; eUni.value = ''; if (ePre) ePre.value = ''; eCant.value = '1';
      cerrar();
      eCant.focus(); eCant.select();
    }

    eCant.addEventListener('focus', () => eCant.select());
    eCant.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); eProd.focus(); } });
    eProd.addEventListener('input', () => {
      elegido = null;
      clearTimeout(timer);
      timer = setTimeout(() => { res = buscar(eProd.value); idx = res.length ? 0 : -1; pintar(); }, 80);
    });
    eProd.addEventListener('keydown', e => {
      const abierto = eDrop.classList.contains('open') && res.length;
      if (e.key === 'ArrowDown' && abierto) { e.preventDefault(); idx = Math.min(idx + 1, res.length - 1); pintar(); }
      else if (e.key === 'ArrowUp' && abierto) { e.preventDefault(); idx = Math.max(idx - 1, 0); pintar(); }
      else if (e.key === 'Enter') {
        e.preventDefault();
        if (abierto && idx >= 0) elegir(res[idx]);
        else if (eProd.value.trim()) { cerrar(); if (ePre) { ePre.focus(); ePre.select(); } else agregar(); }
      }
      else if (e.key === 'Escape') { cerrar(); }
      else if (e.key === 'Tab' && abierto && idx >= 0 && !e.shiftKey && norm(eProd.value) !== norm(res[idx].nombre)) {
        // Tab con una sugerencia marcada: la toma (como en el punto de venta)
        e.preventDefault(); elegir(res[idx]);
      }
    });
    eProd.addEventListener('blur', () => setTimeout(cerrar, 180));
    eDrop.addEventListener('mousedown', e => {
      const x = e.target.closest('[data-borrar]');
      if (x) { e.preventDefault(); e.stopPropagation(); o.onBorrarMemoria(Number(x.dataset.borrar), () => { res = buscar(eProd.value); idx = res.length ? 0 : -1; pintar(); }); return; }
      const op = e.target.closest('.ci-op');
      if (op) { e.preventDefault(); elegir(res[Number(op.dataset.i)]); }
    });
    eUni.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); if (ePre) { ePre.focus(); ePre.select(); } else agregar(); } });
    if (ePre) ePre.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); agregar(); } });
    eBtn.addEventListener('click', agregar);

    return { agregar, foco: () => { eCant.focus(); eCant.select(); } };
  }

  // ══════════════════════════════════════════════════════════
  // BUSCADOR DE CLIENTES (Clientes + nombres usados antes)
  // opts: { buscar, drop, campos: {nombre, cuit, tel, email, direccion, localidad, cond_iva}, idHidden, guardarBox, chip }
  // ══════════════════════════════════════════════════════════
  function BuscaCliente(o) {
    const $ = id => document.getElementById(id);
    const eB = $(o.buscar), eDrop = $(o.drop), eId = $(o.idHidden), eBox = $(o.guardarBox), eChip = $(o.chip);
    const C = {}; Object.entries(o.campos).forEach(([k, id]) => { C[k] = $(id); });
    let lista = [], idx = -1, timer = null, nombreVinculado = '';

    function estado() {
      const vinc = Number(eId.value) > 1;
      const nom = (C.nombre.value || '').trim();
      eChip.style.display = vinc ? 'flex' : 'none';
      if (vinc) eChip.querySelector('[data-nombre]').textContent = nombreVinculado || nom;
      eBox.style.display = !vinc && nom && !/^(sin nombre|consumidor final)$/i.test(nom) ? 'flex' : 'none';
    }
    function pintar() {
      if (!lista.length) { eDrop.innerHTML = eB.value.trim() ? '<div class="ci-vacio">No lo encontré. Completá los datos abajo: se guarda solo en Clientes.</div>' : ''; eDrop.classList.toggle('open', !!eB.value.trim()); return; }
      eDrop.innerHTML = lista.map((c, i) => `<div class="ci-op${i === idx ? ' on' : ''}" data-i="${i}">
        <div class="ci-op-txt"><div class="ci-op-nom">${esc(c.nombre)}</div>
        <div class="ci-op-meta"><span class="ci-b ${c.origen === 'cliente' ? 'ci-b-inv' : 'ci-b-mem'}">${c.origen === 'cliente' ? 'Cliente' : 'De un presupuesto'}</span>${c.documento ? ' ' + esc(c.documento) : ''}${c.localidad ? ' · ' + esc(c.localidad) : ''}</div></div></div>`).join('');
      eDrop.classList.add('open');
    }
    function elegir(c) {
      const set = (k, v) => { if (C[k]) C[k].value = v || (k === 'cond_iva' ? 'Consumidor Final' : ''); };
      set('nombre', c.nombre); set('cuit', c.documento); set('tel', c.telefono); set('email', c.email);
      set('direccion', c.direccion); set('localidad', c.localidad);
      if (C.cond_iva && c.cond_iva) C.cond_iva.value = c.cond_iva;
      eId.value = c.id || '';
      nombreVinculado = c.id ? c.nombre : '';
      eB.value = ''; eDrop.classList.remove('open');
      estado();
      if (o.onElegir) o.onElegir(c);
    }
    eB.addEventListener('input', () => {
      clearTimeout(timer);
      timer = setTimeout(async () => {
        const q = eB.value.trim();
        if (q.length < 2) { lista = []; eDrop.classList.remove('open'); return; }
        try { const r = await fetch('/presupuestos/api/clientes-buscar?q=' + encodeURIComponent(q)); lista = r.ok ? await r.json() : []; } catch (e) { lista = []; }
        idx = lista.length ? 0 : -1; pintar();
      }, 200);
    });
    eB.addEventListener('keydown', e => {
      if (e.key === 'ArrowDown' && lista.length) { e.preventDefault(); idx = Math.min(idx + 1, lista.length - 1); pintar(); }
      else if (e.key === 'ArrowUp' && lista.length) { e.preventDefault(); idx = Math.max(idx - 1, 0); pintar(); }
      else if (e.key === 'Enter') { e.preventDefault(); if (eDrop.classList.contains('open') && idx >= 0 && lista[idx]) elegir(lista[idx]); else { C.nombre.value = C.nombre.value || eB.value; eB.value = ''; eDrop.classList.remove('open'); C.nombre.focus(); estado(); } }
      else if (e.key === 'Escape') eDrop.classList.remove('open');
    });
    eB.addEventListener('blur', () => setTimeout(() => eDrop.classList.remove('open'), 180));
    eDrop.addEventListener('mousedown', e => { const op = e.target.closest('.ci-op'); if (op) { e.preventDefault(); elegir(lista[Number(op.dataset.i)]); } });
    // Si cambian el nombre de un cliente vinculado, deja de estar vinculado (es otro)
    C.nombre.addEventListener('input', () => {
      if (Number(eId.value) > 1 && norm(C.nombre.value) !== norm(nombreVinculado)) { eId.value = ''; nombreVinculado = ''; }
      estado();
    });
    const quitar = eChip.querySelector('[data-quitar]');
    if (quitar) quitar.addEventListener('click', () => { eId.value = ''; nombreVinculado = ''; Object.values(C).forEach(x => { if (x && x.tagName !== 'SELECT') x.value = ''; }); if (C.cond_iva) C.cond_iva.value = 'Consumidor Final'; estado(); eB.focus(); });

    return {
      iniciar(nombreActual) { nombreVinculado = Number(eId.value) > 1 ? (nombreActual || C.nombre.value) : ''; estado(); },
    };
  }

  window.AxCarga = { CargaRapida, BuscaCliente, esc, fmt, num, norm };
})();
