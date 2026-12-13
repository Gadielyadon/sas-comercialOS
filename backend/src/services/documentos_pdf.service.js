// src/services/documentos_pdf.service.js
// ─────────────────────────────────────────────────────────────
// PDF reales (no "imprimir como PDF") de Presupuesto, Remito y
// Estado de cuenta. Se descargan con el nombre del cliente:
//   "Presupuesto Municipalidad de Saujil P-0012.pdf"
// y en el celular se pueden compartir directo por WhatsApp.
// ─────────────────────────────────────────────────────────────
const U = require('../public/js/unidades');

const M = 40;               // margen
const ANCHO = 595.28;       // A4
const ALTO = 841.89;
const UTIL = ANCHO - M * 2;
const NEGRO = '#111111';
const GRIS = '#666666';
const GRIS_CLARO = '#e2e2e2';

const fmt = n => '$' + (Number(n) || 0).toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtCant = n => (Math.round(Number(n || 0) * 1000) / 1000).toLocaleString('es-AR', { maximumFractionDigits: 3 });

function fechaAR(s) {
  const m = String(s || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : '';
}

// Nombre de archivo: sin caracteres que Windows/Android no aceptan
function nombreArchivo(...partes) {
  const limpio = partes
    .map(p => String(p || '').trim())
    .filter(p => p && p.toLowerCase() !== 'sin nombre')
    .join(' ')
    .replace(/[\\/:*?"<>|#%&{}$!'@`=+\x00-\x1f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
  return (limpio || 'Documento') + '.pdf';
}

// Content-Disposition que respeta acentos (Saujil, Muñoz…)
function cabeceraDescarga(nombre, inline = false) {
  const ascii = nombre.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\x20-\x7e]/g, '_');
  return `${inline ? 'inline' : 'attachment'}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(nombre)}`;
}

function logoBuffer(cfg) {
  const s = String(cfg.empresa_logo || '');
  const m = s.match(/^data:image\/(png|jpe?g);base64,(.+)$/i);
  if (!m) return null;
  try { return Buffer.from(m[2], 'base64'); } catch (e) { return null; }
}

function nuevoDoc() {
  const PDFDocument = require('pdfkit');
  return new PDFDocument({ size: 'A4', margin: M, bufferPages: true, info: { Producer: 'AxSoft', Creator: 'AxSoft' } });
}

function aBuffer(doc) {
  return new Promise((resolve, reject) => {
    const partes = [];
    doc.on('data', d => partes.push(d));
    doc.on('end', () => resolve(Buffer.concat(partes)));
    doc.on('error', reject);
    // Pie: número de página
    const rango = doc.bufferedPageRange();
    for (let i = 0; i < rango.count; i++) {
      doc.switchToPage(rango.start + i);
      // Se escribe dentro del margen inferior: sin bajar el margen, pdfkit agregaría una hoja en blanco
      const margenOrig = doc.page.margins.bottom;
      doc.page.margins.bottom = 0;
      doc.font('Helvetica').fontSize(7.5).fillColor('#999999')
        .text(`Página ${i + 1} de ${rango.count}`, M, ALTO - M + 14, { width: UTIL, align: 'right', lineBreak: false });
      doc.page.margins.bottom = margenOrig;
    }
    doc.end();
  });
}

// ── Encabezado: empresa a la izquierda, tipo de documento a la derecha ──
function encabezado(doc, cfg, { titulo, numero, lineas = [] }) {
  const afipOn = String(cfg.facturacion_habilitada) === '1';
  const cuit = afipOn ? (cfg.afip_cuit || cfg.empresa_cuit || '') : (cfg.empresa_cuit || cfg.afip_cuit || '');
  const yIni = M;
  let y = yIni;
  const anchoIzq = UTIL * 0.6;

  const logo = logoBuffer(cfg);
  if (logo) {
    try { doc.image(logo, M, y, { fit: [110, 42] }); y += 48; } catch (e) { /* logo dañado: seguimos sin él */ }
  }
  doc.font('Helvetica-Bold').fontSize(13).fillColor(NEGRO).text(cfg.empresa_nombre || 'Mi Empresa', M, y, { width: anchoIzq });
  y = doc.y;
  if (cfg.empresa_tagline) { doc.font('Helvetica-Oblique').fontSize(8.5).fillColor('#555555').text(cfg.empresa_tagline, M, y, { width: anchoIzq }); y = doc.y; }
  const datos = [
    cfg.empresa_direccion,
    cfg.empresa_telefono ? 'Tel: ' + cfg.empresa_telefono : '',
    cfg.empresa_email,
    cfg.empresa_cond_iva,
    cuit ? 'CUIT ' + cuit : '',
    cfg.empresa_iibb ? 'Ing. Brutos ' + cfg.empresa_iibb : '',
    cfg.empresa_inicio_actividades ? 'Inicio Act. ' + cfg.empresa_inicio_actividades : '',
  ].filter(Boolean);
  doc.font('Helvetica').fontSize(8).fillColor(GRIS);
  datos.forEach(d => { doc.text(d, M, y + 2, { width: anchoIzq }); y = doc.y - 1; });
  const yFinIzq = y;

  // Derecha
  const xDer = M + UTIL * 0.55, anchoDer = UTIL * 0.45;
  let yd = yIni;
  doc.font('Helvetica-Bold').fontSize(15).fillColor(NEGRO).text(titulo, xDer, yd, { width: anchoDer, align: 'right' });
  yd = doc.y;
  if (numero) { doc.font('Helvetica-Bold').fontSize(10).fillColor('#444444').text(numero, xDer, yd + 1, { width: anchoDer, align: 'right' }); yd = doc.y; }
  lineas.forEach(([lbl, val]) => {
    doc.font('Helvetica').fontSize(7.5).fillColor('#777777').text(String(lbl).toUpperCase(), xDer, yd + 5, { width: anchoDer, align: 'right' });
    doc.font('Helvetica-Bold').fontSize(9.5).fillColor(NEGRO).text(String(val), xDer, doc.y, { width: anchoDer, align: 'right' });
    yd = doc.y;
  });

  const yFin = Math.max(yFinIzq, yd) + 8;
  doc.moveTo(M, yFin).lineTo(M + UTIL, yFin).lineWidth(1.2).strokeColor(NEGRO).stroke();
  doc.y = yFin + 10;
}

// Bloque de datos en dos columnas: [[label, valor], ...]
function bloqueDatos(doc, izq, der) {
  const yIni = doc.y;
  const col = (filas, x, w) => {
    let y = yIni;
    filas.filter(f => f && f[1] !== undefined).forEach(([lbl, val, grande]) => {
      doc.font('Helvetica-Bold').fontSize(8).fillColor('#777777').text(lbl, x, y + 1, { width: 78 });
      doc.font('Helvetica-Bold').fontSize(grande ? 11 : 9).fillColor(NEGRO).text(String(val || '—'), x + 82, y, { width: w - 82 });
      y = Math.max(doc.y, y + 12) + 3;
    });
    return y;
  };
  const w = UTIL / 2 - 10;
  const y1 = col(izq, M, w);
  const y2 = col(der || [], M + UTIL / 2 + 10, w);
  doc.y = Math.max(y1, y2) + 8;
}

// Tabla con salto de página. cols: [{t, w, a:'left'|'right'|'center'}], filas: [[celda...]]
// celda: string | {t, sub, bold, color}
function tabla(doc, cols, filas, opts = {}) {
  const pad = 4;
  const xs = [];
  let x = M;
  cols.forEach(c => { xs.push(x); x += c.w; });

  const cabecera = () => {
    const y = doc.y;
    doc.font('Helvetica-Bold').fontSize(7.5).fillColor(NEGRO);
    cols.forEach((c, i) => doc.text(c.t.toUpperCase(), xs[i] + pad, y, { width: c.w - pad * 2, align: c.a || 'left', lineBreak: false }));
    const yl = y + 12;
    doc.moveTo(M, yl).lineTo(M + UTIL, yl).lineWidth(1).strokeColor(NEGRO).stroke();
    doc.y = yl + 5;
  };

  const alto = (fila) => {
    let h = 0;
    fila.forEach((cel, i) => {
      const c = typeof cel === 'object' && cel ? cel : { t: cel };
      const w = cols[i].w - pad * 2;
      doc.font(c.bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(opts.fs || 9);
      let hh = doc.heightOfString(String(c.t ?? ''), { width: w });
      if (c.sub) { doc.font('Helvetica').fontSize(7.5); hh += doc.heightOfString(String(c.sub), { width: w }) + 1; }
      h = Math.max(h, hh);
    });
    return h;
  };

  cabecera();
  filas.forEach((fila, idx) => {
    const h = alto(fila);
    if (doc.y + h + 10 > ALTO - M - 20) { doc.addPage(); doc.y = M; cabecera(); }
    const y = doc.y;
    if (opts.zebra && idx % 2 === 1) doc.rect(M, y - 3, UTIL, h + 6).fill('#f6f7f9');
    fila.forEach((cel, i) => {
      const c = typeof cel === 'object' && cel ? cel : { t: cel };
      const w = cols[i].w - pad * 2;
      doc.font(c.bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(opts.fs || 9).fillColor(c.color || NEGRO)
        .text(String(c.t ?? ''), xs[i] + pad, y, { width: w, align: cols[i].a || 'left' });
      if (c.sub) doc.font('Helvetica').fontSize(7.5).fillColor(c.subColor || '#777777').text(String(c.sub), xs[i] + pad, doc.y + 1, { width: w, align: cols[i].a || 'left' });
    });
    const yl = y + h + 4;
    doc.moveTo(M, yl).lineTo(M + UTIL, yl).lineWidth(0.5).strokeColor(GRIS_CLARO).stroke();
    doc.y = yl + 4;
  });
  if (filas.length) { doc.moveTo(M, doc.y - 4).lineTo(M + UTIL, doc.y - 4).lineWidth(1).strokeColor(NEGRO).stroke(); }
  doc.y += 4;
}

// Totales alineados a la derecha: [[label, valor, {final, color}]]
function totales(doc, filas) {
  const w = 230, x = M + UTIL - w;
  if (doc.y + filas.length * 18 + 20 > ALTO - M - 20) { doc.addPage(); doc.y = M; }
  filas.forEach(([lbl, val, o = {}]) => {
    const y = doc.y;
    if (o.final) {
      doc.moveTo(x, y).lineTo(x + w, y).lineWidth(1.2).strokeColor(NEGRO).stroke();
      doc.font('Helvetica-Bold').fontSize(10).fillColor(NEGRO).text(lbl, x, y + 7, { width: w / 2 });
      doc.font('Helvetica-Bold').fontSize(14).fillColor(o.color || NEGRO).text(val, x + w / 2, y + 5, { width: w / 2, align: 'right' });
      doc.y = y + 26;
    } else {
      doc.font('Helvetica-Bold').fontSize(9).fillColor(o.color || '#333333').text(lbl, x, y, { width: w / 2 });
      doc.font('Helvetica-Bold').fontSize(9.5).fillColor(o.color || NEGRO).text(val, x + w / 2, y, { width: w / 2, align: 'right' });
      doc.y = y + 15;
    }
  });
}

function cajas(doc, items) {
  const lista = items.filter(i => i && i[1]);
  if (!lista.length) return;
  if (doc.y + 70 > ALTO - M - 20) { doc.addPage(); doc.y = M; }
  doc.y += 6;
  doc.moveTo(M, doc.y).lineTo(M + UTIL, doc.y).lineWidth(0.6).strokeColor('#cccccc').stroke();
  const y = doc.y + 8;
  const w = (UTIL - (lista.length - 1) * 14) / lista.length;
  let yMax = y;
  lista.forEach(([t, txt], i) => {
    const x = M + i * (w + 14);
    doc.font('Helvetica-Bold').fontSize(7.5).fillColor(NEGRO).text(t.toUpperCase(), x, y, { width: w });
    doc.font('Helvetica').fontSize(8.5).fillColor('#444444').text(String(txt), x, doc.y + 2, { width: w });
    yMax = Math.max(yMax, doc.y);
  });
  doc.y = yMax + 6;
}

// ═════════════════════════════════════════════════════════════
// PRESUPUESTO
// ═════════════════════════════════════════════════════════════
function nombreCliente(n) {
  return (n && String(n).trim() && n !== 'Sin nombre') ? String(n).trim() : '';
}

async function presupuesto(p, cfg) {
  const doc = nuevoDoc();
  const cliente = nombreCliente(p.cliente_nombre);
  doc.info.Title = `Presupuesto ${cliente} ${p.numero}`.trim();

  const factor = 1 + (Number(p.ajuste_pct || 0) / 100);
  const items = (p.items || []).map(it => {
    const descPct = Number(it.descuento_item_pct || 0);
    const precioBase = Number(it.precio_unitario || 0) * factor;
    const precioDesc = precioBase * (1 - descPct / 100);
    const cant = Number(it.cantidad || 0);
    const subSD = cant * precioDesc;
    const ivaPct = (it.pct_iva !== null && it.pct_iva !== undefined && it.pct_iva !== '') ? Number(it.pct_iva) : null;
    return { ...it, descPct, precioBase, precioDesc, cant, subSD, ivaPct, ivaVal: ivaPct !== null ? subSD * ivaPct / 100 : 0 };
  });
  const sub = items.reduce((s, i) => s + i.subSD, 0);
  const iva = items.reduce((s, i) => s + i.ivaVal, 0);
  const desc = Number(p.descuento_monto || 0);
  const total = Math.max(0, sub - desc + iva);

  const lineas = [['Fecha', fechaAR(p.created_at)]];
  if (p.vence_el) lineas.push(['Válido hasta', fechaAR(p.vence_el)]);
  encabezado(doc, cfg, { titulo: 'PRESUPUESTO', numero: p.numero, lineas });

  bloqueDatos(doc, [
    ['Cliente', cliente || 'Consumidor Final', true],
    ['Dirección', p.cliente_direccion],
    ['Localidad', p.cliente_localidad],
    ['Teléfono', p.cliente_tel || p.cliente_telefono || undefined],
  ], [
    ['C.U.I.T./DNI', p.cliente_cuit],
    ['I.V.A.', p.cliente_cond_iva || 'Consumidor Final'],
    ['Cond. de venta', p.condicion_pago || 'Contado'],
  ]);

  const hayCodigo = items.some(i => i.sku && !/^PPTO-/.test(i.sku));
  const cols = [];
  if (hayCodigo) cols.push({ t: 'Código', w: 70 });
  const wDesc = UTIL - (hayCodigo ? 70 : 0) - 70 - 95 - 95;
  cols.push({ t: 'Descripción', w: wDesc }, { t: 'Cantidad', w: 70, a: 'right' }, { t: 'Precio unit.', w: 95, a: 'right' }, { t: 'Total', w: 95, a: 'right' });
  const filas = items.map(i => {
    const f = [];
    if (hayCodigo) f.push({ t: i.sku || '—', bold: true });
    f.push({ t: i.nombre || '', bold: true, sub: i.descripcion || '' });
    f.push({ t: fmtCant(i.cant), sub: U.nombre(i.unidad, i.cant) || '' });
    f.push({ t: fmt(i.precioDesc), sub: i.descPct > 0 ? `${i.descPct}% desc. (antes ${fmt(i.precioBase)})` : '' });
    f.push({ t: fmt(i.subSD), bold: true });
    return f;
  });
  tabla(doc, cols, filas);

  const tot = [['Subtotal', fmt(sub)]];
  if (desc > 0) tot.push(['Descuento general', '-' + fmt(desc), { color: '#555555' }]);
  if (iva > 0) tot.push(['IVA', fmt(iva)]);
  tot.push(['TOTAL', fmt(total), { final: true }]);
  if ((p.iva_modo_ef || 'sin') === 'incluido') tot.push([`IVA incluido (${String(Number(p.iva_pct || 21)).replace('.', ',')}%)`, fmt(total - total / (1 + Number(p.iva_pct || 21) / 100)), { color: '#555555' }]);
  totales(doc, tot);

  const pcts = [...new Set(items.map(i => i.ivaPct).filter(x => x !== null && x > 0))];
  const modoIva = p.iva_modo_ef || 'sin';
  const pctInc = Number(p.iva_pct || 21);
  const notaIva = modoIva === 'incluido' ? `Precios con IVA incluido (${String(pctInc).replace('.', ',')}%). `
    : pcts.length === 1 ? `El total incluye IVA ${String(pcts[0]).replace('.', ',')}%. ` : pcts.length > 1 ? 'El total incluye IVA (alícuotas según ítem). ' : '';
  doc.font('Helvetica-Oblique').fontSize(7.5).fillColor('#888888')
    .text(notaIva + 'Precios sujetos a variación sin previo aviso.', M, doc.y, { width: UTIL, align: 'right' });

  cajas(doc, [
    ['Condición de pago', [p.condicion_pago, p.condicion_pago_obs].filter(Boolean).join('\n')],
    ['Validez del presupuesto', p.validez_dias ? `Válido por ${p.validez_dias} día${Number(p.validez_dias) !== 1 ? 's' : ''} desde su emisión${p.vence_el ? ' (hasta el ' + fechaAR(p.vence_el) + ')' : ''}.` : ''],
    ['Notas / aclaraciones', p.notas],
  ]);

  return { buffer: await aBuffer(doc), nombre: nombreArchivo('Presupuesto', cliente, p.numero) };
}

// ═════════════════════════════════════════════════════════════
// REMITO
// ═════════════════════════════════════════════════════════════
async function remito(r, cfg) {
  const doc = nuevoDoc();
  const cliente = nombreCliente(r.cliente_nombre);
  doc.info.Title = `Remito ${cliente} ${r.numero}`.trim();
  encabezado(doc, cfg, { titulo: 'REMITO', numero: r.numero, lineas: [['Fecha de emisión', fechaAR(r.created_at)]] });

  bloqueDatos(doc, [
    ['Cliente', cliente || 'Consumidor Final', true],
    ['Dirección', r.cliente_direccion],
    r.cliente_barrio ? ['Barrio', r.cliente_barrio] : null,
    ['Localidad', r.cliente_localidad],
    r.cliente_tel ? ['Teléfono', r.cliente_tel] : null,
  ], [
    ['C.U.I.T./DNI', r.cliente_cuit],
    ['I.V.A.', r.cliente_cond_iva || 'Consumidor Final'],
    ['Cond. de venta', r.condicion_venta || 'Contado'],
    r.vendedor ? ['Vendedor', r.vendedor] : null,
    r.presupuesto ? ['Presupuesto', r.presupuesto.numero] : null,
  ]);

  tabla(doc, [
    { t: 'Cant.', w: 70, a: 'center' },
    { t: 'Descripción', w: UTIL - 70 - 110 },
    { t: 'Cód. artículo', w: 110, a: 'right' },
  ], (r.items || []).map(i => [
    { t: fmtCant(i.cantidad), bold: true, sub: U.nombre(i.unidad, i.cantidad) || '' },
    { t: i.nombre || '', bold: true, sub: i.descripcion || '' },
    { t: i.sku || '—' },
  ]));

  if (r.notas) cajas(doc, [['Notas', r.notas]]);

  // Firmas
  if (doc.y + 90 > ALTO - M - 20) { doc.addPage(); doc.y = M; }
  const yF = Math.max(doc.y + 50, ALTO - M - 80);
  const wF = UTIL / 2 - 30;
  [['Entregué conforme', 'Firma y aclaración'], ['Recibí conforme', 'Firma, aclaración y DNI']].forEach(([a, b], i) => {
    const x = M + i * (UTIL / 2 + 30);
    doc.moveTo(x, yF).lineTo(x + wF, yF).lineWidth(0.8).strokeColor('#333333').stroke();
    doc.font('Helvetica-Bold').fontSize(9).fillColor(NEGRO).text(a, x, yF + 5, { width: wF, align: 'center' });
    doc.font('Helvetica').fontSize(7.5).fillColor(GRIS).text(b, x, doc.y + 1, { width: wF, align: 'center' });
  });

  return { buffer: await aBuffer(doc), nombre: nombreArchivo('Remito', cliente, r.numero) };
}

// ═════════════════════════════════════════════════════════════
// ESTADO DE CUENTA (datos de clientes.service.estadoDeCuenta)
// ═════════════════════════════════════════════════════════════
async function estadoCuenta(ec, cfg) {
  const doc = nuevoDoc();
  const c = ec.cliente;
  doc.info.Title = `Estado de cuenta ${c.nombre}`;
  const hoy = new Date();
  const hoyStr = `${hoy.getFullYear()}-${String(hoy.getMonth() + 1).padStart(2, '0')}-${String(hoy.getDate()).padStart(2, '0')}`;
  const lineas = [['Fecha', fechaAR(hoyStr)]];
  if (ec.desde || ec.hasta) lineas.push(['Período', `${ec.desde ? fechaAR(ec.desde) : 'inicio'} al ${ec.hasta ? fechaAR(ec.hasta) : 'hoy'}`]);
  encabezado(doc, cfg, { titulo: 'ESTADO DE CUENTA', numero: '', lineas });

  bloqueDatos(doc, [
    ['Cliente', c.nombre, true],
    ['Dirección', c.direccion || undefined],
    ['Localidad', c.localidad || undefined],
    ['Teléfono', c.telefono || undefined],
  ], [
    ['C.U.I.T./DNI', c.documento],
    ['I.V.A.', c.cond_iva || undefined],
  ]);

  // Resumen
  const r = ec.resumen;
  const saldoTxt = r.saldo > 0.005 ? fmt(r.saldo) : r.saldo < -0.005 ? fmt(-r.saldo) + ' a favor' : 'Al día';
  const yR = doc.y;
  const cajasR = [
    ['Compras', String(r.cant_ventas)],
    ['Total comprado', fmt(r.total_comprado)],
    ['Pagos recibidos', fmt(r.total_pagos)],
    ['Saldo pendiente', saldoTxt],
  ];
  const wR = (UTIL - 3 * 8) / 4;
  cajasR.forEach(([t, v], i) => {
    const x = M + i * (wR + 8);
    const destacado = i === 3;
    doc.roundedRect(x, yR, wR, 44, 5).lineWidth(destacado ? 1.4 : 0.8).strokeColor(destacado ? (r.saldo > 0.005 ? '#c0392b' : '#1e8449') : '#cccccc').stroke();
    doc.font('Helvetica-Bold').fontSize(7.5).fillColor('#777777').text(t.toUpperCase(), x + 8, yR + 8, { width: wR - 16 });
    doc.font('Helvetica-Bold').fontSize(12).fillColor(destacado ? (r.saldo > 0.005 ? '#c0392b' : '#1e8449') : NEGRO).text(v, x + 8, yR + 22, { width: wR - 16 });
  });
  doc.y = yR + 58;

  // Compras
  doc.font('Helvetica-Bold').fontSize(11).fillColor(NEGRO).text('Compras', M, doc.y);
  doc.y += 4;
  if (!ec.ventas.length) {
    doc.font('Helvetica').fontSize(9).fillColor(GRIS).text('No hay compras registradas en este período.', M, doc.y);
    doc.y += 10;
  } else {
    const colorEstado = { pagada: '#1e8449', pendiente: '#c0392b', parcial: '#b9770e' };
    tabla(doc, [
      { t: 'Fecha', w: 58 },
      { t: 'N°', w: 46 },
      { t: 'Detalle', w: UTIL - 58 - 46 - 80 - 80 - 90 },
      { t: 'Forma de pago', w: 80 },
      { t: 'Total', w: 80, a: 'right' },
      { t: 'Estado', w: 90, a: 'right' },
    ], ec.ventas.map(v => [
      fechaAR(v.created_at),
      v.numero || ('#' + v.id),
      { t: (v.items || []).map(i => v.tipo === 'venta' ? `${fmtCant(i.qty)} x ${i.name}` : i.name).join('\n') || '—' },
      v.payment_method || '—',
      { t: fmt(v.total), bold: true },
      { t: v.estado_txt, bold: true, color: colorEstado[v.estado] || NEGRO, sub: v.estado === 'parcial' ? 'debe ' + fmt(v.pendiente) : '' },
    ]), { fs: 8.5 });
  }

  // Pagos
  if (ec.pagos.length) {
    if (doc.y + 60 > ALTO - M - 20) { doc.addPage(); doc.y = M; }
    doc.y += 6;
    doc.font('Helvetica-Bold').fontSize(11).fillColor(NEGRO).text('Pagos recibidos', M, doc.y);
    doc.y += 4;
    tabla(doc, [
      { t: 'Fecha', w: 70 },
      { t: 'Detalle', w: UTIL - 70 - 110 - 100 },
      { t: 'Medio', w: 110 },
      { t: 'Monto', w: 100, a: 'right' },
    ], ec.pagos.map(p => [fechaAR(p.created_at), p.descripcion || 'Pago', p.metodo || '—', { t: fmt(p.monto), bold: true, color: '#1e8449' }]), { fs: 8.5 });
  }

  doc.y += 6;
  totales(doc, [[r.saldo < -0.005 ? 'SALDO A FAVOR' : 'SALDO PENDIENTE', r.saldo > 0.005 ? fmt(r.saldo) : r.saldo < -0.005 ? fmt(-r.saldo) : '$0,00', { final: true, color: r.saldo > 0.005 ? '#c0392b' : '#1e8449' }]]);

  return { buffer: await aBuffer(doc), nombre: nombreArchivo('Estado de cuenta', c.nombre, fechaAR(hoyStr).replace(/\//g, '-')) };
}

module.exports = { presupuesto, remito, estadoCuenta, nombreArchivo, cabeceraDescarga };
