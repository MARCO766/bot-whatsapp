const axios = require("axios");
const { enviarTextoWhatsApp } = require("./whatsappService");
const {
  LIMITE_IMAGEN_BYTES,
  TIMEOUT_DESCARGA_MEDIA_MS,
} = require("./mediaRamLimits");
const {
  descargarBinarioLimitado,
  tamanoDeclaradoExcede,
} = require("./descargaBinariaLimitada");

const RM_LECTOR_FLUJO_PREFIX = "remarketing:";

function esFlujoIdRemarketing(flujoId) {
  return String(flujoId || "").startsWith(RM_LECTOR_FLUJO_PREFIX);
}

function parseRm24hIdDesdeFlujoRemarketing(flujoId) {
  const s = String(flujoId || "");
  if (!esFlujoIdRemarketing(s)) return null;
  const id = s.slice(RM_LECTOR_FLUJO_PREFIX.length).trim();
  return id || null;
}

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_KEY = process.env.SUPABASE_SECRET_KEY;
const OPENAI_API_KEY = process.env.OPENAI_API_KEY;
const OPENAI_VISION_MODEL = process.env.OPENAI_VISION_MODEL || "gpt-4o-mini";

function supabaseHeaders(extra = {}) {
  return {
    apikey: SUPABASE_KEY,
    Authorization: `Bearer ${SUPABASE_KEY}`,
    ...extra,
  };
}

function normalizarConexionId(conexionWhatsappId) {
  if (conexionWhatsappId == null || String(conexionWhatsappId).trim() === "") {
    return null;
  }
  return String(conexionWhatsappId).trim();
}

/** Multi-número: misma línea o legacy (ambos null). */
function filtroConexionLector(conexionWhatsappId) {
  const conexion = normalizarConexionId(conexionWhatsappId);
  if (conexion) {
    return `&conexion_whatsapp_id=eq.${encodeURIComponent(conexion)}`;
  }
  return "&conexion_whatsapp_id=is.null";
}

