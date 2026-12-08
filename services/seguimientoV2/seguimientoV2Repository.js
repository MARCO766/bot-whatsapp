const axios = require("axios");
const {
  ESTADOS_SEGUIMIENTO_V2,
  ESTADOS_ACTIVOS_V2,
  FAMILIA_SEGUIMIENTO_CRM_V2,
  FAMILIA_REMARKETING,
} = require("./constants");
const { nowUtc, encodeTimestampFilter } = require("./timestamps");

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_KEY = process.env.SUPABASE_SECRET_KEY;

const TABLA = "seguimientos_v2";
const TABLA_LOGS = "seguimientos_v2_logs";

const SELECT_WORKER =
  "id,usuario_id,conexion_whatsapp_id,cliente_numero,flujo_id,nodo_id,campana_id,paso_index,paso_id,tipo,contenido,media_url,media_type,media_filename,estado,run_at,checkpoint_at,cancelar_si_responde,familia,created_at,updated_at";

function headers(extra = {}) {
  return {
    apikey: SUPABASE_KEY,
    Authorization: `Bearer ${SUPABASE_KEY}`,
    "Content-Type": "application/json",
    ...extra,
  };
}

function normalizarConexionId(conexionWhatsappId) {
  if (conexionWhatsappId == null || String(conexionWhatsappId).trim() === "") {
    return null;
  }
  return String(conexionWhatsappId).trim();
}

function filtroConexionWhatsapp(conexionWhatsappId) {
  const conexion = normalizarConexionId(conexionWhatsappId);
  if (!conexion) {
    throw new Error(
      "filtroConexionWhatsapp requiere conexion_whatsapp_id (clave triple)"
    );
  }
  return `&conexion_whatsapp_id=eq.${encodeURIComponent(conexion)}`;
}

function filtrosClaveTriple({ usuarioId, numero, conexionWhatsappId }) {
  const conexion = normalizarConexionId(conexionWhatsappId);
  const cliente = numero != null ? String(numero).trim() : "";
  const usuario = usuarioId != null ? String(usuarioId).trim() : "";

  if (!usuario || !cliente || !conexion) {
    throw new Error(
      "filtrosClaveTriple requiere usuarioId, numero y conexionWhatsappId"
    );
  }

  return (
    `usuario_id=eq.${encodeURIComponent(usuario)}` +
    `&cliente_numero=eq.${encodeURIComponent(cliente)}` +
    filtroConexionWhatsapp(conexion)
  );
}

function filtroEqCampo(campo, valor) {
  if (valor === null || valor === undefined || valor === "") {
    return `${campo}=is.null`;
  }
  return `${campo}=eq.${encodeURIComponent(valor)}`;
}

async function insertarPasos(rows) {
  if (!rows.length) return [];

  const response = await axios.post(
    `${SUPABASE_URL}/rest/v1/${TABLA}`,
    rows,
    { headers: headers({ Prefer: "return=representation" }) }
  );

  return response.data || [];
}

async function obtenerPendientesVencidos({ limite = 40 } = {}) {
  const ahoraEncoded = encodeTimestampFilter(new Date());

  const response = await axios.get(
    `${SUPABASE_URL}/rest/v1/${TABLA}?estado=eq.${ESTADOS_SEGUIMIENTO_V2.PENDIENTE}` +
      `&run_at=lte.${ahoraEncoded}` +
      `&order=run_at.asc&limit=${limite}&select=${SELECT_WORKER}`,
    { headers: headers() }
  );

  return response.data || [];
}

async function reservarParaEnvio(id) {
  const response = await axios.patch(
    `${SUPABASE_URL}/rest/v1/${TABLA}?id=eq.${encodeURIComponent(id)}` +
      `&estado=eq.${ESTADOS_SEGUIMIENTO_V2.PENDIENTE}`,
    {
      estado: ESTADOS_SEGUIMIENTO_V2.PROCESANDO,
      updated_at: nowUtc(),
    },
    { headers: headers({ Prefer: "return=representation" }) }
  );

  return (response.data || [])[0] || null;
}

