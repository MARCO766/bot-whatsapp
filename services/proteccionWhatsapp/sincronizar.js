/**
 * Arma la vista del Panel y, cuando el monitor corre, compara lecturas de Meta.
 * La vista pública no incluye tokens. Un fallo de lectura no borra el historial.
 */
const { consultarCalidadNumero } = require("./consultaCalidad");
const repositorioDefault = require("./repositorio");

const CAMPOS_VIGILADOS = [
  "quality_rating",
  "status",
  "messaging_limit_tier",
  "throughput_level",
];

function texto(valor) {
  const s = String(valor ?? "").trim();
  return s || null;
}

function etiquetaCalidad(rating) {
  const valor = String(rating || "").trim().toUpperCase();
  if (valor === "GREEN" || valor === "YELLOW" || valor === "RED") return valor;
  return "Desconocida";
}

function detectarCambios(anterior, actual) {
  if (!anterior || anterior.consulta_ok !== true) return [];
  if (!actual || actual.consulta_ok !== true) return [];
  const cambios = [];
  for (const campo of CAMPOS_VIGILADOS) {
    const antes = texto(anterior[campo]);
    const despues = texto(actual[campo]);
    if (antes === despues) continue;
    cambios.push({
      campo,
      valor_anterior: antes,
      valor_nuevo: despues,
    });
  }
  return cambios;
}

function fusionarLectura(anterior, lectura, meta) {
  const ahora = meta.ahora || new Date().toISOString();
  const base = {
    usuario_id: meta.usuarioId,
    conexion_whatsapp_id: meta.conexionId,
    phone_id: meta.phoneId,
    consultado_en: ahora,
    actualizado_en: ahora,
  };

  if (lectura?.ok === true) {
    return {
      ...base,
      display_phone_number: texto(lectura.display_phone_number),
      quality_rating: texto(lectura.quality_rating),
      status: texto(lectura.status),
      messaging_limit_tier: texto(lectura.messaging_limit_tier),
      throughput_level: texto(lectura.throughput_level),
      consulta_ok: true,
      error_codigo: null,
      error_detalle: null,
    };
  }

  const conservar = anterior?.consulta_ok === true;
  return {
    ...base,
    display_phone_number: conservar ? texto(anterior.display_phone_number) : null,
    quality_rating: conservar ? texto(anterior.quality_rating) : null,
    status: conservar ? texto(anterior.status) : null,
    messaging_limit_tier: conservar ? texto(anterior.messaging_limit_tier) : null,
    throughput_level: conservar ? texto(anterior.throughput_level) : null,
    consulta_ok: false,
    error_codigo: texto(lectura?.error_codigo) || "meta_error",
    error_detalle: texto(lectura?.error_detalle),
  };
}

function lineaPublica(conexion, estado) {
  const rating = texto(estado?.quality_rating);
  return {
    conexionWhatsappId: String(conexion.id),
    nombre: texto(conexion.nombre) || "WhatsApp",
    numero: texto(estado?.display_phone_number) || texto(conexion.numero) || "",
    qualityRating: rating,
    qualityLabel: etiquetaCalidad(rating),
    status: texto(estado?.status),
    messagingLimitTier: texto(estado?.messaging_limit_tier),
    throughputLevel: texto(estado?.throughput_level),
    consultadoEn: estado?.consultado_en || null,
    consultaOk: estado?.consulta_ok === true,
    errorCodigo: texto(estado?.error_codigo),
  };
}

function alertaPublica(alerta) {
  return {
    id: alerta.id || null,
    conexionWhatsappId: String(alerta.conexion_whatsapp_id),
    campo: texto(alerta.campo),
    valorAnterior: texto(alerta.valor_anterior),
    valorNuevo: texto(alerta.valor_nuevo),
    creadoEn: alerta.creado_en || null,
  };
}

function armarVistaPublica(usuarioId, conexiones, estados, alertas) {
  const uid = String(usuarioId || "");
  const propias = (conexiones || []).filter((conexion) => String(conexion.usuario_id) === uid);
  const ids = new Set(propias.map((conexion) => String(conexion.id)));
  const estadoPorConexion = new Map();

  for (const estado of estados || []) {
    if (String(estado.usuario_id) !== uid) continue;
    const conexionId = String(estado.conexion_whatsapp_id || "");
    if (!ids.has(conexionId)) continue;
    estadoPorConexion.set(conexionId, estado);
  }

  const lineas = propias.map((conexion) =>
    lineaPublica(conexion, estadoPorConexion.get(String(conexion.id)) || null)
  );
  const alertasPublicas = (alertas || [])
    .filter((alerta) => {
      return String(alerta.usuario_id) === uid && ids.has(String(alerta.conexion_whatsapp_id));
    })
    .map(alertaPublica);
  const hayConsultas = lineas.some((linea) => Boolean(linea.consultadoEn));

  return {
    ok: true,
    hayConsultas,
    mensaje: hayConsultas ? null : "Todavía no hay consultas de calidad.",
    detalle: hayConsultas
      ? null
      : "Cuando el monitor consulte Meta, aquí verás GREEN, YELLOW o RED, el estado de cada número y los cambios.",
    lineas,
    alertas: alertasPublicas,
  };
}

async function sincronizarConexion(conexion, deps = {}) {
  const usuarioId = texto(conexion?.usuario_id);
  const conexionId = texto(conexion?.id);
  const phoneId = texto(conexion?.phone_id);
  if (!usuarioId || !conexionId) {
    const err = new Error("usuario_id y conexion_whatsapp_id son obligatorios");
    err.status = 400;
    throw err;
  }

  const repo = deps.repo || repositorioDefault;
  const consultar = deps.consultar || consultarCalidadNumero;
  const anterior = await repo.obtenerEstado(usuarioId, conexionId);
  const token = texto(conexion?.token);

  const lectura =
    phoneId && token
      ? await consultar({ phoneId, token })
      : {
          ok: false,
          error_codigo: "sin_credenciales",
          error_detalle: "Faltan Phone ID o token",
        };

  const fila = fusionarLectura(anterior, lectura, {
    usuarioId,
    conexionId,
    phoneId: phoneId || texto(anterior?.phone_id) || "",
    ahora: deps.ahora,
  });
  await repo.guardarEstado(fila);

  const cambios = detectarCambios(anterior, fila);
  const alertas = [];
  for (const cambio of cambios) {
    const alerta = await repo.insertarAlerta({
      usuario_id: usuarioId,
      conexion_whatsapp_id: conexionId,
      phone_id: fila.phone_id,
      campo: cambio.campo,
      valor_anterior: cambio.valor_anterior,
      valor_nuevo: cambio.valor_nuevo,
    });
    alertas.push(alerta);
  }

  return { fila, alertas };
}

async function obtenerVistaProteccion(usuarioId, deps = {}) {
  const repo = deps.repo || repositorioDefault;
  const conexiones = await repo.listarConexionesUsuario(usuarioId);
  const [estados, alertas] = await Promise.all([
    repo.listarEstados(usuarioId),
    repo.listarAlertas(usuarioId),
  ]);
  return armarVistaPublica(usuarioId, conexiones, estados, alertas);
}

module.exports = {
  CAMPOS_VIGILADOS,
  etiquetaCalidad,
  detectarCambios,
  fusionarLectura,
  armarVistaPublica,
  sincronizarConexion,
  obtenerVistaProteccion,
};
