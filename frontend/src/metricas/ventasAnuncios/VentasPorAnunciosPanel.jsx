import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSocket } from "../../context/SocketProvider";
import { apiConexionWhatsappParam } from "../../utils/conexionesInbox";
import { buildMetricasParams, formatNum, formatRevenueMoney } from "../format";
import {
  METRICAS_SECTION_OPEN_DELAY_MS,
  buildMetricasCacheKey,
  loadMetricasCached,
  metricasCacheEpoch,
  metricasResultIsCurrent,
  readMetricasCache,
} from "../metricasQueryCache";
import {
  CACHE_VISUAL_VENTAS_ANUNCIOS_DECIDE_LECTURA,
  RECARGAR_METRICAS_POR_CAMBIO_DE_PERIODO,
  decidirConsultaVentasAnuncios,
  filtrosPendientesDeConsulta,
  firmaTemporalConsulta,
  paramsDeAperturaSeccion,
  paramsPeriodoConFiltrosAplicados,
} from "../cargaManual";
import { VentasAnunciosApiError, fetchVentasPorAnuncios } from "./api";
import {
  AVISO_AGRUPACION,
  AVISO_AGRUPACION_ERROR,
  AVISO_FLUJO,
  AVISO_ORIGEN,
  CACHE_SECTION,
  INDICACION_COMPARTIDO,
  gruposDeRespuesta,
  paginarOrigenes,
} from "./vista.js";

