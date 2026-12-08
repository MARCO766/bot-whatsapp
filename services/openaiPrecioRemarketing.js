/**
 * Precio Remarketing del nodo OpenAI.
 * Solo lectura de seguimientos_v2 (familia remarketing, estado enviado,
 * meta_message_id presente y enviado_en posterior al corte efectivo),
 * de la marca RESETBOT y de flow_sessions del mismo flujo.
 * El corte efectivo es el más reciente entre RESETBOT y el piso del
 * ciclo. Ese piso es el started_at de la primera sesión posterior a la
 * última expiración real, o el expires_at de esa expiración si el ciclo
 * siguiente todavía no existe. El started_at se mantiene aunque el
 * ciclo pase a finished.
 * También lee crm_conversiones. No reescribe el prompt ni el historial.
 */
const axios = require("axios");
const {
  ESTADOS_SEGUIMIENTO_V2,
  ESTADOS_ACTIVOS_V2,
  FAMILIA_REMARKETING,
} = require("./seguimientoV2/constants");
const { nowUtc } = require("./seguimientoV2/timestamps");
const { obtenerUltimaMarcaResetbot } = require("./flowSessionService");

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_KEY = process.env.SUPABASE_SECRET_KEY;
const TABLA_SEGUIMIENTOS = "seguimientos_v2";
const TABLA_CONVERSIONES = "crm_conversiones";
const TABLA_SESIONES = "flow_sessions";
const PRECIO_MAX = 160;
const STATUS_EXPIRED = "expired";
const TIMEOUT_SESIONES_MS = 2000;

const SELECT_ENVIO =
  "id,usuario_id,cliente_numero,conexion_whatsapp_id,flujo_id,familia,estado,enviado_en,meta_message_id";
const SELECT_CONVERSION =
  "id,usuario_id,cliente_numero,conexion_whatsapp_id,flujo_id,creado_en";
const SELECT_SESION =
  "id,usuario_id,conexion_whatsapp_id,cliente_numero,flujo_id,current_node_id,status,started_at,expires_at";

function headers(extra = {}) {
  return {
    apikey: SUPABASE_KEY,
    Authorization: `Bearer ${SUPABASE_KEY}`,
    "Content-Type": "application/json",
    ...extra,
  };
}

function textoId(valor) {
  if (valor == null) return "";
  return String(valor).trim();
}

function normalizarPrecioRemarketing(valor) {
  const texto = String(valor == null ? "" : valor)
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!texto) return "";
  return texto.length > PRECIO_MAX ? texto.slice(0, PRECIO_MAX) : texto;
}

function alcanceCompleto(alcance) {
  return !!(
    textoId(alcance?.usuarioId) &&
    textoId(alcance?.numero) &&
    textoId(alcance?.conexionWhatsappId) &&
    textoId(alcance?.flujoId)
  );
}

function mismoClienteConexion(row, alcance) {
  if (!row || typeof row !== "object") return false;
  return (
    textoId(row.usuario_id) === textoId(alcance?.usuarioId) &&
    textoId(row.cliente_numero) === textoId(alcance?.numero) &&
    textoId(row.conexion_whatsapp_id) === textoId(alcance?.conexionWhatsappId) &&
    textoId(row.conexion_whatsapp_id) !== ""
  );
}

function fechaMs(valor) {
  const ms = new Date(valor).getTime();
  return Number.isFinite(ms) ? ms : null;
}

function metaMessageIdPresente(row) {
  return textoId(row?.meta_message_id) !== "";
}

/**
 * corteMs es el corte efectivo: el más reciente entre started_at de
 * RESETBOT y el piso de la última expiración real. Ese piso es el
 * started_at del ciclo posterior, o expires_at si ese ciclo no existe.
 * null conserva el comportamiento sin corte: no hay filtro temporal.
 * Un envío con enviado_en anterior o igual al corte no es evidencia.
 */
