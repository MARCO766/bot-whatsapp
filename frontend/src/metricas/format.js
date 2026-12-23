import { monedaSimbolo } from "../flujos/utils";

export function formatNum(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return "0";
  return new Intl.NumberFormat("es-BO").format(v);
}

export function formatMoney(monto, moneda = "BOB") {
  return formatRevenueMoney(monto, moneda);
}

/** Ingresos con símbolo por moneda (revenue-breakdown). */
export function formatRevenueMoney(monto, moneda = "BOB") {
  const v = Number(monto);
  const sym = monedaSimbolo(moneda);
  if (!Number.isFinite(v) || v === 0) return `${sym} 0`;
  const rounded = Math.round(v * 100) / 100;
  return `${sym} ${formatNum(rounded)}`;
}

export function formatPct(n) {
  const v = Number(n);
  if (!Number.isFinite(v) || v === 0) return "0%";
  return `${v}%`;
}

export function formatRevenuePct(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return "0%";
  return `${v.toLocaleString("es-BO", { maximumFractionDigits: 2 })}%`;
}

export function formatTendencia(t) {
  if (t === null || t === undefined) return null;
  const v = Number(t);
  if (!Number.isFinite(v)) return null;
  const sign = v > 0 ? "+" : "";
  return `${sign}${v}%`;
}

const PERIODO_ALIASES = {
  hoy: "hoy",
  ayer: "ayer",
  "7d": "7d",
  "30d": "30d",
  "90d": "90d",
  custom: "custom",
  Hoy: "hoy",
  Ayer: "ayer",
  "7 días": "7d",
  "30 días": "30d",
};

export const METRICAS_TIMEZONE = "America/La_Paz";

export function periodoToApi(label) {
  const key = String(label ?? "").trim();
  if (PERIODO_ALIASES[key]) return PERIODO_ALIASES[key];
  const lower = key.toLowerCase();
  if (PERIODO_ALIASES[lower]) return PERIODO_ALIASES[lower];
  return "7d";
}

/** Periodo Meta Ads Insights (7d / 30d / 90d). */
export function periodoToMetaAdsApi(periodo) {
  const api = periodoToApi(periodo);
  if (api === "30d") return "30d";
  if (api === "90d") return "90d";
  return "7d";
}

export const METRICAS_PERIODOS = [
  { id: "hoy", label: "Hoy" },
  { id: "ayer", label: "Ayer" },
  { id: "7d", label: "7 días" },
  { id: "30d", label: "30 días" },
  { id: "custom", label: "📅" },
];

export function periodoLabel(periodo) {
  const id = periodoToApi(periodo);
  const found = METRICAS_PERIODOS.find((p) => p.id === id);
  return found?.label ?? id;
}

export const CUSTOM_RANGE_MAX_DAYS = 365;

function partesEnZona(date, timeZone = METRICAS_TIMEZONE) {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  const map = {};
  for (const part of formatter.formatToParts(date)) {
    if (part.type !== "literal") map[part.type] = part.value;
  }
  return {
    year: Number(map.year),
    month: Number(map.month),
    day: Number(map.day),
    hour: Number(map.hour),
    minute: Number(map.minute),
    second: Number(map.second),
  };
}

function relojZonalAUtc(year, month, day, hour, minute, second, ms, timeZone = METRICAS_TIMEZONE) {
  let utcGuess = Date.UTC(year, month - 1, day, hour, minute, second);
  for (let i = 0; i < 5; i += 1) {
    const parts = partesEnZona(new Date(utcGuess), timeZone);
    const desired = Date.UTC(year, month - 1, day, hour, minute, second);
    const actual = Date.UTC(
      parts.year,
      parts.month - 1,
      parts.day,
      parts.hour,
      parts.minute,
      parts.second
    );
    const diff = desired - actual;
    utcGuess += diff;
    if (diff === 0) break;
  }
  return new Date(utcGuess + ms);
}

