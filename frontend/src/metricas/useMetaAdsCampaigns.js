import { useCallback, useEffect, useRef, useState } from "react";
import { MetricasApiError, fetchMetaAdsCampaigns } from "./metaAdsApi";
import { apiConexionWhatsappParam } from "../utils/conexionesInbox";

export function useMetaAdsCampaigns(conexionWhatsappId, adsConectado, conexionesLoading) {
  const [campaigns, setCampaigns] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [mensaje, setMensaje] = useState(null);
  const inicioHechoRef = useRef(false);
  const pendienteRef = useRef(false);
  const loadRef = useRef(null);
  const enCursoRef = useRef(null);
  const adsConectadoRef = useRef(adsConectado);
  const conexionRef = useRef(conexionWhatsappId);
  const loadingConexionesRef = useRef(conexionesLoading);
  adsConectadoRef.current = adsConectado;
  conexionRef.current = conexionWhatsappId;
  loadingConexionesRef.current = conexionesLoading;

  const load = useCallback(async () => {
    if (loadingConexionesRef.current || conexionRef.current == null) return;
    if (!adsConectadoRef.current) {
      pendienteRef.current = true;
      setLoading(false);
      return;
    }

    const conn = apiConexionWhatsappParam(conexionRef.current);
    const firma = String(conexionRef.current);
    if (enCursoRef.current?.firma === firma) return enCursoRef.current.promise;

    pendienteRef.current = false;
    inicioHechoRef.current = true;
    setLoading(true);
    setError(null);
    const promise = (async () => {
      try {
        const data = await fetchMetaAdsCampaigns(conn ? { conexion_whatsapp_id: conn } : {});
        if (String(conexionRef.current) === firma) {
          setCampaigns(Array.isArray(data.campaigns) ? data.campaigns : []);
          setMensaje(data.mensaje || null);
        }
        return data;
      } catch (err) {
        const msg =
          err instanceof MetricasApiError ? err.message : "No se pudieron cargar campañas Meta Ads";
        if (String(conexionRef.current) === firma) {
          setError(msg);
          setCampaigns([]);
          setMensaje(null);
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
  }, []);

  loadRef.current = load;

  useEffect(() => {
    if (conexionesLoading || conexionWhatsappId == null || !adsConectado) return;
    if (inicioHechoRef.current && !pendienteRef.current) return;
    loadRef.current?.();
  }, [adsConectado, conexionWhatsappId, conexionesLoading]);

  return { campaigns, loading, error, mensaje, reload: load };
}
