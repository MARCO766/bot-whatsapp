const axios = require("axios");
const { ESTADOS_SEGUIMIENTO } = require("./constants");
const { nowUtc, encodeTimestampFilter } = require("./timestamps");

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_KEY = process.env.SUPABASE_SECRET_KEY;

function headers(extra = {}) {
  return {
    apikey: SUPABASE_KEY,
    Authorization: `Bearer ${SUPABASE_KEY}`,
    "Content-Type": "application/json",
    ...extra,
  };
}

async function insertarProgramados(rows) {
  if (!rows.length) return [];

  const payload = rows;
  console.log("[SEGUIMIENTO_DEBUG] insert payload", payload);

  try {
    const response = await axios.post(
      `${SUPABASE_URL}/rest/v1/seguimientos_programados`,
      rows,
      {
        headers: headers({ Prefer: "return=representation" }),
      }
    );

    const data = response.data || [];
    console.log("[SEGUIMIENTO_DEBUG] insert result", { data, error: null });
    console.log("[SEGUIMIENTO] Supabase POST OK:", data.length, "fila(s)");
    return data;
  } catch (error) {
    const errBody = error.response?.data || error.message;
    console.log("[SEGUIMIENTO_DEBUG] insert result", {
      data: null,
      error: errBody,
    });
    console.error("[SEGUIMIENTO_DEBUG] insert error", {
      message: error?.message || null,
      status: error?.response?.status ?? null,
      code: error?.response?.data?.code ?? error?.code ?? null,
    });
    const detalle = errBody;
    console.error(
      "[SEGUIMIENTO] Supabase POST ERROR:",
      error.response?.status || "sin status",
      typeof detalle === "object" ? JSON.stringify(detalle) : detalle
    );
    throw error;
  }
}

function buildClaveDedupPaso(item) {
  return [
    item.usuario_id || "",
    item.cliente_numero || "",
    normalizarConexionId(item.conexion_whatsapp_id) || "",
    item.campana_id || "",
    String(item.paso_index ?? ""),
  ].join("|");
}

/** Worker: dedup/carrera solo dentro de la misma línea WhatsApp del lead. */
function filtrosDedupWorker(item) {
  const conexion = normalizarConexionId(item.conexion_whatsapp_id);
  if (!item.usuario_id || !item.cliente_numero || !conexion || !item.campana_id) {
    return null;
  }
  return `${filtrosClaveLead(item.cliente_numero, item.usuario_id, conexion)}&${filtrosLotePaso(item)}`;
}

function filtroEqCampo(campo, valor) {
  if (valor === null || valor === undefined || valor === "") {
    return `${campo}=is.null`;
  }
  return `${campo}=eq.${encodeURIComponent(valor)}`;
}

function normalizarConexionId(conexionWhatsappId) {
  if (conexionWhatsappId == null || String(conexionWhatsappId).trim() === "") {
    return null;
  }
  return String(conexionWhatsappId).trim();
}

/** Multi-número: siempre filtrar por línea explícita (nunca is.null ni mezclar A/B). */
function filtroConexionWhatsapp(conexionWhatsappId) {
  const conexion = normalizarConexionId(conexionWhatsappId);
  if (!conexion) {
    throw new Error(
      "filtroConexionWhatsapp requiere conexion_whatsapp_id (no consultar solo por cliente_numero)"
    );
  }
  return `&conexion_whatsapp_id=eq.${encodeURIComponent(conexion)}`;
}

function mensajeCoincideConexion(row, conexionWhatsappId) {
  const conexion = normalizarConexionId(conexionWhatsappId);
  const msgConn = normalizarConexionId(row?.conexion_whatsapp_id);
  if (!conexion || !msgConn) return false;
  return msgConn === conexion;
}

/** Seguimiento y contexto deben compartir la misma conexion_whatsapp_id (sin mezclar líneas). */
function seguimientoMismaConexion(seguimiento, conexionContexto) {
  const segConn = normalizarConexionId(seguimiento?.conexion_whatsapp_id);
  const ctxConn = normalizarConexionId(conexionContexto);
  if (!segConn || !ctxConn) return false;
  return segConn === ctxConn;
}