function payloadActualizarEstadoV2(estado, extra = {}) {
  const payload = {
    estado,
    updated_at: nowUtc(),
    ...extra,
  };

  if (estado === ESTADOS_SEGUIMIENTO_V2.ENVIADO && payload.enviado_en == null) {
    payload.enviado_en = nowUtc();
  }
  if (estado === ESTADOS_SEGUIMIENTO_V2.CANCELADO && payload.cancelado_en == null) {
    payload.cancelado_en = nowUtc();
  }
  if (estado === ESTADOS_SEGUIMIENTO_V2.RESPONDIDO && payload.respondido_en == null) {
    payload.respondido_en = nowUtc();
  }

  return payload;
}

async function actualizarEstado(id, estado, extra = {}) {
  await axios.patch(
    `${SUPABASE_URL}/rest/v1/${TABLA}?id=eq.${encodeURIComponent(id)}`,
    payloadActualizarEstadoV2(estado, extra),
    { headers: headers({ Prefer: "return=minimal" }) }
  );
}

/**
 * UPDATE condicional V2: solo si el registro está en estadosDesde.
 * Devuelve la fila o null si no hubo match.
 */
async function actualizarEstadoSiEn(id, estado, estadosDesde = [], extra = {}) {
  const desde = (estadosDesde || [])
    .map((e) => (e != null ? String(e).trim() : ""))
    .filter(Boolean);
  if (!id || !desde.length) return null;

  const filtroEstado =
    desde.length === 1
      ? `estado=eq.${encodeURIComponent(desde[0])}`
      : `estado=in.(${desde.map((e) => encodeURIComponent(e)).join(",")})`;

  const response = await axios.patch(
    `${SUPABASE_URL}/rest/v1/${TABLA}?id=eq.${encodeURIComponent(id)}&${filtroEstado}`,
    payloadActualizarEstadoV2(estado, extra),
    { headers: headers({ Prefer: "return=representation" }) }
  );

  return (response.data || [])[0] || null;
}

async function listarPorCampana(campanaId) {
  const response = await axios.get(
    `${SUPABASE_URL}/rest/v1/${TABLA}?campana_id=eq.${encodeURIComponent(campanaId)}` +
      `&order=paso_index.asc&select=${SELECT_WORKER}`,
    { headers: headers() }
  );

  return response.data || [];
}

async function listarPendientesPorClaveTriple({
  usuarioId,
  numero,
  conexionWhatsappId,
  limite = 100,
} = {}) {
  const conexion = normalizarConexionId(conexionWhatsappId);
  if (!usuarioId || !numero || !conexion) {
    return [];
  }

  const estados = ESTADOS_ACTIVOS_V2.join(",");

  const response = await axios.get(
    `${SUPABASE_URL}/rest/v1/${TABLA}?${filtrosClaveTriple({
      usuarioId,
      numero,
      conexionWhatsappId: conexion,
    })}` +
      `&estado=in.(${estados})` +
      `&order=run_at.asc&limit=${limite}&select=${SELECT_WORKER}`,
    { headers: headers() }
  );

  return response.data || [];
}

async function cancelarCampana(campanaId, clave = {}) {
  const conexion = normalizarConexionId(clave.conexionWhatsappId);
  const clienteNumero =
    clave.numero != null ? String(clave.numero).trim() : "";
  const usuarioId =
    clave.usuarioId != null ? String(clave.usuarioId).trim() : "";

  if (!campanaId || !conexion || !clienteNumero || !usuarioId) {
    console.warn("[SEG_V2] cancelarCampana omitido — requiere campanaId + clave triple", {
      campana_id: campanaId ?? null,
      usuario_id: usuarioId || null,
      cliente_numero: clienteNumero || null,
      conexion_whatsapp_id: conexion ?? null,
    });
    return 0;
  }

  const estado = clave.estado || ESTADOS_SEGUIMIENTO_V2.CANCELADO;
  const ahora = nowUtc();
  const campoFecha =
    estado === ESTADOS_SEGUIMIENTO_V2.RESPONDIDO ? "respondido_en" : "cancelado_en";

  const estadosCancelables = ESTADOS_ACTIVOS_V2.join(",");

  const response = await axios.patch(
    `${SUPABASE_URL}/rest/v1/${TABLA}?campana_id=eq.${encodeURIComponent(campanaId)}` +
      `&estado=in.(${estadosCancelables})` +
      `&${filtrosClaveTriple({ usuarioId, numero: clienteNumero, conexionWhatsappId: conexion })}`,
    {
      estado,
      updated_at: ahora,
      [campoFecha]: ahora,
      error_detalle: clave.motivo || null,
    },
    { headers: headers({ Prefer: "return=representation" }) }
  );

  return (response.data || []).length;
}

