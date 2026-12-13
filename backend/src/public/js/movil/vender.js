/* ══════════════════════════════════════════════════════════════════
   AxSoft · Vender / Tomar pedido / Consultar precio desde el celular
   Usa la misma API y las mismas reglas que el punto de venta de la PC:
   POST /api/sales con el mismo formato, así caja, stock, cuenta
   corriente, auditoría y AFIP funcionan exactamente igual.
   ══════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';
  const M = window.MV;
  // Si la pantalla se abrió desde la copia guardada sin internet, los datos vienen solo en la URL
  try {
    const qs = new URLSearchParams(location.search);
    if (!M.pedidoId && qs.get('pedido') && M.modo === 'venta') M.pedidoId = Number(qs.get('pedido')) || null;
    if (!M.editarId && qs.get('editar') && M.modo === 'pedido') M.editarId = Number(qs.get('editar')) || null;
    if (!M.clienteInicial && qs.get('cliente') && M.modo === 'pedido') M.clienteInicial = Number(qs.get('cliente')) || null;
  } catch (_) {}
  const $ = id => document.getElementById(id);
  const fmt = AX.fmt, esc = AX.esc;
  const VENTA = M.modo === 'venta', PEDIDO = M.modo === 'pedido', CONSULTA = M.modo === 'consulta';

  const S = {
    lista: 'minorista', cart: [], cliente: null, clientes: null, cat: '', q: '', limite: 60,
    pedido: null,          // pedido que se está entregando (modo venta)
    editando: null,        // pedido que se está editando (modo pedido)
    pagos: [], pago: null, ultima: null, enviando: false, zonaCli: '',
  };
  const KEY = 'ax_mv_borrador_' + M.modo;
  const KEY_PED_PEND = 'ax_mv_pedidos_pendientes';

  AX.balanza.configurar(M.cfg);

  // ════════════════════════════════════════════════════════════════
  // PRODUCTOS
  // ════════════════════════════════════════════════════════════════
  async function cargarCatalogo() {
    try {
      await AX.catalogo.cargar(M.sucursalId);
      pintarCategorias();
      render();
    } catch (e) {
      $('prods').innerHTML = `<div class="mv-empty"><i class="bi bi-wifi-off"></i>${esc(e.message)}<br><br>
        <button class="mv-btn sm" onclick="location.reload()"><i class="bi bi-arrow-clockwise"></i> Reintentar</button></div>`;
      if (e.sesion) setTimeout(() => location.href = '/login', 1500);
    }
  }

  function pintarCategorias() {
    const cats = AX.catalogo.categorias();
    const el = $('cats');
    if (!cats.length) { el.style.display = 'none'; return; }
    el.innerHTML = `<button class="mv-chip on" data-cat="">Todos</button>` + cats.map(c => `<button class="mv-chip" data-cat="${esc(c)}">${esc(c)}</button>`).join('');
  }
  $('cats').addEventListener('click', e => {
    const b = e.target.closest('[data-cat]'); if (!b) return;
    S.cat = b.dataset.cat; S.limite = 60;
    $('cats').querySelectorAll('.mv-chip').forEach(x => x.classList.toggle('on', x === b));
    render();
  });

  function enCarrito(sku) { return S.cart.find(i => i.sku === sku); }

  function htmlProd(p) {
    const precio = AX.precios.deLista(p, S.lista);
    const st = AX.precios.textoStock(p);
    const sin = AX.precios.sinStock(p);
    const it = !CONSULTA && enCarrito(p.sku);
    const hint = AX.precios.hintCantidad(p, S.lista);
    const esPromo = p.en_promo && p.price_promo && S.lista === 'minorista';
    const especial = S.lista !== 'minorista' && Number(p[AX.precios.LISTAS[S.lista].campo]) > 0;
    const img = p.imagen ? `<img src="${esc(p.imagen)}" alt="" loading="lazy" onerror="this.remove()">` : '<i class="bi bi-box-seam"></i>';
    return `<div class="mv-prod ${it ? 'in' : ''} ${sin && VENTA ? 'off' : ''}" data-sku="${esc(p.sku)}">
      ${it ? `<span class="mv-qbadge">${fmtQ(it.qty)}</span>` : ''}
      <div class="mv-thumb">${img}</div>
      <div class="info">
        <div class="nm">${esc(p.name)}</div>
        <div class="meta"><span class="mv-badge ${st.c}">${st.t}</span>${esPromo ? '<span class="mv-badge warn">Promo</span>' : ''}${especial ? `<span class="mv-badge violet">${AX.precios.LISTAS[S.lista].label}</span>` : ''}<span>${esc(p.sku)}</span></div>
        ${hint ? `<div class="meta" style="color:#0f766e;font-weight:700">${esc(hint)}</div>` : ''}
      </div>
      <div class="pr">${especial ? `<s>${fmt(p.price)}</s>` : ''}<b>${fmt(precio)}</b>
        ${it ? `<div class="mv-step" style="margin-top:6px" data-stop><button data-act="menos" aria-label="Menos"><i class="bi bi-dash"></i></button><button data-act="mas" aria-label="Más"><i class="bi bi-plus"></i></button></div>` : ''}
      </div>
    </div>`;
  }
  const fmtQ = q => (Math.round(Number(q) * 1000) / 1000).toString().replace('.', ',');

  function render() {
    const res = AX.catalogo.filtrar(S.q, S.cat);
    const el = $('prods');
    if (!AX.catalogo.lista.length) { el.innerHTML = `<div class="mv-empty"><i class="bi bi-box-seam"></i>No hay productos cargados</div>`; $('masWrap').innerHTML = ''; return; }
    if (!res.length) {
      el.innerHTML = `<div class="mv-empty"><i class="bi bi-search"></i>No se encontró "${esc(S.q)}"</div>`;
      $('masWrap').innerHTML = ''; return;
    }
    el.innerHTML = res.slice(0, S.limite).map(htmlProd).join('');
    $('masWrap').innerHTML = res.length > S.limite
      ? `<button class="mv-btn sm" id="btnMas">Mostrar más (${res.length - S.limite})</button>` : '';
    const bm = $('btnMas'); if (bm) bm.onclick = () => { S.limite += 80; render(); };
  }
  function refrescarCard(sku) {
    const el = $('prods').querySelector(`[data-sku="${CSS.escape(sku)}"]`);
    const p = AX.catalogo.porSku.get(sku);
    if (el && p) { const tmp = document.createElement('div'); tmp.innerHTML = htmlProd(p); el.replaceWith(tmp.firstElementChild); }
  }

  $('prods').addEventListener('click', e => {
    const card = e.target.closest('.mv-prod'); if (!card) return;
    const sku = card.dataset.sku;
    const p = AX.catalogo.porSku.get(sku); if (!p) return;
    const act = e.target.closest('[data-act]');
    if (act) {
      e.stopPropagation();
      const it = enCarrito(sku);
      if (act.dataset.act === 'mas') agregar(p, 1);
      else if (it) setQty(sku, it.qty - 1);
      return;
    }
    if (CONSULTA) { detalle(p); return; }
    agregar(p, 1);
  });
  // Mantener apretado → ficha del producto
  $('prods').addEventListener('contextmenu', e => {
    const card = e.target.closest('.mv-prod'); if (!card) return;
    e.preventDefault();
    const p = AX.catalogo.porSku.get(card.dataset.sku); if (p) detalle(p);
  });

  // ── Buscador ──────────────────────────────────────────────────
  const q = $('q');
  let _qT;
  q.addEventListener('input', () => {
    $('qClear').style.display = q.value ? 'block' : 'none';
    clearTimeout(_qT); _qT = setTimeout(() => { S.q = q.value; S.limite = 60; render(); }, 120);
  });
  q.addEventListener('keydown', e => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const v = q.value.trim(); if (!v) return;
    if (procesarCodigo(v, true)) { q.value = ''; S.q = ''; $('qClear').style.display = 'none'; render(); return; }
    const res = AX.catalogo.filtrar(v, S.cat);
    if (res.length === 1 && !CONSULTA) { agregar(res[0], 1); q.value = ''; S.q = ''; render(); }
    else if (res.length === 1 && CONSULTA) detalle(res[0]);
    q.blur();
  });
  $('qClear').addEventListener('click', () => { q.value = ''; S.q = ''; $('qClear').style.display = 'none'; render(); q.focus(); });

  // Devuelve true si el texto era un código (de producto o de balanza) y lo usó
  function procesarCodigo(code, desdeBuscador) {
    code = String(code).trim();
    const bal = AX.balanza.decodificar(code);
    if (bal) {
      const base = AX.catalogo.buscarCodigo(bal.sku);
      if (!base) { AX.beep('err'); AX.toast('Balanza: PLU ' + bal.sku + ' no encontrado', 'err'); return true; }
      if (CONSULTA) { detalle(base); return true; }
      const p = { ...base, en_promo: 0, price_promo: null, price_tiers: null, price_mayorista: null, qty_mayorista: null, _balanza: true };
      if (bal.precio !== null) { p.price = bal.precio; }
      else if (bal.peso !== null) { p.price = Math.round(Number(base.price) * bal.peso * 100) / 100; p.name = `${base.name} (${bal.peso.toFixed(3)} kg)`; }
      p.sku = `BAL-${bal.sku}-${Date.now()}`;
      p.price_mayorista = null; p.price_tarjeta = null;
      agregar(p, 1, { forzar: true });
      return true;
    }
    const p = AX.catalogo.buscarCodigo(code);
    if (p) { if (CONSULTA) detalle(p); else agregar(p, 1); return true; }
    if (!desdeBuscador) { AX.beep('err'); AX.toast('Código ' + code + ' no encontrado', 'err'); return true; }
    return false;
  }

  // ── Escáner ───────────────────────────────────────────────────
  $('btnScan').addEventListener('click', () => {
    AX.scanner.abrir(code => procesarCodigo(code, false), { continuo: !CONSULTA });
  });
  AX.escucharLector(code => procesarCodigo(code, false));   // lector bluetooth/USB

  // ── Ficha de producto ─────────────────────────────────────────
  function detalle(p) {
    $('pdNom').textContent = p.name;
    const st = AX.precios.textoStock(p);
    const filas = Object.entries(AX.precios.LISTAS).map(([k, l]) => {
      const v = k === 'minorista' ? Number(p.price) : Number(p[l.campo]);
      if (k !== 'minorista' && !(v > 0)) return '';
      return `<div class="r"><span>${l.label}</span><b>${fmt(v)}</b></div>`;
    }).join('');
    const tiers = AX.precios.parseTiers(p.price_tiers);
    const tiersTxt = tiers ? tiers.map(t => `<div class="r"><span>Desde ${t.min} u.</span><b>${fmt(t.price)} c/u</b></div>`).join('')
      : (p.price_mayorista && p.qty_mayorista ? `<div class="r"><span>Desde ${p.qty_mayorista} u.</span><b>${fmt(p.price_mayorista)} c/u</b></div>` : '');
    $('pdBody').innerHTML = `
      ${p.imagen ? `<img src="${esc(p.imagen)}" alt="" style="width:100%;max-height:240px;object-fit:contain;border-radius:14px;background:var(--mv-card2);margin-bottom:12px" onerror="this.remove()">` : ''}
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px"><span class="mv-badge ${st.c}">${st.t}</span><span class="mv-badge blue">${esc(p.sku)}</span>${p.category ? `<span class="mv-badge violet">${esc(p.category)}</span>` : ''}${p.en_promo && p.price_promo ? `<span class="mv-badge warn">Promo ${fmt(p.price_promo)}</span>` : ''}</div>
      <div style="font-size:34px;font-weight:900;color:var(--mv-blue2)">${fmt(AX.precios.deLista(p, S.lista))}</div>
      <div class="mv-tots" style="margin-top:8px">${filas}${tiersTxt}
        ${M.acciones.costos && p.price_cost ? `<div class="r"><span>Costo</span><b>${fmt(p.price_cost)}</b></div>` : ''}
      </div>
      ${p.descripcion ? `<p class="mv-muted" style="margin-top:10px;font-size:14px">${esc(p.descripcion)}</p>` : ''}`;
    if (CONSULTA) {
      $('pdFoot').innerHTML = `<button class="mv-btn pri block" data-cerrar><i class="bi bi-upc-scan"></i> Escanear otro</button>`;
      $('pdFoot').querySelector('button').onclick = () => { AX.sheet.cerrar('shProd'); setTimeout(() => $('btnScan').click(), 280); };
    } else {
      const it = enCarrito(p.sku);
      $('pdFoot').innerHTML = `<div style="display:flex;gap:10px;align-items:center">
        <div class="mv-step"><button data-d="-1"><i class="bi bi-dash"></i></button><input class="q" id="pdQ" type="number" inputmode="decimal" value="${it ? it.qty : 1}" min="0"><button data-d="1"><i class="bi bi-plus"></i></button></div>
        <button class="mv-btn pri" id="pdAdd" style="flex:1">${it ? 'Actualizar' : 'Agregar'}</button></div>`;
      $('pdFoot').querySelectorAll('[data-d]').forEach(b => b.onclick = () => { const i = $('pdQ'); i.value = Math.max(0, AX.num(i.value) + Number(b.dataset.d)); });
      $('pdAdd').onclick = () => {
        const n = AX.num($('pdQ').value);
        if (it) setQty(p.sku, n); else if (n > 0) agregar(p, n);
        AX.sheet.cerrar('shProd');
      };
    }
    AX.sheet.abrir('shProd');
  }

  // ════════════════════════════════════════════════════════════════
  // CARRITO
  // ════════════════════════════════════════════════════════════════
  function agregar(p, qty, opts = {}) {
    if (CONSULTA) return;
    if (S.pedido && S.pedido.estado === 'entregado') { AX.toast('Este pedido ya fue entregado', 'warn'); return; }
    const sin = AX.precios.sinStock(p);
    if (sin && VENTA && !opts.forzar) { AX.beep('err'); AX.vibrar(120); AX.toast(p.name + ': sin stock', 'err'); return false; }
    let it = enCarrito(p.sku);
    if (it) {
      it.qty = Math.round((Number(it.qty) + qty) * 1000) / 1000;
      AX.precios.aplicarCantidad(it);
    } else {
      const ep = AX.precios.deLista(p, S.lista);
      it = {
        sku: p.sku, name: p.name, price: ep, price_base: ep,
        price_mayorista: p.price_mayorista ? Number(p.price_mayorista) : null,
        qty_mayorista: p.qty_mayorista ? Number(p.qty_mayorista) : null,
        price_tiers: p.price_tiers || null,
        isMayorista: false, isTier: false, isPromo: !!(p.en_promo && p.price_promo),
        iva: Number(p.iva) || 0, qty, balanza: !!p._balanza,
      };
      S.cart.push(it);
      AX.precios.aplicarCantidad(it);
    }
    if (sin && PEDIDO) AX.toast(p.name + ': sin stock ahora, se agrega igual al pedido', 'warn');
    AX.beep(); AX.vibrar(20);
    cambio(p.sku);
    return true;
  }

  function setQty(sku, n) {
    const it = enCarrito(sku); if (!it) return;
    n = Math.round(Number(n) * 1000) / 1000;
    if (!(n > 0)) { S.cart = S.cart.filter(i => i.sku !== sku); }
    else { it.qty = n; AX.precios.aplicarCantidad(it); }
    cambio(sku);
  }

  function cambio(sku) {
    guardarBorrador();
    renderCarrito();
    if (sku) refrescarCard(sku); else render();
  }

  const subtotal = () => Math.round(S.cart.reduce((s, i) => s + Number(i.price) * Number(i.qty), 0) * 100) / 100;
  const unidades = () => S.cart.reduce((s, i) => s + Number(i.qty), 0);

  function htmlItems() {
    if (!S.cart.length) {
      let extra = '';
      if (PEDIDO && S.cliente) extra = `<button class="mv-btn block" id="btnRepetir" style="margin-top:14px"><i class="bi bi-arrow-repeat"></i> Repetir el último pedido de ${esc(S.cliente.nombre)}</button>`;
      return `<div class="mv-empty"><i class="bi bi-${PEDIDO ? 'clipboard' : 'cart3'}"></i>${PEDIDO ? 'Todavía no hay productos en el pedido' : 'El carrito está vacío'}<br><span style="font-size:14px">Tocá un producto o escaneá un código</span></div>${extra}`;
    }
    return S.cart.map(it => {
      const tag = it.precioEditado ? '<span class="mv-badge warn">Precio editado</span>'
        : it.isTier ? '<span class="mv-badge ok">x Cantidad</span>' : it.isMayorista ? '<span class="mv-badge violet">Mayorista</span>'
        : it.fijo ? '<span class="mv-badge blue">Del pedido</span>' : '';
      const editable = M.acciones.editarPrecio && !it.balanza;
      return `<div class="mv-item" data-sku="${esc(it.sku)}">
        <div class="info">
          <div class="nm">${esc(it.name)}</div>
          <div class="pu">${editable ? `<button data-edit>${fmt(it.price)}</button>` : fmt(it.price)} c/u ${tag}</div>
          <div class="mv-item-row2">
            <div class="mv-step"><button data-q="-1" aria-label="Menos"><i class="bi bi-dash"></i></button><input class="q" type="number" inputmode="decimal" value="${it.qty}" data-qin><button data-q="1" aria-label="Más"><i class="bi bi-plus"></i></button></div>
            <div class="st" style="flex:1">${fmt(it.price * it.qty)}</div>
          </div>
        </div>
        <button class="del" data-del aria-label="Quitar"><i class="bi bi-trash3"></i></button>
      </div>`;
    }).join('');
  }

  function htmlPie() {
    const sub = subtotal();
    let btn;
    if (VENTA) btn = `<button class="mv-btn ok block" data-accion="cobrar" style="height:58px;font-size:18px" ${S.cart.length ? '' : 'disabled'}><i class="bi bi-cash-coin"></i> Cobrar ${fmt(sub)}</button>`;
    else btn = `<button class="mv-btn ok block" data-accion="confirmar" style="height:58px;font-size:18px" ${S.cart.length ? '' : 'disabled'}><i class="bi bi-check2"></i> ${S.editando ? 'Guardar cambios' : 'Continuar'} · ${fmt(sub)}</button>`;
    return `<div class="mv-tots"><div class="r"><span>${S.cart.length} producto${S.cart.length === 1 ? '' : 's'} · ${fmtQ(unidades())} u.</span><span>Lista ${AX.precios.LISTAS[S.lista].label}</span></div>
      <div class="r big"><span>Total</span><span>${fmt(sub)}</span></div></div>${btn}`;
  }

  function renderCarrito() {
    if (CONSULTA) return;
    const items = htmlItems(), pie = htmlPie();
    $('cartItems').innerHTML = items; $('cartFoot').innerHTML = pie;
    if ($('sideItems')) { $('sideItems').innerHTML = items; $('sideFoot').innerHTML = pie; }
    const n = S.cart.length;
    $('bCnt').textContent = fmtQ(unidades());
    $('bTot').textContent = fmt(subtotal());
    $('btnCarrito').disabled = !n && !(PEDIDO && S.cliente);
    document.querySelectorAll('#btnRepetir').forEach(b => b.onclick = repetirUltimo);
  }

  // Eventos del carrito (sirven para la hoja y para el panel lateral)
  function eventosCarrito(cont) {
    cont.addEventListener('click', async e => {
      const row = e.target.closest('.mv-item');
      const acc = e.target.closest('[data-accion]');
      if (acc) { if (acc.dataset.accion === 'cobrar') abrirCobro(); else abrirConfirmarPedido(); return; }
      if (!row) return;
      const sku = row.dataset.sku, it = enCarrito(sku); if (!it) return;
      if (e.target.closest('[data-del]')) { setQty(sku, 0); return; }
      const bq = e.target.closest('[data-q]');
      if (bq) { setQty(sku, Number(it.qty) + Number(bq.dataset.q)); return; }
      if (e.target.closest('[data-edit]')) {
        const v = await AX.pedirDato({ titulo: 'Precio unitario', label: it.name, valor: String(it.price), tipo: 'number', inputmode: 'decimal', ayuda: 'El cambio de precio queda registrado en Auditoría.', boton: 'Cambiar precio' });
        if (v === null) return;
        const n = AX.num(v);
        if (!(n >= 0)) return;
        if (it.price_original == null) it.price_original = it.price_base;
        it.price = Math.round(n * 100) / 100; it.precioEditado = true; it.isMayorista = false; it.isTier = false;
        cambio(sku);
      }
    });
    cont.addEventListener('change', e => {
      if (!e.target.matches('[data-qin]')) return;
      const row = e.target.closest('.mv-item');
      setQty(row.dataset.sku, AX.num(e.target.value));
    });
  }
  if (!CONSULTA) {
    eventosCarrito($('shCarrito')); if ($('side')) eventosCarrito($('side'));
    $('btnCarrito').addEventListener('click', () => AX.sheet.abrir('shCarrito'));
    document.querySelectorAll('[data-vaciar]').forEach(b => b.addEventListener('click', async () => {
      if (!S.cart.length) return;
      if (await AX.confirmar('¿Sacar todos los productos?', { titulo: 'Vaciar', si: 'Vaciar', peligro: true })) { S.cart = []; cambio(); }
    }));
  }

  // ── Borrador (si se cierra la pantalla sin querer, no se pierde nada) ──
  function guardarBorrador() {
    if (CONSULTA || S.pedido || S.editando) return;
    try { localStorage.setItem(KEY, JSON.stringify({ cart: S.cart, clienteId: S.cliente ? S.cliente.id : null, lista: S.lista, t: Date.now() })); } catch (_) {}
  }
  function leerBorrador() {
    try {
      const b = JSON.parse(localStorage.getItem(KEY) || 'null');
      if (!b || Date.now() - b.t > 12 * 3600 * 1000) return null;   // borradores de más de 12 hs no
      return b;
    } catch (_) { return null; }
  }
  const borrarBorrador = () => { try { localStorage.removeItem(KEY); } catch (_) {} };

  // ════════════════════════════════════════════════════════════════
  // CLIENTE Y LISTA DE PRECIOS
  // ════════════════════════════════════════════════════════════════
  async function cargarClientes() {
    if (S.clientes) return S.clientes;
    try { const d = await AX.api('/api/clientes'); S.clientes = Array.isArray(d) ? d : []; }
    catch (e) { S.clientes = []; AX.toast('No se pudieron cargar los clientes: ' + e.message, 'err'); }
    S.clientes.forEach(c => c._n = AX.norm([c.nombre, c.documento, c.direccion, c.localidad, c.zona, c.telefono].join(' ')));
    return S.clientes;
  }

  function pintarCliente() {
    if (CONSULTA) return;
    const c = S.cliente;
    $('chipClienteTxt').textContent = c ? c.nombre : (PEDIDO ? 'Elegir cliente' : 'Consumidor final');
    $('chipCliente').classList.toggle('on', !!c);
    $('chipListaTxt').textContent = AX.precios.LISTAS[S.lista].label;
    $('chipLista').classList.toggle('on', S.lista !== 'minorista');
    renderCarrito();
  }

  function renderClientes() {
    const t = AX.norm($('qCli').value).split(/\s+/).filter(Boolean);
    let lista = (S.clientes || []).filter(c => c.id !== 1);
    if (S.zonaCli) lista = lista.filter(c => (c.zona || '') === S.zonaCli);
    if (t.length) lista = lista.filter(c => t.every(w => c._n.includes(w)));
    const cf = VENTA ? `<div class="mv-li ${!S.cliente ? 'on' : ''}" data-id="1"><div class="av"><i class="bi bi-person"></i></div><div class="info"><div class="t">Consumidor final</div><div class="d">Venta sin cliente</div></div></div>` : '';
    $('cliLista').innerHTML = cf + lista.slice(0, 150).map(c => {
      const saldo = Number(c.saldo || 0);
      const b = saldo > 0.009 ? `<span class="mv-badge bad">Debe ${fmt(saldo)}</span>` : saldo < -0.009 ? `<span class="mv-badge ok">A favor ${fmt(-saldo)}</span>` : '';
      const det = [c.direccion, c.localidad, c.zona ? 'Zona ' + c.zona : '', c.documento].filter(Boolean).join(' · ');
      return `<div class="mv-li ${S.cliente && S.cliente.id === c.id ? 'on' : ''}" data-id="${c.id}"><div class="av">${esc((c.nombre || '?')[0].toUpperCase())}</div>
        <div class="info"><div class="t">${esc(c.nombre)}</div><div class="d">${esc(det || 'Sin dirección')}</div></div>${b}</div>`;
    }).join('') + (lista.length > 150 ? `<div class="mv-muted" style="text-align:center;padding:10px;font-size:13px">Escribí para encontrar más clientes…</div>` : '')
      + (!lista.length && t.length ? `<div class="mv-empty"><i class="bi bi-person-x"></i>No se encontró el cliente<br><a class="mv-btn sm" style="margin-top:12px" href="/clientes">Crear cliente</a></div>` : '');
  }

  async function abrirClientes() {
    AX.sheet.abrir('shCliente');
    if (!S.clientes) $('cliLista').innerHTML = '<div class="mv-empty"><i class="bi bi-hourglass-split"></i>Cargando clientes…</div>';
    await cargarClientes();
    if (PEDIDO && $('cliZonas')) {
      const zs = [...new Set(S.clientes.map(c => c.zona).filter(Boolean))].sort();
      $('cliZonas').innerHTML = zs.length ? `<button class="mv-chip ${!S.zonaCli ? 'on' : ''}" data-z="">Todas las zonas</button>` + zs.map(z => `<button class="mv-chip ${S.zonaCli === z ? 'on' : ''}" data-z="${esc(z)}">${esc(z)}</button>`).join('') : '';
    }
    renderClientes();
    setTimeout(() => { if (window.innerWidth >= 720) $('qCli').focus(); }, 250);
  }

  function elegirCliente(c, { silencioso = false } = {}) {
    S.cliente = (c && c.id !== 1) ? c : null;
    // Si el cliente tiene lista de precios asignada, se usa esa
    if (S.cliente && S.cliente.lista_precio && AX.precios.LISTAS[S.cliente.lista_precio] && S.cliente.lista_precio !== S.lista && !S.pedido) {
      cambiarLista(S.cliente.lista_precio, true);
      if (!silencioso) AX.toast('Lista ' + AX.precios.LISTAS[S.lista].label + ' para ' + S.cliente.nombre, 'ok');
    }
    pintarCliente(); guardarBorrador();
  }

  function cambiarLista(k, silencioso) {
    if (!AX.precios.LISTAS[k]) return;
    S.lista = k;
    S.cart.forEach(it => {
      if (it.fijo || it.balanza) return;
      const p = AX.catalogo.porSku.get(it.sku); if (!p) return;
      const np = AX.precios.deLista(p, k);
      it.price = np; it.price_base = np; it.isMayorista = false; it.isTier = false; it.precioEditado = false; it.price_original = null;
      AX.precios.aplicarCantidad(it);
    });
    pintarCliente(); render(); guardarBorrador();
    if (!silencioso && S.cart.length) AX.toast('Precios actualizados a lista ' + AX.precios.LISTAS[k].label, 'ok');
  }

  if (!CONSULTA) {
    $('chipCliente').addEventListener('click', abrirClientes);
    $('qCli').addEventListener('input', renderClientes);
    $('cliLista').addEventListener('click', e => {
      const li = e.target.closest('.mv-li'); if (!li) return;
      const id = Number(li.dataset.id);
      elegirCliente(id === 1 ? null : S.clientes.find(c => c.id === id));
      AX.sheet.cerrar('shCliente');
    });
    if ($('cliZonas')) $('cliZonas').addEventListener('click', e => {
      const b = e.target.closest('[data-z]'); if (!b) return;
      S.zonaCli = b.dataset.z;
      $('cliZonas').querySelectorAll('.mv-chip').forEach(x => x.classList.toggle('on', x === b));
      renderClientes();
    });
    $('chipLista').addEventListener('click', () => {
      if (S.pedido) { AX.toast('Los precios vienen del pedido', 'warn'); return; }
      $('listaOpts').innerHTML = Object.entries(AX.precios.LISTAS).map(([k, l]) => `<div class="mv-li ${S.lista === k ? 'on' : ''}" data-l="${k}"><div class="av"><i class="bi bi-${k === 'mayorista' ? 'building' : k === 'tarjeta' ? 'credit-card' : 'person'}"></i></div><div class="info"><div class="t">${l.label}</div><div class="d">${k === 'minorista' ? 'Precio normal' : 'Si el producto no tiene precio ' + l.label.toLowerCase() + ', usa el normal'}</div></div>${S.lista === k ? '<i class="bi bi-check-circle-fill" style="color:var(--mv-blue2);font-size:22px"></i>' : ''}</div>`).join('');
      AX.sheet.abrir('shLista');
    });
    $('listaOpts').addEventListener('click', e => {
      const li = e.target.closest('[data-l]'); if (!li) return;
      cambiarLista(li.dataset.l); AX.sheet.cerrar('shLista');
    });
  }

  // ════════════════════════════════════════════════════════════════
  // COBRO (modo venta)
  // ════════════════════════════════════════════════════════════════
  async function cargarPagos() {
    if (S.pagos.length) return;
    try {
      const d = await AX.api('/api/payment-methods');
      if (Array.isArray(d) && d.length) S.pagos = d.map(m => ({ nombre: m.nombre || m.name || 'Pago', icono: m.icono || 'bi-wallet2', tipo: m.tipo || 'otro', recargo: Number(m.recargo_cliente_pct) || 0 }));
    } catch (_) {}
    if (!S.pagos.length) S.pagos = [
      { nombre: 'Efectivo', icono: 'bi-cash-stack', tipo: 'efectivo', recargo: 0 },
      { nombre: 'Débito', icono: 'bi-credit-card', tipo: 'otro', recargo: 0 },
      { nombre: 'Crédito', icono: 'bi-credit-card-2-front', tipo: 'otro', recargo: 0 },
      { nombre: 'Transferencia', icono: 'bi-phone', tipo: 'otro', recargo: 0 },
    ];
    // Igual que en la PC: siempre está "Cuenta corriente"
    if (!S.pagos.some(m => /cuenta\s*corriente/i.test(m.nombre))) S.pagos.push({ nombre: 'Cuenta corriente (fiado)', icono: 'bi-wallet2', tipo: 'cuenta_corriente', recargo: 0 });
  }
  const esEfectivo = m => m && (m.tipo === 'efectivo' || String(m.nombre).toLowerCase() === 'efectivo');
  const esFiado = m => m && (m.tipo === 'cuenta_corriente' || m.tipo === 'fiado');

  // Misma cuenta que hace el servidor
  function calcular() {
    const sub = subtotal();
    const pct = $('descPct') ? Math.min(Math.max(AX.num($('descPct').value), 0), 100) : 0;
    const fix = $('descFix') ? Math.max(AX.num($('descFix').value), 0) : 0;
    let desc = 0;
    if (pct > 0) desc = sub * (pct / 100);
    if (fix > 0) desc = Math.min(fix, sub);
    const base = Math.max(0, sub - desc);
    const rec = S.pago ? S.pago.recargo : 0;
    const total = Math.round(base * (1 + rec / 100) * 100) / 100;
    return { sub, pct, fix, desc: Math.round(desc * 100) / 100, rec, total };
  }

  function pintarCobro() {
    const c = calcular();
    $('cobTots').innerHTML = `
      <div class="r"><span>Subtotal</span><span>${fmt(c.sub)}</span></div>
      ${c.desc > 0 ? `<div class="r" style="color:var(--mv-ok)"><span>Descuento</span><span>−${fmt(c.desc)}</span></div>` : ''}
      ${c.rec > 0 ? `<div class="r" style="color:var(--mv-warn)"><span>Recargo ${c.rec}%</span><span>+${fmt(c.total - (c.sub - c.desc))}</span></div>` : ''}
      <div class="r big"><span>Total</span><span>${fmt(c.total)}</span></div>
      ${S.cliente ? `<div class="r"><span>Cliente</span><span>${esc(S.cliente.nombre)}</span></div>` : ''}`;
    $('pays').querySelectorAll('.mv-pay').forEach(b => b.classList.toggle('on', S.pago && b.dataset.n === S.pago.nombre));
    const ef = esEfectivo(S.pago);
    $('efectivoBox').style.display = ef ? '' : 'none';
    if (ef) {
      const t = c.total;
      const ops = new Set([t]);
      [100, 500, 1000, 2000, 5000, 10000, 20000].forEach(m => { const v = Math.ceil(t / m) * m; if (v > t) ops.add(v); });
      $('quick').innerHTML = [...ops].sort((a, b) => a - b).slice(0, 6).map((v, i) => `<button type="button" data-v="${v}">${i === 0 ? 'Justo' : AX.fmt0(v)}</button>`).join('');
      const rec = AX.num($('recibido').value);
      $('vuelto').style.display = rec > 0 ? 'flex' : 'none';
      $('vueltoN').textContent = rec >= t ? fmt(rec - t) : 'Falta ' + fmt(t - rec);
      $('vuelto').style.background = rec >= t ? '' : 'var(--mv-badbg)';
      $('vuelto').style.color = rec >= t ? '' : 'var(--mv-bad)';
    }
    let aviso = '';
    if (esFiado(S.pago)) {
      aviso = !S.cliente
        ? `<div class="mv-alert warn"><i class="bi bi-person-exclamation"></i><div>Para fiar tenés que elegir un cliente. <button class="mv-btn sm" id="avCli" style="margin-top:8px">Elegir cliente</button></div></div>`
        : `<div class="mv-alert info"><i class="bi bi-wallet2"></i><div>Se carga a la cuenta corriente de <b>${esc(S.cliente.nombre)}</b>${Number(S.cliente.saldo) > 0 ? ' (hoy debe ' + fmt(S.cliente.saldo) + ')' : ''}.</div></div>`;
    }
    $('cobAviso').innerHTML = aviso;
    if ($('avCli')) $('avCli').onclick = abrirClientes;
    $('btnConfTxt').textContent = 'Confirmar ' + fmt(c.total);
  }

  async function abrirCobro() {
    if (!S.cart.length) return;
    await cargarPagos();
    if (!S.pago) S.pago = S.pagos[0];
    $('pays').innerHTML = S.pagos.map(m => `<button type="button" class="mv-pay" data-n="${esc(m.nombre)}"><i class="bi ${esc(m.icono)}"></i><span>${esc(m.nombre)}${m.recargo > 0 ? `<br><small style="color:var(--mv-warn)">+${m.recargo}%</small>` : ''}</span></button>`).join('');
    $('recibido').value = '';
    AX.sheet.cerrar('shCarrito');
    pintarCobro();
    AX.sheet.abrir('shCobro');
  }

  if (VENTA) {
    $('pays').addEventListener('click', e => {
      const b = e.target.closest('.mv-pay'); if (!b) return;
      S.pago = S.pagos.find(m => m.nombre === b.dataset.n); pintarCobro();
      if (esFiado(S.pago) && !S.cliente) abrirClientes();
    });
    $('quick').addEventListener('click', e => { const b = e.target.closest('[data-v]'); if (b) { $('recibido').value = String(b.dataset.v).replace('.', ','); pintarCobro(); } });
    $('recibido').addEventListener('input', pintarCobro);
    ['descPct', 'descFix'].forEach(id => $(id) && $(id).addEventListener('input', pintarCobro));
    $('shCliente').addEventListener('cerrada', () => { if ($('shCobro').classList.contains('open')) pintarCobro(); });
    $('btnConfirmarVenta').addEventListener('click', confirmarVenta);
  }

  function vendedorGuardado() {
    try { const v = JSON.parse(localStorage.getItem('ax_vendedor') || 'null'); if (v && v.nombre) return { id: v.id, nombre: v.nombre }; } catch (_) {}
    return M.usuario && M.usuario.nombre ? { id: M.usuario.id, nombre: M.usuario.nombre } : null;
  }

  async function confirmarVenta() {
    if (S.enviando || !S.cart.length) return;
    const c = calcular();
    const m = S.pago;
    if (!m) { AX.toast('Elegí el medio de pago', 'warn'); return; }
    const ef = esEfectivo(m), fiado = esFiado(m);
    let recibido = ef ? AX.num($('recibido').value) : 0;
    if (ef && recibido > 0 && recibido < c.total) { AX.beep('err'); AX.toast('El monto recibido es menor al total', 'err'); return; }
    if (ef && !(recibido > 0)) recibido = c.total;
    if (fiado) {
      if (!S.cliente) { AX.toast('Elegí un cliente para fiar', 'warn'); abrirClientes(); return; }
      try {
        const chk = await AX.api(`/api/clientes/${S.cliente.id}/check-limite`, { method: 'POST', body: { monto: c.total }, timeout: 5000 });
        if (chk && chk.ok === false) {
          AX.beep('err');
          $('cobAviso').innerHTML = `<div class="mv-alert bad"><i class="bi bi-shield-exclamation"></i><div>Supera el límite de crédito.<br>Debe ${fmt(chk.saldo)} · Límite ${fmt(chk.limite)} · Disponible ${fmt(Math.max(0, chk.disponible))}</div></div>`;
          return;
        }
      } catch (_) { /* si no se pudo verificar, el servidor igual exige cliente */ }
    }
    const payload = {
      payment_method: m.nombre,
      cash_received: ef ? recibido : null,
      change_amount: ef ? Math.max(recibido - c.total, 0) : null,
      monto_mixto2: null,
      discount_pct: c.pct, discount_fixed: c.fix, recargo_pct: c.rec,
      cliente_id: S.cliente ? S.cliente.id : null,
      es_cuenta_corriente: fiado ? 1 : 0,
      sucursal_id: M.sucursalId,
      presupuesto_id: null,
      items: S.cart.map(i => ({
        sku: i.sku, name: i.name, price: i.price, qty: i.qty,
        price_original: (i.price_original != null ? i.price_original : i.price_base),
        precio_editado: i.precioEditado ? 1 : 0,
      })),
      client_uuid: (window.OfflineQueue && OfflineQueue.nuevoUuid) ? OfflineQueue.nuevoUuid() : AX.uuid(),
      fecha_venta: new Date().toISOString(),
      vendedor: vendedorGuardado(),
    };
    if (S.pedido) payload.dist_pedido_id = S.pedido.id;

    S.enviando = true;
    const btn = $('btnConfirmarVenta'); btn.disabled = true; $('btnConfTxt').textContent = 'Guardando…';
    let saleId = null, offline = false;
    try {
      if (!navigator.onLine) throw Object.assign(new Error('offline'), { red: true });
      const r = await AX.api('/api/sales', { method: 'POST', body: payload, timeout: 15000 });
      saleId = (r && (r.sale_id || r.id || (r.sale && r.sale.id))) || null;
    } catch (e) {
      if (e.red && window.OfflineQueue) {
        try {
          await OfflineQueue.guardarVentaPendiente({ payload });
          offline = true;
          AX.toast(e.sesion ? 'Sesión vencida: la venta quedó guardada en el celular' : 'Sin conexión: la venta quedó guardada y se envía sola', 'warn');
        } catch (e2) {
          AX.toast('No se pudo guardar la venta: ' + (e2.message || e2), 'err');
          S.enviando = false; btn.disabled = false; pintarCobro(); return;
        }
      } else {
        AX.beep('err'); AX.toast(e.message || 'Error al guardar la venta', 'err');
        S.enviando = false; btn.disabled = false; pintarCobro(); return;
      }
    }
    S.enviando = false; btn.disabled = false;
    AX.beep('ok'); AX.vibrar([30, 40, 30]);
    S.ultima = {
      id: saleId, offline, fecha: new Date(), total: c.total, sub: c.sub, desc: c.desc, rec: c.rec,
      metodo: m.nombre, recibido: ef ? recibido : null, vuelto: ef ? Math.max(recibido - c.total, 0) : 0,
      cliente: S.cliente ? { ...S.cliente } : null, items: S.cart.map(i => ({ ...i })), pedido: S.pedido ? S.pedido.id : null,
    };
    mostrarExito();
    // Descontar del stock en pantalla lo vendido
    S.cart.forEach(i => { const p = AX.catalogo.porSku.get(i.sku); if (p && p.stock != null) p.stock = Number(p.stock) - Number(i.qty); });
    S.cart = []; borrarBorrador();
    if (!S.pedido) { S.cliente = null; S.lista = 'minorista'; }
    S.pago = null;
    pintarCliente(); render(); renderCarrito(); contarOffline();
  }

  function mostrarExito() {
    const u = S.ultima;
    AX.sheet.cerrar('shCobro');
    $('exTit').textContent = u.offline ? 'Venta guardada sin internet' : (u.pedido ? `Pedido #${u.pedido} entregado` : 'Venta registrada');
    $('exTot').textContent = fmt(u.total);
    $('exDet').textContent = u.metodo + (u.cliente ? ' · ' + u.cliente.nombre : '') + (u.id ? ' · #' + u.id : '');
    $('exVuelto').innerHTML = u.vuelto > 0 ? `<div class="mv-vuelto" style="justify-content:center;gap:12px"><span>Vuelto</span><span>${fmt(u.vuelto)}</span></div>` : '';
    $('exFact').innerHTML = u.offline ? '<div class="mv-alert warn"><i class="bi bi-cloud-slash"></i><div>Se envía al sistema apenas vuelva internet. La factura se puede emitir después desde Historial.</div></div>' : '';
    if ($('btnFacturar')) $('btnFacturar').style.display = (u.id && !u.offline) ? '' : 'none';
    $('btnNuevaTxt').textContent = u.pedido ? 'Volver a la hoja de ruta' : 'Nueva venta';
    AX.sheet.abrir('shExito');
  }

  if (VENTA) {
    $('btnNueva').addEventListener('click', () => {
      if (S.ultima && S.ultima.pedido) { location.href = '/movil/ruta'; return; }
      AX.sheet.cerrar('shExito');
      if (S.pedido) { location.href = '/movil/vender'; return; }
      q.value = ''; S.q = ''; render();
    });
    $('btnTicket').addEventListener('click', imprimirTicket);
    $('btnCompartir').addEventListener('click', compartirVenta);
    if ($('btnFacturar')) $('btnFacturar').addEventListener('click', facturar);
  }

  // ── Ticket ────────────────────────────────────────────────────
  function htmlTicket(u) {
    const C = M.cfg;
    const filas = u.items.map(i => `<tr><td colspan="2">${esc(i.name)}</td></tr><tr><td>${fmtQ(i.qty)} x ${fmt(i.price)}</td><td style="text-align:right">${fmt(i.price * i.qty)}</td></tr>`).join('');
    return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Ticket ${u.id || ''}</title>
      <style>body{font-family:'Courier New',monospace;font-size:13px;width:72mm;margin:0 auto;padding:8px;color:#000}h2{font-size:16px;text-align:center;margin:4px 0}
      .c{text-align:center}table{width:100%;border-collapse:collapse}td{padding:1px 0;vertical-align:top}hr{border:0;border-top:1px dashed #000;margin:6px 0}
      .t{font-size:17px;font-weight:bold}@media print{@page{margin:0;size:80mm auto}}</style></head><body>
      <h2>${esc(C.empresa_nombre || 'Comprobante')}</h2>
      <div class="c">${esc(C.empresa_direccion || '')}${C.empresa_telefono ? '<br>Tel: ' + esc(C.empresa_telefono) : ''}${C.empresa_cuit ? '<br>CUIT: ' + esc(C.empresa_cuit) : ''}</div><hr>
      <div>${u.fecha.toLocaleString('es-AR')}${u.id ? '<br>Venta N° ' + u.id : ''}${u.cliente ? '<br>Cliente: ' + esc(u.cliente.nombre) : ''}</div><hr>
      <table>${filas}</table><hr>
      <table><tr><td>Subtotal</td><td style="text-align:right">${fmt(u.sub)}</td></tr>
      ${u.desc > 0 ? `<tr><td>Descuento</td><td style="text-align:right">-${fmt(u.desc)}</td></tr>` : ''}
      ${u.rec > 0 ? `<tr><td>Recargo ${u.rec}%</td><td style="text-align:right">+${fmt(u.total - (u.sub - u.desc))}</td></tr>` : ''}
      <tr class="t"><td>TOTAL</td><td style="text-align:right">${fmt(u.total)}</td></tr>
      <tr><td>${esc(u.metodo)}</td><td style="text-align:right">${u.recibido ? fmt(u.recibido) : ''}</td></tr>
      ${u.vuelto > 0 ? `<tr><td>Vuelto</td><td style="text-align:right">${fmt(u.vuelto)}</td></tr>` : ''}</table><hr>
      <div class="c">${esc(C.ticket_footer || '¡Gracias por su compra!')}<br><small>Comprobante no válido como factura</small></div>
      <script>window.onload=function(){setTimeout(function(){window.print()},250)}<\/script></body></html>`;
  }
  function imprimirTicket() {
    if (!S.ultima) return;
    const w = window.open('', '_blank', 'width=380,height=640');
    if (!w) { AX.toast('Permití las ventanas emergentes para imprimir', 'warn'); return; }
    w.document.open(); w.document.write(htmlTicket(S.ultima)); w.document.close();
  }
  function textoVenta(u) {
    const C = M.cfg;
    return `*${C.empresa_nombre || 'Comprobante'}*\n${u.fecha.toLocaleDateString('es-AR')}${u.id ? ' · Venta N° ' + u.id : ''}\n\n`
      + u.items.map(i => `${fmtQ(i.qty)} x ${i.name} — ${fmt(i.price * i.qty)}`).join('\n')
      + `\n\n*Total: ${fmt(u.total)}*\n${u.metodo}${u.vuelto > 0 ? ' · Vuelto ' + fmt(u.vuelto) : ''}\n\n${C.ticket_footer || '¡Gracias por su compra!'}`;
  }
  async function compartirVenta() {
    if (!S.ultima) return;
    const t = textoVenta(S.ultima);
    const tel = S.ultima.cliente && S.ultima.cliente.telefono;
    if (tel) { window.open(AX.wa(tel, t), '_blank'); return; }
    if (navigator.share) { try { await navigator.share({ text: t }); return; } catch (_) { return; } }
    window.open('https://wa.me/?text=' + encodeURIComponent(t), '_blank');
  }

  // ── Factura electrónica (mismo endpoint que la PC) ────────────
  async function facturar() {
    const u = S.ultima; if (!u || !u.id) return;
    const b = $('btnFacturar'); b.disabled = true;
    $('exFact').innerHTML = '<div class="mv-alert info"><i class="bi bi-hourglass-split"></i><div>Emitiendo factura con ARCA/AFIP…</div></div>';
    try {
      const tipos = await AX.api('/afip/tipos');
      const doc = String((u.cliente && u.cliente.documento) || '').replace(/\D/g, '');
      let tipo = tipos.defecto || 'C';
      if (tipos.permitidos && tipos.permitidos.includes('A') && doc.length === 11 && /inscripto/i.test((u.cliente && u.cliente.cond_iva) || '')) tipo = 'A';
      const cli = { cuit: null, nombre: (u.cliente && u.cliente.nombre) || 'Consumidor Final' };
      if (doc.length === 11) cli.cuit = doc; else if (doc.length === 7 || doc.length === 8) cli.dni = doc;
      const r = await AX.api('/afip/emitir', { method: 'POST', body: { sale_id: u.id, tipo, cliente: cli, servicio: { esServicio: false } }, timeout: 45000 });
      const nro = String(r.nro_cbte || '').padStart(8, '0'), pv = String(r.punto_venta || '').padStart(4, '0');
      $('exFact').innerHTML = `<div class="mv-alert ok"><i class="bi bi-patch-check-fill"></i><div>Factura ${tipo} N° ${pv}-${nro} emitida<br><a href="/afip/pdf/${u.id}" target="_blank" class="mv-btn sm" style="margin-top:8px"><i class="bi bi-file-earmark-pdf"></i> Ver factura</a></div></div>`;
      b.style.display = 'none';
    } catch (e) {
      b.disabled = false;
      $('exFact').innerHTML = `<div class="mv-alert bad"><i class="bi bi-exclamation-circle"></i><div>${esc(e.message)}<br><small>Podés emitirla después desde Historial en la PC.</small></div></div>`;
    }
  }

  // ── Ventas guardadas sin internet ─────────────────────────────
  async function contarOffline() {
    if (!VENTA || !window.OfflineQueue || !OfflineQueue.contarPendientes) return;
    try {
      const n = await OfflineQueue.contarPendientes();
      const total = typeof n === 'number' ? n : ((n && (n.pendientes || 0) + (n.errores || 0)) || 0);
      $('btnOffline').style.display = total ? '' : 'none';
      $('offlineDot').style.display = total ? 'flex' : 'none';
      $('offlineDot').textContent = total;
    } catch (_) {}
  }
  if (VENTA) {
    $('btnOffline').addEventListener('click', () => { if (window.OfflineQueue && OfflineQueue.abrirDetalle) OfflineQueue.abrirDetalle(); });
    window.addEventListener('axsoft:sync', () => { contarOffline(); cargarCatalogo(); });
    window.addEventListener('online', () => setTimeout(contarOffline, 3000));
  }

  // ════════════════════════════════════════════════════════════════
  // ENTREGAR UN PEDIDO (venta que viene de /movil/vender?pedido=ID)
  // ════════════════════════════════════════════════════════════════
  async function cargarPedidoParaEntregar(id) {
    try {
      const p = await AX.api('/distribucion/api/pedidos/' + id);
      S.pedido = p;
      S.lista = p.lista_precio || 'minorista';
      S.cliente = p.cliente || { id: p.cliente_id, nombre: p.cliente_nombre };
      S.cart = p.items.map((it, i) => {
        const sku = it.sku || `DEPTO-PED${p.id}-${i}`;
        return { sku, name: it.nombre, price: Number(it.precio), price_base: Number(it.precio), qty: Number(it.cantidad), fijo: true, isMayorista: false, isTier: false };
      });
      const entregado = p.estado === 'entregado';
      $('banner').innerHTML = `<div class="mv-alert ${entregado ? 'ok' : 'info'}" style="margin-bottom:10px"><i class="bi bi-${entregado ? 'check-circle' : 'truck'}"></i><div>
        <b>Pedido #${p.id}</b> de ${esc(p.cliente_nombre)} · entrega ${esc(p.fecha_entrega || '')}<br>
        ${entregado ? 'Este pedido ya fue entregado' + (p.sale_id ? ' (venta #' + p.sale_id + ')' : '') + '.' : 'Revisá las cantidades (si faltó algo, ajustalo) y cobrá.'}
        ${p.observaciones ? `<br><i>“${esc(p.observaciones)}”</i>` : ''}</div></div>`;
      pintarCliente(); renderCarrito(); render();
      if (!entregado && S.cart.length) setTimeout(() => AX.sheet.abrir('shCarrito'), 300);
    } catch (e) {
      $('banner').innerHTML = `<div class="mv-alert bad" style="margin-bottom:10px"><i class="bi bi-exclamation-circle"></i><div>No se pudo cargar el pedido: ${esc(e.message)}</div></div>`;
    }
  }

  // ════════════════════════════════════════════════════════════════
  // PEDIDOS (modo pedido)
  // ════════════════════════════════════════════════════════════════
  function proximaVisita(c) {
    const dias = ['dom', 'lun', 'mar', 'mie', 'jue', 'vie', 'sab'];
    const lista = String((c && c.dias_visita) || '').split(',').filter(Boolean);
    if (!lista.length) return null;
    const hoy = AX.hoy();
    for (let i = 1; i <= 7; i++) {
      const f = AX.sumarDias(hoy, i);
      const [y, m, d] = f.split('-').map(Number);
      if (lista.includes(dias[new Date(y, m - 1, d).getDay()])) return f;
    }
    return null;
  }

  function abrirConfirmarPedido() {
    if (!S.cliente) { AX.toast('Elegí el cliente del pedido', 'warn'); abrirClientes(); return; }
    if (!S.cart.length) return;
    const c = S.cliente;
    const saldo = Number(c.saldo || 0);
    $('cpCliente').innerHTML = `<div class="mv-li on" style="cursor:default"><div class="av">${esc(c.nombre[0].toUpperCase())}</div>
      <div class="info"><div class="t">${esc(c.nombre)}</div><div class="d">${esc([c.direccion, c.localidad, c.zona ? 'Zona ' + c.zona : ''].filter(Boolean).join(' · ') || 'Sin dirección')}</div></div>
      ${saldo > 0.009 ? `<span class="mv-badge bad">Debe ${fmt(saldo)}</span>` : ''}</div>`;
    const hoy = AX.hoy(), man = AX.sumarDias(hoy, 1), prox = proximaVisita(c);
    if (!$('cpFecha').value || !S.editando) $('cpFecha').value = (S.editando && S.editando.fecha_entrega) || prox || man;
    const ops = [[hoy, 'Hoy'], [man, 'Mañana']];
    if (prox && prox !== man) ops.push([prox, 'Próx. visita (' + AX.fechaLarga(prox).split(',')[0] + ')']);
    $('cpFechaQuick').innerHTML = ops.map(([f, l]) => `<button type="button" data-f="${f}">${l}</button>`).join('');
    $('cpTots').innerHTML = `<div class="r"><span>${S.cart.length} productos · ${fmtQ(unidades())} u.</span><span>Lista ${AX.precios.LISTAS[S.lista].label}</span></div><div class="r big"><span>Total</span><span>${fmt(subtotal())}</span></div>`;
    AX.sheet.cerrar('shCarrito');
    AX.sheet.abrir('shConfPedido');
  }

  function pendientesLocales() { try { return JSON.parse(localStorage.getItem(KEY_PED_PEND) || '[]'); } catch (_) { return []; } }
  function guardarPendientes(a) { try { localStorage.setItem(KEY_PED_PEND, JSON.stringify(a)); } catch (_) {} }
  async function enviarPendientes() {
    const pend = pendientesLocales(); if (!pend.length || !navigator.onLine) return;
    const quedan = [];
    for (const body of pend) {
      try { await AX.api('/distribucion/api/pedidos', { method: 'POST', body }); }
      catch (e) { if (e.red) quedan.push(body); else { quedan.push({ ...body, _error: e.message }); } }
    }
    guardarPendientes(quedan);
    if (pend.length > quedan.length) AX.toast(`Se enviaron ${pend.length - quedan.length} pedido(s) guardados sin internet`, 'ok');
  }

  async function guardarPedido() {
    if (S.enviando) return;
    const body = {
      cliente_id: S.cliente.id,
      items: S.cart.map(i => ({ sku: i.balanza ? null : i.sku, nombre: i.name, cantidad: i.qty, precio: i.price })),
      fecha_entrega: $('cpFecha').value || null,
      observaciones: $('cpObs').value.trim() || null,
      lista_precio: S.lista,
    };
    S.enviando = true; const b = $('btnGuardarPedido'); b.disabled = true;
    let pedido = null, offline = false;
    try {
      if (S.editando) pedido = await AX.api('/distribucion/api/pedidos/' + S.editando.id, { method: 'PUT', body });
      else {
        body.client_uuid = AX.uuid();
        try { pedido = await AX.api('/distribucion/api/pedidos', { method: 'POST', body }); }
        catch (e) {
          if (!e.red) throw e;
          const p = pendientesLocales(); p.push(body); guardarPendientes(p); offline = true;
        }
      }
    } catch (e) {
      S.enviando = false; b.disabled = false; AX.beep('err'); AX.toast(e.message, 'err'); return;
    }
    S.enviando = false; b.disabled = false;
    AX.beep('ok'); AX.vibrar([30, 40, 30]);
    const resumen = { cliente: { ...S.cliente }, items: S.cart.map(i => ({ ...i })), total: subtotal(), fecha: body.fecha_entrega, id: pedido && pedido.id, offline };
    S.ultimoPedido = resumen;
    $('poTit').textContent = offline ? 'Pedido guardado en el celular' : (S.editando ? `Pedido #${pedido.id} actualizado` : `Pedido #${pedido.id} guardado`);
    $('poDet').innerHTML = `${esc(resumen.cliente.nombre)} · ${fmt(resumen.total)}<br>Entrega: ${esc(AX.fechaLarga(resumen.fecha || AX.hoy()))}`
      + (offline ? '<div class="mv-alert warn" style="margin-top:10px;text-align:left"><i class="bi bi-cloud-slash"></i><div>No hay internet. Se envía solo cuando vuelva la conexión (no cierres sesión).</div></div>' : '');
    AX.sheet.cerrar('shConfPedido');
    S.cart = []; borrarBorrador(); $('cpObs').value = ''; $('cpFecha').value = '';
    const eraEdicion = !!S.editando; S.editando = null;
    if (!eraEdicion) { S.cliente = null; S.lista = 'minorista'; }
    pintarCliente(); render();
    AX.sheet.abrir('shPedidoOk');
  }

  async function repetirUltimo() {
    if (!S.cliente) return;
    try {
      const lista = await AX.api(`/distribucion/api/pedidos?cliente_id=${S.cliente.id}&limit=1`);
      if (!lista || !lista.length) { AX.toast('Este cliente no tiene pedidos anteriores', 'warn'); return; }
      const p = await AX.api('/distribucion/api/pedidos/' + lista[0].id);
      let n = 0;
      for (const it of p.items) {
        const prod = it.sku && AX.catalogo.porSku.get(it.sku);
        if (prod) { agregar(prod, Number(it.cantidad), { forzar: true }); n++; }
      }
      AX.toast(n ? `Se cargaron ${n} productos del pedido #${p.id} (con precios de hoy)` : 'Los productos de ese pedido ya no existen', n ? 'ok' : 'warn');
    } catch (e) { AX.toast(e.message, 'err'); }
  }

  async function cargarParaEditar(id) {
    try {
      const p = await AX.api('/distribucion/api/pedidos/' + id);
      if (!['pendiente', 'preparado', 'no_entregado'].includes(p.estado)) { AX.toast('Este pedido ya no se puede modificar', 'warn'); }
      S.editando = p;
      S.lista = p.lista_precio || 'minorista';
      await cargarClientes();
      S.cliente = S.clientes.find(c => c.id === p.cliente_id) || p.cliente;
      S.cart = [];
      for (const it of p.items) {
        const prod = it.sku && AX.catalogo.porSku.get(it.sku);
        S.cart.push({
          sku: it.sku || `DEPTO-PED${p.id}-${S.cart.length}`, name: it.nombre, price: Number(it.precio), price_base: prod ? AX.precios.deLista(prod, S.lista) : Number(it.precio),
          price_mayorista: prod && prod.price_mayorista ? Number(prod.price_mayorista) : null, qty_mayorista: prod && prod.qty_mayorista ? Number(prod.qty_mayorista) : null,
          price_tiers: prod ? prod.price_tiers : null, qty: Number(it.cantidad), isMayorista: false, isTier: false,
        });
      }
      $('cpObs').value = p.observaciones || '';
      $('banner').innerHTML = `<div class="mv-alert info" style="margin-bottom:10px"><i class="bi bi-pencil-square"></i><div>Editando el <b>pedido #${p.id}</b> de ${esc(p.cliente_nombre)}.</div></div>`;
      pintarCliente(); renderCarrito(); render();
    } catch (e) { AX.toast('No se pudo abrir el pedido: ' + e.message, 'err'); }
  }

  if (PEDIDO) {
    $('cpFechaQuick').addEventListener('click', e => { const b = e.target.closest('[data-f]'); if (b) $('cpFecha').value = b.dataset.f; });
    $('btnGuardarPedido').addEventListener('click', guardarPedido);
    $('btnPoNuevo').addEventListener('click', () => { AX.sheet.cerrar('shPedidoOk'); if (M.editarId) { location.href = '/movil/pedido'; return; } setTimeout(abrirClientes, 250); });
    $('btnPoWa').addEventListener('click', () => {
      const r = S.ultimoPedido; if (!r) return;
      const t = `*Pedido${r.id ? ' #' + r.id : ''} — ${M.cfg.empresa_nombre || ''}*\nCliente: ${r.cliente.nombre}\nEntrega: ${AX.fechaLarga(r.fecha || AX.hoy())}\n\n`
        + r.items.map(i => `${fmtQ(i.qty)} x ${i.name} — ${fmt(i.price * i.qty)}`).join('\n') + `\n\n*Total: ${fmt(r.total)}*\n¡Gracias!`;
      if (r.cliente.telefono) window.open(AX.wa(r.cliente.telefono, t), '_blank');
      else if (navigator.share) navigator.share({ text: t }).catch(() => {});
      else window.open('https://wa.me/?text=' + encodeURIComponent(t), '_blank');
    });
    window.addEventListener('online', enviarPendientes);
  }

  // ════════════════════════════════════════════════════════════════
  // ARRANQUE
  // ════════════════════════════════════════════════════════════════
  (async function init() {
    if (!CONSULTA) renderCarrito();
    await cargarCatalogo();
    if (CONSULTA) { setTimeout(() => { if (window.innerWidth >= 720) q.focus(); }, 300); return; }

    if (VENTA && M.pedidoId) { await cargarPedidoParaEntregar(M.pedidoId); }
    else if (PEDIDO && M.editarId) { await cargarParaEditar(M.editarId); }
    else {
      const b = leerBorrador();
      if (b && Array.isArray(b.cart) && b.cart.length) {
        S.cart = b.cart; S.lista = b.lista || 'minorista';
        if (b.clienteId) { await cargarClientes(); S.cliente = S.clientes.find(c => c.id === b.clienteId) || null; }
        AX.toast('Se recuperó lo que estabas cargando', 'ok');
      }
      if (M.clienteInicial) {
        await cargarClientes();
        const c = S.clientes.find(x => x.id === M.clienteInicial);
        if (c) elegirCliente(c, { silencioso: true });
      }
      pintarCliente(); render(); renderCarrito();
      if (PEDIDO && !S.cliente) abrirClientes();
    }
    if (VENTA) contarOffline();
    if (PEDIDO) enviarPendientes();
    cargarClientes();   // en segundo plano, para que el selector abra al instante
  })();
})();
