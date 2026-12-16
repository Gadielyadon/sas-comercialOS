// src/controllers/sales.controller.js
const salesService = require('../services/sales.service');
const { tieneAccion } = require('../middlewares/auth.middleware');

exports.create = async (req, res) => {
  try {
    const {
      payment_method, cash_received, change_amount,
      discount_pct, discount_fixed, recargo_pct,
      cliente_id, items, es_cuenta_corriente, monto_mixto2,
      presupuesto_id, client_uuid, fecha_venta, offline, vendedor
    } = req.body;

    if (!payment_method)
      return res.status(400).json({ error: 'payment_method es requerido' });
    if (!Array.isArray(items) || !items.length)
      return res.status(400).json({ error: 'items es requerido y debe tener al menos 1 producto' });

    // El descuento manual al cobrar es una acción sensible — si el empleado
    // no la tiene habilitada, no se acepta la venta con descuento aplicado
    // (evita que alguien lo mande igual llamando a la API directamente).
    const pideDescuento = (Number(discount_pct) || 0) > 0 || (Number(discount_fixed) || 0) > 0;
    if (pideDescuento && !tieneAccion(req.session?.user, 'dar_descuentos')) {
      return res.status(403).json({ error: 'No tenés permiso para aplicar descuentos — pedile a un administrador que te lo habilite en Ajustes → Usuarios' });
    }

    // Sucursal del usuario autenticado
    const sucursal_id = req.session?.user?.sucursal_id || res.locals?.sucursal_id || 1;

    // Calcular total con descuentos y recargo
    let subtotal = items.reduce((s, i) => s + Number(i.price) * Number(i.qty), 0);
    let descuento = 0;
    if (discount_pct   > 0) descuento = subtotal * (Math.min(Number(discount_pct), 100) / 100);
    if (discount_fixed > 0) descuento = Math.min(Number(discount_fixed), subtotal);
    const base  = Math.max(0, subtotal - descuento);
    // Redondeo opcional del total (el cajero elige a cuánto cobrar). Se aplica antes del recargo.
    let redondeo = Math.round((Number(req.body.redondeo) || 0) * 100) / 100;
    if (!isFinite(redondeo) || base + redondeo < 0) redondeo = 0;
    if (redondeo !== 0 && Math.abs(redondeo) > Math.max(base * 0.10, 100) && !tieneAccion(req.session?.user, 'dar_descuentos')) {
      return res.status(403).json({ error: 'Ese redondeo es muy grande (más del 10%). Para eso necesitás permiso de descuentos — pedíselo a un administrador.' });
    }
    const total = (base + redondeo) * (1 + (Number(recargo_pct) || 0) / 100);

    const result = salesService.createSale({
      total:                parseFloat(total.toFixed(2)),
      payment_method:       String(payment_method),
      cash_received:        cash_received  != null ? Number(cash_received)  : null,
      change_amount:        change_amount  != null ? Number(change_amount)  : null,
      discount_pct:         Number(discount_pct)   || 0,
      discount_fixed:       Number(discount_fixed) || 0,
      recargo_pct:          Number(recargo_pct)    || 0,
      redondeo,
      cliente_id:           cliente_id ? Number(cliente_id) : 1,
      es_cuenta_corriente:  es_cuenta_corriente ? 1 : 0,
      monto_mixto2:         monto_mixto2 != null ? Number(monto_mixto2) : null,
      sucursal_id,
      // Una venta sin internet se hizo antes de sincronizar: el vendedor es el que estaba atendiendo
      // en ese momento (el navegador lo guarda), no quien inicie sesión después.
      usuario:              (offline && typeof vendedor?.nombre === 'string' && vendedor.nombre.trim())
                              ? vendedor.nombre.trim().slice(0, 80)
                              : (req.session?.vendedorActivo?.nombre || req.session?.user?.name || req.session?.user?.username || null),
      presupuesto_id:       presupuesto_id ? Number(presupuesto_id) : null,
      client_uuid:          (typeof client_uuid === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(client_uuid)) ? client_uuid : null,
      fecha_venta:          typeof fecha_venta === 'string' ? fecha_venta : null,
      offline:              offline ? 1 : 0,
      items
    });

    // Auditoría del redondeo del total
    if (redondeo !== 0 && !result.duplicada) {
      try {
        const sid = result?.sale_id || result?.id || result?.sale?.id;
        require('../services/auditoria.service').registrar({
          tipo: 'redondeo', usuario: req.session?.user?.username || null, sucursal_id,
          detalle: `Venta #${sid} · total $${base.toLocaleString('es-AR')} redondeado a $${(base + redondeo).toLocaleString('es-AR')} (${redondeo > 0 ? '+' : ''}${redondeo.toLocaleString('es-AR')})`,
          entidad: `venta_${sid}`,
        });
      } catch (_) {}
    }

    // Venta que viene de un pedido de cliente (distribución): el pedido queda "entregado"
    // y enlazado a esta venta. Si algo falla acá, la venta ya está guardada igual.
    if (req.body.dist_pedido_id) {
      try {
        const saleId = result?.sale_id || result?.id || result?.sale?.id;
        if (saleId) require('../services/distribucion.service').marcarEntregado(Number(req.body.dist_pedido_id), saleId);
      } catch (e) { console.warn('[ventas] No se pudo marcar el pedido como entregado:', e.message); }
    }

    res.status(result.duplicada ? 200 : 201).json(result);
  } catch (err) {
    console.error('Error creando venta:', err.message);
    res.status(400).json({ error: err.message || 'Error al registrar venta' });
  }
};

exports.recent = (req, res) => {
  try {
    const limit       = parseInt(req.query.limit) || 5;
    const sucursal_id = req.session?.user?.role === 'admin'
      ? null
      : (req.session?.user?.sucursal_id || null);
    res.json(salesService.listRecent(limit, sucursal_id));
  } catch (err) {
    res.status(500).json({ error: err.message || 'Error cargando ventas recientes' });
  }
};