function decodeHtmlEntities(str) {
  return String(str || "")
    .replace(/&quot;/g, '"')
    .replace(/&#34;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .trim();
}

function toNumber(value, fallback = 0) {
  const cleaned = String(value ?? "")
    .replace(",", ".")
    .replace(/[^\d.-]/g, "");
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : fallback;
}

const PROMPT_LECTOR_PAGO_BASE = [
  "Extrae SOLO este JSON del comprobante de pago.",
  "Sin markdown y sin explicaciones.",
  'Formato exacto: {"monto":29,"moneda":"bs","nombre":"Marco Antonio Arias Perez"}',
  "Si falta un dato devuelve null en ese campo.",
].join("\n");

const PROMPT_LECTOR_PAGO_MEXICO = [
  "Extrae SOLO este JSON del comprobante de pago.",
  "Sin markdown y sin explicaciones.",
  'Formato exacto: {"monto":29,"moneda":"MXN","monto_texto":"$29.00","nombre":"Nombre del beneficiario"}',
  "monto es el número. moneda es el código o el nombre de la moneda.",
  "monto_texto es el monto exactamente como aparece en el comprobante, con su símbolo.",
  "Si falta un dato devuelve null en ese campo.",
  "Si identificas MXN, peso mexicano, pesos mexicanos, M.N. o moneda nacional, devuelve esa moneda.",
  'Si el monto muestra solo "$" y no hay otra moneda, devuelve moneda "MXN" y conserva el texto original en monto_texto.',
  'Ejemplo: el comprobante muestra "$29.00" → {"monto":29,"moneda":"MXN","monto_texto":"$29.00"}.',
  "Si aparece USD, US$, BOB, Bs u otra moneda explícita, consérvala tal cual. No la conviertas a MXN.",
].join("\n");

function leerPaisConfig(raw) {
  if (raw == null) return null;
  if (typeof raw === "string") {
    const s = raw.trim();
    return s || null;
  }
  if (typeof raw === "object") return raw;
  return null;
}

function esPaisMexico(pais) {
  const valor = leerPaisConfig(pais);
  if (!valor) return false;
  if (typeof valor === "string") {
    const n = normalizeText(valor);
    return n === "mx" || n === "mexico" || n === "mex";
  }
  const mode = normalizeText(valor.mode || "");
  if (mode === "all") return false;
  const code = String(valor.code || valor.codigo || "")
    .trim()
    .toUpperCase();
  if (code === "MX") return true;
  return normalizeText(valor.name || valor.nombre || "") === "mexico";
}

function leerMontoTexto(lectura) {
  if (lectura?.monto_texto == null) return "";
  return String(lectura.monto_texto).trim();
}

function textoMonedaCrudo(lectura) {
  const moneda = lectura?.moneda == null ? "" : String(lectura.moneda);
  const monto = typeof lectura?.monto === "string" ? lectura.monto : "";
  return `${moneda} ${monto} ${leerMontoTexto(lectura)}`.trim();
}

function tieneOtraMonedaExplicita(lectura) {
  const t = normalizeText(textoMonedaCrudo(lectura));
  if (!t) return false;
  if (/u\s*s\s*\$|u\s*\$\s*s/.test(t)) return true;
  return /\b(usd|eur|euro|euros|ars|bob|bs|clp|cop|pen|gtq|dop|crc|pyg|uyu|ves|brl|cad|gbp|dolar|dolares|dollar|dollars|boliviano|bolivianos)\b/.test(
    t
  ) || /\bpeso argentino\b|\bpesos argentinos\b|\bargentin/.test(t);
}

function tieneMxnExplicito(lectura) {
  const t = normalizeText(textoMonedaCrudo(lectura));
  if (!t || t === "$") return false;
  return esAliasMxn(t);
}

function esAliasMxn(valor) {
  const t = normalizeText(valor);
  if (!t || t === "$") return t === "$";
  if (/\bmxn\b/.test(t)) return true;
  if (/pesos?\s+mexicanos?/.test(t)) return true;
  if (/moneda\s+nacional/.test(t)) return true;
  return /(^|[^a-z])m\.n\.?([^a-z]|$)/.test(t);
}

function canonMonedaMexico(valor) {
  const t = normalizeText(valor);
  if (!t) return "";
  if (tieneOtraMonedaExplicita({ moneda: valor, monto: "" })) return t;
  if (esAliasMxn(t)) return "mxn";
  return t;
}

function tieneSimboloDolar(lectura) {
  const moneda = lectura?.moneda == null ? "" : String(lectura.moneda);
  const monto = typeof lectura?.monto === "string" ? lectura.monto : "";
  return (
    moneda.includes("$") ||
    monto.includes("$") ||
    leerMontoTexto(lectura).includes("$")
  );
}

function parteEnteraValidaMexico(entero) {
  if (entero === "") return true;
  if (!entero.includes(",")) return /^\d+$/.test(entero);
  return /^\d{1,3}(,\d{3})+$/.test(entero);
}

/**
 * Montos de comprobantes mexicanos. La coma puede ser miles; el punto es decimal.
 * Tres cifras tras el punto no son miles. Formato ambiguo → 0.
 * Solo se usa cuando el país es México.
 */
function toNumberFormatoMexico(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : 0;
  const crudo = String(value ?? "").trim();
  if (!crudo) return 0;
  const soloNum = crudo.replace(/[^\d.,-]/g, "");
  const neg = /^-/.test(soloNum);
  const s = soloNum.replace(/-/g, "");
  if (!s || !/\d/.test(s)) return 0;
  if ((s.match(/\./g) || []).length > 1) return 0;

  let normalized;
  if (s.includes(".")) {
    const idx = s.indexOf(".");
    const entero = s.slice(0, idx);
    const decimal = s.slice(idx + 1);
    if (!decimal || decimal.includes(",") || !/^\d+$/.test(decimal)) return 0;
    if (!parteEnteraValidaMexico(entero)) return 0;
    normalized = `${(entero || "0").replace(/,/g, "")}.${decimal}`;
  } else if (s.includes(",")) {
    if (!/^\d{1,3}(,\d{3})+$/.test(s)) return 0;
    normalized = s.replace(/,/g, "");
  } else {
    normalized = s;
  }

  const n = Number(normalized);
  if (!Number.isFinite(n)) return 0;
  return neg ? -Math.abs(n) : n;
}

/**
 * México: MXN, M.N., peso mexicano, o `$` sin otra moneda, se leen como MXN.
 * El `$` cuenta como evidencia solo si está en la moneda, en el monto o en monto_texto.
 * El país no convierte una moneda vacía. USD, US$, BOB, Bs u otra moneda explícita no se convierten.
 * Devuelve null si la evidencia no alcanza (el llamador conserva el parseo anterior).
 */
function interpretarLecturaMexico(lectura) {
  if (!lectura || tieneOtraMonedaExplicita(lectura)) return null;
  const dolar = tieneSimboloDolar(lectura);
  const mxn = tieneMxnExplicito(lectura);
  if (!dolar && !mxn) return null;
  const monto = toNumberFormatoMexico(lectura.monto);
  return {
    monto: monto > 0 ? monto : 0,
    moneda: "mxn",
    monto_texto: leerMontoTexto(lectura),
    nombre: String(lectura.nombre || "").trim(),
    monedaInferida: dolar && !mxn,
  };
}

function lecturaLegacy(parsed) {
  return {
    monto: toNumber(parsed?.monto, 0),
    moneda: String(parsed?.moneda || "").trim().toLowerCase(),
    monto_texto: leerMontoTexto(parsed),
    nombre: String(parsed?.nombre || "").trim(),
  };
}

function prepararLecturaLector(parsed, pais) {
  if (esPaisMexico(pais)) {
    const interpretada = interpretarLecturaMexico(parsed);
    if (interpretada) return interpretada;
  }
  return lecturaLegacy(parsed);
}

function construirPromptLectorPago(pais) {
  if (!esPaisMexico(pais)) return PROMPT_LECTOR_PAGO_BASE;
  return PROMPT_LECTOR_PAGO_MEXICO;
}

const CAMPOS_DIAGNOSTICO_LECTOR = [
  "flujoId",
  "nodoId",
  "esMexico",
  "promptMexico",
  "montoTextoPresente",
  "tieneSimboloDolar",
  "tieneOtraMoneda",
  "montoNormalizado",
  "monedaNormalizada",
  "montoEsperado",
  "monedaEsperada",
  "nombreEsperadoPresente",
  "confianzaOk",
  "montoOk",
  "monedaOk",
  "nombreOk",
  "valido",
  "motivo",
];

function idDiagnostico(valor) {
  return String(valor ?? "")
    .replace(/[\r\n\t]/g, "")
    .trim()
    .slice(0, 80);
}

function codigoDiagnostico(valor) {
  return String(valor ?? "")
    .replace(/[\r\n\t]/g, " ")
    .trim()
    .toLowerCase()
    .slice(0, 32);
}

function evidenciaMonedaSegura(parsed) {
  return {
    montoTextoPresente: leerMontoTexto(parsed).length > 0,
    tieneSimboloDolar: Boolean(tieneSimboloDolar(parsed)),
    tieneOtraMoneda: Boolean(tieneOtraMonedaExplicita(parsed)),
  };
}

function motivoDiagnosticoLector({
  excepcion,
  confianzaOk,
  lectura,
  comparacion,
}) {
  if (excepcion) return "excepcion";
  if (!confianzaOk) {
    const monto = toNumber(lectura?.monto, 0);
    const moneda = String(lectura?.moneda || "").trim();
    if (monto <= 0) return "monto_no_positivo";
    if (!moneda || moneda === "null") return "moneda_ausente";
    return "confianza";
  }
  if (!comparacion?.montoOk) return "monto";
  if (!comparacion?.monedaOk) return "moneda";
  if (!comparacion?.nombreOk) return "nombre";
  return null;
}

function construirDiagnosticoLectorPago({
  estado,
  pais,
  lectura,
  evidencia,
  confianzaOk = false,
  comparacion = null,
  excepcion = false,
}) {
  const ev = evidencia ||
    lectura?.evidenciaDiagnostico || {
      montoTextoPresente: false,
      tieneSimboloDolar: false,
      tieneOtraMoneda: false,
    };
  const confianza = excepcion ? false : Boolean(confianzaOk);
  const montoOk = excepcion ? false : Boolean(comparacion?.montoOk);
  const monedaOk = excepcion ? false : Boolean(comparacion?.monedaOk);
  const nombreOk = excepcion ? false : Boolean(comparacion?.nombreOk);
  const evento = {
    flujoId: idDiagnostico(estado?.flujo_id),
    nodoId: idDiagnostico(estado?.nodo_id),
    esMexico: esPaisMexico(pais),
    promptMexico: esPaisMexico(pais),
    montoTextoPresente: Boolean(ev.montoTextoPresente),
    tieneSimboloDolar: Boolean(ev.tieneSimboloDolar),
    tieneOtraMoneda: Boolean(ev.tieneOtraMoneda),
    montoNormalizado: lectura ? toNumber(lectura.monto, 0) : null,
    monedaNormalizada: lectura ? codigoDiagnostico(lectura.moneda) : "",
    montoEsperado: toNumber(estado?.monto_esperado, 0),
    monedaEsperada: codigoDiagnostico(estado?.moneda_esperada),
    nombreEsperadoPresente: Boolean(String(estado?.nombre_esperado || "").trim()),
    confianzaOk: confianza,
    montoOk,
    monedaOk,
    nombreOk,
    valido: excepcion ? false : Boolean(confianza && comparacion?.valido),
    motivo: motivoDiagnosticoLector({
      excepcion,
      confianzaOk: confianza,
      lectura,
      comparacion,
    }),
  };
  const salida = {};
  for (const campo of CAMPOS_DIAGNOSTICO_LECTOR) salida[campo] = evento[campo];
  return salida;
}

function emitirDiagnosticoLectorPagoUnaVez(evento, marca) {
  if (!marca || marca.emitido) return false;
  marca.emitido = true;
  try {
    console.log("[LECTOR_PAGO_V1_DIAG]", JSON.stringify(evento));
  } catch (_) {}
  return true;
}

function normalizeText(value) {
  return String(value || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function tokenizeNombre(str) {
  return normalizeText(str)
    .replace(/\./g, " ")
    .split(" ")
    .map((t) => t.trim())
    .filter(Boolean);
}

function tokensNombreSignificativos(tokens) {
  return tokens.filter((t) => t.length >= 2);
}

function tokenNombreCoincide(tokenLeido, tokenEsperado) {
  if (!tokenLeido || !tokenEsperado) return false;
  if (tokenLeido === tokenEsperado) return true;
  if (tokenLeido.length >= 2 && tokenEsperado.startsWith(tokenLeido)) return true;
  if (tokenEsperado.length >= 2 && tokenLeido.startsWith(tokenEsperado)) return true;
  if (tokenLeido.length === 1 && tokenEsperado.startsWith(tokenLeido)) return true;
  if (tokenEsperado.length === 1 && tokenLeido.startsWith(tokenEsperado)) return true;
  return false;
}

function contarTokensEsperadosEnLectura(tokensEsperados, tokensLeidos) {
  const usados = new Set();
  let count = 0;
  for (const leido of tokensLeidos) {
    for (let i = 0; i < tokensEsperados.length; i++) {
      if (usados.has(i)) continue;
      if (tokenNombreCoincide(leido, tokensEsperados[i])) {
        usados.add(i);
        count++;
        break;
      }
    }
  }
  return count;
}

/** Coincidencia flexible: acentos, mayúsculas, iniciales y match parcial razonable. */
function compararNombreFlexible(esperado, lectura) {
  const esp = String(esperado || "").trim();
  if (!esp) return true;

  const lec = String(lectura || "").trim();
  if (!lec) return false;

  const espNorm = normalizeText(esp);
  const lecNorm = normalizeText(lec);
  if (lecNorm.includes(espNorm) || espNorm.includes(lecNorm)) return true;

  const espTokens = tokensNombreSignificativos(tokenizeNombre(esp));
  const lecTokens = tokenizeNombre(lec);
  if (!espTokens.length) return true;

  const coincidencias = contarTokensEsperadosEnLectura(espTokens, lecTokens);
  const minRequeridas = Math.max(2, Math.ceil(espTokens.length * 0.5));
  if (coincidencias >= minRequeridas) return true;

  const lecSig = tokensNombreSignificativos(lecTokens);
  if (lecSig.length >= 2) {
    const todasEnEsperado = lecSig.every((lt) =>
      espTokens.some((et) => tokenNombreCoincide(lt, et))
    );
    if (todasEnEsperado) return true;

    if (espTokens.length >= 2) {
      const firstEsp = espTokens[0];
      const lastEsp = espTokens[espTokens.length - 1];
      const firstLec = lecSig[0];
      const lastLec = lecSig[lecSig.length - 1];
      if (
        tokenNombreCoincide(firstLec, firstEsp) &&
        tokenNombreCoincide(lastLec, lastEsp)
      ) {
        return true;
      }
    }
  }

  return false;
}

function parseNodoConfig(nodo) {
  const data = nodo?.data || {};
  const html = String(nodo?.html || "");
  let parsedHtmlConfig = {};

  const match = html.match(
    /<textarea[^>]*class="lector-pago-data"[^>]*>([\s\S]*?)<\/textarea>/i
  );
  const matchAlt = html.match(
    /<textarea[^>]*class="lector_pago-data"[^>]*>([\s\S]*?)<\/textarea>/i
  );
  const rawConfig = match?.[1] || matchAlt?.[1] || "";

  if (rawConfig) {
    try {
      parsedHtmlConfig = JSON.parse(decodeHtmlEntities(rawConfig));
    } catch (e) {
      console.log("[LECTOR_PAGO] JSON inválido en nodo:", e.message);
    }
  }

  const montoEsperado = toNumber(
    data.monto_esperado ??
      data.montoEsperado ??
      parsedHtmlConfig.monto_esperado ??
      parsedHtmlConfig.montoEsperado,
    0
  );

  const monedaEsperada = String(
    data.moneda_esperada ??
      data.monedaEsperada ??
      parsedHtmlConfig.moneda_esperada ??
      parsedHtmlConfig.monedaEsperada ??
      "bs"
  )
    .trim()
    .toLowerCase();

  const nombreEsperado = String(
    data.nombre_esperado ??
      data.nombreEsperado ??
      parsedHtmlConfig.nombre_esperado ??
      parsedHtmlConfig.nombreEsperado ??
      ""
  ).trim();

  const tolerancia = toNumber(
    data.tolerancia ?? parsedHtmlConfig.tolerancia,
    0.01
  );

  const mensajePedirFoto = String(
    data.mensaje_pedir_foto ??
      data.mensajePedirFoto ??
      parsedHtmlConfig.mensaje_pedir_foto ??
      parsedHtmlConfig.mensajePedirFoto ??
      ""
  ).trim();

  const mensajeValido = String(
    data.mensaje_pago_valido ??
      data.mensajePagoValido ??
      parsedHtmlConfig.mensaje_pago_valido ??
      parsedHtmlConfig.mensajePagoValido ??
      "Pago valido. Gracias, estamos verificando internamente."
  ).trim();

  const mensajeInvalido = String(
    data.mensaje_pago_invalido ??
      data.mensajePagoInvalido ??
      parsedHtmlConfig.mensaje_pago_invalido ??
      parsedHtmlConfig.mensajePagoInvalido ??
      "Pago invalido. Verifica el comprobante e intentalo nuevamente."
  ).trim();

  const productoTexto = String(
    data.producto_texto ??
      data.productoTexto ??
      parsedHtmlConfig.producto_texto ??
      parsedHtmlConfig.productoTexto ??
      ""
  ).trim();

  const productoUrl = String(
    data.producto_url ??
      data.productoUrl ??
      parsedHtmlConfig.producto_url ??
      parsedHtmlConfig.productoUrl ??
      ""
  ).trim();

  const pais = leerPaisConfig(
    data.pais ??
      data.country ??
      data.pais_configurado ??
      parsedHtmlConfig.pais ??
      parsedHtmlConfig.country ??
      parsedHtmlConfig.pais_configurado
  );

  return {
    montoEsperado,
    monedaEsperada,
    nombreEsperado,
    tolerancia,
    mensajePedirFoto,
    mensajeValido,
    mensajeInvalido,
    productoTexto,
    productoUrl,
    pais,
  };
}

function logInsertError(err) {
  const detalle = err.response?.data || err.message;
  console.error("[LECTOR_PAGO_V1] insert error", detalle);
}

function buildPayloadEstadoLector({
  usuarioId,
  clienteNumero,
  conexionWhatsappId,
  flujoId,
  nodoId,
  cfg,
  extended,
}) {
  const conexion = normalizarConexionId(conexionWhatsappId);
  const base = {
    usuario_id: usuarioId,
    cliente_numero: clienteNumero,
    flujo_id: String(flujoId || ""),
    nodo_id: String(nodoId || ""),
    esperando_pago: true,
    estado_pago: "esperando",
    monto_esperado: cfg.montoEsperado,
    moneda_esperada: cfg.monedaEsperada,
    nombre_esperado: cfg.nombreEsperado || null,
    tolerancia: cfg.tolerancia,
    conexion_whatsapp_id: conexion,
  };

  if (!extended) return base;

  const extra = {};
  if (cfg.productoTexto) extra.producto_texto = cfg.productoTexto;
  if (cfg.productoUrl) extra.producto_url = cfg.productoUrl;
  if (cfg.mensajeInvalido) extra.mensaje_pago_invalido = cfg.mensajeInvalido;

  return { ...base, ...extra };
}

async function insertarEstadoLectorPago(payload) {
  const res = await axios.post(
    `${SUPABASE_URL}/rest/v1/lector_pagos_estado`,
    payload,
    {
      headers: supabaseHeaders({
        "Content-Type": "application/json",
        Prefer: "return=representation",
      }),
    }
  );
  return res.data?.[0] || null;
}

function tieneConfianzaSuficiente(lectura) {
  if (!lectura) return false;
  const monto = toNumber(lectura.monto, 0);
  const moneda = String(lectura.moneda || "").trim();
  if (monto <= 0 || !moneda || moneda === "null") return false;
  return true;
}

function armarMensajeEntregaProducto(estado) {
  const partes = [];
  const msgValido = String(estado.mensaje_pago_valido || "").trim();
  const productoTexto = String(estado.producto_texto || "").trim();
  const productoUrl = String(estado.producto_url || "").trim();

  if (msgValido) partes.push(msgValido);
  if (productoTexto) partes.push(productoTexto);
  if (productoUrl) partes.push(productoUrl);

  return partes.join("\n").trim();
}

async function enviarMensajesWhatsApp(numero, mensajes, usuarioId, conexionWhatsappId) {
  const lista = (Array.isArray(mensajes) ? mensajes : [mensajes])
    .map((m) => String(m || "").trim())
    .filter(Boolean);

  const conexion = normalizarConexionId(conexionWhatsappId);
  const opEnvio = { usuarioId };
  if (conexion) {
    opEnvio.conexionWhatsappId = conexion;
    opEnvio.strictConexionWhatsappId = true;
  }

  for (const texto of lista) {
    await enviarTextoWhatsApp(numero, texto, opEnvio);
  }

  return lista.length;
}

async function iniciarEsperaLectorPago({
  usuarioId,
  clienteNumero,
  conexionWhatsappId = null,
  flujoId,
  nodoId,
  nodo,
}) {
  const conexion = normalizarConexionId(conexionWhatsappId);

  console.log("[LECTOR_PAGO_V1] entrando nodo", {
    usuarioId,
    clienteNumero,
    conexion_whatsapp_id: conexion,
    flujoId,
    nodoId,
  });

  if (!SUPABASE_URL || !SUPABASE_KEY) {
    const err = new Error("Supabase no configurado");
    console.error("[LECTOR_PAGO_V1] insert error", err.message);
    throw err;
  }

  if (!usuarioId || !clienteNumero) {
    const err = new Error("Falta usuario_id o cliente_numero");
    console.error("[LECTOR_PAGO_V1] insert error", err.message);
    throw err;
  }

  const cfg = parseNodoConfig(nodo);
  console.log("[LECTOR_PAGO_V1] config recibida", {
    monto_esperado: cfg.montoEsperado,
    moneda_esperada: cfg.monedaEsperada,
    nombre_esperado: cfg.nombreEsperado,
    tolerancia: cfg.tolerancia,
    producto_texto: cfg.productoTexto ? "(si)" : "(no)",
    producto_url: cfg.productoUrl ? "(si)" : "(no)",
    mensaje_pedir_foto: cfg.mensajePedirFoto ? "(si)" : "(no)",
  });

  console.log("[LECTOR_PAGO_V1] creando estado");

  try {
    await axios.patch(
      `${SUPABASE_URL}/rest/v1/lector_pagos_estado?usuario_id=eq.${usuarioId}&cliente_numero=eq.${encodeURIComponent(
        clienteNumero
      )}${filtroConexionLector(conexion)}&esperando_pago=eq.true`,
      {
        esperando_pago: false,
        actualizado_en: new Date().toISOString(),
      },
      {
        headers: supabaseHeaders({
          "Content-Type": "application/json",
          Prefer: "return=minimal",
        }),
      }
    );
  } catch (err) {
    console.log(
      "[LECTOR_PAGO_V1] aviso: no se pudo cerrar estado anterior:",
      err.response?.data?.message || err.message
    );
  }

  const ctx = { usuarioId, clienteNumero, conexionWhatsappId: conexion, flujoId, nodoId, cfg };
  let estado = null;

  const payloadExtendido = buildPayloadEstadoLector({ ...ctx, extended: true });
  console.log("[LECTOR_PAGO_V1] insert payload", payloadExtendido);

  try {
    estado = await insertarEstadoLectorPago(payloadExtendido);
  } catch (errExt) {
    logInsertError(errExt);
    const payloadMinimo = buildPayloadEstadoLector({ ...ctx, extended: false });
    console.log("[LECTOR_PAGO_V1] insert payload (minimo)", payloadMinimo);
    try {
      estado = await insertarEstadoLectorPago(payloadMinimo);
    } catch (errMin) {
      logInsertError(errMin);
      throw errMin;
    }
  }

  if (!estado?.id) {
    const err = new Error("Insert sin fila devuelta");
    console.error("[LECTOR_PAGO_V1] insert error", err.message);
    throw err;
  }

  console.log("[LECTOR_PAGO_V1] insert ok", { id: estado.id });

  const estadoConConfig = {
    ...estado,
    mensaje_pago_valido: cfg.mensajeValido,
    mensaje_pago_invalido: cfg.mensajeInvalido,
    producto_texto: estado.producto_texto || cfg.productoTexto || null,
    producto_url: estado.producto_url || cfg.productoUrl || null,
  };

  const msgPedir = cfg.mensajePedirFoto;
  if (msgPedir) {
    console.log("[LECTOR_PAGO_V1] enviando mensaje pedir foto");
    await enviarMensajesWhatsApp(clienteNumero, msgPedir, usuarioId, conexion);
  } else {
    console.log("[LECTOR_PAGO_V1] sin mensaje_pedir_foto configurado");
  }

  return {
    ok: true,
    estado: estadoConConfig,
    config: cfg,
  };
}

async function obtenerEstadoPagoActivo({ usuarioId, clienteNumero, conexionWhatsappId }) {
  if (!SUPABASE_URL || !SUPABASE_KEY || !usuarioId || !clienteNumero) return null;

  const res = await axios.get(
    `${SUPABASE_URL}/rest/v1/lector_pagos_estado?usuario_id=eq.${usuarioId}&cliente_numero=eq.${encodeURIComponent(
      clienteNumero
    )}${filtroConexionLector(conexionWhatsappId)}&esperando_pago=eq.true&order=actualizado_en.desc&limit=1`,
    { headers: supabaseHeaders() }
  );

  return res.data?.[0] || null;
}

async function obtenerUltimoEstadoLector({ usuarioId, clienteNumero, conexionWhatsappId }) {
  if (!SUPABASE_URL || !SUPABASE_KEY || !usuarioId || !clienteNumero) return null;

  const res = await axios.get(
    `${SUPABASE_URL}/rest/v1/lector_pagos_estado?usuario_id=eq.${usuarioId}&cliente_numero=eq.${encodeURIComponent(
      clienteNumero
    )}${filtroConexionLector(conexionWhatsappId)}&order=actualizado_en.desc&limit=1`,
    { headers: supabaseHeaders() }
  );

  return res.data?.[0] || null;
}

/** Lectura puntual por id. No busca el último pago ni reconstruye el ciclo. */
async function obtenerEstadoLectorPagoPorId(estadoId) {
  const id = estadoId == null ? "" : String(estadoId).trim();
  if (!SUPABASE_URL || !SUPABASE_KEY || !id) return null;

  const res = await axios.get(
    `${SUPABASE_URL}/rest/v1/lector_pagos_estado?id=eq.${encodeURIComponent(
      id
    )}&select=id,usuario_id,conexion_whatsapp_id,flujo_id,nodo_id,estado_pago&limit=1`,
    { headers: supabaseHeaders() }
  );

  return res.data?.[0] || null;
}

function productoYaEntregado(estado) {
  if (!estado) return false;
  if (estado.producto_entregado_at) return true;
  return estado.estado_pago === "valido" && !!estado.pagado_en;
}

function extractJson(text) {
  const raw = String(text || "").trim();
  const direct = raw.match(/\{[\s\S]*\}/);
  if (!direct) return null;
  try {
    return JSON.parse(direct[0]);
  } catch (_) {
    return null;
  }
}

async function descargarImagenMeta(mediaId, token) {
  if (!mediaId || !token) return null;

  const info = await axios.get(`https://graph.facebook.com/v19.0/${mediaId}`, {
    timeout: TIMEOUT_DESCARGA_MEDIA_MS,
    headers: { Authorization: `Bearer ${token}` },
  });

  const mediaUrl = info.data?.url;
  const mimeType = info.data?.mime_type || "image/jpeg";
  if (!mediaUrl) return null;

  if (tamanoDeclaradoExcede(info.data?.file_size, LIMITE_IMAGEN_BYTES)) {
    const err = new Error("archivo demasiado grande");
    err.code = "LIMITE_TAMANO";
    throw err;
  }

  const data = await descargarBinarioLimitado(mediaUrl, {
    headers: { Authorization: `Bearer ${token}` },
    maxBytes: LIMITE_IMAGEN_BYTES,
    timeout: TIMEOUT_DESCARGA_MEDIA_MS,
  });

  const base64 = Buffer.isBuffer(data)
    ? data.toString("base64")
    : Buffer.from(data).toString("base64");
  return {
    mimeType,
    dataUrl: `data:${mimeType};base64,${base64}`,
  };
}

async function resolverFuenteImagenComprobante({
  imagePublicUrl,
  imageMetaId,
  metaToken,
  descargar = descargarImagenMeta,
}) {
  const urlPublica = String(imagePublicUrl || "").trim();
  if (urlPublica.startsWith("https://")) {
    return { imageDataUrl: null, imagePublicUrl: urlPublica };
  }
  const media = await descargar(imageMetaId, metaToken);
  return {
    imageDataUrl: media?.dataUrl || null,
    imagePublicUrl: urlPublica || null,
  };
}

async function analizarComprobanteConVision({
  imageDataUrl,
  imagePublicUrl,
  pais = null,
}) {
  if (!OPENAI_API_KEY) throw new Error("OPENAI_API_KEY no configurada");
  if (!imageDataUrl && !imagePublicUrl) throw new Error("Imagen no disponible");

  const imageUrl = imageDataUrl || imagePublicUrl;
  const prompt = construirPromptLectorPago(pais);

  const res = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${OPENAI_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: OPENAI_VISION_MODEL,
      temperature: 0,
      max_tokens: 220,
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: prompt },
            { type: "image_url", image_url: { url: imageUrl } },
          ],
        },
      ],
    }),
  });

  const data = await res.json();
  if (!res.ok) {
    throw new Error(data?.error?.message || `OpenAI HTTP ${res.status}`);
  }

  const content = data?.choices?.[0]?.message?.content || "";
  const parsed = extractJson(content);
  if (!parsed) throw new Error("No se pudo extraer JSON del comprobante");

  const evidenciaDiagnostico = evidenciaMonedaSegura(parsed);
  const lectura = prepararLecturaLector(parsed, pais);
  lectura.evidenciaDiagnostico = evidenciaDiagnostico;
  if (lectura.monedaInferida) {
    console.log("[LECTOR_PAGO_V1] simbolo $ interpretado como MXN", {
      monto: lectura.monto,
    });
  }
  return lectura;
}

