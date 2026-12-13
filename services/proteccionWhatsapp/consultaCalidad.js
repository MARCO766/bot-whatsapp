/**
 * Lectura de calidad de un número WhatsApp. Solo GET al nodo del phone number.
 * La versión de Graph sale del diagnóstico de conexión, que es la lectura de
 * números que MacBot ya usa. No hay un módulo único de configuración Graph.
 */
const fs = require("fs");
const path = require("path");
const axios = require("axios");

const TIMEOUT_MS = 12000;
const CAMPOS_PEDIDO = [
  "quality_rating",
  "status",
  "messaging_limit_tier",
  "throughput",
  "display_phone_number",
];
const CAMPOS_QUE_SE_PUEDEN_OMITIR = new Set([
  "messaging_limit_tier",
  "throughput",
  "status",
]);

let versionCache = null;

function versionGraphMacbot() {
  if (versionCache) return versionCache;
  const archivo = path.join(__dirname, "..", "conexionDiagnosticoService.js");
  const texto = fs.readFileSync(archivo, "utf8");
  const match = texto.match(/const\s+GRAPH_VERSION\s*=\s*["'](v\d+(?:\.\d+)?)["']/);
  if (!match) {
    throw new Error("MacBot no publica GRAPH_VERSION en el diagnóstico de conexión");
  }
  versionCache = match[1];
  return versionCache;
}

function sanitizarTexto(valor) {
  return String(valor || "")
    .replace(/EAA[A-Za-z0-9_-]+/g, "[token]")
    .replace(/Bearer\s+\S+/gi, "Bearer [token]")
    .slice(0, 200);
}

function texto(valor) {
  const s = String(valor ?? "").trim();
  return s || null;
}

function nivelThroughput(valor) {
  if (!valor) return null;
  if (typeof valor === "string") return texto(valor);
  if (typeof valor === "object" && valor.level != null) return texto(valor.level);
  return null;
}

function clasificarError(error) {
  const code = error?.response?.data?.error?.code;
  const status = error?.response?.status;
  if (code === 190 || status === 401) return "token_invalido";
  if (code === 10 || code === 200 || status === 403) return "sin_permiso";
  if (!error?.response || status >= 500 || error?.code === "ECONNABORTED") {
    return "meta_no_disponible";
  }
  return "meta_error";
}

function detalleError(error) {
  const meta = error?.response?.data?.error;
  const crudo = meta?.error_user_msg || meta?.message || error?.message || "Error de conexión con Meta";
  return sanitizarTexto(crudo);
}

function campoRechazado(error, campos) {
  const code = error?.response?.data?.error?.code;
  if (code !== 100) return null;
  const message = String(error?.response?.data?.error?.message || "");
  const mencionados = campos.filter((campo) => message.includes(campo));
  if (mencionados.length !== 1) return null;
  if (!CAMPOS_QUE_SE_PUEDEN_OMITIR.has(mencionados[0])) return null;
  return mencionados[0];
}

function mapearLectura(data) {
  const d = data || {};
  return {
    ok: true,
    quality_rating: texto(d.quality_rating),
    status: texto(d.status),
    messaging_limit_tier: texto(d.messaging_limit_tier),
    throughput_level: nivelThroughput(d.throughput),
    display_phone_number: texto(d.display_phone_number),
    error_codigo: null,
    error_detalle: null,
  };
}

function mapearFallo(error) {
  return {
    ok: false,
    quality_rating: null,
    status: null,
    messaging_limit_tier: null,
    throughput_level: null,
    display_phone_number: null,
    error_codigo: clasificarError(error),
    error_detalle: detalleError(error),
  };
}

async function pedirCampos(phoneId, token, campos, http) {
  const version = versionGraphMacbot();
  const url = `https://graph.facebook.com/${version}/${encodeURIComponent(phoneId)}`;
  const respuesta = await http.get(url, {
    params: { fields: campos.join(",") },
    headers: { Authorization: `Bearer ${token}` },
    timeout: TIMEOUT_MS,
  });
  return respuesta?.data || {};
}

/**
 * @param {{ phoneId: string, token: string }} credenciales
 * @param {{ http?: { get: Function } }} [deps]
 */
async function consultarCalidadNumero(credenciales, deps = {}) {
  const phoneId = texto(credenciales?.phoneId);
  const token = texto(credenciales?.token);
  if (!phoneId || !token) {
    return {
      ok: false,
      quality_rating: null,
      status: null,
      messaging_limit_tier: null,
      throughput_level: null,
      display_phone_number: null,
      error_codigo: "sin_credenciales",
      error_detalle: "Faltan Phone ID o token",
    };
  }

  const http = deps.http || axios;
  let campos = CAMPOS_PEDIDO.slice();
  let ultimoError = null;

  for (let intento = 0; intento < 3; intento += 1) {
    try {
      const data = await pedirCampos(phoneId, token, campos, http);
      return mapearLectura(data);
    } catch (error) {
      ultimoError = error;
      const omitir = campoRechazado(error, campos);
      if (!omitir) break;
      campos = campos.filter((campo) => campo !== omitir);
    }
  }

  return mapearFallo(ultimoError);
}

module.exports = {
  consultarCalidadNumero,
  versionGraphMacbot,
  sanitizarTexto,
  CAMPOS_PEDIDO,
};
