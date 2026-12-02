const express = require("express");
const router = express.Router();

const axios = require("axios");
const {
  LIMITE_AUDIO_BYTES,
  LIMITE_IMAGEN_BYTES,
  LIMITE_DOCUMENTO_WEBHOOK_BYTES,
  TIMEOUT_DESCARGA_MEDIA_MS,
} = require("../services/mediaRamLimits");
const {
  descargarBinarioLimitado,
  esErrorLimiteTamano,
  tamanoDeclaradoExcede,
} = require("../services/descargaBinariaLimitada");

const { enviarLeadMetaSiCorresponde } = require("../services/metaService");
const {
  procesarMensajeEntrante,
  manejarGuardPausaBot,
} = require("../services/flowService");
const {
  esComandoResetFlujo,
  resetearFlujoLead,
} = require("../services/resetFlujoLeadService");
const {
  cancelarSeguimientosPorRespuesta,
} = require("../services/seguimiento/cancelOnReply");
const {
  cancelarSeguimientosV2PorRespuesta,
} = require("../services/seguimientoV2/seguimientoV2CancelOnReply");
const {
  registrarRespuestaBotonSeguimiento,
} = require("../services/seguimiento/registrarRespuestaBoton");
const rt = require("../services/realtimeService");
const {
  evaluarLimiteContactoEntrante,
  evaluarCapacidadLeadCtwa,
} = require("../middlewares/planLimits");
const { calcularEsPrimerMensaje } = require("../services/firstMessageService");
const {
  extractCtwaAdIdFromMessage,
} = require("../services/ctwaAdIdThread");
const {
  registrarEntradaCtwa,
  existeEntradaCtwa,
} = require("../services/ctwaLeadService");
const {
  resolverContenidoUnsupported,
} = require("../services/whatsappUnsupportedInbound");
const {
  idConexionAlmacenEntrante,
  motivoSinRutaMediaEntrante,
  rutaMediaEntrante,
} = require("../services/webhookMediaEntrante");
const { readTimingFromRow } = require("../services/conexionRespuestaTimingConfig");
const {
  reclamarMensajeEntrantePorWamid,
} = require("../services/webhookInboundClaim");
const {
  TOPE_CONSULTA_MS,
  coordinarPersistenciaEntrante,
  esMarcaDeLimpieza,
  permiteConfirmacionEntrante,
  proteccionEntranteActiva,
  soltarMarcaEntrante,
  statusHttpEntrante,
  statusSiMensajeGuardado,
} = require("../services/limpiezaMedia/limpiezaMediaEntrante");

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_KEY = process.env.SUPABASE_SECRET_KEY;

const TOKEN = process.env.TOKEN;
const PHONE_ID = process.env.PHONE_ID;

const mensajesProcesados = new Set();

async function obtenerBinarioMeta(mediaId, token, maxBytes) {
  const info = await axios.get(`https://graph.facebook.com/v19.0/${mediaId}`, {
    timeout: TIMEOUT_DESCARGA_MEDIA_MS,
    headers: {
      Authorization: `Bearer ${token}`,
    },
  });

  const mediaUrl = info.data?.url;
  if (!mediaUrl) {
    throw new Error("URL de media no disponible");
  }

  if (tamanoDeclaradoExcede(info.data?.file_size, maxBytes)) {
    const err = new Error("archivo demasiado grande");
    err.code = "LIMITE_TAMANO";
    throw err;
  }

  return descargarBinarioLimitado(mediaUrl, {
    headers: { Authorization: `Bearer ${token}` },
    maxBytes,
    timeout: TIMEOUT_DESCARGA_MEDIA_MS,
  });
}

/**
 * Filtros PostgREST para PATCH monotónico de estado_envio (un solo request, sin SELECT previo).
 * sent: solo si la fila aún no tiene estado (p.ej. webhook antes del INSERT).
 * delivered/read: avance permitido sin regresiones.
 * failed: misma política que antes (puede sobrescribir sent/delivered/read; no reescribe failed).
 */
function filtrosMonotoniaEstadoEnvio(estado) {
  switch (estado) {
    case "sent":
      return "estado_envio=is.null";
    case "delivered":
      return "or=(estado_envio.eq.sent,estado_envio.is.null)";
    case "read":
      return "estado_envio=in.(sent,delivered)";
    case "failed":
      return "or=(estado_envio.is.null,estado_envio.eq.sent,estado_envio.eq.delivered,estado_envio.eq.read)";
    default:
      return null;
  }
}

