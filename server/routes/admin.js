'use strict';

const express = require('express');
const router = express.Router();
const { fn, col } = require('sequelize');
const { Usuario, Plato, Pedido, PedidoItem, sequelize } = require('../models');
const { autenticar, requiereRol } = require('../middleware/auth');
const { validarIdDeRuta } = require('../middleware/validarId');
const { ROLES, COMISION_PLATAFORMA } = require('../config/seguridad');
const { responderError } = require('../utils/errores');
const { ventasPorDia, masVendidos } = require('../utils/estadisticas');
const { rechazarPendientesDelLocal } = require('../utils/pedidos');
const avisos = require('../utils/notificaciones');

// Todas las rutas de este router son exclusivas del administrador.
router.use(autenticar, requiereRol(ROLES.ADMIN));

// Los ids de la URL se validan antes de consultar la base.
router.param('id', validarIdDeRuta);

const redondear = (valor) => Number(Number(valor || 0).toFixed(2));

// ---------------------------------------------------------------------------
// USUARIOS
// ---------------------------------------------------------------------------
router.get('/usuarios', async (req, res) => {
  try {
    const usuarios = await Usuario.findAll({
      attributes: [
        'id', 'nombre', 'email', 'rol', 'activo', 'createdAt', 'solicitud_vendedor',
        // Datos del formulario de alta, para poder evaluar la solicitud.
        'nombre_local', 'telefono', 'direccion', 'categoria_local',
        'descripcion_productos', 'solicitud_fecha'
      ],
      order: [['createdAt', 'DESC']]
    });
    res.json(usuarios);
  } catch (err) {
    responderError(res, err, { contexto: 'Error al obtener los usuarios', mensaje: 'Error interno al obtener los usuarios.' });
  }
});

router.put('/usuarios/:id/rol', async (req, res) => {
  try {
    const { nuevoRol } = req.body;

    if (!Object.values(ROLES).includes(nuevoRol)) {
      return res.status(400).json({ mensaje: 'Rol inválido.' });
    }

    const usuario = await Usuario.findByPk(req.params.id);
    if (!usuario) return res.status(404).json({ mensaje: 'Usuario no encontrado.' });

    // Un admin no puede quitarse a sí mismo los permisos y dejar la
    // plataforma sin administrador por accidente.
    if (usuario.id === req.usuario.id && nuevoRol !== ROLES.ADMIN) {
      return res.status(400).json({ mensaje: 'No podés cambiar tu propio rol de administrador.' });
    }

    // Al aprobar un vendedor se cierra su solicitud pendiente.
    const cambios = { rol: nuevoRol };
    if (nuevoRol !== ROLES.FOODIE) cambios.solicitud_vendedor = false;

    await usuario.update(cambios);

    res.json({
      mensaje: 'Rol actualizado exitosamente.',
      usuario: { id: usuario.id, nombre: usuario.nombre, email: usuario.email, rol: nuevoRol }
    });
  } catch (err) {
    responderError(res, err, { contexto: 'Error al cambiar el rol', mensaje: 'Error interno al cambiar el rol.' });
  }
});

router.put('/usuarios/:id/rechazar-vendedor', async (req, res) => {
  try {
    const usuario = await Usuario.findByPk(req.params.id);
    if (!usuario) return res.status(404).json({ mensaje: 'Usuario no encontrado.' });

    await usuario.update({ solicitud_vendedor: false });
    res.json({ mensaje: 'Solicitud rechazada exitosamente.' });
  } catch (err) {
    responderError(res, err, { contexto: 'Error al rechazar la solicitud', mensaje: 'Error interno al procesar el rechazo.' });
  }
});

/**
 * Las cuentas se desactivan en lugar de borrarse. Borrar un usuario eliminaba
 * en cascada sus pedidos, y con ellos cambiaban las liquidaciones ya
 * calculadas de los locales. Una cuenta desactivada no puede iniciar sesión
 * ni vender, pero su historial queda intacto y se puede reactivar.
 */
const cambiarActivacion = (activo) => async (req, res) => {
  try {
    const usuario = await Usuario.findByPk(req.params.id);
    if (!usuario) return res.status(404).json({ mensaje: 'Usuario no encontrado.' });

    if (!activo && usuario.id === req.usuario.id) {
      return res.status(400).json({ mensaje: 'No podés desactivar tu propia cuenta de administrador.' });
    }

    // Al dar de baja un local hay que cerrar lo que dejó a medias: desde este
    // momento no puede entrar, y sus pedidos pendientes quedarían esperando
    // para siempre a alguien que ya no va a responder. Se rechazan y las
    // unidades vuelven al stock. El historial no se toca: lo ya despachado
    // sigue contando para las liquidaciones, y las líneas de los otros
    // locales del mismo pedido siguen su curso.
    const eraLocal = usuario.rol === ROLES.VENDEDOR;
    let cerrados = { lineas: 0, pedidos: [] };

    await sequelize.transaction(async (t) => {
      await usuario.update({ activo }, { transaction: t });
      if (!activo && eraLocal) {
        cerrados = await rechazarPendientesDelLocal(usuario.id, t);
      }
    });

    // Los avisos van fuera de la transacción: el cambio ya está confirmado y
    // que falle un aviso no debe deshacer la baja de la cuenta.
    for (const pedido of cerrados.pedidos) {
      await avisos.estadoDePedidoCambiado({
        pedidoId: pedido.id,
        compradorId: pedido.compradorId,
        nuevoEstado: 'Rechazado',
        nombreLocal: usuario.nombre_local || usuario.nombre
      });
    }

    const detalle = cerrados.lineas > 0
      ? ` Se rechazaron ${cerrados.lineas === 1 ? 'su línea pendiente' : `sus ${cerrados.lineas} líneas pendientes`} en ${cerrados.pedidos.length === 1 ? '1 pedido' : `${cerrados.pedidos.length} pedidos`} y las unidades volvieron al stock.`
      : '';

    res.json({
      mensaje: activo
        ? 'Cuenta reactivada.'
        : `Cuenta desactivada: sus pedidos y ventas se conservan.${detalle}`,
      usuario: { id: usuario.id, nombre: usuario.nombre, email: usuario.email, activo },
      pedidosCerrados: cerrados.pedidos.length,
      lineasRechazadas: cerrados.lineas
    });
  } catch (err) {
    responderError(res, err, {
      contexto: activo ? 'Error al reactivar el usuario' : 'Error al desactivar el usuario',
      mensaje: 'Error interno al cambiar el estado de la cuenta.'
    });
  }
};