function elegirEnvioRemarketingValido(filas, alcance, corteMs = null) {
  const hayCorte = corteMs != null && Number.isFinite(corteMs);
  const validos = (Array.isArray(filas) ? filas : []).filter((row) => {
    if (!mismoClienteConexion(row, alcance)) return false;
    if (textoId(row.flujo_id) !== textoId(alcance?.flujoId)) return false;
    if (textoId(row.familia) !== FAMILIA_REMARKETING) return false;
    if (textoId(row.estado) !== ESTADOS_SEGUIMIENTO_V2.ENVIADO) return false;
    if (!metaMessageIdPresente(row)) return false;
    if (row.enviado_en == null || String(row.enviado_en).trim() === "") return false;
    const enviadoMs = fechaMs(row.enviado_en);
    if (enviadoMs == null) return false;
    if (hayCorte && enviadoMs <= corteMs) return false;
    return true;
  });

  validos.sort((a, b) => fechaMs(b.enviado_en) - fechaMs(a.enviado_en));
  return validos[0] || null;
}

function corteDeMarcaResetbot(marca) {
  if (!marca) return { corteMs: null, iso: null, invalida: false };
  if (marca.started_at == null || String(marca.started_at).trim() === "") {
    return { corteMs: null, iso: null, invalida: true };
  }
  const corteMs = fechaMs(marca.started_at);
  if (corteMs == null) return { corteMs: null, iso: null, invalida: true };
  return { corteMs, iso: new Date(corteMs).toISOString(), invalida: false };
}

function mismaSesionFlujo(row, alcance) {
  if (!row || typeof row !== "object") return false;
  return (
    textoId(row.usuario_id) === textoId(alcance?.usuarioId) &&
    textoId(row.cliente_numero) === textoId(alcance?.numero) &&
    textoId(row.conexion_whatsapp_id) === textoId(alcance?.conexionWhatsappId) &&
    textoId(row.flujo_id) === textoId(alcance?.flujoId) &&
    textoId(row.flujo_id) !== ""
  );
}

function maximoCorteMs(corteResetbotMs, corteExpiracionMs) {
  const resetbot =
    corteResetbotMs != null && Number.isFinite(corteResetbotMs) ? corteResetbotMs : null;
  const expiracion =
    corteExpiracionMs != null && Number.isFinite(corteExpiracionMs)
      ? corteExpiracionMs
      : null;
  if (resetbot == null) return expiracion;
  if (expiracion == null) return resetbot;
  return Math.max(resetbot, expiracion);
}

/**
 * Piso de la última expiración real del mismo flujo.
 * Si hay una sesión posterior, el piso es su started_at y no se mueve
 * porque esa sesión pase a finished. Sin sesión posterior, el piso es
 * el expires_at de la última expiración: el envío anterior no vuelve a
 * habilitar la promoción antes del siguiente ingreso. Sin expires_at
 * comparable no se inventa un corte. Una cancelled de RESETBOT no es
 * expiración.
 */
function corteDeCicloTrasExpiracion(filas, alcance) {
  const propias = (Array.isArray(filas) ? filas : [])
    .filter((row) => mismaSesionFlujo(row, alcance))
    .filter((row) => textoId(row.current_node_id) !== "resetbot");

  const expiradas = propias
    .map((row) => ({
      row,
      inicio: fechaMs(row.started_at),
      exp: fechaMs(row.expires_at),
    }))
    .filter((item) => textoId(item.row.status) === STATUS_EXPIRED && item.exp != null);
  if (!expiradas.length) return { corteMs: null, iso: null };

  expiradas.sort((a, b) => b.exp - a.exp || (b.inicio || 0) - (a.inicio || 0));
  const ultima = expiradas[0];
  const posterior = propias
    .map((row) => ({ row, inicio: fechaMs(row.started_at) }))
    .filter((item) => item.inicio != null && item.inicio > ultima.exp)
    .sort((a, b) => a.inicio - b.inicio)[0];
  if (!posterior) {
    return { corteMs: ultima.exp, iso: new Date(ultima.exp).toISOString() };
  }

  return {
    corteMs: posterior.inicio,
    iso: new Date(posterior.inicio).toISOString(),
  };
}