async function insertarLog({
  seguimientoId,
  usuarioId,
  conexionWhatsappId,
  numero,
  evento,
  detalle = {},
}) {
  const conexion = normalizarConexionId(conexionWhatsappId);
  const cliente = numero != null ? String(numero).trim() : "";
  const usuario = usuarioId != null ? String(usuarioId).trim() : "";

  if (!seguimientoId || !usuario || !cliente || !conexion || !evento) {
    throw new Error(
      "insertarLog requiere seguimientoId, usuarioId, conexionWhatsappId, numero y evento"
    );
  }

  const response = await axios.post(
    `${SUPABASE_URL}/rest/v1/${TABLA_LOGS}`,
    {
      seguimiento_id: seguimientoId,
      usuario_id: usuario,
      conexion_whatsapp_id: conexion,
      cliente_numero: cliente,
      evento: String(evento),
      detalle: detalle && typeof detalle === "object" ? detalle : {},
    },
    { headers: headers({ Prefer: "return=representation" }) }
  );

  return (response.data || [])[0] || null;
}

async function obtenerPorId(id) {
  if (!id) return null;

  const response = await axios.get(
    `${SUPABASE_URL}/rest/v1/${TABLA}?id=eq.${encodeURIComponent(id)}` +
      `&select=${SELECT_WORKER}&limit=1`,
    { headers: headers() }
  );

  return (response.data || [])[0] || null;
}

async function cancelarPasosPorIds(ids = []) {
  const idsValidos = (ids || [])
    .map((id) => (id != null ? String(id).trim() : ""))
    .filter(Boolean);

  if (!idsValidos.length) {
    return [];
  }

  const ahora = nowUtc();
  const estadosCancelables = ESTADOS_ACTIVOS_V2.join(",");
  const idFilter = idsValidos.map((id) => encodeURIComponent(id)).join(",");

  const response = await axios.patch(
    `${SUPABASE_URL}/rest/v1/${TABLA}?id=in.(${idFilter})` +
      `&estado=in.(${estadosCancelables})` +
      `&cancelar_si_responde=eq.true`,
    {
      estado: ESTADOS_SEGUIMIENTO_V2.RESPONDIDO,
      respondido_en: ahora,
      cancelado_en: ahora,
      error_detalle: "lead_respondio",
      updated_at: ahora,
    },
    { headers: headers({ Prefer: "return=representation" }) }
  );

  return response.data || [];
}

function familiaDeConsulta(familia) {
  return familia === FAMILIA_REMARKETING
    ? FAMILIA_REMARKETING
    : FAMILIA_SEGUIMIENTO_CRM_V2;
}

async function obtenerCampanaActiva({
  usuarioId,
  numero,
  conexionWhatsappId,
  flujoId,
  nodoId,
  familia,
}) {
  const conexion = normalizarConexionId(conexionWhatsappId);
  const cliente = numero != null ? String(numero).trim() : "";
  const usuario = usuarioId != null ? String(usuarioId).trim() : "";
  const familiaFiltro = familiaDeConsulta(familia);

  if (!usuario || !cliente || !conexion || !nodoId) {
    return null;
  }

  const estadosActivos = ESTADOS_ACTIVOS_V2.join(",");

  const url =
    `${SUPABASE_URL}/rest/v1/${TABLA}?` +
    `${filtrosClaveTriple({ usuarioId: usuario, numero: cliente, conexionWhatsappId: conexion })}` +
    `&${filtroEqCampo("flujo_id", flujoId)}` +
    `&nodo_id=eq.${encodeURIComponent(nodoId)}` +
    `&familia=eq.${encodeURIComponent(familiaFiltro)}` +
    `&estado=in.(${estadosActivos})` +
    `&select=campana_id,estado,conexion_whatsapp_id,familia,created_at` +
    `&order=created_at.desc&limit=1`;

  const response = await axios.get(url, { headers: headers() });
  const row = (response.data || [])[0] || null;

  if (!row) return null;

  const rowConn = normalizarConexionId(row.conexion_whatsapp_id);
  if (rowConn !== conexion) return null;

  return {
    campana_id: row.campana_id,
    estado: row.estado,
    conexion_whatsapp_id: rowConn,
    familia: row.familia || familiaFiltro,
  };
}

