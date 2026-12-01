const productsService = require('../services/products.service');
const { tieneAccion } = require('../middlewares/auth.middleware');

// Costo y margen son datos sensibles — solo se devuelven si el usuario
// logueado tiene la acción "ver_costos" habilitada (admin siempre la tiene).
function ocultarCostosSiCorresponde(data, req) {
  const puedeVerCostos = tieneAccion(req.session?.user, 'ver_costos');
  if (puedeVerCostos) return data;
  const limpiar = (p) => {
    if (p && typeof p === 'object') { delete p.price_cost; delete p.margen; }
    return p;
  };
  return Array.isArray(data) ? data.map(limpiar) : limpiar(data);
}

exports.list = (req, res) => {
  try {
    const { q, limit, sucursal_id: sucIdQuery } = req.query;
    // Prioridad: query param > middleware
    // Si viene sucursal_id en la query → usar esa (POS manda la activa)
    // Si no → usar la del middleware (filtra para empleados, null para admin global)
    const sucursal_id = sucIdQuery
      ? Number(sucIdQuery)
      : (res.locals.sucursal_filtro ?? null);
    if (q) {
      return res.json(ocultarCostosSiCorresponde(productsService.search(q, limit ? parseInt(limit, 10) : 8, sucursal_id), req));
    }
    res.json(ocultarCostosSiCorresponde(productsService.list(sucursal_id), req));
  } catch (err) {
    console.error('products.controller.list =>', err);
    res.status(500).json({ error: 'Error al listar productos' });
  }
};

exports.create = (req, res) => {
  try {
    const {
      sku,
      name,
      price,
      category,
      stock,
      iva,
      ieps,
      pesable,
      descripcion,
      price_cost,
      margen,
      en_promo,
      price_promo,
      sucursal_id,
      imagen,
      price_mayorista, // ← AGREGADO
      qty_mayorista,   // ← AGREGADO
      venta_sin_stock,
      price_tarjeta,
      hay,
      price_tiers,
      publicar_vidriera,
      stock_min,
      precio_mas_iva,
    } = req.body || {};

    if (!sku || !name || price === undefined) {
      return res.status(400).json({ error: 'sku, name y price son obligatorios' });
    }

    const created = productsService.create({
      sku: String(sku),
      name: String(name),
      price: Number(price),
      category: category !== undefined ? (category || null) : null,
      stock: stock === undefined ? 0 : Number(stock),
      iva: iva === undefined ? 0 : Number(iva),
      ieps: ieps === undefined ? 0 : Number(ieps),
      pesable: pesable ? 1 : 0,
      venta_sin_stock: venta_sin_stock ? 1 : 0,
      hay: hay !== undefined ? (hay ? 1 : 0) : undefined,
      price_tarjeta: price_tarjeta !== undefined && price_tarjeta !== null && price_tarjeta !== '' ? Number(price_tarjeta) : null,
      descripcion: descripcion !== undefined ? (descripcion || null) : null,
      price_cost: price_cost !== undefined && price_cost !== null && price_cost !== '' ? Number(price_cost) : null,
      margen: margen !== undefined && margen !== null && margen !== '' ? Number(margen) : null,
      en_promo: en_promo ? 1 : 0,
      price_promo: price_promo !== undefined && price_promo !== null && price_promo !== '' ? Number(price_promo) : null,
      sucursal_id: sucursal_id !== undefined ? Number(sucursal_id) : 1,
      imagen: imagen || null,
      price_mayorista: price_mayorista !== undefined && price_mayorista !== null && price_mayorista !== '' ? Number(price_mayorista) : null, // ← AGREGADO
      qty_mayorista:   qty_mayorista   !== undefined && qty_mayorista   !== null && qty_mayorista   !== '' ? Number(qty_mayorista)   : null, // ← AGREGADO
      price_tiers: price_tiers !== undefined ? price_tiers : null, // ← escalones (precios por cantidad)
      publicar_vidriera: publicar_vidriera !== undefined ? (publicar_vidriera ? 1 : 0) : 1,
      stock_min: stock_min !== undefined && stock_min !== null && stock_min !== '' ? Number(stock_min) : null,
      precio_mas_iva: precio_mas_iva ? 1 : 0,
    });

    res.status(201).json(created);
  } catch (err) {
    console.error('products.controller.create =>', err);

    if (err.message && err.message.includes('UNIQUE')) {
      return res.status(409).json({ error: 'Ya existe un producto con ese SKU' });
    }

    res.status(500).json({ error: err.message || 'Error al crear producto' });
  }
};

