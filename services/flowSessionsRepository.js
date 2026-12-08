/**
 * Persistencia Supabase para flow_sessions.
 * Solo acceso a datos: HTTP + mapeo de filas + filtros técnicos.
 * Sin reglas de negocio (status, defaults de nodo, cancelación, etc.).
 */

const axios = require("axios");

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_KEY = process.env.SUPABASE_SECRET_KEY;
const FLOW_SESSION_TIMEOUT_MS = 2000;

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Filtro técnico para filas con status=active (usado por lecturas/updates "activa"). */
const STATUS_ACTIVE = "active";

const SELECT_COLUMNS =
  "id,usuario_id,conexion_whatsapp_id,cliente_numero,flujo_id,current_node_id,status,started_at,last_activity_at,expires_at,finished_at,created_at,updated_at";

function supabaseHeaders(extra = {}) {
  return {
    apikey: SUPABASE_KEY,
    Authorization: `Bearer ${SUPABASE_KEY}`,
    "Content-Type": "application/json",
    ...extra,
  };
}

function uuidValido(valor) {
  if (valor == null || String(valor).trim() === "") return null;
  const s = String(valor).trim();
  return UUID_RE.test(s) ? s : null;
}

function textoONull(valor) {
  if (valor == null) return null;
  const s = String(valor).trim();
  return s !== "" ? s : null;
}

function mapRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    usuario_id: row.usuario_id,
    conexion_whatsapp_id: row.conexion_whatsapp_id,
    cliente_numero: row.cliente_numero,
    flujo_id: row.flujo_id,
    current_node_id: row.current_node_id,
    status: row.status,
    started_at: row.started_at,
    last_activity_at: row.last_activity_at,
    expires_at: row.expires_at ?? null,
    finished_at: row.finished_at ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function resolverClave({ usuarioId, conexionWhatsappId, clienteNumero }) {
  const usuario_id = uuidValido(usuarioId);
  const conexion_whatsapp_id = uuidValido(conexionWhatsappId);
  const cliente_numero = String(clienteNumero || "").trim();

  if (!usuario_id || !conexion_whatsapp_id || !cliente_numero) {
    return null;
  }

  return { usuario_id, conexion_whatsapp_id, cliente_numero };
}

function filtroClaveActiva(clave, { flujoId = undefined } = {}) {
  let url =
    `${SUPABASE_URL}/rest/v1/flow_sessions` +
    `?usuario_id=eq.${encodeURIComponent(clave.usuario_id)}` +
    `&conexion_whatsapp_id=eq.${encodeURIComponent(clave.conexion_whatsapp_id)}` +
    `&cliente_numero=eq.${encodeURIComponent(clave.cliente_numero)}` +
    `&status=eq.${encodeURIComponent(STATUS_ACTIVE)}`;

  const flujo = uuidValido(flujoId);
  if (flujo) {
    url += `&flujo_id=eq.${encodeURIComponent(flujo)}`;
  }

  return url;
}

/** Filtro técnico: status active|finished (solo camino RESETBOT). */
function filtroClaveActiveOFinished(clave) {
  return (
    `${SUPABASE_URL}/rest/v1/flow_sessions` +
    `?usuario_id=eq.${encodeURIComponent(clave.usuario_id)}` +
    `&conexion_whatsapp_id=eq.${encodeURIComponent(clave.conexion_whatsapp_id)}` +
    `&cliente_numero=eq.${encodeURIComponent(clave.cliente_numero)}` +
    `&status=in.(${STATUS_ACTIVE},finished)`
  );
}

function construirPatch(fields = {}) {
  const ahora = new Date().toISOString();
  const patch = { updated_at: ahora };

  if (fields.flujoId !== undefined) {
    patch.flujo_id = uuidValido(fields.flujoId);
  }
  if (fields.currentNodeId !== undefined) {
    patch.current_node_id = textoONull(fields.currentNodeId);
  }
  if (fields.status !== undefined) {
    patch.status = textoONull(fields.status);
  }
  if (fields.startedAt !== undefined) {
    patch.started_at = fields.startedAt || null;
  }
  if (fields.lastActivityAt !== undefined) {
    patch.last_activity_at = fields.lastActivityAt || ahora;
  }
  // Solo escribe si el caller lo pasa explícitamente (Fase 1: nadie calcula aún).
  if (fields.expiresAt !== undefined) {
    patch.expires_at = fields.expiresAt || null;
  }
  if (fields.finishedAt !== undefined) {
    patch.finished_at = fields.finishedAt || null;
  }

  return { patch, ahora };
}