function leerDatosFlujo(flujo) {
  let datos = flujo?.data ?? flujo?.datos ?? null;
  if (typeof datos === "string") {
    try {
      datos = JSON.parse(datos);
    } catch (err) {
      return null;
    }
  }
  if (!datos || typeof datos !== "object") return null;
  return datos;
}

async function obtenerPaisConfiguradoLector(estado) {
  const directo = leerPaisConfig(
    estado?.pais ?? estado?.country ?? estado?.pais_configurado
  );
  if (directo) return directo;

  const flujoId = String(estado?.flujo_id || "").trim();
  if (!flujoId || esFlujoIdRemarketing(flujoId)) return null;
  if (!SUPABASE_URL || !SUPABASE_KEY || !estado?.usuario_id) return null;

  try {
    const res = await axios.get(
      `${SUPABASE_URL}/rest/v1/flujos_builder?id=eq.${encodeURIComponent(
        flujoId
      )}&usuario_id=eq.${encodeURIComponent(estado.usuario_id)}&select=data&limit=1`,
      { headers: supabaseHeaders() }
    );
    const datos = leerDatosFlujo(res.data?.[0]);
    if (!datos) return null;

    const nodos = Array.isArray(datos.nodos) ? datos.nodos : [];
    const nodo = nodos.find(
      (n) => String(n?.id || "") === String(estado?.nodo_id || "")
    );
    if (nodo) {
      const cfg = parseNodoConfig(nodo);
      if (cfg.pais) return cfg.pais;
    }

    return leerPaisConfig(datos.macbot_meta?.country);
  } catch (err) {
    console.log(
      "[LECTOR_PAGO_V1] pais configurado no disponible:",
      err.response?.data?.message || err.message
    );
    return null;
  }
}

