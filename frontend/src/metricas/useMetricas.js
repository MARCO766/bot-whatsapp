import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  MetricasApiError,
  fetchMetricasDiagnostico,
  fetchMetricasFlujos,
  fetchMetricasFunnel,
  fetchMetricasHeatmap,
  fetchMetricasResumen,
  fetchMetricasSeries,
  fetchFlujosLista,
} from "./api";
import { buildMetricasParams } from "./format";
import { useSocketEvent } from "../hooks/useSocketEvent";
import { useDebouncedCallback } from "../hooks/useDebouncedCallback";
import { useSocket } from "../context/SocketProvider";
import { RT } from "../realtime/events";
import { apiConexionWhatsappParam } from "../utils/conexionesInbox";
import { metricasSectionView } from "./metricasSectionView";
import {
  RECARGAR_METRICAS_POR_CAMBIO_DE_FILTROS,
  RECARGAR_METRICAS_POR_CAMBIO_DE_PERIODO,
  RECARGAR_METRICAS_POR_SOCKET,
  filtrosPendientesDeConsulta,
  firmaConsultaMetricas,
  firmaTemporalConsulta,
  copiarParamsConsulta,
  paramsDeAperturaSeccion,
  paramsPeriodoConFiltrosAplicados,
} from "./cargaManual";
import {
  METRICAS_SECTION_OPEN_DELAY_MS,
  buildMetricasCacheKey,
  dropMetricasCacheExceptUser,
  isMetricasCacheFresh,
  loadMetricasCached,
  metricasCacheEpoch,
  metricasResultIsCurrent,
  readMetricasCache,
  retireMetricasCache,
} from "./metricasQueryCache";

export { metricasSectionView };

const LAZY_FETCHERS = {
  series: fetchMetricasSeries,
  diagnostico: fetchMetricasDiagnostico,
};

function initialPending() {
  return {
    resumen: true,
    funnel: false,
    series: false,
    flujos: false,
    diagnostico: false,
    heatmap: false,
  };
}

function idlePending() {
  return {
    resumen: false,
    funnel: false,
    series: false,
    flujos: false,
    diagnostico: false,
    heatmap: false,
  };
}

function initialSectionError() {
  return {
    resumen: null,
    funnel: null,
    series: null,
    flujos: null,
    diagnostico: null,
    heatmap: null,
  };
}