function conversionQueCierraOferta(envio, conversiones, alcance) {
  const envioMs = fechaMs(envio?.enviado_en);
  if (envioMs == null) return { motivo: "envio_sin_fecha" };

  let posterior = false;
  let incomparable = false;

  for (const row of Array.isArray(conversiones) ? conversiones : []) {
    if (!mismoClienteConexion(row, alcance)) continue;
    const ms = fechaMs(row.creado_en);
    if (ms == null) {
      incomparable = true;
      continue;
    }
    if (ms >= envioMs) posterior = true;
  }

  if (incomparable) return { motivo: "conversion_no_comparable" };
  if (posterior) return { motivo: "conversion_posterior" };
  return null;
}

function construirInstruccionPrecioRemarketing(precio) {
  return (
    "Instrucción temporal de Precio Remarketing para esta respuesta.\n" +
    "El precio del campo Precio Remarketing es el único precio vigente: " +
    precio +
    ".\n" +
    "Cualquier otro precio que aparezca en las instrucciones del producto, en el historial o en un mensaje anterior es el precio anterior, no el precio vigente.\n" +
    "Si el cliente menciona el precio anterior, aclara con amabilidad que ahora tiene la promoción vigente y responde con este precio: " +
    precio +
    ".\n" +
    "Conserva el producto, los beneficios, los argumentos, las condiciones, el tono y la estrategia comercial.\n" +
    "No inventes descuentos adicionales ni cambies la moneda.\n" +
    "Responde directamente a la pregunta actual del cliente."
  );
}

function construirInstruccionPrecioRemarketingVencido(precio) {
  return (
    "Instrucción temporal de cierre de Precio Remarketing para esta respuesta.\n" +
    "La promoción anterior ya terminó.\n" +
    "El precio promocional anterior, " +
    precio +
    ", ya no está vigente y no debe ofrecerse ni confirmarse.\n" +
    "Ningún precio promocional mencionado en el historial o en una respuesta anterior sigue vigente.\n" +
    "Respeta el precio normal definido en las instrucciones originales del producto.\n" +
    "Si el cliente menciona un precio promocional anterior, aclara con amabilidad que esa promoción ya terminó y responde con el precio de las instrucciones del producto.\n" +
    "Si la pregunta actual no es sobre el precio, no menciones la promoción ni el precio.\n" +
    "No ofrezcas descuentos adicionales ni cambies la moneda.\n" +
    "Responde directamente a la pregunta actual del cliente."
  );
}

function resultado(parcial) {
  return {
    aplica: false,
    motivo: "sin_precio",
    consultado: false,
    instruccion: "",
    envio: null,
    precio: "",
    ...parcial,
  };
}

/**
 * Decisión pura. No consulta Supabase.
 * El precio promocional aplica si hay un envío confirmado de este
 * flujo, cliente y conexión, con meta_message_id, y ninguna conversión
 * del mismo usuario, cliente y conexión con creado_en igual o posterior
 * a enviado_en. El envío tiene que ser posterior al corte efectivo: el
 * más reciente entre RESETBOT y el piso de la última expiración real.
 * Si esa conversión existe, la oferta no aplica y la
 * instrucción de cierre solo viaja en la llamada. No reescribe el
 * prompt ni el historial.
 */
function decidirPrecioRemarketing({
  precio,
  envios,
  conversiones,
  alcance,
  corteResetbotMs = null,
  corteExpiracionMs = null,
}) {
  const precioNorm = normalizarPrecioRemarketing(precio);
  if (!precioNorm) {
    return resultado({ motivo: "sin_precio", consultado: false });
  }
  if (!alcanceCompleto(alcance)) {
    return resultado({
      motivo: "alcance_incompleto",
      consultado: false,
      precio: precioNorm,
    });
  }

  const envio = elegirEnvioRemarketingValido(
    envios,
    alcance,
    maximoCorteMs(corteResetbotMs, corteExpiracionMs)
  );
  if (!envio) {
    return resultado({
      motivo: "envio_no_confirmado",
      consultado: true,
      precio: precioNorm,
    });
  }

  const cierre = conversionQueCierraOferta(envio, conversiones, alcance);
  if (cierre) {
    return resultado({
      motivo: cierre.motivo,
      consultado: true,
      precio: precioNorm,
      envio,
      instruccion:
        cierre.motivo === "conversion_posterior"
          ? construirInstruccionPrecioRemarketingVencido(precioNorm)
          : "",
    });
  }

  return resultado({
    aplica: true,
    motivo: "oferta_vigente",
    consultado: true,
    precio: precioNorm,
    envio,
    instruccion: construirInstruccionPrecioRemarketing(precioNorm),
  });
}

