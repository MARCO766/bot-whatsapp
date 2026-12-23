/**
 * Política de actualización manual de Métricas y Ventas por Anuncios.
 * Los filtros seleccionados no disparan consultas. Socket.IO no recarga.
 * La caché visual no decide si una lectura nueva puede omitirse.
 */

export const RECARGAR_METRICAS_POR_SOCKET = false;
export const RECARGAR_METRICAS_POR_CAMBIO_DE_FILTROS = false;
export const CACHE_VISUAL_VENTAS_ANUNCIOS_DECIDE_LECTURA = false;

export function firmaConsultaMetricas(params = {}) {
  const flujo = params.flujo_id ?? params.flujoId ?? null;
  const conexion = params.conexion_whatsapp_id ?? params.conexionWhatsappId ?? null;
  return JSON.stringify({
    periodo: params.periodo == null ? "" : String(params.periodo),
    desde: params.desde || null,
    hasta: params.hasta || null,
    flujoId: flujo == null || String(flujo).trim() === "" ? null : String(flujo),
    conexion: conexion == null || String(conexion).trim() === "" ? null : String(conexion),
  });
}

export function filtrosPendientesDeConsulta(seleccionados, aplicados) {
  if (!aplicados) return false;
  return firmaConsultaMetricas(seleccionados) !== firmaConsultaMetricas(aplicados);
}

export function paramsDeAperturaSeccion({ seleccionados, aplicados, pendientes }) {
  if (pendientes && aplicados) return aplicados;
  return seleccionados;
}

function fechaCorta(iso) {
  const date = iso ? new Date(iso) : null;
  if (!date || Number.isNaN(date.getTime())) return "";
  const day = String(date.getDate()).padStart(2, "0");
  const month = String(date.getMonth() + 1).padStart(2, "0");
  return `${day}/${month}/${date.getFullYear()}`;
}

export function describirFiltrosMetricas(params, contexto = {}) {
  if (!params) return "Sin consulta";
  const periodo = String(params.periodo || "hoy");
  let periodoTexto = periodo;
  if (periodo === "custom" && params.desde && params.hasta) {
    const desde = fechaCorta(params.desde);
    const hasta = fechaCorta(params.hasta);
    periodoTexto = desde && hasta ? `${desde} → ${hasta}` : "Rango personalizado";
  } else if (periodo === "hoy") periodoTexto = "Hoy";
  else if (periodo === "ayer") periodoTexto = "Ayer";
  else if (periodo === "7d") periodoTexto = "7 días";
  else if (periodo === "30d") periodoTexto = "30 días";
  else if (periodo === "90d") periodoTexto = "90 días";

  const conexionId = params.conexion_whatsapp_id || null;
  const linea = !conexionId
    ? "Todas las líneas"
    : contexto.etiquetaLinea?.(conexionId) || `Línea ${conexionId}`;
  const flujoId = params.flujo_id || null;
  const flujo = !flujoId
    ? "Todos los flujos"
    : contexto.nombreFlujo?.(flujoId) || `Flujo ${flujoId}`;
  return `${periodoTexto} · ${linea} · ${flujo}`;
}

export function decidirConsultaVentasAnuncios({ abierto, motivo }) {
  if (!abierto) return { consultar: false, forzar: false };
  if (motivo === "abrir" || motivo === "actualizar" || motivo === "reintentar") {
    return { consultar: true, forzar: true };
  }
  return { consultar: false, forzar: false };
}

export function crearSesionActualizacionManual({
  consultarNucleo,
  consultarVentas,
} = {}) {
  let seleccionados = { periodo: "hoy" };
  let aplicados = null;
  let datosNucleo = null;
  let datosVentas = null;
  let leidoEnVentas = null;
  let errorNucleo = null;
  let errorVentas = null;
  let ventasAbiertas = false;
  let inicioHecho = false;
  let consultasNucleo = 0;
  let consultasVentas = 0;
  let nucleoEnCurso = null;
  let ventasEnCurso = null;
  let firmaNucleoEnCurso = null;
  let firmaVentasEnCurso = null;

  const snapshot = () => ({
    seleccionados,
    aplicados,
    datosNucleo,
    datosVentas,
    leidoEnVentas,
    errorNucleo,
    errorVentas,
    ventasAbiertas,
    consultasNucleo,
    consultasVentas,
    filtrosPendientes: filtrosPendientesDeConsulta(seleccionados, aplicados),
  });

  async function correrNucleo(params) {
    const firma = firmaConsultaMetricas(params);
    if (nucleoEnCurso && firmaNucleoEnCurso === firma) return nucleoEnCurso;
    consultasNucleo += 1;
    firmaNucleoEnCurso = firma;
    const pedido = Promise.resolve()
      .then(() => consultarNucleo(params))
      .then((data) => {
        datosNucleo = data;
        aplicados = params;
        errorNucleo = null;
        return data;
      })
      .catch((err) => {
        errorNucleo = err?.message || "Error al cargar métricas";
        throw err;
      })
      .finally(() => {
        if (nucleoEnCurso === pedido) {
          nucleoEnCurso = null;
          firmaNucleoEnCurso = null;
        }
      });
    nucleoEnCurso = pedido;
    return pedido;
  }

  async function correrVentas(params) {
    const decision = decidirConsultaVentasAnuncios({
      abierto: ventasAbiertas,
      motivo: "actualizar",
    });
    if (!decision.consultar) return null;
    const firma = firmaConsultaMetricas(params);
    if (ventasEnCurso && firmaVentasEnCurso === firma) return ventasEnCurso;
    consultasVentas += 1;
    firmaVentasEnCurso = firma;
    const pedido = Promise.resolve()
      .then(() => consultarVentas(params))
      .then((data) => {
        datosVentas = data;
        leidoEnVentas = data?.leidoEn || new Date().toISOString();
        errorVentas = null;
        return data;
      })
      .catch((err) => {
        errorVentas = err?.message || "No se pudieron cargar las ventas por anuncios";
        throw err;
      })
      .finally(() => {
        if (ventasEnCurso === pedido) {
          ventasEnCurso = null;
          firmaVentasEnCurso = null;
        }
      });
    ventasEnCurso = pedido;
    return pedido;
  }

  return {
    snapshot,
    seleccionarFiltros(next) {
      seleccionados = next;
      return snapshot();
    },
    async abrirMetricas() {
      if (inicioHecho) return snapshot();
      inicioHecho = true;
      try {
        await correrNucleo(seleccionados);
      } catch {
        /* conservar estado previo */
      }
      return snapshot();
    },
    eventoSocket() {
      return snapshot();
    },
    esperar() {
      return snapshot();
    },
    async abrirVentas() {
      ventasAbiertas = true;
      const params = paramsDeAperturaSeccion({
        seleccionados,
        aplicados,
        pendientes: filtrosPendientesDeConsulta(seleccionados, aplicados),
      });
      try {
        await correrVentas(params);
      } catch {
        /* conservar datos anteriores */
      }
      return snapshot();
    },
    cerrarVentas() {
      ventasAbiertas = false;
      return snapshot();
    },
    async actualizar() {
      const tareas = [correrNucleo(seleccionados)];
      if (ventasAbiertas) tareas.push(correrVentas(seleccionados));
      await Promise.allSettled(tareas);
      return snapshot();
    },
  };
}
