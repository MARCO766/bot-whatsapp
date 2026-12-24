/**
 * Registro de conversiones/ventas — tabla crm_conversiones (no etiquetas).
 */
const axios = require("axios");
const { enviarPurchaseMetaDesdeConversion } = require("./metaService");
const {
  cancelarRemarketingPendientePorConversion,
} = require("./openaiPrecioRemarketing");
const {
  cancelarSeguimientosCrmPorConversion,
} = require("./seguimiento/cancelarSeguimientosPorCompra");

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_KEY = process.env.SUPABASE_SECRET_KEY;

const ORIGENES_VALIDOS = new Set([
  "flujo",
  "manual",
  "hotmart",
  "stripe",
  "mercadopago",
  "qr",
  "webhook",
]);

/** metadata.origen — canal para métricas (distinto de columna `origen`). */
const ORIGENES_METADATA_VALIDOS = new Set(["flujo", "remarketing"]);

/** metadata.tipo — tipo de conversión para métricas. */
const TIPOS_CONVERSION_VALIDOS = new Set([
  "venta",
  "upsell",
  "downsell",
  "recuperacion",
]);

const TIPO_LEGACY_MAP = {
  venta_remarketing: "venta",
  upsell_remarketing: "upsell",
  downsell_remarketing: "downsell",
  recuperacion_remarketing: "recuperacion",
};

function headers(extra = {}) {
  return {
    apikey: SUPABASE_KEY,
    Authorization: `Bearer ${SUPABASE_KEY}`,
    "Content-Type": "application/json",
    Prefer: "return=representation",
    ...extra,
  };
}

function normalizarOrigen(origen) {
  const o = String(origen || "flujo").trim().toLowerCase();
  return ORIGENES_VALIDOS.has(o) ? o : "flujo";
}

function normalizarTipoConversion(tipo) {
  let t = String(tipo ?? "")
    .trim()
    .toLowerCase();
  if (TIPO_LEGACY_MAP[t]) t = TIPO_LEGACY_MAP[t];
  if (t === "remarketing") return "venta";
  return TIPOS_CONVERSION_VALIDOS.has(t) ? t : "venta";
}

function normalizarOrigenMetadata(origen, { esRemarketing = false } = {}) {
  if (esRemarketing) return "remarketing";
  const o = String(origen ?? "")
    .trim()
    .toLowerCase();
  return ORIGENES_METADATA_VALIDOS.has(o) ? o : "flujo";
}

function resolverTipoDesdeMetadata(metadata) {
  if (metadata.tipo != null && String(metadata.tipo).trim() !== "") {
    return metadata.tipo;
  }
  const tv = String(metadata.tipo_venta ?? "")
    .trim()
    .toLowerCase();
  if (tv && tv !== "remarketing") return tv;
  return "venta";
}

/**
 * Estandariza metadata para métricas: origen (flujo|remarketing) + tipo (venta|upsell|…).
 * Conserva el resto de claves (source, rm24h_id, etc.).
 */
function enriquecerMetadataConversion(metadata = {}, opts = {}) {
  const base =
    metadata && typeof metadata === "object" && !Array.isArray(metadata)
      ? { ...metadata }
      : {};
  let esRemarketing =
    opts.esRemarketing === true || base.origen === "remarketing";

  let tipoInput = opts.tipo ?? resolverTipoDesdeMetadata(base);
  const tipoLower = String(tipoInput ?? "")
    .trim()
    .toLowerCase();
  if (TIPO_LEGACY_MAP[tipoLower]) {
    esRemarketing = true;
    tipoInput = TIPO_LEGACY_MAP[tipoLower];
  } else if (/_remarketing$/.test(tipoLower)) {
    esRemarketing = true;
    tipoInput = tipoLower.replace(/_remarketing$/, "");
  }

  const tipo = normalizarTipoConversion(tipoInput);
  const origen = normalizarOrigenMetadata(base.origen, { esRemarketing });

  const out = { ...base, origen, tipo };
  if (out.tipo_venta === "remarketing") delete out.tipo_venta;
  return out;
}