exports.getBySku = (req, res) => {
  try {
    const sucursal_id = req.query.sucursal_id
      ? Number(req.query.sucursal_id)
      : (res.locals.sucursal_filtro ?? res.locals.sucursal_id ?? null);
    const row = productsService.findBySku(req.params.sku, sucursal_id);
    if (!row) return res.status(404).json({ error: 'Producto no encontrado' });
    res.json(ocultarCostosSiCorresponde(row, req));
  } catch (err) {
    console.error('products.controller.getBySku =>', err);
    res.status(500).json({ error: 'Error al buscar producto' });
  }
};

exports.update = (req, res) => {
  try {
    const sku = String(req.params.sku);

    const {
      name,
      price,
      category,
      stock,
      iva,
      ieps,
      pesable,
      descripcion,
      price_cost,
      margen,
      en_promo,
      price_promo,
      sucursal_id,
      imagen,
      price_mayorista,
      qty_mayorista,
      venta_sin_stock,
      price_tarjeta,
      hay,
      price_tiers,
      publicar_vidriera,
      stock_min,
      precio_mas_iva,
    } = req.body || {};

    const updated = productsService.updateBySku(sku, {
      sku: name !== undefined ? (req.body.sku || sku) : undefined,
      name: name !== undefined ? String(name) : undefined,
      price: price !== undefined ? Number(price) : undefined,
      category: category !== undefined ? (category || null) : undefined,
      stock: stock !== undefined ? Number(stock) : undefined,
      iva: iva !== undefined ? Number(iva) : undefined,
      ieps: ieps !== undefined ? Number(ieps) : undefined,
      pesable: pesable !== undefined ? (pesable ? 1 : 0) : undefined,
      venta_sin_stock: venta_sin_stock !== undefined ? (venta_sin_stock ? 1 : 0) : undefined,
      hay: hay !== undefined ? (hay ? 1 : 0) : undefined,
      descripcion: descripcion !== undefined ? (descripcion || null) : undefined,
      price_cost:
        price_cost !== undefined
          ? (price_cost === null || price_cost === '' ? null : Number(price_cost))
          : undefined,
      margen:
        margen !== undefined
          ? (margen === null || margen === '' ? null : Number(margen))
          : undefined,
      en_promo: en_promo !== undefined ? (en_promo ? 1 : 0) : undefined,
      price_promo:
        price_promo !== undefined
          ? (price_promo === null || price_promo === '' ? null : Number(price_promo))
          : undefined,
      sucursal_id: sucursal_id !== undefined ? Number(sucursal_id) : undefined,
      imagen: imagen !== undefined ? imagen : undefined,
      price_mayorista:
        price_mayorista !== undefined
          ? (price_mayorista === null || price_mayorista === '' ? null : Number(price_mayorista))
          : undefined,
      qty_mayorista:
        qty_mayorista !== undefined
          ? (qty_mayorista === null || qty_mayorista === '' ? null : Number(qty_mayorista))
          : undefined,
      price_tarjeta:
        price_tarjeta !== undefined
          ? (price_tarjeta === null || price_tarjeta === '' ? null : Number(price_tarjeta))
          : undefined,
      price_tiers: price_tiers !== undefined ? price_tiers : undefined, // ← escalones (precios por cantidad)
      publicar_vidriera: publicar_vidriera !== undefined ? (publicar_vidriera ? 1 : 0) : undefined,
      stock_min: stock_min !== undefined ? (stock_min === null || stock_min === '' ? null : Number(stock_min)) : undefined,
      precio_mas_iva: precio_mas_iva !== undefined ? (precio_mas_iva ? 1 : 0) : undefined,
    });

    if (!updated) return res.status(404).json({ error: 'Producto no encontrado' });
    res.json(updated);
  } catch (err) {
    console.error('products.controller.update =>', err);
    res.status(500).json({ error: err.message || 'Error al editar producto' });
  }
};

exports.bulkModoPrecio = (req, res) => {
  try {
    const { modo, categoria, usarPorDefecto } = req.body || {};
    const r = productsService.bulkSetModoPrecio({ modo, categoria });
    if (usarPorDefecto) {
      try { require('../services/config.service').setValue('precio_modo_defecto', modo); } catch (_) {}
    }
    res.json({ ok: true, ...r });
  } catch (err) {
    console.error(err);
    res.status(400).json({ error: err.message || 'No se pudo cambiar el modo de precio' });
  }
};

exports.bulkIva = (req, res) => {
  try {
    const { iva, alcance, categoria } = req.body || {};
    const r = productsService.bulkSetIva({ iva, alcance, categoria });
    res.json({ ok: true, ...r });
  } catch (err) {
    console.error(err);
    res.status(400).json({ error: err.message || 'No se pudo asignar el IVA' });
  }
};

