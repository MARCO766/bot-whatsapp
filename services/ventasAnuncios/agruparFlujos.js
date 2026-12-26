/**
 * Agrupa orígenes del informe según la configuración actual de anuncios por flujo.
 * No recalcula leads, entradas ni ventas. Cada origen entra en un solo grupo,
 * salvo el filtro de un flujo, donde un anuncio compartido se muestra en ese flujo.
 */

const GRUPO_SIN_FLUJO = "sin_flujo";
const GRUPO_VARIOS_FLUJOS = "varios_flujos";
const NOMBRE_SIN_FLUJO = "Sin flujo asignado";
const NOMBRE_VARIOS_FLUJOS = "Asignado a varios flujos";
const INDICACION_COMPARTIDO = "Compartido con otros flujos";

function texto(raw) {
  return String(raw ?? "").trim();
}

function normalizeAdId(raw) {
  const trimmed = texto(raw);
  if (!trimmed) return null;
  if (!/^\d+$/.test(trimmed)) return null;
  return trimmed;
}

function sanitizeAdIdsList(rawList) {
  if (!Array.isArray(rawList)) return [];
  const seen = new Set();
  const out = [];
  for (const item of rawList) {
    const id = normalizeAdId(item);
    if (!id) continue;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

function metaAdsDeFlujo(row) {
  if (!row || typeof row !== "object") return null;
  if (row.meta_ads && typeof row.meta_ads === "object") return row.meta_ads;
  const data = row.data && typeof row.data === "object" ? row.data : null;
  const meta = data?.macbot_meta && typeof data.macbot_meta === "object" ? data.macbot_meta : null;
  return meta?.meta_ads && typeof meta.meta_ads === "object" ? meta.meta_ads : null;
}

function normalizarFlujoConfig(row) {
  const id = texto(row?.id);
  if (!id) return null;
  const adIds = sanitizeAdIdsList(metaAdsDeFlujo(row)?.ad_ids);
  return {
    id,
    nombre: texto(row?.nombre) || `Flujo ${id}`,
    conexionWhatsappId: texto(row?.conexion_whatsapp_id) || null,
    adIds,
  };
}

function claveAnuncio(origenId) {
  const trimmed = texto(origenId);
  if (!trimmed) return "";
  return normalizeAdId(trimmed) || trimmed;
}

function indicePorAnuncio(flujos) {
  const indice = new Map();
  for (const flujo of flujos) {
    for (const adId of flujo.adIds) {
      const actual = indice.get(adId) || [];
      actual.push(flujo);
      indice.set(adId, actual);
    }
  }
  return indice;
}

function origenAgrupado(origen, compartido) {
  if (!compartido) return origen;
  return {
    ...origen,
    compartidoConOtrosFlujos: true,
  };
}

function grupoFlujo(flujo, origenes) {
  return {
    id: flujo.id,
    tipo: "flujo",
    flujoId: flujo.id,
    nombre: flujo.nombre,
    anunciosConfigurados: flujo.adIds.length,
    origenes,
  };
}

function grupoResidual(tipo, origenes) {
  return {
    id: tipo,
    tipo,
    flujoId: null,
    nombre: tipo === GRUPO_VARIOS_FLUJOS ? NOMBRE_VARIOS_FLUJOS : NOMBRE_SIN_FLUJO,
    anunciosConfigurados: origenes.length,
    origenes,
  };
}

function gruposConActividad(grupos) {
  return grupos.filter((grupo) => Array.isArray(grupo.origenes) && grupo.origenes.length > 0);
}

function agruparOrigenesPorFlujo({ origenes = [], flujos = [], flujoId = null } = {}) {
  const listaOrigenes = Array.isArray(origenes) ? origenes : [];
  const configs = (Array.isArray(flujos) ? flujos : [])
    .map(normalizarFlujoConfig)
    .filter(Boolean);
  const indice = indicePorAnuncio(configs);
  const porFlujo = new Map(configs.map((flujo) => [flujo.id, []]));
  const varios = [];
  const sinFlujo = [];
  const vistos = new Set();

  for (const origen of listaOrigenes) {
    const origenId = texto(origen?.origenId);
    if (!origenId || vistos.has(origenId)) continue;
    vistos.add(origenId);
    const duenos = indice.get(claveAnuncio(origenId)) || [];
    if (duenos.length === 1) {
      porFlujo.get(duenos[0].id).push(origen);
    } else if (duenos.length > 1) {
      varios.push(origen);
    } else {
      sinFlujo.push(origen);
    }
  }

  const filtro = texto(flujoId);
  if (filtro) {
    const flujo = configs.find((item) => item.id === filtro);
    if (!flujo) return [];
    const origenesFiltro = [];
    const vistosFiltro = new Set();
    for (const origen of listaOrigenes) {
      const origenId = texto(origen?.origenId);
      if (!origenId || vistosFiltro.has(origenId)) continue;
      vistosFiltro.add(origenId);
      const duenos = indice.get(claveAnuncio(origenId)) || [];
      if (!duenos.some((item) => item.id === flujo.id)) continue;
      origenesFiltro.push(origenAgrupado(origen, duenos.length > 1));
    }
    return gruposConActividad([grupoFlujo(flujo, origenesFiltro)]);
  }

  const grupos = configs
    .sort((a, b) => a.nombre.localeCompare(b.nombre, "es") || a.id.localeCompare(b.id))
    .map((flujo) => grupoFlujo(flujo, porFlujo.get(flujo.id) || []));

  if (varios.length) grupos.push(grupoResidual(GRUPO_VARIOS_FLUJOS, varios));
  if (sinFlujo.length) grupos.push(grupoResidual(GRUPO_SIN_FLUJO, sinFlujo));
  return gruposConActividad(grupos);
}

module.exports = {
  GRUPO_SIN_FLUJO,
  GRUPO_VARIOS_FLUJOS,
  NOMBRE_SIN_FLUJO,
  NOMBRE_VARIOS_FLUJOS,
  INDICACION_COMPARTIDO,
  sanitizeAdIdsList,
  normalizarFlujoConfig,
  agruparOrigenesPorFlujo,
};