function normalizarValor(valor) {
  const n = parseFloat(valor);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : 0;
}

function normalizarConexionId(conexionWhatsappId) {
  if (conexionWhatsappId == null || String(conexionWhatsappId).trim() === "") {
    return null;
  }
  return String(conexionWhatsappId).trim();
}

function normalizarMonedaISO(raw) {
  if (raw == null || raw === "") return "USD";
  const s = String(raw).trim();
  const isoMatch = s.match(/^([A-Za-z]{3})\b/);
  if (isoMatch) return isoMatch[1].toUpperCase();
  const parte = s.split(/\s*-\s*/)[0].trim();
  if (/^[A-Za-z]{3}$/i.test(parte)) return parte.toUpperCase();
  return parte.slice(0, 3).toUpperCase() || "USD";
}

function errorConversionNoRegistrada() {
  const err = new Error("No se pudo registrar la conversión");
  err.status = 502;
  err.code = "CONVERSION_NO_REGISTRADA";
  return err;
}

function esClaveDuplicada(error) {
  const data = error?.response?.data;
  const code = data?.code || data?.error?.code;
  if (code === "23505") return true;
  const message = String(data?.message || error?.message || "");
  return error?.response?.status === 409 && /duplicate key/i.test(message);
}

function mismaOperacionRegistrada(row, payload) {
  if (!row) return false;
  if (String(row.usuario_id) !== String(payload.usuario_id)) return false;
  if (String(row.cliente_numero || "").trim() !== String(payload.cliente_numero || "").trim()) {
    return false;
  }
  if (normalizarValor(row.valor) !== normalizarValor(payload.valor)) return false;
  if (normalizarMonedaISO(row.moneda) !== payload.moneda) return false;
  if (normalizarConexionId(row.conexion_whatsapp_id) !== payload.conexion_whatsapp_id) {
    return false;
  }
  if (normalizarOrigen(row.origen) !== payload.origen) return false;
  return true;
}

async function leerConversionPorId(id) {
  const res = await axios.get(
    `${SUPABASE_URL}/rest/v1/crm_conversiones?id=eq.${encodeURIComponent(id)}&select=id,usuario_id,flujo_id,nodo_id,cliente_numero,conexion_whatsapp_id,valor,moneda,origen,metadata,creado_en&limit=1`,
    { headers: headers() }
  );
  const rows = Array.isArray(res.data) ? res.data : [];
  return rows[0] || null;
}

function alcanceDeCompra(payload) {
  return {
    usuarioId: payload.usuario_id,
    clienteNumero: payload.cliente_numero,
    conexionWhatsappId: payload.conexion_whatsapp_id,
    flujoId: payload.flujo_id,
  };
}

async function cancelarRemarketingDeConversion(payload) {
  try {
    await cancelarRemarketingPendientePorConversion(alcanceDeCompra(payload));
  } catch (cancelError) {
    console.error(
      "[PRECIO_REMARKETING] la conversión quedó registrada y el remarketing pendiente no se pudo cancelar",
      cancelError?.message || cancelError
    );
  }
}

async function cancelarCrmDeConversion(payload) {
  try {
    await cancelarSeguimientosCrmPorConversion(alcanceDeCompra(payload));
  } catch (cancelError) {
    console.error(
      "[CRM_COMPRA] la conversión quedó registrada y el seguimiento CRM no se pudo cancelar",
      cancelError?.message || cancelError
    );
  }
}

/**
 * @returns {Promise<object|null>} fila creada o null si falla / sin config
 * conversionId, si viene, se guarda como id. La clave primaria ya existente
 * hace idempotente la misma operación sin una columna nueva.
 * exigirRegistro solo lo usa la compra manual: un fallo se propaga y no se
 * disfraza de éxito.
 */
