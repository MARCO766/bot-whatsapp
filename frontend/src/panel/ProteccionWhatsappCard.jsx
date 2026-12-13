import { useEffect, useState } from "react";
import { fetchProteccionWhatsapp, ProteccionApiError } from "./proteccionWhatsappApi";
import { proteccionStyles } from "./proteccionWhatsapp.css.js";

const ETIQUETA_CAMPO = {
  quality_rating: "Calidad",
  status: "Estado",
  messaging_limit_tier: "Límite",
  throughput_level: "Throughput",
};

function claseCalidad(label) {
  if (label === "GREEN") return "green";
  if (label === "YELLOW") return "yellow";
  if (label === "RED") return "red";
  return "unknown";
}

function formatearFecha(iso) {
  if (!iso) return "Sin consulta";
  const fecha = new Date(iso);
  if (Number.isNaN(fecha.getTime())) return "Sin consulta";
  return fecha.toLocaleString("es-BO", { dateStyle: "short", timeStyle: "short" });
}

function mensajeError(err) {
  return err instanceof ProteccionApiError
    ? err.message
    : "No se pudo cargar Protección WhatsApp.";
}

export default function ProteccionWhatsappCard() {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;

    fetchProteccionWhatsapp()
      .then((vista) => {
        if (cancelled) return;
        setData(vista);
        setError("");
      })
      .catch((err) => {
        if (cancelled) return;
        setData(null);
        setError(mensajeError(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, []);

  const lineas = Array.isArray(data?.lineas) ? data.lineas : [];
  const alertas = Array.isArray(data?.alertas) ? data.alertas : [];
  const hayConsultas = Boolean(data?.hayConsultas);
  const sinLineas = !loading && !error && lineas.length === 0;

  return (
    <section className="protCard" aria-labelledby="prot-whatsapp-title">
      <style>{proteccionStyles}</style>
      <div className="protHead">
        <h2 id="prot-whatsapp-title">Protección WhatsApp</h2>
      </div>

      {loading ? <p className="protHint">Cargando protección…</p> : null}

      {error ? (
        <p className="protError" role="alert">
          {error}
        </p>
      ) : null}

      {sinLineas ? (
        <div className="protEmpty">
          <strong>No hay líneas de WhatsApp conectadas.</strong>
          <p>Cuando conectes un número, su calidad aparecerá en esta tarjeta.</p>
        </div>
      ) : null}

      {!loading && !error && lineas.length > 0 && !hayConsultas ? (
        <div className="protEmpty">
          <strong>{data?.mensaje || "Todavía no hay consultas de calidad."}</strong>
          <p>
            {data?.detalle ||
              "Cuando el monitor consulte Meta, aquí verás GREEN, YELLOW o RED, el estado de cada número y los cambios."}
          </p>
        </div>
      ) : null}

      {!loading && !error && lineas.length > 0 ? (
        <ul className="protList">
          {lineas.map((linea) => {
            const calidad = linea.qualityLabel || "Desconocida";
            return (
              <li key={linea.conexionWhatsappId} className="protRow">
                <div>
                  <strong>{linea.nombre || "WhatsApp"}</strong>
                  {linea.numero ? <p className="protMeta">{linea.numero}</p> : null}
                  <p className="protMeta">Estado: {linea.status || "Sin consulta"}</p>
                  <p className="protMeta">
                    Límite: {linea.messagingLimitTier || "Sin consulta"}
                    {" · "}
                    Throughput: {linea.throughputLevel || "Sin consulta"}
                  </p>
                  <p className="protMeta">Última actualización: {formatearFecha(linea.consultadoEn)}</p>
                </div>
                <span className={`protPill ${claseCalidad(calidad)}`}>{calidad}</span>
              </li>
            );
          })}
        </ul>
      ) : null}

      {!loading && !error && hayConsultas ? (
        <div className="protAlerts">
          <h3>Alertas</h3>
          {alertas.length === 0 ? (
            <p className="protHint">Sin alertas de cambio de calidad.</p>
          ) : (
            <ul>
              {alertas.map((alerta, index) => (
                <li key={alerta.id || `${alerta.conexionWhatsappId}-${alerta.campo}-${index}`}>
                  <strong>{ETIQUETA_CAMPO[alerta.campo] || alerta.campo}</strong>
                  <span>
                    {alerta.valorAnterior || "—"} → {alerta.valorNuevo || "—"}
                    {" · "}
                    {formatearFecha(alerta.creadoEn)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}
    </section>
  );
}
