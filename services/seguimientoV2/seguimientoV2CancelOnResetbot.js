const {
  listarPendientesPorClaveTriple,
  cancelarCampana,
  cancelarRemarketingActivoPorClave,
  normalizarConexionId,
} = require("./seguimientoV2Repository");

async function cancelarSeguimientosV2PorResetbot({
  usuarioId,
  numero,
  conexionWhatsappId,
  motivo = "resetbot",
}) {
  const conexionId = normalizarConexionId(conexionWhatsappId);
  const clienteNumero = numero != null ? String(numero).trim() : "";
  const usuario = usuarioId != null ? String(usuarioId).trim() : "";
  const motivoCancel = motivo != null && String(motivo).trim() !== ""
    ? String(motivo).trim()
    : "resetbot";

  console.log("[RESETBOT_CANCEL_V2_START]", {
    usuario_id: usuario || null,
    cliente_numero: clienteNumero || null,
    conexion_whatsapp_id: conexionId,
    motivo: motivoCancel,
  });

  if (!usuario || !clienteNumero || !conexionId) {
    console.log("[RESETBOT_CANCEL_V2_NONE]", {
      usuario_id: usuario || null,
      cliente_numero: clienteNumero || null,
      conexion_whatsapp_id: conexionId,
      motivo: "parametros_incompletos",
    });
    return { cancelados: 0 };
  }

  const pendientes = await listarPendientesPorClaveTriple({
    usuarioId: usuario,
    numero: clienteNumero,
    conexionWhatsappId: conexionId,
  });

  if (!pendientes.length) {
    console.log("[RESETBOT_CANCEL_V2_NONE]", {
      usuario_id: usuario,
      cliente_numero: clienteNumero,
      conexion_whatsapp_id: conexionId,
      motivo: "sin_pasos_activos",
    });
    return { cancelados: 0 };
  }

  const campanaIds = [
    ...new Set(pendientes.map((p) => p.campana_id).filter(Boolean)),
  ];

  console.log("[RESETBOT_CANCEL_V2_MATCH]", {
    usuario_id: usuario,
    cliente_numero: clienteNumero,
    conexion_whatsapp_id: conexionId,
    count: pendientes.length,
    ids: pendientes.map((p) => p.id),
    campana_ids: campanaIds,
    estados: [...new Set(pendientes.map((p) => p.estado))],
    familias: [...new Set(pendientes.map((p) => p.familia || "seguimiento_crm_v2"))],
    motivo: motivoCancel,
  });

  let cancelados = 0;
  for (const campanaId of campanaIds) {
    cancelados += await cancelarCampana(campanaId, {
      usuarioId: usuario,
      numero: clienteNumero,
      conexionWhatsappId: conexionId,
      motivo: motivoCancel,
    });
  }

  console.log("[RESETBOT_CANCEL_V2_DONE]", {
    usuario_id: usuario,
    cliente_numero: clienteNumero,
    conexion_whatsapp_id: conexionId,
    cancelados,
    motivo: motivoCancel,
  });

  return { cancelados, items: pendientes };
}

/**
 * Cancela solo Remarketing CRM pendiente o en procesamiento de esta línea,
 * si Meta todavía no aceptó el envío. No borra filas ni toca otra familia.
 */
async function cancelarRemarketingPorResetbot({
  usuarioId,
  numero,
  conexionWhatsappId,
  motivo = "resetbot",
}) {
  const conexionId = normalizarConexionId(conexionWhatsappId);
  const clienteNumero = numero != null ? String(numero).trim() : "";
  const usuario = usuarioId != null ? String(usuarioId).trim() : "";

  if (!usuario || !clienteNumero || !conexionId) {
    return { cancelados: 0, motivo: "parametros_incompletos" };
  }

  const filas = await cancelarRemarketingActivoPorClave({
    usuarioId: usuario,
    numero: clienteNumero,
    conexionWhatsappId: conexionId,
    motivo,
  });

  console.log("[RESETBOT_CANCEL_REMARKETING]", {
    usuario_id: usuario,
    cliente_numero: clienteNumero,
    conexion_whatsapp_id: conexionId,
    cancelados: filas.length,
    ids: filas.map((fila) => fila.id),
  });

  return { cancelados: filas.length, items: filas };
}

module.exports = {
  cancelarSeguimientosV2PorResetbot,
  cancelarRemarketingPorResetbot,
};