function filtrosClaveLead(numero, usuarioId, conexionWhatsappId) {
  const conexion = normalizarConexionId(conexionWhatsappId);
  if (!numero || !usuarioId || !conexion) {
    throw new Error(
      "filtrosClaveLead requiere cliente_numero, usuario_id y conexion_whatsapp_id"
    );
  }
  return (
    `cliente_numero=eq.${encodeURIComponent(numero)}` +
    filtroConexionWhatsapp(conexion) +
    `&usuario_id=eq.${encodeURIComponent(usuarioId)}`
  );
}

function logPendienteSeguimiento(origen, row) {
  console.log("[WORKER LISTAR PENDIENTES]", {
    origen,
    id: row.id,
    cliente_numero: row.cliente_numero,
    estado: row.estado,
    run_at: row.run_at,
    conexion_whatsapp_id: row.conexion_whatsapp_id || null,
    flujo_id: row.flujo_id || null,
    nodo_id: row.nodo_id || null,
  });
}

/** Deduplicación solo dentro del mismo lote (campana_id) y misma línea. */
async function existePasoEnviadoOProcesando(item, excludeId = null) {
  const filtros = filtrosDedupWorker(item);
  if (!filtros) return null;

  const estados = [
    ESTADOS_SEGUIMIENTO.ENVIADO,
    ESTADOS_SEGUIMIENTO.PROCESANDO,
  ].join(",");

  let url =
    `${SUPABASE_URL}/rest/v1/seguimientos_programados?estado=in.(${estados})` +
    `&${filtros}` +
    "&select=id,estado,conexion_whatsapp_id&limit=1";

  if (excludeId) {
    url += `&id=neq.${excludeId}`;
  }

  const response = await axios.get(url, { headers: headers() });
  const row = (response.data || [])[0] || null;
  if (!row || !seguimientoMismaConexion(item, item.conexion_whatsapp_id)) {
    return null;
  }
  return row;
}

function filtrosLotePaso(item) {
  return (
    `campana_id=eq.${item.campana_id}` +
    `&paso_index=eq.${item.paso_index}`
  );
}

/** Tras reservar: solo una fila en "procesando" por lead+línea+lote+paso. */
async function esUnicoProcesandoEnClave(item) {
  const filtros = filtrosDedupWorker(item);
  if (!filtros) return true;

  const response = await axios.get(
    `${SUPABASE_URL}/rest/v1/seguimientos_programados?estado=eq.${ESTADOS_SEGUIMIENTO.PROCESANDO}&${filtros}&select=id,conexion_whatsapp_id&order=id.asc&limit=1`,
    { headers: headers() }
  );
  const primero = (response.data || [])[0];
  if (!primero || !seguimientoMismaConexion(item, item.conexion_whatsapp_id)) {
    return true;
  }
  return primero.id === item.id;
}

async function cancelarPendientesDuplicadosClave(item, exceptId) {
  const filtros = filtrosDedupWorker(item);
  if (!filtros) return;

  const url =
    `${SUPABASE_URL}/rest/v1/seguimientos_programados?estado=eq.${ESTADOS_SEGUIMIENTO.PENDIENTE}&${filtros}&id=neq.${exceptId}`;

  await axios.patch(
    url,
    {
      estado: ESTADOS_SEGUIMIENTO.CANCELADO,
      cancelado_en: nowUtc(),
      actualizado_en: nowUtc(),
      error_detalle: "Duplicado: paso ya reservado para envío (mismo lote)",
    },
    { headers: headers({ Prefer: "return=minimal" }) }
  );
}

/** Reserva atómica pendiente → procesando. Devuelve la fila solo si el PATCH afectó 1 registro. */
async function reservarPasoParaEnvio(id) {
  const response = await axios.patch(
    `${SUPABASE_URL}/rest/v1/seguimientos_programados?id=eq.${id}&estado=eq.${ESTADOS_SEGUIMIENTO.PENDIENTE}`,
    {
      estado: ESTADOS_SEGUIMIENTO.PROCESANDO,
      actualizado_en: nowUtc(),
    },
    { headers: headers({ Prefer: "return=representation" }) }
  );

  const row = (response.data || [])[0] || null;
  if (row) {
    console.log("[WORKER_RESERVA_TRACE]", {
      id: row.id,
      conexion_whatsapp_id_reservado: row.conexion_whatsapp_id ?? null,
      estado_reservado: row.estado ?? null,
      keys_en_respuesta: Object.keys(row),
    });
  }
  return row;
}

