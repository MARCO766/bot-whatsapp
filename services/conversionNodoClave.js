/**
 * Clave determinista del nodo Conversión.
 * Solo usa messageId de WhatsApp o lector:<estadoId> ya validado.
 * No usa teléfono, sesión de flujo ni UUID aleatorio.
 */
const { createHash } = require("crypto");

const NAMESPACE_CONVERSION_NODO = "6b1d0c4e-9a27-4f53-8c1a-7e2d5b8f0a31";

function texto(valor) {
  if (valor == null) return "";
  return String(valor).trim();
}

function uuidV5(nombre, namespace = NAMESPACE_CONVERSION_NODO) {
  const ns = Buffer.from(String(namespace).replace(/-/g, ""), "hex");
  const hash = createHash("sha1").update(ns).update(String(nombre), "utf8").digest();
  hash[6] = (hash[6] & 0x0f) | 0x50;
  hash[8] = (hash[8] & 0x3f) | 0x80;
  const hex = hash.subarray(0, 16).toString("hex");
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20, 32),
  ].join("-");
}

function resolverClaveConversionNodo({
  usuarioId,
  conexionWhatsappId = null,
  flujoId = null,
  nodoId = null,
  messageId = null,
  lectorPagoEstadoId = null,
} = {}) {
  const usuario = texto(usuarioId);
  const nodo = texto(nodoId);
  if (!usuario || !nodo) return null;

  const lector = texto(lectorPagoEstadoId);
  const mensaje = texto(messageId);
  let tipo = "";
  let origen = "";
  if (lector) {
    tipo = "lector_pago";
    origen = `lector:${lector}`;
  } else if (mensaje) {
    tipo = "message_id";
    origen = `msg:${mensaje}`;
  } else {
    return null;
  }

  const clave = [
    "nodo_conversion",
    usuario,
    texto(conexionWhatsappId),
    texto(flujoId),
    nodo,
    origen,
  ].join("|");

  return {
    tipo,
    clave,
    conversionId: uuidV5(clave),
  };
}

module.exports = {
  NAMESPACE_CONVERSION_NODO,
  uuidV5,
  resolverClaveConversionNodo,
};
