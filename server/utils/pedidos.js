'use strict';

const { Pedido, PedidoItem, Plato } = require('../models');
const { LIMITES } = require('../config/limites');

/**
 * Reglas de los pedidos que necesitan tanto las rutas de pedidos como las de
 * administración. Viven acá para que las dos trabajen con la misma lógica:
 * el estado de un pedido y la devolución de stock no pueden calcularse de dos
 * formas distintas según por dónde se entre.
 */

/**
 * El estado del pedido se deriva del estado de sus líneas:
 * - Pendiente mientras algún local no haya respondido por su parte.
 * - Rechazado si todos los locales la rechazaron.
 * - Enviado en cuanto no queda nada pendiente y al menos un local despachó.
 */
const calcularEstadoDelPedido = (items) => {
  if (items.length === 0 || items.some(i => i.estado === 'Pendiente')) return 'Pendiente';
  if (items.every(i => i.estado === 'Rechazado')) return 'Rechazado';
  return 'Enviado';
};

const sincronizarEstadoDelPedido = async (pedidoId, transaction = null) => {
  const items = await PedidoItem.findAll({ where: { pedidoId }, transaction });
  const estado = calcularEstadoDelPedido(items);
  await Pedido.update({ estado }, { where: { id: pedidoId }, transaction });
  return estado;
};

/**
 * Devuelve al stock las unidades de las líneas rechazadas. Si el plato ya no
 * existe (platoId en NULL) no hay adónde devolverlas. El stock nunca supera
 * el máximo: si el local lo recargó a mano mientras tanto, se respeta el tope.
 */
const reponerStock = async (lineas, transaction) => {
  const unidadesPorPlato = new Map();
  for (const linea of lineas) {
    if (linea.platoId === null) continue;
    unidadesPorPlato.set(linea.platoId, (unidadesPorPlato.get(linea.platoId) || 0) + linea.cantidad);
  }

  // Mismo orden de bloqueo que al crear un pedido (ids ascendentes), para que
  // un rechazo y una compra simultáneos no se interbloqueen.
  const ids = [...unidadesPorPlato.keys()].sort((a, b) => a - b);
  for (const platoId of ids) {
    const plato = await Plato.findByPk(platoId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!plato) continue;
    const stock = Math.min(plato.stock + unidadesPorPlato.get(platoId), LIMITES.stock);
    await plato.update({ stock }, { transaction });
  }
};

/**
 * Rechaza todo lo que un local dejó pendiente y devuelve las unidades al
 * stock. Se usa al desactivar su cuenta: desde ese momento el local no puede
 * entrar, y sin esto sus pedidos quedaban en Pendiente para siempre, con el
 * cliente esperando una comida que nadie iba a preparar.
 *
 * Solo toca las líneas de ese local: las de los demás locales del mismo
 * pedido siguen su curso, y el estado general se recalcula a partir de todas.
 */
const rechazarPendientesDelLocal = async (vendedorId, transaction) => {
  const pendientes = await PedidoItem.findAll({
    where: { vendedorId, estado: 'Pendiente' },
    transaction,
    lock: transaction.LOCK.UPDATE
  });

  if (pendientes.length === 0) {
    return { lineas: 0, pedidos: [] };
  }

  await PedidoItem.update(
    { estado: 'Rechazado' },
    { where: { id: pendientes.map(linea => linea.id) }, transaction }
  );

  await reponerStock(pendientes, transaction);

  // Un mismo pedido puede tener varias líneas del local: se recalcula una vez.
  const idsDePedidos = [...new Set(pendientes.map(linea => linea.pedidoId))];
  const pedidos = [];
  for (const pedidoId of idsDePedidos) {
    await sincronizarEstadoDelPedido(pedidoId, transaction);
    const pedido = await Pedido.findByPk(pedidoId, {
      attributes: ['id', 'usuarioId'],
      transaction
    });
    if (pedido) pedidos.push({ id: pedido.id, compradorId: pedido.usuarioId });
  }

  return { lineas: pendientes.length, pedidos };
};

module.exports = {
  calcularEstadoDelPedido,
  sincronizarEstadoDelPedido,
  reponerStock,
  rechazarPendientesDelLocal
};
