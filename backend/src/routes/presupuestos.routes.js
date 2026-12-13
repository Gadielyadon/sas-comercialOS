const express = require('express');
const router  = express.Router();
const svc     = require('../services/presupuestos.service');
const configSvc = require('../services/config.service');
const { requireAuth } = require('../middlewares/auth.middleware');

router.use(requireAuth);

// ── GET /presupuestos — listado ──────────────────────────────
router.get('/', (req, res) => {
  const user = req.session.user;
  const sucId = user.role === 'admin' ? null : (user.sucursal_id || 1);
  const lista  = svc.list(sucId, 200);
  const config = configSvc.getAll();

  const stats = {
    total: lista.length,
    pendientes: lista.filter(p => p.estado_auto === 'Pendiente').length,
    vendidos: lista.filter(p => p.estado_auto === 'Vendido').length,
    vencidos: lista.filter(p => p.estado_auto === 'Vencido').length,
    montoTotal: lista.reduce((s, p) => s + Number(p.total || 0), 0),
    montoPendiente: lista.filter(p => p.estado_auto === 'Pendiente').reduce((s, p) => s + Number(p.total || 0), 0),
    montoVendido: lista.filter(p => p.estado_auto === 'Vendido').reduce((s, p) => s + Number(p.total || 0), 0),
  };

  res.render('pages/presupuestos', {
    title: 'Presupuestos',
    active: 'presupuestos',
    module: 'Presupuestos',
    user,
    lista,
    stats,
    config,
    sucursal: res.locals.sucursal || { id: 1, nombre: 'Casa Central' }
  });
});

// ── GET /presupuestos/nuevo — formulario ─────────────────────
router.get('/nuevo', (req, res) => {
  const user = req.session.user;
  const sucId = user.sucursal_id || 1;
  const config = configSvc.getAll();
  const productos = svc.getProductosConPrecioB(user.role === 'admin' ? null : sucId);
  const catalogo = svc.listCatalogo();

  res.render('pages/presupuesto_form', {
    title: 'Nuevo Presupuesto',
    active: 'presupuestos',
    module: 'Presupuestos',
    user,
    presupuesto: null,
    productos,
    catalogo,
    memoria: svc.listMemoria(),
    copia: false,
    config,
    sucursal: res.locals.sucursal || { id: 1, nombre: 'Casa Central' }
  });
});

// ── GET /presupuestos/editar/:id ─────────────────────────────
router.get('/editar/:id', (req, res) => {
  const user = req.session.user;
  const p = svc.findById(req.params.id);
  if (!p) return res.redirect('/presupuestos');

  const sucId = user.sucursal_id || 1;
  const productos = svc.getProductosConPrecioB(user.role === 'admin' ? null : sucId);
  const catalogo = svc.listCatalogo();
  const config = configSvc.getAll();

  res.render('pages/presupuesto_form', {
    title: `Editar ${p.numero}`,
    active: 'presupuestos',
    module: 'Presupuestos',
    user,
    presupuesto: p,
    productos,
    catalogo,
    memoria: svc.listMemoria(),
    copia: req.query.copia === '1',
    config,
    sucursal: res.locals.sucursal || { id: 1, nombre: 'Casa Central' }
  });
});

// ── GET /presupuestos/ver/:id — vista previa ─────────────────
router.get('/ver/:id', (req, res) => {
  const p = svc.findById(req.params.id);
  if (!p) return res.redirect('/presupuestos');
  const config = configSvc.getAll();

  let ventaGenerada = null;
  try {
    const salesSvc = require('../services/sales.service');
    ventaGenerada = salesSvc.findSaleByPresupuestoId(p.id) || null;
  } catch (e) { /* si el módulo de ventas no está disponible, seguimos sin el aviso */ }

  res.render('pages/presupuesto_ver', {
    configPublica: configSvc.sinSecretos(config),
    title: p.numero,
    active: 'presupuestos',
    module: 'Presupuestos',
    user: req.session.user,
    presupuesto: p,
    config,
    ventaGenerada,
    nombrePdf: require('../services/documentos_pdf.service').nombreArchivo('Presupuesto', (p.cliente_nombre && p.cliente_nombre !== 'Sin nombre') ? p.cliente_nombre : '', p.numero),
    U: require('../public/js/unidades'),
    sucursal: res.locals.sucursal || { id: 1, nombre: 'Casa Central' }
  });
});

// ── GET /presupuestos/pdf/:id — PDF real con el nombre del cliente ──
router.get('/pdf/:id', async (req, res) => {
  try {
    const p = svc.findById(req.params.id);
    if (!p) return res.status(404).send('Presupuesto no encontrado');
    const pdf = await require('../services/documentos_pdf.service').presupuesto(p, configSvc.getAll());
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', require('../services/documentos_pdf.service').cabeceraDescarga(pdf.nombre, req.query.ver === '1'));
    res.setHeader('Cache-Control', 'no-store');
    res.send(pdf.buffer);
  } catch (e) {
    console.error('pdf presupuesto:', e);
    res.status(500).send('No se pudo generar el PDF');
  }
});

