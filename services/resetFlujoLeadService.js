/**
 * Reset aislado de automatización por lead (comando resetbot).
 * No borra mensajes, conversaciones, clientes ni etiquetas.
 */

const axios = require("axios");
const { cerrarSesionOpenAICompleta, limpiarSesionIAPendiente } = require("./iaFlowSession");
const {
  limpiarLastReplies: limpiarLastRepliesOpenAI,
  limpiarPaymentReaderStatus,
} = require("./openaiAgentService");
const { limpiarIAPaymentReaderStatus } = require("./aiService");
const { enviarTextoWhatsApp } = require("./whatsappService");
const {
  cancelarEsperaLectorPagoPorResetbot,
} = require("./lectorPagoService");
const { reactivarBotConversacion } = require("./conversaciones/botPauseService");
const {
  registrarCancelacionSesionFlujo,
  cancelarSesionPorResetbot,
  obtenerSesion,
  crearSesionCanceladaResetbot,
  crearMarcaResetbot,
} = require("./flowSessionService");
const { sesionBloqueaReingreso } = require("./firstMessageService");

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_KEY = process.env.SUPABASE_SECRET_KEY;

const MENSAJE_CONFIRMACION =
  "✅ Flujo reiniciado. Escribe un activador válido para comenzar de nuevo.";

function supabaseHeaders(extra = {}) {
  return {
    apikey: SUPABASE_KEY,
    Authorization: `Bearer ${SUPABASE_KEY}`,
    ...extra,
  };
}

function esComandoResetFlujo(texto) {
  return String(texto || "").trim().toLowerCase() === "resetbot";
}

async function cancelarSeguimientosPendientesLead(
  numero,
  usuarioId,
  conexionWhatsappId
) {
  const conexionId = normalizarConexionIdReset(conexionWhatsappId);
  if (!SUPABASE_URL || !SUPABASE_KEY || !numero || !usuarioId || !conexionId) {
    if (numero && usuarioId && !conexionId) {
      console.log(
        "[IA_MULTI] resetbot omitido seguimientos — sin conexion_whatsapp_id",
        { lead: numero, usuario: usuarioId }
      );
    }
    return;
  }

  const ahora = new Date().toISOString();
  let url =
    `${SUPABASE_URL}/rest/v1/seguimientos_programados?cliente_numero=eq.${encodeURIComponent(numero)}` +
    `&estado=eq.pendiente&usuario_id=eq.${encodeURIComponent(usuarioId)}` +
    `&conexion_whatsapp_id=eq.${encodeURIComponent(conexionId)}`;

  try {
    await axios.patch(
      url,
      {
        estado: "cancelado",
        cancelado_en: ahora,
        actualizado_en: ahora,
        error_detalle: "resetbot",
      },
      {
        headers: supabaseHeaders({
          "Content-Type": "application/json",
          Prefer: "return=minimal",
        }),
      }
    );
  } catch (err) {
    console.log("[RESETBOT] seguimientos:", err.response?.data || err.message);
  }
}

async function limpiarHistorialFlujoLead(numero, usuarioId, conexionWhatsappId) {
  const conexionId = normalizarConexionIdReset(conexionWhatsappId);
  if (!SUPABASE_URL || !SUPABASE_KEY || !numero || !usuarioId || !conexionId) {
    if (numero && usuarioId && !conexionId) {
      console.log(
        "[IA_MULTI] resetbot omitido historial flujo — sin conexion_whatsapp_id",
        { lead: numero, usuario: usuarioId }
      );
    }
    return;
  }

  try {
    await axios.delete(
      `${SUPABASE_URL}/rest/v1/crm_historial_cliente?cliente_numero=eq.${encodeURIComponent(numero)}&usuario_id=eq.${encodeURIComponent(usuarioId)}&tipo=eq.flujo&conexion_whatsapp_id=eq.${encodeURIComponent(conexionId)}`,
      { headers: supabaseHeaders() }
    );
  } catch (err) {
    console.log("[RESETBOT] historial flujo:", err.response?.data || err.message);
  }
}

function normalizarConexionIdReset(conexionWhatsappId) {
  if (conexionWhatsappId == null || String(conexionWhatsappId).trim() === "") {
    return null;
  }
  return String(conexionWhatsappId).trim();
}

const RESULTADOS_PRIMER_LISTO = new Set([
  "sesiones_canceladas",
  "sesion_cancelled_creada",
  "sesion_existente_permite_primer_mensaje",
]);

function referenciaDejaPrimerMensajeListo(resultado) {
  return RESULTADOS_PRIMER_LISTO.has(resultado);
}