exports.adjustStock = (req, res) => {
  try {
    const { delta, client_uuid, offline, fecha_ajuste } = req.body || {};

    if (delta === undefined || Number.isNaN(Number(delta))) {
      return res.status(400).json({ error: 'delta es obligatorio (número)' });
    }

    const suc = res.locals.sucursal_id || 1;
    const usuario = req.session && req.session.user ? req.session.user.name : null;
    const offlineSvc = require('../services/offline.service');
    const uuid = offlineSvc.uuidValido(client_uuid);
    const esOffline = !!offline;

    // Reintento de un ajuste que ya se aplicó (se cortó la conexión antes de recibir la respuesta):
    // no se aplica dos veces.
    if (uuid && offlineSvc.yaAplicada(uuid)) {
      const actual = productsService.findBySku(String(req.params.sku), suc);
      return res.json({ ...(actual || {}), duplicada: true });
    }

    // Un ajuste hecho sin internet ya ocurrió en la realidad (se tiró mercadería, se contó, etc.):
    // se acepta aunque el stock quede negativo, para que se revise, y conserva su fecha real.
    const opts = { usuario };
    if (esOffline) {
      opts.permitirNegativo = true;
      opts.fecha = require('../services/sales.service').fechaVentaOffline(fecha_ajuste);
      opts.motivo = 'ajuste manual (hecho sin internet)';
    }
    const result = productsService.adjustStock(String(req.params.sku), Number(delta), suc, opts);
    if (result.error) return res.status(400).json(result);

    if (uuid) offlineSvc.marcarAplicada(uuid, 'ajuste_stock');
    res.json(result);
  } catch (err) {
    console.error('products.controller.adjustStock =>', err);
    res.status(500).json({ error: err.message || 'Error al ajustar stock' });
  }
};

exports.updateStock = exports.adjustStock;

// Mover stock entre sucursales/depósitos
exports.transfer = (req, res) => {
  try {
    const existencias = require('../services/existencias.service');
    const { hacia, qty, desde, motivo } = req.body || {};
    const origen = desde != null ? Number(desde) : (res.locals.sucursal_id || 1);
    if (hacia == null) return res.status(400).json({ error: 'Falta la sucursal destino' });
    const usuario = req.session && req.session.user ? req.session.user.name : null;
    const r = existencias.transferStock(
      String(req.params.sku), origen, Number(hacia), Number(qty),
      { motivo: motivo || null, usuario }
    );
    if (r.error) return res.status(400).json(r);
    res.json(r);
  } catch (err) {
    console.error('products.controller.transfer =>', err);
    res.status(500).json({ error: 'Error al mover stock' });
  }
};

exports.remove = (req, res) => {
  try {
    const ok = productsService.remove(req.params.sku);
    if (!ok) return res.status(404).json({ error: 'Producto no encontrado' });
    res.json({ ok: true });
  } catch (err) {
    console.error('products.controller.remove =>', err);
    res.status(500).json({ error: err.message || 'Error al eliminar producto' });
  }
};

exports.exportCsv = (req, res) => {
  try {
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="products.csv"');
    res.send(productsService.exportCsv());
  } catch (err) {
    console.error('products.controller.exportCsv =>', err);
    res.status(500).json({ error: 'Error al exportar CSV' });
  }
};

exports.exportXlsx = (req, res) => {
  try {
    const XLSX = require('xlsx');
    const data  = productsService.exportXlsxData();

    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.json_to_sheet(data);

    // Ancho de columnas
    ws['!cols'] = [
      { wch: 18 }, // SKU
      { wch: 35 }, // Nombre
      { wch: 16 }, // Precio Minorista
      { wch: 16 }, // Precio Mayorista
      { wch: 14 }, // Precio Tarjeta
      { wch: 14 }, // Precio Costo
      { wch: 20 }, // Cantidad Min. Mayorista
      { wch: 8  }, // Stock
      { wch: 18 }, // Categoria
      { wch: 6  }, // IVA
      { wch: 6  }, // IEPS
      { wch: 8  }, // Pesable
      { wch: 30 }, // Descripcion
      { wch: 8  }, // En Promo
      { wch: 14 }, // Precio Promo
    ];

    XLSX.utils.book_append_sheet(wb, ws, 'Productos');
    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="productos.xlsx"');
    res.send(buf);
  } catch (err) {
    console.error('products.controller.exportXlsx =>', err);
    res.status(500).json({ error: 'Error al exportar XLSX' });
  }
};