/**
 * Cancela Remarketing CRM de una sola clave que sigue pendiente o en
 * procesamiento y que Meta todavía no aceptó. No toca otras familias
 * ni filas enviado, fallido, respondido o cancelado.
 */
async function cancelarRemarketingActivoPorClave({
  usuarioId,
  numero,
  conexionWhatsappId,
  motivo = "resetbot",
} = {}) {
  const conexion = normalizarConexionId(conexionWhatsappId);
  const cliente = numero != null ? String(numero).trim() : "";
  const usuario = usuarioId != null ? String(usuarioId).trim() : "";

  if (!usuario || !cliente || !conexion) {
    return [];
  }

  const ahora = nowUtc();
  const estados = ESTADOS_ACTIVOS_V2.join(",");
  const response = await axios.patch(
    `${SUPABASE_URL}/rest/v1/${TABLA}?` +
      `${filtrosClaveTriple({
        usuarioId: usuario,
        numero: cliente,
        conexionWhatsappId: conexion,
      })}` +
      `&familia=eq.${encodeURIComponent(FAMILIA_REMARKETING)}` +
      `&estado=in.(${estados})` +
      `&meta_message_id=is.null`,
    {
      estado: ESTADOS_SEGUIMIENTO_V2.CANCELADO,
      cancelado_en: ahora,
      updated_at: ahora,
      error_detalle: motivo || "resetbot",
    },
    { headers: headers({ Prefer: "return=representation" }) }
  );

  return (response.data || []).filter(
    (row) =>
      String(row.familia || "") === FAMILIA_REMARKETING &&
      String(row.usuario_id || "") === usuario &&
      String(row.cliente_numero || "") === cliente &&
      normalizarConexionId(row.conexion_whatsapp_id) === conexion &&
      (row.meta_message_id == null || String(row.meta_message_id).trim() === "")
  );
}

/**
 * Cancela solo los ids de Remarketing recién insertados de esta clave.
 * No toca otras familias ni filas que ya no están pendientes o en proceso.
 */
async function cancelarRemarketingPorIds({
  ids,
  usuarioId,
  numero,
  conexionWhatsappId,
  motivo = "resetbot",
} = {}) {
  const idsValidos = (ids || [])
    .map((id) => (id != null ? String(id).trim() : ""))
    .filter(Boolean);
  const conexion = normalizarConexionId(conexionWhatsappId);
  const cliente = numero != null ? String(numero).trim() : "";
  const usuario = usuarioId != null ? String(usuarioId).trim() : "";

  if (!idsValidos.length || !usuario || !cliente || !conexion) {
    return [];
  }

  const ahora = nowUtc();
  const estados = ESTADOS_ACTIVOS_V2.join(",");
  const idFilter = idsValidos.map((id) => encodeURIComponent(id)).join(",");
  const pedidos = new Set(idsValidos);
  const response = await axios.patch(
    `${SUPABASE_URL}/rest/v1/${TABLA}?id=in.(${idFilter})` +
      `&${filtrosClaveTriple({
        usuarioId: usuario,
        numero: cliente,
        conexionWhatsappId: conexion,
      })}` +
      `&familia=eq.${encodeURIComponent(FAMILIA_REMARKETING)}` +
      `&estado=in.(${estados})` +
      "&meta_message_id=is.null",
    {
      estado: ESTADOS_SEGUIMIENTO_V2.CANCELADO,
      cancelado_en: ahora,
      updated_at: ahora,
      error_detalle: motivo || "resetbot",
    },
    { headers: headers({ Prefer: "return=representation" }) }
  );

  return (response.data || []).filter(
    (row) =>
      pedidos.has(String(row.id)) &&
      String(row.familia || "") === FAMILIA_REMARKETING &&
      String(row.usuario_id || "") === usuario &&
      String(row.cliente_numero || "") === cliente &&
      normalizarConexionId(row.conexion_whatsapp_id) === conexion
  );
}

function metaMessageIdVacio(valor) {
  return valor == null || String(valor) === "";
}