/**
 * Inserta una nueva fila (sin upsert: no hay unique por lead).
 * El caller debe enviar status / nodos ya resueltos.
 */
async function crearFlowSession({
  usuarioId,
  conexionWhatsappId,
  clienteNumero,
  flujoId = null,
  currentNodeId = null,
  status,
  startedAt = null,
  lastActivityAt = null,
  expiresAt = null,
  finishedAt = null,
}) {
  if (!SUPABASE_URL || !SUPABASE_KEY) {
    throw new Error("Supabase no configurado");
  }

  const clave = resolverClave({ usuarioId, conexionWhatsappId, clienteNumero });
  if (!clave) {
    throw new Error("Clave de flow_session inválida para Supabase");
  }

  const ahora = new Date().toISOString();
  const row = {
    ...clave,
    flujo_id: uuidValido(flujoId),
    current_node_id: textoONull(currentNodeId),
    status: textoONull(status),
    started_at: startedAt || ahora,
    last_activity_at: lastActivityAt || ahora,
    expires_at: expiresAt || null,
    finished_at: finishedAt || null,
    updated_at: ahora,
  };

  const res = await axios.post(`${SUPABASE_URL}/rest/v1/flow_sessions`, row, {
    headers: supabaseHeaders({
      Prefer: "return=representation",
    }),
    timeout: FLOW_SESSION_TIMEOUT_MS,
  });

  const created = Array.isArray(res.data) ? res.data[0] : res.data;
  return mapRow(created);
}

/**
 * Obtiene la sesión active más reciente por lead/línea (opcionalmente flujo).
 */
async function obtenerFlowSessionActiva({
  usuarioId,
  conexionWhatsappId,
  clienteNumero,
  flujoId = null,
}) {
  if (!SUPABASE_URL || !SUPABASE_KEY) {
    return null;
  }

  const clave = resolverClave({ usuarioId, conexionWhatsappId, clienteNumero });
  if (!clave) {
    return null;
  }

  const res = await axios.get(
    filtroClaveActiva(clave, { flujoId }) +
      `&select=${SELECT_COLUMNS}` +
      "&order=started_at.desc&limit=1",
    {
      headers: supabaseHeaders(),
      timeout: FLOW_SESSION_TIMEOUT_MS,
    }
  );

  const row = Array.isArray(res.data) ? res.data[0] : null;
  return mapRow(row);
}

/**
 * Obtiene la sesión más reciente por lead/línea (cualquier status).
 */
async function obtenerFlowSession({ usuarioId, conexionWhatsappId, clienteNumero }) {
  if (!SUPABASE_URL || !SUPABASE_KEY) {
    return null;
  }

  const clave = resolverClave({ usuarioId, conexionWhatsappId, clienteNumero });
  if (!clave) {
    return null;
  }

  const res = await axios.get(
    `${SUPABASE_URL}/rest/v1/flow_sessions` +
      `?usuario_id=eq.${encodeURIComponent(clave.usuario_id)}` +
      `&conexion_whatsapp_id=eq.${encodeURIComponent(clave.conexion_whatsapp_id)}` +
      `&cliente_numero=eq.${encodeURIComponent(clave.cliente_numero)}` +
      `&select=${SELECT_COLUMNS}` +
      "&order=started_at.desc&limit=1",
    {
      headers: supabaseHeaders(),
      timeout: FLOW_SESSION_TIMEOUT_MS,
    }
  );

  const row = Array.isArray(res.data) ? res.data[0] : null;
  return mapRow(row);
}

async function obtenerFlowSessionPorId(id) {
  if (!SUPABASE_URL || !SUPABASE_KEY) {
    throw new Error("Supabase no configurado");
  }

  const sesionId = uuidValido(id);
  if (!sesionId) return null;

  const res = await axios.get(
    `${SUPABASE_URL}/rest/v1/flow_sessions` +
      `?id=eq.${encodeURIComponent(sesionId)}` +
      `&select=${SELECT_COLUMNS}` +
      "&limit=1",
    {
      headers: supabaseHeaders(),
      timeout: FLOW_SESSION_TIMEOUT_MS,
    }
  );

  const row = Array.isArray(res.data) ? res.data[0] : null;
  return mapRow(row);
}