function supabaseListo() {
  return !!(SUPABASE_URL && SUPABASE_KEY);
}

function filasDe(data) {
  return Array.isArray(data) ? data : [];
}

async function listarEnviosRemarketing(alcance, corteIso = null) {
  let url =
    `${SUPABASE_URL}/rest/v1/${TABLA_SEGUIMIENTOS}` +
    `?usuario_id=eq.${encodeURIComponent(textoId(alcance.usuarioId))}` +
    `&cliente_numero=eq.${encodeURIComponent(textoId(alcance.numero))}` +
    `&conexion_whatsapp_id=eq.${encodeURIComponent(textoId(alcance.conexionWhatsappId))}` +
    `&flujo_id=eq.${encodeURIComponent(textoId(alcance.flujoId))}` +
    `&familia=eq.${encodeURIComponent(FAMILIA_REMARKETING)}` +
    `&estado=eq.${encodeURIComponent(ESTADOS_SEGUIMIENTO_V2.ENVIADO)}` +
    `&enviado_en=not.is.null` +
    `&meta_message_id=not.is.null`;

  if (corteIso) {
    url += `&enviado_en=gt.${encodeURIComponent(corteIso)}`;
  }

  url +=
    `&select=${SELECT_ENVIO}` +
    `&order=enviado_en.desc&limit=50`;

  const response = await axios.get(url, { headers: headers() });
  return filasDe(response.data);
}

function urlSesionesAlcance(alcance) {
  return (
    `${SUPABASE_URL}/rest/v1/${TABLA_SESIONES}` +
    `?usuario_id=eq.${encodeURIComponent(textoId(alcance.usuarioId))}` +
    `&conexion_whatsapp_id=eq.${encodeURIComponent(textoId(alcance.conexionWhatsappId))}` +
    `&cliente_numero=eq.${encodeURIComponent(textoId(alcance.numero))}` +
    `&flujo_id=eq.${encodeURIComponent(textoId(alcance.flujoId))}`
  );
}

async function listarUltimaExpiracionFlujo(alcance) {
  const url =
    urlSesionesAlcance(alcance) +
    `&status=eq.${encodeURIComponent(STATUS_EXPIRED)}` +
    `&expires_at=not.is.null` +
    `&select=${SELECT_SESION}` +
    `&order=expires_at.desc,started_at.desc&limit=1`;

  const response = await axios.get(url, {
    headers: headers(),
    timeout: TIMEOUT_SESIONES_MS,
  });
  return filasDe(response.data);
}

async function listarPrimeraSesionPosterior(alcance, expiresAtIso) {
  const url =
    urlSesionesAlcance(alcance) +
    `&started_at=gt.${encodeURIComponent(expiresAtIso)}` +
    `&select=${SELECT_SESION}` +
    `&order=started_at.asc&limit=1`;

  const response = await axios.get(url, {
    headers: headers(),
    timeout: TIMEOUT_SESIONES_MS,
  });
  return filasDe(response.data);
}

async function listarConversionesCliente(alcance) {
  const url =
    `${SUPABASE_URL}/rest/v1/${TABLA_CONVERSIONES}` +
    `?usuario_id=eq.${encodeURIComponent(textoId(alcance.usuarioId))}` +
    `&cliente_numero=eq.${encodeURIComponent(textoId(alcance.numero))}` +
    `&conexion_whatsapp_id=eq.${encodeURIComponent(textoId(alcance.conexionWhatsappId))}` +
    `&select=${SELECT_CONVERSION}` +
    `&order=creado_en.desc&limit=50`;

  const response = await axios.get(url, { headers: headers() });
  return filasDe(response.data);
}

