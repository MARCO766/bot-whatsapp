const axios = require("axios");
const {
  enviarTextoWhatsApp,
  enviarMediaWhatsApp,
} = require("../whatsappService");
const { normalizarConexionId, obtenerPorId } = require("./seguimientoV2Repository");
const {
  obtenerConexionItem,
  existeMensajePorSeguimientoV2Id,
  resolverConexionV2,
} = require("./seguimientoV2Guards");
const { logSegV2Test, logSegV2TestVariant } = require("./seguimientoV2TestLog");
const {
  MOTIVO_VENTANA_WHATSAPP_CERRADA,
  ESTADOS_SEGUIMIENTO_V2,
  FAMILIA_REMARKETING,
} = require("./constants");
const { evaluarVentana24hSeguimientoV2 } = require("./seguimientoV2Ventana24h");
const { nowUtc } = require("./timestamps");
const {
  asegurarCopiaConversacionSeguimientoV2,
} = require("./seguimientoV2MediaStorage");
const { ultimaPuertaCrm } = require("../seguimiento/cancelarSeguimientosPorCompra");

function buildOpcionesEnvioV2(item) {
  const conexionId = obtenerConexionItem(item);
  if (!conexionId) {
    throw new Error("Seguimiento V2 sin conexion_whatsapp_id");
  }

  return {
    usuarioId: item.usuario_id,
    conexionWhatsappId: conexionId,
    conexionWhatsappIdFila: item.conexion_whatsapp_id ?? conexionId,
    strictConexionWhatsappId: true,
    origen: "seguimiento_v2",
    seguimientoV2Id: item.id,
    campanaId: item.campana_id ?? null,
    pasoIndex: item.paso_index ?? null,
    clienteNumero: item.cliente_numero ?? null,
  };
}

function copiaConversacionLista(copia) {
  const url = String(copia?.publicUrl || "");
  return Boolean(
    copia &&
      copia.lista &&
      url.includes("/object/public/archivos/whatsapp/") &&
      url.includes("/segv2/")
  );
}

