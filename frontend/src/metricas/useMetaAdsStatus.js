import { useCallback, useEffect, useRef, useState } from "react";
import { MetricasApiError, fetchMetaAdsStatus } from "./metaAdsApi";
import { apiConexionWhatsappParam } from "../utils/conexionesInbox";

export function useMetaAdsStatus(conexionWhatsappId, conexionesLoading = false) {
  const [status, setStatus] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const inicioRef = useRef(false);
  const pendienteRef = useRef(false);
  const loadRef = useRef(null);
  const enCursoRef = useRef(null);
  const conexionRef = useRef(conexionWhatsappId);
  const loadingConexionesRef = useRef(conexionesLoading);
  conexionRef.current = conexionWhatsappId;
  loadingConexionesRef.current = conexionesLoading;

  const load = useCallback(async () => {
    if (loadingConexionesRef.current || conexionRef.current == null) {
      pendienteRef.current = true;
      return;
    }
    const firma = String(conexionRef.current);
    if (enCursoRef.current?.firma === firma) return enCursoRef.current.promise;
    pendienteRef.current = false;
    inicioRef.current = true;
    const conn = apiConexionWhatsappParam(conexionRef.current);
    setLoading(true);
    setError(null);
    const promise = (async () => {
      try {
        const data = await fetchMetaAdsStatus(conn ? { conexion_whatsapp_id: conn } : {});
        if (String(conexionRef.current) === firma) setStatus(data);
        return data;
      } catch (err) {
        const msg =
          err instanceof MetricasApiError ? err.message : "No se pudo cargar el estado Meta Ads";
        if (String(conexionRef.current) === firma) {
          setError(msg);
          setStatus(null);
        }
        return null;
      } finally {
        if (enCursoRef.current?.promise === promise) enCursoRef.current = null;
        if (String(conexionRef.current) === firma) setLoading(false);
      }
    })();
    enCursoRef.current = { firma, promise };
    return promise;
  }, []);

  loadRef.current = load;

  useEffect(() => {
    if (conexionesLoading || conexionWhatsappId == null) return;
    if (inicioRef.current && !pendienteRef.current) return;
    inicioRef.current = true;
    loadRef.current?.();
  }, [conexionesLoading, conexionWhatsappId]);

  return { status, loading, error, reload: load };
}