function monedasIguales(esperada, leida, pais) {
  if (esPaisMexico(pais)) {
    return canonMonedaMexico(esperada) === canonMonedaMexico(leida);
  }
  return normalizeText(esperada) === normalizeText(leida);
}

function compararPago(estado, lectura, pais) {
  const esperadoMonto = toNumber(estado.monto_esperado, 0);
  const tolerancia = toNumber(estado.tolerancia, 0.01);
  const esperadoMoneda = String(estado.moneda_esperada || "").trim().toLowerCase();
  const esperadoNombre = String(estado.nombre_esperado || "").trim();

  const montoOk = Math.abs(toNumber(lectura.monto, 0) - esperadoMonto) <= tolerancia;
  const monedaOk = esperadoMoneda
    ? monedasIguales(esperadoMoneda, lectura.moneda, pais)
    : true;

  const nombreOk = esperadoNombre
    ? compararNombreFlexible(esperadoNombre, lectura.nombre)
    : true;

  return {
    montoOk,
    monedaOk,
    nombreOk,
    valido: montoOk && monedaOk && nombreOk,
  };
}

async function procesarImagenLectorPago({
  usuarioId,
  clienteNumero,
  conexionWhatsappId = null,
  imageMetaId,
  metaToken,
  imagePublicUrl,
}) {
  if (!usuarioId || !clienteNumero) return { handled: false };

  const conexion = normalizarConexionId(conexionWhatsappId);

  let estado = await obtenerEstadoPagoActivo({
    usuarioId,
    clienteNumero,
    conexionWhatsappId: conexion,
  });

  if (!estado) {
    const ultimo = await obtenerUltimoEstadoLector({
      usuarioId,
      clienteNumero,
      conexionWhatsappId: conexion,
    });
    if (productoYaEntregado(ultimo)) {
      console.log("[LECTOR_PAGO_V1] producto ya entregado, ignorando duplicado");
      return {
        handled: true,
        valido: true,
        duplicado: true,
        enviadoPorServicio: true,
      };
    }
    return { handled: false };
  }

  if (productoYaEntregado(estado)) {
    console.log("[LECTOR_PAGO_V1] producto ya entregado, ignorando duplicado");
    return {
      handled: true,
      valido: true,
      duplicado: true,
      enviadoPorServicio: true,
    };
  }

  const ahora = new Date().toISOString();
  const msgInvalidoDefault =
    String(estado.mensaje_pago_invalido || "").trim() ||
    "Pago invalido. Monto, moneda o nombre no coinciden.";
  const marcaDiagnostico = { emitido: false };
  let paisDiagnostico = null;
  let lecturaDiagnostico = null;

  try {
    const fuente = await resolverFuenteImagenComprobante({
      imagePublicUrl,
      imageMetaId,
      metaToken,
    });
    paisDiagnostico = await obtenerPaisConfiguradoLector(estado);
    lecturaDiagnostico = await analizarComprobanteConVision({
      imageDataUrl: fuente.imageDataUrl,
      imagePublicUrl: fuente.imagePublicUrl,
      pais: paisDiagnostico,
    });

    const confianzaOk = tieneConfianzaSuficiente(lecturaDiagnostico);
    const comparacion = compararPago(estado, lecturaDiagnostico, paisDiagnostico);
    const pagoValido = confianzaOk && comparacion.valido;
    emitirDiagnosticoLectorPagoUnaVez(
      construirDiagnosticoLectorPago({
        estado,
        pais: paisDiagnostico,
        lectura: lecturaDiagnostico,
        confianzaOk,
        comparacion,
      }),
      marcaDiagnostico
    );
    const lectura = lecturaDiagnostico;

    if (!pagoValido) {
      await axios.patch(
        `${SUPABASE_URL}/rest/v1/lector_pagos_estado?id=eq.${estado.id}&esperando_pago=eq.true`,
        {
          estado_pago: "invalido",
          actualizado_en: ahora,
        },
        {
          headers: supabaseHeaders({
            "Content-Type": "application/json",
            Prefer: "return=minimal",
          }),
        }
      );

      await enviarMensajesWhatsApp(
        clienteNumero,
        msgInvalidoDefault,
        usuarioId,
        conexion || estado.conexion_whatsapp_id
      );
      console.log("[LECTOR_PAGO_V1] pago invalido, permanece esperando");

      return {
        handled: true,
        valido: false,
        continuarFlujo: false,
        conexionWhatsappId: conexion || estado.conexion_whatsapp_id || null,
        lectura,
        comparacion,
        confianzaOk,
        mensaje: msgInvalidoDefault,
        enviadoPorServicio: true,
      };
    }

    const esRemarketing = esFlujoIdRemarketing(estado.flujo_id);
    if (esRemarketing) {
      console.log("[LECTOR_PAGO_V1] pago valido en contexto remarketing", {
        origen: "remarketing",
        rm24h_id: parseRm24hIdDesdeFlujoRemarketing(estado.flujo_id),
        rm_node_id: estado.nodo_id || null,
      });
    } else {
      console.log("[LECTOR_PAGO_V1] pago valido, entrega producto");
    }

    const patchValido = await axios.patch(
      `${SUPABASE_URL}/rest/v1/lector_pagos_estado?id=eq.${estado.id}&esperando_pago=eq.true`,
      {
        esperando_pago: false,
        estado_pago: "valido",
        pagado_en: ahora,
        actualizado_en: ahora,
      },
      {
        headers: supabaseHeaders({
          "Content-Type": "application/json",
          Prefer: "return=representation",
        }),
      }
    );

    if (!patchValido.data?.length) {
      console.log("[LECTOR_PAGO_V1] producto ya entregado, ignorando duplicado");
      return {
        handled: true,
        valido: true,
        duplicado: true,
        enviadoPorServicio: true,
      };
    }

    estado = patchValido.data[0] || estado;

    const mensajeEntrega = armarMensajeEntregaProducto(estado);
    if (mensajeEntrega) {
      console.log("[LECTOR_PAGO_V1] enviando producto");
      await enviarMensajesWhatsApp(
        clienteNumero,
        mensajeEntrega,
        usuarioId,
        conexion || estado.conexion_whatsapp_id
      );
      console.log("[LECTOR_PAGO_V1] producto enviado");

      await axios.patch(
        `${SUPABASE_URL}/rest/v1/lector_pagos_estado?id=eq.${estado.id}`,
        {
          producto_entregado_at: ahora,
          actualizado_en: ahora,
        },
        {
          headers: supabaseHeaders({
            "Content-Type": "application/json",
            Prefer: "return=minimal",
          }),
        }
      );
    } else {
      const msgValido =
        String(estado.mensaje_pago_valido || "").trim() ||
        "Pago valido. Comprobante recibido correctamente.";
      await enviarMensajesWhatsApp(
        clienteNumero,
        msgValido,
        usuarioId,
        conexion || estado.conexion_whatsapp_id
      );
    }

    return {
      handled: true,
      valido: true,
      continuarFlujo: !esRemarketing,
      continuarFlujoRm: esRemarketing,
      origen: esRemarketing ? "remarketing" : "flujo",
      rm24h_id: esRemarketing
        ? parseRm24hIdDesdeFlujoRemarketing(estado.flujo_id)
        : null,
      rm_node_id: esRemarketing ? estado.nodo_id || null : null,
      flujoId: estado.flujo_id || null,
      nodoId: estado.nodo_id || null,
      estadoId: estado.id || null,
      conexionWhatsappId:
        conexion || normalizarConexionId(estado.conexion_whatsapp_id) || null,
      lectura,
      comparacion,
      mensaje: mensajeEntrega,
      enviadoPorServicio: true,
    };
  } catch (_error) {
    emitirDiagnosticoLectorPagoUnaVez(
      construirDiagnosticoLectorPago({
        estado,
        pais: paisDiagnostico,
        lectura: lecturaDiagnostico,
        excepcion: true,
      }),
      marcaDiagnostico
    );
    console.log("[LECTOR_PAGO] error validando comprobante");

    try {
      await axios.patch(
        `${SUPABASE_URL}/rest/v1/lector_pagos_estado?id=eq.${estado.id}&esperando_pago=eq.true`,
        {
          estado_pago: "invalido",
          actualizado_en: ahora,
        },
        {
          headers: supabaseHeaders({
            "Content-Type": "application/json",
            Prefer: "return=minimal",
          }),
        }
      );
    } catch (_patchErr) {
      console.log("[LECTOR_PAGO_V1] aviso patch error");
    }

    const msgError =
      String(estado.mensaje_pago_invalido || "").trim() ||
      "Pago invalido. No se pudo validar el comprobante.";
    await enviarMensajesWhatsApp(
      clienteNumero,
      msgError,
      usuarioId,
      conexion || estado.conexion_whatsapp_id
    );
    console.log("[LECTOR_PAGO_V1] pago invalido, permanece esperando");

    return {
      handled: true,
      valido: false,
      continuarFlujo: false,
      conexionWhatsappId: conexion || estado.conexion_whatsapp_id || null,
      mensaje: msgError,
      enviadoPorServicio: true,
    };
  }
}