const SELECT_SEGUIMIENTO_WORKER =
  "id,cliente_numero,usuario_id,conexion_whatsapp_id,estado,run_at,creado_en,campana_id,paso_index,paso_id,mensaje_tipo,mensaje_payload,solo_si_no_respondio,detener_si_responde,checkpoint_at,flujo_id,nodo_id";

async function obtenerSeguimientoPorId(id) {
  const response = await axios.get(
    `${SUPABASE_URL}/rest/v1/seguimientos_programados?id=eq.${encodeURIComponent(id)}&select=${SELECT_SEGUIMIENTO_WORKER}`,
    { headers: headers() }
  );
  return response.data?.[0] || null;
}

async function obtenerPendientesVencidos(limite = 40) {
  const ahora = new Date();
  const ahoraEncoded = encodeTimestampFilter(ahora);

  const response = await axios.get(
    `${SUPABASE_URL}/rest/v1/seguimientos_programados?estado=eq.${ESTADOS_SEGUIMIENTO.PENDIENTE}&run_at=lte.${ahoraEncoded}&order=run_at.asc&limit=${limite}&select=${SELECT_SEGUIMIENTO_WORKER}`,
    { headers: headers() }
  );

  const pendientes = response.data || [];

  if (pendientes.length) {
    console.log("[WORKER LISTAR PENDIENTES] vencidos total:", pendientes.length);
    pendientes.forEach((row) => logPendienteSeguimiento("VENCIDOS", row));
  }

  if (!pendientes.length) {
    try {
      const diag = await axios.get(
        `${SUPABASE_URL}/rest/v1/seguimientos_programados?order=creado_en.desc&limit=5&select=id,estado,run_at,enviado_en,cancelado_en,usuario_id,cliente_numero,error_detalle`,
        { headers: headers() }
      );
      console.log("[SEGUIMIENTO_WORKER_DEBUG] 0 pendientes — filtros worker:", {
        estado_requerido: ESTADOS_SEGUIMIENTO.PENDIENTE,
        run_at_lte: ahora.toISOString(),
        run_at_filtro_encoded: ahoraEncoded,
        ultimas_5_filas: diag.data || [],
      });
    } catch (diagErr) {
      console.log("[SEGUIMIENTO_WORKER_DEBUG] 0 pendientes — no se pudo diagnosticar:", diagErr.message);
    }
  }

  return pendientes;
}

function payloadActualizarEstado(estado, extra = {}) {
  const payload = {
    estado,
    actualizado_en: nowUtc(),
    ...extra,
  };

  if (estado === ESTADOS_SEGUIMIENTO.ENVIADO && payload.enviado_en == null) {
    payload.enviado_en = nowUtc();
  }
  if (estado === ESTADOS_SEGUIMIENTO.CANCELADO && payload.cancelado_en == null) {
    payload.cancelado_en = nowUtc();
  }
  if (estado === ESTADOS_SEGUIMIENTO.RESPONDIDO && payload.respondido_en == null) {
    payload.respondido_en = nowUtc();
  }

  return payload;
}

async function actualizarEstado(id, estado, extra = {}) {
  await axios.patch(
    `${SUPABASE_URL}/rest/v1/seguimientos_programados?id=eq.${id}`,
    payloadActualizarEstado(estado, extra),
    { headers: headers({ Prefer: "return=minimal" }) }
  );
}

/**
 * UPDATE condicional: solo si el registro está en estadosDesde.
 * Devuelve la fila o null si la reserva ya no coincide.
 */
async function actualizarEstadoSiEn(id, estado, estadosDesde = [], extra = {}) {
  const desde = (estadosDesde || [])
    .map((item) => (item != null ? String(item).trim() : ""))
    .filter(Boolean);
  if (!id || !desde.length) return null;

  const filtroEstado =
    desde.length === 1
      ? `estado=eq.${encodeURIComponent(desde[0])}`
      : `estado=in.(${desde.map((item) => encodeURIComponent(item)).join(",")})`;

  const response = await axios.patch(
    `${SUPABASE_URL}/rest/v1/seguimientos_programados?id=eq.${encodeURIComponent(id)}&${filtroEstado}`,
    payloadActualizarEstado(estado, extra),
    { headers: headers({ Prefer: "return=representation" }) }
  );

  return (response.data || [])[0] || null;
}