/**
 * expires_at persistido, en ISO con zona horaria.
 * Una fecha ausente o inválida no se sustituye por ahora.
 */
function expiresAtIsoValido(valor) {
  if (typeof valor !== "string") return null;
  const texto = valor.trim();
  if (
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(
      texto
    )
  ) {
    return null;
  }
  const date = new Date(texto);
  if (Number.isNaN(date.getTime())) return null;
  return date;
}

function checkpointEnOAntesDe(checkpointAt, corteMs) {
  const marca = Date.parse(checkpointAt);
  return Number.isFinite(marca) && marca <= corteMs;
}

/**
 * Cancela el Remarketing pendiente o en proceso de un solo flujo cuando
 * la flow_session de ese flujo expiró. No es RESETBOT y no es una compra.
 * Exige usuario, cliente, conexión, flujo y el expires_at de esa sesión.
 * checkpoint_at=lte.{expires_at} deja fuera la campaña del ciclo nuevo.
 * No borra filas, no toca Seguimiento V2 ni envíos que Meta ya aceptó.
 */
async function cancelarRemarketingActivoPorExpiracion({
  usuarioId,
  numero,
  conexionWhatsappId,
  flujoId,
  expiresAt,
} = {}) {
  const conexion = normalizarConexionId(conexionWhatsappId);
  const cliente = numero != null ? String(numero).trim() : "";
  const usuario = usuarioId != null ? String(usuarioId).trim() : "";
  const flujo = flujoId != null ? String(flujoId).trim() : "";
  const corte = expiresAtIsoValido(expiresAt);

  if (!usuario || !cliente || !conexion || !flujo || !corte) {
    return [];
  }

  const ahora = nowUtc();
  const corteEncoded = encodeTimestampFilter(corte);
  const estados = ESTADOS_ACTIVOS_V2.join(",");
  const response = await axios.patch(
    `${SUPABASE_URL}/rest/v1/${TABLA}?` +
      `${filtrosClaveTriple({
        usuarioId: usuario,
        numero: cliente,
        conexionWhatsappId: conexion,
      })}` +
      `&flujo_id=eq.${encodeURIComponent(flujo)}` +
      `&familia=eq.${encodeURIComponent(FAMILIA_REMARKETING)}` +
      `&estado=in.(${estados})` +
      "&or=(meta_message_id.is.null,meta_message_id.eq.)" +
      `&checkpoint_at=lte.${corteEncoded}`,
    {
      estado: ESTADOS_SEGUIMIENTO_V2.CANCELADO,
      cancelado_en: ahora,
      updated_at: ahora,
      error_detalle: "expirado_sesion",
    },
    { headers: headers({ Prefer: "return=representation" }) }
  );

  const filas = (response.data || []).filter(
    (row) =>
      String(row.familia || "") === FAMILIA_REMARKETING &&
      String(row.usuario_id || "") === usuario &&
      String(row.cliente_numero || "") === cliente &&
      normalizarConexionId(row.conexion_whatsapp_id) === conexion &&
      String(row.flujo_id || "").trim() === flujo &&
      metaMessageIdVacio(row.meta_message_id) &&
      checkpointEnOAntesDe(row.checkpoint_at, corte.getTime()) &&
      String(row.estado || "") === ESTADOS_SEGUIMIENTO_V2.CANCELADO &&
      String(row.error_detalle || "") === "expirado_sesion"
  );

  console.log("[RM_CRM_EXPIRACION]", {
    usuario_id: usuario,
    cliente_numero: cliente,
    conexion_whatsapp_id: conexion,
    flujo_id: flujo,
    expires_at: corte.toISOString(),
    cancelados: filas.length,
  });

  return filas;
}

module.exports = {
  insertarPasos,
  obtenerPendientesVencidos,
  obtenerPorId,
  reservarParaEnvio,
  actualizarEstado,
  actualizarEstadoSiEn,
  listarPorCampana,
  listarPendientesPorClaveTriple,
  cancelarCampana,
  cancelarPasosPorIds,
  insertarLog,
  obtenerCampanaActiva,
  cancelarRemarketingActivoPorClave,
  cancelarRemarketingPorIds,
  cancelarRemarketingActivoPorExpiracion,
  normalizarConexionId,
  filtrosClaveTriple,
  familiaDeConsulta,
};