/**
 * Última fila cancelled, sin flujo_id y con el current_node_id indicado.
 * Ordena por started_at. No usa last_activity_at ni updated_at.
 */
async function obtenerUltimaFlowSessionCanceladaSinFlujo({
  usuarioId,
  conexionWhatsappId,
  clienteNumero,
  currentNodeId,
}) {
  if (!SUPABASE_URL || !SUPABASE_KEY) {
    throw new Error("Supabase no configurado");
  }

  const clave = resolverClave({ usuarioId, conexionWhatsappId, clienteNumero });
  const nodo = textoONull(currentNodeId);
  if (!clave || !nodo) return null;

  const res = await axios.get(
    `${SUPABASE_URL}/rest/v1/flow_sessions` +
      `?usuario_id=eq.${encodeURIComponent(clave.usuario_id)}` +
      `&conexion_whatsapp_id=eq.${encodeURIComponent(clave.conexion_whatsapp_id)}` +
      `&cliente_numero=eq.${encodeURIComponent(clave.cliente_numero)}` +
      `&status=eq.${encodeURIComponent("cancelled")}` +
      "&flujo_id=is.null" +
      `&current_node_id=eq.${encodeURIComponent(nodo)}` +
      `&select=${SELECT_COLUMNS}` +
      "&order=started_at.desc&limit=1",
    {
      headers: supabaseHeaders(),
      timeout: FLOW_SESSION_TIMEOUT_MS,
    }
  );

  const row = Array.isArray(res.data) ? res.data[0] : null;
  return mapRow(row);
}

/**
 * Actualiza la sesión active más reciente del lead (y flujo si se indica).
 * Campos a escribir: responsibility del caller (servicio).
 */
async function actualizarFlowSessionActiva({
  usuarioId,
  conexionWhatsappId,
  clienteNumero,
  flujoId = null,
  currentNodeId,
  status,
  lastActivityAt,
  expiresAt,
  finishedAt,
}) {
  if (!SUPABASE_URL || !SUPABASE_KEY) {
    throw new Error("Supabase no configurado");
  }

  const clave = resolverClave({ usuarioId, conexionWhatsappId, clienteNumero });
  if (!clave) {
    throw new Error("Clave de flow_session inválida para Supabase");
  }

  const fields = {};
  if (currentNodeId !== undefined) fields.currentNodeId = currentNodeId;
  if (status !== undefined) fields.status = status;
  if (lastActivityAt !== undefined) {
    fields.lastActivityAt = lastActivityAt;
  } else {
    fields.lastActivityAt = null; // → construirPatch usa "ahora"
  }
  if (expiresAt !== undefined) fields.expiresAt = expiresAt;
  if (finishedAt !== undefined) fields.finishedAt = finishedAt;

  const { patch } = construirPatch(fields);

  const res = await axios.patch(
    filtroClaveActiva(clave, { flujoId }) + "&order=started_at.desc&limit=1",
    patch,
    {
      headers: supabaseHeaders({
        Prefer: "return=representation",
      }),
      timeout: FLOW_SESSION_TIMEOUT_MS,
    }
  );

  const updated = Array.isArray(res.data) ? res.data[0] : res.data;
  return mapRow(updated);
}

/**
 * Actualiza todas las sesiones active del lead/línea con los campos indicados.
 * (Antes: cancelarFlowSessionsActivas — el status lo decide el servicio.)
 */