async function cancelarCampana(campanaId, estado, motivo, opts = {}) {
  const ahora = nowUtc();
  const campoFecha =
    estado === ESTADOS_SEGUIMIENTO.RESPONDIDO ? "respondido_en" : "cancelado_en";
  const conexion = normalizarConexionId(opts.conexionWhatsappId);
  const clienteNumero =
    opts.clienteNumero != null ? String(opts.clienteNumero).trim() : "";
  const usuarioId =
    opts.usuarioId != null ? String(opts.usuarioId).trim() : "";

  if (!conexion || !clienteNumero || !usuarioId) {
    console.warn("[SEGUIMIENTO_MULTI] cancelarCampana omitido — requiere linea+cliente+usuario", {
      campana_id: campanaId,
      conexion_whatsapp_id: conexion ?? null,
      cliente_numero: clienteNumero || null,
      usuario_id: usuarioId || null,
    });
    return;
  }

  let url =
    `${SUPABASE_URL}/rest/v1/seguimientos_programados?campana_id=eq.${campanaId}` +
    `&estado=in.(${ESTADOS_SEGUIMIENTO.PENDIENTE},${ESTADOS_SEGUIMIENTO.PROCESANDO})` +
    `&${filtrosClaveLead(clienteNumero, usuarioId, conexion)}`;

  await axios.patch(
    url,
    {
      estado,
      actualizado_en: ahora,
      [campoFecha]: ahora,
      error_detalle: motivo || null,
    },
    { headers: headers({ Prefer: "return=minimal" }) }
  );
}

async function cancelarPendientesCliente(
  numero,
  usuarioId,
  estado,
  motivo,
  opts = {}
) {
  const conexion = normalizarConexionId(opts.conexionWhatsappId);
  if (!conexion) {
    console.warn(
      "[SEGUIMIENTO_MULTI] cancelarPendientesCliente omitido — sin conexion_whatsapp_id",
      { cliente_numero: numero, usuario_id: usuarioId }
    );
    return;
  }

  const ahora = nowUtc();
  const campoFecha =
    estado === ESTADOS_SEGUIMIENTO.RESPONDIDO ? "respondido_en" : "cancelado_en";

  let url =
    `${SUPABASE_URL}/rest/v1/seguimientos_programados?${filtrosClaveLead(numero, usuarioId, conexion)}` +
    `&estado=in.(${ESTADOS_SEGUIMIENTO.PENDIENTE},${ESTADOS_SEGUIMIENTO.PROCESANDO})&detener_si_responde=eq.true`;

  if (opts.creadoAntesDe) {
    url += `&creado_en=lt.${encodeTimestampFilter(opts.creadoAntesDe)}`;
  }

  await axios.patch(
    url,
    {
      estado,
      actualizado_en: ahora,
      [campoFecha]: ahora,
      error_detalle: motivo || null,
    },
    { headers: headers({ Prefer: "return=minimal" }) }
  );
}

async function cancelarSeguimientosPendientesPorRemarketing({
  usuarioId,
  clienteNumero,
  conexionWhatsappId,
}) {
  const usuario = usuarioId != null ? String(usuarioId).trim() : "";
  const cliente = clienteNumero != null ? String(clienteNumero).trim() : "";
  const conexion = normalizarConexionId(conexionWhatsappId);

  if (!usuario || !cliente || !conexion) return 0;

  const ahora = nowUtc();
  const response = await axios.patch(
    `${SUPABASE_URL}/rest/v1/seguimientos_programados?` +
      `${filtrosClaveLead(cliente, usuario, conexion)}` +
      `&estado=in.(${ESTADOS_SEGUIMIENTO.PENDIENTE},${ESTADOS_SEGUIMIENTO.PROCESANDO})`,
    {
      estado: ESTADOS_SEGUIMIENTO.CANCELADO,
      cancelado_en: ahora,
      actualizado_en: ahora,
      error_detalle: "RM24H enviado",
    },
    { headers: headers({ Prefer: "return=representation" }) }
  );

  return (response.data || []).length;
}