router.put('/usuarios/:id/desactivar', cambiarActivacion(false));
router.put('/usuarios/:id/reactivar', cambiarActivacion(true));

// ---------------------------------------------------------------------------
// KPIs GLOBALES
// ---------------------------------------------------------------------------
router.get('/estadisticas', async (req, res) => {
  try {
    const [
      usuariosTotales,
      platosPublicados,
      localesActivos,
      pedidosEnviados,
      pedidosTotales,
      ventasConcretadas
    ] = await Promise.all([
      // Las cuentas desactivadas no cuentan como usuarios ni como locales, y
      // un plato solo está publicado si su local puede vender.
      Usuario.count({ where: { activo: true } }),
      Plato.count({
        include: [{ model: Usuario.scope('habilitadoParaVender'), as: 'vendedor', attributes: [], required: true }]
      }),
      Usuario.count({ where: { rol: ROLES.VENDEDOR, activo: true } }),
      Pedido.count({ where: { estado: 'Enviado' } }),
      Pedido.count(),
      // Solo factura lo despachado: los pedidos pendientes o rechazados
      // no generan comisión para la plataforma.
      PedidoItem.sum('subtotal', { where: { estado: 'Enviado' } })
    ]);

    const volumenVentas = redondear(ventasConcretadas);
    const [ventasDiarias, platosMasVendidos] = await Promise.all([ventasPorDia(), masVendidos()]);

    res.json({
      usuariosTotales,
      platosPublicados,
      localesActivos,
      pedidosEnviados,
      pedidosTotales,
      volumenVentas,
      porcentajeComision: COMISION_PLATAFORMA,
      gananciasPlataforma: redondear(volumenVentas * COMISION_PLATAFORMA),
      ventasPorDia: ventasDiarias,
      masVendidos: platosMasVendidos
    });
  } catch (err) {
    responderError(res, err, { contexto: 'Error al obtener las estadísticas', mensaje: 'Error interno al obtener las estadísticas.' });
  }
});

// ---------------------------------------------------------------------------
// LIQUIDACIÓN DE COMISIONES POR LOCAL
// Suma lo vendido por cada local (solo líneas despachadas) y calcula la
// comisión que la plataforma le cobra sobre esas ventas. Los locales
// desactivados siguen apareciendo: sus ventas pasadas existieron.
// ---------------------------------------------------------------------------
router.get('/comisiones-vendedores', async (req, res) => {
  try {
    const filas = await PedidoItem.findAll({
      attributes: [
        'vendedorId',
        [fn('SUM', col('subtotal')), 'totalVentas'],
        [fn('SUM', col('cantidad')), 'unidadesVendidas'],
        [fn('COUNT', fn('DISTINCT', col('pedidoId'))), 'cantidadPedidos']
      ],
      where: { estado: 'Enviado' },
      include: [{
        model: Usuario,
        as: 'vendedor',
        attributes: ['id', 'nombre', 'email', 'nombre_local'],
        required: true
      }],
      group: ['vendedorId', 'vendedor.id'],
      // Se ordena por la expresión agregada y no por su alias: los alias de
      // SELECT no son citables igual en todos los motores, y las comillas
      // invertidas de MySQL son sintaxis inválida en PostgreSQL.
      order: [[fn('SUM', col('subtotal')), 'DESC']],
      raw: true,
      nest: true
    });

    const liquidacion = filas.map(fila => {
      const totalVentas = redondear(fila.totalVentas);
      return {
        id: fila.vendedorId,
        nombre: fila.vendedor.nombre_local || fila.vendedor.nombre,
        email: fila.vendedor.email,
        cantidadPedidos: Number(fila.cantidadPedidos) || 0,
        unidadesVendidas: Number(fila.unidadesVendidas) || 0,
        totalVentas,
        porcentajeComision: COMISION_PLATAFORMA,
        comisionDebida: redondear(totalVentas * COMISION_PLATAFORMA),
        // Lo que le queda al local una vez descontada la comisión.
        netoVendedor: redondear(totalVentas * (1 - COMISION_PLATAFORMA))
      };
    });

    res.json(liquidacion);
  } catch (err) {
    responderError(res, err, { contexto: 'Error al calcular las comisiones', mensaje: 'Error interno al calcular las comisiones.' });
  }
});

module.exports = router;
