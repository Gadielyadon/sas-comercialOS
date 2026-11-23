/* ============================================================
   AxSoft · Dashboard "Centro de comando"
   - Lee el resumen del sistema (embebido en la página) y lo dibuja.
   - Se actualiza solo cada 60 s (GET /api/dashboard/resumen).
   - Gráficos 100% SVG/CSS propios: no depende de librerías externas
     (anda también con internet lento o cortado).
   ============================================================ */
(function () {
  'use strict';

  var root = document.getElementById('dx');
  if (!root) return;

  /* ── Utilidades ─────────────────────────────────────────── */
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
  var esc = function (v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  };
  var clamp = function (v, a, b) { return Math.min(b, Math.max(a, v)); };
  var nf0 = new Intl.NumberFormat('es-AR', { maximumFractionDigits: 0 });
  var money = function (n) { n = Number(n) || 0; return (n < 0 ? '-' : '') + '$' + nf0.format(Math.abs(Math.round(n))); };
  var compact = function (n) {
    n = Number(n) || 0;
    var a = Math.abs(n), s = n < 0 ? '-' : '';
    var f1 = function (x) { return (Math.round(x * 10) / 10).toString().replace('.', ','); };
    if (a >= 1e9) return s + '$' + f1(a / 1e9) + ' MM';
    if (a >= 1e6) return s + '$' + f1(a / 1e6) + ' M';
    if (a >= 1e4) return s + '$' + nf0.format(Math.round(a / 1e3)) + ' mil';
    return money(n);
  };
  var FMT = {
    money: money,
    compact: compact,
    int: function (n) { return nf0.format(Math.round(n)); },
    pct: function (n) { return Math.round(n) + '%'; }
  };
  var DIAS = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];
  var DIAS_PL = ['domingos', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábados'];
  var MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
  var MESES_L = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
  var uid = 0;
  var nid = function (p) { return p + (++uid); };
  var plural = function (n, s, p) { return n + ' ' + (n === 1 ? s : p); };

  function parseF(v) { return v ? new Date(String(v).replace(' ', 'T')) : new Date(); }
  function ymd(f) { var p = String(f).split('-'); return new Date(+p[0], +p[1] - 1, +p[2]); }
  function dayLabel(f) { var d = ymd(f); return DIAS[d.getDay()] + ' ' + d.getDate(); }
  function rel(v) {
    var d = parseF(v), s = Math.round((Date.now() - d.getTime()) / 1000);
    if (isNaN(s)) return '';
    if (s < 60) return 'ahora';
    if (s < 3600) return 'hace ' + Math.floor(s / 60) + ' min';
    if (s < 86400) return 'hace ' + Math.floor(s / 3600) + ' h';
    var dd = Math.floor(s / 86400);
    if (dd < 31) return 'hace ' + dd + (dd === 1 ? ' día' : ' días');
    return d.getDate() + ' ' + MESES[d.getMonth()] + ' ' + d.getFullYear();
  }

  /* ── Estado ─────────────────────────────────────────────── */
  var DX = null;
  try { DX = JSON.parse($('#dxData').textContent); } catch (e) { DX = null; }

  var store = { get: function (k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
                set: function (k, v) { try { localStorage.setItem(k, v); } catch (e) { /* sin storage */ } } };
  var reduce = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  var fxPref = store.get('dx_fx');
  var fxOff = fxPref === 'off' || (fxPref == null && reduce);

  var S = {
    lineRange: 30,
    metodos: null,
    vals: {},
    lastSig: '',
    lastLoad: Date.now(),
    online: true,
    period: { modo: 'dia', fecha: null, activo: false, data: null }
  };

  /* ── Contadores animados ────────────────────────────────── */
  function N(key, to, fmt, tag) {
    tag = tag || 'span';
    to = Number(to) || 0;
    return '<' + tag + ' class="dx-num" data-key="' + key + '" data-to="' + to + '" data-fmt="' + fmt + '">' +
      (FMT[fmt] || FMT.int)(to) + '</' + tag + '>';
  }
  function hydrate(scope) {
    $$('.dx-num', scope).forEach(function (el) {
      var to = Number(el.getAttribute('data-to')), key = el.getAttribute('data-key');
      var f = FMT[el.getAttribute('data-fmt')] || FMT.int;
      var from = S.vals[key] == null ? 0 : S.vals[key];
      S.vals[key] = to;
      if (fxOff || from === to) { el.textContent = f(to); return; }
      var t0 = performance.now(), dur = 1000;
      (function step(t) {
        var k = Math.min(1, (t - t0) / dur), e = 1 - Math.pow(1 - k, 3);
        el.textContent = f(from + (to - from) * e);
        if (k < 1) requestAnimationFrame(step);
      })(t0);
    });
  }
  // Barras / anillos / donut: arrancan en 0 y se llenan al renderizar
  function animateIn(scope) {
    requestAnimationFrame(function () {
      requestAnimationFrame(function () {
        $$('.bar-fill[data-w]', scope).forEach(function (b) { b.style.width = b.getAttribute('data-w') + '%'; });
        $$('.ring .prg[data-off]', scope).forEach(function (c) { c.style.strokeDashoffset = c.getAttribute('data-off'); });
        $$('.donut .seg[data-da]', scope).forEach(function (c) { c.style.strokeDasharray = c.getAttribute('data-da'); });
      });
    });
  }

  /* ── Mini gráficos SVG ──────────────────────────────────── */
  function smooth(pts, minY, maxY) {
    if (pts.length < 2) return '';
    var d = 'M' + pts[0][0].toFixed(1) + ',' + pts[0][1].toFixed(1);
    for (var i = 0; i < pts.length - 1; i++) {
      var p0 = pts[i - 1] || pts[i], p1 = pts[i], p2 = pts[i + 1], p3 = pts[i + 2] || p2;
      var c1x = p1[0] + (p2[0] - p0[0]) / 6, c1y = clamp(p1[1] + (p2[1] - p0[1]) / 6, minY, maxY);
      var c2x = p2[0] - (p3[0] - p1[0]) / 6, c2y = clamp(p2[1] - (p3[1] - p1[1]) / 6, minY, maxY);
      d += 'C' + c1x.toFixed(1) + ',' + c1y.toFixed(1) + ' ' + c2x.toFixed(1) + ',' + c2y.toFixed(1) + ' ' + p2[0].toFixed(1) + ',' + p2[1].toFixed(1);
    }
    return d;
  }
  function niceMax(v) {
    if (v <= 0) return 1;
    var p = Math.pow(10, Math.floor(Math.log(v) / Math.LN10)), m = v / p;
    return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 2.5 ? 2.5 : m <= 5 ? 5 : 10) * p;
  }

  function spark(vals) {
    var n = vals.length;
    if (n < 2) return '';
    var w = 160, h = 46, pad = 4, max = Math.max.apply(null, vals.concat([0]));
    var id = nid('sp');
    var pts = vals.map(function (v, i) {
      return [pad + i * (w - 2 * pad) / (n - 1), max > 0 ? h - pad - (v / max) * (h - 2 * pad) : h - pad];
    });
    var line = smooth(pts, 0, h);
    var last = pts[n - 1];
    return '<div class="spark"><svg viewBox="0 0 ' + w + ' ' + h + '" preserveAspectRatio="none">' +
      '<defs><linearGradient id="' + id + '" x1="0" y1="0" x2="0" y2="1">' +
      '<stop offset="0" stop-color="var(--k2)" stop-opacity=".38"/><stop offset="1" stop-color="var(--k2)" stop-opacity="0"/></linearGradient></defs>' +
      '<path d="' + line + ' L' + last[0] + ',' + h + ' L' + pts[0][0] + ',' + h + ' Z" fill="url(#' + id + ')"/>' +
      '<path d="' + line + '" fill="none" stroke="var(--k2)" stroke-width="2" stroke-linecap="round" vector-effect="non-scaling-stroke" style="filter:drop-shadow(0 0 4px var(--k2))"/>' +
      '</svg><i class="spark-dot" style="left:' + (last[0] / w * 100).toFixed(2) + '%;top:' + (last[1] / h * 100).toFixed(2) + '%"></i></div>';
  }

  function chipDelta(p) {
    if (p == null) return '';
    if (p > 0) return '<span class="chip up">▲ ' + p + '%</span>';
    if (p < 0) return '<span class="chip down">▼ ' + Math.abs(p) + '%</span>';
    return '<span class="chip flat">= 0%</span>';
  }
  function bar(pct, c1, c2) {
    var p = clamp(pct, 0, 100);
    return '<div class="bar-track"><div class="bar-fill" data-w="' + p.toFixed(1) + '" style="--b1:' + c1 + ';--b2:' + c2 + ';--bg:' + c1 + '99"></div></div>';
  }
  function empty(icon, txt) { return '<div class="dx-empty"><i class="bi ' + icon + '"></i>' + txt + '</div>'; }

  /* ── Gráfico de líneas (30 días / 7 días) ───────────────── */
  function lineChart(host, o) {
    var W = 720, H = 250, L = 58, R = 16, T = 14, B = 30, iw = W - L - R, ih = H - T - B;
    var n = o.cur.length;
    if (!n) { host.innerHTML = empty('bi-graph-up', 'Todavía no hay ventas para graficar'); return; }
    var mx = niceMax(Math.max.apply(null, o.cur.concat(o.prev || [], [1])));
    var x = function (i) { return n === 1 ? L + iw / 2 : L + i * iw / (n - 1); };
    var y = function (v) { return T + ih - (v / mx) * ih; };
    var id = nid('lc');
    var pts = o.cur.map(function (v, i) { return [x(i), y(v)]; });
    var line = smooth(pts, T, T + ih);
    var area = line + ' L' + x(n - 1).toFixed(1) + ',' + (T + ih) + ' L' + x(0).toFixed(1) + ',' + (T + ih) + ' Z';
    var prevLine = (o.prev && o.prev.length === n) ? smooth(o.prev.map(function (v, i) { return [x(i), y(v)]; }), T, T + ih) : '';

    var grid = '';
    for (var g = 0; g <= 4; g++) {
      var gv = mx * g / 4, gy = y(gv);
      grid += '<line x1="' + L + '" x2="' + (W - R) + '" y1="' + gy + '" y2="' + gy + '" stroke="rgba(130,170,255,' + (g === 0 ? '.28' : '.1') + ')" stroke-dasharray="' + (g === 0 ? '0' : '3 5') + '"/>' +
              '<text x="' + (L - 9) + '" y="' + (gy + 4) + '" text-anchor="end" fill="#6f84ab" font-size="11" font-family="JetBrains Mono,monospace">' + esc(compact(gv).replace('$', '')) + '</text>';
    }
    var step = n > 14 ? 5 : 1, xl = '';
    for (var i = 0; i < n; i += step) {
      var lab = n > 8 ? (ymd(o.dates[i]).getDate() + ' ' + MESES[ymd(o.dates[i]).getMonth()]) : dayLabel(o.dates[i]);
      xl += '<text x="' + x(i) + '" y="' + (H - 8) + '" text-anchor="middle" fill="#6f84ab" font-size="11">' + esc(lab) + '</text>';
    }
    var hasData = o.cur.some(function (v) { return v > 0; });
    var lastP = pts[n - 1];

    host.innerHTML =
      '<div class="line-wrap"><svg class="line-svg" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Ventas por día">' +
      '<defs><linearGradient id="' + id + 'a" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#4f8bff" stop-opacity=".42"/><stop offset="1" stop-color="#4f8bff" stop-opacity="0"/></linearGradient>' +
      '<linearGradient id="' + id + 'l" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#22d3ee"/><stop offset="1" stop-color="#7c9dff"/></linearGradient>' +
      '<filter id="' + id + 'g" x="-10%" y="-30%" width="120%" height="160%"><feGaussianBlur stdDeviation="5"/></filter></defs>' +
      grid + xl +
      (prevLine ? '<path d="' + prevLine + '" fill="none" stroke="#5f7399" stroke-width="1.6" stroke-dasharray="5 5" opacity=".85"/>' : '') +
      '<path d="' + area + '" fill="url(#' + id + 'a)"/>' +
      '<path d="' + line + '" fill="none" stroke="url(#' + id + 'l)" stroke-width="7" opacity=".45" filter="url(#' + id + 'g)"/>' +
      '<path class="lc-main" d="' + line + '" fill="none" stroke="url(#' + id + 'l)" stroke-width="2.6" stroke-linecap="round"/>' +
      (hasData ? '<circle cx="' + lastP[0] + '" cy="' + lastP[1] + '" r="9" fill="#22d3ee" opacity=".22"><animate attributeName="r" values="5;12;5" dur="2.4s" repeatCount="indefinite"/></circle>' +
        '<circle cx="' + lastP[0] + '" cy="' + lastP[1] + '" r="4.2" fill="#fff" stroke="#22d3ee" stroke-width="2"/>' : '') +
      '<line class="lc-guide" x1="0" x2="0" y1="' + T + '" y2="' + (T + ih) + '" stroke="#9dc0ff" stroke-width="1" stroke-dasharray="3 4" opacity="0"/>' +
      '<circle class="lc-dot" r="5.5" cx="0" cy="0" fill="#fff" stroke="#4f8bff" stroke-width="2.5" opacity="0"/>' +
      '<rect class="lc-hit" x="' + L + '" y="' + T + '" width="' + iw + '" height="' + ih + '" fill="transparent"/>' +
      '</svg><div class="line-tip"></div></div>' +
      (hasData ? '' : '<div class="hint" style="text-align:center">Sin ventas en este período.</div>');

    var svg = $('svg', host), tip = $('.line-tip', host), guide = $('.lc-guide', host), dot = $('.lc-dot', host), hit = $('.lc-hit', host), wrap = $('.line-wrap', host);
    if (!hit) return;
    var path = $('.lc-main', host);
    if (path && !fxOff && path.getTotalLength) {
      var len = path.getTotalLength();
      path.style.strokeDasharray = len; path.style.strokeDashoffset = len;
      path.getBoundingClientRect();
      path.style.transition = 'stroke-dashoffset 1.4s cubic-bezier(.2,.8,.2,1)';
      requestAnimationFrame(function () { path.style.strokeDashoffset = 0; });
    }
    function move(e) {
      var r = svg.getBoundingClientRect(), px = (e.clientX - r.left) / r.width * W;
      var i = clamp(Math.round((px - L) / iw * (n - 1)), 0, n - 1);
      var cx = x(i), cy = y(o.cur[i]);
      guide.setAttribute('x1', cx); guide.setAttribute('x2', cx); guide.setAttribute('opacity', '1');
      dot.setAttribute('cx', cx); dot.setAttribute('cy', cy); dot.setAttribute('opacity', '1');
      var d = ymd(o.dates[i]);
      tip.innerHTML = '<div class="p">' + esc(DIAS[d.getDay()] + ' ' + d.getDate() + ' ' + MESES[d.getMonth()]) + '</div><b>' + money(o.cur[i]) + '</b>' +
        '<div class="p">' + plural(o.n[i] || 0, 'venta', 'ventas') + '</div>' +
        (o.prev && o.prev.length === n ? '<div class="p">Antes: ' + money(o.prev[i]) + '</div>' : '');
      var left = clamp(cx / W * r.width, 80, r.width - 80);
      tip.style.left = left + 'px'; tip.style.top = (cy / H * r.height) + 'px'; tip.classList.add('on');
      void wrap;
    }
    function out() { tip.classList.remove('on'); guide.setAttribute('opacity', '0'); dot.setAttribute('opacity', '0'); }
    hit.addEventListener('pointermove', move);
    hit.addEventListener('pointerdown', move);
    hit.addEventListener('pointerleave', out);
  }

  /* ── Render: KPIs ───────────────────────────────────────── */
  function kpi(o) {
    return '<div class="dx-card kpi ' + o.cls + '" data-tilt><div class="kpi-top"><span class="kpi-label">' + o.label +
      '</span><span class="kpi-ico"><i class="bi ' + o.ico + '"></i></span></div><div class="kpi-val">' + o.val +
      '</div><div class="kpi-sub">' + o.sub + '</div>' + (o.extra || '') + '</div>';
  }

  function periodoEtiqueta() {
    var p = S.period, f = p.fecha || DX.hoy, a = f.split('-').map(Number);
    if (p.modo === 'dia') return f === DX.hoy ? 'hoy' : 'el ' + String(a[2]).padStart(2, '0') + '/' + String(a[1]).padStart(2, '0') + '/' + a[0];
    if (p.modo === 'mes') return 'en ' + MESES_L[a[1] - 1] + ' ' + a[0];
    return 'en ' + a[0];
  }

  function renderKpis() {
    var v = DX.ventas, g = DX.ganancia, host = $('#dxKpis');
    var ser = v.serie || [];
    var last14 = ser.slice(-14);
    var pd = S.period.activo && S.period.data && S.period.data.ok ? S.period.data : null;
    var et = pd ? periodoEtiqueta() : null;
    var cards = [];

    // 1 · Vendido
    if (pd) {
      cards.push(kpi({ cls: 'k-blue', ico: 'bi-cash-stack', label: 'Vendido ' + et, val: N('k1', pd.total_vendido, 'money'),
        sub: '<span>' + plural(pd.count_ventas, 'transacción', 'transacciones') + '</span>' }));
    } else {
      cards.push(kpi({ cls: 'k-blue', ico: 'bi-cash-stack', label: 'Vendido hoy', val: N('k1', v.hoy.total, 'money'),
        sub: v.hoy.diffPct != null ? chipDelta(v.hoy.diffPct) + '<span>vs ayer (' + money(v.hoy.ayer) + ')</span>'
          : (v.hoy.ayer > 0 ? '<span>vs ayer ' + money(v.hoy.ayer) + '</span>' : '<span>Ayer sin ventas</span>'),
        extra: spark(last14.map(function (d) { return d.t; })) }));
    }
    // 2 · Ventas
    if (pd) {
      cards.push(kpi({ cls: 'k-violet', ico: 'bi-bag-check', label: 'Ventas ' + et, val: N('k2', pd.count_ventas, 'int'), sub: '<span>cantidad de ventas</span>' }));
    } else {
      cards.push(kpi({ cls: 'k-violet', ico: 'bi-bag-check', label: 'Ventas del día', val: N('k2', v.hoy.count, 'int'),
        sub: '<span>' + v.hoy.ayerCount + ' ayer</span>' + (v.hoy.fiado > 0 ? '<span class="chip flat">' + money(v.hoy.fiado) + ' a cta. cte.</span>' : ''),
        extra: spark(last14.map(function (d) { return d.n; })) }));
    }
    // 3 · Ticket
    if (pd) {
      cards.push(kpi({ cls: 'k-mint', ico: 'bi-receipt', label: 'Ticket promedio ' + et, val: N('k3', pd.ticket_promedio, 'money'), sub: '<span>promedio por venta</span>' }));
    } else {
      cards.push(kpi({ cls: 'k-mint', ico: 'bi-receipt', label: 'Ticket promedio', val: N('k3', v.hoy.ticket, 'money'),
        sub: '<span>mes: ' + money(v.mes.ticket) + ' por venta</span>',
        extra: spark(last14.map(function (d) { return d.n ? d.t / d.n : 0; })) }));
    }
    // 4 · Mes (siempre del mes en curso)
    cards.push(kpi({ cls: 'k-amber', ico: 'bi-calendar2-week', label: 'Vendido en el mes', val: N('k4', v.mes.total, 'money'),
      sub: (v.mes.diffPct != null ? chipDelta(v.mes.diffPct) + '<span>vs mes pasado</span>' : '<span>' + plural(v.mes.count, 'venta', 'ventas') + '</span>') +
        (v.mes.proyeccion > 0 ? '<span class="chip flat">proy. ' + compact(v.mes.proyeccion) + '</span>' : ''),
      extra: spark(ser.map(function (d) { return d.t; })) }));
    // 5 · Ganancia
    var gan = pd ? { has: pd.hay_costos, val: pd.ganancia, cob: pd.cobertura_pct, marg: null } : { has: g.hayCostos, val: g.mes, cob: g.cobertura, marg: g.margenPct };
    cards.push(kpi({ cls: 'k-rose', ico: 'bi-graph-up-arrow', label: pd ? 'Ganancia ' + et : 'Ganancia del mes',
      val: gan.has ? N('k5', gan.val, 'money') : '<span style="font-size:.62em;color:var(--mut)">Sin costos</span>',
      sub: gan.has
        ? (gan.marg != null ? '<span class="chip up">' + gan.marg + '% de margen</span>' : '') + (gan.cob < 100 ? '<span>sobre el ' + gan.cob + '% de lo vendido</span>' : '<span>según el costo cargado</span>')
        : '<a href="/inventario" style="color:var(--cyan);font-weight:700">Cargá el costo de tus productos →</a>',
      extra: gan.has && gan.marg != null ? '<div style="margin-top:auto;position:relative;z-index:1">' + bar(gan.marg, '#f43f5e', '#fb923c') + '</div>' : '' }));

    host.innerHTML = cards.join('');
    hydrate(host); animateIn(host);
  }

  /* ── Render: línea 30 / 7 días ──────────────────────────── */
  function renderLine() {
    var v = DX.ventas, ser = v.serie || [], rng = S.lineRange;
    var cur = ser.slice(-rng), prev = rng === 7 ? ser.slice(-14, -7) : (v.seriePrev || []);
    var tot = cur.reduce(function (a, d) { return a + d.t; }, 0), tot0 = prev.reduce(function (a, b) { return a + (b.t != null ? b.t : b); }, 0);
    var best = cur.reduce(function (a, d) { return d.t > a.t ? d : a; }, { t: 0, f: null });
    var delta = tot0 > 0 ? Math.round((tot - tot0) / tot0 * 100) : null;
    $('#dxLineStats').innerHTML =
      '<div class="line-stat"><small>Total ' + rng + ' días</small><b>' + N('ls1' + rng, tot, 'money') + '</b></div>' +
      '<div class="line-stat"><small>Promedio diario</small><b>' + N('ls2' + rng, cur.length ? tot / cur.length : 0, 'money') + '</b></div>' +
      '<div class="line-stat"><small>Mejor día</small><b>' + (best.f ? esc(dayLabel(best.f)) + ' · ' + compact(best.t) : '—') + '</b></div>' +
      '<div class="line-stat"><small>vs período anterior</small><b>' + (delta == null ? '—' : chipDelta(delta)) + '</b></div>';
    hydrate($('#dxLineStats'));
    lineChart($('#dxLineHost'), {
      dates: cur.map(function (d) { return d.f; }), cur: cur.map(function (d) { return d.t; }),
      n: cur.map(function (d) { return d.n; }), prev: prev.map(function (d) { return d.t != null ? d.t : d; })
    });
    $$('#dxLineSeg button').forEach(function (b) { b.classList.toggle('on', +b.getAttribute('data-r') === rng); });
  }

  /* ── Render: Pulso del mes (resultado + anillos) ────────── */
  function gauge(o) {
    var r = 38, C = 2 * Math.PI * r, p = clamp(o.pct, 0, 100), id = nid('rg');
    return '<div class="ring"><svg viewBox="0 0 96 96"><defs><linearGradient id="' + id + '" x1="0" y1="0" x2="1" y2="1">' +
      '<stop offset="0" stop-color="' + o.c1 + '"/><stop offset="1" stop-color="' + o.c2 + '"/></linearGradient></defs>' +
      '<circle class="trk" cx="48" cy="48" r="' + r + '"/>' +
      '<circle class="prg" cx="48" cy="48" r="' + r + '" stroke="url(#' + id + ')" style="--rc:' + o.c1 + '" stroke-dasharray="' + C.toFixed(1) +
      '" stroke-dashoffset="' + C.toFixed(1) + '" data-off="' + (C * (1 - p / 100)).toFixed(1) + '"/>' +
      '<text class="rv" x="48" y="48">' + N(o.key, o.pct, 'pct', 'tspan') + '</text></svg><b>' + esc(o.label) + '</b><span>' + esc(o.sub) + '</span></div>';
  }

  function renderPulso() {
    var d = DX, v = d.ventas, host = $('#dxPulso'), html = '';
    if (d.resultado) {
      var r = d.resultado, pos = r.neto >= 0;
      html += '<div class="line-stats" style="margin-bottom:16px">' +
        '<div class="line-stat"><small>Ingresos (ventas)</small><b>' + N('pu1', r.ingresos, 'compact') + '</b></div>' +
        '<div class="line-stat"><small>Gastos pagados</small><b>' + N('pu2', r.egresos, 'compact') + '</b></div>' +
        '<div class="line-stat"><small>Resultado</small><b style="color:' + (pos ? 'var(--mint)' : 'var(--rose)') + '">' + N('pu3', r.neto, 'compact') + '</b></div></div>';
    }
    var G = [];
    if (v.mes.antCompleto > 0) G.push({ key: 'g1', pct: v.mes.total / v.mes.antCompleto * 100, label: 'Ritmo del mes', sub: money(v.mes.total) + ' de ' + money(v.mes.antCompleto) + ' del mes pasado', c1: '#4f8bff', c2: '#22d3ee' });
    if (d.ganancia.hayCostos && d.ganancia.margenPct != null) G.push({ key: 'g2', pct: d.ganancia.margenPct, label: 'Margen de ganancia', sub: 'sobre lo vendido este mes', c1: '#10b981', c2: '#34e0a1' });
    if (d.inventario && d.inventario.saludablePct != null) {
      var sp = d.inventario.saludablePct;
      G.push({ key: 'g3', pct: sp, label: 'Stock saludable', sub: d.inventario.sinStock + ' sin stock · ' + d.inventario.bajo + ' bajos', c1: sp < 50 ? '#fb7185' : '#34e0a1', c2: sp < 50 ? '#fb923c' : '#22d3ee' });
    }
    if (d.gastos && d.gastos.pagadoPct != null) G.push({ key: 'g4', pct: d.gastos.pagadoPct, label: 'Gastos pagados', sub: money(d.gastos.pendienteMes) + ' pendientes del mes', c1: '#9b7bff', c2: '#c084fc' });
    if (d.pedidos.alDiaPct != null) G.push({ key: 'g5', pct: d.pedidos.alDiaPct, label: 'Pedidos al día', sub: plural(d.pedidos.pendientes, 'pendiente', 'pendientes') + ' · ' + d.pedidos.vencidos + ' fuera de fecha', c1: '#fbbf24', c2: '#fde047' });
    if (d.presupuestos && d.presupuestos.aprobacionPct != null) G.push({ key: 'g6', pct: d.presupuestos.aprobacionPct, label: 'Presupuestos aprobados', sub: d.presupuestos.aprobado + ' de ' + (d.presupuestos.aprobado + d.presupuestos.rechazado) + ' resueltos', c1: '#22d3ee', c2: '#4f8bff' });
    if (v.hoy.total > 0) G.push({ key: 'g7', pct: v.hoy.cobrado / v.hoy.total * 100, label: 'Cobrado hoy', sub: v.hoy.fiado > 0 ? money(v.hoy.fiado) + ' quedó a cta. cte.' : 'sin ventas fiadas', c1: '#34e0a1', c2: '#4f8bff' });
    G = G.slice(0, 6);
    html += G.length ? '<div class="rings">' + G.map(gauge).join('') + '</div>' : empty('bi-speedometer2', 'Cuando haya movimiento vas a ver tus indicadores acá');
    host.innerHTML = html;
    hydrate(host); animateIn(host);
  }

  /* ── Render: Todas las secciones ────────────────────────── */
  function renderMods() {
    var d = DX, v = d.ventas, T = [];
    function tile(o) { T.push(o); }

    tile({ ico: 'bi-bag-check', mc: '#4f8bff', name: 'Ventas', href: '/historial', st: 'ok',
      big: N('m1', v.mes.count, 'int') + '<small>este mes</small>', sub: money(v.mes.total) + ' · hoy ' + v.hoy.count,
      bar: v.mes.antCompleto > 0 ? v.mes.total / v.mes.antCompleto * 100 : null, bl: 'vs mes pasado completo', c: ['#4f8bff', '#22d3ee'] });

    if (d.caja) {
      var cj = d.caja;
      tile({ ico: 'bi-cash-coin', mc: '#34e0a1', name: 'Caja', href: '/caja/turno', st: cj.diasAbierta ? 'crit' : (cj.abierta ? 'ok' : 'off'),
        big: cj.abierta ? 'Abierta' : 'Cerrada',
        sub: cj.abierta ? (cj.diasAbierta ? 'Abierta hace ' + plural(cj.diasAbierta, 'día', 'días') : 'Turno: ' + money(cj.turno.ventas) + ' · ' + plural(cj.turno.count, 'venta', 'ventas'))
          : (cj.ultimoCierre ? 'Último cierre ' + rel(cj.ultimoCierre.fecha) : 'Sin cierres registrados') });
    }
    if (d.inventario) {
      var iv = d.inventario;
      tile({ ico: 'bi-box-seam', mc: '#fbbf24', name: 'Inventario', href: '/inventario', st: iv.sinStock > 0 ? 'crit' : (iv.bajo > 0 ? 'warn' : 'ok'),
        big: N('m3', iv.productos, 'int') + '<small>productos</small>', sub: money(iv.valorVenta) + ' en stock a precio de venta',
        bar: iv.saludablePct, bl: 'stock saludable', c: iv.saludablePct != null && iv.saludablePct < 50 ? ['#fb7185', '#fb923c'] : ['#34e0a1', '#22d3ee'] });
    }
    if (d.vencimientos && d.vencimientos.hayLotes) {
      var vc = d.vencimientos;
      tile({ ico: 'bi-hourglass-split', mc: '#fb923c', name: 'Vencimientos', href: '/vencimientos', st: vc.vencidos > 0 ? 'crit' : (vc.d7 > 0 ? 'warn' : 'ok'),
        big: vc.vencidos > 0 ? N('m4', vc.vencidos, 'int') + '<small>vencidos</small>' : 'Al día',
        sub: vc.d7 > 0 ? plural(vc.d7, 'lote vence', 'lotes vencen') + ' esta semana' : 'Nada vence esta semana' });
    }
    if (d.clientes) {
      var cl = d.clientes;
      tile({ ico: 'bi-people', mc: '#9b7bff', name: 'Clientes', href: '/clientes', st: cl.deudores > 0 ? 'warn' : 'ok',
        big: N('m5', cl.total, 'int') + '<small>clientes</small>', sub: cl.deudores > 0 ? plural(cl.deudores, 'debe', 'deben') + ' ' + money(cl.deuda) : 'Todos al día',
        bar: cl.total > 0 ? (cl.total - cl.deudores) / cl.total * 100 : null, bl: 'sin deuda', c: ['#9b7bff', '#c084fc'] });
    }
    if (d.proveedores) {
      var pr = d.proveedores;
      tile({ ico: 'bi-truck', mc: '#22d3ee', name: 'Proveedores', href: '/proveedores', st: pr.conDeuda > 0 ? 'warn' : 'ok',
        big: N('m6', pr.total, 'int') + '<small>proveedores</small>', sub: pr.conDeuda > 0 ? 'Les debés ' + money(pr.deuda) : 'Sin deudas pendientes' });
    }
    if (d.gastos) {
      var ga = d.gastos;
      tile({ ico: 'bi-receipt', mc: '#fb7185', name: 'Gastos', href: '/gastos', st: ga.pendienteN > 0 ? 'warn' : 'ok',
        big: N('m7', ga.pagadoMes, 'compact') + '<small>pagado</small>', sub: ga.pendienteN > 0 ? plural(ga.pendienteN, 'gasto', 'gastos') + ' por pagar · ' + compact(ga.pendienteTotal) : 'Todo pagado',
        bar: ga.pagadoPct, bl: 'del mes pagado', c: ['#fb7185', '#fb923c'] });
    }
    var pe = d.pedidos;
    tile({ ico: 'bi-clipboard-check', mc: '#fbbf24', name: 'Pedidos', href: '/pedidos', st: pe.vencidos > 0 ? 'crit' : (pe.urgentes > 0 ? 'warn' : 'ok'),
      big: N('m8', pe.abiertos, 'int') + '<small>abiertos</small>', sub: plural(pe.urgentes, 'urgente', 'urgentes') + ' · ' + pe.vencidos + ' fuera de fecha',
      bar: pe.alDiaPct, bl: 'al día', c: ['#fbbf24', '#fde047'] });
    if (d.presupuestos) {
      var pp = d.presupuestos;
      tile({ ico: 'bi-file-earmark-text', mc: '#4f8bff', name: 'Presupuestos', href: '/presupuestos', st: 'ok',
        big: N('m9', pp.borrador + pp.enviado, 'int') + '<small>abiertos</small>', sub: plural(pp.enviado, 'enviado', 'enviados') + ' (' + compact(pp.montoEnviado) + ') · ' + plural(pp.aprobado, 'aprobado', 'aprobados'),
        bar: pp.aprobacionPct, bl: 'aprobación', c: ['#22d3ee', '#4f8bff'] });
    }
    if (d.remitos) {
      tile({ ico: 'bi-truck-flatbed', mc: '#34e0a1', name: 'Remitos', href: '/remitos', st: 'ok',
        big: N('m10', d.remitos.mes, 'int') + '<small>este mes</small>', sub: d.remitos.total + ' en total' });
    }
    if (d.facturacion && d.facturacion.habilitada) {
      var fa = d.facturacion;
      tile({ ico: 'bi-patch-check', mc: '#22d3ee', name: 'Facturación', href: '/afip/historial', st: 'ok',
        big: N('m11', fa.mes, 'int') + '<small>comprobantes</small>', sub: money(fa.montoMes) + (fa.notasCredito ? ' · ' + plural(fa.notasCredito, 'nota de crédito', 'notas de crédito') : ''),
        bar: fa.cobertura, bl: 'ventas facturadas', c: ['#22d3ee', '#34e0a1'] });
    }
    if (d.catalogo && d.catalogo.activa) {
      var ca = d.catalogo;
      tile({ ico: 'bi-shop', mc: '#c084fc', name: 'Catálogo online', href: '/catalogo', st: ca.pedidosNuevos > 0 ? 'warn' : 'ok',
        big: N('m12', ca.publicados, 'int') + '<small>publicados</small>', sub: ca.pedidosNuevos > 0 ? plural(ca.pedidosNuevos, 'pedido nuevo', 'pedidos nuevos') : 'Sin pedidos nuevos' });
    }
    if (d.sucursales && d.sucursales.length > 1) {
      var top = d.sucursales.slice().sort(function (a, b) { return b.mes - a.mes; })[0];
      tile({ ico: 'bi-diagram-3', mc: '#fb923c', name: 'Sucursales', href: '/sucursales', st: 'ok',
        big: N('m13', d.sucursales.length, 'int') + '<small>locales</small>', sub: top.mes > 0 ? 'Mejor del mes: ' + top.nombre : 'Sin ventas este mes' });
    }

    var host = $('#dxMods');
    host.innerHTML = T.map(function (t) {
      return '<a class="mod ' + t.st + '" href="' + t.href + '" style="--mc:' + t.mc + '">' +
        '<div class="mod-top"><span class="mod-name"><i class="bi ' + t.ico + '"></i>' + esc(t.name) + '</span><i class="bi bi-arrow-right mod-go"></i></div>' +
        '<div class="mod-big">' + t.big + '</div><div class="mod-sub">' + esc(t.sub || '') + '</div>' +
        (t.bar != null ? bar(t.bar, t.c[0], t.c[1]) + '<div class="mod-foot"><span>' + esc(t.bl) + '</span><span>' + Math.round(t.bar) + '%</span></div>' : '') +
        '</a>';
    }).join('');
    $('#dxModsCount').textContent = T.length + ' secciones';
    hydrate(host); animateIn(host);
  }

  /* ── Render: Alertas ────────────────────────────────────── */
  var NIV_ICO = { crit: 'bi-exclamation-octagon-fill', warn: 'bi-exclamation-triangle-fill', info: 'bi-info-circle-fill' };
  function renderAlertas() {
    var al = DX.alertas || [], host = $('#dxAlertas');
    var cnt = $('#dxAlertCount');
    cnt.textContent = al.length; cnt.classList.toggle('ok', al.length === 0);
    host.innerHTML = al.length
      ? '<div class="list">' + al.slice(0, 7).map(function (a) {
        return '<a class="li lvl-' + a.nivel + '" href="' + esc(a.href) + '"><span class="li-ico"><i class="bi ' + esc(a.icono) + '"></i></span>' +
          '<div class="li-main"><div class="li-t">' + esc(a.titulo) + '</div><div class="li-d">' + esc(a.detalle) + '</div></div>' +
          '<i class="bi ' + NIV_ICO[a.nivel] + '" style="color:var(--ic);font-size:13px"></i></a>';
      }).join('') + '</div>' + (al.length > 7 ? '<div class="hint">+ ' + (al.length - 7) + ' avisos más</div>' : '')
      : empty('bi-check2-circle', '<b style="color:var(--text)">Todo en orden</b><br>No hay nada que requiera tu atención.');
  }

  /* ── Render: Actividad ──────────────────────────────────── */
  var ACT = {
    venta: ['bi-bag-check', '#34e0a1'], anulacion: ['bi-x-octagon', '#fb7185'], cierre_caja: ['bi-cash-coin', '#fbbf24'],
    apertura_caja: ['bi-unlock', '#34e0a1'], pin_fallido: ['bi-shield-exclamation', '#fb7185']
  };
  function renderFeed() {
    var a = DX.actividad || [], host = $('#dxFeed');
    host.innerHTML = a.length ? '<div class="list tl">' + a.slice(0, 7).map(function (e) {
      var m = ACT[e.tipo] || ['bi-activity', '#4f8bff'];
      return '<div class="li" style="--ic:' + m[1] + '"><span class="li-ico"><i class="bi ' + m[0] + '"></i></span>' +
        '<div class="li-main"><div class="li-t">' + esc(e.titulo) + '</div><div class="li-d">' + esc(e.detalle) + (e.detalle ? ' · ' : '') + esc(rel(e.fecha)) + '</div></div>' +
        (e.monto != null ? '<div class="li-r">' + money(e.monto) + '</div>' : '') + '</div>';
    }).join('') + '</div>' : empty('bi-activity', 'Todavía no hay actividad');
  }

  /* ── Render: Stock crítico ──────────────────────────────── */
  function renderStock() {
    var card = $('#cStock'), iv = DX.inventario;
    if (!iv) { card.hidden = true; return; }
    card.hidden = false;
    var host = $('#dxStock'), html = '';
    if (!iv.criticos.length) html += empty('bi-check2-circle', '<b style="color:var(--text)">Stock en orden</b><br>Ningún producto en su mínimo.');
    else {
      html += '<div class="rank">' + iv.criticos.map(function (p) {
        var neg = p.stock < 0, zero = p.stock === 0;
        var lab = neg ? 'En negativo (' + p.stock + ')' : zero ? 'Sin stock' : p.stock + ' ud';
        var pc = p.stock > 0 ? p.stock / Math.max(p.min, 1) * 100 : 0;
        return '<div class="rank-row"><div class="rt"><span class="rn" title="' + esc(p.name) + '">' + esc(p.name) + '</span>' +
          '<span class="badge ' + (p.stock <= 0 ? 'r' : 'a') + '">' + esc(lab) + '</span></div>' + bar(Math.max(pc, p.stock <= 0 ? 3 : 0), p.stock <= 0 ? '#fb7185' : '#fbbf24', p.stock <= 0 ? '#fb923c' : '#fde047') + '</div>';
      }).join('') + '</div>';
    }
    html += '<div class="tot"><span>' + plural(iv.sinStock, 'sin stock', 'sin stock') + ' · ' + plural(iv.bajo, 'bajo', 'bajos') + '</span><a class="dx-more" href="/stock">Reponer →</a></div>';
    if (iv.estancadosN > 0) {
      html += '<div class="tot" style="border:0;padding-top:4px"><span>' + plural(iv.estancadosN, 'producto estancado', 'productos estancados') + ' (45+ días)</span><b>' + compact(iv.capitalEstancado) + '</b></div>';
    }
    host.innerHTML = html; animateIn(host);
  }

  /* ── Render: Columnas de los últimos 7 días (planas) ───── */
  function renderBars() {
    var ser = (DX.ventas.serie || []).slice(-7), host = $('#dxBars');
    var max = Math.max.apply(null, ser.map(function (d) { return d.t; }).concat([1]));
    var tot = ser.reduce(function (a, d) { return a + d.t; }, 0);
    if (!ser.length) { host.innerHTML = empty('bi-bar-chart', 'Sin datos'); return; }
    host.innerHTML = '<div class="cols7">' + ser.map(function (d, i) {
      var h = Math.max(2, Math.round(d.t / max * 100)), hoy = i === ser.length - 1;
      return '<div class="col7' + (hoy ? ' hoy' : '') + '" title="' + esc(dayLabel(d.f) + ': ' + money(d.t) + ' · ' + plural(d.n, 'venta', 'ventas')) + '">' +
        '<b>' + (d.t > 0 ? esc(compact(d.t).replace('$', '')) : '') + '</b><i style="height:' + h + '%;--dl:' + (i * 0.06).toFixed(2) + 's"></i><small>' + esc(dayLabel(d.f)) + '</small></div>';
    }).join('') + '</div><div class="hint">Total de la semana: <b>' + money(tot) + '</b>' +
      (DX.ventas.semana.diffPct != null ? ' · ' + chipDelta(DX.ventas.semana.diffPct) + ' vs semana anterior' : '') + '</div>';
  }

  /* ── Render: Métodos de pago (donut) ────────────────────── */
  var PAL = ['#4f8bff', '#34e0a1', '#fbbf24', '#9b7bff', '#fb7185', '#22d3ee', '#fb923c', '#c084fc'];
  function renderMetodos() {
    var v = DX.ventas, host = $('#dxMetodos');
    if (S.metodos == null) S.metodos = (v.metodosHoy && v.metodosHoy.length) ? 'hoy' : 'mes';
    var list = S.metodos === 'hoy' ? v.metodosHoy : v.metodosMes;
    $$('#dxMetSeg button').forEach(function (b) { b.classList.toggle('on', b.getAttribute('data-m') === S.metodos); });
    if (!list || !list.length) { host.innerHTML = empty('bi-credit-card-2-front', S.metodos === 'hoy' ? 'Sin ventas hoy todavía' : 'Sin ventas este mes'); return; }
    var tot = list.reduce(function (a, m) { return a + m.total; }, 0), r = 52, C = 2 * Math.PI * r, acc = 0;
    var segs = list.map(function (m, i) {
      var len = m.total / (tot || 1) * C, gap = list.length > 1 ? 3 : 0, col = PAL[i % PAL.length];
      var el = '<circle class="seg" cx="74" cy="74" r="' + r + '" stroke="' + col + '" style="--sc:' + col + '" stroke-dasharray="0 ' + C.toFixed(1) +
        '" data-da="' + Math.max(len - gap, 0.1).toFixed(1) + ' ' + C.toFixed(1) + '" stroke-dashoffset="' + (-acc).toFixed(1) + '"/>';
      acc += len; return el;
    }).join('');
    host.innerHTML = '<div class="donut-wrap"><div class="donut"><svg viewBox="0 0 148 148"><circle cx="74" cy="74" r="' + r + '" stroke="rgba(255,255,255,.07)"/>' + segs + '</svg>' +
      '<div class="donut-c"><b>' + N('dn' + S.metodos, tot, 'compact') + '</b><small>' + (S.metodos === 'hoy' ? 'hoy' : 'este mes') + '</small></div></div>' +
      '<div class="dl">' + list.map(function (m, i) {
        return '<div class="dl-row" style="--sc:' + PAL[i % PAL.length] + '"><span class="sw"></span><span class="nm" title="' + esc(m.metodo) + '">' + esc(m.metodo) + '</span><span class="pc">' + m.pct + '%</span></div>';
      }).join('') + '</div></div>';
    hydrate(host); animateIn(host);
  }

  /* ── Render: Horas ──────────────────────────────────────── */
  function renderHoras() {
    var v = DX.ventas, host = $('#dxHoras'), hs = v.horas || [], max = Math.max.apply(null, hs.concat([0]));
    if (max === 0) { host.innerHTML = empty('bi-clock-history', 'Sin ventas en los últimos 30 días'); return; }
    host.innerHTML = '<div class="hours">' + hs.map(function (n, h) {
      var pk = h === v.horaPico;
      return '<div class="hour' + (pk ? ' peak' : '') + '" title="' + h + ':00 hs · ' + plural(n, 'venta', 'ventas') + '"><i style="height:' + Math.max(n / max * 100, n > 0 ? 6 : 2) + '%;--o:' + (n / max).toFixed(2) + ';--dl:' + (h * 0.025).toFixed(2) + 's"></i><small>' + (h % 3 === 0 ? h : '') + '</small></div>';
    }).join('') + '</div><div class="hint">Tu hora fuerte son las <b>' + String(v.horaPico).padStart(2, '0') + ':00 hs</b>' +
      (v.mejorDia != null ? ' · y vendés más los <b>' + DIAS_PL[v.mejorDia] + '</b>' : '') + '</div>';
  }

  /* ── Render: Rankings (top, ganancia, gastos, deudas...) ── */
  function rankRows(rows, c1, c2, fmt) {
    var mx = Math.max.apply(null, rows.map(function (r) { return r.v; }).concat([1]));
    return '<div class="rank">' + rows.map(function (r, i) {
      return '<div class="rank-row"><div class="rt"><span class="rn" title="' + esc(r.n) + '"><em>' + (i + 1) + '</em>' + esc(r.n) + '</span><span class="rv">' + esc(fmt(r)) + '</span></div>' +
        bar(r.v / mx * 100, c1, c2) + '</div>';
    }).join('') + '</div>';
  }
  function renderRankings() {
    var d = DX, v = d.ventas, h;
    // Top vendidos
    h = $('#dxTop');
    h.innerHTML = v.top.length ? rankRows(v.top.map(function (p) { return { n: p.name, v: p.cantidad, m: p.monto }; }), '#4f8bff', '#22d3ee',
      function (r) { return FMT.int(r.v) + ' ud · ' + compact(r.m); }) : empty('bi-trophy', 'Todavía no hay ventas en los últimos 30 días');
    // Ganancia
    var cg = $('#cGanancia');
    h = $('#dxGanancia');
    if (!d.ganancia.hayCostos) {
      h.innerHTML = empty('bi-cash-coin', 'Cargá el costo de tus productos para ver qué te deja más ganancia.<br><a class="dx-more" href="/inventario">Ir a productos →</a>');
    } else if (!d.ganancia.top.length) {
      h.innerHTML = empty('bi-cash-coin', 'Sin ganancia para mostrar en los últimos 30 días');
    } else {
      h.innerHTML = rankRows(d.ganancia.top.map(function (p) { return { n: p.name, v: p.ganancia }; }), '#10b981', '#34e0a1', function (r) { return compact(r.v); });
    }
    cg.hidden = false;
    // Gastos
    var cgs = $('#cGastos');
    if (!d.gastos) cgs.hidden = true;
    else {
      cgs.hidden = false;
      var ga = d.gastos, hh = '';
      hh += ga.porCat.length ? rankRows(ga.porCat.map(function (c) { return { n: c.categoria, v: c.total }; }), '#fb7185', '#fb923c', function (r) { return compact(r.v); })
        : empty('bi-receipt', 'Sin gastos pagados este mes');
      hh += '<div class="tot"><span>Pagado este mes</span><b>' + money(ga.pagadoMes) + '</b></div>';
      if (ga.proximos.length) {
        hh += '<div class="sep"></div><div class="sub-t">Por pagar</div><div class="list">' + ga.proximos.slice(0, 3).map(function (g) {
          return '<div class="li"><div class="li-main"><div class="li-t">' + esc(g.descripcion) + '</div><div class="li-d">' + (g.vencido ? '<span class="badge r">Vencido</span> ' : '') + esc(g.fecha) + '</div></div><div class="li-r">' + compact(g.monto) + '</div></div>';
        }).join('') + '</div>';
      }
      $('#dxGastos').innerHTML = hh;
    }
    // Deudas
    var cd = $('#cDeudas');
    if (!d.clientes && !d.proveedores) cd.hidden = true;
    else {
      cd.hidden = false;
      var dd = '';
      if (d.clientes) {
        dd += '<div class="sub-t">Clientes que te deben</div>';
        dd += d.clientes.top.length ? rankRows(d.clientes.top.map(function (c) { return { n: c.nombre, v: c.saldo }; }), '#fb7185', '#fb923c', function (r) { return money(r.v); }) + '<div class="tot"><span>' + plural(d.clientes.deudores, 'cliente', 'clientes') + '</span><b>' + money(d.clientes.deuda) + '</b></div>'
          : '<div class="hint">Todos tus clientes están al día ✓</div>';
      }
      if (d.proveedores) {
        dd += (d.clientes ? '<div class="sep"></div>' : '') + '<div class="sub-t">Le debés a proveedores</div>';
        dd += d.proveedores.top.length ? rankRows(d.proveedores.top.map(function (c) { return { n: c.nombre, v: c.saldo }; }), '#9b7bff', '#c084fc', function (r) { return money(r.v); }) + '<div class="tot"><span>' + plural(d.proveedores.conDeuda, 'proveedor', 'proveedores') + '</span><b>' + money(d.proveedores.deuda) + '</b></div>'
          : '<div class="hint">No tenés deudas con proveedores ✓</div>';
      }
      $('#dxDeudas').innerHTML = dd;
    }
    // Sucursales
    var cs = $('#cSuc');
    if (!d.sucursales || d.sucursales.length < 2) cs.hidden = true;
    else {
      cs.hidden = false;
      $('#dxSuc').innerHTML = rankRows(d.sucursales.map(function (s) { return { n: s.nombre, v: s.mes, hoy: s.hoy, nn: s.mesN }; }), '#fb923c', '#fbbf24',
        function (r) { return compact(r.v) + ' · hoy ' + compact(r.hoy); });
    }
    // Vendedores
    var cv = $('#cVend');
    if (!v.porVendedor.length) cv.hidden = true;
    else {
      cv.hidden = false;
      $('#dxVend').innerHTML = rankRows(v.porVendedor.map(function (s) { return { n: s.vendedor, v: s.total, c: s.ventas }; }), '#9b7bff', '#22d3ee',
        function (r) { return plural(r.c, 'venta', 'ventas') + ' · ' + compact(r.v); });
    }
    animateIn(root);
  }

  /* ── Orquestación ───────────────────────────────────────── */
  function renderAll() {
    var steps = [renderKpis, renderLine, renderPulso, renderMods, renderAlertas, renderFeed, renderStock, renderBars, renderMetodos, renderHoras, renderRankings];
    steps.forEach(function (fn) { try { fn(); } catch (e) { console.error('[dashboard] ' + fn.name + ':', e); } });
    var pill = $('#dxLive');
    if (pill) pill.classList.toggle('off', !S.online);
  }

  function update(dx) {
    var sig = JSON.stringify(dx, function (k, v) { return k === 'generado' ? undefined : v; });
    DX = dx; S.lastLoad = Date.now();
    if (sig === S.lastSig) return;
    S.lastSig = sig;
    renderAll();
  }

  function setOnline(ok) {
    S.online = ok;
    var pill = $('#dxLive'); if (pill) pill.classList.toggle('off', !ok);
    var t = $('#dxLiveTxt'); if (t) t.textContent = ok ? 'En vivo' : 'Sin conexión';
  }

  function refresh() {
    return fetch('/api/dashboard/resumen', { credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' } })
      .then(function (r) { if (r.status === 401) { location.reload(); throw new Error('sesión'); } return r.json(); })
      .then(function (j) { if (!j || !j.ok) throw new Error((j && j.error) || 'error'); setOnline(true); update(j.dx); })
      .catch(function () { setOnline(false); });
  }

  /* ── Calendario (día / mes / año) ───────────────────────── */
  function calFecha() { return $('#dxCalFecha').value || DX.hoy; }
  function calRango(f, modo) {
    var a = f.split('-').map(Number), p2 = function (n) { return String(n).padStart(2, '0'); };
    if (modo === 'dia') return { desde: f, hasta: f };
    if (modo === 'mes') { var ud = new Date(a[0], a[1], 0).getDate(); return { desde: a[0] + '-' + p2(a[1]) + '-01', hasta: a[0] + '-' + p2(a[1]) + '-' + p2(ud) }; }
    return { desde: a[0] + '-01-01', hasta: a[0] + '-12-31' };
  }
  function calCambio() {
    var f = calFecha(), modo = S.period.modo, esHoy = modo === 'dia' && f === DX.hoy;
    S.period.fecha = f; S.period.activo = !esHoy;
    $('#dxCalHoy').hidden = esHoy; $('#dxAviso').hidden = esHoy;
    if (esHoy) { S.period.data = null; renderKpis(); return; }
    var r = calRango(f, modo);
    fetch('/api/dashboard/periodo?desde=' + r.desde + '&hasta=' + r.hasta, { credentials: 'same-origin' })
      .then(function (x) { return x.json(); })
      .then(function (j) { S.period.data = j; renderKpis(); })
      .catch(function () { /* el resto del dashboard sigue igual */ });
  }
  function calMover(delta) {
    var inp = $('#dxCalFecha'), a = calFecha().split('-').map(Number), n;
    if (S.period.modo === 'dia') n = new Date(a[0], a[1] - 1, a[2] + delta);
    else if (S.period.modo === 'mes') n = new Date(a[0], a[1] - 1 + delta, 1);
    else n = new Date(a[0] + delta, a[1] - 1, 1);
    inp.value = n.getFullYear() + '-' + String(n.getMonth() + 1).padStart(2, '0') + '-' + String(n.getDate()).padStart(2, '0');
    calCambio();
  }

  /* ── Eventos ────────────────────────────────────────────── */
  root.addEventListener('click', function (e) {
    var el = e.target.closest ? e.target.closest('[data-act]') : null;
    if (!el) return;
    var act = el.getAttribute('data-act');
    if (act === 'line') { S.lineRange = +el.getAttribute('data-r'); renderLine(); }
    else if (act === 'met') { S.metodos = el.getAttribute('data-m'); renderMetodos(); }
    else if (act === 'cal-modo') { S.period.modo = el.getAttribute('data-modo'); $$('.dx-cal-modo button').forEach(function (b) { b.classList.toggle('active', b === el); }); calCambio(); }
    else if (act === 'cal-prev') calMover(-1);
    else if (act === 'cal-next') calMover(1);
    else if (act === 'cal-hoy') { $('#dxCalFecha').value = DX.hoy; S.period.modo = 'dia'; $$('.dx-cal-modo button').forEach(function (b) { b.classList.toggle('active', b.getAttribute('data-modo') === 'dia'); }); calCambio(); }
    else if (act === 'fx') { fxOff = !fxOff; store.set('dx_fx', fxOff ? 'off' : 'on'); applyFx(); }
    else if (act === 'refresh') { el.classList.add('spin'); refresh().then(function () { setTimeout(function () { el.classList.remove('spin'); }, 400); }); }
  });
  $('#dxCalFecha').addEventListener('change', calCambio);

  // Inclinación 3D + brillo que sigue al cursor
  root.addEventListener('pointermove', function (e) {
    if (e.pointerType === 'touch') return;
    var card = e.target.closest ? e.target.closest('.dx-card') : null;
    if (!card) return;
    var r = card.getBoundingClientRect(), px = (e.clientX - r.left) / r.width, py = (e.clientY - r.top) / r.height;
    card.style.setProperty('--mx', (px * 100).toFixed(1) + '%');
    card.style.setProperty('--my', (py * 100).toFixed(1) + '%');
    if (false) {
      card.style.setProperty('--ry', ((px - 0.5) * 9).toFixed(2) + 'deg');
      card.style.setProperty('--rx', ((0.5 - py) * 9).toFixed(2) + 'deg');
    }
  });
  root.addEventListener('mouseleave', function (e) {
    var t = e.target;
    if (t && t.classList && t.classList.contains('dx-card')) { t.style.setProperty('--rx', '0deg'); t.style.setProperty('--ry', '0deg'); }
  }, true);

  function applyFx() {
    root.classList.toggle('fx-off', fxOff);
    var b = $('#dxFxBtn');
    if (b) { b.title = fxOff ? 'Efectos desactivados (clic para activar)' : 'Efectos activados (clic para modo liviano)'; b.innerHTML = '<i class="bi ' + (fxOff ? 'bi-lightning-charge' : 'bi-lightning-charge-fill') + '"></i>'; }
  }

  /* ── Reloj y "actualizado hace…" ────────────────────────── */
  var tf = new Intl.DateTimeFormat('es-AR', { timeZone: 'America/Argentina/Buenos_Aires', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
  var df = new Intl.DateTimeFormat('es-AR', { timeZone: 'America/Argentina/Buenos_Aires', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  function tick() {
    var now = new Date();
    $('#dxClock').textContent = tf.format(now);
    var s = Math.round((Date.now() - S.lastLoad) / 1000);
    $('#dxAgo').textContent = s < 5 ? 'actualizado ahora' : s < 60 ? 'actualizado hace ' + s + ' s' : 'actualizado hace ' + Math.floor(s / 60) + ' min';
  }

  /* ── Arranque ───────────────────────────────────────────── */
  applyFx();
  var fe = df.format(new Date()); $('#dxFecha').textContent = fe.charAt(0).toUpperCase() + fe.slice(1);
  if (!DX) {
    $('#dxApp').innerHTML = '<div class="dx-card c12">' + empty('bi-exclamation-triangle', 'No se pudieron cargar los datos del dashboard.<br><button class="dx-btn" data-act="refresh" style="margin-top:12px">Reintentar</button>') + '</div>';
    refresh();
  } else {
    $('#dxCalFecha').value = DX.hoy;
    S.lastSig = JSON.stringify(DX, function (k, v) { return k === 'generado' ? undefined : v; });
    renderAll();
  }
  tick();
  setInterval(tick, 1000);
  setInterval(function () { if (!document.hidden) refresh(); }, 60000);
  document.addEventListener('visibilitychange', function () { if (!document.hidden && Date.now() - S.lastLoad > 30000) refresh(); });
  window.addEventListener('online', function () { refresh(); });
  window.addEventListener('offline', function () { setOnline(false); });
})();
