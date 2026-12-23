import { useCallback, useEffect, useRef, useState } from "react";
import { MetricasApiError, fetchMetaAdsInsights, refreshMetaAdsInsights } from "./metaAdsApi";
import { periodoToMetaAdsApi } from "./format";
import { apiConexionWhatsappParam } from "../utils/conexionesInbox";

function normalizeCampaignParam(campaignId) {
  const v = String(campaignId ?? "").trim();
  if (!v) return null;
  return v;
}

export function useMetaAdsInsights(
  periodoLabel,
  conexionWhatsappId,
  adsConectado,
  conexionesLoading,
  campaignId
) {
  const [insights, setInsights] = useState(null);
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState(null);
  const inicioHechoRef = useRef(false);
  const pendienteRef = useRef(false);
  const loadRef = useRef(null);
  const enCursoRef = useRef(null);
  const adsConectadoRef = useRef(adsConectado);
  const conexionRef = useRef(conexionWhatsappId);
  const loadingConexionesRef = useRef(conexionesLoading);
  const periodoRef = useRef(periodoLabel);
  const campaignRef = useRef(campaignId);
  adsConectadoRef.current = adsConectado;
  conexionRef.current = conexionWhatsappId;
  loadingConexionesRef.current = conexionesLoading;
  periodoRef.current = periodoLabel;
  campaignRef.current = campaignId;

  const buildParams = useCallback(() => {
    const conn = apiConexionWhatsappParam(conexionRef.current);
    const campaignApi = normalizeCampaignParam(campaignRef.current);
    return {
      periodo: periodoToMetaAdsApi(periodoRef.current),
      ...(conn ? { conexion_whatsapp_id: conn } : {}),
      ...(campaignApi ? { campaign_id: campaignApi } : {}),
    };
  }, []);

  const load = useCallback(async () => {
    if (loadingConexionesRef.current || conexionRef.current == null) return;
    if (!adsConectadoRef.current) {
      pendienteRef.current = true;
      setLoading(false);
      return;
    }

    const params = buildParams();
    const firma = JSON.stringify(params);
    if (enCursoRef.current?.firma === firma) return enCursoRef.current.promise;

    pendienteRef.current = false;
    inicioHechoRef.current = true;
    setLoading(true);
    setError(null);
    const promise = (async () => {
      try {
        const data = await fetchMetaAdsInsights(params);
        if (JSON.stringify(buildParams()) === firma) setInsights(data);
        return data;
      } catch (err) {
        const msg =
          err instanceof MetricasApiError ? err.message : "No se pudieron cargar insights Meta Ads";
        if (JSON.stringify(buildParams()) === firma) {
          setError(msg);
          setInsights(null);
        }
        return null;
      } finally {
        if (enCursoRef.current?.promise === promise) {
          enCursoRef.current = null;
          setLoading(false);
        }
      }
    })();
    enCursoRef.current = { firma, promise };
    return promise;
  }, [buildParams]);

  loadRef.current = load;

  useEffect(() => {
    if (conexionesLoading || conexionWhatsappId == null || !adsConectado) return;
    if (inicioHechoRef.current && !pendienteRef.current) return;
    loadRef.current?.();
  }, [adsConectado, conexionWhatsappId, conexionesLoading]);

  const refresh = useCallback(async () => {
    if (!adsConectadoRef.current) return null;
    setRefreshing(true);
    setError(null);
    try {
      const data = await refreshMetaAdsInsights(buildParams());
      setInsights(data);
      return data;
    } catch (err) {
      const msg =
        err instanceof MetricasApiError ? err.message : "No se pudo sincronizar con Meta Ads";
      setError(msg);
      throw err;
    } finally {
      setRefreshing(false);
    }
  }, [buildParams]);

  return { insights, loading, refreshing, error, reload: load, refresh };
}