async function resolverCondicionPrecioRemarketing({
  precio,
  usuarioId,
  numero,
  conexionWhatsappId,
  flujoId,
} = {}) {
  const alcance = { usuarioId, numero, conexionWhatsappId, flujoId };
  const precioNorm = normalizarPrecioRemarketing(precio);

  if (!precioNorm || !alcanceCompleto(alcance)) {
    return decidirPrecioRemarketing({
      precio: precioNorm,
      envios: [],
      conversiones: [],
      alcance,
    });
  }

  if (!supabaseListo()) {
    return resultado({
      motivo: "error_consulta",
      consultado: false,
      precio: precioNorm,
    });
  }

  let marca;
  try {
    marca = await obtenerUltimaMarcaResetbot({
      usuarioId,
      conexionWhatsappId,
      clienteNumero: numero,
    });
  } catch (error) {
    console.warn(
      "[PRECIO_REMARKETING] no se pudo leer la marca RESETBOT; se mantiene el precio del prompt",
      error?.response?.data || error?.message || error
    );
    return resultado({
      motivo: "error_consulta",
      consultado: true,
      precio: precioNorm,
    });
  }

  const corte = corteDeMarcaResetbot(marca);
  if (corte.invalida) {
    console.warn(
      "[PRECIO_REMARKETING] marca RESETBOT sin started_at comparable; se mantiene el precio del prompt"
    );
    return resultado({
      motivo: "error_consulta",
      consultado: true,
      precio: precioNorm,
    });
  }

  let expiradas;
  try {
    expiradas = await listarUltimaExpiracionFlujo(alcance);
  } catch (error) {
    console.warn(
      "[PRECIO_REMARKETING] no se pudo leer la última expiración en flow_sessions; no se aplica el precio promocional",
      error?.response?.data || error?.message || error
    );
    return resultado({
      motivo: "error_consulta",
      consultado: true,
      precio: precioNorm,
    });
  }

  const expiracion = filasDe(expiradas)[0] || null;
  const expMs = expiracion ? fechaMs(expiracion.expires_at) : null;
  if (expiracion && expMs == null) {
    console.warn(
      "[PRECIO_REMARKETING] expires_at de la última expiración no es comparable; no se aplica el precio promocional"
    );
    return resultado({
      motivo: "error_consulta",
      consultado: true,
      precio: precioNorm,
    });
  }

  let posterior = null;
  let falloPosterior = false;
  if (expiracion) {
    try {
      const posteriores = await listarPrimeraSesionPosterior(
        alcance,
        new Date(expMs).toISOString()
      );
      posterior = filasDe(posteriores)[0] || null;
    } catch (error) {
      falloPosterior = true;
      console.warn(
        "[PRECIO_REMARKETING] no se pudo leer la primera sesión posterior a la expiración; se usa expires_at como piso",
        error?.response?.data || error?.message || error
      );
    }
  }

  const ciclo = corteDeCicloTrasExpiracion(
    falloPosterior ? [expiracion] : [expiracion, posterior].filter(Boolean),
    alcance
  );
  const corteEfectivoMs = maximoCorteMs(corte.corteMs, ciclo.corteMs);
  const corteEfectivoIso =
    corteEfectivoMs == null ? null : new Date(corteEfectivoMs).toISOString();

  let envios;
  try {
    envios = await listarEnviosRemarketing(alcance, corteEfectivoIso);
  } catch (error) {
    console.warn(
      "[PRECIO_REMARKETING] no se pudo leer seguimientos_v2; se mantiene el precio del prompt",
      error?.response?.data || error?.message || error
    );
    return resultado({
      motivo: "error_consulta",
      consultado: true,
      precio: precioNorm,
    });
  }

  const envio = elegirEnvioRemarketingValido(envios, alcance, corteEfectivoMs);
  if (!envio) {
    return decidirPrecioRemarketing({
      precio: precioNorm,
      envios,
      conversiones: [],
      alcance,
      corteResetbotMs: corte.corteMs,
      corteExpiracionMs: ciclo.corteMs,
    });
  }

  let conversiones;
  try {
    conversiones = await listarConversionesCliente(alcance);
  } catch (error) {
    console.warn(
      "[PRECIO_REMARKETING] no se pudo leer crm_conversiones; se mantiene el precio del prompt",
      error?.response?.data || error?.message || error
    );
    return resultado({
      motivo: "error_consulta",
      consultado: true,
      precio: precioNorm,
      envio,
    });
  }

  const decision = decidirPrecioRemarketing({
    precio: precioNorm,
    envios,
    conversiones,
    alcance,
    corteResetbotMs: corte.corteMs,
    corteExpiracionMs: ciclo.corteMs,
  });

  console.log("[PRECIO_REMARKETING]", {
    aplica: decision.aplica,
    motivo: decision.motivo,
    flujo_id: textoId(flujoId),
    usuario_id: textoId(usuarioId),
    conexion_whatsapp_id: textoId(conexionWhatsappId),
    corte_resetbot: corte.iso,
    corte_expiracion: ciclo.iso,
    corte_efectivo: corteEfectivoIso,
  });

  return decision;
}

