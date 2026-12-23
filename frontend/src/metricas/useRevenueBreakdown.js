import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { MetricasApiError, fetchMetricasRevenueBreakdown } from "./api";
import { buildRevenueBreakdownParams } from "./format";
import { useSocket } from "../context/SocketProvider";
import { apiConexionWhatsappParam } from "../utils/conexionesInbox";
import {
  filtrosPendientesDeConsulta,
  paramsDeAperturaSeccion,
} from "./cargaManual";
import {
  METRICAS_SECTION_OPEN_DELAY_MS,
  buildMetricasCacheKey,
  isMetricasCacheFresh,
  loadMetricasCached,
  metricasCacheEpoch,
  metricasResultIsCurrent,
  readMetricasCache,
} from "./metricasQueryCache";

export function useRevenueBreakdown(
  periodo = "7d",
  flujoId = "",
  conexionWhatsappId = null,
  conexionesLoading = false,
  customRange = null,
  enabled = false,
  consultaAplicada = null
) {
  const usuarioId = useSocket()?.usuarioId ?? null;
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [error, setError] = useState(null);
  const requestGenRef = useRef(0);
  const enabledRef = useRef(enabled);
  const dataRef = useRef(null);
  const keyNowRef = useRef(null);
  const abiertoRef = useRef(false);
  enabledRef.current = enabled;

  const params = useMemo(() => {
    const conn = apiConexionWhatsappParam(conexionWhatsappId);
    return buildRevenueBreakdownParams(
      periodo,
      flujoId || undefined,
      conn || undefined,
      customRange
    );
  }, [periodo, flujoId, conexionWhatsappId, customRange]);

  const filtersReady =
    !conexionesLoading &&
    conexionWhatsappId != null &&
    !(params.periodo === "custom" && (!params.desde || !params.hasta));

  const pendientes = filtrosPendientesDeConsulta(params, consultaAplicada);
  const paramsApertura = paramsDeAperturaSeccion({
    seleccionados: params,
    aplicados: consultaAplicada,
    pendientes,
  });

  const cacheKey = useMemo(
    () =>
      buildMetricasCacheKey({
        usuarioId,
        periodo: params.periodo,
        desde: params.desde || null,
        hasta: params.hasta || null,
        flujoId: params.flujo_id || null,
        conexionWhatsappId: params.conexion_whatsapp_id || null,
        section: "revenue",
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
        section: "revenue",
      }),
    [usuarioId, paramsApertura]
  );
  keyNowRef.current = cacheKey;

  const paramsRef = useRef(params);
  const paramsAperturaRef = useRef(paramsApertura);
  const cacheKeyRef = useRef(cacheKey);
  const cacheKeyAperturaRef = useRef(cacheKeyApertura);
  paramsRef.current = params;
  paramsAperturaRef.current = paramsApertura;
  cacheKeyRef.current = cacheKey;
  cacheKeyAperturaRef.current = cacheKeyApertura;

  const load = useCallback(
    async ({ force = false, usarSeleccion = false } = {}) => {
      if (!filtersReady || !usuarioId || !enabledRef.current) return;
      const key = usarSeleccion ? cacheKeyRef.current : cacheKeyAperturaRef.current;
      const paramsConsulta = usarSeleccion ? paramsRef.current : paramsAperturaRef.current;
      const capturedEpoch = metricasCacheEpoch(usuarioId, "revenue");
      const gen = ++requestGenRef.current;
      const had = dataRef.current != null;
      if (had) setUpdating(true);
      else setLoading(true);
      if (!had) setError(null);

      try {
        const res = await loadMetricasCached(
          key,
          () => fetchMetricasRevenueBreakdown(paramsConsulta),
          { force }
        );
        if (requestGenRef.current !== gen) return;
        if (!metricasResultIsCurrent(key, res, capturedEpoch)) return;
        dataRef.current = res;
        setData(res);
        setError(null);
      } catch (err) {
        if (requestGenRef.current !== gen) return;
        if (metricasCacheEpoch(usuarioId, "revenue") !== capturedEpoch) return;
        const msg =
          err instanceof MetricasApiError
            ? err.message
            : "Error al cargar ingresos premium";
        setError(msg);
        if (!had) {
          dataRef.current = null;
          setData(null);
        }
      } finally {
        if (requestGenRef.current === gen) {
          setLoading(false);
          setUpdating(false);
        }
      }
    },
    [filtersReady, usuarioId]
  );

  const loadRef = useRef(load);
  loadRef.current = load;

  useEffect(() => {
    if (!enabled || !filtersReady || !usuarioId) {
      if (!enabled) {
        requestGenRef.current += 1;
        abiertoRef.current = false;
      }
      setLoading(false);
      setUpdating(false);
      return undefined;
    }
    if (abiertoRef.current) return undefined;
    abiertoRef.current = true;
    const key = cacheKeyAperturaRef.current;
    if (isMetricasCacheFresh(key)) {
      const cached = readMetricasCache(key);
      if (cached?.data != null) {
        dataRef.current = cached.data;
        setData(cached.data);
        setError(null);
        setLoading(false);
        setUpdating(false);
        return undefined;
      }
    }
    const hasVisible = dataRef.current != null;
    if (hasVisible) setUpdating(true);
    else setLoading(true);
    const timer = setTimeout(() => {
      if (enabledRef.current) loadRef.current({ force: false, usarSeleccion: false });
    }, METRICAS_SECTION_OPEN_DELAY_MS);
    return () => clearTimeout(timer);
  }, [enabled, filtersReady, usuarioId]);

  const reload = useCallback(() => {
    if (!enabledRef.current) return undefined;
    return loadRef.current({ force: true, usarSeleccion: true });
  }, []);

  const visibleData = data;
  const visibleError = error;

  return {
    data: enabled ? visibleData : null,
    loading: Boolean(enabled && loading && visibleData == null),
    updating: Boolean(enabled && (updating || (loading && visibleData != null))),
    error: enabled ? visibleError : error,
    reload,
  };
}
