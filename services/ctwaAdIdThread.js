/**
 * Transporte interno CTWA Ad ID (referral.source_id).
 * Extracción / normalización para threading hacia resolverActivadorEntrante.
 * También extrae source_type y la fecha original del mensaje, sin decidir routing.
 * Sin logging de diagnóstico.
 */

/**
 * Extrae Ad ID desde message.referral.source_id de forma segura.
 * @returns {string|undefined}
 */
function extractCtwaAdIdFromMessage(message) {
  try {
    if (!message || typeof message !== "object") return undefined;
    const referral = message.referral;
    if (referral == null || typeof referral !== "object") return undefined;
    if (referral.source_id == null) return undefined;
    const s = String(referral.source_id).trim();
    return s || undefined;
  } catch (_err) {
    return undefined;
  }
}

/**
 * Extrae referral.source_type tal como llega (trim).
 * No asume "ad": un source_id de publicación también puede traer source_id.
 * @returns {string|null}
 */
function extractCtwaSourceTypeFromMessage(message) {
  try {
    if (!message || typeof message !== "object") return null;
    const referral = message.referral;
    if (referral == null || typeof referral !== "object") return null;
    if (referral.source_type == null) return null;
    const s = String(referral.source_type).trim();
    return s || null;
  } catch (_err) {
    return null;
  }
}

/**
 * Fecha original del evento WhatsApp (message.timestamp, unix seconds).
 * No usa la hora de inserción: esa queda en created_at del ledger.
 * @returns {string|null} ISO-8601 o null si el timestamp no es usable
 */
function extractCtwaEventoEnFromMessage(message) {
  try {
    if (!message || typeof message !== "object") return null;
    if (message.timestamp == null || message.timestamp === "") return null;
    const seconds = Number(message.timestamp);
    if (!Number.isFinite(seconds) || seconds <= 0) return null;
    const date = new Date(seconds * 1000);
    if (Number.isNaN(date.getTime())) return null;
    return date.toISOString();
  } catch (_err) {
    return null;
  }
}

/**
 * Normaliza un valor ya threadado (opts.ctwaAdId).
 * @returns {string|undefined}
 */
function normalizeCtwaAdId(raw) {
  if (raw == null) return undefined;
  const s = String(raw).trim();
  return s || undefined;
}

module.exports = {
  extractCtwaAdIdFromMessage,
  extractCtwaSourceTypeFromMessage,
  extractCtwaEventoEnFromMessage,
  normalizeCtwaAdId,
};