/**
 * Cancela pasos de Remarketing CRM que todavía no se enviaron.
 * No toca Seguimiento V2 ni filas ya enviadas.
 */
async function cancelarRemarketingPendientePorConversion({
  usuarioId,
  clienteNumero,
  conexionWhatsappId,
  flujoId = null,
} = {}) {
  const usuario = textoId(usuarioId);
  const cliente = textoId(clienteNumero);
  const conexion = textoId(conexionWhatsappId);
  const flujo = textoId(flujoId);

  if (!usuario || !cliente || !conexion || !supabaseListo()) {
    return { cancelados: 0, motivo: "alcance_incompleto" };
  }

  const estados = ESTADOS_ACTIVOS_V2.map((estado) => encodeURIComponent(estado)).join(",");
  let url =
    `${SUPABASE_URL}/rest/v1/${TABLA_SEGUIMIENTOS}` +
    `?usuario_id=eq.${encodeURIComponent(usuario)}` +
    `&cliente_numero=eq.${encodeURIComponent(cliente)}` +
    `&conexion_whatsapp_id=eq.${encodeURIComponent(conexion)}` +
    `&familia=eq.${encodeURIComponent(FAMILIA_REMARKETING)}` +
    `&estado=in.(${estados})`;

  if (flujo) {
    url += `&flujo_id=eq.${encodeURIComponent(flujo)}`;
  }

  const ahora = nowUtc();

  try {
    const response = await axios.patch(
      url,
      {
        estado: ESTADOS_SEGUIMIENTO_V2.CANCELADO,
        cancelado_en: ahora,
        updated_at: ahora,
        error_detalle: "conversion_registrada",
      },
      { headers: headers({ Prefer: "return=representation" }) }
    );
    const filas = filasDe(response.data).filter(
      (row) =>
        textoId(row.familia) === FAMILIA_REMARKETING &&
        textoId(row.usuario_id) === usuario &&
        textoId(row.cliente_numero) === cliente &&
        textoId(row.conexion_whatsapp_id) === conexion &&
        (!flujo || textoId(row.flujo_id) === flujo)
    );

    if (filas.length) {
      console.log("[PRECIO_REMARKETING] remarketing pendiente cancelado por conversión", {
        cancelados: filas.length,
        usuario_id: usuario,
        conexion_whatsapp_id: conexion,
        flujo_id: flujo || null,
      });
    }

    return { cancelados: filas.length, motivo: "ok" };
  } catch (error) {
    console.error(
      "[PRECIO_REMARKETING] no se pudo cancelar el remarketing pendiente",
      error?.response?.data || error?.message || error
    );
    return { cancelados: 0, motivo: "error_consulta" };
  }
}

module.exports = {
  PRECIO_MAX,
  normalizarPrecioRemarketing,
  construirInstruccionPrecioRemarketing,
  construirInstruccionPrecioRemarketingVencido,
  elegirEnvioRemarketingValido,
  corteDeCicloTrasExpiracion,
  maximoCorteMs,
  decidirPrecioRemarketing,
  resolverCondicionPrecioRemarketing,
  cancelarRemarketingPendientePorConversion,
};
