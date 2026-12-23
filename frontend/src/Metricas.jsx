import React, { useEffect, useMemo, useRef, useState } from "react";
import { useMetricas } from "./metricas/useMetricas";
import { metricasReloadNotice, metricasSectionView } from "./metricas/metricasSectionView";
import { describirFiltrosMetricas } from "./metricas/cargaManual";
import { useMetaAdsStatus } from "./metricas/useMetaAdsStatus";
import { useMetaAdsInsights } from "./metricas/useMetaAdsInsights";
import {
  formatMoney,
  formatNum,
  formatPct,
  formatTendencia,
  formatCustomRangeDisplay,
  buildRevenueBreakdownParams,
} from "./metricas/format";
import FlujoCampanaSelect from "./metricas/FlujoCampanaSelect";
import MetricasPeriodoSelector from "./metricas/MetricasPeriodoSelector";
import RevenuePremiumSection from "./metricas/revenue/RevenuePremiumSection";
import VentasPorAnunciosSection from "./metricas/ventasAnuncios/VentasPorAnunciosSection";
import MetaAdsConnectModal, { MetaAdsCompactCard, META_CAMPAIGN_TODAS } from "./metricas/MetaAdsSection";
import { useMetaAdsCampaigns } from "./metricas/useMetaAdsCampaigns";
import ConexionLineaTabs from "./components/conexion/ConexionLineaTabs";
import { useMetricasConexion } from "./hooks/useMetricasConexion";
import { CONEXION_TODAS } from "./utils/conexionesInbox";
import {
  esTodasLasLineas,
  flujoPermitido,
  flujosDeConexion,
  ingresosAgrupadosPorMoneda,
} from "./metricas/filtrosMetricas";

/** Fase 1 — ocultar secciones en UI; lógica, fetch y componentes siguen intactos */
const UI_OCULTAR_FASE1 = {
  indicadoresClave: true,
  embudoReal: true,
  heatmapHorario: true,
  metricasPorFlujo: true,
};

function Skeleton({ className = "" }) {
  return <div className={`skel ${className}`} />;
}

function ReloadNotice({ message }) {
  if (!message) return null;
  return (
    <p className="sectionWarn" role="status">
      No se pudo actualizar esta sección. {message}
    </p>
  );
}

function EmptyBlock({ title, hint }) {
  return (
    <div className="emptyBlock">
      <span>📊</span>
      <strong>{title}</strong>
      <p>{hint}</p>
    </div>
  );
}

function TrendBadge({ value }) {
  const t = formatTendencia(value);
  if (!t) return <span className="trend muted">Sin datos previos</span>;
  const pos = Number(value) >= 0;
  return <span className={`trend ${pos ? "up" : "down"}`}>{t}</span>;
}

function MiniChart({ data, keyField, color, formatValue }) {
  if (!data?.length) {
    return <div className="trendEmpty">Sin actividad en el periodo</div>;
  }
  const max = Math.max(...data.map((d) => d[keyField] || 0), 1);
  const hasData = data.some((d) => (d[keyField] || 0) > 0);
  if (!hasData) return <div className="trendEmpty">Sin actividad en el periodo</div>;

  const fmt = formatValue || ((v) => formatNum(v));

  return (
    <div className="miniChart">
      {data.map((d) => (
        <div
          key={d.fecha}
          className="miniBarCol"
          title={`${d.fecha}: ${fmt(d[keyField] || 0)}`}
        >
          <div
            className={`miniBar ${color}`}
            style={{ height: `${Math.max(3, ((d[keyField] || 0) / max) * 100)}%` }}
          />
          <small>{d.fecha?.slice(5)}</small>
        </div>
      ))}
    </div>
  );
}

function TrendMetric({ label, total, data, keyField, color, formatValue }) {
  return (
    <div className="trendMetric">
      <div className="trendMetricHead">
        <span className="trendMetricLabel">{label}</span>
        <strong className="trendMetricTotal">{total}</strong>
      </div>
      <MiniChart data={data} keyField={keyField} color={color} formatValue={formatValue} />
    </div>
  );
}

function ingresosPrincipales(kpis = {}) {
  const desglose = kpis.ingresosDesglose;
  if (
    desglose &&
    typeof desglose === "object" &&
    Object.prototype.hasOwnProperty.call(desglose, "BOB")
  ) {
    return { monto: desglose.BOB, moneda: "BOB" };
  }
  return { monto: kpis.ingresos, moneda: kpis.moneda || "BOB" };
}

function MetricasDisclosure({ id, title, hint, open, onToggle, children }) {
  const panelId = `${id}-panel`;
  return (
    <div className="panelCard metricasDisclosure">
      <button
        type="button"
        className="metricasDisclosure__toggle"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={onToggle}
      >
        <span>
          <h2 id={id}>{title}</h2>
          {hint ? <p>{hint}</p> : null}
        </span>
        <span className="metricasDisclosure__chevron" aria-hidden="true">
          {open ? "▾" : "▸"}
        </span>
      </button>
      {open ? (
        <div className="metricasDisclosure__body" id={panelId}>
          {children}
        </div>
      ) : null}
    </div>
  );
}

function HeatmapGrid({ heatmap }) {
  const horas = heatmap?.horas || [];
  const max = heatmap?.max || 0;
  if (!max) return <EmptyBlock title="Sin actividad horaria" hint="Cuando lleguen mensajes o leads verás el mapa de calor." />;

  return (
    <div className="heatmapGrid">
      {horas.map((h) => {
        const intensity = max > 0 ? (h.total / max) * 100 : 0;
        return (
          <div
            key={h.hora}
            className="heatCell"
            style={{ opacity: 0.25 + (intensity / 100) * 0.75 }}
            title={`${h.hora}:00 — ${h.mensajes} msgs, ${h.leads} leads`}
          >
            <b>{h.hora}</b>
            <small>{h.total}</small>
          </div>
        );
      })}
    </div>
  );
}