async function registrarConversion({
  usuarioId,
  flujoId = null,
  nodoId = null,
  clienteNumero,
  conexionWhatsappId = null,
  valor = 0,
  moneda = "USD",
  origen = "flujo",
  metadata = {},
  conversionId = null,
  exigirRegistro = false,
  resultado = null,
}) {
  if (resultado && typeof resultado === "object") resultado.repetida = false;

  if (!SUPABASE_URL || !SUPABASE_KEY || !usuarioId || !clienteNumero) {
    if (exigirRegistro) throw errorConversionNoRegistrada();
    return null;
  }

  const metadataBase =
    metadata && typeof metadata === "object" && !Array.isArray(metadata)
      ? metadata
      : {};
  const metadataNormalizado = enriquecerMetadataConversion(metadataBase);

  const payload = {
    usuario_id: usuarioId,
    flujo_id: flujoId || null,
    nodo_id: nodoId || null,
    cliente_numero: String(clienteNumero).trim(),
    conexion_whatsapp_id: normalizarConexionId(conexionWhatsappId),
    valor: normalizarValor(valor),
    moneda: normalizarMonedaISO(moneda),
    origen: normalizarOrigen(origen),
    metadata: metadataNormalizado,
  };
  if (conversionId) payload.id = conversionId;

  console.log("[CONVERSION] payload", JSON.stringify(payload));

  try {
    const res = await axios.post(
      `${SUPABASE_URL}/rest/v1/crm_conversiones`,
      payload,
      { headers: headers() }
    );
    const row = Array.isArray(res.data) ? res.data[0] : res.data;
    if (!row?.id) {
      if (exigirRegistro) throw errorConversionNoRegistrada();
      return null;
    }
    console.log("[CONVERSION] insert ok", {
      id: row.id,
      cliente: payload.cliente_numero,
      conexion_whatsapp_id: payload.conexion_whatsapp_id,
      valor: payload.valor,
      moneda: payload.moneda,
      flujo_id: payload.flujo_id,
      nodo_id: payload.nodo_id,
    });

    enviarPurchaseMetaDesdeConversion({
      usuarioId,
      clienteNumero: payload.cliente_numero,
      conexionWhatsappId: payload.conexion_whatsapp_id,
      valor: payload.valor,
      moneda: payload.moneda,
      flujoId: payload.flujo_id,
      nodoId: payload.nodo_id,
      origen: payload.origen,
      metadata: payload.metadata,
      conversionId: row.id,
    });

    await cancelarRemarketingDeConversion(payload);
    await cancelarCrmDeConversion(payload);
    return row;
  } catch (e) {
    if (e?.code === "CONVERSION_NO_REGISTRADA") throw e;
    if (payload.id && esClaveDuplicada(e)) {
      return recuperarOperacionRepetida(payload, exigirRegistro, resultado);
    }
    console.error(
      "[CONVERSION] insert error",
      e.response?.data || e.message
    );
    if (exigirRegistro) throw errorConversionNoRegistrada();
    return null;
  }
}

async function recuperarOperacionRepetida(payload, exigirRegistro, resultado) {
  let existente = null;
  try {
    existente = await leerConversionPorId(payload.id);
  } catch (error) {
    console.error(
      "[CONVERSION] no se pudo leer la operación ya insertada",
      error.response?.data || error.message
    );
    if (exigirRegistro) throw errorConversionNoRegistrada();
    return null;
  }

  if (!mismaOperacionRegistrada(existente, payload)) {
    const err = new Error(
      "Esta operación de compra ya fue registrada con otros datos. No se creó otra conversión."
    );
    err.status = 409;
    err.code = "OPERACION_COMPRA_DIVERGENTE";
    throw err;
  }

  if (resultado && typeof resultado === "object") resultado.repetida = true;
  console.log("[CONVERSION] operación repetida", {
    id: existente.id,
    cliente: payload.cliente_numero,
  });
  await cancelarRemarketingDeConversion(payload);
  await cancelarCrmDeConversion(payload);
  return existente;
}

