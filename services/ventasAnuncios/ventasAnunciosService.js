/**
 * Orquesta Ventas por anuncios.
 * usuario_id sale siempre de la sesión.
 * Solo cuenta leads de anuncio y ventas atribuidas.
 */

const { resolveDateRange } = require("../dateRangeService");
const { leerInforme } = require("./repositorio");
const { computeVentasPorAnuncios, normalizarConexion } = require("./resumen");
const { agruparOrigenesPorFlujo } = require("./agruparFlujos");

const AVISO_ORIGEN =
  "Este panel cuenta solo leads de anuncios de Meta con ctwa_ad_id válido y las ventas atribuidas a esos anuncios.";

const AVISO_FLUJO =
  "Las ventas atribuidas corresponden al flujo seleccionado. Los leads publicitarios corresponden a toda la conexión WhatsApp y al periodo, porque el registro de leads no guarda el flujo.";

const AVISO_AGRUPACION =
  "Los anuncios se agrupan con la configuración actual de cada flujo. Esa agrupación no reconstruye el flujo histórico que recibió cada lead.";

const AVISO_AGRUPACION_ERROR =
  "No se pudo cargar la agrupación por flujo. Se muestran los orígenes del periodo sin agrupar.";

function gruposSinAgrupar(origenes) {
  const lista = Array.isArray(origenes) ? origenes : [];
  if (!lista.length) return [];
  return [
    {
      id: "origenes",
      tipo: "origenes",
      flujoId: null,
      nombre: "Orígenes del periodo",
      anunciosConfigurados: lista.length,
      origenes: lista,
    },
  ];
}

/**
 * Ventana estable de los periodos dinámicos (hoy, ayer, 7d, 30d, 90d).
 * No usa el milisegundo de cada petición.
 * Si el fin del rango es posterior al instante de consulta, hasta pasa a ser
 * el inicio UTC de la ventana de 60 segundos en curso. Todas las peticiones
 * de esa ventana consultan exactamente ese mismo hasta.
 * Los rangos personalizados conservan la precisión recibida y no entran en esta ventana.
 */
const VENTANA_INFORME_MS = 60 * 1000;

function inicioVentanaMs(now) {
  return Math.floor(now.getTime() / VENTANA_INFORME_MS) * VENTANA_INFORME_MS;
}

function esRangoPersonalizado(query = {}) {
  const periodo = String(query.periodo || "").trim().toLowerCase();
  return Boolean(query.desde) || periodo === "custom";
}

function httpError(message, status, code) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

function isoValido(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw httpError("El rango de fechas no es válido", 400, "VENTAS_ANUNCIOS_FECHA");
  }
  return date;
}

function resolverRango(query, now) {
  let rango;
  try {
    rango = resolveDateRange(
      {
        periodo: query.periodo,
        desde: query.desde,
        hasta: query.hasta,
      },
      { now }
    );
  } catch (_error) {
    throw httpError("El rango de fechas no es válido", 400, "VENTAS_ANUNCIOS_FECHA");
  }
  const desde = isoValido(rango.desde);
  const hastaResuelto = isoValido(rango.hasta);
  let hasta = hastaResuelto;
  if (!esRangoPersonalizado(query) && hastaResuelto.getTime() > now.getTime()) {
    hasta = new Date(inicioVentanaMs(now));
  }
  if (desde.getTime() > hasta.getTime()) {
    throw httpError("El rango de fechas no es válido", 400, "VENTAS_ANUNCIOS_FECHA");
  }
  return {
    desde: desde.toISOString(),
    hasta: hasta.toISOString(),
    periodo: rango.periodo,
  };
}

async function computeVentasAnuncios(usuarioId, query = {}, deps = {}) {
  const uid = String(usuarioId || "").trim();
  if (!uid) {
    throw httpError("No autenticado", 401, "VENTAS_ANUNCIOS_AUTH");
  }
  const now = deps.now instanceof Date ? deps.now : new Date();
  const rango = resolverRango(query, now);
  const conexionWhatsappId = normalizarConexion(
    query.conexion_whatsapp_id || query.conexionWhatsappId || null
  );
  const flujoId = String(query.flujo_id || query.flujoId || "").trim();

  const lectura = await leerInforme(
    {
      usuarioId: uid,
      periodo: rango.periodo,
      desde: rango.desde,
      hasta: rango.hasta,
      conexionWhatsappId,
      flujoId: flujoId || null,
    },
    deps
  );

  const resumen = computeVentasPorAnuncios({
    leads: lectura.leads,
    ventas: lectura.ventas,
    conexionWhatsappId,
    flujoId: flujoId || null,
  });

  const agrupacionDisponible = lectura.agrupacionDisponible !== false;
  const grupos = agrupacionDisponible
    ? agruparOrigenesPorFlujo({
        origenes: resumen.origenes,
        flujos: lectura.flujos,
        flujoId: flujoId || null,
      })
    : gruposSinAgrupar(resumen.origenes);

  return {
    ok: true,
    leidoEn: now.toISOString(),
    rango,
    flujoIgnorado: false,
    avisoOrigen: AVISO_ORIGEN,
    avisoFlujo: flujoId ? AVISO_FLUJO : null,
    avisoAgrupacion: agrupacionDisponible ? AVISO_AGRUPACION : AVISO_AGRUPACION_ERROR,
    agrupacionDisponible,
    kpis: {
      leadsUnicos: resumen.leadsUnicos,
      ventas: resumen.ventas,
      ingresosPorMoneda: resumen.ingresosPorMoneda,
    },
    origenes: resumen.origenes,
    grupos,
    origenesTotal: resumen.origenesTotal,
    origenesOmitidos: resumen.origenesOmitidos,
    ventasFueraDeTabla: resumen.ventasFueraDeTabla,
    sinLinea: resumen.sinLinea,
  };
}

module.exports = {
  AVISO_ORIGEN,
  AVISO_FLUJO,
  AVISO_AGRUPACION,
  AVISO_AGRUPACION_ERROR,
  VENTANA_INFORME_MS,
  computeVentasAnuncios,
};
