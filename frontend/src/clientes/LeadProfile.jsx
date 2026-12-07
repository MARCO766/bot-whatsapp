import React, { useState, useEffect } from "react";
import {
  aplicarErrorCompra,
  asegurarOperacionId,
  confirmarExitoCompra,
  crearIdOperacion,
  cuerpoCompra,
  selectorCompraVisible,
  SIN_LINEA,
} from "./compraOperacion";

function fmtDate(iso) {
  if (!iso) return "—";
  return new Date(iso).toLocaleString("es-BO", {
    timeZone: "America/La_Paz",
    dateStyle: "short",
    timeStyle: "short",
  });
}

export default function LeadProfile({
  perfil,
  timeline,
  loading,
  meta,
  flujos,
  saving,
  onClose,
  onGuardarNotas,
  onCambiarEmbudo,
  onAgregarEtiqueta,
  onMarcarCompra,
  onRecordatorio,
  onBloquear,
  onDesbloquear,
  onArchivar,
  onEliminar,
  onIniciarFlujo,
  onCancelarFlujo,
  onIrBandeja,
}) {
  const [notas, setNotas] = useState("");
  const [etiquetaSel, setEtiquetaSel] = useState("");
  const [flujoSel, setFlujoSel] = useState("");
  const [valorCompra, setValorCompra] = useState("39");
  const [conexionSel, setConexionSel] = useState("");
  const [operacionId, setOperacionId] = useState(null);
  const [compra409, setCompra409] = useState(null);

  useEffect(() => {
    if (perfil?.cliente) setNotas(perfil.cliente.notas || "");
  }, [perfil?.cliente?.numero, perfil?.cliente?.notas]);

  useEffect(() => {
    setConexionSel("");
    setCompra409(null);
  }, [perfil?.cliente?.numero]);

  useEffect(() => {
    const numero = perfil?.cliente?.numero;
    if (!numero) return;
    setOperacionId((actual) => {
      const next = asegurarOperacionId(
        { valor: valorCompra, operacionId: actual },
        { numero, storage: window.localStorage, crearId: crearIdOperacion }
      );
      return next.operacionId || null;
    });
  }, [perfil?.cliente?.numero, valorCompra]);

  if (!perfil?.cliente && !loading) return null;

  const c = perfil?.cliente;
  const m = perfil?.metricas || {};
  const pendientes = perfil?.seguimientosPendientes || [];

  function recordatorioRapido(dias, nota) {
    if (!c) return;
    const d = new Date();
    d.setDate(d.getDate() + dias);
    d.setHours(10, 0, 0, 0);
    onRecordatorio(c.numero, { nota, run_at: d.toISOString() });
  }

  const conexionesCompra = perfil?.conexionesCompra || [];
  const modoConexion =
    perfil?.conexionCompraModo ||
    (conexionesCompra.length === 1
      ? "unica"
      : conexionesCompra.length > 1
        ? "varias"
        : "ninguna");
  const conexiones409 = Array.isArray(compra409?.conexiones) ? compra409.conexiones : null;
  const selectorVisible = selectorCompraVisible(modoConexion, conexiones409);
  const lineasSelector = conexiones409 || (modoConexion === "varias" ? conexionesCompra : []);
  const lineaUnica = !selectorVisible && modoConexion === "unica" ? conexionesCompra[0] : null;
  const compraSinLinea = selectorVisible && conexionSel === SIN_LINEA;
  const faltaElegirLinea = selectorVisible && !conexionSel;

  async function confirmarCompra() {
    if (!c || faltaElegirLinea) return;
    const asegurado = asegurarOperacionId(
      { valor: valorCompra, operacionId },
      { numero: c.numero, storage: window.localStorage, crearId: crearIdOperacion }
    );
    if (asegurado.operacionId !== operacionId) setOperacionId(asegurado.operacionId);
    const body = cuerpoCompra({
      valor: valorCompra,
      operacionId: asegurado.operacionId,
      conexionSel,
      forzarEleccion: selectorVisible,
      lineaUnicaId: lineaUnica?.id,
    });
    const payload = body.sin_conexion ? { ...body, sin_conexion: true } : body;
    const res = await onMarcarCompra(c.numero, payload);
    if (res?.code === "CONEXION_COMPRA_REQUERIDA") {
      const aplicado = aplicarErrorCompra(
        { valor: valorCompra, operacionId: asegurado.operacionId, conexionSel },
        { ...res, status: res.status || 409 }
      );
      setCompra409({
        conexiones: aplicado.conexiones409 || [],
        mensaje: aplicado.mensaje409 || res.message || "",
      });
      setConexionSel("");
      return;
    }
    if (res?.ok) {
      confirmarExitoCompra(
        { valor: valorCompra, operacionId: asegurado.operacionId },
        { numero: c.numero, storage: window.localStorage }
      );
      setOperacionId(null);
      setCompra409(null);
      setConexionSel("");
    }
  }

  return (
    <>
      <DrawerBackdrop onClose={onClose} />
      <div className="crmDrawer">
        <button type="button" className="crmDrawerClose" onClick={onClose}>
          ×
        </button>

        {loading ? (
          <>
            <div className="crmSkel" style={{ height: 120, marginBottom: 12 }} />
            <div className="crmSkel" />
          </>
        ) : (
          <>
            <div className="crmUserCell" style={{ marginBottom: 16 }}>
              <div className="crmAvatar" style={{ width: 56, height: 56, fontSize: 22 }}>
                {(c.nombre || "?").charAt(0).toUpperCase()}
              </div>
              <div>
                <h2 style={{ margin: 0 }}>{c.nombre}</h2>
                <p style={{ margin: "4px 0", color: "#94a3b8" }}>{c.numero}</p>
                <span className="crmScore" title={c.score}>
                  {c.scoreEmoji} {c.score}
                </span>
                {c.sinResponder && <span className="crmBadgeUnread" title="Sin responder" />}
              </div>
            </div>

            {pendientes.length > 0 && (
              <div className="crmAlert">
                ⏰ {pendientes.length} seguimiento(s) pendiente(s)
              </div>
            )}

            <div className="crmSection">
              <h3>Info</h3>
              <p>
                <strong>País:</strong> {c.pais || "—"} · <strong>Fuente:</strong> {c.fuente}
              </p>
              <p>
                <strong>Creado:</strong> {fmtDate(c.creadoEn)} · <strong>Última actividad:</strong>{" "}
                {fmtDate(c.ultimaActividad)}
              </p>
              <div style={{ margin: "10px 0" }}>
                {c.etiquetas?.map((t) => (
                  <span
                    key={t.nombre}
                    className="crmChip"
                    style={{ color: t.color, borderColor: t.color }}
                  >
                    {t.nombre}
                  </span>
                ))}
              </div>
              <span className="crmEmbudo">{c.estadoEmbudoLabel}</span>
              <textarea
                value={notas}
                onChange={(e) => setNotas(e.target.value)}
                placeholder="Notas privadas..."
                style={{
                  width: "100%",
                  marginTop: 12,
                  borderRadius: 12,
                  border: "1px solid rgba(148,163,184,.15)",
                  background: "#111827",
                  color: "#fff",
                  padding: 12,
                  minHeight: 80,
                }}
              />
              <button
                type="button"
                className="crmBtn crmBtnGhost"
                style={{ marginTop: 8 }}
                disabled={saving}
                onClick={() => onGuardarNotas(c.numero, notas)}
              >
                Guardar notas
              </button>
            </div>

            <div className="crmSection">
              <h3>Métricas</h3>
              <div className="crmMetrics">
                <div className="crmMetric">
                  <span>Compras</span>
                  <b>{m.totalCompras ?? c.compras ?? 0}</b>
                </div>
                <div className="crmMetric">
                  <span>Ingresos</span>
                  <b>${m.ingresos ?? c.totalGastado ?? 0}</b>
                </div>
                <div className="crmMetric">
                  <span>Tasa respuesta</span>
                  <b>{m.tasaRespuesta ?? 0}%</b>
                </div>
                <div className="crmMetric">
                  <span>Tiempo resp. (min)</span>
                  <b>{m.tiempoRespuestaMin ?? "—"}</b>
                </div>
              </div>
            </div>

            <div className="crmSection">
              <h3>Acciones rápidas</h3>
              <div className="crmQuickActions">
                <button type="button" className="crmBtn crmBtnPrimary" onClick={() => onIrBandeja(c.numero)}>
                  💬 Mensaje
                </button>
                <select
                  value={c.estadoEmbudo}
                  onChange={(e) => onCambiarEmbudo(c.numero, e.target.value)}
                  style={{ borderRadius: 10, padding: 8, background: "#111827", color: "#fff" }}
                >
                  {(meta?.embudos || []).map((e) => (
                    <option key={e.id} value={e.id}>
                      {e.label}
                    </option>
                  ))}
                </select>
                <select
                  value={etiquetaSel}
                  onChange={(e) => setEtiquetaSel(e.target.value)}
                  style={{ borderRadius: 10, padding: 8, background: "#111827", color: "#fff" }}
                >
                  <option value="">+ Etiqueta</option>
                  {(meta?.etiquetas || []).map((t) => (
                    <option key={t.nombre} value={t.nombre}>
                      {t.nombre}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="crmBtn crmBtnGhost"
                  disabled={!etiquetaSel || saving}
                  onClick={() => {
                    onAgregarEtiqueta(c.numero, etiquetaSel);
                    setEtiquetaSel("");
                  }}
                >
                  Aplicar
                </button>
              </div>
              <div className="crmQuickActions" style={{ marginTop: 8 }}>
                <button type="button" className="crmBtn crmBtnGhost" onClick={() => recordatorioRapido(1, "Escribir mañana")}>
                  Mañana
                </button>
                <button type="button" className="crmBtn crmBtnGhost" onClick={() => recordatorioRapido(3, "Seguimiento 3 días")}>
                  3 días
                </button>
                <input
                  type="number"
                  value={valorCompra}
                  onChange={(e) => setValorCompra(e.target.value)}
                  style={{
                    width: 70,
                    borderRadius: 8,
                    padding: 8,
                    background: "#111827",
                    color: "#fff",
                    border: "none",
                  }}
                />
                <button
                  type="button"
                  className="crmBtn crmBtnPrimary"
                  disabled={saving || faltaElegirLinea}
                  onClick={confirmarCompra}
                >
                  💰 Compra
                </button>
              </div>
              {lineaUnica && (
                <p style={{ margin: "8px 0 0", color: "#94a3b8", fontSize: 13 }}>
                  Esta compra se asociará a la línea {lineaUnica.etiqueta || lineaUnica.nombre || lineaUnica.numero}.
                </p>
              )}
              {selectorVisible && (
                <div style={{ marginTop: 8 }}>
                  {compra409?.mensaje && (
                    <p style={{ margin: "0 0 8px", color: "#fbbf24", fontSize: 13 }}>
                      {compra409.mensaje}
                    </p>
                  )}
                  <select
                    value={conexionSel}
                    onChange={(e) => setConexionSel(e.target.value)}
                    style={{
                      width: "100%",
                      borderRadius: 10,
                      padding: 8,
                      background: "#111827",
                      color: "#fff",
                    }}
                  >
                    <option value="">Selecciona la línea donde se realizó la compra</option>
                    {lineasSelector.map((linea) => (
                      <option key={linea.id} value={linea.id}>
                        {linea.etiqueta || linea.nombre || linea.numero || linea.id}
                      </option>
                    ))}
                    <option value="__sin__">Registrar sin asociar a ninguna línea</option>
                  </select>
                  <p style={{ margin: "8px 0 0", color: "#fbbf24", fontSize: 13 }}>
                    Si registras sin asociar, el remarketing podría continuar en las líneas de este cliente.
                    La compra se guarda, pero ninguna línea deja de recibir remarketing.
                  </p>
                  {compraSinLinea && (
                    <p style={{ margin: "8px 0 0", color: "#fbbf24", fontSize: 13 }}>
                      Vas a registrar esta compra sin conexión. El valor se conserva y no se crea una segunda conversión.
                    </p>
                  )}
                </div>
              )}
              {modoConexion === "ninguna" && !selectorVisible && (
                <p style={{ margin: "8px 0 0", color: "#fbbf24", fontSize: 13 }}>
                  No hay una conversación con una línea de WhatsApp. La compra se guardará sin conexión y no se podrá cancelar el remarketing de una línea específica.
                </p>
              )}
              <div className="crmQuickActions" style={{ marginTop: 8 }}>
                <select
                  value={flujoSel}
                  onChange={(e) => setFlujoSel(e.target.value)}
                  style={{ flex: 1, borderRadius: 10, padding: 8, background: "#111827", color: "#fff" }}
                >
                  <option value="">Iniciar flujo...</option>
                  {(flujos?.flujos || []).map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.nombre}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="crmBtn crmBtnGhost"
                  disabled={!flujoSel || saving}
                  onClick={() => onIniciarFlujo(c.numero, flujoSel)}
                >
                  ▶
                </button>
                <button type="button" className="crmBtn crmBtnGhost" disabled={saving} onClick={() => onCancelarFlujo(c.numero)}>
                  ⏹
                </button>
                {c.bloqueado ? (
                  <button type="button" className="crmBtn crmBtnGhost" disabled={saving} onClick={() => onDesbloquear(c.numero)}>
                    Desbloquear
                  </button>
                ) : (
                  <button type="button" className="crmBtn crmBtnDanger" disabled={saving} onClick={() => onBloquear(c.numero)}>
                    Bloquear
                  </button>
                )}
                <button type="button" className="crmBtn crmBtnGhost" disabled={saving} onClick={() => onArchivar(c.numero)}>
                  Archivar
                </button>
                <button
                  type="button"
                  className="crmBtn crmBtnDanger"
                  disabled={saving}
                  onClick={() => {
                    if (confirm("¿Eliminar lead y todo su historial?")) onEliminar(c.numero);
                  }}
                >
                  Eliminar
                </button>
              </div>
            </div>

            <div className="crmSection">
              <h3>Timeline</h3>
              <div className="crmTimeline">
                {timeline.length === 0 && <p className="crmEmpty">Sin eventos</p>}
                {timeline.map((ev) => (
                  <div key={ev.id} className="crmTimelineItem">
                    <time>{fmtDate(ev.fecha)}</time>
                    <div>
                      <strong>{ev.titulo}</strong>
                      {ev.detalle && (
                        <p style={{ margin: "4px 0", color: "#94a3b8", fontSize: 13 }}>{ev.detalle}</p>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </>
        )}
      </div>
    </>
  );
}

function DrawerBackdrop({ onClose }) {
  return <div className="crmDrawerBackdrop" onClick={onClose} role="presentation" />;
}
