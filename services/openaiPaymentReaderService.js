/**
 * MacBot — Validación de comprobantes para rutas payment_reader del nodo OpenAI.
 * Independiente del nodo lector_pago y lectorPagoService.
 */

const OPENAI_API_KEY = process.env.OPENAI_API_KEY;
const OPENAI_VISION_MODEL = process.env.OPENAI_VISION_MODEL || "gpt-4o-mini";
const TOLERANCIA_MONTO_DEFAULT = 0.01;

const MONEDA_ALIASES = {
  bs: ["bs", "bob", "boliviano", "bolivianos", "bol", "bs."],
  usd: ["usd", "dolar", "dolares", "dólar", "dólares", "us$", "u$s"],
  eur: ["eur", "euro", "euros"],
  ars: ["ars", "peso argentino", "pesos argentinos", "arg"],
};

/** Marcador interno: símbolo "$" ambiguo (ARS vs USD). */
const MONEDA_SIMBOLO_DOLAR = "$";

/**
 * Normaliza montos LATAM/US sin tratar siempre "." como decimal.
 * "1.490" → 1490 | "1490,50" → 1490.50 | "1490.00" → 1490
 */
function toNumber(value, fallback = 0) {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : fallback;
  }

  let s = String(value ?? "").trim();
  if (!s) return fallback;

  const neg = /^-/.test(s.replace(/[^\d.,-]/g, ""));
  s = s.replace(/[^\d.,]/g, "");
  if (!s) return fallback;

  let normalized;
  const hasDot = s.includes(".");
  const hasComma = s.includes(",");

  if (hasDot && hasComma) {
    const lastDot = s.lastIndexOf(".");
    const lastComma = s.lastIndexOf(",");
    if (lastComma > lastDot) {
      // LATAM: 1.490,50
      normalized = s.replace(/\./g, "").replace(",", ".");
    } else {
      // US: 1,490.50
      normalized = s.replace(/,/g, "");
    }
  } else if (hasComma) {
    if (/^\d{1,3}(,\d{3})+$/.test(s)) {
      // miles US: 1,490
      normalized = s.replace(/,/g, "");
    } else if (/^\d+,\d{1,2}$/.test(s)) {
      // decimal LATAM: 1490,50
      normalized = s.replace(",", ".");
    } else {
      normalized = s.replace(/,/g, "");
    }
  } else if (hasDot) {
    if (/^\d{1,3}(\.\d{3})+$/.test(s)) {
      // miles LATAM: 1.490
      normalized = s.replace(/\./g, "");
    } else if (/^\d+\.\d{1,2}$/.test(s)) {
      // decimal: 1490.50 / 1490.00
      normalized = s;
    } else if (/^\d{1,3}(\.\d{3})+\.\d{1,2}$/.test(s)) {
      const lastDot = s.lastIndexOf(".");
      normalized = s.slice(0, lastDot).replace(/\./g, "") + "." + s.slice(lastDot + 1);
    } else {
      normalized = s;
    }
  } else {
    normalized = s;
  }

  const n = Number(normalized);
  if (!Number.isFinite(n)) return fallback;
  return neg ? -Math.abs(n) : n;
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

function normalizarMonedaCanon(moneda) {
  const normalized = normalizeText(moneda);
  if (!normalized) return "";

  const sinPuntos = normalized.replace(/\./g, "");
  // "$" solo es ambiguo (ARS/USD); no mapear a una moneda concreta.
  if (sinPuntos === MONEDA_SIMBOLO_DOLAR) {
    return MONEDA_SIMBOLO_DOLAR;
  }

  const raw = sinPuntos.replace(/\$/g, "").trim();
  if (!raw) return MONEDA_SIMBOLO_DOLAR;

  for (const [canon, aliases] of Object.entries(MONEDA_ALIASES)) {
    if (aliases.some((alias) => raw === alias || raw.includes(alias))) {
      return canon;
    }
  }

  return raw;
}

/**
 * País del flujo (macbot_meta.country). Solo México activa la lectura de "$" como MXN.
 * mode "all", otro país o país ausente no activan la regla.
 */
function esPaisMexico(pais) {
  if (!pais || typeof pais !== "object" || Array.isArray(pais)) return false;
  if (normalizeText(pais.mode || "") === "all") return false;
  const code = String(pais.code || "")
    .trim()
    .toUpperCase();
  if (code === "MX") return true;
  return normalizeText(pais.name || "") === "mexico";
}

