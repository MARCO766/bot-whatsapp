/**
 * Arma la vista del Panel y compara la lectura manual con el estado guardado.
 * La vista pública no incluye tokens. Un fallo de lectura no borra el historial.
 * El reclamo de cada número vive en proteccion_whatsapp_estado: solo quien
 * gana la versión actual llama a Meta.
 */
const { consultarCalidadNumero, sanitizarTexto } = require("./consultaCalidad");
const repositorioDefault = require("./repositorio");

const DETALLE_SIN_CONSULTAS =
  "Pulsa «Consultar estado» para obtener información actualizada.";
const MENSAJE_CONSULTA_EN_CURSO = "Ya hay una consulta en curso para este número.";
const ERROR_CONSULTA_EN_CURSO = repositorioDefault.ERROR_CONSULTA_EN_CURSO;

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
    errorCodigo: errorVisible(estado),
  };
}

function errorVisible(estado) {
  const codigo = texto(estado?.error_codigo);
  if (!codigo || codigo === ERROR_CONSULTA_EN_CURSO) return null;
  return codigo;
}

function alertaPublica(alerta, conexion, estado) {
  return {
    id: alerta.id || null,
    conexionWhatsappId: String(alerta.conexion_whatsapp_id),
    nombre: texto(conexion?.nombre) || "WhatsApp",
    numero: texto(estado?.display_phone_number) || texto(conexion?.numero) || "",
    campo: texto(alerta.campo),
    valorAnterior: texto(alerta.valor_anterior),
    valorNuevo: texto(alerta.valor_nuevo),
    creadoEn: alerta.creado_en || null,
  };
}

function mensajeConsulta(estado) {
  if (!estado || estado.consulta_ok === true) return null;
  const codigo = texto(estado.error_codigo);
  if (codigo === "sin_permiso") {
    return "No se pudo leer la calidad de este número. El token necesita el permiso whatsapp_business_management.";
  }
  if (codigo === "token_invalido") {
    return "El token de esta línea no es válido. Puedes volver a intentar después de revisarlo en Conexiones.";
  }
  if (codigo === "sin_credenciales") {
    return "Faltan el Phone ID o el token de esta línea.";
  }
  if (codigo === "meta_no_disponible") {
    return "Meta no respondió. Se conservó la última información válida.";
  }
  return "No se pudo consultar el estado. Se conservó la última información válida.";
}

function resultadoAplicado(guardado) {
  if (
    guardado &&
    typeof guardado === "object" &&
    Object.prototype.hasOwnProperty.call(guardado, "aplicado")
  ) {
    return guardado.aplicado === true;
  }
  return true;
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

  const conexionPorId = new Map(propias.map((conexion) => [String(conexion.id), conexion]));
  const lineas = propias.map((conexion) =>
    lineaPublica(conexion, estadoPorConexion.get(String(conexion.id)) || null)
  );
  const alertasPublicas = (alertas || [])
    .filter((alerta) => {
      return String(alerta.usuario_id) === uid && ids.has(String(alerta.conexion_whatsapp_id));
    })
    .map((alerta) => {
      const conexionId = String(alerta.conexion_whatsapp_id);
      return alertaPublica(
        alerta,
        conexionPorId.get(conexionId) || null,
        estadoPorConexion.get(conexionId) || null
      );
    });
  const hayConsultas = lineas.some((linea) => Boolean(linea.consultadoEn));

  return {
    ok: true,
    hayConsultas,
    mensaje: hayConsultas ? null : "Todavía no hay consultas de calidad.",
    detalle: hayConsultas
      ? null
      : DETALLE_SIN_CONSULTAS,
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
  let anterior = null;
  let versionGuardado = null;

  if (typeof repo.reclamarConsulta === "function") {
    const reclamo = await repo.reclamarConsulta({
      usuarioId,
      conexionId,
      phoneId: phoneId || "",
      ahora: deps.ahora,
    });
    if (!reclamo?.reclamado) {
      return {
        fila: reclamo?.estado || null,
        alertas: [],
        aplicado: false,
        consultaEnCurso: true,
      };
    }
    anterior = reclamo.anterior || null;
    versionGuardado = {
      usuario_id: usuarioId,
      conexion_whatsapp_id: conexionId,
      actualizado_en: reclamo.version,
    };
  } else {
    anterior = await repo.obtenerEstado(usuarioId, conexionId);
  }

  const token = texto(conexion?.token);
  const phoneConsulta = phoneId || texto(anterior?.phone_id) || "";
  let lectura;
  try {
    lectura =
      phoneConsulta && token
        ? await consultar({ phoneId: phoneConsulta, token })
        : {
            ok: false,
            error_codigo: "sin_credenciales",
            error_detalle: "Faltan Phone ID o token",
          };
  } catch (error) {
    lectura = {
      ok: false,
      error_codigo: "meta_no_disponible",
      error_detalle: sanitizarTexto(error?.message),
    };
  }

  const fila = fusionarLectura(anterior, lectura, {
    usuarioId,
    conexionId,
    phoneId: phoneConsulta,
    ahora: deps.ahora,
  });
  const guardado = await repo.guardarEstado(
    fila,
    versionGuardado ? { anterior: versionGuardado } : { anterior }
  );
  if (!resultadoAplicado(guardado)) {
    return { fila, alertas: [], aplicado: false };
  }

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

function respuestaManual(conexion, estado, alertas) {
  return {
    ok: true,
    linea: lineaPublica(conexion, estado),
    alertas: (alertas || []).map((alerta) => alertaPublica(alerta, conexion, estado)),
    mensaje: mensajeConsulta(estado),
  };
}

async function ejecutarConsultaManual(usuarioId, conexionId, deps) {
  const repo = deps.repo || repositorioDefault;
  const conexion = await repo.obtenerConexionPropia(usuarioId, conexionId);
  if (!conexion || String(conexion.usuario_id) !== usuarioId || String(conexion.id) !== conexionId) {
    const err = new Error("No encontramos esa conexión.");
    err.status = 404;
    throw err;
  }

  const resultado = await sincronizarConexion(conexion, deps);
  if (resultado.consultaEnCurso) {
    const respuesta = respuestaManual(conexion, resultado.fila, []);
    respuesta.consultaEnCurso = true;
    respuesta.mensaje = MENSAJE_CONSULTA_EN_CURSO;
    respuesta.alertas = [];
    return respuesta;
  }

  const aplicado = resultadoAplicado(resultado);
  const estado = aplicado ? resultado.fila : await repo.obtenerEstado(usuarioId, conexionId);
  return respuestaManual(conexion, estado || resultado.fila, aplicado ? resultado.alertas : []);
}

function consultarLineaManual(usuarioId, conexionId, deps = {}) {
  const uid = texto(usuarioId);
  const cid = texto(conexionId);
  if (!uid || !cid) {
    const err = new Error("Indica la conexión que quieres consultar.");
    err.status = 400;
    return Promise.reject(err);
  }

  return ejecutarConsultaManual(uid, cid, deps);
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
  consultarLineaManual,
  mensajeConsulta,
  obtenerVistaProteccion,
};