async function clienteRespondioDespues(
  numero,
  usuarioId,
  checkpointAt,
  fallbackAt = null,
  conexionWhatsappId = null
) {
  const umbral =
    checkpointAt != null && String(checkpointAt).trim() !== ""
      ? checkpointAt
      : fallbackAt;
  if (!umbral || !numero || !usuarioId) return false;

  const conexion = normalizarConexionId(conexionWhatsappId);
  if (!conexion) {
    console.log(
      `[SEGUIMIENTO_MULTI] clienteRespondioDespues omitido (sin conexion_whatsapp_id) cliente_numero=${numero}`
    );
    return false;
  }

  const checkpointEncoded = encodeTimestampFilter(umbral);

  const url =
    `${SUPABASE_URL}/rest/v1/mensajes?${filtrosClaveLead(numero, usuarioId, conexion)}` +
    `&direccion=eq.entrante&creado_en=gt.${checkpointEncoded}&select=id,creado_en,conexion_whatsapp_id&order=creado_en.asc&limit=5`;

  const response = await axios.get(url, { headers: headers() });
  const filas = (response.data || []).filter((row) =>
    mensajeCoincideConexion(row, conexion)
  );
  const mensaje = filas[0] || null;
  const hay = Boolean(mensaje);

  console.log(
    `[SEGUIMIENTO_MULTI] clienteRespondioDespues cliente_numero=${numero} usuario_id=${usuarioId} conexion_whatsapp_id=${conexion} checkpoint_at=${umbral} hay_respuesta=${hay} mensaje_id=${mensaje?.id ?? null} mensaje_conexion=${mensaje?.conexion_whatsapp_id ?? null}`
  );

  return hay;
}

/** Cancelación: solo mensajes de la misma línea que el seguimiento programado. */
async function leadRespondioParaSeguimiento(seguimiento, conexionMensajeEntrante = null) {
  if (!seguimiento?.cliente_numero || !seguimiento?.usuario_id) return false;

  if (!seguimientoMismaConexion(seguimiento, conexionMensajeEntrante)) {
    console.log(
      `[SEGUIMIENTO_MULTI] leadRespondioParaSeguimiento omitido seguimiento_id=${seguimiento.id} seg_conexion=${seguimiento.conexion_whatsapp_id ?? null} mensaje_conexion=${conexionMensajeEntrante ?? null}`
    );
    return false;
  }

  const conexionSeg = normalizarConexionId(seguimiento.conexion_whatsapp_id);
  if (!conexionSeg) return false;

  const checkpoint = seguimiento.checkpoint_at;
  return clienteRespondioDespues(
    seguimiento.cliente_numero,
    seguimiento.usuario_id,
    checkpoint || null,
    checkpoint ? null : seguimiento.creado_en,
    conexionSeg
  );
}

async function listarPendientesRespondibles(
  numero,
  usuarioId,
  limite = 100,
  conexionWhatsappId = null
) {
  if (!numero || !usuarioId) return [];

  const conexion = normalizarConexionId(conexionWhatsappId);
  if (!conexion) {
    console.warn(
      "[SEGUIMIENTO_MULTI] listarPendientesRespondibles omitido — sin conexion_whatsapp_id",
      { cliente_numero: numero, usuario_id: usuarioId }
    );
    return [];
  }

  let url =
    `${SUPABASE_URL}/rest/v1/seguimientos_programados?${filtrosClaveLead(numero, usuarioId, conexion)}` +
    `&estado=in.(${ESTADOS_SEGUIMIENTO.PENDIENTE},${ESTADOS_SEGUIMIENTO.PROCESANDO})` +
    `&or=(solo_si_no_respondio.eq.true,detener_si_responde.eq.true)` +
    `&order=creado_en.asc&limit=${limite}&select=*`;

  const response = await axios.get(url, { headers: headers() });
  const rows = (response.data || []).filter((row) =>
    seguimientoMismaConexion(row, conexion)
  );

  if (rows.length) {
    console.log(
      `[WORKER LISTAR PENDIENTES] respondibles total=${rows.length} cliente_numero=${numero} conexion_whatsapp_id=${conexion}`
    );
    rows.forEach((row) => logPendienteSeguimiento("RESPONDIBLES", row));
  }

  return rows;
}