function horaLectura(iso) {
  const date = iso ? new Date(iso) : null;
  if (!date || Number.isNaN(date.getTime())) return "";
  return date.toLocaleString("es-BO", {
    timeZone: "America/La_Paz",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function IngresosLista({ items }) {
  if (!items?.length) {
    return <p className="ventasAnunciosValor">Sin ingresos</p>;
  }
  return (
    <div className="ventasAnunciosMonedas">
      {items.map((item) => (
        <div key={item.moneda} className="ventasAnunciosMonedaFila">
          <span>{item.moneda}</span>
          <strong>{formatRevenueMoney(item.monto, item.moneda)}</strong>
        </div>
      ))}
    </div>
  );
}

export default function VentasPorAnunciosPanel({
  periodo = "hoy",
  customRange = null,
  flujoId = "",
  conexionSeleccionadaId = null,
  conexionesLoading = false,
  consultaAplicada = null,
  consultaInicial = null,
  filtrosPendientes = false,
  reloadRef,
}) {
  const usuarioId = useSocket()?.usuarioId ?? null;
  const [data, setData] = useState(null);
  const [dataKey, setDataKey] = useState(null);
  const [fetchedAt, setFetchedAt] = useState(null);
  const [gruposAbiertos, setGruposAbiertos] = useState(() => new Set());
  const [paginasGrupo, setPaginasGrupo] = useState({});
  const [loading, setLoading] = useState(true);
  const [updating, setUpdating] = useState(false);
  const [error, setError] = useState(null);
  const requestGenRef = useRef(0);
  const dataRef = useRef(null);
  const dataKeyRef = useRef(null);
  const keyNowRef = useRef(null);
  const aperturaHechaRef = useRef(false);
  const firmaAperturaRef = useRef(null);

  const params = useMemo(() => {
    const conn = apiConexionWhatsappParam(conexionSeleccionadaId);
    return buildMetricasParams(periodo, flujoId || undefined, conn || undefined, customRange);
  }, [periodo, flujoId, conexionSeleccionadaId, customRange]);

  const filtersReady =
    !conexionesLoading &&
    conexionSeleccionadaId != null &&
    !(params.periodo === "custom" && (!params.desde || !params.hasta));

  const pendientes = filtrosPendientesDeConsulta(params, consultaAplicada);
  const paramsApertura = paramsDeAperturaSeccion({
    seleccionados: params,
    aplicados: consultaAplicada,
    pendientes,
  });
  const paramsPeriodo = useMemo(
    () => paramsPeriodoConFiltrosAplicados(params, consultaAplicada, consultaInicial),
    [params, consultaAplicada, consultaInicial]
  );

  const cacheKey = useMemo(
    () =>
      buildMetricasCacheKey({
        usuarioId,
        periodo: params.periodo,
        desde: params.desde || null,
        hasta: params.hasta || null,
        flujoId: params.flujo_id || null,
        conexionWhatsappId: params.conexion_whatsapp_id || null,
        section: CACHE_SECTION,
      }),
    [usuarioId, params]
  );
  const cacheKeyApertura = useMemo(
    () =>
      buildMetricasCacheKey({
        usuarioId,
        periodo: paramsApertura.periodo,
        desde: paramsApertura.desde || null,
        hasta: paramsApertura.hasta || null,
        flujoId: paramsApertura.flujo_id || null,
        conexionWhatsappId: paramsApertura.conexion_whatsapp_id || null,
        section: CACHE_SECTION,
      }),
    [usuarioId, paramsApertura]
  );
  const cacheKeyPeriodo = useMemo(
    () =>
      buildMetricasCacheKey({
        usuarioId,
        periodo: paramsPeriodo.periodo,
        desde: paramsPeriodo.desde || null,
        hasta: paramsPeriodo.hasta || null,
        flujoId: paramsPeriodo.flujo_id || null,
        conexionWhatsappId: paramsPeriodo.conexion_whatsapp_id || null,
        section: CACHE_SECTION,
      }),
    [usuarioId, paramsPeriodo]
  );

  const applyData = useCallback((next, key, at) => {
    dataRef.current = next;
    dataKeyRef.current = key;
    setData(next);
    setDataKey(key);
    setFetchedAt(at || Date.now());
    setPaginasGrupo({});
    const grupos = gruposDeRespuesta(next);
    setGruposAbiertos(grupos.length === 1 ? new Set([grupos[0].id]) : new Set());
    setError(null);
  }, []);

  const paramsRef = useRef(params);
  const paramsAperturaRef = useRef(paramsApertura);
  const paramsPeriodoRef = useRef(paramsPeriodo);
  const cacheKeyRef = useRef(cacheKey);
  const cacheKeyAperturaRef = useRef(cacheKeyApertura);
  const cacheKeyPeriodoRef = useRef(cacheKeyPeriodo);
  paramsRef.current = params;
  paramsAperturaRef.current = paramsApertura;
  paramsPeriodoRef.current = paramsPeriodo;
  cacheKeyRef.current = cacheKey;
  cacheKeyAperturaRef.current = cacheKeyApertura;
  cacheKeyPeriodoRef.current = cacheKeyPeriodo;

  const load = useCallback(
    async ({ force = true, usarSeleccion = false, usarPeriodoAplicado = false, motivo = "actualizar" } = {}) => {
      const decision = decidirConsultaVentasAnuncios({ abierto: true, motivo });
      if (!decision.consultar || !filtersReady || !usuarioId) return;
      const key = usarSeleccion
        ? cacheKeyRef.current
        : usarPeriodoAplicado
          ? cacheKeyPeriodoRef.current
          : cacheKeyAperturaRef.current;
      const paramsConsulta = usarSeleccion
        ? paramsRef.current
        : usarPeriodoAplicado
          ? paramsPeriodoRef.current
          : paramsAperturaRef.current;
      const capturedEpoch = metricasCacheEpoch(usuarioId, CACHE_SECTION);
      const gen = ++requestGenRef.current;
      const had = dataRef.current != null;
      if (had) setUpdating(true);
      else setLoading(true);
      if (!had) setError(null);

      try {
        const res = await loadMetricasCached(
          key,
          () => fetchVentasPorAnuncios(paramsConsulta),
          { force: force || decision.forzar || !CACHE_VISUAL_VENTAS_ANUNCIOS_DECIDE_LECTURA }
        );
        if (requestGenRef.current !== gen) return;
        if (!metricasResultIsCurrent(key, res, capturedEpoch)) return;
        const cached = readMetricasCache(key);
        applyData(res, key, cached?.fetchedAt || Date.now());
      } catch (err) {
        if (requestGenRef.current !== gen) return;
        if (metricasCacheEpoch(usuarioId, CACHE_SECTION) !== capturedEpoch) return;
        const msg =
          err instanceof VentasAnunciosApiError
            ? err.message
            : "No se pudieron cargar las ventas por anuncios";
        setError(msg);
        if (!had) {
          dataRef.current = null;
          dataKeyRef.current = key;
          setData(null);
          setDataKey(key);
          setFetchedAt(null);
        }
      } finally {
        if (requestGenRef.current === gen) {
          setLoading(false);
          setUpdating(false);
        }
      }
    },
    [filtersReady, usuarioId, applyData]
  );

  const loadRef = useRef(load);

  useEffect(() => {
    keyNowRef.current = cacheKey;
    loadRef.current = load;
  }, [cacheKey, load]);

  useEffect(() => {
    if (!reloadRef) return undefined;
    reloadRef.current = () =>
      loadRef.current({ force: true, usarSeleccion: true, motivo: "actualizar" });
    return () => {
      reloadRef.current = null;
    };
  }, [reloadRef]);

  const firmaTemporal = firmaTemporalConsulta(params);

  useEffect(() => {
    let cancelled = false;
    const ready = Boolean(filtersReady && usuarioId);
    const cambioPeriodo =
      RECARGAR_METRICAS_POR_CAMBIO_DE_PERIODO &&
      aperturaHechaRef.current &&
      firmaAperturaRef.current != null &&
      firmaAperturaRef.current !== firmaTemporal;
    const motivo = cambioPeriodo ? "periodo" : "abrir";
    const decision = decidirConsultaVentasAnuncios({ abierto: true, motivo });
    const timer = setTimeout(() => {
      if (cancelled) return;
      if (!ready) {
        setLoading(false);
        setUpdating(false);
        return;
      }
      if (!decision.consultar) return;
      if (aperturaHechaRef.current && !cambioPeriodo) return;

      aperturaHechaRef.current = true;
      firmaAperturaRef.current = firmaTemporalConsulta(paramsRef.current);

      const key = cambioPeriodo ? cacheKeyPeriodoRef.current : cacheKeyAperturaRef.current;
      const cached = readMetricasCache(key);
      if (
        !cambioPeriodo &&
        CACHE_VISUAL_VENTAS_ANUNCIOS_DECIDE_LECTURA &&
        cached?.data != null
      ) {
        applyData(cached.data, key, cached.fetchedAt);
        setLoading(false);
        setUpdating(false);
        return;
      }

      if (cached?.data != null && dataRef.current == null) {
        applyData(cached.data, key, cached.fetchedAt);
      }
      const sameKey = dataRef.current != null;
      setLoading(!sameKey);
      setUpdating(sameKey);
      loadRef.current({
        force: true,
        usarSeleccion: false,
        usarPeriodoAplicado: cambioPeriodo,
        motivo,
      });
    }, ready && !cambioPeriodo ? METRICAS_SECTION_OPEN_DELAY_MS : 0);

    return () => {
      cancelled = true;
      clearTimeout(timer);
      requestGenRef.current += 1;
    };
  }, [filtersReady, usuarioId, applyData, firmaTemporal]);

  const visible = data;
  const grupos = gruposDeRespuesta(visible);
  const hora = horaLectura(visible?.leidoEn) || (fetchedAt ? horaLectura(new Date(fetchedAt).toISOString()) : "");

  function alternarGrupo(grupoId) {
    setGruposAbiertos((actual) => {
      const siguiente = new Set(actual);
      if (siguiente.has(grupoId)) siguiente.delete(grupoId);
      else siguiente.add(grupoId);
      return siguiente;
    });
  }
  const avisoRecarga = visible && error && !loading && !updating ? error : null;
  const flujoSeleccionado = String(flujoId || "").trim();
  const flujoDeDatos = filtrosPendientes
    ? String(consultaAplicada?.flujo_id || "").trim()
    : String(flujoSeleccionado || consultaAplicada?.flujo_id || "").trim();
  const avisoFlujoVisible =
    flujoSeleccionado || flujoDeDatos ? visible?.avisoFlujo || AVISO_FLUJO : null;

  return (
    <div id="ventas-anuncios-panel">
      <p className="ventasAnunciosAviso" role="note">
        {visible?.avisoOrigen || AVISO_ORIGEN}
      </p>
      <p className="ventasAnunciosAvisoSecundario">
        Solo se cuentan leads de anuncios de Meta con ctwa_ad_id válido. Las entradas se cuentan por ese ID.
      </p>
      {avisoFlujoVisible ? (
        <p className="ventasAnunciosAviso" role="note">
          {avisoFlujoVisible}
        </p>
      ) : null}
      {filtrosPendientes ? (
        <p className="ventasAnunciosAvisoSecundario" role="status">
          {updating
            ? "Actualizando la consulta seleccionada…"
            : "Los datos mostrados corresponden a la última consulta. Pulsa Actualizar para usar los filtros seleccionados."}
        </p>
      ) : null}
      {!visible && loading ? (
        <div className="ventasAnunciosEstado">
          <strong>Cargando ventas por anuncios…</strong>
        </div>
      ) : null}

      {!visible && error && !loading ? (
        <div className="ventasAnunciosEstado">
          <strong>No se pudieron cargar las ventas por anuncios</strong>
          <p>{error}</p>
          <button
            type="button"
            className="refreshBtn"
            onClick={() => load({ force: true, usarSeleccion: true, motivo: "reintentar" })}
          >
            Reintentar
          </button>
        </div>
      ) : null}

      {visible ? (
        <>
          {avisoRecarga ? (
            <div className="ventasAnunciosEstado ventasAnunciosEstadoWarn">
              <strong>No se pudo actualizar. Se conservan los datos anteriores.</strong>
              <p>{avisoRecarga}</p>
              {hora ? <p>Última lectura completa: {hora}</p> : null}
            </div>
          ) : (
            <p className="ventasAnunciosHora">
              {updating ? "Actualizando…" : hora ? `Lectura completa: ${hora}` : "Lectura completa"}
            </p>
          )}

          <div className="ventasAnunciosKpiGrid">
            <div className="mainCard green ventasAnunciosKpi">
              <div className="cardTop">
                <div className="icon">⚡</div>
                <strong className="ventasAnunciosKpiTitle">Leads únicos</strong>
              </div>
              <p className="ventasAnunciosValor">{formatNum(visible.kpis.leadsUnicos)}</p>
              <span className="ventasAnunciosKpiChip">
                {flujoDeDatos
                  ? "Personas distintas de toda la conexión y el periodo, no solo del flujo"
                  : "Personas distintas que llegaron desde un anuncio"}
              </span>
            </div>
            <div className="mainCard purple ventasAnunciosKpi">
              <div className="cardTop">
                <div className="icon">💎</div>
                <strong className="ventasAnunciosKpiTitle">Ventas atribuidas</strong>
              </div>
              <p className="ventasAnunciosValor">{formatNum(visible.kpis.ventas)}</p>
              <span className="ventasAnunciosKpiChip">
                {flujoDeDatos
                  ? "Solo ventas del flujo seleccionado con anuncio válido anterior a la compra"
                  : "Solo ventas con anuncio válido anterior a la compra"}
              </span>
            </div>
            <div className="mainCard orange ventasAnunciosKpi">
              <div className="cardTop">
                <div className="icon">🚀</div>
                <strong className="ventasAnunciosKpiTitle">Ingresos</strong>
              </div>
              <IngresosLista items={visible.kpis.ingresosPorMoneda} />
              <span className="ventasAnunciosKpiChip">Separados por moneda, solo de ventas atribuidas</span>
            </div>
          </div>

          {visible.sinLinea ? (
            <div className="ventasAnunciosSinLinea">
              <h3>Registros sin línea</h3>
              <p>No se mezclan con los leads ni con las ventas que sí tienen línea.</p>
              <div className="ventasAnunciosSinLineaGrid">
                <div>
                  <span>Leads únicos</span>
                  <strong>{formatNum(visible.sinLinea.leadsUnicos)}</strong>
                </div>
                <div>
                  <span>Entradas</span>
                  <strong>{formatNum(visible.sinLinea.entradas)}</strong>
                </div>
                <div>
                  <span>Ventas atribuidas</span>
                  <strong>{formatNum(visible.sinLinea.ventas)}</strong>
                </div>
              </div>
              <IngresosLista items={visible.sinLinea.ingresosPorMoneda} />
            </div>
          ) : null}

          <div className="ventasAnunciosTableBlock">
            <div className="ventasAnunciosTableHead">
              <h3>Leads y entradas por ID de origen</h3>
              <p>
                La suma de leads únicos por origen puede ser mayor que el total general, porque una
                persona puede entrar por más de un origen.
                {flujoDeDatos
                  ? " Los leads de cada origen corresponden a toda la conexión y al periodo. Las ventas de cada origen corresponden al flujo seleccionado."
                  : ""}
              </p>
              <p>
                Si un anuncio tiene ventas atribuidas y no tiene leads en este periodo, igual aparece
                en la tabla con 0 leads y 0 entradas. Esas ventas siguen en los totales.
              </p>
              <p>
                {visible.agrupacionDisponible === false
                  ? visible.avisoAgrupacion || AVISO_AGRUPACION_ERROR
                  : visible.avisoAgrupacion || AVISO_AGRUPACION}
              </p>
            </div>
            {grupos.length === 0 ? (
              <div className="ventasAnunciosEmpty">
                <strong>Sin orígenes en este periodo</strong>
                <p>No hay leads de anuncios ni ventas atribuidas para los filtros actuales.</p>
              </div>
            ) : (
              <div className="ventasAnunciosAccordion">
                {grupos.map((grupo) => {
                  const abierto = gruposAbiertos.has(grupo.id);
                  const tabla = paginarOrigenes(grupo.origenes, paginasGrupo[grupo.id] || 1);
                  const cantidad =
                    grupo.tipo === "flujo"
                      ? grupo.anunciosConfigurados
                      : grupo.origenes.length;
                  const etiquetaCantidad =
                    grupo.tipo === "flujo"
                      ? cantidad === 1
                        ? "1 anuncio configurado"
                        : `${formatNum(cantidad)} anuncios configurados`
                      : cantidad === 1
                        ? "1 anuncio"
                        : `${formatNum(cantidad)} anuncios`;
                  return (
                    <section key={grupo.id} className="ventasAnunciosGrupo">
                      <button
                        type="button"
                        className="ventasAnunciosGrupoToggle"
                        aria-expanded={abierto}
                        onClick={() => alternarGrupo(grupo.id)}
                      >
                        <span>
                          <strong>{grupo.nombre}</strong>
                          <small>{etiquetaCantidad}</small>
                        </span>
                        <span aria-hidden="true">{abierto ? "▾" : "▸"}</span>
                      </button>
                      {abierto ? (
                        <div className="ventasAnunciosGrupoBody">
                          <div className="ventasAnunciosTableWrap">
                            <table className="ventasAnunciosTable">
                              <thead>
                                <tr>
                                  <th scope="col">ID de anuncio</th>
                                  <th scope="col">Leads únicos</th>
                                  <th scope="col">Entradas</th>
                                  <th scope="col">Ventas</th>
                                </tr>
                              </thead>
                              <tbody>
                                {tabla.rows.length === 0 ? (
                                  <tr>
                                    <td colSpan={4}>
                                      <div className="ventasAnunciosEmpty">
                                        <strong>Sin anuncios en este periodo</strong>
                                        <p>Este grupo no tiene leads ni ventas atribuidas para los filtros actuales.</p>
                                      </div>
                                    </td>
                                  </tr>
                                ) : (
                                  tabla.rows.map((origen) => (
                                    <tr key={origen.origenId}>
                                      <td>
                                        {origen.origenId}
                                        {origen.compartidoConOtrosFlujos ? (
                                          <small className="ventasAnunciosCompartido">
                                            {INDICACION_COMPARTIDO}
                                          </small>
                                        ) : null}
                                      </td>
                                      <td>{formatNum(origen.leadsUnicos)}</td>
                                      <td>{formatNum(origen.entradas)}</td>
                                      <td>{formatNum(origen.ventas)}</td>
                                    </tr>
                                  ))
                                )}
                              </tbody>
                            </table>
                          </div>
                          {tabla.totalPages > 1 ? (
                            <div className="ventasAnunciosPager">
                              <button
                                type="button"
                                className="refreshBtn"
                                disabled={tabla.page <= 1}
                                onClick={() =>
                                  setPaginasGrupo((actual) => ({
                                    ...actual,
                                    [grupo.id]: tabla.page - 1,
                                  }))
                                }
                              >
                                Anterior
                              </button>
                              <span>
                                Página {tabla.page} de {tabla.totalPages}
                              </span>
                              <button
                                type="button"
                                className="refreshBtn"
                                disabled={tabla.page >= tabla.totalPages}
                                onClick={() =>
                                  setPaginasGrupo((actual) => ({
                                    ...actual,
                                    [grupo.id]: tabla.page + 1,
                                  }))
                                }
                              >
                                Siguiente
                              </button>
                            </div>
                          ) : null}
                        </div>
                      ) : null}
                    </section>
                  );
                })}
              </div>
            )}
            {visible.origenesOmitidos > 0 ? (
              <p className="ventasAnunciosAvisoSecundario">
                Se muestran {formatNum(visible.origenes.length)} de {formatNum(visible.origenesTotal)}{" "}
                orígenes. Los totales incluyen todos.
              </p>
            ) : null}
            {Number(visible.ventasFueraDeTabla) > 0 ? (
              <div className="ventasAnunciosSinLinea">
                <h3>Ventas atribuidas fuera de esta tabla</h3>
                <p>
                  Hay {formatNum(visible.ventasFueraDeTabla)} ventas atribuidas cuyo anuncio no entra
                  en las filas mostradas. Siguen incluidas en los totales de ventas e ingresos.
                </p>
              </div>
            ) : null}
          </div>
        </>
      ) : null}
    </div>
  );
}