function contieneMonedaExplicitaNoMexicana(moneda) {
  const t = normalizeText(moneda);
  if (!t) return false;
  if (/u\s*\$\s*s|u\s*s\s*\$/.test(t)) return true;
  return /\b(usd|eur|euro|euros|ars|bob|bs|bolivianos?|dolares?|dolar)\b/.test(t)
    || /pesos?\s+argentinos?/.test(t);
}

function esAliasPesoMexicano(moneda) {
  const t = normalizeText(moneda);
  if (!t || contieneMonedaExplicitaNoMexicana(t)) return false;
  const compacto = t.replace(/\./g, "").replace(/\s+/g, "");
  if (compacto === MONEDA_SIMBOLO_DOLAR || compacto === "mn" || compacto === "mxn") {
    return true;
  }
  return /^pesos?\s+mexicanos?$/.test(t) || /^moneda\s+nacional$/.test(t);
}

/** Solo se usa cuando el país del flujo es México. */
function canonMonedaMexico(moneda) {
  if (contieneMonedaExplicitaNoMexicana(moneda)) return normalizarMonedaCanon(moneda);
  if (esAliasPesoMexicano(moneda)) return "mxn";
  return normalizarMonedaCanon(moneda);
}

function compararMonedaFlexible(esperada, leida, pais = null) {
  const esp = String(esperada || "").trim();
  if (!esp) return true;

  const lec = String(leida || "").trim();
  if (!lec) return false;

  if (esPaisMexico(pais)) {
    const espCanon = canonMonedaMexico(esp);
    const lecCanon = canonMonedaMexico(lec);
    if (espCanon && lecCanon && espCanon === lecCanon) return true;
    return normalizeText(esp) === normalizeText(lec);
  }

  const espCanon = normalizarMonedaCanon(esp);
  const lecCanon = normalizarMonedaCanon(lec);
  if (espCanon && lecCanon && espCanon === lecCanon) return true;

  // "$" ambiguo: solo válido si la ruta espera ARS o USD.
  if (
    lecCanon === MONEDA_SIMBOLO_DOLAR &&
    (espCanon === "ars" || espCanon === "usd")
  ) {
    return true;
  }

  return normalizeText(esp) === normalizeText(lec);
}

function normalizarModoMonto(raw) {
  return String(raw || "").trim() === "cualquiera" ? "cualquiera" : "exacto";
}

function normalizarPaymentEsperado(payment = {}) {
  const p = payment && typeof payment === "object" ? payment : {};
  return {
    montoEsperado: toNumber(p.montoEsperado ?? p.monto_esperado, 0),
    monedaEsperada: String(p.monedaEsperada ?? p.moneda_esperada ?? "").trim(),
    nombreEsperado: String(p.nombreEsperado ?? p.nombre_esperado ?? "").trim(),
    modoMonto: normalizarModoMonto(p.modoMonto ?? p.modo_monto),
    tolerancia:
      parseFloat(p.tolerancia) >= 0
        ? parseFloat(p.tolerancia)
        : TOLERANCIA_MONTO_DEFAULT,
  };
}

function formatearLecturaSalida(lectura) {
  if (!lectura) return null;
  return {
    monto: toNumber(lectura.monto, 0),
    moneda: String(lectura.moneda || "").trim(),
    nombre: String(lectura.nombre || "").trim(),
  };
}

/**
 * Resumen seguro para logs: no incluye el nombre completo (PII).
 * Sirve para correlacionar presencia/longitud/tokens con nombreOk.
 */
function resumenNombreParaLog(value) {
  const raw = String(value || "").trim();
  if (!raw) {
    return { presente: false, len: 0, tokens: 0 };
  }
  return {
    presente: true,
    len: raw.length,
    tokens: tokenizeNombre(raw).length,
  };
}

function formatearLecturaParaLog(lectura) {
  if (!lectura) return null;
  const out = formatearLecturaSalida(lectura);
  return {
    monto: out.monto,
    moneda: out.moneda,
    nombre: resumenNombreParaLog(out.nombre),
  };
}