async function listarPorCliente(numero, usuarioId, limite = 50, conexionWhatsappId = null) {
  const conexion = normalizarConexionId(conexionWhatsappId);
  if (!conexion) {
    console.warn(
      "[SEGUIMIENTO_MULTI] listarPorCliente omitido — sin conexion_whatsapp_id",
      { cliente_numero: numero, usuario_id: usuarioId }
    );
    return [];
  }

  const response = await axios.get(
    `${SUPABASE_URL}/rest/v1/seguimientos_programados?${filtrosClaveLead(numero, usuarioId, conexion)}&order=creado_en.desc&limit=${limite}&select=*`,
    { headers: headers() }
  );

  return (response.data || []).filter((row) => seguimientoMismaConexion(row, conexion));
}

async function listarPorNodo(flujoId, nodoId, usuarioId, limite = 30) {
  const response = await axios.get(
    `${SUPABASE_URL}/rest/v1/seguimientos_programados?flujo_id=eq.${flujoId}&nodo_id=eq.${nodoId}&usuario_id=eq.${usuarioId}&order=creado_en.desc&limit=${limite}&select=*`,
    { headers: headers() }
  );

  return response.data || [];
}

/** Estados activos cancelables al reemplazar por otra línea (cross-line). */
const ESTADOS_ACTIVOS_CANCELABLES_CROSS_LINE = [
  ESTADOS_SEGUIMIENTO.PENDIENTE,
  "programado",
  "reintentando",
  "activo",
  ESTADOS_SEGUIMIENTO.PROCESANDO,
];

async function patchCancelacionConMotivoOpcional(url, motivo) {
  const ahora = nowUtc();
  const base = {
    estado: ESTADOS_SEGUIMIENTO.CANCELADO,
    actualizado_en: ahora,
    cancelado_en: ahora,
    error_detalle: motivo || null,
  };

  try {
    return await axios.patch(url, { ...base, cancel_reason: motivo || null }, {
      headers: headers({ Prefer: "return=representation" }),
    });
  } catch (err) {
    const msg = String(err.response?.data?.message || err.message || "");
    if (msg.includes("cancel_reason")) {
      return await axios.patch(url, base, {
        headers: headers({ Prefer: "return=representation" }),
      });
    }
    throw err;
  }
}

/**
 * Al programar en línea nueva: cancela seguimientos activos del mismo flujo/nodo en otras líneas.
 */
async function cancelarActivosOtrasConexiones({
  usuarioId,
  numero,
  flujoId,
  nodoId,
  conexionWhatsappId,
  motivo = "cross_line_replaced",
}) {
  const conexionNueva = normalizarConexionId(conexionWhatsappId);
  const cliente = numero != null ? String(numero).trim() : "";
  const usuario = usuarioId != null ? String(usuarioId).trim() : "";

  if (!conexionNueva || !cliente || !usuario || !nodoId) {
    return { cancelados: 0, filas: [] };
  }

  const estados = ESTADOS_ACTIVOS_CANCELABLES_CROSS_LINE.join(",");

  const url =
    `${SUPABASE_URL}/rest/v1/seguimientos_programados?` +
    `cliente_numero=eq.${encodeURIComponent(cliente)}` +
    `&usuario_id=eq.${encodeURIComponent(usuario)}` +
    `&${filtroEqCampo("flujo_id", flujoId)}` +
    `&nodo_id=eq.${encodeURIComponent(nodoId)}` +
    `&conexion_whatsapp_id=not.is.null` +
    `&conexion_whatsapp_id=neq.${encodeURIComponent(conexionNueva)}` +
    `&estado=in.(${estados})`;

  try {
    const response = await patchCancelacionConMotivoOpcional(url, motivo);
    const filas = response.data || [];
    return { cancelados: filas.length, filas };
  } catch (error) {
    console.log(
      "[SEG_CROSS_LINE_CANCEL] error cancelando otras líneas:",
      error.response?.data || error.message
    );
    throw error;
  }
}

/**
 * Mismo lead + flujo + nodo + paso en otra línea WhatsApp (diagnóstico A+B).
 * No filtra por conexion_whatsapp_id de la clave lead.
 */