// ── Convertir en venta: ¿el cliente ya existe? ¿lo creamos? ──
router.get('/api/:id/cliente', (req, res) => {
  const p = svc.findById(req.params.id);
  if (!p) return res.status(404).json({ error: 'Presupuesto no encontrado' });
  const nombre = (p.cliente_nombre && p.cliente_nombre !== 'Sin nombre') ? p.cliente_nombre : '';
  res.json({
    sugerido: svc.clienteSugerido(p),
    datos: {
      nombre, documento: p.cliente_cuit || '', telefono: p.cliente_tel || p.cliente_telefono || '',
      email: p.cliente_email || '', direccion: p.cliente_direccion || '', localidad: p.cliente_localidad || '',
      cond_iva: p.cliente_cond_iva || 'Consumidor Final',
    },
  });
});

router.post('/api/:id/crear-cliente', (req, res) => {
  try {
    const p = svc.findById(req.params.id);
    if (!p) return res.status(404).json({ error: 'Presupuesto no encontrado' });
    const b = req.body || {};
    const c = svc.crearClienteDesde(p, {
      nombre: b.nombre, documento: b.documento, telefono: b.telefono, email: b.email,
      direccion: b.direccion, localidad: b.localidad, cond_iva: b.cond_iva,
    });
    res.json({ ok: true, cliente: { id: c.id, nombre: c.nombre, telefono: c.telefono || '' } });
  } catch (e) {
    res.status(400).json({ error: e.message || 'No se pudo crear el cliente' });
  }
});

// ── POST /presupuestos/crear ─────────────────────────────────
router.post('/crear', (req, res) => {
  const wantsJson = req.body.json === '1' || req.body.json === 1 || (req.get('accept') || '').includes('application/json');
  try {
    const user = req.session.user;
    const items = parsearItems(req.body);

    const p = svc.create({
      cliente_nombre: req.body.cliente_nombre,
      cliente_cuit: req.body.cliente_cuit,
      cliente_email: req.body.cliente_email,
      cliente_tel: req.body.cliente_tel,
      cliente_direccion: req.body.cliente_direccion,
      cliente_localidad: req.body.cliente_localidad,
      cliente_cond_iva: req.body.cliente_cond_iva || 'Consumidor Final',
      condicion_pago: req.body.condicion_pago,
      condicion_pago_obs: req.body.condicion_pago_obs,
      validez_dias: req.body.validez_dias || null,
      notas: req.body.notas,
      descuento_pct: req.body.descuento_pct || 0,
      descuento_monto: req.body.descuento_monto || 0,
      ajuste_pct: req.body.ajuste_pct || 0,
      cliente_id: req.body.cliente_id || null,
      guardar_cliente: req.body.guardar_cliente,
      iva_modo: req.body.iva_modo || null,
      iva_pct: req.body.iva_pct,
      lista_precio: req.body.lista_precio,
      sucursal_id: user.sucursal_id || 1,
      user_id: user.id,
      items
    });

    // Desde el Punto de Venta se pide por fetch: devolvemos JSON y NO navegamos
    if (wantsJson) {
      return res.json({ ok: true, presupuesto: svc.findById(p.id) });
    }
    res.redirect(`/presupuestos/ver/${p.id}`);
  } catch (e) {
    console.error('crear presupuesto:', e);
    if (wantsJson) return res.status(500).json({ error: 'No se pudo generar el presupuesto' });
    res.redirect('/presupuestos/nuevo');
  }
});

// ── POST /presupuestos/actualizar/:id ───────────────────────
router.post('/actualizar/:id', (req, res) => {
  try {
    const items = parsearItems(req.body);

    svc.update(req.params.id, {
      cliente_nombre: req.body.cliente_nombre,
      cliente_cuit: req.body.cliente_cuit,
      cliente_email: req.body.cliente_email,
      cliente_tel: req.body.cliente_tel,
      cliente_direccion: req.body.cliente_direccion,
      cliente_localidad: req.body.cliente_localidad,
      cliente_cond_iva: req.body.cliente_cond_iva || 'Consumidor Final',
      condicion_pago: req.body.condicion_pago,
      condicion_pago_obs: req.body.condicion_pago_obs,
      validez_dias: req.body.validez_dias || null,
      notas: req.body.notas,
      descuento_pct: req.body.descuento_pct || 0,
      descuento_monto: req.body.descuento_monto || 0,
      ajuste_pct: req.body.ajuste_pct || 0,
      cliente_id: req.body.cliente_id || null,
      guardar_cliente: req.body.guardar_cliente,
      iva_modo: req.body.iva_modo || null,
      iva_pct: req.body.iva_pct,
      lista_precio: req.body.lista_precio,
      items
    });

    res.redirect(`/presupuestos/ver/${req.params.id}`);
  } catch (e) {
    console.error('actualizar presupuesto:', e);
    res.redirect(`/presupuestos/editar/${req.params.id}`);
  }
});