function parseConversionFromNodo(nodo) {
  const html = nodo?.html || "";
  let valor = 0;
  let moneda = "USD";
  let origen = "flujo";
  let tipo = "venta";

  const matchData = html.match(
    /<textarea[^>]*class="conversion-data"[^>]*>([\s\S]*?)<\/textarea>/i
  );
  if (matchData) {
    try {
      const raw = matchData[1]
        .replace(/&quot;/g, '"')
        .replace(/&amp;/g, "&")
        .trim();
      const data = JSON.parse(raw);
      if (data.valor != null) valor = data.valor;
      if (data.moneda != null) moneda = data.moneda;
      if (data.origen != null) origen = data.origen;
      if (data.tipo != null) tipo = data.tipo;
    } catch {
      /* inputs HTML como fallback */
    }
  }

  const matchValor = html.match(
    /class="conversion-valor"[^>]*value="([^"]*)"/i
  );
  const matchValorInput = html.match(
    /<input[^>]*class="conversion-valor"[^>]*value="([^"]*)"/i
  );
  if (matchValor) valor = matchValor[1];
  else if (matchValorInput) valor = matchValorInput[1];

  const matchMonedaSelected = html.match(
    /class="conversion-moneda"[^>]*>[\s\S]*?<option[^>]*selected[^>]*value="([^"]*)"/i
  );
  const matchMonedaSelectValue = html.match(
    /<select[^>]*class="conversion-moneda"[^>]*value="([^"]*)"/i
  );
  if (matchMonedaSelected) moneda = matchMonedaSelected[1];
  else if (matchMonedaSelectValue) moneda = matchMonedaSelectValue[1];

  const matchOrigen = html.match(
    /class="conversion-origen"[^>]*>[\s\S]*?<option[^>]*selected[^>]*value="([^"]*)"/i
  );
  if (matchOrigen) origen = matchOrigen[1];

  const matchTipo = html.match(
    /class="conversion-tipo"[^>]*>[\s\S]*?<option[^>]*selected[^>]*value="([^"]*)"/i
  );
  if (matchTipo) tipo = matchTipo[1];

  if (nodo?.data && typeof nodo.data === "object") {
    if (nodo.data.valor != null) valor = nodo.data.valor;
    if (nodo.data.valor_venta != null) valor = nodo.data.valor_venta;
    if (nodo.data.amount != null) valor = nodo.data.amount;
    if (nodo.data.moneda != null) moneda = nodo.data.moneda;
    if (nodo.data.currency != null) moneda = nodo.data.currency;
    if (nodo.data.origen != null) origen = nodo.data.origen;
    if (nodo.data.tipo != null) tipo = nodo.data.tipo;
  }

  return {
    valor: normalizarValor(valor),
    moneda: normalizarMonedaISO(moneda),
    origen: normalizarOrigen(origen),
    tipo: normalizarTipoConversion(tipo),
  };
}

/** Ejemplos de metadata tras normalizar (diagnóstico / métricas futuras). */
function ejemplosMetadataNormalizada() {
  const flujo = enriquecerMetadataConversion({
    source: "conversion_node",
    nodeName: "Conversión principal",
    trigger: "nodo_flujo",
  });
  const rm = enriquecerMetadataConversion(
    {
      rm24h_id: "abc-123",
      rm_node_id: "rm_conv_1",
      producto: "Pack premium",
      nombre: "RM upsell",
      tipo: "upsell",
    },
    { esRemarketing: true, tipo: "upsell" }
  );
  return { flujo, remarketing: rm };
}

module.exports = {
  registrarConversion,
  parseConversionFromNodo,
  normalizarOrigen,
  normalizarMonedaISO,
  normalizarTipoConversion,
  enriquecerMetadataConversion,
  ejemplosMetadataNormalizada,
  ORIGENES_VALIDOS,
  TIPOS_CONVERSION_VALIDOS,
  ORIGENES_METADATA_VALIDOS,
};