function millisStartedAt(sesion) {
  const ms = new Date(sesion?.started_at).getTime();
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Tras cancelar active|finished:
 * - sin sesión: crear cancelled con started_at anterior al reset, para no
 *   tapar una sesión que nazca durante la operación;
 * - la más reciente ya permite Primer mensaje: no duplicar;
 * - la más reciente sigue bloqueando y es anterior al reset: crear una
 *   cancelled más nueva, porque el PATCH no la alcanzó;
 * - apareció durante este reset: no taparla.
 */
function decidirReferenciaCanceladaResetbot({
  filasCanceladas,
  sesion,
  inicioMs,
} = {}) {
  const sesionesCanceladas = Array.isArray(filasCanceladas)
    ? filasCanceladas.length
    : 0;

  if (sesionesCanceladas > 0) {
    return { crear: false, resultado: "sesiones_canceladas" };
  }

  if (!sesion) {
    return { crear: true, resultado: "sin_sesion_crear_cancelled" };
  }

  if (!sesionBloqueaReingreso(sesion)) {
    return {
      crear: false,
      resultado: "sesion_existente_permite_primer_mensaje",
    };
  }

  const startedMs = millisStartedAt(sesion);
  if (
    Number.isFinite(inicioMs) &&
    startedMs != null &&
    startedMs >= inicioMs
  ) {
    return { crear: false, resultado: "sesion_nueva_durante_reset" };
  }

  return { crear: true, resultado: "sesion_bloqueante_crear_cancelled" };
}

function startedAtDeLaReferencia({ sesion, inicioMs }) {
  if (!sesion) {
    return new Date(inicioMs - 1).toISOString();
  }

  const ahoraMs = Date.now();
  const startedMs = millisStartedAt(sesion);
  const marcaMs =
    startedMs != null && ahoraMs <= startedMs ? startedMs + 1 : ahoraMs;
  return new Date(marcaMs).toISOString();
}

function detalleErrorResetbot(err) {
  return err?.response?.data || err?.message || err;
}

function filaCanceladaCreada(fila) {
  return Boolean(fila && fila.id && String(fila.status || "").trim() === "cancelled");
}

function filaMarcaResetbotCreada(fila) {
  return (
    filaCanceladaCreada(fila) &&
    String(fila.current_node_id || "").trim() === "resetbot" &&
    (fila.flujo_id == null || String(fila.flujo_id).trim() === "")
  );
}

function registrarFalloMarcaResetbot({
  usuarioId,
  conexionWhatsappId,
  clienteNumero,
  error,
}) {
  console.error("[RESETBOT_MARCA_FALLO]", {
    usuario_id: usuarioId ?? null,
    cliente_numero: clienteNumero ?? null,
    conexion_whatsapp_id: conexionWhatsappId ?? null,
    error: error || "marca resetbot no persistida",
  });
}

async function escribirMarcaResetbot({
  usuarioId,
  conexionWhatsappId,
  clienteNumero,
  inicioMs,
  marcar,
}) {
  const clave = { usuarioId, conexionWhatsappId, clienteNumero };
  if (!Number.isFinite(inicioMs)) {
    registrarFalloMarcaResetbot({
      ...clave,
      error: "inicio sin timestamp",
    });
    return null;
  }
  try {
    const fila = await marcar({
      usuarioId,
      conexionWhatsappId,
      clienteNumero,
      ahora: new Date(inicioMs - 1).toISOString(),
    });
    if (!filaMarcaResetbotCreada(fila)) {
      registrarFalloMarcaResetbot({
        ...clave,
        error: "respuesta sin fila resetbot",
      });
      return null;
    }
    return fila;
  } catch (err) {
    registrarFalloMarcaResetbot({
      ...clave,
      error: detalleErrorResetbot(err),
    });
    return null;
  }
}

async function asegurarReferenciaCanceladaResetbot({
  usuarioId,
  conexionWhatsappId,
  clienteNumero,
  cancelar = cancelarSesionPorResetbot,
  leer = obtenerSesion,
  crear = crearSesionCanceladaResetbot,
  marcar = crearMarcaResetbot,
  inicioMs = Date.now(),
} = {}) {
  const clave = {
    usuario_id: usuarioId,
    conexion_whatsapp_id: conexionWhatsappId,
    cliente_numero: clienteNumero,
  };
  const base = {
    ...clave,
    sesiones_canceladas: 0,
    sesion_creada: false,
  };

  let filasCanceladas;
  try {
    filasCanceladas = await cancelar({
      usuarioId,
      conexionWhatsappId,
      clienteNumero,
    });
  } catch (err) {
    console.log("[RESETBOT] flow_session cancel:", detalleErrorResetbot(err));
    return { ...base, resultado: "error_cancelacion" };
  }

  if (!Array.isArray(filasCanceladas)) {
    return { ...base, resultado: "error_cancelacion" };
  }

  await escribirMarcaResetbot({
    usuarioId,
    conexionWhatsappId,
    clienteNumero,
    inicioMs,
    marcar,
  });

  if (filasCanceladas.length > 0) {
    return {
      ...base,
      sesiones_canceladas: filasCanceladas.length,
      resultado: "sesiones_canceladas",
    };
  }

  let sesion;
  try {
    sesion = await leer({
      usuarioId,
      conexionWhatsappId,
      clienteNumero,
    });
  } catch (err) {
    console.log("[RESETBOT] flow_session lectura:", detalleErrorResetbot(err));
    return { ...base, resultado: "error_lectura" };
  }

  let decision = decidirReferenciaCanceladaResetbot({
    filasCanceladas,
    sesion,
    inicioMs,
  });

  if (decision.crear) {
    try {
      sesion = await leer({
        usuarioId,
        conexionWhatsappId,
        clienteNumero,
      });
    } catch (err) {
      console.log("[RESETBOT] flow_session lectura:", detalleErrorResetbot(err));
      return { ...base, resultado: "error_lectura" };
    }
    decision = decidirReferenciaCanceladaResetbot({
      filasCanceladas,
      sesion,
      inicioMs,
    });
  }

  if (!decision.crear) {
    return { ...base, resultado: decision.resultado };
  }

  let creada;
  try {
    creada = await crear({
      usuarioId,
      conexionWhatsappId,
      clienteNumero,
      ahora: startedAtDeLaReferencia({ sesion, inicioMs }),
    });
  } catch (err) {
    console.log(
      "[RESETBOT] flow_session crear cancelled:",
      detalleErrorResetbot(err)
    );
    return { ...base, resultado: "error_crear_cancelled" };
  }

  if (!filaCanceladaCreada(creada)) {
    console.log("[RESETBOT] flow_session crear cancelled: respuesta sin fila cancelled");
    return { ...base, resultado: "error_crear_cancelled" };
  }

  return {
    ...base,
    sesion_creada: true,
    resultado: "sesion_cancelled_creada",
  };
}

/**
 * Tras envío exitoso de RM24H: corta automatización sin mensaje WA ni cancelar seguimientos CRM.
 */
async function finalizarFlujoLeadTrasRemarketing(
  numero,
  usuarioId,
  conexionWhatsappId = null
) {
  const num = String(numero || "").trim();
  const uid =
    usuarioId != null && usuarioId !== "" ? String(usuarioId).trim() : null;
  const conexionId = normalizarConexionIdReset(conexionWhatsappId);

  if (!num) return { ok: false, motivo: "sin_numero" };

  if (conexionId) {
    limpiarSesionIAPendiente(uid, conexionId, num);
    registrarCancelacionSesionFlujo({
      usuarioId: uid,
      conexionWhatsappId: conexionId,
      clienteNumero: num,
    });
  } else {
    console.log(
      "[RM24H_MULTI] finalizar flujo omitido sesión IA — sin conexion_whatsapp_id",
      { lead: num, usuario: uid }
    );
  }

  await limpiarHistorialFlujoLead(num, uid, conexionId);

  console.log("[RM24H] flujo finalizado tras remarketing", {
    lead: num,
    usuario: uid,
    conexion_whatsapp_id: conexionId,
  });

  return { ok: true };
}

/**
 * Limpia solo estado de automatización (memoria IA + seguimientos + historial flujo).
 */
async function resetearFlujoLead(numero, usuarioId, conexionWhatsappId = null) {
  const num = String(numero || "").trim();
  const uid =
    usuarioId != null && usuarioId !== "" ? String(usuarioId).trim() : null;
  const conexionId = normalizarConexionIdReset(conexionWhatsappId);

  if (!num) return { ok: false, motivo: "sin_numero" };

  console.log(
    `[RESET_FLUJO_LEAD] numero=${num} usuarioId=${uid} conexionWhatsappId=${conexionId}`
  );

  let referenciaFlowSession = {
    usuario_id: uid,
    conexion_whatsapp_id: conexionId,
    cliente_numero: num,
    sesiones_canceladas: 0,
    sesion_creada: false,
    resultado: "omitido_sin_conexion",
  };

  if (conexionId) {
    await cerrarSesionOpenAICompleta(uid, conexionId, num, "resetbot");
    limpiarLastRepliesOpenAI(uid, conexionId, num);
    limpiarPaymentReaderStatus(uid, conexionId, num);
    limpiarIAPaymentReaderStatus(uid, conexionId, num);
    referenciaFlowSession = await asegurarReferenciaCanceladaResetbot({
      usuarioId: uid,
      conexionWhatsappId: conexionId,
      clienteNumero: num,
    });
    console.log("[RESETBOT_FLOW_SESSION]", referenciaFlowSession);
  } else {
    console.log(
      "[RM24H_MULTI] resetbot omitido sesión IA — sin conexion_whatsapp_id",
      { lead: num, usuario: uid }
    );
    console.log("[RESETBOT_FLOW_SESSION]", {
      usuario_id: uid,
      conexion_whatsapp_id: null,
      cliente_numero: num,
      sesiones_canceladas: 0,
      sesion_creada: false,
      resultado: "omitido_sin_conexion",
    });
  }

  if (uid) {
    try {
      await cancelarEsperaLectorPagoPorResetbot({
        usuarioId: uid,
        clienteNumero: num,
        conexionWhatsappId: conexionId,
      });
    } catch (err) {
      console.log(
        "[LECTOR_PAGO_RESETBOT] error:",
        err.response?.data || err.message
      );
    }
  }

  if (uid) {
    const {
      cancelarRemarketingPorResetbot,
      cancelarSeguimientosV2PorResetbot,
    } = require("./seguimientoV2/seguimientoV2CancelOnResetbot");
    try {
      await cancelarRemarketingPorResetbot({
        usuarioId: uid,
        numero: num,
        conexionWhatsappId: conexionId,
      });
    } catch (err) {
      console.log(
        "[RESETBOT_CANCEL_REMARKETING] error:",
        err.response?.data || err.message
      );
    }
    try {
      await cancelarSeguimientosV2PorResetbot({
        usuarioId: uid,
        numero: num,
        conexionWhatsappId: conexionId,
      });
    } catch (err) {
      console.log(
        "[RESETBOT_CANCEL_V2] error:",
        err.response?.data || err.message
      );
    }
  }

  await cancelarSeguimientosPendientesLead(num, uid, conexionId);
  await limpiarHistorialFlujoLead(num, uid, conexionId);

  if (conexionId) {
    try {
      await reactivarBotConversacion({
        usuarioId: uid,
        clienteNumero: num,
        conexionWhatsappId: conexionId,
      });
      console.log("[BOT_PAUSE] resetbot reactivo automatizacion", {
        lead: num,
        usuario: uid,
        conexion_whatsapp_id: conexionId,
      });
    } catch (err) {
      console.log(
        "[BOT_PAUSE] resetbot reactivar error:",
        err.response?.data || err.message
      );
    }
  }

  const primerListo = referenciaDejaPrimerMensajeListo(referenciaFlowSession.resultado);
  console.log("[RESETBOT_FLOW_SESSION_RESULTADO]", {
    lead: num,
    usuario: uid,
    resultado: referenciaFlowSession.resultado,
    sesiones_canceladas: referenciaFlowSession.sesiones_canceladas,
    sesion_creada: referenciaFlowSession.sesion_creada,
    primer_mensaje_listo: primerListo,
  });

  if (!primerListo) {
    console.log(
      "[RESETBOT] Primer mensaje no quedó habilitado | lead:",
      num,
      "| resultado:",
      referenciaFlowSession.resultado
    );
    return { ok: false, motivo: referenciaFlowSession.resultado };
  }

  console.log("[RESETBOT] esperando nuevo activador");

  try {
    const opEnvio = { usuarioId: uid, _soloEnvioMeta: true };
    if (conexionId) {
      opEnvio.conexionWhatsappId = conexionId;
      opEnvio.strictConexionWhatsappId = true;
    }
    await enviarTextoWhatsApp(num, MENSAJE_CONFIRMACION, opEnvio);
  } catch (err) {
    console.log("[RESETBOT] WhatsApp confirmación:", err.message || err);
  }

  console.log("[RESETBOT] Automatización reiniciada | lead:", num, "| usuario:", uid);
  return { ok: true, motivo: referenciaFlowSession.resultado };
}

module.exports = {
  esComandoResetFlujo,
  resetearFlujoLead,
  finalizarFlujoLeadTrasRemarketing,
  decidirReferenciaCanceladaResetbot,
  asegurarReferenciaCanceladaResetbot,
  referenciaDejaPrimerMensajeListo,
  MENSAJE_CONFIRMACION,
};