function urlPatchEstadoEnvio(whatsappMessageId, estado) {
  const wamidEnc = encodeURIComponent(whatsappMessageId);
  let url = `${SUPABASE_URL}/rest/v1/mensajes?whatsapp_message_id=eq.${wamidEnc}`;
  const filtros = filtrosMonotoniaEstadoEnvio(estado);
  if (filtros) {
    url += `&${filtros}`;
  }
  return url;
}

/**
 * Fase 2B — Gate de capacidad de leads CTWA (solo inbound con source_id).
 * Campañas / statuses / salientes / seguimientos NO pasan por aquí.
 *
 * Flujo: detectar CTWA → ¿message_id ya existe? → cupo → registrar o hard-stop.
 * Fail-closed comercial: COUNT/INSERT/exists inciertos → no continuar CRM/Flow.
 * HTTP 200 lo decide el handler (nunca 500 por este gate).
 *
 * @returns {Promise<{
 *   permitir: boolean,
 *   skipped?: boolean,
 *   duplicate?: boolean,
 *   registered?: boolean,
 *   blocked?: boolean,
 *   code?: string,
 *   limite?: number|null,
 *   usados?: number,
 *   error?: boolean
 * }>}
 */
async function intentarRegistrarLeadCtwaWebhook({
  message,
  from,
  usuarioIdWebhook,
  conexionWebhook,
  registrar = registrarEntradaCtwa,
  existe = existeEntradaCtwa,
  evaluarCapacidad = evaluarCapacidadLeadCtwa,
}) {
  if (!usuarioIdWebhook || !from || !message?.id) {
    return { permitir: true, skipped: true };
  }
  const ctwaAdId = extractCtwaAdIdFromMessage(message);
  if (!ctwaAdId) {
    return { permitir: true, skipped: true };
  }

  let yaExiste;
  try {
    yaExiste = await existe(usuarioIdWebhook, message.id);
  } catch (error) {
    console.error(
      "[PLAN_LIMIT_LEADS] error consultando existencia CTWA (fail-closed)",
      error?.message || error
    );
    return {
      permitir: false,
      blocked: true,
      code: "CTWA_LEAD_EXISTS_CHECK_FAILED",
      error: true,
    };
  }

  if (yaExiste) {
    return { permitir: true, duplicate: true };
  }

  let cupo;
  try {
    cupo = await evaluarCapacidad(usuarioIdWebhook);
  } catch (error) {
    console.error(
      "[PLAN_LIMIT_LEADS] error evaluando capacidad (fail-closed)",
      error?.message || error
    );
    return {
      permitir: false,
      blocked: true,
      code: "PLAN_LIMIT_LEADS_UNAVAILABLE",
      error: true,
    };
  }

  if (!cupo.permitir) {
    console.log("[PLAN_LIMIT_LEADS] CTWA bloqueado por capacidad de leads", {
      usuarioId: usuarioIdWebhook,
      message_id: message.id,
      code: cupo.code || "PLAN_LIMIT_LEADS",
      limite: cupo.limite,
      usados: cupo.usados,
      error: Boolean(cupo.error),
    });
    return {
      permitir: false,
      blocked: true,
      code: cupo.code || "PLAN_LIMIT_LEADS",
      limite: cupo.limite,
      usados: cupo.usados,
      error: Boolean(cupo.error),
    };
  }

  try {
    await registrar({
      usuarioId: usuarioIdWebhook,
      clienteNumero: from,
      conexionWhatsappId: conexionWebhook?.id ?? null,
      messageId: message.id,
      ctwaAdId,
    });
  } catch (error) {
    console.error(
      "[PLAN_LIMIT_LEADS] error registrando lead CTWA (fail-closed, sin CRM/Flow)",
      error?.message || error
    );
    return {
      permitir: false,
      blocked: true,
      code: "CTWA_LEAD_REGISTER_FAILED",
      error: true,
    };
  }

  return { permitir: true, registered: true };
}

const _mensajesProcesadosTimer = setInterval(() => {
  mensajesProcesados.clear();
}, 1000 * 60 * 10);
if (typeof _mensajesProcesadosTimer.unref === "function") {
  _mensajesProcesadosTimer.unref();
}
// 🔐 VERIFICACIÓN WEBHOOK
router.get('/webhook', (req, res) => {
  const VERIFY_TOKEN =
    process.env.VERIFY_TOKEN || process.env.WEBHOOK_VERIFY_TOKEN || "123456";

  const mode = req.query['hub.mode'];
  const token = req.query['hub.verify_token'];
  const challenge = req.query['hub.challenge'];

  if (mode === 'subscribe' && token === VERIFY_TOKEN) {
    return res.status(200).send(challenge);
  } else {
    return res.sendStatus(403);
  }
});