// ── POST /presupuestos/estado/:id ───────────────────────────
router.post('/estado/:id', (req, res) => {
  try {
    svc.cambiarEstado(req.params.id, req.body.estado);
  } catch (e) {
    console.error(e.message);
  }
  res.redirect(req.headers.referer || '/presupuestos');
});

// ── POST /presupuestos/duplicar/:id — copia para armar uno parecido ──
router.post('/duplicar/:id', (req, res) => {
  try {
    const user = req.session.user;
    const n = svc.duplicar(req.params.id, { sucursal_id: user.sucursal_id || 1, user_id: user.id });
    res.redirect(`/presupuestos/editar/${n.id}?copia=1`);
  } catch (e) {
    console.error('duplicar presupuesto:', e);
    res.redirect('/presupuestos');
  }
});

// ── Memoria de ítems cargados a mano (también la usan los remitos) ──
router.get('/api/memoria', (req, res) => { res.json(svc.listMemoria()); });
router.delete('/api/memoria/:id', (req, res) => {
  try { res.json(svc.borrarMemoria(req.params.id)); } catch (e) { res.status(400).json({ error: e.message }); }
});

// ── Buscador de clientes: Clientes + nombres usados en presupuestos anteriores ──
router.get('/api/clientes-buscar', (req, res) => {
  res.json(svc.buscarClientes(String(req.query.q || '').slice(0, 60), 10));
});

// ── POST /presupuestos/eliminar/:id ─────────────────────────
router.post('/eliminar/:id', (req, res) => {
  try {
    svc.remove(req.params.id);
  } catch (e) {}
  res.redirect('/presupuestos');
});

// ─────────────────────────────────────────────────────────────
// API — Catálogo propio
// ─────────────────────────────────────────────────────────────
router.get('/api/catalogo', (req, res) => {
  res.json(svc.listCatalogo());
});

router.post('/api/catalogo', (req, res) => {
  try {
    const item = svc.createCatalogo(req.body);
    res.json(item);
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

router.put('/api/catalogo/:id', (req, res) => {
  try {
    const item = svc.updateCatalogo(req.params.id, req.body);
    res.json(item);
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

router.delete('/api/catalogo/:id', (req, res) => {
  try {
    svc.deleteCatalogo(req.params.id);
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

// API — actualizar precio_presupuesto de producto del sistema
router.put('/api/producto-precio/:sku', requireAuth, (req, res) => {
  try {
    const { run } = require('../db');
    run(
      `UPDATE products SET precio_presupuesto = ? WHERE sku = ?`,
      [Number(req.body.precio_presupuesto), req.params.sku]
    );
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

// ─────────────────────────────────────────────────────────────
// Helper: parsear ítems del formulario
// ─────────────────────────────────────────────────────────────
function parsearItems(body) {
  try {
    const raw = body.items_json;
    if (raw) {
      const parsed = JSON.parse(raw);
      // Normalizar: el POS manda {name, qty, price, ...} en vez de
      // {nombre, cantidad, precio_unitario, ...} que espera el service.
      return parsed.map(it => ({
        tipo:               it.tipo || 'producto',
        sku:                it.sku || null,
        nombre:             it.nombre ?? it.name ?? '',
        descripcion:        it.descripcion || '',
        cantidad:           Number(it.cantidad ?? it.qty ?? 1),
        precio_unitario:    Number(it.precio_unitario ?? it.price ?? 0),
        descuento_item_pct: Number(it.descuento_item_pct || 0),
        pct_iva:            (it.pct_iva === '' || it.pct_iva === undefined) ? null : it.pct_iva,
        unidad:             it.unidad || null,
      }));
    }
  } catch (e) {}

  const nombres = [].concat(body.item_nombre || []);
  const descripciones = [].concat(body.item_descripcion || []);
  const cantidades = [].concat(body.item_cantidad || []);
  const precios = [].concat(body.item_precio || []);
  const tipos = [].concat(body.item_tipo || []);
  const skus = [].concat(body.item_sku || []);
  const ivas = [].concat(body.item_pct_iva || []);
  const unidades = [].concat(body.item_unidad || []);

  return nombres.map((n, i) => ({
    nombre: n,
    descripcion: descripciones[i] || '',
    cantidad: Number(cantidades[i] || 1),
    precio_unitario: Number(precios[i] || 0),
    tipo: tipos[i] || 'custom',
    sku: skus[i] || null,
    pct_iva: ivas[i] === '' || ivas[i] === undefined ? null : Number(ivas[i]),
    unidad: unidades[i] || null,
  })).filter(it => it.nombre?.trim());
}

module.exports = router;