async function actualizarFlowSessionsActivas({
  usuarioId,
  conexionWhatsappId,
  clienteNumero,
  flujoId = null,
  currentNodeId,
  status,
  lastActivityAt,
  expiresAt,
  finishedAt,
}) {
  if (!SUPABASE_URL || !SUPABASE_KEY) {
    throw new Error("Supabase no configurado");
  }

  const clave = resolverClave({ usuarioId, conexionWhatsappId, clienteNumero });
  if (!clave) {
    throw new Error("Clave de flow_session inválida para Supabase");
  }

  const fields = {};
  if (currentNodeId !== undefined) fields.currentNodeId = currentNodeId;
  if (status !== undefined) fields.status = status;
  if (lastActivityAt !== undefined) {
    fields.lastActivityAt = lastActivityAt;
  } else {
    fields.lastActivityAt = null;
  }
  if (expiresAt !== undefined) fields.expiresAt = expiresAt;
  if (finishedAt !== undefined) fields.finishedAt = finishedAt;

  const { patch } = construirPatch(fields);

  const res = await axios.patch(filtroClaveActiva(clave, { flujoId }), patch, {
    headers: supabaseHeaders({
      Prefer: "return=representation",
    }),
    timeout: FLOW_SESSION_TIMEOUT_MS,
  });

  return Array.isArray(res.data) ? res.data.map(mapRow) : [];
}

/**
 * Actualiza sesiones active|finished del lead/línea (camino RESETBOT).
 * No toca expired ni cancelled.
 */
async function actualizarFlowSessionsActiveOFinished({
  usuarioId,
  conexionWhatsappId,
  clienteNumero,
  status,
  lastActivityAt,
}) {
  if (!SUPABASE_URL || !SUPABASE_KEY) {
    throw new Error("Supabase no configurado");
  }

  const clave = resolverClave({ usuarioId, conexionWhatsappId, clienteNumero });
  if (!clave) {
    throw new Error("Clave de flow_session inválida para Supabase");
  }

  const fields = {};
  if (status !== undefined) fields.status = status;
  if (lastActivityAt !== undefined) {
    fields.lastActivityAt = lastActivityAt;
  } else {
    fields.lastActivityAt = null;
  }

  const { patch } = construirPatch(fields);

  const res = await axios.patch(filtroClaveActiveOFinished(clave), patch, {
    headers: supabaseHeaders({
      Prefer: "return=representation",
    }),
    timeout: FLOW_SESSION_TIMEOUT_MS,
  });

  return Array.isArray(res.data) ? res.data.map(mapRow) : [];
}

/**
 * Actualiza por id de fila.
 */
async function actualizarFlowSessionPorId(id, fields = {}) {
  if (!SUPABASE_URL || !SUPABASE_KEY) {
    throw new Error("Supabase no configurado");
  }

  const sessionId = uuidValido(id);
  if (!sessionId) {
    throw new Error("id de flow_session inválido");
  }

  const { patch } = construirPatch(fields);

  const res = await axios.patch(
    `${SUPABASE_URL}/rest/v1/flow_sessions?id=eq.${encodeURIComponent(sessionId)}`,
    patch,
    {
      headers: supabaseHeaders({
        Prefer: "return=representation",
      }),
      timeout: FLOW_SESSION_TIMEOUT_MS,
    }
  );

  const updated = Array.isArray(res.data) ? res.data[0] : res.data;
  return mapRow(updated);
}

/**
 * Elimina por clave lead/línea (todas las filas que coincidan).
 */
async function eliminarFlowSession({ usuarioId, conexionWhatsappId, clienteNumero }) {
  if (!SUPABASE_URL || !SUPABASE_KEY) {
    throw new Error("Supabase no configurado");
  }

  const clave = resolverClave({ usuarioId, conexionWhatsappId, clienteNumero });
  if (!clave) {
    throw new Error("Clave de flow_session inválida para Supabase");
  }

  await axios.delete(
    `${SUPABASE_URL}/rest/v1/flow_sessions` +
      `?usuario_id=eq.${encodeURIComponent(clave.usuario_id)}` +
      `&conexion_whatsapp_id=eq.${encodeURIComponent(clave.conexion_whatsapp_id)}` +
      `&cliente_numero=eq.${encodeURIComponent(clave.cliente_numero)}`,
    {
      headers: supabaseHeaders(),
      timeout: FLOW_SESSION_TIMEOUT_MS,
    }
  );

  return true;
}

module.exports = {
  crearFlowSession,
  obtenerFlowSession,
  obtenerFlowSessionActiva,
  obtenerFlowSessionPorId,
  obtenerUltimaFlowSessionCanceladaSinFlujo,
  actualizarFlowSessionActiva,
  actualizarFlowSessionsActivas,
  actualizarFlowSessionsActiveOFinished,
  actualizarFlowSessionPorId,
  eliminarFlowSession,
  uuidValido,
};
