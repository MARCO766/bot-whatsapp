const crypto = require("crypto");
const { parseRemarketingCrmNode } = require("./remarketingCrmParser");
const { insertarPasos, obtenerCampanaActiva, normalizarConexionId } = require("../seguimientoV2/seguimientoV2Repository");
const { ESTADOS_SEGUIMIENTO_V2, FAMILIA_REMARKETING } = require("../seguimientoV2/constants");

function toTimestamptzUtc(value) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) {
    return new Date().toISOString();
  }
  return date.toISOString();
}

function checkpointAlProgramar() {
  return toTimestamptzUtc(Date.now() + 2000);
}

async function programarRemarketingCrmEnFlujo({
  numero,
  usuarioId,
  flujoId,
  nodoId,
  nodo,
  conexionWhatsappId,
}) {
  const conexionId = normalizarConexionId(conexionWhatsappId);

  if (!conexionId) {
    console.log("[RM_CRM_NO_CONEXION]", {
      cliente_numero: numero,
      usuario_id: usuarioId ?? null,
      flujo_id: flujoId ?? null,
      nodo_id: nodoId ?? null,
    });
    return { campanaId: null, programados: 0, familia: FAMILIA_REMARKETING };
  }

  const campanaActiva = await obtenerCampanaActiva({
    usuarioId,
    numero,
    conexionWhatsappId: conexionId,
    flujoId,
    nodoId,
    familia: FAMILIA_REMARKETING,
  });

  if (campanaActiva?.campana_id) {
    console.log("[RM_CRM_DUPLICADO]", {
      campana_id: campanaActiva.campana_id,
      estado: campanaActiva.estado,
      familia: FAMILIA_REMARKETING,
      conexion_whatsapp_id: campanaActiva.conexion_whatsapp_id,
      usuario_id: usuarioId,
      cliente_numero: numero,
      flujo_id: flujoId ?? null,
      nodo_id: nodoId,
    });
    return {
      campanaId: campanaActiva.campana_id,
      programados: 0,
      omitido: true,
      familia: FAMILIA_REMARKETING,
    };
  }

  const config = parseRemarketingCrmNode(nodo);
  const pasosProgramar = config.pasos || [];

  if (!pasosProgramar.length) {
    console.log("[RM_CRM_SIN_PASOS]", {
      nodo_id: nodoId,
      flujo_id: flujoId ?? null,
      cliente_numero: numero,
      error: config.error || "pasos_vacios",
    });
    return { campanaId: null, programados: 0, familia: FAMILIA_REMARKETING };
  }

  const campanaId = crypto.randomUUID();
  const checkpointAt = checkpointAlProgramar();
  let acumuladoSegundos = 0;
  const rows = [];

  for (let index = 0; index < pasosProgramar.length; index++) {
    const paso = pasosProgramar[index];
    acumuladoSegundos += paso.segundos;
    const runAt = toTimestamptzUtc(Date.now() + acumuladoSegundos * 1000);

    rows.push({
      campana_id: campanaId,
      usuario_id: usuarioId,
      conexion_whatsapp_id: conexionId,
      cliente_numero: numero,
      flujo_id: flujoId || null,
      nodo_id: nodoId,
      paso_index: index,
      paso_id: paso.pasoId,
      tipo: paso.tipo,
      contenido: paso.contenido,
      media_url: paso.media_url,
      media_type: paso.media_type,
      media_filename: paso.media_filename || paso.filename || null,
      estado: ESTADOS_SEGUIMIENTO_V2.PENDIENTE,
      run_at: runAt,
      checkpoint_at: checkpointAt,
      cancelar_si_responde: config.cancelarSiResponde !== false,
      familia: FAMILIA_REMARKETING,
    });
  }

  const insertados = await insertarPasos(rows);

  console.log("[RM_CRM_PROGRAMADO]", {
    campana_id: campanaId,
    familia: FAMILIA_REMARKETING,
    programados: insertados.length,
    usuario_id: usuarioId,
    cliente_numero: numero,
    conexion_whatsapp_id: conexionId,
    flujo_id: flujoId ?? null,
    nodo_id: nodoId,
    checkpoint_at: checkpointAt,
  });

  return {
    campanaId,
    programados: insertados.length,
    items: insertados,
    familia: FAMILIA_REMARKETING,
  };
}

module.exports = {
  programarRemarketingCrmEnFlujo,
};
