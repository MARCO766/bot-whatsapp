import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  emparejarLineasWhatsapp,
  leerLineasWhatsapp,
  suscribirLineasWhatsapp,
} from "./emparejarLineasWhatsapp";
import {
  consultarEstadoWhatsapp,
  fetchProteccionWhatsapp,
  ProteccionApiError,
} from "./proteccionWhatsappApi";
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

function mensajePermiso(errorCodigo) {
  if (errorCodigo === "sin_permiso") {
    return "No se pudo leer la calidad de este número. El token necesita el permiso whatsapp_business_management.";
  }
  if (errorCodigo === "token_invalido") {
    return "El token de esta línea no es válido. Puedes volver a intentar después de revisarlo en Conexiones.";
  }
  if (errorCodigo === "sin_credenciales") {
    return "Faltan el Phone ID o el token de esta línea.";
  }
  if (errorCodigo === "meta_no_disponible") {
    return "Meta no respondió. Se conservó la última información válida.";
  }
  if (errorCodigo === "meta_error") {
    return "No se pudo consultar el estado. Se conservó la última información válida.";
  }
  return "";
}

function claveAlerta(alerta) {
  if (alerta?.id) return `id:${alerta.id}`;
  return [
    alerta?.conexionWhatsappId,
    alerta?.campo,
    alerta?.creadoEn,
    alerta?.valorAnterior,
    alerta?.valorNuevo,
  ].join("|");
}

function unirAlertas(actuales, nuevas) {
  const previas = Array.isArray(actuales) ? actuales : [];
  const extras = Array.isArray(nuevas) ? nuevas : [];
  const vistas = new Set(previas.map(claveAlerta));
  const suma = [];
  for (const alerta of extras) {
    const clave = claveAlerta(alerta);
    if (vistas.has(clave)) continue;
    vistas.add(clave);
    suma.push(alerta);
  }
  return [...suma, ...previas];
}

function numeroDeAlerta(alerta) {
  const numero = String(alerta?.numero || "").trim();
  if (numero) return numero;
  return String(alerta?.nombre || "").trim();
}

function tituloFila(conexion, linea) {
  if (conexion?.titulo) return conexion.titulo;
  return linea?.nombre || "WhatsApp";
}

function telefonoFila(conexion, linea) {
  const delPanel = String(conexion?.numero || "").trim();
  if (delPanel) return delPanel;
  return String(linea?.numero || "").trim();
}

export default function ProteccionWhatsappCard() {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [consultando, setConsultando] = useState({});
  const [errorLinea, setErrorLinea] = useState({});
  const consultandoRef = useRef({});
  const conexiones = useSyncExternalStore(
    suscribirLineasWhatsapp,
    leerLineasWhatsapp,
    leerLineasWhatsapp
  );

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

  async function consultarLinea(conexionWhatsappId) {
    if (consultandoRef.current[conexionWhatsappId]) return;
    consultandoRef.current[conexionWhatsappId] = true;
    setConsultando((prev) => ({ ...prev, [conexionWhatsappId]: true }));
    setErrorLinea((prev) => ({ ...prev, [conexionWhatsappId]: "" }));

    try {
      const resultado = await consultarEstadoWhatsapp(conexionWhatsappId);
      setData((prev) => {
        const lineas = Array.isArray(prev?.lineas) ? prev.lineas : [];
        const siguientes = lineas.map((linea) =>
          linea.conexionWhatsappId === conexionWhatsappId
            ? { ...linea, ...resultado.linea }
            : linea
        );
        return {
          ...(prev || { ok: true }),
          ok: true,
          hayConsultas: siguientes.some((linea) => Boolean(linea.consultadoEn)),
          lineas: siguientes,
          alertas: unirAlertas(prev?.alertas, resultado.alertas),
        };
      });
    } catch (err) {
      setErrorLinea((prev) => ({ ...prev, [conexionWhatsappId]: mensajeError(err) }));
    } finally {
      consultandoRef.current[conexionWhatsappId] = false;
      setConsultando((prev) => ({ ...prev, [conexionWhatsappId]: false }));
    }
  }

  const lineas = Array.isArray(data?.lineas) ? data.lineas : [];
  const alertas = Array.isArray(data?.alertas) ? data.alertas : [];
  const hayConsultas = Boolean(data?.hayConsultas);
  const filas = emparejarLineasWhatsapp(conexiones, lineas);
  const sinLineas = !loading && !error && filas.length === 0;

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
              "Pulsa «Consultar estado» para obtener información actualizada."}
          </p>
        </div>
      ) : null}

      {filas.length > 0 ? (
        <ul className="protList">
          {filas.map((fila) => {
            const linea = fila.proteccion;
            const conexion = fila.conexion;
            const calidad = linea ? linea.qualityLabel || "Desconocida" : "";
            const telefono = telefonoFila(conexion, linea);
            return (
              <li key={fila.key} className="protRow">
                <div className="protTopline">
                  <strong>{tituloFila(conexion, linea)}</strong>
                  <div className="protStatus">
                    {conexion?.estado?.label ? (
                      <span className={`pill ${conexion.estado.key}`}>{conexion.estado.label}</span>
                    ) : null}
                    {calidad ? (
                      <span className={`protPill ${claseCalidad(calidad)}`}>{calidad}</span>
                    ) : null}
                  </div>
                  {telefono ? <p className="protPhone">{telefono}</p> : null}
                </div>
                {linea ? (
                  <div className="protDetails">
                    <span className="protMeta">Estado: {linea.status || "Sin consulta"}</span>
                    <span className="protMeta">Límite: {linea.messagingLimitTier || "Sin consulta"}</span>
                    <span className="protMeta">Throughput: {linea.throughputLevel || "Sin consulta"}</span>
                    <span className="protMeta">Última actualización: {formatearFecha(linea.consultadoEn)}</span>
                  </div>
                ) : null}
                {linea && mensajePermiso(linea.errorCodigo) ? (
                  <p className="protMeta protPermiso">{mensajePermiso(linea.errorCodigo)}</p>
                ) : null}
                {linea && errorLinea[linea.conexionWhatsappId] ? (
                  <p className="protMeta protPermiso">{errorLinea[linea.conexionWhatsappId]}</p>
                ) : null}
                {linea ? (
                  <button
                    type="button"
                    className="protButton"
                    disabled={Boolean(consultando[linea.conexionWhatsappId])}
                    onClick={() => consultarLinea(linea.conexionWhatsappId)}
                  >
                    {consultando[linea.conexionWhatsappId]
                      ? "Consultando con Meta..."
                      : "Consultar estado"}
                  </button>
                ) : null}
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
                  <strong>
                    {ETIQUETA_CAMPO[alerta.campo] || alerta.campo}
                    {numeroDeAlerta(alerta) ? ` · ${numeroDeAlerta(alerta)}` : ""}
                  </strong>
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