function desplazarFechaCalendario(yyyyMmDd, deltaDays) {
  const [year, month, day] = String(yyyyMmDd).split("-").map(Number);
  const anchor = new Date(Date.UTC(year, month - 1, day));
  anchor.setUTCDate(anchor.getUTCDate() + deltaDays);
  const y = anchor.getUTCFullYear();
  const m = String(anchor.getUTCMonth() + 1).padStart(2, "0");
  const d = String(anchor.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/** Fecha civil YYYY-MM-DD en America/La_Paz. */
export function fechaCalendarioEnZona(date = new Date(), timeZone = METRICAS_TIMEZONE) {
  const parts = partesEnZona(date, timeZone);
  const month = String(parts.month).padStart(2, "0");
  const day = String(parts.day).padStart(2, "0");
  return `${parts.year}-${month}-${day}`;
}

/** YYYY-MM-DD → ISO inicio del día (hora local del navegador). Conservado para Ingresos Premium. */
export function dateInputToDesdeIso(yyyyMmDd) {
  const [y, m, d] = String(yyyyMmDd).split("-").map(Number);
  return new Date(y, m - 1, d, 0, 0, 0, 0).toISOString();
}

/** YYYY-MM-DD → ISO fin del día 23:59:59.999 (hora local del navegador). Conservado para Ingresos Premium. */
export function dateInputToHastaIso(yyyyMmDd) {
  const [y, m, d] = String(yyyyMmDd).split("-").map(Number);
  return new Date(y, m - 1, d, 23, 59, 59, 999).toISOString();
}

/** YYYY-MM-DD → ISO inicio del día en America/La_Paz. Solo Métricas. */
export function dateInputToDesdeIsoMetricas(yyyyMmDd) {
  const [y, m, d] = String(yyyyMmDd).split("-").map(Number);
  return relojZonalAUtc(y, m, d, 0, 0, 0, 0).toISOString();
}

/** YYYY-MM-DD → ISO fin del día 23:59:59.999 en America/La_Paz. Solo Métricas. */
export function dateInputToHastaIsoMetricas(yyyyMmDd) {
  const [y, m, d] = String(yyyyMmDd).split("-").map(Number);
  return relojZonalAUtc(y, m, d, 23, 59, 59, 999).toISOString();
}

export function toDateInputValue(date = new Date()) {
  return fechaCalendarioEnZona(date);
}

export function defaultCustomRangeDraft(customRange = null) {
  if (customRange?.desde && customRange?.hasta) {
    return { desde: customRange.desde, hasta: customRange.hasta };
  }
  const hasta = fechaCalendarioEnZona(new Date());
  return { desde: desplazarFechaCalendario(hasta, -6), hasta };
}

export function validateCustomRange(desde, hasta) {
  if (!desde || !hasta) {
    return { ok: false, error: "Completa las fechas desde y hasta" };
  }
  if (desde > hasta) {
    return { ok: false, error: "La fecha «desde» no puede ser posterior a «hasta»" };
  }
  const [y1, m1, d1] = desde.split("-").map(Number);
  const [y2, m2, d2] = hasta.split("-").map(Number);
  const start = new Date(y1, m1 - 1, d1);
  const end = new Date(y2, m2 - 1, d2);
  const days = Math.floor((end - start) / 86400000) + 1;
  if (days > CUSTOM_RANGE_MAX_DAYS) {
    return {
      ok: false,
      error: `El rango máximo es ${CUSTOM_RANGE_MAX_DAYS} días`,
    };
  }
  return { ok: true, days };
}

export function formatCustomRangeDisplay(customRange) {
  if (!customRange?.desde || !customRange?.hasta) return "";
  const fmt = new Intl.DateTimeFormat("es-BO", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
  const parse = (s) => {
    const [y, m, d] = s.split("-").map(Number);
    return new Date(y, m - 1, d);
  };
  return `${fmt.format(parse(customRange.desde))} → ${fmt.format(parse(customRange.hasta))}`;
}

const MONEDA_TAB_ORDER = ["BOB", "CLP", "USD"];

export function sortMonedasRevenue(keys = []) {
  const set = new Set(keys.map((k) => String(k).toUpperCase()));
  const ordered = MONEDA_TAB_ORDER.filter((m) => set.has(m));
  keys.forEach((k) => {
    const u = String(k).toUpperCase();
    if (!ordered.includes(u)) ordered.push(u);
  });
  return ordered;
}

export function pickDefaultMoneda(porMoneda = {}) {
  const keys = sortMonedasRevenue(Object.keys(porMoneda));
  if (!keys.length) return "BOB";
  const withSales = keys.find((m) => (porMoneda[m]?.kpis?.totalCantidad || 0) > 0);
  return withSales || keys[0];
}

/** Params compartidos para GET /api/metricas/* */
export function buildMetricasParams(
  periodo,
  flujoId,
  conexionWhatsappId,
  customRange = null
) {
  const periodoApi = periodoToApi(periodo);
  const params = { periodo: periodoApi };

  if (periodoApi === "custom") {
    if (customRange?.desde && customRange?.hasta) {
      params.desde = dateInputToDesdeIsoMetricas(customRange.desde);
      params.hasta = dateInputToHastaIsoMetricas(customRange.hasta);
    }
  }

  if (flujoId) params.flujo_id = flujoId;
  if (conexionWhatsappId != null && conexionWhatsappId !== "") {
    params.conexion_whatsapp_id = conexionWhatsappId;
  }

  return params;
}

/** Params de Ingresos Premium: fechas custom en hora local del navegador. */
export function buildRevenueBreakdownParams(
  periodo,
  flujoId,
  conexionWhatsappId,
  customRange = null
) {
  const periodoApi = periodoToApi(periodo);
  const params = { periodo: periodoApi };

  if (periodoApi === "custom") {
    if (customRange?.desde && customRange?.hasta) {
      params.desde = dateInputToDesdeIso(customRange.desde);
      params.hasta = dateInputToHastaIso(customRange.hasta);
    }
  }

  if (flujoId) params.flujo_id = flujoId;
  if (conexionWhatsappId != null && conexionWhatsappId !== "") {
    params.conexion_whatsapp_id = conexionWhatsappId;
  }

  return params;
}

export const REVENUE_TIPOS = ["venta", "upsell", "downsell", "recuperacion"];

export const REVENUE_TIPO_LABELS = {
  venta: "Venta",
  upsell: "Upsell",
  downsell: "Downsell",
  recuperacion: "Recuperación",
};