// 📩 RECIBIR MENSAJES
router.post('/webhook', async (req, res) => {
  let vallaEntrante = null;
  let entranteConfirmado = false;
  let messageIdEntrante = null;
  let intentoPersistencia = false;
  let usuarioIdWebhook = null;
  let conexionWhatsappId = null;
  let from = null;
  async function soltarVallaEntrante() {
    const actual = vallaEntrante;
    vallaEntrante = null;
    return soltarMarcaEntrante(actual);
  }
  function registrarMarcaRetenida(suelta) {
    console.log("[LIMPIEZA_MEDIA] marca entrante retenida tras guardar", {
      motivo: suelta?.motivo || "liberacion_fallida",
      owner: suelta?.owner || null,
      usuarioId: usuarioIdWebhook,
      conexionId: conexionWhatsappId || null,
      numero: from,
      wamid: messageIdEntrante,
      estadoConservado: "entrante",
      liberaMarcaAjena: false,
      eliminaMarcaBorrando: false,
    });
  }
  function responderSoltar(suelta, statusSiLibre) {
    if (entranteConfirmado && suelta?.retenida === true) registrarMarcaRetenida(suelta);
    const status = statusSiMensajeGuardado(entranteConfirmado, suelta, statusSiLibre);
    if (status === 503 && messageIdEntrante) mensajesProcesados.delete(messageIdEntrante);
    return res.sendStatus(status);
  }
  try {
    console.log("[WEBHOOK ENTRANTE]", {
      tieneBody: !!req.body,
      entryCount: req.body?.entry?.length ?? 0,
    });
    const entry = req.body.entry?.[0];
    const changes = entry?.changes?.[0];
    const value = changes?.value;
    const phoneNumberIdWebhook = value?.metadata?.phone_number_id;
    console.log("PHONE_ID WEBHOOK:", phoneNumberIdWebhook);

let conexionWebhook = null;

if (phoneNumberIdWebhook) {
  const responseConexionWebhook = await axios.get(
    `${SUPABASE_URL}/rest/v1/conexiones_whatsapp?phone_id=eq.${phoneNumberIdWebhook}&select=*`,
    {
      headers: {
        apikey: SUPABASE_KEY,
        Authorization: `Bearer ${SUPABASE_KEY}`
      }
    }
  );

  conexionWebhook = responseConexionWebhook.data?.[0];
  console.log("CONEXION ENCONTRADA:", conexionWebhook);

  if (conexionWebhook) {
    usuarioIdWebhook = conexionWebhook.usuario_id;
  }
}

// ✅ estados WhatsApp (sent, delivered, read, failed)
if (value?.statuses) {
  console.log(
    "📬 WEBHOOK STATUSES:",
    value.statuses.length,
    "| phone_id:",
    phoneNumberIdWebhook,
    "| usuario:",
    usuarioIdWebhook
  );

  for (const status of value.statuses) {
    console.log("📬 STATUS WHATSAPP:", {
      id: status.id,
      status: status.status,
      timestamp: status.timestamp,
      recipient_id: status.recipient_id,
      errors: status.errors,
    });

    if (status.status === "failed") {
      console.error(
        "❌ WHATSAPP STATUS FAILED:",
        JSON.stringify(status.errors, null, 2)
      );
    }

    const whatsappMessageId = status.id;
    const estado = status.status;

    if (!whatsappMessageId || !estado) continue;

    try {
      const patchRes = await axios.patch(
        urlPatchEstadoEnvio(whatsappMessageId, estado),
        { estado_envio: estado },
        {
          headers: {
            apikey: SUPABASE_KEY,
            Authorization: `Bearer ${SUPABASE_KEY}`,
            "Content-Type": "application/json",
            Prefer: "return=representation",
          },
        }
      );

      const filasActualizadas = Array.isArray(patchRes.data) ? patchRes.data : [];
      if (filasActualizadas.length > 0) {
        rt.mensajeEstado(req, usuarioIdWebhook, {
          whatsapp_message_id: whatsappMessageId,
          estado_envio: estado,
        });
      }
    } catch (patchErr) {
      console.error(
        "❌ ERROR ACTUALIZANDO estado_envio EN BD:",
        whatsappMessageId,
        patchErr.response?.data || patchErr.message
      );
    }
  }

  return res.sendStatus(200);
}
// 🚫 evitar errores y duplicados
if (!value || !value.messages || !value.messages[0]) {
  return res.sendStatus(200);
}

    const message = value.messages[0];
const nombre = value.contacts?.[0]?.profile?.name || "amiga";
messageIdEntrante = message.id || null;
if (mensajesProcesados.has(message.id)) {
  return res.sendStatus(200);
}
mensajesProcesados.add(message.id);

    
    from = message.from;

    const creadoEn = message.timestamp
  ? new Date(Number(message.timestamp) * 1000).toISOString()
  : new Date().toISOString();

const responseClienteBloqueado = await axios.get(
  `${SUPABASE_URL}/rest/v1/clientes?numero=eq.${from}&usuario_id=eq.${usuarioIdWebhook}&select=estado`,
  {
    headers: {
      apikey: SUPABASE_KEY,
      Authorization: `Bearer ${SUPABASE_KEY}`
    }
  }
);

const clienteBloqueado = responseClienteBloqueado.data?.[0];

// Contacto bloqueado ANTES del gate CTWA: no consume lead comercial.
if (clienteBloqueado?.estado === "bloqueado") {
  console.log("🚫 Mensaje ignorado de contacto bloqueado:", from);
  return res.sendStatus(200);
}

    // Fase 2B: gate leads CTWA (tras bloqueado; antes de clientes / flujo / Ad ID / country)
    const gateLeadCtwa = await intentarRegistrarLeadCtwaWebhook({
      message,
      from,
      usuarioIdWebhook,
      conexionWebhook,
    });
    if (!gateLeadCtwa.permitir) {
      return res.sendStatus(200);
    }

if (usuarioIdWebhook) {
  const limiteContacto = await evaluarLimiteContactoEntrante(
    usuarioIdWebhook,
    from,
    { clienteRow: clienteBloqueado }
  );
  if (!limiteContacto.permitir) {
    return res.sendStatus(200);
  }
}


    let text = "";

if (message.type === "text") {
  text = message.text.body;
}

if (message.type === "interactive" && message.interactive?.button_reply) {
  const reply = message.interactive.button_reply;
  text = reply.title || reply.id || "";
  console.log("[WEBHOOK_BUTTON_REPLY]", {
    id: reply.id || null,
    title: reply.title || null,
    text,
  });
}

// Meta type "unsupported": sin cuerpo recuperable; etiqueta para Bandeja (no altera activadores).
let contenidoInbox = text;
if (message.type === "unsupported") {
  const u = resolverContenidoUnsupported(message);
  contenidoInbox = u.contenido;
  console.log("[WEBHOOK_UNSUPPORTED]", {
    subtipo: u.subtipo,
    errorCode: u.errorCode,
  });
}

console.log("📩 MENSAJE ENTRANTE:", text, from);

await axios.post(
  `${SUPABASE_URL}/rest/v1/clientes?on_conflict=numero`,
  {
  numero: from,
  usuario_id: usuarioIdWebhook,
  nombre: nombre,
  estado: "nuevo"
},
  {
    headers: {
  apikey: SUPABASE_KEY,
  Authorization: `Bearer ${SUPABASE_KEY}`,
  "Content-Type": "application/json",
  Prefer: "resolution=merge-duplicates,return=minimal"
}
  }
);

conexionWhatsappId = conexionWebhook?.id || null;
const conexionIdAlmacen = idConexionAlmacenEntrante(conexionWebhook);
let mediaUrlFinal = null;

const hayArchivoEntrante = Boolean(
  message.audio?.id || message.image?.id || message.document?.id
);
if (hayArchivoEntrante && !conexionIdAlmacen && !conexionWebhook?.token) {
  console.log("[WEBHOOK_MEDIA_SIN_CONEXION]", {
    motivo: "conexion_whatsapp_id_ausente",
  });
}

if (message.audio && message.audio.id && conexionWebhook?.token) {

  try {

    const audioData = await obtenerBinarioMeta(
      message.audio.id,
      conexionWebhook.token,
      LIMITE_AUDIO_BYTES
    );

    const audioSizeMB =
  audioData.byteLength / 1024 / 1024;

if (audioSizeMB > 5) {
  console.log("🚫 Audio mayor a 5MB");
  return res.sendStatus(200);
}

    const nombreAudio = Date.now() + "-audio.ogg";
    text = "audio";

    const rutaAudio = rutaMediaEntrante(
      usuarioIdWebhook,
      conexionIdAlmacen,
      nombreAudio
    );

    if (!rutaAudio) {
      console.log("[WEBHOOK_MEDIA_SIN_CONEXION]", {
        tipo: "audio",
        motivo: motivoSinRutaMediaEntrante(
          usuarioIdWebhook,
          conexionIdAlmacen,
          nombreAudio
        ),
      });
    } else {
      await axios.post(
        `${SUPABASE_URL}/storage/v1/object/archivos/${rutaAudio}`,
        audioData,
        {
          headers: {
            apikey: SUPABASE_KEY,
            Authorization: `Bearer ${SUPABASE_KEY}`,
            "Content-Type": "audio/ogg",
            "x-upsert": "true"
          }
        }
      );

      mediaUrlFinal =
        `${SUPABASE_URL}/storage/v1/object/public/archivos/${rutaAudio}`;
    }

  } catch (error) {

    if (esErrorLimiteTamano(error)) {
      console.log("🚫 Audio mayor a 5MB");
      return res.sendStatus(200);
    }

    console.log(
      "ERROR DESCARGANDO AUDIO:",
      error.response?.data || error.message
    );

  }

}

if (message.image && message.image.id && conexionWebhook?.token) {

  try {

    const imageData = await obtenerBinarioMeta(
      message.image.id,
      conexionWebhook.token,
      LIMITE_IMAGEN_BYTES
    );

    const imageSizeMB =
      imageData.byteLength / 1024 / 1024;

    if (imageSizeMB > 2) {
      console.log("🚫 Imagen mayor a 2MB");
      return res.sendStatus(200);
    }

    const nombreImagen =
      Date.now() + "-imagen.jpg";

    const rutaImagen = rutaMediaEntrante(
      usuarioIdWebhook,
      conexionIdAlmacen,
      nombreImagen
    );

    if (!rutaImagen) {
      console.log("[WEBHOOK_MEDIA_SIN_CONEXION]", {
        tipo: "imagen",
        motivo: motivoSinRutaMediaEntrante(
          usuarioIdWebhook,
          conexionIdAlmacen,
          nombreImagen
        ),
      });
    } else {
      await axios.post(
        `${SUPABASE_URL}/storage/v1/object/archivos/${rutaImagen}`,
        imageData,
        {
          headers: {
            apikey: SUPABASE_KEY,
            Authorization: `Bearer ${SUPABASE_KEY}`,
            "Content-Type": "image/jpeg",
            "x-upsert": "true"
          }
        }
      );

      mediaUrlFinal =
        `${SUPABASE_URL}/storage/v1/object/public/archivos/${rutaImagen}`;
    }

    text = message.image.caption || "imagen";

  } catch (error) {

    if (esErrorLimiteTamano(error)) {
      console.log("🚫 Imagen mayor a 2MB");
      return res.sendStatus(200);
    }

    console.log(
      "ERROR DESCARGANDO IMAGEN:",
      error.response?.data || error.message
    );

  }

}

if (message.document && message.document.id && conexionWebhook?.token) {

  try {

    const docData = await obtenerBinarioMeta(
      message.document.id,
      conexionWebhook.token,
      LIMITE_DOCUMENTO_WEBHOOK_BYTES
    );

    const docSizeMB =
      docData.byteLength / 1024 / 1024;

    if (docSizeMB > 8) {
      console.log("🚫 Documento mayor a 8MB");
      return res.sendStatus(200);
    }

    const extension =
      message.document.filename?.split(".").pop() || "pdf";

    const nombreDoc =
      Date.now() + "-doc." + extension;

    const rutaDoc = rutaMediaEntrante(
      usuarioIdWebhook,
      conexionIdAlmacen,
      nombreDoc
    );

    if (!rutaDoc) {
      console.log("[WEBHOOK_MEDIA_SIN_CONEXION]", {
        tipo: "documento",
        motivo: motivoSinRutaMediaEntrante(
          usuarioIdWebhook,
          conexionIdAlmacen,
          nombreDoc
        ),
      });
    } else {
      await axios.post(
        `${SUPABASE_URL}/storage/v1/object/archivos/${rutaDoc}`,
        docData,
        {
          headers: {
            apikey: SUPABASE_KEY,
            Authorization: `Bearer ${SUPABASE_KEY}`,
            "Content-Type":
              message.document.mime_type || "application/pdf",
            "x-upsert": "true"
          }
        }
      );

      mediaUrlFinal =
        `${SUPABASE_URL}/storage/v1/object/public/archivos/${rutaDoc}`;
    }

    text =
      message.document.filename || "documento";

  } catch (error) {

    if (esErrorLimiteTamano(error)) {
      console.log("🚫 Documento mayor a 8MB");
      return res.sendStatus(200);
    }

    console.log(
      "ERROR DESCARGANDO DOCUMENTO:",
      error.response?.data || error.message
    );

  }

}

// Media (audio/imagen/documento) puede haber actualizado `text` después del init de contenidoInbox.
if (message.type !== "unsupported") {
  contenidoInbox = text;
}

const { esPrimerMensaje, motivo: motivoPrimerMensaje } = await calcularEsPrimerMensaje(
  usuarioIdWebhook,
  from,
  conexionWhatsappId
);
console.log("[FIRST_MESSAGE_CHECK]", {
  usuario: usuarioIdWebhook,
  conexion: conexionWhatsappId,
  numero: from,
  resultado: esPrimerMensaje,
  motivo: motivoPrimerMensaje,
});

// A2: claim durable por wamid (tabla mensajes existente).
// La marca de la conversación se consulta antes del INSERT. Si está en
// borrando, no se inserta y Meta recibe 503. Sin la tabla instalada, el
// mensaje se guarda degradado y la limpieza no puede borrar.
intentoPersistencia = true;
const coordinado = await coordinarPersistenciaEntrante({
  usuarioId: usuarioIdWebhook,
  conexionId: conexionWhatsappId,
  numero: from,
  wamid: message.id || null,
  permitirRed: true,
  activa: proteccionEntranteActiva(),
  cachearAusencia: true,
  timeoutMs: TOPE_CONSULTA_MS,
  persistir: () => reclamarMensajeEntrantePorWamid({
    cliente_numero: from,
    usuario_id: usuarioIdWebhook,
    direccion: "entrante",
    tipo: message.type,
    contenido: contenidoInbox || "",
    imagen_url: mediaUrlFinal || null,
    whatsapp_message_id: message.id || null,
    ...(conexionWhatsappId ? { conexion_whatsapp_id: conexionWhatsappId } : {}),
  }),
});
vallaEntrante = coordinado.valla && !esMarcaDeLimpieza(coordinado.valla) ? coordinado.valla : null;
if (coordinado.incierto) {
  console.log("[WEBHOOK] claim incierto", {
    motivo: coordinado.motivo || "claim_incierto",
    fase: coordinado.fase || null,
    messageId: message.id ? String(message.id).slice(0, 16) + "…" : null,
    guardado: null,
    recuperacion: false,
  });
  await soltarVallaEntrante();
  const statusIncierto = statusHttpEntrante(coordinado);
  if (statusIncierto === 503 && messageIdEntrante) mensajesProcesados.delete(messageIdEntrante);
  return res.sendStatus(statusIncierto);
}
if (coordinado.reintentar) {
  const aviso = coordinado.proteccion
    ? "[WEBHOOK] entrante sin persistir"
    : "[WEBHOOK] claim entrante falló:";
  console.log(aviso, {
    motivo: coordinado.motivo,
    messageId: message.id ? String(message.id).slice(0, 16) + "…" : null,
  });
  await soltarVallaEntrante();
  const statusReintento = statusHttpEntrante(coordinado);
  if (statusReintento === 503 && messageIdEntrante) mensajesProcesados.delete(messageIdEntrante);
  if (statusReintento === 503) return res.sendStatus(503);
  return res.sendStatus(statusReintento);
}
if (coordinado.duplicado) {
  console.log("[WEBHOOK] wamid duplicado — 200 sin reproceso", {
    messageId: message.id ? String(message.id).slice(0, 16) + "…" : null,
  });
  const sueltaDuplicado = await soltarVallaEntrante();
  if (sueltaDuplicado?.retenida === true) registrarMarcaRetenida(sueltaDuplicado);
  return res.sendStatus(statusHttpEntrante(coordinado, sueltaDuplicado));
}
if (!coordinado.guardado) {
  console.log("[WEBHOOK] claim entrante falló:", coordinado.motivo || "unknown");
  const sueltaClaim = await soltarVallaEntrante();
  return res.sendStatus(statusHttpEntrante(coordinado, sueltaClaim));
}
entranteConfirmado = true;

rt.nuevoMensaje(req, usuarioIdWebhook, {
    cliente_numero: from,
    nombre: nombre,
    usuario_id: usuarioIdWebhook,
    direccion: "entrante",
    tipo: message.type,
    contenido: contenidoInbox || "",
    imagen_url: mediaUrlFinal || null,
    conexion_whatsapp_id: conexionWhatsappId,
    creado_en: creadoEn,
  });
  rt.conversacionActualizada(req, usuarioIdWebhook, {
    cliente_numero: from,
    conexion_whatsapp_id: conexionWhatsappId,
    ultimo_mensaje: contenidoInbox || "",
    direccion: "entrante",
  });

const filtroConexionConv = conexionWhatsappId
  ? `&conexion_whatsapp_id=eq.${encodeURIComponent(conexionWhatsappId)}`
  : "";

const responseConversacionActual = await axios.get(
  `${SUPABASE_URL}/rest/v1/conversaciones?cliente_numero=eq.${from}&usuario_id=eq.${usuarioIdWebhook}${filtroConexionConv}&select=*`,
  {
    headers: {
      apikey: SUPABASE_KEY,
      Authorization: `Bearer ${SUPABASE_KEY}`
    }
  }
);

const conversacionActual = responseConversacionActual.data?.[0];

if (conversacionActual) {

  const unreadActual = conversacionActual.unread_count || 0;

  await axios.patch(
    `${SUPABASE_URL}/rest/v1/conversaciones?cliente_numero=eq.${from}&usuario_id=eq.${usuarioIdWebhook}${filtroConexionConv}`,
    {
      ultimo_mensaje:
  contenidoInbox && String(contenidoInbox).trim() !== ""
    ? contenidoInbox
    : message.type,
      ultimo_mensaje_en: new Date().toISOString(),
      estado: "abierta",
      unread_count: unreadActual + 1
    },
    {
      headers: {
        apikey: SUPABASE_KEY,
        Authorization: `Bearer ${SUPABASE_KEY}`,
        "Content-Type": "application/json"
      }
    }
  );

} else {

  await axios.post(
    `${SUPABASE_URL}/rest/v1/conversaciones`,
    {
      cliente_numero: from,
      usuario_id: usuarioIdWebhook,
      ultimo_mensaje:
  contenidoInbox && String(contenidoInbox).trim() !== ""
    ? contenidoInbox
    : message.type,
      ultimo_mensaje_en: new Date().toISOString(),
      estado: "abierta",
      unread_count: 1,
      ...(conexionWhatsappId ? { conexion_whatsapp_id: conexionWhatsappId } : {}),
    },
    {
      headers: {
        apikey: SUPABASE_KEY,
        Authorization: `Bearer ${SUPABASE_KEY}`,
        "Content-Type": "application/json"
      }
    }
  );

}

if (message.type === "interactive" && message.interactive?.button_reply) {
  const reply = message.interactive.button_reply;
  const marcaBoton = coordinado.marcaDurable
    ? { instalada: true, estado: coordinado.estado, sostenida: coordinado.estado === "entrante" }
    : coordinado.marcaInstalada
      ? { instalada: true, registro: coordinado.valla?.registro }
      : { instalada: false, motivo: coordinado.motivoDurable || "marca_no_disponible" };
  const permisoBoton = permiteConfirmacionEntrante({
    marca: marcaBoton,
    usuarioId: usuarioIdWebhook,
    conexionId: conexionWhatsappId,
    numero: from,
  });

  if (permisoBoton.ok && String(reply.id || "").startsWith("seg_")) {
    await registrarRespuestaBotonSeguimiento({
      clienteNumero: from,
      usuarioId: usuarioIdWebhook,
      conexionWhatsappId,
      botonId: reply.id,
      botonTexto: reply.title || reply.id,
      whatsappMessageId: message.id,
    }, { marca: marcaBoton });
  }
}

const textoParaActivador =
  message.type === "text" && message.text?.body
    ? message.text.body
    : text;

if (esComandoResetFlujo(textoParaActivador)) {
  console.log(
    `[RESETBOT_IN] numero=${from} usuarioId=${usuarioIdWebhook} conexionWhatsappId=${conexionWhatsappId}`
  );
  await resetearFlujoLead(from, usuarioIdWebhook, conexionWhatsappId);
  const sueltaReset = await soltarVallaEntrante();
  return responderSoltar(sueltaReset, 200);
}

const guardPausa = await manejarGuardPausaBot({
  usuarioId: usuarioIdWebhook,
  clienteNumero: from,
  conexionWhatsappId,
  texto: textoParaActivador,
  origen: "webhook",
});
if (!guardPausa.continuar) {
  const sueltaPausa = await soltarVallaEntrante();
  return responderSoltar(sueltaPausa, 200);
}
if (guardPausa.reactivado) {
  rt.conversacionActualizada(req, usuarioIdWebhook, {
    cliente_numero: from,
    conexion_whatsapp_id: conexionWhatsappId,
    bot_pausado: false,
    bot_pausado_hasta: null,
    bot_pausado_motivo: null,
  });
}

await enviarLeadMetaSiCorresponde(usuarioIdWebhook, from, {
  conexionWhatsappId,
});

console.log("🔎 ACTIVADOR — texto:", textoParaActivador, "| usuario:", usuarioIdWebhook);

if (message.type === "image") {
  console.log("[LECTOR_PAGO_MULTI] imagen entrante", {
    from,
    usuario: usuarioIdWebhook,
    conexion_whatsapp_id: conexionWhatsappId || null,
  });
}

if (message.type === "document") {
  console.log("[LECTOR_PAGO_MULTI] documento entrante", {
    from,
    usuario: usuarioIdWebhook,
    conexion_whatsapp_id: conexionWhatsappId || null,
    mime_type: message.document?.mime_type || null,
    filename: message.document?.filename || null,
    mediaUrl: mediaUrlFinal ? true : false,
  });
}

// A1: ACK temprano a Meta ANTES de demora/flujo (evita retries por webhook largo).
// La marca se suelta aquí. Si soltar falla y el mensaje ya está guardado, el
// bot sigue. No se reintenta el flujo ni se libera una marca ajena o borrando.
const sueltaAck = await soltarVallaEntrante();
if (entranteConfirmado && sueltaAck?.retenida === true) registrarMarcaRetenida(sueltaAck);
const statusAck = statusSiMensajeGuardado(entranteConfirmado, sueltaAck, 200);
if (statusAck === 503 && messageIdEntrante) mensajesProcesados.delete(messageIdEntrante);
if (!res.headersSent) res.sendStatus(statusAck);
if (statusAck === 503) return;

const respuestaTimingSnapshot = readTimingFromRow(conexionWebhook);
const reqRef = req;
void (async () => {
  try {
    const activadorEjecutado = await procesarMensajeEntrante(
      from,
      textoParaActivador,
      usuarioIdWebhook,
      message.id,
      {
        messageType: message.type,
        imageMetaId: message.image?.id || null,
        documentMetaId: message.document?.id || null,
        metaToken: conexionWebhook?.token || null,
        metaPhoneId: conexionWebhook?.phone_id || null,
        imageUrl: mediaUrlFinal || null,
        mimeType: message.document?.mime_type || message.image?.mime_type || null,
        filename: message.document?.filename || null,
        conexionWhatsappId: conexionWhatsappId || null,
        esPrimerMensaje,
        ctwaAdId: extractCtwaAdIdFromMessage(message),
        respuestaTiming: respuestaTimingSnapshot,
      }
    );

    if (!activadorEjecutado) {
      console.log("[ACTIVADOR] flujo no ejecutado", {
        usuario_id: usuarioIdWebhook,
      });
    }

    try {
      await cancelarSeguimientosPorRespuesta(from, usuarioIdWebhook, reqRef, {
        mensajeAt: creadoEn,
        mensajeEntrante: textoParaActivador || text || "",
        conexionWhatsappId: conexionWhatsappId || null,
      });
    } catch (cancelErr) {
      console.log("[WEBHOOK] cancelar seguimientos:", cancelErr.message);
    }

    try {
      await cancelarSeguimientosV2PorRespuesta({
        usuarioId: usuarioIdWebhook,
        numero: from,
        conexionWhatsappId: conexionWhatsappId || null,
        mensajeAt: creadoEn,
      });
    } catch (cancelV2Err) {
      console.log("[WEBHOOK] cancelar seguimientos V2:", cancelV2Err.message);
    }
  } catch (postAckErr) {
    console.log(
      "[WEBHOOK] error post-ack (bot/seguimientos):",
      postAckErr.response?.data || postAckErr.message
    );
  }
})();
return;

  } catch (error) {
    console.log("ERROR:", error.response?.data || error.message);
    const sueltaError = await soltarVallaEntrante();
    if (entranteConfirmado && sueltaError?.retenida === true) registrarMarcaRetenida(sueltaError);
    const statusError = entranteConfirmado
      ? statusSiMensajeGuardado(true, sueltaError, 200)
      : proteccionEntranteActiva() && intentoPersistencia
        ? 503
        : 200;
    if (statusError === 503 && messageIdEntrante) mensajesProcesados.delete(messageIdEntrante);
    if (!res.headersSent) return res.sendStatus(statusError);
  }
});

module.exports = router;
module.exports.intentarRegistrarLeadCtwaWebhook = intentarRegistrarLeadCtwaWebhook;
