const crypto = require("crypto");
const { parseRemarketingCrmNode } = require("./remarketingCrmParser");
const {
  insertarPasos,
  obtenerCampanaActiva,
  normalizarConexionId,
  cancelarRemarketingPorIds,
} = require("../seguimientoV2/seguimientoV2Repository");
const { ESTADOS_SEGUIMIENTO_V2, FAMILIA_REMARKETING } = require("../seguimientoV2/constants");
const {
  esFilaMarcaResetbot,
  obtenerSesionPorId,
  obtenerUltimaMarcaResetbot,
  STATUS_CANCELLED,
} = require("../flowSessionService");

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

function mismaClaveSesion(fila, { usuarioId, numero, conexionId }) {
  if (!fila) return false;
  return (
    String(fila.usuario_id || "").trim() === String(usuarioId || "").trim() &&
    String(fila.cliente_numero || "").trim() === String(numero || "").trim() &&
    normalizarConexionId(fila.conexion_whatsapp_id) === conexionId
  );
}

/**
 * La ejecución sigue siendo la original si su flow_session nació después
 * de la última marca RESETBOT de esta clave. La marca se reconoce por
 * status, flujo_id y current_node_id; el corte es started_at.
 */
function evaluarEjecucionRemarketing(sesion, marca, clave) {
  if (!sesion || !sesion.id || !mismaClaveSesion(sesion, clave)) {
    return { vigente: false, motivo: "ejecucion_no_verificada" };
  }
  if (String(sesion.status || "").trim() === STATUS_CANCELLED) {
    return { vigente: false, motivo: "ejecucion_sesion_cancelada" };
  }
  const inicio = Date.parse(sesion.started_at);
  if (!Number.isFinite(inicio)) {
    return { vigente: false, motivo: "ejecucion_no_verificada" };
  }
  if (marca == null) return { vigente: true, motivo: null };
  if (!esFilaMarcaResetbot(marca) || !mismaClaveSesion(marca, clave)) {
    return { vigente: false, motivo: "ejecucion_no_verificada" };
  }
  const corte = Date.parse(marca.started_at);
  if (!Number.isFinite(corte)) {
    return { vigente: false, motivo: "ejecucion_no_verificada" };
  }
  if (inicio > corte) return { vigente: true, motivo: null };
  return { vigente: false, motivo: "ejecucion_anterior_a_resetbot" };
}

async function programarRemarketingCrmEnFlujo({
  numero,
  usuarioId,
  flujoId,
  nodoId,
  nodo,
  conexionWhatsappId,
  flowSessionId = null,
  deps = {},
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

  const leerSesion = deps.leerSesion || obtenerSesionPorId;
  const leerMarca = deps.leerMarca || obtenerUltimaMarcaResetbot;
  const cancelarIds = deps.cancelarIds || cancelarRemarketingPorIds;
  const insertar = deps.insertarPasos || insertarPasos;
  const clave = { usuarioId, numero, conexionId };

  async function vigenciaDeEstaEjecucion() {
    if (!flowSessionId) {
      return { vigente: false, motivo: "ejecucion_no_verificada" };
    }
    try {
      const sesion = await leerSesion(flowSessionId);
      const marca = await leerMarca({
        usuarioId,
        conexionWhatsappId: conexionId,
        clienteNumero: numero,
      });
      return evaluarEjecucionRemarketing(sesion, marca, clave);
    } catch (err) {
      console.log(
        "[RM_CRM_RESETBOT] verificacion",
        err?.response?.data || err?.message || err
      );
      return { vigente: false, motivo: "ejecucion_no_verificada" };
    }
  }

  const antes = await vigenciaDeEstaEjecucion();
  if (!antes.vigente) {
    console.log("[RM_CRM_RESETBOT]", {
      motivo: antes.motivo,
      flow_session_id: flowSessionId || null,
      usuario_id: usuarioId,
      cliente_numero: numero,
      conexion_whatsapp_id: conexionId,
    });
    return {
      campanaId: null,
      programados: 0,
      omitido: true,
      motivo: antes.motivo,
      familia: FAMILIA_REMARKETING,
    };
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

  const insertados = await insertar(rows);
  const despues = await vigenciaDeEstaEjecucion();
  if (
    !despues.vigente &&
    (despues.motivo === "ejecucion_anterior_a_resetbot" ||
      despues.motivo === "ejecucion_sesion_cancelada")
  ) {
    const ids = (insertados || []).map((row) => row && row.id).filter(Boolean);
    let cancelados = [];
    try {
      cancelados = await cancelarIds({
        ids,
        usuarioId,
        numero,
        conexionWhatsappId: conexionId,
        motivo: "resetbot",
      });
    } catch (err) {
      console.log(
        "[RM_CRM_RESETBOT] cancelar insercion",
        err?.response?.data || err?.message || err
      );
    }
    console.log("[RM_CRM_RESETBOT]", {
      motivo: "resetbot_durante_insercion",
      flow_session_id: flowSessionId,
      ids,
      cancelados: Array.isArray(cancelados) ? cancelados.length : 0,
      usuario_id: usuarioId,
      cliente_numero: numero,
      conexion_whatsapp_id: conexionId,
    });
    return {
      campanaId,
      programados: 0,
      omitido: true,
      motivo: "resetbot_durante_insercion",
      cancelados: Array.isArray(cancelados) ? cancelados.length : 0,
      familia: FAMILIA_REMARKETING,
    };
  }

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
  evaluarEjecucionRemarketing,
};
