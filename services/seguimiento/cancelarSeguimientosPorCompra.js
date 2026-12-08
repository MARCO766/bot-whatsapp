/**
 * Cancela y bloquea seguimientos CRM normales cuando hay una compra
 * confirmada del mismo usuario, cliente, conexión y flujo.
 * Una compra sin flujo_id no cancela ni bloquea ningún seguimiento.
 * Una conversión anterior al inicio de la visita actual tampoco bloquea.
 * No toca Remarketing ni recordatorios manuales del CRM.
 */
const axios = require("axios");
const {
  ESTADOS_SEGUIMIENTO_V2,
  FAMILIA_SEGUIMIENTO_CRM_V2,
} = require("../seguimientoV2/constants");
const { obtenerPorId } = require("../seguimientoV2/seguimientoV2Repository");
const { nowUtc } = require("../seguimientoV2/timestamps");
const { ESTADOS_SEGUIMIENTO } = require("./constants");
const { obtenerSeguimientoPorId } = require("./seguimientoRepository");
const {
  obtenerUltimaMarcaResetbot,
  obtenerSesionActiva,
} = require("../flowSessionService");

const TABLA_V2 = "seguimientos_v2";
const TABLA_LEGACY = "seguimientos_programados";
const TABLA_CONVERSIONES = "crm_conversiones";
const NODO_RECORDATORIO = "crm_recordatorio";
const MOTIVO = "conversion_registrada";

function headers(extra = {}) {
  const key = process.env.SUPABASE_SECRET_KEY;
  return {
    apikey: key,
    Authorization: `Bearer ${key}`,
    "Content-Type": "application/json",
    Prefer: "return=representation",
    ...extra,
  };
}

function textoId(valor) {
  if (valor == null) return "";
  return String(valor).trim();
}

function supabaseListo() {
  return Boolean(process.env.SUPABASE_URL && process.env.SUPABASE_SECRET_KEY);
}

function esRecordatorioCrm(item) {
  return textoId(item?.nodo_id) === NODO_RECORDATORIO;
}

function esSeguimientoCrmV2(item) {
  return textoId(item?.familia) === FAMILIA_SEGUIMIENTO_CRM_V2;
}

function mismaConexion(a, b) {
  const conexion = textoId(a?.conexion_whatsapp_id);
  return (
    textoId(a?.usuario_id) !== "" &&
    textoId(a?.usuario_id) === textoId(b?.usuario_id) &&
    textoId(a?.cliente_numero) !== "" &&
    textoId(a?.cliente_numero) === textoId(b?.cliente_numero) &&
    conexion !== "" &&
    conexion === textoId(b?.conexion_whatsapp_id)
  );
}