function formatearPaymentEsperadoParaLog(esperado) {
  const e = esperado && typeof esperado === "object" ? esperado : {};
  return {
    montoEsperado: toNumber(e.montoEsperado, 0),
    monedaEsperada: String(e.monedaEsperada || "").trim(),
    modoMonto: normalizarModoMonto(e.modoMonto),
    nombreEsperado: resumenNombreParaLog(e.nombreEsperado),
  };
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

function esPdfComprobante({ mimeType, filename, imageUrl } = {}) {
  const mt = normalizeText(mimeType);
  if (mt === "application/pdf" || mt.includes("pdf")) return true;
  const fn = String(filename || "").toLowerCase();
  if (fn.endsWith(".pdf")) return true;
  const url = String(imageUrl || "").toLowerCase();
  return /\.pdf(\?|$)/.test(url) || url.includes("-doc.pdf");
}

function esImagenComprobante({ mimeType, filename } = {}) {
  const mt = normalizeText(mimeType);
  if (mt.startsWith("image/")) return true;
  const fn = String(filename || "").toLowerCase();
  return /\.(jpe?g|png|webp|gif|bmp|heic|heif)$/.test(fn);
}

function esDocumentoNoLegible({ mimeType, filename } = {}) {
  const mt = normalizeText(mimeType);
  const fn = String(filename || "").toLowerCase();
  if (esImagenComprobante({ mimeType, filename })) return false;
  if (esPdfComprobante({ mimeType, filename })) return false;
  if (!mt && !fn) return false;
  if (mt && !mt.startsWith("image/")) return true;
  if (/\.(doc|docx|xls|xlsx|zip|rar|txt|csv|mp4|mp3)$/.test(fn)) return true;
  return false;
}

/**
 * Nombres esperados únicos (orden de primera aparición) desde rutas payment_reader.
 * No elige una ruta: solo reúne referencias para el OCR.
 */
function recolectarNombresReferenciaPayment(rutasPaymentReader) {
  const vistos = new Set();
  const out = [];
  for (const route of rutasPaymentReader || []) {
    const p = route && typeof route.payment === "object" ? route.payment : {};
    const nombre = String(p.nombreEsperado ?? p.nombre_esperado ?? "").trim();
    if (!nombre) continue;
    const key = normalizeText(nombre);
    if (!key || vistos.has(key)) continue;
    vistos.add(key);
    out.push(nombre);
  }
  return out;
}

function normalizarListaNombresReferencia(raw) {
  if (raw == null) return [];
  const list = Array.isArray(raw) ? raw : [raw];
  const vistos = new Set();
  const out = [];
  for (const item of list) {
    const nombre = String(item || "").trim();
    if (!nombre) continue;
    const key = normalizeText(nombre);
    if (!key || vistos.has(key)) continue;
    vistos.add(key);
    out.push(nombre);
  }
  return out;
}

const PROMPT_COMPROBANTE_VISION_BASE = [
  "Extrae SOLO este JSON del comprobante de pago.",
  "Sin markdown y sin explicaciones.",
  'Formato exacto: {"monto":29,"moneda":"BOB","nombre":"Marco Antonio Arias Perez"}',
  "Si falta un dato devuelve null en ese campo.",
  "",
  "MONTO:",
  "- Devuelve el monto como número SIN separadores de miles.",
  '- Ejemplo visual \"$ 1.490\" (Argentina / Mercado Pago) → monto 1490, NO 1.49 ni 1.490.',
  '- Ejemplo visual \"1.490,50\" → monto 1490.5',
  '- Ejemplo visual \"1490.00\" → monto 1490',
  "- Respeta si el punto/coma son miles o decimales según el formato local del comprobante.",
  "",
  "MONEDA (preferí código ISO):",
  '- Pesos argentinos / Mercado Pago Argentina / \"$\" en contexto AR → \"ARS\".',
  '- Bolivianos / Bs / BOB → \"BOB\".',
  '- Dólares estadounidenses → \"USD\".',
  '- Euros → \"EUR\".',
  '- NO asumas que el símbolo \"$\" es siempre USD; en Argentina suele ser ARS.',
  '- Si solo ves \"$\" y no puedes confirmar el país/moneda, puedes devolver \"$\".',
  "",
  'El campo "nombre" es el DESTINATARIO / BENEFICIARIO / RECEPTOR del dinero:',
  "la persona o entidad que RECIBE el pago (NO quien envía).",
  "",
  "Prioriza etiquetas equivalentes en cualquier banco o formato, por ejemplo:",
  '- "Cuenta destino", "Beneficiario", "Destinatario", "Receptor", "A nombre de",',
  '"Titular destino", "Cuenta del beneficiario", "Recibido por", "Depositado a",',
  '"Transferiste a", "Para", "Enviaste a", "Le transferiste a",',
  "o cualquier texto que indique quién recibe el dinero.",
  "Si hay varias etiquetas de receptor, usa la más clara; si hay varios nombres,",
  "elige siempre el de quien RECIBE el pago.",
  "",
  "NO uses nombres de quien ENVÍA o paga, aunque aparezcan primero o más grandes. Ignora:",
  '"Cuenta origen", "Ordenante", "Pagador", "Remitente", "De:", "Enviado por",',
  '"Titular origen", "Recibiste de", "Te envió", "Desde", o equivalentes.',
  "",
  "Ejemplo Bolivia: Cuenta origen: Ticona Condori Eliana / Cuenta destino: Ibanca Chambi Balboa",
  '→ {"monto":7,"moneda":"BOB","nombre":"Ibanca Chambi Balboa"}',
  "",
  'Ejemplo Argentina Mercado Pago: monto "$ 1.490" y texto "Transferiste a Alex Moises Arias Perez"',
  '→ {"monto":1490,"moneda":"ARS","nombre":"Alex Moises Arias Perez"}',
  "",
  "Ejemplo solo monto/moneda visibles sin destinatario legible:",
  '→ {"monto":1490,"moneda":"ARS","nombre":null}',
  "",
  "Si el destinatario/beneficiario es claramente visible, NO devuelvas nombre: null.",
  "Transcribe el nombre del destinatario tal como aparece (sin inventar ni completar).",
  "nombre: null solo si no es posible identificar ningún destinatario o beneficiario.",
].join("\n");

const PROMPT_COMPROBANTE_VISION_MEXICO = [
  "",
  "MONEDA EN MÉXICO:",
  "- El país configurado en el flujo tiene prioridad sobre las reglas generales de interpretación de monedas.",
  '- Si el país del flujo es México y el comprobante muestra "$" sin otra moneda explícita, devuelve "MXN".',
  '- No interpretes ese símbolo "$" como "ARS" por las instrucciones generales del prompt.',
  '- Si aparece M.N., Moneda nacional, Peso mexicano o Pesos mexicanos, devuelve "MXN".',
  '- Si aparece US$, USD, BOB, Bs, ARS, EUR u otra moneda explícita, conserva esa moneda. No la conviertas a MXN.',
  "- No inventes una moneda cuando la evidencia del comprobante no permita identificarla.",
  "- No confundas dólares estadounidenses con pesos mexicanos.",
].join("\n");

/**
 * Prompt Vision. Sin referencias → prompt base (monto/moneda sin cambios de reglas).
 * Con referencias → bloque adicional de búsqueda; no fuerza coincidencia.
 * Con país México → bloque adicional de moneda. El prompt base no cambia.
 */
function construirPromptComprobanteVision(nombresReferencia = [], pais = null) {
  const refs = normalizarListaNombresReferencia(nombresReferencia);
  const promptBase = armarPromptComprobanteVision(refs);
  if (!esPaisMexico(pais)) return promptBase;
  return promptBase + PROMPT_COMPROBANTE_VISION_MEXICO;
}

function armarPromptComprobanteVision(refs) {
  if (!refs.length) return PROMPT_COMPROBANTE_VISION_BASE;

  const lista = refs.map((n) => `- "${n}"`).join("\n");
  const bloqueReferencia = [
    "",
    "NOMBRES DE REFERENCIA (solo ayuda de búsqueda visual; NO son prueba de pago válido):",
    lista,
    "",
    "Con estos nombres de referencia:",
    "- Búscalos visualmente en el comprobante si aparecen.",
    "- Identifica el rol de cada nombre según etiquetas y contexto visibles",
    "  (destinatario/beneficiario vs remitente/ordenante/pagador).",
    "- Etiquetas útiles de destinatario (ej. Mercado Pago): \"Transferiste a\", \"Para\",",
    "  \"Enviaste a\", \"Beneficiario\", \"Destinatario\".",
    "- Etiquetas de remitente a NO usar en \"nombre\": \"Recibiste de\", \"Te envió\",",
    "  \"Desde\", \"De:\", \"Ordenante\", \"Pagador\".",
    "- El campo \"nombre\" del JSON debe ser SIEMPRE el destinatario/beneficiario real",
    "  según la evidencia visual, no el remitente.",
    "- Prefiere el nombre junto a una etiqueta de destinatario sobre cualquier otra",
    "  aparición suelta del mismo texto en la imagen.",
    "- Si un nombre de referencia aparece como destinatario/beneficiario, puedes usarlo en \"nombre\".",
    "- Si un nombre de referencia aparece solo como remitente/ordenante/pagador, NO lo pongas en \"nombre\";",
    "  extrae el destinatario real visible o null.",
    "- Si el destinatario visible NO es ninguno de los nombres de referencia, igual extrae",
    "  ese destinatario real (no sustituyas por un nombre de la lista).",
    "- NO inventes ni devuelvas un nombre solo porque figura en la lista de referencia.",
    "- NO copies un nombre de referencia si no está legible en la imagen con evidencia suficiente.",
    "- Si no puedes identificar al destinatario con evidencia visual suficiente, usa nombre: null.",
    "- La presencia textual de un nombre de referencia en cualquier parte de la imagen",
    "  NO implica por sí sola que ese nombre deba ir en \"nombre\".",
  ].join("\n");

  return PROMPT_COMPROBANTE_VISION_BASE + bloqueReferencia;
}

async function analizarComprobanteConVision({
  imageDataUrl,
  imagePublicUrl,
  nombresReferencia = [],
  pais = null,
} = {}) {
  if (!OPENAI_API_KEY) throw new Error("OPENAI_API_KEY no configurada");
  if (!imageDataUrl && !imagePublicUrl) throw new Error("Imagen no disponible");

  const imageUrl = imageDataUrl || imagePublicUrl;
  const refs = normalizarListaNombresReferencia(nombresReferencia);
  const prompt = construirPromptComprobanteVision(refs, pais);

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

  return {
    monto: toNumber(parsed.monto, 0),
    moneda: String(parsed.moneda || "").trim(),
    nombre: String(parsed.nombre || "").trim(),
  };
}

function calcularEspecificidadRuta(esperado, comparacion) {
  if (!comparacion?.valido) return 0;

  const tieneNombre = !!String(esperado?.nombreEsperado || "").trim();
  const tieneMoneda = !!String(esperado?.monedaEsperada || "").trim();

  if (
    tieneNombre &&
    comparacion.montoOk &&
    comparacion.monedaOk &&
    comparacion.nombreOk
  ) {
    return 3;
  }
  if (tieneMoneda && comparacion.montoOk && comparacion.monedaOk) {
    return 2;
  }
  if (comparacion.montoOk) {
    return 1;
  }
  return 0;
}

function compararPagoOpenAI(esperado, lectura, pais = null) {
  const montoLeido = toNumber(lectura?.monto, 0);
  if (!lectura || montoLeido <= 0) {
    return {
      valido: false,
      motivo: "sin_monto",
      montoOk: false,
      monedaOk: false,
      nombreOk: false,
    };
  }

  const modoMonto = normalizarModoMonto(esperado.modoMonto);
  const tolerancia = toNumber(esperado.tolerancia, TOLERANCIA_MONTO_DEFAULT);
  const montoOk =
    modoMonto === "cualquiera"
      ? true
      : Math.abs(montoLeido - toNumber(esperado.montoEsperado, 0)) <= tolerancia;
  if (!montoOk) {
    return {
      valido: false,
      motivo: "monto_no_coincide",
      montoOk,
      monedaOk: false,
      nombreOk: false,
    };
  }

  const monedaOk = compararMonedaFlexible(
    esperado.monedaEsperada,
    lectura.moneda,
    pais
  );
  if (!monedaOk) {
    return {
      valido: false,
      motivo: "moneda_no_coincide",
      montoOk,
      monedaOk,
      nombreOk: false,
    };
  }

  const nombreOk = esperado.nombreEsperado
    ? compararNombreFlexible(esperado.nombreEsperado, lectura.nombre)
    : true;
  if (!nombreOk) {
    return {
      valido: false,
      motivo: "nombre_no_coincide",
      montoOk,
      monedaOk,
      nombreOk,
    };
  }

  return {
    valido: true,
    motivo: null,
    montoOk,
    monedaOk,
    nombreOk,
  };
}

async function extraerLecturaComprobanteOpenAI({
  imageUrl,
  mimeType = null,
  filename = null,
  messageType = null,
  nombresReferencia = [],
  diagCorrId = null,
  pais = null,
} = {}) {
  const refs = normalizarListaNombresReferencia(nombresReferencia);
  const corr =
    diagCorrId != null && String(diagCorrId).trim() !== ""
      ? String(diagCorrId).trim()
      : null;

  if (!imageUrl) {
    const invalido = {
      ok: true,
      valido: false,
      motivo: "ocr_invalido",
      lectura: null,
    };
    console.log(
      "[OPENAI_PAYMENT_READER_VALIDATION]",
      JSON.stringify({ ...invalido, razon: "sin_imageUrl", corrId: corr })
    );
    return invalido;
  }

  if (esPdfComprobante({ mimeType, filename, imageUrl })) {
    console.log(
      "[OPENAI_PAYMENT_READER_OCR_START]",
      JSON.stringify({
        corrId: corr,
        messageType: messageType || "document",
        mimeType: mimeType || "application/pdf",
        filename: filename || null,
        formato: "pdf",
        nombresReferenciaCount: refs.length,
      })
    );
    const invalidoPdf = {
      ok: true,
      valido: false,
      motivo: "formato_no_soportado",
      lectura: null,
    };
    console.log(
      "[OPENAI_PAYMENT_READER_OCR_RESULT]",
      JSON.stringify({
        corrId: corr,
        error: "pdf_no_soportado_por_vision",
        nombreExtraido: resumenNombreParaLog(""),
      })
    );
    console.log(
      "[OPENAI_PAYMENT_READER_VALIDATION]",
      JSON.stringify({ ...invalidoPdf, corrId: corr })
    );
    return invalidoPdf;
  }

  const tipoMsg = messageType ? String(messageType).trim() : null;
  if (tipoMsg === "document" && esDocumentoNoLegible({ mimeType, filename })) {
    const invalidoFormato = {
      ok: true,
      valido: false,
      motivo: "formato_no_soportado",
      lectura: null,
    };
    console.log(
      "[OPENAI_PAYMENT_READER_VALIDATION]",
      JSON.stringify({
        ...invalidoFormato,
        corrId: corr,
        mimeType: mimeType || null,
        filename: filename || null,
      })
    );
    return invalidoFormato;
  }

  console.log(
    "[OPENAI_PAYMENT_READER_OCR_START]",
    JSON.stringify({
      corrId: corr,
      hasImageUrl: !!imageUrl,
      messageType: tipoMsg || null,
      mimeType: mimeType || null,
      filename: filename || null,
      nombresReferenciaCount: refs.length,
    })
  );

  let lectura = null;
  try {
    lectura = await analizarComprobanteConVision({
      imagePublicUrl: imageUrl,
      nombresReferencia: refs,
      pais,
    });
    const lecturaFmt = formatearLecturaSalida(lectura);
    console.log(
      "[OPENAI_PAYMENT_READER_OCR_RESULT]",
      JSON.stringify({
        corrId: corr,
        lectura: formatearLecturaParaLog(lecturaFmt),
        nombreExtraido: resumenNombreParaLog(lecturaFmt?.nombre),
      })
    );
  } catch (error) {
    console.log(
      "[OPENAI_PAYMENT_READER_OCR_RESULT]",
      JSON.stringify({
        corrId: corr,
        error: error.message || String(error),
        nombreExtraido: resumenNombreParaLog(""),
      })
    );
    const invalido = {
      ok: true,
      valido: false,
      motivo: "ocr_invalido",
      lectura: null,
    };
    console.log(
      "[OPENAI_PAYMENT_READER_VALIDATION]",
      JSON.stringify({ ...invalido, corrId: corr })
    );
    return invalido;
  }

  return {
    ok: true,
    valido: true,
    motivo: null,
    lectura: formatearLecturaSalida(lectura),
  };
}

async function validarComprobanteOpenAI({
  imageUrl,
  imageMetaId = null,
  documentMetaId = null,
  metaToken = null,
  mimeType = null,
  filename = null,
  messageType = null,
  payment = {},
  pais = null,
} = {}) {
  const esperado = normalizarPaymentEsperado(payment);
  const nombresReferencia = esperado.nombreEsperado
    ? [esperado.nombreEsperado]
    : [];

  const ocr = await extraerLecturaComprobanteOpenAI({
    imageUrl,
    mimeType,
    filename,
    messageType,
    nombresReferencia,
    pais,
  });

  if (!ocr.valido || !ocr.lectura) {
    return {
      ok: true,
      valido: false,
      motivo: ocr.motivo || "ocr_invalido",
      lectura: ocr.lectura || null,
    };
  }

  const comparacion = compararPagoOpenAI(esperado, ocr.lectura, pais);
  console.log(
    "[OPENAI_PAYMENT_READER_VALIDATION]",
    JSON.stringify({
      valido: comparacion.valido,
      motivo: comparacion.motivo,
      montoOk: comparacion.montoOk,
      monedaOk: comparacion.monedaOk,
      nombreOk: comparacion.nombreOk,
      nombreRequerido: !!String(esperado.nombreEsperado || "").trim(),
      nombreEsperado: resumenNombreParaLog(esperado.nombreEsperado),
      nombreExtraido: resumenNombreParaLog(ocr.lectura?.nombre),
      lectura: formatearLecturaParaLog(ocr.lectura),
    })
  );

  if (!comparacion.valido) {
    return {
      ok: true,
      valido: false,
      motivo: comparacion.motivo,
      lectura: ocr.lectura,
    };
  }

  return {
    ok: true,
    valido: true,
    lectura: ocr.lectura,
  };
}

function evaluarRutasPaymentReaderContraLectura(
  rutasPaymentReader,
  lectura,
  diag = {},
  pais = null
) {
  const candidatos = [];
  const corr =
    diag?.corrId != null && String(diag.corrId).trim() !== ""
      ? String(diag.corrId).trim()
      : null;
  const nombreExtraido = resumenNombreParaLog(lectura?.nombre);

  rutasPaymentReader.forEach((route, orden) => {
    const esperado = normalizarPaymentEsperado(route.payment);
    const comparacion = compararPagoOpenAI(esperado, lectura, pais);
    const especificidad = calcularEspecificidadRuta(esperado, comparacion);
    const nombreRequerido = !!String(esperado.nombreEsperado || "").trim();
    const nombreEsperado = resumenNombreParaLog(esperado.nombreEsperado);

    console.log(
      "[OPENAI_PAYMENT_READER_EVAL_ROUTE]",
      JSON.stringify({
        corrId: corr,
        routeId: route.id,
        routeNombre: route.nombre || null,
        orden,
        valido: comparacion.valido,
        motivo: comparacion.motivo || null,
        montoOk: comparacion.montoOk,
        monedaOk: comparacion.monedaOk,
        nombreOk: comparacion.nombreOk,
        nombreRequerido,
        nombreEsperado,
        nombreExtraido,
        especificidad,
        payment: formatearPaymentEsperadoParaLog(esperado),
      })
    );

    console.log(
      "[OPENAI_PAYMENT_READER_NAME_DIAG]",
      JSON.stringify({
        corrId: corr,
        routeId: route.id,
        orden,
        nombreRequerido,
        nombreEsperado,
        nombreExtraido,
        nombreOk: comparacion.nombreOk,
        motivo: comparacion.motivo || null,
        valido: comparacion.valido,
      })
    );

    if (comparacion.valido) {
      candidatos.push({ route, comparacion, especificidad, orden });
    }
  });

  if (!candidatos.length) return null;

  candidatos.sort((a, b) => {
    if (b.especificidad !== a.especificidad) {
      return b.especificidad - a.especificidad;
    }
    return a.orden - b.orden;
  });

  return candidatos[0];
}

module.exports = {
  validarComprobanteOpenAI,
  extraerLecturaComprobanteOpenAI,
  analizarComprobanteConVision,
  compararPagoOpenAI,
  calcularEspecificidadRuta,
  evaluarRutasPaymentReaderContraLectura,
  compararMonedaFlexible,
  compararNombreFlexible,
  esPaisMexico,
  normalizarPaymentEsperado,
  normalizarModoMonto,
  normalizarMonedaCanon,
  toNumber,
  recolectarNombresReferenciaPayment,
  normalizarListaNombresReferencia,
  construirPromptComprobanteVision,
  resumenNombreParaLog,
  formatearLecturaParaLog,
  formatearPaymentEsperadoParaLog,
  PROMPT_COMPROBANTE_VISION_BASE,
};
