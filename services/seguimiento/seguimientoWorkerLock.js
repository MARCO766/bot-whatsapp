const axios = require("axios");

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_KEY = process.env.SUPABASE_SECRET_KEY;

const LOCK_ID = "global";
const LOCK_TTL_MS = parseInt(process.env.SEGUIMIENTO_WORKER_LOCK_MS || "28000", 10);
const TABLA_LOCK = "seguimiento_worker_lock";

function headers(extra = {}) {
  return {
    apikey: SUPABASE_KEY,
    Authorization: `Bearer ${SUPABASE_KEY}`,
    "Content-Type": "application/json",
    ...extra,
  };
}

function codigoRespuesta(err) {
  const data = err?.response?.data;
  if (!data || typeof data !== "object") return "";
  return String(data.code || "").toUpperCase();
}

function textoErrorLock(err) {
  const data = err?.response?.data;
  const partes = [
    err?.code,
    err?.message,
    data && typeof data === "object" ? data.code : "",
    data && typeof data === "object" ? data.message : "",
    typeof data === "string" ? data : "",
  ];
  return partes.filter(Boolean).join(" ").toLowerCase();
}

/**
 * Solo el código PostgreSQL 42P01 es tabla ausente.
 * PGRST205, schema cache, red, timeout y un mensaje que solo nombra
 * la tabla se reintentan. null conserva el intento de adquirir el lock.
 */
function clasificarErrorLock(err) {
  if (!err) return null;
  const code = codigoRespuesta(err);
  if (code === "42P01") return "lock_tabla_ausente";

  const msg = textoErrorLock(err);
  if (code === "PGRST205" || msg.includes("pgrst205") || msg.includes("schema cache")) {
    return "schema_cache";
  }

  const red = String(err.code || "").toUpperCase();
  if (
    red === "ECONNABORTED" ||
    red === "ETIMEDOUT" ||
    red === "ECONNRESET" ||
    red === "ECONNREFUSED" ||
    red === "ENOTFOUND" ||
    red === "EAI_AGAIN" ||
    red === "ENETUNREACH" ||
    red === "EHOSTUNREACH"
  ) {
    return "lock_verificacion_fallida";
  }

  const status = err.response?.status;
  if (status === 429 || status === 502 || status === 503 || status === 504) {
    return "lock_verificacion_fallida";
  }
  if (
    code === "PGRST002" ||
    msg.includes("pgrst002") ||
    msg.includes("timeout") ||
    msg.includes("socket hang up") ||
    msg.includes("network error")
  ) {
    return "lock_verificacion_fallida";
  }

  if (msg.includes(TABLA_LOCK) || msg.includes("does not exist")) {
    return "lock_verificacion_fallida";
  }

  return null;
}

function logFalloLock(motivo, fase) {
  console.log(motivo === "lock_tabla_ausente" ? "[SEG_WORKER_LOCK_AUSENTE]" : "[SEG_WORKER_LOCK_RETRY]", {
    motivo,
    pid: process.pid,
    fase,
  });
}

async function verificarTablaLockDisponible() {
  if (!SUPABASE_URL || !SUPABASE_KEY) {
    return { ok: false, motivo: "sin_supabase" };
  }

  try {
    await axios.get(
      `${SUPABASE_URL}/rest/v1/seguimiento_worker_lock?id=eq.${LOCK_ID}&select=id&limit=1`,
      { headers: headers() }
    );
    return { ok: true };
  } catch (err) {
    const motivo = clasificarErrorLock(err) || "lock_verificacion_fallida";
    console.log("[WORKER_LOCK] verificar tabla error:", motivo, err.response?.data || err.message);
    return { ok: false, motivo };
  }
}

/**
 * Adquiere lock global ~28s. Si otro worker tiene lock vigente, devuelve acquired: false.
 * Sin modo degradado: si la tabla no existe, no se ejecuta el worker.
 */
async function adquirirLockWorkerSeguimiento() {
  if (!SUPABASE_URL || !SUPABASE_KEY) {
    console.log("[SEG_WORKER_NO_LOCK_DISABLED]", { motivo: "sin_supabase", pid: process.pid });
    return { acquired: false, motivo: "sin_supabase" };
  }

  const verificacion = await verificarTablaLockDisponible();
  if (!verificacion.ok) {
    logFalloLock(verificacion.motivo, "verificar");
    return { acquired: false, motivo: verificacion.motivo };
  }

  const now = new Date();
  const nowIso = now.toISOString();
  const untilIso = new Date(now.getTime() + LOCK_TTL_MS).toISOString();
  const workerId = `node-${process.pid}-${Date.now()}`;
  const body = {
    locked_until: untilIso,
    locked_by: workerId,
    updated_at: nowIso,
  };

  try {
    const patchRes = await axios.patch(
      `${SUPABASE_URL}/rest/v1/seguimiento_worker_lock?id=eq.${LOCK_ID}` +
        `&or=(locked_until.is.null,locked_until.lte.${encodeURIComponent(nowIso)})`,
      body,
      { headers: headers({ Prefer: "return=representation" }) }
    );

    if (patchRes.data?.length) {
      console.log("[WORKER_LOCK_ACQUIRED]", { workerId, until: untilIso, ttl_ms: LOCK_TTL_MS });
      return { acquired: true, workerId, until: untilIso };
    }
  } catch (patchErr) {
    const motivoPatch = clasificarErrorLock(patchErr);
    if (motivoPatch) {
      logFalloLock(motivoPatch, "patch");
      return { acquired: false, motivo: motivoPatch };
    }
    console.log("[WORKER_LOCK] patch error:", patchErr.response?.data || patchErr.message);
  }

  try {
    await axios.post(
      `${SUPABASE_URL}/rest/v1/seguimiento_worker_lock`,
      { id: LOCK_ID, ...body },
      { headers: headers({ Prefer: "return=representation" }) }
    );
    console.log("[WORKER_LOCK_ACQUIRED]", { workerId, until: untilIso, via: "insert" });
    return { acquired: true, workerId, until: untilIso };
  } catch (insertErr) {
    const motivoInsert = clasificarErrorLock(insertErr);
    if (motivoInsert) {
      logFalloLock(motivoInsert, "insert");
      return { acquired: false, motivo: motivoInsert };
    }
    const status = insertErr.response?.status;
    if (status !== 409 && status !== 23505) {
      console.log("[WORKER_LOCK] insert error:", insertErr.response?.data || insertErr.message);
    }
  }

  console.log("[WORKER_LOCK_SKIPPED]", { motivo: "lock_vigente_otro_worker" });
  return { acquired: false, motivo: "lock_vigente" };
}

async function liberarLockWorkerSeguimiento(workerId) {
  if (!SUPABASE_URL || !SUPABASE_KEY || !workerId) return;

  const nowIso = new Date().toISOString();
  try {
    await axios.patch(
      `${SUPABASE_URL}/rest/v1/seguimiento_worker_lock?id=eq.${LOCK_ID}&locked_by=eq.${encodeURIComponent(workerId)}`,
      { locked_until: nowIso, updated_at: nowIso },
      { headers: headers() }
    );
  } catch (err) {
    console.log("[WORKER_LOCK] liberar error:", err.response?.data?.message || err.message);
  }
}

module.exports = {
  adquirirLockWorkerSeguimiento,
  liberarLockWorkerSeguimiento,
  verificarTablaLockDisponible,
  clasificarErrorLock,
  LOCK_TTL_MS,
};
