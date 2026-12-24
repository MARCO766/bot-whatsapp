/**
 * Cálculo puro de Ventas por anuncios.
 * No consulta red ni la tabla clientes.
 * Solo cuenta leads de anuncio con ctwa_ad_id válido y ventas atribuidas.
 */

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

function texto(raw) {
  return String(raw ?? "").trim();
}

function origenAdValido(row) {
  return texto(row?.source_type) === "ad" && Boolean(texto(row?.ctwa_ad_id));
}

function ventaAtribuida(row) {
  const estado = texto(row?.estado) || "atribuida";
  return estado === "atribuida" && origenAdValido(row);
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
    ventasFueraDeTabla: 0,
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
  const validos = leads.filter(origenAdValido);

  for (const lead of validos) {
    const origenId = texto(lead.ctwa_ad_id);
    const telefono = normalizarTelefono(lead.cliente_numero);
    const conexion = normalizarConexion(lead.conexion_whatsapp_id);
    const actual = porOrigen.get(origenId) || {
      origenId,
      leadsUnicosSet: new Set(),
      entradas: 0,
      ventas: 0,
    };
    actual.entradas += 1;
    if (telefono) {
      actual.leadsUnicosSet.add(claveOrigen(telefono, conexion, origenId));
      personas.add(clavePersona(telefono, conexion));
    }
    porOrigen.set(origenId, actual);
  }

  return {
    leadsUnicos: personas.size,
    entradas: validos.length,
    porOrigen,
  };
}

function resumirVentas(ventas, porOrigen) {
  const atribuidas = ventas.filter(ventaAtribuida);
  for (const venta of atribuidas) {
    const origenId = texto(venta.ctwa_ad_id);
    let actual = porOrigen.get(origenId);
    if (!actual) {
      actual = {
        origenId,
        leadsUnicosSet: new Set(),
        entradas: 0,
        ventas: 0,
      };
      porOrigen.set(origenId, actual);
    }
    actual.ventas += 1;
  }
  return {
    ventas: atribuidas.length,
    ingresosPorMoneda: agruparIngresos(atribuidas),
  };
}

function origenesDe(porOrigen) {
  return [...porOrigen.values()]
    .map((item) => ({
      origenId: item.origenId,
      leadsUnicos: item.leadsUnicosSet.size,
      entradas: item.entradas,
      ventas: item.ventas,
    }))
    .sort((a, b) => {
      if (b.leadsUnicos !== a.leadsUnicos) return b.leadsUnicos - a.leadsUnicos;
      if (b.entradas !== a.entradas) return b.entradas - a.entradas;
      return a.origenId.localeCompare(b.origenId);
    });
}

function recortarOrigenes(origenesTodos) {
  if (origenesTodos.length <= MAX_ORIGENES_RESPUESTA) return origenesTodos;
  const conVentas = origenesTodos.filter((item) => item.ventas > 0);
  const sinVentas = origenesTodos.filter((item) => item.ventas === 0);
  if (conVentas.length >= MAX_ORIGENES_RESPUESTA) {
    return conVentas.slice(0, MAX_ORIGENES_RESPUESTA);
  }
  return [...conVentas, ...sinVentas.slice(0, MAX_ORIGENES_RESPUESTA - conVentas.length)];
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
  const ventasResumen = resumirVentas(ventas, leadsResumen.porOrigen);
  const origenesTodos = origenesDe(leadsResumen.porOrigen);
  const origenesTotal = origenesTodos.length;
  const origenes = recortarOrigenes(origenesTodos);
  const ventasEnTabla = origenes.reduce((suma, item) => suma + item.ventas, 0);
  return {
    leadsUnicos: leadsResumen.leadsUnicos,
    entradas: leadsResumen.entradas,
    ventas: ventasResumen.ventas,
    ingresosPorMoneda: ventasResumen.ingresosPorMoneda,
    origenes,
    origenesTotal,
    origenesOmitidos: Math.max(0, origenesTotal - origenes.length),
    ventasFueraDeTabla: Math.max(0, ventasResumen.ventas - ventasEnTabla),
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
  const flujoId = texto(input.flujoId);
  const ventas = (Array.isArray(input.ventas) ? input.ventas : []).filter((row) => {
    if (!flujoId) return true;
    return texto(row?.flujo_id) === flujoId;
  });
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
  MAX_ORIGENES_RESPUESTA,
  normalizarTelefono,
  normalizarConexion,
  canonicalMoneda,
  origenAdValido,
  computeVentasPorAnuncios,
  emptyBucket,
};