export default function Metricas() {
  const [periodo, setPeriodo] = useState("hoy");
  const [customRange, setCustomRange] = useState(null);
  const [periodoManual, setPeriodoManual] = useState("hoy");
  const [customRangeManual, setCustomRangeManual] = useState(null);
  const recargaManualPendienteRef = useRef(false);
  const [recargaManualTick, setRecargaManualTick] = useState(0);
  const [periodoToast, setPeriodoToast] = useState("");
  const [flujoId, setFlujoId] = useState("");
  const [premiumOpen, setPremiumOpen] = useState(false);
  const [ventasAnunciosOpen, setVentasAnunciosOpen] = useState(false);
  const [diagnosticoOpen, setDiagnosticoOpen] = useState(false);
  const [tendenciaOpen, setTendenciaOpen] = useState(false);
  const premiumReloadRef = useRef(null);
  const ventasAnunciosReloadRef = useRef(null);
  const [metaAdsModalOpen, setMetaAdsModalOpen] = useState(false);
  const [metaAdsCampaignId, setMetaAdsCampaignId] = useState(META_CAMPAIGN_TODAS);
  const {
    conexionesInbox,
    conexionSeleccionadaId,
    conexionesLoading,
    seleccionarConexion,
    etiquetaTabConexion,
  } = useMetricasConexion();
  const {
    resumen,
    funnel,
    series,
    flujos,
    diagnostico,
    heatmap,
    flujosLista,
    pending,
    sectionError,
    authError,
    updating,
    reload,
    consultaAplicada,
    consultaInicial,
    filtrosPendientes,
    paramsSeleccionados,
  } = useMetricas(
    periodo,
    flujoId,
    conexionSeleccionadaId,
    conexionesLoading,
    UI_OCULTAR_FASE1,
    customRange,
    { series: tendenciaOpen, diagnostico: diagnosticoOpen }
  );
  const resumenView = metricasSectionView({
    hasData: resumen != null,
    pending: pending.resumen,
    error: sectionError.resumen,
  });
  const seriesView = metricasSectionView({
    hasData: series != null,
    pending: pending.series,
    error: sectionError.series,
  });
  const diagnosticoView = metricasSectionView({
    hasData: diagnostico != null,
    pending: pending.diagnostico,
    error: sectionError.diagnostico,
  });
  const funnelView = metricasSectionView({
    hasData: funnel != null,
    pending: pending.funnel,
    error: sectionError.funnel,
  });
  const heatmapView = metricasSectionView({
    hasData: heatmap != null,
    pending: pending.heatmap,
    error: sectionError.heatmap,
  });
  const flujosView = metricasSectionView({
    hasData: flujos != null,
    pending: pending.flujos,
    error: sectionError.flujos,
  });
  const anyPending = pending.resumen || pending.series || pending.diagnostico;
  const resumenNotice = metricasReloadNotice({
    hasData: resumen != null,
    pending: pending.resumen,
    error: sectionError.resumen,
  });
  const seriesNotice = metricasReloadNotice({
    hasData: series != null,
    pending: pending.series,
    error: sectionError.series,
  });
  const diagnosticoNotice = metricasReloadNotice({
    hasData: diagnostico != null,
    pending: pending.diagnostico,
    error: sectionError.diagnostico,
  });
  const {
    status: metaAdsStatus,
    loading: metaAdsStatusLoading,
    reload: reloadMetaAds,
  } = useMetaAdsStatus(conexionSeleccionadaId, conexionesLoading);
  const adsConectado = Boolean(metaAdsStatus?.ads?.conectado);
  const {
    insights: metaAdsInsights,
    loading: metaAdsInsightsLoading,
    refreshing: metaAdsRefreshing,
    error: metaAdsInsightsError,
    refresh: refreshMetaAdsInsights,
    reload: reloadMetaAdsInsights,
  } = useMetaAdsInsights(
    periodoManual,
    conexionSeleccionadaId,
    adsConectado,
    conexionesLoading,
    metaAdsCampaignId
  );
  const {
    campaigns: metaAdsCampaigns,
    loading: metaAdsCampaignsLoading,
    error: metaAdsCampaignsError,
    mensaje: metaAdsCampaignsMensaje,
    reload: reloadMetaAdsCampaigns,
  } = useMetaAdsCampaigns(conexionSeleccionadaId, adsConectado, conexionesLoading);

  useEffect(() => {
    setMetaAdsCampaignId(META_CAMPAIGN_TODAS);
  }, [conexionSeleccionadaId]);

  const kpis = resumen?.kpis || {};
  const salud = resumen?.salud || { score: 0, label: "Sin datos" };

  const todasLasLineas = esTodasLasLineas(conexionSeleccionadaId);
  const flujosDeLinea = useMemo(
    () => flujosDeConexion(flujosLista, conexionSeleccionadaId),
    [flujosLista, conexionSeleccionadaId]
  );

  useEffect(() => {
    if (conexionSeleccionadaId == null) return;
    const permitido = flujoPermitido(flujosLista, conexionSeleccionadaId, flujoId);
    if (permitido !== flujoId) setFlujoId(permitido);
  }, [conexionSeleccionadaId, flujoId, flujosLista]);

  const onSeleccionarConexion = (id) => {
    const permitido = flujoPermitido(flujosLista, id, flujoId);
    if (permitido !== flujoId) setFlujoId(permitido);
    seleccionarConexion(id);
  };

  const mainCards = useMemo(
    () => {
      const ingresos = ingresosPrincipales(kpis);
      const ingresosMonto = ingresos.monto;
      const ingresosMoneda = ingresos.moneda;
      const ingresosPorMoneda =
        todasLasLineas && !flujoId ? ingresosAgrupadosPorMoneda(kpis.ingresosDesglose) : [];

      return [
      {
        titulo: "Leads",
        valor: formatNum(kpis.leads),
        detalle: "Clientes registrados",
        icono: "⚡",
        color: "green",
        tendencia: kpis.tendenciaLeads,
      },
      {
        titulo: "Conversaciones",
        valor: formatNum(kpis.conversaciones),
        detalle: "Chats con actividad",
        icono: "💬",
        color: "cyan",
        tendencia: kpis.tendenciaConversaciones,
      },
      {
        titulo: "Ventas",
        valor: formatNum(kpis.ventas),
        detalle: "Conversiones CRM",
        icono: "💎",
        color: "purple",
        tendencia: kpis.tendenciaVentas,
      },
      {
        titulo: "Ingresos",
        valor: formatMoney(ingresosMonto, ingresosMoneda),
        porMoneda: ingresosPorMoneda,
        detalle:
          ingresosPorMoneda.length > 0
            ? "Totales por moneda, sin conversión"
            : kpis.ventas > 0
              ? `Desde ${kpis.ventas} venta(s)`
              : "Sin ventas en el periodo",
        icono: "🚀",
        color: "orange",
        tendencia: null,
      },
    ];
    },
    [kpis, todasLasLineas, flujoId]
  );

  const performanceCards = useMemo(
    () => [
      {
        titulo: "Tasa de cierre",
        valor: formatPct(kpis.tasaCierre),
        ayuda: "Ventas / conversaciones",
        estado: kpis.tasaCierre >= 10 ? "Fuerte" : kpis.conversaciones > 0 ? "Mejorar" : "Sin datos",
        color: kpis.tasaCierre >= 10 ? "good" : "warning",
        real: true,
      },
      {
        titulo: "Conversión",
        valor: formatPct(kpis.conversion),
        ayuda: "Ventas / leads",
        estado: kpis.conversion >= 5 ? "Buena" : kpis.leads > 0 ? "Baja" : "Sin datos",
        color: kpis.conversion >= 5 ? "good" : "warning",
        real: true,
      },
      {
        titulo: "Mensajes enviados",
        valor: formatNum(kpis.mensajesEnviados),
        ayuda: "Salientes por WhatsApp",
        estado: kpis.mensajesEnviados > 0 ? "Activo" : "Sin envíos",
        color: kpis.mensajesEnviados > 0 ? "good" : "warning",
        real: true,
      },
      {
        titulo: "Respuestas",
        valor: formatNum(kpis.respuestas),
        ayuda: "Leads que respondieron",
        estado: kpis.respuestas > 0 ? "Engagement" : "Sin respuestas",
        color: kpis.respuestas > 0 ? "good" : "warning",
        real: true,
      },
    ],
    [kpis]
  );

  const segCards = [
    { label: "Enviados", val: kpis.seguimientosEnviados, tone: "cyan" },
    { label: "Respondidos", val: kpis.seguimientosRespondidos, tone: "green" },
    { label: "Cancelados", val: kpis.seguimientosCancelados, tone: "muted" },
  ];

  const diario = series?.diario || [];
  const trendTotals = useMemo(() => {
    const sum = (key) => diario.reduce((acc, d) => acc + (Number(d[key]) || 0), 0);
    return {
      leads: formatNum(sum("leads")),
      ventas: formatNum(sum("ventas")),
      ingresos: formatMoney(sum("ingresos"), kpis.moneda),
    };
  }, [diario, kpis.moneda]);

  const insightTitulo = salud.score >= 60 ? "Embudo saludable" : "Optimiza el embudo";

  const contextoFiltros = {
    etiquetaLinea: (id) => {
      const conexion = conexionesInbox.find((c) => String(c.id) === String(id));
      return conexion ? etiquetaTabConexion(conexion) : `Línea ${id}`;
    },
    nombreFlujo: (id) => flujosLista.find((f) => String(f.id) === String(id))?.nombre || `Flujo ${id}`,
  };
  const filtrosSeleccionadosTexto = describirFiltrosMetricas(paramsSeleccionados, contextoFiltros);
  const filtrosAplicadosTexto = describirFiltrosMetricas(consultaAplicada, contextoFiltros);
  const rangoAplicado =
    consultaAplicada?.periodo === "custom" && consultaAplicada?.desde && consultaAplicada?.hasta
      ? `${filtrosAplicadosTexto.split(" · ")[0]}`
      : "";

  const showPeriodoToast = (message) => {
    setPeriodoToast(message);
    window.setTimeout(() => setPeriodoToast(""), 2800);
  };

  const handleCustomApply = (range) => {
    setCustomRange(range);
    setPeriodo("custom");
  };

  const handlePeriodoChange = (next) => {
    setPeriodo(next);
  };

  const consultaAplicadaPremium = useMemo(() => {
    if (!consultaAplicada) return null;
    return buildRevenueBreakdownParams(
      periodoManual,
      consultaAplicada.flujo_id || undefined,
      consultaAplicada.conexion_whatsapp_id || undefined,
      customRangeManual
    );
  }, [consultaAplicada, periodoManual, customRangeManual]);

  const handleActualizar = () => {
    reload();
    if (ventasAnunciosOpen) ventasAnunciosReloadRef.current?.();
    setPeriodoManual(periodo);
    setCustomRangeManual(customRange ? { ...customRange } : null);
    recargaManualPendienteRef.current = true;
    setRecargaManualTick((n) => n + 1);
  };

  useEffect(() => {
    if (!recargaManualPendienteRef.current) return undefined;
    recargaManualPendienteRef.current = false;
    premiumReloadRef.current?.();
    reloadMetaAds();
    reloadMetaAdsInsights();
    reloadMetaAdsCampaigns();
    return undefined;
  }, [recargaManualTick]);

  if (authError) {
    return (
      <div className="metricasMeta">
        <style>{styles}</style>
        <div className="errorPanel">
          <h2>No se pudieron cargar las métricas</h2>
          <p>{authError}</p>
          <button type="button" onClick={reload}>
            Reintentar
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="metricasMeta">
      <style>{styles}</style>

      <section className="hero">
        <div>
          <span className="eyebrow">MacBot CRM Intelligence</span>
          <h1>Métricas reales de tu embudo WhatsApp</h1>
          <p>
            Leads, conversaciones, ventas e ingresos desde Supabase. Sin datos inventados.
            {consultaAplicada ? ` Última consulta: ${filtrosAplicadosTexto}.` : ""}
          </p>
        </div>
      </section>

      <ConexionLineaTabs
        conexionesInbox={conexionesInbox}
        conexionSeleccionadaId={conexionSeleccionadaId}
        onSeleccionar={onSeleccionarConexion}
        etiquetaTabConexion={etiquetaTabConexion}
      />

      <section className="controlBar">
        <div className="selectorBox">
          <label htmlFor="flujo-campana-select">Flujo / campaña</label>
          <FlujoCampanaSelect
            value={todasLasLineas ? "" : flujoId}
            onChange={(id) => {
              if (todasLasLineas) return;
              setFlujoId(flujoPermitido(flujosLista, conexionSeleccionadaId, id));
            }}
            options={flujosDeLinea}
            disabled={todasLasLineas}
          />
        </div>

        <div className="periodoBox">
          <MetricasPeriodoSelector
            value={periodo}
            onChange={handlePeriodoChange}
            customRange={customRange}
            onCustomApply={handleCustomApply}
            onValidationError={showPeriodoToast}
          />
          {rangoAplicado ? (
            <p className="metricasCustomRangeHint">
              <span aria-hidden="true">📅</span> Datos del rango: {rangoAplicado}
            </p>
          ) : null}
          {periodo === "custom" && customRange && filtrosPendientes ? (
            <p className="metricasCustomRangeHint">
              Rango seleccionado: {formatCustomRangeDisplay(customRange)}
            </p>
          ) : null}
        </div>

        <div className="controlActions">
          <button
            type="button"
            className="refreshBtn"
            onClick={handleActualizar}
            disabled={anyPending}
          >
            {anyPending ? (updating ? "Actualizando…" : "Cargando…") : "Actualizar"}
          </button>
          <div className="liveBadge">
            <span className="liveDot" />
            <div>
              <strong>PERIODO</strong>
              <small>{updating ? "Actualizando…" : "Línea y flujo: Actualizar"}</small>
            </div>
          </div>
        </div>
      </section>

      {consultaAplicada ? (
        <div className="metricasFiltrosIdentidad" role="status">
          <p>Filtros seleccionados: {filtrosSeleccionadosTexto}</p>
          <p>Última consulta exitosa: {filtrosAplicadosTexto}</p>
          {filtrosPendientes ? (
            <p className="metricasFiltrosPendientes">
              {updating
                ? "Actualizando la consulta seleccionada…"
                : "Los datos visibles pertenecen a la última consulta. Pulsa Actualizar para aplicar los filtros seleccionados."}
            </p>
          ) : null}
        </div>
      ) : null}

      <ReloadNotice message={resumenNotice} />

      <section className="mainGrid">
        {resumenView === "loading"
          ? Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="mainCard skelCard" />
            ))
          : resumenView === "error"
            ? (
              <div className="mainCard sectionWarnCard">
                <strong>No se pudieron cargar los indicadores</strong>
                <p>{sectionError.resumen}</p>
                <button type="button" className="refreshBtn" onClick={reload}>
                  Reintentar
                </button>
              </div>
            )
          : mainCards.map((card) => (
              <div
                className={`mainCard ${card.color}`}
                key={card.titulo}
              >
                <div className="cardTop">
                  <div className="icon">{card.icono}</div>
                  <TrendBadge value={card.tendencia} />
                </div>
                {card.porMoneda?.length ? (
                  <div className="ingresosMonedas">
                    {card.porMoneda.map((fila) => (
                      <div key={fila.moneda} className="ingresosMonedaFila">
                        <span>{fila.moneda}</span>
                        <strong>{formatMoney(fila.monto, fila.moneda)}</strong>
                      </div>
                    ))}
                  </div>
                ) : (
                  <h2>{card.valor}</h2>
                )}
                <strong>{card.titulo}</strong>
                <p>{card.detalle}</p>
              </div>
            ))}
      </section>

      <RevenuePremiumSection
        periodo={periodoManual}
        customRange={customRangeManual}
        flujoId={flujoId}
        conexionSeleccionadaId={conexionSeleccionadaId}
        conexionesLoading={conexionesLoading}
        open={premiumOpen}
        onToggle={() => setPremiumOpen((value) => !value)}
        reloadRef={premiumReloadRef}
        consultaAplicada={consultaAplicadaPremium}
      />

      <VentasPorAnunciosSection
        open={ventasAnunciosOpen}
        onToggle={() => setVentasAnunciosOpen((value) => !value)}
        periodo={periodo}
        customRange={customRange}
        flujoId={flujoId}
        conexionSeleccionadaId={conexionSeleccionadaId}
        conexionesLoading={conexionesLoading}
        consultaAplicada={consultaAplicada}
        consultaInicial={consultaInicial}
        filtrosPendientes={filtrosPendientes}
        reloadRef={ventasAnunciosReloadRef}
      />

      {periodoToast ? <div className="metricasPeriodoToast">{periodoToast}</div> : null}

      <section className="dashBottom">
        <div className="dashMain">
          {!UI_OCULTAR_FASE1.indicadoresClave && (
            <div className="panelCard">
              <div className="panelTop">
                <div>
                  <h2>Indicadores clave</h2>
                  <p>Métricas internas del CRM en el periodo seleccionado.</p>
                </div>
              </div>
              {resumenView === "loading" ? (
                <div className="performanceGrid">
                  {Array.from({ length: 4 }).map((_, i) => (
                    <Skeleton key={i} className="perfSkel" />
                  ))}
                </div>
              ) : resumenView === "error" ? (
                <p className="sectionWarn">{sectionError.resumen}</p>
              ) : (
                <div className="performanceGrid">
                  {performanceCards.map((item) => (
                    <div className="performanceCard" key={item.titulo}>
                      <div>
                        <span>{item.titulo}</span>
                        <h3>{item.valor}</h3>
                        <p>{item.ayuda}</p>
                      </div>
                      <b className={item.color}>{item.estado}</b>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {!UI_OCULTAR_FASE1.embudoReal && (
            <div className="panelCard">
              <div className="panelTop">
                <div>
                  <h2>Embudo real</h2>
                  <p>Leads → Conversaciones → Respuestas → Seguimientos → Ventas</p>
                </div>
              </div>
              {funnelView === "loading" ? (
                <Skeleton className="funnelSkel" />
              ) : funnelView === "error" ? (
                <p className="sectionWarn">{sectionError.funnel}</p>
              ) : funnelView === "idle" ? null : funnel?.vacio ? (
                <EmptyBlock title="Embudo vacío" hint="Registra leads y conversaciones para ver el embudo." />
              ) : (
                <div className="funnel">
                  {(funnel?.etapas || []).map((f) => (
                    <div className="funnelRow" key={f.nombre}>
                      <div className="funnelName">
                        <strong>{f.nombre}</strong>
                        <span>{formatNum(f.cantidad)}</span>
                      </div>
                      <div className="funnelBar">
                        <div className={f.color} style={{ width: `${f.porcentaje}%` }} />
                      </div>
                      <b>{f.tasaVsLeads > 0 ? `${f.tasaVsLeads}%` : "—"}</b>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          <MetricasDisclosure
            id="metricas-tendencia-title"
            title="Tendencia diaria"
            hint="Leads, ventas e ingresos por día en el periodo."
            open={tendenciaOpen}
            onToggle={() => setTendenciaOpen((value) => !value)}
          >
            {seriesView === "loading" ? (
              <Skeleton className="chartSkel" />
            ) : seriesView === "error" ? (
              <p className="sectionWarn">{sectionError.series}</p>
            ) : seriesView === "idle" ? null : (
              <>
                <ReloadNotice message={seriesNotice} />
                {seriesView === "updating" &&
                !diario.some((d) => (Number(d.leads) || Number(d.ventas) || Number(d.mensajes) || Number(d.ingresos)) > 0) ? (
                  <p className="trendEmpty">Actualizando…</p>
                ) : (
              <div className="trendBusinessRow">
                <TrendMetric
                  label="Leads"
                  total={trendTotals.leads}
                  data={diario}
                  keyField="leads"
                  color="green"
                />
                <TrendMetric
                  label="Ventas"
                  total={trendTotals.ventas}
                  data={diario}
                  keyField="ventas"
                  color="purple"
                />
                <TrendMetric
                  label="Ingresos"
                  total={trendTotals.ingresos}
                  data={diario}
                  keyField="ingresos"
                  color="orange"
                  formatValue={(v) => formatMoney(v, kpis.moneda)}
                />
              </div>
                )}
              </>
            )}
          </MetricasDisclosure>

          {!UI_OCULTAR_FASE1.heatmapHorario && (
            <div className="panelCard">
              <div className="panelTop">
                <div>
                  <h2>Heatmap horario</h2>
                  <p>Horas con más mensajes y leads (hora local del navegador).</p>
                </div>
              </div>
              {heatmapView === "loading" ? (
                <Skeleton className="heatmapSkel" />
              ) : heatmapView === "error" ? (
                <p className="sectionWarn">{sectionError.heatmap}</p>
              ) : heatmapView === "idle" ? null : (
                <HeatmapGrid heatmap={heatmap?.heatmap} />
              )}
            </div>
          )}

          <MetricasDisclosure
            id="metricas-diagnostico-title"
            title="Diagnóstico y salud del embudo"
            hint="Score del resumen, alertas y recomendación del periodo."
            open={diagnosticoOpen}
            onToggle={() => setDiagnosticoOpen((value) => !value)}
          >
            {resumenView === "loading" ? (
              <Skeleton className="scoreSkel" />
            ) : resumenView === "error" ? (
              <p className="sectionWarn">{sectionError.resumen}</p>
            ) : (
              <div className="metricasSaludInline">
                <div className="scoreRing">
                  <strong>{salud.score}</strong>
                  <span>/100</span>
                </div>
                <div>
                  <b>{salud.label}</b>
                  <small>Salud del embudo</small>
                </div>
              </div>
            )}
            {diagnosticoView === "loading" ? (
              <Skeleton className="diagSkel" />
            ) : diagnosticoView === "error" ? (
              <p className="sectionWarn">{sectionError.diagnostico}</p>
            ) : diagnosticoView === "idle" ? null : (
              <>
                <ReloadNotice message={diagnosticoNotice} />
                <div className="diagnostico diagnostico--premium">
                  {(diagnostico?.items || []).map((d, i) => (
                    <div className={`diagItem ${d.tipo}`} key={i}>
                      <span className="diagIcon" aria-hidden="true">
                        {d.tipo === "ok" ? "✓" : d.tipo === "alerta" ? "!" : "i"}
                      </span>
                      <p>{d.texto}</p>
                    </div>
                  ))}
                </div>
                <div className="insightCard">
                  <span className="insightEmoji" aria-hidden="true">
                    💡
                  </span>
                  <div className="insightBody">
                    <strong>{insightTitulo}</strong>
                    <p>{diagnostico?.recomendacion || "Revisa seguimientos y respuestas."}</p>
                  </div>
                </div>
              </>
            )}
          </MetricasDisclosure>
        </div>

        <aside className="dashAside">
          <div className="panelCard panelCard--compact">
            <MetaAdsCompactCard
                status={metaAdsStatus}
                statusLoading={metaAdsStatusLoading}
                insights={metaAdsInsights}
                insightsLoading={metaAdsInsightsLoading}
                refreshing={metaAdsRefreshing}
                insightsError={metaAdsInsightsError}
                campaigns={metaAdsCampaigns}
                campaignsLoading={metaAdsCampaignsLoading}
                campaignsError={metaAdsCampaignsError}
                campaignsMensaje={metaAdsCampaignsMensaje}
                selectedCampaignId={metaAdsCampaignId}
                onSelectCampaign={setMetaAdsCampaignId}
                onConnect={() => setMetaAdsModalOpen(true)}
                onRefresh={refreshMetaAdsInsights}
            />
          </div>

          <div className="panelCard panelCard--compact">
            <div className="panelTop panelTop--compact">
              <h2>Seguimientos</h2>
            </div>
            {resumenView === "loading" ? (
              <Skeleton className="segSkel" />
            ) : resumenView === "error" ? (
              <p className="sectionWarn">{sectionError.resumen}</p>
            ) : (
              <>
                <ReloadNotice message={resumenNotice} />
              <div className="segStrip">
                {segCards.map((s) => (
                  <div key={s.label} className={`segStripItem ${s.tone}`}>
                    <span>{s.label}</span>
                    <strong>{formatNum(s.val)}</strong>
                  </div>
                ))}
              </div>
              </>
            )}
          </div>

          {!UI_OCULTAR_FASE1.metricasPorFlujo && (
            <div className="panelCard">
              <h2>Métricas por flujo</h2>
              {flujosView === "loading" ? (
                <Skeleton className="flowSkel" />
              ) : flujosView === "error" ? (
                <p className="sectionWarn">{sectionError.flujos}</p>
              ) : flujosView === "idle" ? null : flujos?.flujos?.length ? (
                <div className="flowHighlights">
                  {flujos.destacados?.masLeads && (
                    <div className="flowHighlight">
                      <small>Más leads</small>
                      <strong>{flujos.destacados.masLeads.nombre}</strong>
                      <span>{formatNum(flujos.destacados.masLeads.leads)}</span>
                    </div>
                  )}
                  {flujos.destacados?.masRespuestas && (
                    <div className="flowHighlight">
                      <small>Más respuestas</small>
                      <strong>{flujos.destacados.masRespuestas.nombre}</strong>
                      <span>{formatNum(flujos.destacados.masRespuestas.respuestas)}</span>
                    </div>
                  )}
                  {flujos.destacados?.masConversiones && (
                    <div className="flowHighlight">
                      <small>Más conversiones</small>
                      <strong>{flujos.destacados.masConversiones.nombre}</strong>
                      <span>{formatNum(flujos.destacados.masConversiones.conversiones)}</span>
                    </div>
                  )}
                  {flujos.destacados?.masPendientes && (
                    <div className="flowHighlight warn">
                      <small>Más pendientes</small>
                      <strong>{flujos.destacados.masPendientes.nombre}</strong>
                      <span>{formatNum(flujos.destacados.masPendientes.seguimientosPendientes)}</span>
                    </div>
                  )}
                  {flujos.sinActividad?.length > 0 && (
                    <div className="flowInactive">
                      <small>Sin actividad ({flujos.sinActividad.length})</small>
                      <p>{flujos.sinActividad.map((f) => f.nombre).join(", ")}</p>
                    </div>
                  )}
                </div>
              ) : (
                <EmptyBlock title="Sin flujos" hint="Crea flujos en el módulo Flujos para ver ranking." />
              )}
            </div>
          )}
        </aside>
      </section>

      <MetaAdsConnectModal
        open={metaAdsModalOpen}
        onClose={() => setMetaAdsModalOpen(false)}
        conexionWhatsappId={conexionSeleccionadaId}
        onSaved={() => {
          reloadMetaAds();
          reloadMetaAdsInsights();
          reloadMetaAdsCampaigns();
          setMetaAdsCampaignId(META_CAMPAIGN_TODAS);
        }}
      />
    </div>
  );
}

const styles = `
.metricasMeta { min-height: 100%; color: #e5e7eb; }
.hero { min-height: 148px; border-radius: 28px; padding: 22px 26px; margin-bottom: 14px; background: radial-gradient(circle at 88% 18%, rgba(34,211,238,.28), transparent 28%), radial-gradient(circle at 15% 90%, rgba(168,85,247,.18), transparent 30%), linear-gradient(135deg, rgba(15,23,42,.86), rgba(6,182,212,.16)); border: 1px solid rgba(148,163,184,.16); display: flex; justify-content: space-between; align-items: center; gap: 24px; animation: fadeUp .35s ease both; }
.eyebrow { color: #67e8f9; font-size: 12px; font-weight: 1000; letter-spacing: 2.4px; text-transform: uppercase; }
.hero h1 { margin: 12px 0; font-size: 36px; line-height: 1.05; letter-spacing: -1px; max-width: 800px; }
.hero p { margin: 0; color: #b6c4d8; max-width: 720px; line-height: 1.55; }
.heroScore { width: 160px; min-width: 160px; padding: 16px; border-radius: 28px; background: rgba(255,255,255,.065); border: 1px solid rgba(255,255,255,.13); display: flex; flex-direction: column; align-items: center; gap: 6px; }
.scoreRing { width: 88px; height: 88px; border-radius: 50%; border: 3px solid rgba(34,211,238,.45); display: flex; align-items: center; justify-content: center; }
.scoreRing strong { font-size: 32px; }
.scoreRing span { color: #94a3b8; font-size: 12px; }
.heroScore b { color: #86efac; }
.heroScore small { color: #94a3b8; }
.controlBar { border-radius: 22px; padding: 14px; margin-bottom: 14px; background: rgba(15,23,42,.72); border: 1px solid rgba(148,163,184,.14); display: grid; grid-template-columns: 1fr auto auto; gap: 14px; align-items: end; }
.selectorBox label { display: block; color: #94a3b8; font-size: 12px; margin-bottom: 7px; font-weight: 900; }
.periodoBox { display: flex; flex-direction: column; align-items: flex-end; gap: 4px; }
.metricasCustomRangeHint {
  margin: 0;
  font-size: 11px;
  color: #94a3b8;
  font-weight: 600;
  line-height: 1.35;
  text-align: right;
}
.metricasCustomRangeHint span { margin-right: 4px; }
.metricasFiltrosIdentidad {
  margin: 0 0 12px;
  color: #cbd5e1;
  font-size: 13px;
  line-height: 1.45;
}
.metricasFiltrosIdentidad p { margin: 0 0 4px; }
.metricasFiltrosPendientes {
  margin: 0 0 12px;
  padding: 10px 12px;
  border-radius: 12px;
  border: 1px solid rgba(251,191,36,.28);
  background: rgba(251,191,36,.08);
  color: #fde68a;
  font-size: 13px;
  font-weight: 700;
  line-height: 1.4;
}
.metricasPeriodoToast {
  position: fixed;
  bottom: 24px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 1100;
  padding: 10px 16px;
  border-radius: 10px;
  border: 1px solid rgba(148,163,184,.25);
  background: rgba(15,23,42,.96);
  color: #e2e8f0;
  font-size: 13px;
  font-weight: 600;
  pointer-events: none;
  animation: fadeUp .2s ease both;
}
.controlActions { display: flex; gap: 10px; align-items: center; }
.refreshBtn { height: 42px; border: 0; border-radius: 14px; padding: 0 16px; background: rgba(255,255,255,.1); color: white; font-weight: 900; cursor: pointer; }
.sectionWarn { margin: 8px 0 0; color: #fca5a5; font-size: 13px; line-height: 1.4; }
.sectionWarnCard { display: flex; flex-direction: column; align-items: flex-start; gap: 8px; }
.sectionWarnCard p { margin: 0; color: #fca5a5; }
.liveBadge { display: flex; align-items: center; gap: 8px; padding: 8px 12px; border-radius: 14px; background: rgba(255,255,255,.06); }
.liveDot { width: 10px; height: 10px; border-radius: 50%; background: #22c55e; box-shadow: 0 0 8px rgba(34,197,94,.55); }
.mainGrid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 14px; margin-bottom: 14px; }
.mainCard { min-height: 148px; border-radius: 24px; padding: 18px; position: relative; overflow: hidden; border: 1px solid rgba(148,163,184,.14); background: rgba(15,23,42,.72); animation: fadeUp .35s ease both; }
.mainCard.green { background: linear-gradient(135deg, rgba(34,197,94,.24), rgba(15,23,42,.78)); }
.mainCard.cyan { background: linear-gradient(135deg, rgba(6,182,212,.24), rgba(15,23,42,.78)); }
.mainCard.purple { background: linear-gradient(135deg, rgba(168,85,247,.24), rgba(15,23,42,.78)); }
.mainCard.orange { background: linear-gradient(135deg, rgba(249,115,22,.24), rgba(15,23,42,.78)); }
.cardTop { display: flex; justify-content: space-between; align-items: center; position: relative; }
.icon { width: 44px; height: 44px; border-radius: 14px; background: rgba(255,255,255,.09); display: flex; align-items: center; justify-content: center; font-size: 20px; }
.trend { font-size: 11px; font-weight: 900; padding: 5px 8px; border-radius: 999px; }
.trend.up { background: rgba(34,197,94,.15); color: #86efac; }
.trend.down { background: rgba(239,68,68,.15); color: #fca5a5; }
.trend.muted { color: #94a3b8; background: rgba(255,255,255,.06); }
.mainCard h2 { margin: 16px 0 6px; font-size: 32px; position: relative; }
.ingresosMonedas { margin: 14px 0 6px; display: flex; flex-direction: column; gap: 6px; position: relative; }
.ingresosMonedaFila { display: flex; justify-content: space-between; align-items: baseline; gap: 10px; }
.ingresosMonedaFila span { font-size: 12px; font-weight: 800; letter-spacing: .04em; color: #fdba74; }
.ingresosMonedaFila strong { font-size: 18px; }
.mainCard p { margin: 4px 0 0; color: #94a3b8; font-size: 13px; position: relative; }
.dashBottom { display: grid; grid-template-columns: 1fr minmax(260px, 300px); gap: 14px; align-items: start; }
.dashMain, .dashAside { display: flex; flex-direction: column; gap: 12px; min-width: 0; }
.panelCard { border-radius: 22px; padding: 16px 18px; background: rgba(15,23,42,.72); border: 1px solid rgba(148,163,184,.14); animation: fadeUp .35s ease both; }
.metricasDisclosure__toggle { width: 100%; display: flex; align-items: center; justify-content: space-between; gap: 12px; margin: 0; padding: 0; border: 0; background: transparent; color: inherit; font: inherit; text-align: left; cursor: pointer; }
.metricasDisclosure__toggle h2 { margin: 0 0 4px; font-size: 17px; letter-spacing: -.2px; }
.metricasDisclosure__toggle p { margin: 0; color: #94a3b8; font-size: 12px; line-height: 1.4; }
.metricasDisclosure__chevron { flex: 0 0 auto; color: #67e8f9; font-size: 16px; font-weight: 900; }
.metricasDisclosure__body { margin-top: 12px; }
.metricasSaludInline { display: flex; align-items: center; gap: 14px; margin-bottom: 12px; }
.metricasSaludInline b { display: block; color: #86efac; }
.metricasSaludInline small { display: block; color: #94a3b8; }
.panelCard--compact { padding: 14px 16px; }
.panelCard--trend { padding-bottom: 14px; }
.panelCard--diag { padding-bottom: 14px; }
.panelCard--insight { padding: 12px 14px; background: linear-gradient(135deg, rgba(34,197,94,.07), rgba(15,23,42,.82)); border-color: rgba(34,197,94,.18); }
.panelTop { margin-bottom: 12px; }
.panelTop--compact { margin-bottom: 10px; }
.panelTop h2, .panelCard h2 { margin: 0 0 4px; font-size: 17px; letter-spacing: -.2px; }
.panelTop p { margin: 0; color: #94a3b8; font-size: 12px; line-height: 1.4; }
.panelCard--compact h2 { font-size: 15px; margin: 0; }
.performanceGrid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 12px; }
.performanceCard { padding: 16px; border-radius: 20px; background: rgba(255,255,255,.045); display: flex; justify-content: space-between; gap: 10px; }
.performanceCard span { color: #94a3b8; font-size: 12px; font-weight: 900; }
.performanceCard h3 { margin: 8px 0 4px; font-size: 26px; }
.performanceCard p { margin: 0; color: #94a3b8; font-size: 12px; }
.performanceCard b { height: 28px; padding: 0 10px; border-radius: 999px; display: flex; align-items: center; font-size: 11px; white-space: nowrap; }
.good { background: rgba(34,197,94,.15); color: #86efac; }
.warning { background: rgba(249,115,22,.16); color: #fdba74; }
.metaPlaceholder h3 { color: #64748b; }
.funnel { display: flex; flex-direction: column; gap: 14px; }
.funnelRow { display: grid; grid-template-columns: 180px 1fr 52px; gap: 12px; align-items: center; }
.funnelName span { color: #94a3b8; font-size: 13px; display: block; }
.funnelBar { height: 12px; border-radius: 999px; background: rgba(255,255,255,.08); overflow: hidden; }
.funnelBar div { height: 100%; border-radius: inherit; animation: growBar .6s ease both; }
.funnelBar .blue { background: linear-gradient(90deg, #3b82f6, #06b6d4); }
.funnelBar .cyan { background: linear-gradient(90deg, #06b6d4, #22c55e); }
.funnelBar .green { background: linear-gradient(90deg, #22c55e, #84cc16); }
.funnelBar .orange { background: linear-gradient(90deg, #f97316, #eab308); }
.funnelBar .purple { background: linear-gradient(90deg, #a855f7, #ec4899); }
.trendBusinessRow { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; }
.trendMetric { padding: 10px 12px; border-radius: 16px; background: rgba(255,255,255,.035); border: 1px solid rgba(148,163,184,.1); }
.trendMetricHead { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; margin-bottom: 8px; }
.trendMetricLabel { font-size: 11px; font-weight: 900; letter-spacing: .06em; text-transform: uppercase; color: #94a3b8; }
.trendMetricTotal { font-size: 15px; color: #f1f5f9; letter-spacing: -.3px; }
.trendEmpty { font-size: 11px; color: #64748b; text-align: center; padding: 18px 8px; min-height: 56px; display: flex; align-items: center; justify-content: center; }
.miniChart { display: flex; align-items: flex-end; gap: 3px; height: 56px; }
.miniBarCol { flex: 1; display: flex; flex-direction: column; align-items: center; height: 56px; justify-content: flex-end; min-width: 0; }
.miniBar { width: 100%; max-width: 18px; min-height: 3px; border-radius: 4px 4px 2px 2px; transition: height .3s; }
.miniBar.green { background: linear-gradient(180deg, #4ade80, #16a34a); }
.miniBar.cyan { background: linear-gradient(180deg, #06b6d4, #0891b2); }
.miniBar.purple { background: linear-gradient(180deg, #c084fc, #7c3aed); }
.miniBar.orange { background: linear-gradient(180deg, #fb923c, #ea580c); }
.miniBarCol small { font-size: 8px; color: #64748b; margin-top: 3px; }
.heatmapGrid { display: grid; grid-template-columns: repeat(8, 1fr); gap: 6px; }
.heatCell { padding: 8px 4px; border-radius: 10px; background: linear-gradient(135deg, #06b6d4, #22c55e); text-align: center; font-size: 11px; }
.heatCell b { display: block; }
.heatCell small { color: rgba(255,255,255,.8); }
.metaAdsCompact { display: flex; flex-direction: column; gap: 10px; }
.metaAdsCompactHead { display: flex; align-items: flex-start; gap: 10px; }
.metaAdsIcon { width: 36px; height: 36px; border-radius: 12px; display: flex; align-items: center; justify-content: center; font-size: 14px; color: #67e8f9; background: linear-gradient(135deg, rgba(6,182,212,.2), rgba(59,130,246,.12)); border: 1px solid rgba(34,211,238,.25); flex-shrink: 0; }
.metaAdsCompact h3 { margin: 0; font-size: 15px; }
.metaAdsStatus { margin: 2px 0 0; font-size: 11px; color: #94a3b8; }
.metaAdsConnectChip { margin-left: auto; flex-shrink: 0; height: 28px; padding: 0 12px; border-radius: 999px; display: inline-flex; align-items: center; font-size: 10px; font-weight: 800; letter-spacing: .03em; text-transform: uppercase; color: #67e8f9; background: rgba(6,182,212,.12); border: 1px solid rgba(34,211,238,.35); cursor: pointer; transition: background .15s, border-color .15s; }
.metaAdsConnectChip:hover { background: rgba(6,182,212,.2); border-color: rgba(34,211,238,.55); }
.metaAdsStatusList { display: flex; flex-direction: column; gap: 8px; }
.metaAdsStatusRow { display: flex; align-items: flex-start; gap: 8px; padding: 8px 10px; border-radius: 12px; background: rgba(255,255,255,.03); border: 1px solid rgba(148,163,184,.1); }
.metaAdsStatusRow.ok { border-color: rgba(34,197,94,.22); background: rgba(34,197,94,.06); }
.metaAdsStatusRow.pending { border-color: rgba(148,163,184,.12); }
.metaAdsStatusDot { width: 20px; height: 20px; min-width: 20px; border-radius: 6px; display: flex; align-items: center; justify-content: center; font-size: 11px; font-weight: 900; background: rgba(148,163,184,.15); color: #94a3b8; }
.metaAdsStatusRow.ok .metaAdsStatusDot { background: rgba(34,197,94,.25); color: #4ade80; }
.metaAdsStatusText strong { display: block; font-size: 12px; color: #e2e8f0; }
.metaAdsStatusText small { display: block; margin-top: 2px; font-size: 10px; line-height: 1.35; color: #94a3b8; word-break: break-all; }
.metaAdsCompact--loading { font-size: 12px; color: #94a3b8; padding: 8px 0; }
.metaAdsCopy { margin: 0; font-size: 12px; line-height: 1.45; color: #94a3b8; }
.metaAdsCopy strong { color: #cbd5e1; font-weight: 700; }
.metaAdsModalBackdrop { position: fixed; inset: 0; z-index: 1200; background: rgba(2,6,23,.72); backdrop-filter: blur(4px); display: flex; align-items: center; justify-content: center; padding: 16px; }
.metaAdsModal { width: min(440px, 100%); border-radius: 18px; padding: 20px; background: linear-gradient(180deg, #0f172a, #020617); border: 1px solid rgba(148,163,184,.18); box-shadow: 0 24px 60px rgba(0,0,0,.45); }
.metaAdsModalHead { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 8px; }
.metaAdsModalHead h2 { margin: 0; font-size: 18px; color: #f8fafc; }
.metaAdsModalClose { width: 32px; height: 32px; border: none; border-radius: 10px; background: rgba(255,255,255,.06); color: #cbd5e1; font-size: 22px; line-height: 1; cursor: pointer; }
.metaAdsModalHint { margin: 0 0 14px; font-size: 12px; line-height: 1.45; color: #94a3b8; }
.metaAdsModalHint code { font-size: 11px; color: #67e8f9; }
.metaAdsModalForm { display: flex; flex-direction: column; gap: 12px; }
.metaAdsModalForm label { display: flex; flex-direction: column; gap: 6px; font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: .04em; color: #94a3b8; }
.metaAdsModalForm input { height: 40px; border-radius: 12px; border: 1px solid rgba(148,163,184,.2); background: rgba(15,23,42,.8); color: #f8fafc; padding: 0 12px; font-size: 13px; }
.metaAdsOptional { font-weight: 500; text-transform: none; letter-spacing: 0; color: #64748b; }
.metaAdsModalError { margin: 0; font-size: 12px; color: #fca5a5; }
.metaAdsModalActions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 4px; }
.metaAdsBtn { height: 36px; padding: 0 14px; border-radius: 10px; font-size: 12px; font-weight: 700; cursor: pointer; border: 1px solid transparent; }
.metaAdsBtn.ghost { background: transparent; border-color: rgba(148,163,184,.25); color: #cbd5e1; }
.metaAdsBtn.primary { background: linear-gradient(135deg, #06b6d4, #2563eb); color: #fff; }
.metaAdsBtn:disabled { opacity: .6; cursor: not-allowed; }
.metaAdsInsightsBlock { display: flex; flex-direction: column; gap: 10px; margin-top: 4px; }
.metaAdsSyncHint { margin: 0; font-size: 11px; line-height: 1.4; color: #94a3b8; }
.metaAdsSyncHint strong { color: #cbd5e1; }
.metaAdsSyncBtn { align-self: flex-start; height: 30px; padding: 0 12px; border-radius: 999px; border: 1px solid rgba(34,211,238,.35); background: rgba(6,182,212,.12); color: #67e8f9; font-size: 11px; font-weight: 800; cursor: pointer; }
.metaAdsSyncBtn:hover:not(:disabled) { background: rgba(6,182,212,.22); }
.metaAdsSyncBtn:disabled { opacity: .55; cursor: not-allowed; }
.metaAdsSyncBtn--inline { height: 26px; padding: 0 10px; font-size: 10px; }
.metaAdsSyncMeta { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.metaAdsSyncTime { font-size: 10px; color: #64748b; }
.metaAdsStaleBadge { font-size: 9px; font-weight: 900; text-transform: uppercase; letter-spacing: .04em; padding: 3px 8px; border-radius: 999px; color: #fde68a; background: rgba(234,179,8,.15); border: 1px solid rgba(234,179,8,.3); }
.metaAdsMetricsGrid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 8px; }
.metaAdsMetricMini { padding: 8px 10px; border-radius: 12px; background: rgba(255,255,255,.04); border: 1px solid rgba(148,163,184,.1); }
.metaAdsMetricMini span { display: block; font-size: 9px; font-weight: 800; text-transform: uppercase; letter-spacing: .05em; color: #64748b; }
.metaAdsMetricMini strong { display: block; margin-top: 4px; font-size: 15px; line-height: 1.1; color: #f8fafc; }
.metaAdsMetricMini small { display: block; margin-top: 3px; font-size: 9px; color: #94a3b8; }
.metaAdsFootnote { margin: 0; font-size: 10px; color: #94a3b8; line-height: 1.35; }
.metaAdsCampaignsBlock { display: flex; flex-direction: column; gap: 8px; margin-bottom: 10px; padding-bottom: 10px; border-bottom: 1px solid rgba(148,163,184,.12); }
.metaAdsCampaignSelect { display: flex; flex-direction: column; gap: 5px; }
.metaAdsCampaignSelect span { font-size: 10px; font-weight: 800; text-transform: uppercase; letter-spacing: .05em; color: #64748b; }
.metaAdsCampaignSelect select { height: 32px; border-radius: 10px; border: 1px solid rgba(148,163,184,.2); background: rgba(15,23,42,.85); color: #f8fafc; padding: 0 10px; font-size: 12px; }
.metaAdsCampaignsTableWrap { overflow-x: auto; border-radius: 12px; border: 1px solid rgba(148,163,184,.12); }
.metaAdsCampaignsTable { width: 100%; border-collapse: collapse; font-size: 11px; }
.metaAdsCampaignsTable th { text-align: left; padding: 8px 10px; color: #64748b; font-size: 9px; font-weight: 800; text-transform: uppercase; letter-spacing: .04em; background: rgba(255,255,255,.03); }
.metaAdsCampaignsTable td { padding: 8px 10px; border-top: 1px solid rgba(148,163,184,.08); color: #cbd5e1; vertical-align: top; }
.metaAdsCampaignName { color: #f1f5f9; font-weight: 700; max-width: 140px; word-break: break-word; }
.metaAdsCampaignStatus { display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 10px; font-weight: 800; background: rgba(148,163,184,.15); color: #94a3b8; }
.metaAdsCampaignStatus--active { background: rgba(34,197,94,.15); color: #86efac; }
.metaAdsCampaignStatus--paused { background: rgba(234,179,8,.12); color: #fde68a; }
.metaAdsCampaignStatus--archived { background: rgba(100,116,139,.2); color: #cbd5e1; }
.metaAdsCompact--syncing { opacity: .92; }
.segStrip { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; }
.segStripItem { padding: 10px 8px; border-radius: 14px; text-align: center; background: rgba(255,255,255,.04); border: 1px solid rgba(148,163,184,.1); }
.segStripItem span { display: block; color: #94a3b8; font-size: 10px; font-weight: 900; text-transform: uppercase; letter-spacing: .05em; }
.segStripItem strong { display: block; margin-top: 5px; font-size: 20px; line-height: 1; color: #f8fafc; }
.segStripItem.cyan { border-color: rgba(6,182,212,.22); background: linear-gradient(180deg, rgba(6,182,212,.1), rgba(255,255,255,.03)); }
.segStripItem.green { border-color: rgba(34,197,94,.22); background: linear-gradient(180deg, rgba(34,197,94,.1), rgba(255,255,255,.03)); }
.segStripItem.muted strong { color: #cbd5e1; }
.diagnostico { display: flex; flex-direction: column; gap: 6px; }
.diagnostico--premium .diagItem { padding: 8px 10px; border-radius: 12px; background: rgba(255,255,255,.04); border: 1px solid rgba(148,163,184,.08); }
.diagItem { display: flex; gap: 8px; align-items: flex-start; }
.diagIcon { width: 20px; height: 20px; min-width: 20px; border-radius: 6px; display: flex; align-items: center; justify-content: center; font-weight: 900; font-size: 10px; }
.diagItem.ok .diagIcon { background: #22c55e; color: #031827; }
.diagItem.alerta .diagIcon { background: #f97316; color: #031827; }
.diagItem.info .diagIcon { background: #06b6d4; color: #031827; }
.diagItem p { margin: 0; color: #cbd5e1; font-size: 12px; line-height: 1.35; }
.insightCard { display: flex; align-items: flex-start; gap: 10px; }
.insightEmoji { font-size: 18px; line-height: 1; flex-shrink: 0; }
.insightBody strong { display: block; font-size: 13px; color: #ecfdf5; margin-bottom: 3px; }
.insightBody p { margin: 0; font-size: 11px; line-height: 1.35; color: #94a3b8; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.flowHighlights { display: flex; flex-direction: column; gap: 10px; margin-top: 12px; }
.flowHighlight { padding: 12px; border-radius: 14px; background: rgba(255,255,255,.05); }
.flowHighlight small { color: #94a3b8; font-size: 11px; }
.flowHighlight strong { display: block; margin: 4px 0; }
.flowHighlight.warn { border: 1px solid rgba(249,115,22,.3); }
.flowInactive { padding: 12px; border-radius: 14px; background: rgba(239,68,68,.08); }
.flowInactive p { margin: 6px 0 0; color: #94a3b8; font-size: 12px; }
.emptyBlock { text-align: center; padding: 28px 16px; color: #94a3b8; }
.emptyBlock span { font-size: 28px; display: block; margin-bottom: 8px; }
.emptyBlock strong { color: #e2e8f0; display: block; margin-bottom: 6px; }
.skel, .skelCard, .perfSkel, .funnelSkel, .chartSkel, .heatmapSkel, .metaSkel, .segSkel, .diagSkel, .recSkel, .flowSkel, .scoreSkel {
  background: rgba(255,255,255,.06);
  border-radius: 16px;
}
.skelCard { min-height: 160px; }
.perfSkel { height: 90px; }
.funnelSkel { height: 120px; }
.chartSkel { height: 88px; }
.heatmapSkel { height: 80px; }
.metaSkel { height: 72px; }
.segSkel { height: 52px; }
.diagSkel { height: 72px; }
.recSkel { height: 44px; }
.errorPanel { margin: 40px auto; max-width: 480px; padding: 32px; text-align: center; border-radius: 24px; background: rgba(15,23,42,.9); border: 1px solid rgba(239,68,68,.3); }
.errorPanel button { margin-top: 16px; height: 44px; padding: 0 20px; border: 0; border-radius: 14px; background: linear-gradient(135deg, #22c55e, #06b6d4); color: #031827; font-weight: 900; cursor: pointer; }
@keyframes fadeUp { from { opacity: 0; transform: translateY(12px); } to { opacity: 1; transform: none; } }
@keyframes growBar { from { width: 0; } }
@media (max-width: 1200px) {
  .mainGrid { grid-template-columns: repeat(2, 1fr); }
  .dashBottom { grid-template-columns: 1fr; }
  .trendBusinessRow { grid-template-columns: 1fr; }
}
@media (max-width: 760px) {
  .hero { flex-direction: column; align-items: flex-start; min-height: auto; }
  .controlBar { grid-template-columns: 1fr; }
  .mainGrid, .performanceGrid, .heatmapGrid, .segStrip { grid-template-columns: 1fr; }
  .funnelRow { grid-template-columns: 1fr; }
  .hero h1 { font-size: 28px; }
  .metaAdsCompactHead { flex-wrap: wrap; }
  .metaSoonChip { margin-left: 0; }
}
`;
