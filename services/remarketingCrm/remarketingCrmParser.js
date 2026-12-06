const {
  delayToSeconds,
  normalizarUnidad,
  normalizarTipo,
  tipoToMediaType,
} = require("../seguimientoV2/seguimientoV2Parser");

const UNIDADES_VALIDAS = [
  "segundos",
  "segundo",
  "sec",
  "s",
  "minutos",
  "minuto",
  "horas",
  "hora",
  "dias",
  "dia",
  "día",
  "días",
];

function decodeHtmlJson(raw) {
  return (raw || "")
    .replace(/&quot;/g, '"')
    .replace(/&#34;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .trim();
}

function extraerJsonDesdeHtml(html) {
  if (!html) return null;

  const patrones = [
    /<textarea[^>]*class="[^"]*remarketing-crm-data[^"]*"[^>]*>([\s\S]*?)<\/textarea>/i,
    /<textarea[^>]*class="[^"]*remarketing-crm-data[^"]*"[^>]*value="([^"]*)"[^>]*>/i,
    /<textarea[^>]*value="([^"]*)"[^>]*class="[^"]*remarketing-crm-data[^"]*"[^>]*>/i,
  ];

  for (const patron of patrones) {
    const match = html.match(patron);
    if (match && match[1] && match[1].trim()) {
      return decodeHtmlJson(match[1]);
    }
  }

  return null;
}

function esNodoRemarketingCrm(nodo) {
  if (!nodo || typeof nodo !== "object") return false;

  const html = String(nodo.html || "");
  const className = String(nodo.className || "");
  const tipo = String(
    nodo.type || nodo.tipo || nodo.dataset?.tipo || nodo.data?.type || nodo.data?.nodeType || ""
  ).toLowerCase();

  if (tipo === "seguimiento_crm_v2" || tipo === "remarketing_global" || tipo === "seguimiento") {
    return false;
  }
  if (className.includes("seguimiento-v2-node") || className.includes("follow-node-v2")) {
    return false;
  }
  if (className.includes("remarketing-global-node") || html.includes("remarketing-global-data")) {
    return false;
  }
  if (html.includes("seguimiento-v2-data") && !html.includes("remarketing-crm-data")) {
    return false;
  }

  if (tipo === "remarketing_crm") return true;
  if (className.includes("remarketing-crm-node")) return true;
  if (html.includes("remarketing-crm-data")) return true;
  if (html.includes('data-tipo="remarketing_crm"')) return true;
  if (nodo.data?.nodeType === "remarketing_crm" || nodo.data?.type === "remarketing_crm") {
    return true;
  }
  if (nodo.data?.familia === "remarketing" && Array.isArray(nodo.data?.pasos)) return true;
  return false;
}

function extraerDataCruda(nodo) {
  if (!nodo || typeof nodo !== "object") return null;
  if (!esNodoRemarketingCrm(nodo)) return null;

  const data = nodo.data && typeof nodo.data === "object" ? nodo.data : null;
  if (data && (data.nodeType === "remarketing_crm" || data.type === "remarketing_crm" || data.familia === "remarketing")) {
    if (data.version === 1 && Array.isArray(data.pasos)) return data;
  }

  if (nodo.version === 1 && Array.isArray(nodo.pasos) && (nodo.nodeType === "remarketing_crm" || nodo.familia === "remarketing")) {
    return nodo;
  }

  const rawHtml = extraerJsonDesdeHtml(nodo.html || "");
  if (rawHtml) {
    try {
      return JSON.parse(rawHtml);
    } catch (_err) {
      return null;
    }
  }

  return null;
}

function validarDelay(delay, index) {
  if (!delay || typeof delay !== "object") {
    throw new Error(`Paso ${index + 1}: delay obligatorio`);
  }

  const valor = delay.valor;
  if (valor == null || isNaN(parseInt(valor, 10)) || parseInt(valor, 10) <= 0) {
    throw new Error(`Paso ${index + 1}: delay.valor inválido`);
  }

  const unidad = String(delay.unidad || "minutos").toLowerCase();
  if (!UNIDADES_VALIDAS.includes(unidad)) {
    throw new Error(`Paso ${index + 1}: delay.unidad inválida (${unidad})`);
  }

  const segundos = delayToSeconds(valor, unidad);
  if (segundos <= 0) {
    throw new Error(`Paso ${index + 1}: delay debe ser mayor a cero`);
  }

  return {
    valor: parseInt(valor, 10),
    unidad: normalizarUnidad(unidad),
    segundos,
  };
}

function validarPaso(paso, index) {
  if (!paso || typeof paso !== "object") {
    throw new Error(`Paso ${index + 1}: estructura inválida`);
  }

  const delay = validarDelay(paso.delay, index);
  const tipoFinal = normalizarTipo(paso.tipo);
  const contenido = paso.contenido != null ? String(paso.contenido).trim() : "";
  const mediaUrl = paso.media_url != null ? String(paso.media_url).trim() : "";
  const filename =
    paso.media_filename != null
      ? String(paso.media_filename).trim()
      : paso.filename != null
        ? String(paso.filename).trim()
        : "";
  const pasoId = paso.pasoId != null ? String(paso.pasoId).trim() : `paso_${index + 1}`;

  if (tipoFinal === "texto") {
    if (!contenido) {
      throw new Error(`Paso ${index + 1}: contenido obligatorio para tipo texto`);
    }

    return {
      pasoId,
      delay,
      segundos: delay.segundos,
      tipo: "texto",
      contenido,
      media_url: null,
      media_type: null,
      filename: null,
    };
  }

  if (!mediaUrl) {
    throw new Error(`Paso ${index + 1}: media_url obligatorio para tipo ${tipoFinal}`);
  }

  const mediaType = paso.media_type != null ? String(paso.media_type).trim() : tipoToMediaType(tipoFinal);

  return {
    pasoId,
    delay,
    segundos: delay.segundos,
    tipo: tipoFinal,
    contenido,
    media_url: mediaUrl,
    media_type: mediaType || tipoToMediaType(tipoFinal),
    filename: tipoFinal === "documento" && filename ? filename : null,
  };
}

function parseRemarketingCrmNode(nodo) {
  const data = extraerDataCruda(nodo);

  if (!data) {
    return { version: 1, pasos: [], error: "sin_datos_remarketing" };
  }

  if (data.nodeType === "seguimiento_crm_v2" || data.type === "seguimiento_crm_v2") {
    return { version: 1, pasos: [], error: "no_es_remarketing_crm" };
  }

  if (data.version !== 1) {
    throw new Error(`Remarketing: version inválida (${data.version}), se espera 1`);
  }

  if (!Array.isArray(data.pasos) || data.pasos.length === 0) {
    throw new Error("Remarketing: pasos[] obligatorio y no vacío");
  }

  const pasos = data.pasos.map((paso, index) => validarPaso(paso, index));

  return {
    version: 1,
    nodeType: "remarketing_crm",
    familia: "remarketing",
    cancelarSiResponde: data.cancelarSiResponde !== false,
    pasos,
  };
}

function clonarConfigRemarketing(config) {
  const base = config && typeof config === "object" ? config : {};
  return {
    version: 1,
    nodeType: "remarketing_crm",
    familia: "remarketing",
    label: "Remarketing",
    cancelarSiResponde: base.cancelarSiResponde !== false,
    pasos: JSON.parse(JSON.stringify(Array.isArray(base.pasos) ? base.pasos : [])),
  };
}

module.exports = {
  esNodoRemarketingCrm,
  parseRemarketingCrmNode,
  clonarConfigRemarketing,
};