function motivoSinStorage(motivo) {
  return String(motivo || "error_envio").replace(
    /https?:\/\/[^\s"'<>]*\/storage\/v1\/[^\s"'<>]*/gi,
    "[url]"
  );
}

function normalizarTipoMedia(tipo) {
  const t = String(tipo || "texto").toLowerCase();
  if (t === "pdf" || t === "document" || t === "doc" || t === "documento") return "document";
  if (t === "imagen" || t === "image") return "image";
  return t;
}

function textoId(valor) {
  if (valor == null) return "";
  return String(valor).trim();
}

function fechaMs(valor) {
  const ms = new Date(valor).getTime();
  return Number.isFinite(ms) ? ms : null;
}

function esFamiliaRemarketing(item) {
  return textoId(item?.familia) === FAMILIA_REMARKETING;
}

/**
 * Conversión del mismo usuario, cliente y conexión cuya fecha es
 * igual o posterior al envío programado (run_at).
 * Una fecha ausente no se trata como anterior: también bloquea.
 * No cruza otra conexión ni otro cliente.
 */
function conversionPosteriorAlEnvioProgramado(registro, filas) {
  const usuario = textoId(registro?.usuario_id);
  const cliente = textoId(registro?.cliente_numero);
  const conexion = textoId(registro?.conexion_whatsapp_id);
  if (!usuario || !cliente || !conexion) return null;

  const runMs = fechaMs(registro?.run_at);
  for (const row of Array.isArray(filas) ? filas : []) {
    if (textoId(row?.usuario_id) !== usuario) continue;
    if (textoId(row?.cliente_numero) !== cliente) continue;
    if (textoId(row?.conexion_whatsapp_id) !== conexion) continue;
    const ms = fechaMs(row?.creado_en);
    if (ms == null || runMs == null || ms >= runMs) return row;
  }
  return null;
}

function headersSupabase() {
  const key = process.env.SUPABASE_SECRET_KEY;
  return {
    apikey: key,
    Authorization: `Bearer ${key}`,
    "Content-Type": "application/json",
    Prefer: "return=representation",
  };
}

async function buscarConversionesRemarketing(registro) {
  const base = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SECRET_KEY;
  if (!base || !key) {
    throw new Error("supabase_no_disponible");
  }

  const url =
    `${base}/rest/v1/crm_conversiones` +
    `?usuario_id=eq.${encodeURIComponent(textoId(registro.usuario_id))}` +
    `&cliente_numero=eq.${encodeURIComponent(textoId(registro.cliente_numero))}` +
    `&conexion_whatsapp_id=eq.${encodeURIComponent(textoId(registro.conexion_whatsapp_id))}` +
    `&select=id,usuario_id,cliente_numero,conexion_whatsapp_id,creado_en` +
    `&order=creado_en.desc&limit=20`;

  const response = await axios.get(url, { headers: headersSupabase() });
  const filas = Array.isArray(response.data) ? response.data : [];
  return conversionPosteriorAlEnvioProgramado(registro, filas);
}

async function cancelarRemarketingSiProcesando(registro) {
  const base = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SECRET_KEY;
  if (!base || !key || !registro?.id) return null;

  const ahora = nowUtc();
  const url =
    `${base}/rest/v1/seguimientos_v2` +
    `?id=eq.${encodeURIComponent(textoId(registro.id))}` +
    `&estado=eq.${encodeURIComponent(ESTADOS_SEGUIMIENTO_V2.PROCESANDO)}` +
    `&familia=eq.${encodeURIComponent(FAMILIA_REMARKETING)}`;

  const response = await axios.patch(
    url,
    {
      estado: ESTADOS_SEGUIMIENTO_V2.CANCELADO,
      cancelado_en: ahora,
      updated_at: ahora,
      error_detalle: "conversion_registrada",
    },
    { headers: headersSupabase() }
  );

  return (response.data || [])[0] || null;
}

/**
 * Puerta exclusiva de Remarketing.
 *
 * El sender la consulta antes de entrar al transporte. La última lectura es otra
 * llamada a esta misma función, dentro de enviarTextoWhatsApp y enviarMediaWhatsApp,
 * inmediatamente antes del POST HTTP a graph.facebook.com. Esa llamada solo existe
 * si las opciones traen comprobarRemarketingAntesDelPost. Seguimiento V2 no la trae.
 *
 * La consulta termina antes de la llamada externa. No hay transacción abierta
 * durante el POST. Ventana residual: si la compra se registra después de esta
 * lectura y antes de que Meta acepte el mensaje, el envío todavía puede salir.
 * Esta puerta no cubre esa carrera.
 *
 * Seguimiento V2 no entra aquí: solo familia === remarketing.
 */
async function ultimaPuertaRemarketing(item, deps = {}) {
  if (!esFamiliaRemarketing(item)) {
    return { bloquear: false };
  }

  const leer = deps.obtenerPorId || obtenerPorId;
  const buscar = deps.buscarConversionesRemarketing || buscarConversionesRemarketing;
  const cancelar = deps.cancelarRemarketingSiProcesando || cancelarRemarketingSiProcesando;

  let registro;
  try {
    registro = await leer(item.id);
  } catch (err) {
    console.log("[REMARKETING_PUERTA] no se pudo releer el registro", {
      seguimiento_id: item.id ?? null,
      motivo: err?.message || "error_lectura",
    });
    return { bloquear: true, motivo: "comprobacion_remarketing_no_disponible" };
  }

  if (!registro || textoId(registro.estado) !== ESTADOS_SEGUIMIENTO_V2.PROCESANDO) {
    console.log("[REMARKETING_PUERTA] no enviar — ya no está procesando", {
      seguimiento_id: item.id ?? null,
      estado: registro?.estado ?? null,
    });
    return { bloquear: true, motivo: "ya_cancelado" };
  }

  if (!esFamiliaRemarketing(registro)) {
    console.log("[REMARKETING_PUERTA] no enviar — ya no es remarketing", {
      seguimiento_id: item.id ?? null,
      familia: registro.familia ?? null,
    });
    return { bloquear: true, motivo: "familia_no_remarketing" };
  }

  let conversion;
  try {
    conversion = await buscar(registro);
  } catch (err) {
    console.log("[REMARKETING_PUERTA] no se pudo leer conversiones", {
      seguimiento_id: item.id ?? null,
      motivo: err?.message || "error_lectura",
    });
    return { bloquear: true, motivo: "comprobacion_remarketing_no_disponible" };
  }

  if (!conversion) {
    return { bloquear: false };
  }

  try {
    await cancelar(registro);
  } catch (err) {
    console.log("[REMARKETING_PUERTA] no se pudo cancelar el registro", {
      seguimiento_id: registro.id ?? null,
      motivo: err?.message || "error_cancelacion",
    });
  }

  console.log("[REMARKETING_PUERTA] conversión vigente — sin POST a Meta", {
    seguimiento_id: registro.id ?? null,
    conversion_id: conversion.id ?? null,
    conexion_whatsapp_id: textoId(registro.conexion_whatsapp_id),
  });

  return { bloquear: true, motivo: "conversion_registrada" };
}

function opcionesConPuertaInmediata(opciones, item, deps) {
  if (esFamiliaRemarketing(item)) {
    return {
      ...opciones,
      comprobarRemarketingAntesDelPost: () => ultimaPuertaRemarketing(item, deps),
    };
  }
  return {
    ...opciones,
    comprobarCrmAntesDelPost: () => ultimaPuertaCrm(item, deps),
  };
}

async function enviarSeguimientoV2(item, opts = {}) {
  const deps = opts.deps || {};
  const seguimientoV2Id = item?.id ?? null;
  const conexionId = obtenerConexionItem(item);
  const enviarTexto = deps.enviarTextoWhatsApp || enviarTextoWhatsApp;
  const enviarMedia = deps.enviarMediaWhatsApp || enviarMediaWhatsApp;
  const evaluarVentana =
    deps.evaluarVentana24hSeguimientoV2 || evaluarVentana24hSeguimientoV2;
  const existeDup =
    deps.existeMensajePorSeguimientoV2Id || existeMensajePorSeguimientoV2Id;
  const resolverConn = deps.resolverConexionV2 || resolverConexionV2;

  console.log("[SEG_V2_EXEC]", {
    seguimiento_v2_id: seguimientoV2Id,
    conexion_whatsapp_id: conexionId,
    paso_index: item?.paso_index ?? null,
  });

  if (!conexionId) {
    return { ok: false, motivo: "conexion_obligatoria" };
  }

  const duplicado = await existeDup(seguimientoV2Id);
  if (duplicado) {
    console.log("[SEG_V2_DUP]", { seguimiento_v2_id: seguimientoV2Id });
    return {
      ok: true,
      motivo: "duplicado_detectado",
      omitido: true,
      mensajeId: duplicado.id ?? null,
    };
  }

  const conexion = await resolverConn(item.usuario_id, conexionId);
  if (!conexion) {
    console.log("[SEG_V2_FAIL]", {
      seguimiento_v2_id: seguimientoV2Id,
      motivo: "conexion_no_encontrada",
      conexion_whatsapp_id: conexionId,
    });
    return { ok: false, motivo: "conexion_no_encontrada" };
  }

  // Puerta exclusiva V2: cero POST Meta si la ventana 24h está vencida o no verificable.
  const ventana = await evaluarVentana(item, deps);
  if (!ventana.permitir) {
    const motivo = ventana.motivo || MOTIVO_VENTANA_WHATSAPP_CERRADA;
    console.log("[SEG_V2_FAIL]", {
      seguimiento_v2_id: seguimientoV2Id,
      motivo,
      detalle: ventana.detalle || null,
    });
    return { ok: false, motivo, bloqueadoVentana24h: true };
  }

  const opciones = buildOpcionesEnvioV2(item);
  const tipo = normalizarTipoMedia(item.tipo);
  const numero = item.cliente_numero;

  let resultado = null;

  try {
    if (tipo === "texto") {
      const texto = String(item.contenido || "").trim();
      if (!texto) {
        return { ok: false, motivo: "contenido_vacio" };
      }

      if (/^SEGUIMIENTO V2 \d[AB]$/.test(texto)) {
        logSegV2TestVariant({
          conexion_whatsapp_id: conexionId,
          contenido: texto,
          campana_id: item.campana_id ?? null,
          paso_index: item.paso_index ?? null,
        });
      }

      const puertaTexto = await ultimaPuertaRemarketing(item, deps);
      if (puertaTexto.bloquear) {
        return {
          ok: false,
          motivo: puertaTexto.motivo,
          bloqueadoRemarketing: true,
        };
      }
      const puertaCrmTexto = await ultimaPuertaCrm(item, deps);
      if (puertaCrmTexto.bloquear) {
        return {
          ok: false,
          motivo: puertaCrmTexto.motivo,
          bloqueadoCrm: true,
        };
      }

      resultado = await enviarTexto(
        numero,
        texto,
        opcionesConPuertaInmediata(opciones, item, deps)
      );
    } else {
      const mediaUrl = String(item.media_url || "").trim();
      if (!mediaUrl) {
        return { ok: false, motivo: "media_url_vacia" };
      }
      const caption = String(item.contenido || "").trim();
      const tipoMedia =
        tipo === "image" ? "image" : tipo === "video" ? "video" : tipo === "audio" ? "audio" : "document";
      const filename = String(item.media_filename || item.filename || "").trim();
      const asegurarCopia =
        deps.asegurarCopiaConversacionSeguimientoV2 || asegurarCopiaConversacionSeguimientoV2;
      const copia = await asegurarCopia({
        mediaUrl,
        usuarioId: item.usuario_id,
        conexionWhatsappId: conexionId,
        clienteNumero: numero,
        tipo: tipoMedia,
      });
      const usarCopia = copiaConversacionLista(copia);
      const urlEnviar = usarCopia ? copia.publicUrl : mediaUrl;
      const opcionesMedia = { ...opciones };
      if (filename) opcionesMedia.filename = filename;
      if (usarCopia) {
        opcionesMedia.contenidoInbox = caption;
        if (copia.enlaceListo) opcionesMedia.segv2EnlaceListo = true;
      }

      const puertaMedia = await ultimaPuertaRemarketing(item, deps);
      if (puertaMedia.bloquear) {
        return {
          ok: false,
          motivo: puertaMedia.motivo,
          bloqueadoRemarketing: true,
        };
      }
      const puertaCrmMedia = await ultimaPuertaCrm(item, deps);
      if (puertaCrmMedia.bloquear) {
        return {
          ok: false,
          motivo: puertaCrmMedia.motivo,
          bloqueadoCrm: true,
        };
      }

      resultado = await enviarMedia(
        numero,
        tipoMedia,
        urlEnviar,
        caption,
        opcionesConPuertaInmediata(opcionesMedia, item, deps)
      );
    }
  } catch (err) {
    if (err?.bloqueoRemarketing) {
      return {
        ok: false,
        motivo: err.bloqueoRemarketing.motivo || "comprobacion_remarketing_no_disponible",
        bloqueadoRemarketing: true,
      };
    }
    if (err?.bloqueoCrm) {
      return {
        ok: false,
        motivo: err.bloqueoCrm.motivo || "comprobacion_crm_no_disponible",
        bloqueadoCrm: true,
      };
    }
    const motivo = motivoSinStorage(
      err.response?.data?.message || err.message || "error_envio"
    );
    console.log("[SEG_V2_FAIL]", {
      seguimiento_v2_id: seguimientoV2Id,
      motivo,
    });
    return {
      ok: false,
      motivo,
    };
  }

  if (!resultado) {
    return { ok: false, motivo: "envio_sin_confirmar" };
  }

  const metaMessageId =
    resultado?.whatsapp_message_id ||
    resultado?.messages?.[0]?.id ||
    null;

  console.log("[SEG_V2_POST_META]", {
    seguimiento_v2_id: seguimientoV2Id,
    conexion_whatsapp_id: conexionId,
    phone_id: conexion.phone_id,
    meta_message_id: metaMessageId,
  });

  logSegV2Test({
    campana_id: item.campana_id ?? null,
    seguimiento_v2_id: seguimientoV2Id,
    conexion_whatsapp_id: conexionId,
    phone_id: conexion.phone_id,
    estado: "post_meta",
    paso_index: item.paso_index ?? null,
    cliente_numero: item.cliente_numero ?? null,
    prueba: "envio",
  });

  return {
    ok: true,
    metaMessageId,
    phoneId: conexion.phone_id,
    conexionWhatsappId: conexionId,
  };
}

module.exports = {
  enviarSeguimientoV2,
  buildOpcionesEnvioV2,
  conversionPosteriorAlEnvioProgramado,
  ultimaPuertaRemarketing,
};
