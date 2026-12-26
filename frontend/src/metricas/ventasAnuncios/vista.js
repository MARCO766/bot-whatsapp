export const CACHE_TTL_MS = 15 * 60 * 1000;
export const PAGE_SIZE_TABLA = 20;
export const AVISO_ORIGEN =
  "Este panel cuenta solo leads de anuncios de Meta con ctwa_ad_id válido y las ventas atribuidas a esos anuncios.";

export const AVISO_FLUJO =
  "Las ventas atribuidas corresponden al flujo seleccionado. Los leads publicitarios corresponden a toda la conexión WhatsApp y al periodo, porque el registro de leads no guarda el flujo.";

export const AVISO_AGRUPACION =
  "Los anuncios se agrupan con la configuración actual de cada flujo. Esa agrupación no reconstruye el flujo histórico que recibió cada lead.";

export const AVISO_AGRUPACION_ERROR =
  "No se pudo cargar la agrupación por flujo. Se muestran los orígenes del periodo sin agrupar.";

export const INDICACION_COMPARTIDO = "Compartido con otros flujos";

export const GRUPO_SIN_FLUJO = "sin_flujo";
export const GRUPO_VARIOS_FLUJOS = "varios_flujos";

export const CACHE_SECTION = "ventasAnuncios";

export function cacheUsable(row, now = Date.now()) {
  return Boolean(
    row &&
      row.data != null &&
      row.error == null &&
      !row.stale &&
      cacheVigente(row.fetchedAt, now)
  );
}

export function cacheVigente(fetchedAt, now = Date.now(), ttl = CACHE_TTL_MS) {
  const at = Number(fetchedAt);
  if (!Number.isFinite(at) || at <= 0) return false;
  return now - at < ttl;
}

export function paginarOrigenes(origenes, page = 1, pageSize = PAGE_SIZE_TABLA) {
  const list = Array.isArray(origenes) ? origenes : [];
  const size = Math.max(1, Number(pageSize) || PAGE_SIZE_TABLA);
  const totalPages = Math.max(1, Math.ceil(list.length / size) || 1);
  const current = Math.min(Math.max(1, Number(page) || 1), totalPages);
  const start = (current - 1) * size;
  return {
    page: current,
    totalPages,
    rows: list.slice(start, start + size),
  };
}

export function gruposDeRespuesta(data) {
  const origenes = Array.isArray(data?.origenes) ? data.origenes : [];
  if (data?.agrupacionDisponible === false) {
    if (!origenes.length) return [];
    return [
      {
        id: "origenes",
        tipo: "origenes",
        flujoId: null,
        nombre: "Orígenes del periodo",
        anunciosConfigurados: origenes.length,
        origenes,
      },
    ];
  }
  if (Array.isArray(data?.grupos)) {
    return data.grupos.filter((grupo) => Array.isArray(grupo?.origenes) && grupo.origenes.length > 0);
  }
  if (!origenes.length) return [];
  return [
    {
      id: GRUPO_SIN_FLUJO,
      tipo: GRUPO_SIN_FLUJO,
      flujoId: null,
      nombre: "Sin flujo asignado",
      anunciosConfigurados: origenes.length,
      origenes,
    },
  ];
}

function esGrupoValido(grupo) {
  if (!grupo || typeof grupo !== "object") return false;
  if (typeof grupo.id !== "string" || !grupo.id.trim()) return false;
  if (typeof grupo.nombre !== "string" || !grupo.nombre.trim()) return false;
  if (!Number.isFinite(Number(grupo.anunciosConfigurados))) return false;
  if (!Array.isArray(grupo.origenes)) return false;
  return grupo.origenes.every(
    (origen) =>
      origen &&
      typeof origen.origenId === "string" &&
      origen.origenId.trim() &&
      Number.isFinite(Number(origen.leadsUnicos)) &&
      Number.isFinite(Number(origen.entradas)) &&
      origen.ventas != null &&
      Number.isFinite(Number(origen.ventas))
  );
}

function esMonto(item) {
  return (
    item &&
    typeof item === "object" &&
    typeof item.moneda === "string" &&
    item.moneda.trim() !== "" &&
    Number.isFinite(Number(item.monto))
  );
}

export function validarRespuestaVentasAnuncios(data) {
  if (!data || data.ok !== true) {
    throw new Error("La respuesta de ventas por anuncios no es válida");
  }
  if (!Number.isFinite(Number(data.kpis?.leadsUnicos)) || !Number.isFinite(Number(data.kpis?.ventas))) {
    throw new Error("La respuesta de ventas por anuncios no es válida");
  }
  if (!Array.isArray(data.kpis?.ingresosPorMoneda) || !data.kpis.ingresosPorMoneda.every(esMonto)) {
    throw new Error("La respuesta de ventas por anuncios no es válida");
  }
  if (!Array.isArray(data.origenes)) {
    throw new Error("La respuesta de ventas por anuncios no es válida");
  }
  for (const origen of data.origenes) {
    if (!origen || typeof origen.origenId !== "string" || !origen.origenId.trim()) {
      throw new Error("La respuesta de ventas por anuncios no es válida");
    }
    if (!Number.isFinite(Number(origen.leadsUnicos)) || !Number.isFinite(Number(origen.entradas))) {
      throw new Error("La respuesta de ventas por anuncios no es válida");
    }
    if (origen.ventas == null || !Number.isFinite(Number(origen.ventas))) {
      throw new Error("La respuesta de ventas por anuncios no es válida");
    }
  }
  if (data.sinLinea != null) {
    if (
      !Number.isFinite(Number(data.sinLinea.leadsUnicos)) ||
      !Number.isFinite(Number(data.sinLinea.ventas)) ||
      !Array.isArray(data.sinLinea.ingresosPorMoneda)
    ) {
      throw new Error("La respuesta de ventas por anuncios no es válida");
    }
  }
  if (data.grupos != null) {
    if (!Array.isArray(data.grupos) || !data.grupos.every(esGrupoValido)) {
      throw new Error("La respuesta de ventas por anuncios no es válida");
    }
  }
  return data;
}
