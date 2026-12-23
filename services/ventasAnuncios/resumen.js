/**
 * Cálculo puro de Ventas por anuncios — Fase 1.
 * No consulta red ni la tabla clientes.
 * No atribuye ventas a un origen.
 */

const ATRIBUCION_PENDIENTE = "Pendiente de atribución";
const MAX_ORIGENES_RESPUESTA = 500;

const MONEDA_CANONICAL = {
  BS: "BOB",
  BOB: "BOB",
  USD: "USD",
  CLP: "CLP",
};

function normalizarTelefono(raw) {
  return String(raw ?? "").replace(/\D/g, "");
}

function normalizarConexion(raw) {
  if (raw == null) return null;
  const value = String(raw).trim();
  return value ? value : null;
}

function canonicalMoneda(raw) {
  const key = String(raw ?? "BOB").trim().toUpperCase() || "BOB";
  return MONEDA_CANONICAL[key] || key;
}

function redondearMonto(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.round(n * 100) / 100;
}

function emptyBucket() {
  return {
    leadsUnicos: 0,
    entradas: 0,
    ventas: 0,
    ingresosPorMoneda: [],
    origenes: [],
    origenesTotal: 0,
    origenesOmitidos: 0,
  };
}

function clavePersona(telefono, conexion) {
  return `${telefono}|${conexion || ""}`;
}

function claveOrigen(telefono, conexion, origenId) {
  return `${telefono}|${conexion || ""}|${origenId}`;
}

function agruparIngresos(ventas) {
  const porMoneda = new Map();
  for (const venta of ventas) {
    const moneda = canonicalMoneda(venta.moneda);
    const actual = porMoneda.get(moneda) || { moneda, monto: 0, ventas: 0 };
    actual.monto = redondearMonto(actual.monto + (Number(venta.valor) || 0));
    actual.ventas += 1;
    porMoneda.set(moneda, actual);
  }
  return [...porMoneda.values()].sort((a, b) => a.moneda.localeCompare(b.moneda));
}

function resumirLeads(leads) {
  const personas = new Set();
  const porOrigen = new Map();

  for (const lead of leads) {
    const origenId = String(lead.ctwa_ad_id ?? "").trim();
    if (!origenId) continue;
    const telefono = normalizarTelefono(lead.cliente_numero);
    const conexion = normalizarConexion(lead.conexion_whatsapp_id);
    const actual = porOrigen.get(origenId) || {
      origenId,
      leadsUnicosSet: new Set(),
      entradas: 0,
    };
    actual.entradas += 1;
    if (telefono) {
      actual.leadsUnicosSet.add(claveOrigen(telefono, conexion, origenId));
      personas.add(clavePersona(telefono, conexion));
    }
    porOrigen.set(origenId, actual);
  }

  const origenes = [...porOrigen.values()]
    .map((item) => ({
      origenId: item.origenId,
      leadsUnicos: item.leadsUnicosSet.size,
      entradas: item.entradas,
      ventas: null,
      atribucion: ATRIBUCION_PENDIENTE,
    }))
    .sort((a, b) => {
      if (b.leadsUnicos !== a.leadsUnicos) return b.leadsUnicos - a.leadsUnicos;
      if (b.entradas !== a.entradas) return b.entradas - a.entradas;
      return a.origenId.localeCompare(b.origenId);
    });

  return {
    leadsUnicos: personas.size,
    entradas: leads.length,
    origenes,
  };
}

function resumirVentas(ventas) {
  return {
    ventas: ventas.length,
    ingresosPorMoneda: agruparIngresos(ventas),
  };
}

function partirPorLinea(rows) {
  const conLinea = [];
  const sinLinea = [];
  for (const row of rows) {
    if (normalizarConexion(row.conexion_whatsapp_id)) conLinea.push(row);
    else sinLinea.push(row);
  }
  return { conLinea, sinLinea };
}

function armarBucket(leads, ventas) {
  const leadsResumen = resumirLeads(leads);
  const ventasResumen = resumirVentas(ventas);
  const origenesTotal = leadsResumen.origenes.length;
  const origenes = leadsResumen.origenes.slice(0, MAX_ORIGENES_RESPUESTA);
  return {
    leadsUnicos: leadsResumen.leadsUnicos,
    entradas: leadsResumen.entradas,
    ventas: ventasResumen.ventas,
    ingresosPorMoneda: ventasResumen.ingresosPorMoneda,
    origenes,
    origenesTotal,
    origenesOmitidos: Math.max(0, origenesTotal - origenes.length),
  };
}

/**
 * @param {{
 *   leads?: object[],
 *   ventas?: object[],
 *   conexionWhatsappId?: string|null
 * }} input
 */
function computeVentasPorAnuncios(input = {}) {
  const leads = Array.isArray(input.leads) ? input.leads : [];
  const ventas = Array.isArray(input.ventas) ? input.ventas : [];
  const linea = normalizarConexion(input.conexionWhatsappId);

  if (linea) {
    const leadsLinea = leads.filter(
      (row) => normalizarConexion(row.conexion_whatsapp_id) === linea
    );
    const ventasLinea = ventas.filter(
      (row) => normalizarConexion(row.conexion_whatsapp_id) === linea
    );
    const bucket = armarBucket(leadsLinea, ventasLinea);
    return {
      ...bucket,
      sinLinea: null,
    };
  }

  const leadsPartidos = partirPorLinea(leads);
  const ventasPartidas = partirPorLinea(ventas);
  const principal = armarBucket(leadsPartidos.conLinea, ventasPartidas.conLinea);
  const aparte = armarBucket(leadsPartidos.sinLinea, ventasPartidas.sinLinea);
  const haySinLinea =
    aparte.entradas > 0 || aparte.ventas > 0 || aparte.leadsUnicos > 0;

  return {
    ...principal,
    sinLinea: haySinLinea
      ? {
          leadsUnicos: aparte.leadsUnicos,
          entradas: aparte.entradas,
          ventas: aparte.ventas,
          ingresosPorMoneda: aparte.ingresosPorMoneda,
        }
      : null,
  };
}

module.exports = {
  ATRIBUCION_PENDIENTE,
  MAX_ORIGENES_RESPUESTA,
  normalizarTelefono,
  normalizarConexion,
  canonicalMoneda,
  computeVentasPorAnuncios,
  emptyBucket,
};