async function listarMismoPasoOtraConexion({
  numero,
  usuarioId,
  conexionWhatsappId,
  flujoId,
  nodoId,
  pasoIndex,
}) {
  const conexionNueva = normalizarConexionId(conexionWhatsappId);
  if (!numero || !usuarioId || !conexionNueva || !nodoId || pasoIndex == null) {
    return [];
  }

  const estados = [
    ESTADOS_SEGUIMIENTO.PENDIENTE,
    ESTADOS_SEGUIMIENTO.PROCESANDO,
    ESTADOS_SEGUIMIENTO.ENVIADO,
  ].join(",");

  const url =
    `${SUPABASE_URL}/rest/v1/seguimientos_programados?` +
    `cliente_numero=eq.${encodeURIComponent(numero)}` +
    `&usuario_id=eq.${encodeURIComponent(usuarioId)}` +
    `&${filtroEqCampo("flujo_id", flujoId)}` +
    `&nodo_id=eq.${encodeURIComponent(nodoId)}` +
    `&paso_index=eq.${pasoIndex}` +
    `&estado=in.(${estados})` +
    `&conexion_whatsapp_id=neq.${encodeURIComponent(conexionNueva)}` +
    `&select=id,campana_id,estado,conexion_whatsapp_id,run_at,creado_en,enviado_en` +
    `&order=creado_en.desc&limit=5`;

  try {
    const response = await axios.get(url, { headers: headers() });
    return (response.data || []).filter(
      (row) => normalizarConexionId(row.conexion_whatsapp_id) !== conexionNueva
    );
  } catch (error) {
    console.log(
      "[SEGUIMIENTO_CROSS_LINE] error consultando paso en otra línea:",
      error.response?.data || error.message
    );
    return [];
  }
}

/** Campaña activa (pendiente/procesando) para la misma clave de programación. */
async function obtenerCampanaActivaProgramacion({
  numero,
  usuarioId,
  conexionWhatsappId,
  flujoId,
  nodoId,
}) {
  const conexion = normalizarConexionId(conexionWhatsappId);
  if (!numero || !usuarioId || !conexion || !nodoId) {
    return null;
  }

  const estadosActivos = [
    ESTADOS_SEGUIMIENTO.PENDIENTE,
    ESTADOS_SEGUIMIENTO.PROCESANDO,
  ].join(",");

  const url =
    `${SUPABASE_URL}/rest/v1/seguimientos_programados?` +
    `${filtrosClaveLead(numero, usuarioId, conexion)}` +
    `&${filtroEqCampo("flujo_id", flujoId)}` +
    `&nodo_id=eq.${encodeURIComponent(nodoId)}` +
    `&estado=in.(${estadosActivos})` +
    `&select=campana_id,estado,conexion_whatsapp_id` +
    `&order=creado_en.desc&limit=1`;

  try {
    const response = await axios.get(url, { headers: headers() });
    const row = (response.data || [])[0] || null;
    if (!row || !seguimientoMismaConexion(row, conexion)) {
      return null;
    }
    return {
      campana_id: row.campana_id,
      estado: row.estado,
    };
  } catch (error) {
    console.log(
      "[SEGUIMIENTO_DEDUP_PROGRAMACION] error consultando campaña activa:",
      error.response?.data || error.message
    );
    return null;
  }
}

module.exports = {
  normalizarConexionId,
  seguimientoMismaConexion,
  insertarProgramados,
  buildClaveDedupPaso,
  existePasoEnviadoOProcesando,
  esUnicoProcesandoEnClave,
  cancelarPendientesDuplicadosClave,
  reservarPasoParaEnvio,
  obtenerSeguimientoPorId,
  obtenerPendientesVencidos,
  actualizarEstado,
  actualizarEstadoSiEn,
  cancelarCampana,
  cancelarPendientesCliente,
  cancelarSeguimientosPendientesPorRemarketing,
  clienteRespondioDespues,
  leadRespondioParaSeguimiento,
  listarPendientesRespondibles,
  listarPorCliente,
  listarPorNodo,
  obtenerCampanaActivaProgramacion,
  listarMismoPasoOtraConexion,
  cancelarActivosOtrasConexiones,
};