export function useMetricas(
  periodo = "7d",
  flujoId = "",
  conexionWhatsappId = null,
  conexionesLoading = false,
  uiOcultar = {},
  customRange = null,
  sectionOpen = {}
) {
  const usuarioId = useSocket()?.usuarioId ?? null;
  const seriesOpen = Boolean(sectionOpen.series);
  const diagnosticoOpen = Boolean(sectionOpen.diagnostico);
  const hideFunnel = Boolean(uiOcultar.embudoReal);
  const hideHeatmap = Boolean(uiOcultar.heatmapHorario);
  const hideFlujos = Boolean(uiOcultar.metricasPorFlujo);

  const [resumen, setResumen] = useState(null);
  const [funnel, setFunnel] = useState(null);
  const [series, setSeries] = useState(null);
  const [seriesKey, setSeriesKey] = useState(null);
  const [flujos, setFlujos] = useState(null);
  const [diagnostico, setDiagnostico] = useState(null);
  const [diagnosticoKey, setDiagnosticoKey] = useState(null);
  const [heatmap, setHeatmap] = useState(null);
  const [flujosLista, setFlujosLista] = useState([]);
  const [pending, setPending] = useState(initialPending);
  const [sectionError, setSectionError] = useState(initialSectionError);
  const [authError, setAuthError] = useState(null);
  const [consultaAplicada, setConsultaAplicada] = useState(null);
  const [consultaInicial, setConsultaInicial] = useState(null);
  const requestSeqRef = useRef(0);
  const lazyGenRef = useRef({ series: 0, diagnostico: 0 });
  const seriesOpenRef = useRef(seriesOpen);
  const diagnosticoOpenRef = useRef(diagnosticoOpen);
  const usuarioIdRef = useRef(usuarioId);
  const dataRef = useRef({ series: null, diagnostico: null });
  const appliedRef = useRef({ series: null, diagnostico: null });
  const keyNowRef = useRef({ series: null, diagnostico: null });
  const inicioRef = useRef(false);
  const nucleoEnCursoRef = useRef(null);
  const firmaTemporalRef = useRef(null);
  const consultaInicialRef = useRef(null);
  seriesOpenRef.current = seriesOpen;
  diagnosticoOpenRef.current = diagnosticoOpen;
  usuarioIdRef.current = usuarioId;

  const params = useMemo(() => {
    const conn = apiConexionWhatsappParam(conexionWhatsappId);
    return buildMetricasParams(periodo, flujoId || undefined, conn || undefined, customRange);
  }, [periodo, flujoId, conexionWhatsappId, customRange]);

  const filtersReady =
    !conexionesLoading &&
    conexionWhatsappId != null &&
    !(params.periodo === "custom" && (!params.desde || !params.hasta));

  const paramsRef = useRef(params);
  const filtersReadyRef = useRef(filtersReady);
  const consultaAplicadaRef = useRef(consultaAplicada);
  paramsRef.current = params;
  filtersReadyRef.current = filtersReady;
  consultaAplicadaRef.current = consultaAplicada;

  const filtrosPendientes = filtrosPendientesDeConsulta(params, consultaAplicada);

  const cacheKeyForParams = useCallback(
    (section, source) =>
      buildMetricasCacheKey({
        usuarioId,
        periodo: source.periodo,
        desde: source.desde || null,
        hasta: source.hasta || null,
        flujoId: source.flujo_id || null,
        conexionWhatsappId: source.conexion_whatsapp_id || null,
        section,
      }),
    [usuarioId]
  );

  const paramsApertura = paramsDeAperturaSeccion({
    seleccionados: params,
    aplicados: consultaAplicada,
    pendientes: filtrosPendientes,
  });
  const seriesKeyNow = useMemo(
    () => cacheKeyForParams("series", paramsApertura),
    [cacheKeyForParams, paramsApertura]
  );
  const diagnosticoKeyNow = useMemo(
    () => cacheKeyForParams("diagnostico", paramsApertura),
    [cacheKeyForParams, paramsApertura]
  );
  keyNowRef.current.series = seriesKeyNow;
  keyNowRef.current.diagnostico = diagnosticoKeyNow;

  useEffect(() => {
    if (usuarioId) dropMetricasCacheExceptUser(usuarioId);
  }, [usuarioId]);

  useEffect(() => () => {
    retireMetricasCache(usuarioIdRef.current);
  }, []);

  const loadFlujosLista = useCallback(async () => {
    if (conexionesLoading || conexionWhatsappId == null) return;
    try {
      const lista = await fetchFlujosLista();
      setFlujosLista(lista.flujos || []);
    } catch {
      /* conservar lista previa si falla el selector */
    }
  }, [conexionWhatsappId, conexionesLoading]);

  const loadCore = useCallback(async (paramsSolicitados) => {
    const ready = filtersReadyRef.current;
    const paramsConsulta = paramsSolicitados || paramsRef.current;
    if (!ready) {
      if (!conexionesLoading && conexionWhatsappId != null) {
        requestSeqRef.current += 1;
        setPending((current) => ({
          ...current,
          resumen: false,
          funnel: false,
          heatmap: false,
          flujos: false,
        }));
      }
      return;
    }
    const firma = firmaConsultaMetricas(paramsConsulta);
    if (nucleoEnCursoRef.current && nucleoEnCursoRef.current.firma === firma) {
      return nucleoEnCursoRef.current.promise;
    }
    const requestSeq = ++requestSeqRef.current;
    const stillCurrent = () => requestSeq === requestSeqRef.current;
    const jobs = [
      ["resumen", fetchMetricasResumen, setResumen],
    ];
    if (!hideFunnel) jobs.push(["funnel", fetchMetricasFunnel, setFunnel]);
    if (!hideHeatmap) jobs.push(["heatmap", fetchMetricasHeatmap, setHeatmap]);
    if (!hideFlujos) jobs.push(["flujos", fetchMetricasFlujos, setFlujos]);

    setAuthError(null);
    setPending((current) => {
      const next = { ...current };
      jobs.forEach(([key]) => {
        next[key] = true;
      });
      return next;
    });
    setSectionError((current) => {
      const next = { ...current };
      jobs.forEach(([key]) => {
        next[key] = null;
      });
      return next;
    });

    const promise = Promise.all(
      jobs.map(async ([key, fetcher, applyData]) => {
        try {
          const data = await fetcher(paramsConsulta);
          if (!stillCurrent()) return;
          applyData(data);
          setSectionError((current) => ({ ...current, [key]: null }));
          if (key === "resumen") setConsultaAplicada(paramsConsulta);
        } catch (err) {
          if (!stillCurrent()) return;
          if (err instanceof MetricasApiError && (err.code === "NO_AUTH" || err.status === 401)) {
            setAuthError(err.message);
            setPending(idlePending());
            return;
          }
          const msg =
            err instanceof MetricasApiError ? err.message : "Error al cargar métricas";
          setSectionError((current) => ({ ...current, [key]: msg }));
        } finally {
          if (stillCurrent()) {
            setPending((current) => ({ ...current, [key]: false }));
          }
        }
      })
    ).finally(() => {
      if (nucleoEnCursoRef.current && nucleoEnCursoRef.current.promise === promise) {
        nucleoEnCursoRef.current = null;
      }
    });

    nucleoEnCursoRef.current = { firma, promise };
    return promise;
  }, [conexionesLoading, conexionWhatsappId, hideFunnel, hideHeatmap, hideFlujos]);

  const loadLazy = useCallback(
    async (section, { force = false, usarSeleccion = false, paramsConsulta: paramsExplicitos = null } = {}) => {
      if (!filtersReadyRef.current || !usuarioId) return;
      if (section !== "series" && section !== "diagnostico") return;
      const paramsConsulta = paramsExplicitos
        || (usarSeleccion || !consultaAplicadaRef.current
          ? paramsRef.current
          : paramsDeAperturaSeccion({
              seleccionados: paramsRef.current,
              aplicados: consultaAplicadaRef.current,
              pendientes: filtrosPendientesDeConsulta(
                paramsRef.current,
                consultaAplicadaRef.current
              ),
            }));
      const key = cacheKeyForParams(section, paramsConsulta);
      const capturedEpoch = metricasCacheEpoch(usuarioId, section);
      const gen = ++lazyGenRef.current[section];
      const had = dataRef.current[section] != null;

      setPending((current) => ({ ...current, [section]: true }));
      if (!had) {
        setSectionError((current) => ({ ...current, [section]: null }));
      }

      const apply = (data) => {
        dataRef.current[section] = data;
        appliedRef.current[section] = key;
        if (section === "series") {
          setSeries(data);
          setSeriesKey(key);
        } else {
          setDiagnostico(data);
          setDiagnosticoKey(key);
        }
        setSectionError((current) => ({ ...current, [section]: null }));
      };

      try {
        const data = await loadMetricasCached(key, () => LAZY_FETCHERS[section](paramsConsulta), {
          force,
        });
        if (lazyGenRef.current[section] !== gen) return;
        if (!metricasResultIsCurrent(key, data, capturedEpoch)) return;
        apply(data);
      } catch (err) {
        if (lazyGenRef.current[section] !== gen) return;
        if (metricasCacheEpoch(usuarioId, section) !== capturedEpoch) return;
        if (err instanceof MetricasApiError && (err.code === "NO_AUTH" || err.status === 401)) {
          setAuthError(err.message);
          setPending(idlePending());
          return;
        }
        const msg =
          err instanceof MetricasApiError ? err.message : "Error al cargar métricas";
        setSectionError((current) => ({ ...current, [section]: msg }));
        if (!had) {
          dataRef.current[section] = null;
          appliedRef.current[section] = key;
          if (section === "series") {
            setSeries(null);
            setSeriesKey(key);
          } else {
            setDiagnostico(null);
            setDiagnosticoKey(key);
          }
        }
      } finally {
        if (lazyGenRef.current[section] === gen) {
          setPending((current) => ({ ...current, [section]: false }));
        }
      }
    },
    [usuarioId, cacheKeyForParams]
  );

  const loadLazyRef = useRef(loadLazy);
  loadLazyRef.current = loadLazy;
  const loadCoreRef = useRef(loadCore);
  loadCoreRef.current = loadCore;
  const loadFlujosListaRef = useRef(loadFlujosLista);
  loadFlujosListaRef.current = loadFlujosLista;

  const publishFresh = useCallback((section, key) => {
    if (!isMetricasCacheFresh(key)) return false;
    const cached = readMetricasCache(key);
    if (!cached || cached.data == null) return false;
    dataRef.current[section] = cached.data;
    appliedRef.current[section] = key;
    if (section === "series") {
      setSeries(cached.data);
      setSeriesKey(key);
    } else {
      setDiagnostico(cached.data);
      setDiagnosticoKey(key);
    }
    setSectionError((current) => ({ ...current, [section]: null }));
    setPending((current) => ({ ...current, [section]: false }));
    return true;
  }, []);

  useEffect(() => {
    if (!filtersReady || inicioRef.current) return undefined;
    if (RECARGAR_METRICAS_POR_CAMBIO_DE_FILTROS) return undefined;
    inicioRef.current = true;
    firmaTemporalRef.current = firmaTemporalConsulta(paramsRef.current);
    if (!consultaInicialRef.current) {
      const inicial = copiarParamsConsulta(paramsRef.current);
      consultaInicialRef.current = inicial;
      setConsultaInicial(inicial);
    }
    loadCoreRef.current(consultaInicialRef.current);
    loadFlujosListaRef.current();
    return undefined;
  }, [filtersReady]);

  const firmaTemporal = firmaTemporalConsulta(params);

  useEffect(() => {
    if (!RECARGAR_METRICAS_POR_CAMBIO_DE_PERIODO) return undefined;
    if (!filtersReady || !inicioRef.current) return undefined;
    if (firmaTemporalRef.current === firmaTemporal) return undefined;
    firmaTemporalRef.current = firmaTemporal;
    const paramsPeriodo = paramsPeriodoConFiltrosAplicados(
      paramsRef.current,
      consultaAplicadaRef.current,
      consultaInicialRef.current
    );
    loadCoreRef.current(paramsPeriodo);
    if (seriesOpenRef.current) {
      loadLazyRef.current("series", { force: true, paramsConsulta: paramsPeriodo });
    }
    if (diagnosticoOpenRef.current) {
      loadLazyRef.current("diagnostico", { force: true, paramsConsulta: paramsPeriodo });
    }
    return undefined;
  }, [filtersReady, firmaTemporal]);

  useEffect(() => {
    if (seriesOpen) return undefined;
    lazyGenRef.current.series += 1;
    setPending((current) => (current.series ? { ...current, series: false } : current));
    return undefined;
  }, [seriesOpen]);

  useEffect(() => {
    if (diagnosticoOpen) return undefined;
    lazyGenRef.current.diagnostico += 1;
    setPending((current) =>
      current.diagnostico ? { ...current, diagnostico: false } : current
    );
    return undefined;
  }, [diagnosticoOpen]);

  useEffect(() => {
    if (!seriesOpen || !filtersReady || !usuarioId) return undefined;
    if (publishFresh("series", seriesKeyNow)) return undefined;
    setPending((current) => ({ ...current, series: true }));
    const timer = setTimeout(() => {
      if (seriesOpenRef.current) loadLazyRef.current("series", { force: false });
    }, METRICAS_SECTION_OPEN_DELAY_MS);
    return () => clearTimeout(timer);
  }, [seriesOpen, filtersReady, usuarioId, publishFresh]);

  useEffect(() => {
    if (!diagnosticoOpen || !filtersReady || !usuarioId) return undefined;
    if (publishFresh("diagnostico", diagnosticoKeyNow)) return undefined;
    setPending((current) => ({ ...current, diagnostico: true }));
    const timer = setTimeout(() => {
      if (diagnosticoOpenRef.current) loadLazyRef.current("diagnostico", { force: false });
    }, METRICAS_SECTION_OPEN_DELAY_MS);
    return () => clearTimeout(timer);
  }, [diagnosticoOpen, filtersReady, usuarioId, publishFresh]);

  const reloadFlujosListaLive = useDebouncedCallback(() => {
    loadFlujosListaRef.current();
  }, 600);
  useSocketEvent(RT.FLUJO_GUARDADO, reloadFlujosListaLive, !RECARGAR_METRICAS_POR_SOCKET);

  const reload = useCallback(() => {
    loadCoreRef.current();
    loadFlujosListaRef.current();
    if (seriesOpenRef.current) {
      loadLazyRef.current("series", { force: true, usarSeleccion: true });
    }
    if (diagnosticoOpenRef.current) {
      loadLazyRef.current("diagnostico", { force: true, usarSeleccion: true });
    }
  }, []);

  const seriesVisible = series;
  const diagnosticoVisible = diagnostico;
  const seriesMismatch = seriesOpen && series == null && pending.series;
  const diagnosticoMismatch = diagnosticoOpen && diagnostico == null && pending.diagnostico;

  const updating =
    (pending.resumen && resumen != null) ||
    (seriesOpen && pending.series && seriesVisible != null) ||
    (diagnosticoOpen && pending.diagnostico && diagnosticoVisible != null) ||
    (pending.funnel && funnel != null) ||
    (pending.flujos && flujos != null) ||
    (pending.heatmap && heatmap != null);

  return {
    resumen,
    funnel,
    series: seriesVisible,
    flujos,
    diagnostico: diagnosticoVisible,
    heatmap,
    flujosLista,
    pending: {
      ...pending,
      series: seriesOpen && (pending.series || seriesMismatch),
      diagnostico: diagnosticoOpen && (pending.diagnostico || diagnosticoMismatch),
    },
    sectionError: {
      ...sectionError,
      series: sectionError.series,
      diagnostico: sectionError.diagnostico,
    },
    authError,
    updating,
    reload,
    consultaAplicada,
    consultaInicial,
    filtrosPendientes,
    paramsSeleccionados: params,
  };
}