async function cancelarEsperaLectorPagoPorResetbot({
  usuarioId,
  clienteNumero,
  conexionWhatsappId,
}) {
  const conexion = normalizarConexionId(conexionWhatsappId);

  if (!conexion) {
    console.log(
      "[LECTOR_PAGO_MULTI] resetbot omitido sin conexionWhatsappId",
      { cliente_numero: clienteNumero, usuario_id: usuarioId }
    );
    return { ok: false, filasCanceladas: 0 };
  }

  if (!SUPABASE_URL || !SUPABASE_KEY || !usuarioId || !clienteNumero) {
    return { ok: false, filasCanceladas: 0 };
  }

  const ahora = new Date().toISOString();
  const url =
    `${SUPABASE_URL}/rest/v1/lector_pagos_estado?usuario_id=eq.${encodeURIComponent(
      usuarioId
    )}&cliente_numero=eq.${encodeURIComponent(
      clienteNumero
    )}${filtroConexionLector(conexion)}&esperando_pago=eq.true`;

  const patchBody = {
    esperando_pago: false,
    estado_pago: "cancelado_resetbot",
    actualizado_en: ahora,
  };

  try {
    const res = await axios.patch(url, patchBody, {
      headers: supabaseHeaders({
        "Content-Type": "application/json",
        Prefer: "return=representation",
      }),
    });
    const filasCanceladas = Array.isArray(res.data) ? res.data.length : 0;
    console.log("[LECTOR_PAGO_RESETBOT]", {
      cliente_numero: clienteNumero,
      conexion_whatsapp_id: conexion,
      filas_canceladas: filasCanceladas,
    });
    return { ok: true, filasCanceladas };
  } catch (err) {
    if (err.response?.status === 400 || err.response?.status === 422) {
      try {
        const res = await axios.patch(
          url,
          { esperando_pago: false, actualizado_en: ahora },
          {
            headers: supabaseHeaders({
              "Content-Type": "application/json",
              Prefer: "return=representation",
            }),
          }
        );
        const filasCanceladas = Array.isArray(res.data) ? res.data.length : 0;
        console.log("[LECTOR_PAGO_RESETBOT]", {
          cliente_numero: clienteNumero,
          conexion_whatsapp_id: conexion,
          filas_canceladas: filasCanceladas,
        });
        return { ok: true, filasCanceladas };
      } catch (errMin) {
        console.log(
          "[LECTOR_PAGO_RESETBOT] error:",
          errMin.response?.data || errMin.message
        );
        return { ok: false, filasCanceladas: 0 };
      }
    }
    console.log(
      "[LECTOR_PAGO_RESETBOT] error:",
      err.response?.data || err.message
    );
    return { ok: false, filasCanceladas: 0 };
  }
}