function fechaMs(valor) {
  if (valor == null || String(valor).trim() === "") return null;
  const ms = new Date(valor).getTime();
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Bloquea solo con el mismo flujo_id no vacío y con la compra
 * dentro de la visita (creado_en >= frontera).
 * Sin flujo en la compra, o sin frontera, no bloquea.
 */
function conversionBloqueaSeguimiento(seguimiento, conversion, fronteraIso) {
  if (!mismaConexion(seguimiento, conversion)) return false;
  const flujoCompra = textoId(conversion?.flujo_id);
  const flujoSeguimiento = textoId(seguimiento?.flujo_id);
  if (!flujoCompra || flujoCompra !== flujoSeguimiento) return false;
  const frontera = fechaMs(fronteraIso);
  const creado = fechaMs(conversion?.creado_en);
  if (frontera == null || creado == null) return false;
  return creado >= frontera;
}

function urlBase(tabla) {
  return `${process.env.SUPABASE_URL}/rest/v1/${tabla}`;
}

function filtroIdentidad({ usuarioId, clienteNumero, conexionWhatsappId, flujoId }) {
  let filtro =
    `usuario_id=eq.${encodeURIComponent(textoId(usuarioId))}` +
    `&cliente_numero=eq.${encodeURIComponent(textoId(clienteNumero))}` +
    `&conexion_whatsapp_id=eq.${encodeURIComponent(textoId(conexionWhatsappId))}`;
  const flujo = textoId(flujoId);
  if (flujo) filtro += `&flujo_id=eq.${encodeURIComponent(flujo)}`;
  return filtro;
}

function filtroCompraSinRecordatorio() {
  return "&or=(nodo_id.is.null,nodo_id.neq." + encodeURIComponent(NODO_RECORDATORIO) + ")";
}

function filasDe(data) {
  return Array.isArray(data) ? data : [];
}

async function patchTabla(url, body) {
  const response = await axios.patch(url, body, { headers: headers() });
  return filasDe(response.data);
}

/**
 * Cancela CRM V2 y legacy pendiente o procesando del alcance de la compra.
 * No lanza: la conversión ya quedó registrada.
 */
async function cancelarSeguimientosCrmPorConversion({
  usuarioId,
  clienteNumero,
  conexionWhatsappId,
  flujoId = null,
} = {}) {
  const usuario = textoId(usuarioId);
  const cliente = textoId(clienteNumero);
  const conexion = textoId(conexionWhatsappId);
  const flujo = textoId(flujoId);

  if (!usuario || !cliente || !conexion || !supabaseListo()) {
    return { canceladosV2: 0, canceladosLegacy: 0, motivo: "alcance_incompleto" };
  }

  if (!flujo) {
    console.log(
      "[CRM_COMPRA] compra sin flujo_id: la conversión queda registrada y no cancela seguimientos",
      {
        usuario_id: usuario,
        conexion_whatsapp_id: conexion,
      }
    );
    return { canceladosV2: 0, canceladosLegacy: 0, motivo: "compra_sin_flujo" };
  }

  const identidad = filtroIdentidad({
    usuarioId: usuario,
    clienteNumero: cliente,
    conexionWhatsappId: conexion,
    flujoId: flujo,
  });
  const ahora = nowUtc();
  const estados = `${ESTADOS_SEGUIMIENTO.PENDIENTE},${ESTADOS_SEGUIMIENTO.PROCESANDO}`;
  let canceladosV2 = 0;
  let canceladosLegacy = 0;

  try {
    const filas = await patchTabla(
      `${urlBase(TABLA_V2)}?${identidad}` +
        `&familia=eq.${encodeURIComponent(FAMILIA_SEGUIMIENTO_CRM_V2)}` +
        `&estado=in.(${estados})`,
      {
        estado: ESTADOS_SEGUIMIENTO_V2.CANCELADO,
        cancelado_en: ahora,
        updated_at: ahora,
        error_detalle: MOTIVO,
      }
    );
    canceladosV2 = filas.filter(
      (row) =>
        esSeguimientoCrmV2(row) &&
        mismaConexion(
          { usuario_id: usuario, cliente_numero: cliente, conexion_whatsapp_id: conexion },
          row
        ) &&
        (!flujo || textoId(row.flujo_id) === flujo)
    ).length;
  } catch (error) {
    console.error(
      "[CRM_COMPRA] no se pudo cancelar seguimiento V2",
      error?.response?.data || error?.message || error
    );
  }

  try {
    const filas = await patchTabla(
      `${urlBase(TABLA_LEGACY)}?${identidad}` +
        `&estado=in.(${estados})` +
        filtroCompraSinRecordatorio(),
      {
        estado: ESTADOS_SEGUIMIENTO.CANCELADO,
        cancelado_en: ahora,
        actualizado_en: ahora,
        error_detalle: MOTIVO,
      }
    );
    canceladosLegacy = filas.filter(
      (row) =>
        !esRecordatorioCrm(row) &&
        mismaConexion(
          { usuario_id: usuario, cliente_numero: cliente, conexion_whatsapp_id: conexion },
          row
        ) &&
        (!flujo || textoId(row.flujo_id) === flujo)
    ).length;
  } catch (error) {
    console.error(
      "[CRM_COMPRA] no se pudo cancelar seguimiento legacy",
      error?.response?.data || error?.message || error
    );
  }

  if (canceladosV2 || canceladosLegacy) {
    console.log("[CRM_COMPRA] seguimientos cancelados por conversión", {
      cancelados_v2: canceladosV2,
      cancelados_legacy: canceladosLegacy,
      usuario_id: usuario,
      conexion_whatsapp_id: conexion,
      flujo_id: flujo || null,
    });
  }

  return { canceladosV2, canceladosLegacy, motivo: "ok" };
}

function urlConversiones(registro) {
  return (
    `${urlBase(TABLA_CONVERSIONES)}` +
    `?usuario_id=eq.${encodeURIComponent(textoId(registro.usuario_id))}` +
    `&cliente_numero=eq.${encodeURIComponent(textoId(registro.cliente_numero))}` +
    `&conexion_whatsapp_id=eq.${encodeURIComponent(textoId(registro.conexion_whatsapp_id))}` +
    `&flujo_id=eq.${encodeURIComponent(textoId(registro.flujo_id))}` +
    "&select=id,usuario_id,cliente_numero,conexion_whatsapp_id,flujo_id,creado_en" +
    "&order=creado_en.desc&limit=5"
  );
}

function consultaVisita(registro) {
  return {
    usuarioId: registro.usuario_id,
    conexionWhatsappId: registro.conexion_whatsapp_id,
    clienteNumero: registro.cliente_numero,
  };
}

/**
 * Frontera de la visita actual: última marca RESETBOT si tiene started_at.
 * Si no hay marca usable, started_at de la sesión activa.
 * Devuelve null cuando no hay frontera. Un fallo de lectura se propaga.
 */
async function fronteraVisitaActual(registro) {
  const consulta = consultaVisita(registro);
  const marca = await obtenerUltimaMarcaResetbot(consulta);
  const corteMarca = fechaMs(marca?.started_at);
  if (corteMarca != null) return new Date(corteMarca).toISOString();

  const sesion = await obtenerSesionActiva({
    ...consulta,
    flujoId: registro.flujo_id,
  });
  const corteSesion = fechaMs(sesion?.started_at);
  if (corteSesion == null) return null;
  return new Date(corteSesion).toISOString();
}

async function buscarConversionQueBloquea(registro) {
  if (!supabaseListo()) throw new Error("supabase_no_disponible");
  if (
    !textoId(registro?.usuario_id) ||
    !textoId(registro?.cliente_numero) ||
    !textoId(registro?.conexion_whatsapp_id)
  ) {
    return null;
  }
  if (!textoId(registro?.flujo_id)) return null;

  const frontera = await fronteraVisitaActual(registro);
  if (!frontera) return null;

  const response = await axios.get(urlConversiones(registro), { headers: headers() });
  const filas = filasDe(response.data);
  return (
    filas.find((row) => conversionBloqueaSeguimiento(registro, row, frontera)) || null
  );
}

/**
 * Al programar, un fallo de lectura no impide crear el seguimiento:
 * la puerta de envío vuelve a comprobar y, si no puede leer, no llama a Meta.
 */
async function programacionBloqueadaPorCompra(registro) {
  try {
    return await buscarConversionQueBloquea(registro);
  } catch (error) {
    console.warn(
      "[CRM_COMPRA] no se pudo leer conversiones al programar; el envío volverá a comprobar",
      error?.message || error
    );
    return null;
  }
}

async function cancelarCrmV2SiProcesando(registro) {
  if (!registro?.id || !supabaseListo()) return null;
  const ahora = nowUtc();
  const url =
    `${urlBase(TABLA_V2)}?id=eq.${encodeURIComponent(textoId(registro.id))}` +
    `&estado=eq.${encodeURIComponent(ESTADOS_SEGUIMIENTO_V2.PROCESANDO)}` +
    `&familia=eq.${encodeURIComponent(FAMILIA_SEGUIMIENTO_CRM_V2)}` +
    `&${filtroIdentidad(registroIdentidad(registro))}`;

  const filas = await patchTabla(url, {
    estado: ESTADOS_SEGUIMIENTO_V2.CANCELADO,
    cancelado_en: ahora,
    updated_at: ahora,
    error_detalle: MOTIVO,
  });
  return filas.find((row) => textoId(row.id) === textoId(registro.id)) || null;
}

async function cancelarLegacySiProcesando(registro) {
  if (!registro?.id || !supabaseListo() || esRecordatorioCrm(registro)) return null;
  const ahora = nowUtc();
  const url =
    `${urlBase(TABLA_LEGACY)}?id=eq.${encodeURIComponent(textoId(registro.id))}` +
    `&estado=eq.${encodeURIComponent(ESTADOS_SEGUIMIENTO.PROCESANDO)}` +
    `&${filtroIdentidad(registroIdentidad(registro))}` +
    filtroCompraSinRecordatorio();

  const filas = await patchTabla(url, {
    estado: ESTADOS_SEGUIMIENTO.CANCELADO,
    cancelado_en: ahora,
    actualizado_en: ahora,
    error_detalle: MOTIVO,
  });
  return (
    filas.find(
      (row) => textoId(row.id) === textoId(registro.id) && !esRecordatorioCrm(row)
    ) || null
  );
}

function registroIdentidad(registro) {
  return {
    usuarioId: registro.usuario_id,
    clienteNumero: registro.cliente_numero,
    conexionWhatsappId: registro.conexion_whatsapp_id,
    flujoId: registro.flujo_id,
  };
}

async function puertaCrm({
  item,
  esFamiliaValida,
  leer,
  buscar,
  cancelar,
  etiqueta,
}) {
  if (esRecordatorioCrm(item)) return { bloquear: false };
  if (!esFamiliaValida(item)) return { bloquear: false };

  let registro;
  try {
    registro = await leer(item.id);
  } catch (error) {
    console.log(`[CRM_COMPRA] no se pudo releer ${etiqueta}`, {
      seguimiento_id: item?.id ?? null,
      motivo: error?.message || "error_lectura",
    });
    return { bloquear: true, motivo: "comprobacion_crm_no_disponible" };
  }

  const estado = textoId(registro?.estado);
  if (!registro || estado !== ESTADOS_SEGUIMIENTO.PROCESANDO) {
    return { bloquear: true, motivo: "ya_cancelado" };
  }
  if (!esFamiliaValida(registro) || esRecordatorioCrm(registro)) {
    return { bloquear: true, motivo: "ya_cancelado" };
  }
  if (
    !textoId(registro.usuario_id) ||
    !textoId(registro.cliente_numero) ||
    !textoId(registro.conexion_whatsapp_id)
  ) {
    return { bloquear: true, motivo: "alcance_incompleto" };
  }

  let conversion;
  try {
    conversion = await buscar(registro);
  } catch (error) {
    console.log(`[CRM_COMPRA] no se pudo leer conversiones antes de ${etiqueta}`, {
      seguimiento_id: registro.id ?? null,
      motivo: error?.message || "error_lectura",
    });
    return { bloquear: true, motivo: "comprobacion_crm_no_disponible" };
  }

  if (!conversion) return { bloquear: false };

  try {
    await cancelar(registro);
  } catch (error) {
    console.log(`[CRM_COMPRA] no se pudo cancelar ${etiqueta}`, {
      seguimiento_id: registro.id ?? null,
      motivo: error?.message || "error_cancelacion",
    });
  }

  console.log("[CRM_COMPRA] conversión vigente — sin POST a Meta", {
    seguimiento_id: registro.id ?? null,
    conversion_id: conversion.id ?? null,
    conexion_whatsapp_id: textoId(registro.conexion_whatsapp_id),
    flujo_id: textoId(registro.flujo_id) || null,
    tabla: etiqueta,
  });

  return { bloquear: true, motivo: MOTIVO };
}

async function ultimaPuertaCrm(item, deps = {}) {
  return puertaCrm({
    item,
    esFamiliaValida: esSeguimientoCrmV2,
    leer: deps.obtenerCrmPorId || obtenerPorId,
    buscar: deps.buscarConversionCrm || buscarConversionQueBloquea,
    cancelar: deps.cancelarCrmSiProcesando || cancelarCrmV2SiProcesando,
    etiqueta: "seguimiento_v2",
  });
}

async function ultimaPuertaCrmLegacy(item, deps = {}) {
  return puertaCrm({
    item,
    esFamiliaValida: () => true,
    leer: deps.obtenerLegacyPorId || obtenerSeguimientoPorId,
    buscar: deps.buscarConversionCrm || buscarConversionQueBloquea,
    cancelar: deps.cancelarLegacySiProcesando || cancelarLegacySiProcesando,
    etiqueta: "seguimiento_legacy",
  });
}

module.exports = {
  MOTIVO,
  NODO_RECORDATORIO,
  esRecordatorioCrm,
  esSeguimientoCrmV2,
  conversionBloqueaSeguimiento,
  cancelarSeguimientosCrmPorConversion,
  buscarConversionQueBloquea,
  programacionBloqueadaPorCompra,
  ultimaPuertaCrm,
  ultimaPuertaCrmLegacy,
};