/**
 * Cierra solo la espera de comprobante cuando la flow_session expiró.
 * No es RESETBOT: no usa estado_pago cancelado_resetbot y no cancela
 * remarketing, seguimientos ni historial.
 * Alcance: usuario_id + conexion_whatsapp_id + cliente_numero.
 */
async function cancelarEsperaLectorPagoPorExpiracion({
  usuarioId,
  clienteNumero,
  conexionWhatsappId,
}) {
  const conexion = normalizarConexionId(conexionWhatsappId);

  if (!conexion) {
    console.log("[LECTOR_PAGO_EXPIRACION] omitido sin conexionWhatsappId", {
      cliente_numero: clienteNumero,
      usuario_id: usuarioId,
    });
    return { ok: false, filasCerradas: 0 };
  }

  if (!SUPABASE_URL || !SUPABASE_KEY || !usuarioId || !clienteNumero) {
    return { ok: false, filasCerradas: 0 };
  }

  const ahora = new Date().toISOString();
  const url =
    `${SUPABASE_URL}/rest/v1/lector_pagos_estado?usuario_id=eq.${encodeURIComponent(
      usuarioId
    )}&cliente_numero=eq.${encodeURIComponent(
      clienteNumero
    )}${filtroConexionLector(conexion)}&esperando_pago=eq.true`;

  const patchBody = {
    esperando_pago: false,
    estado_pago: "expirado_sesion",
    actualizado_en: ahora,
  };

  try {
    const res = await axios.patch(url, patchBody, {
      headers: supabaseHeaders({
        "Content-Type": "application/json",
        Prefer: "return=representation",
      }),
    });
    const filasCerradas = Array.isArray(res.data) ? res.data.length : 0;
    console.log("[LECTOR_PAGO_EXPIRACION]", {
      cliente_numero: clienteNumero,
      conexion_whatsapp_id: conexion,
      usuario_id: usuarioId,
      filas_cerradas: filasCerradas,
    });
    return { ok: true, filasCerradas };
  } catch (err) {
    if (err.response?.status === 400 || err.response?.status === 422) {
      try {
        const res = await axios.patch(
          url,
          { esperando_pago: false, actualizado_en: ahora },
          {
            headers: supabaseHeaders({
              "Content-Type": "application/json",
              Prefer: "return=representation",
            }),
          }
        );
        const filasCerradas = Array.isArray(res.data) ? res.data.length : 0;
        console.log("[LECTOR_PAGO_EXPIRACION]", {
          cliente_numero: clienteNumero,
          conexion_whatsapp_id: conexion,
          usuario_id: usuarioId,
          filas_cerradas: filasCerradas,
          estado_propio: false,
        });
        return { ok: true, filasCerradas };
      } catch (errMin) {
        console.log(
          "[LECTOR_PAGO_EXPIRACION] error:",
          errMin.response?.data || errMin.message
        );
        return { ok: false, filasCerradas: 0 };
      }
    }
    console.log(
      "[LECTOR_PAGO_EXPIRACION] error:",
      err.response?.data || err.message
    );
    return { ok: false, filasCerradas: 0 };
  }
}

module.exports = {
  iniciarEsperaLectorPago,
  procesarImagenLectorPago,
  obtenerEstadoLectorPagoPorId,
  cancelarEsperaLectorPagoPorResetbot,
  cancelarEsperaLectorPagoPorExpiracion,
  resolverFuenteImagenComprobante,
  prepararLecturaLector,
  compararPago,
  esPaisMexico,
  construirPromptLectorPago,
  PROMPT_LECTOR_PAGO_BASE,
  evidenciaMonedaSegura,
  construirDiagnosticoLectorPago,
  emitirDiagnosticoLectorPagoUnaVez,
};
