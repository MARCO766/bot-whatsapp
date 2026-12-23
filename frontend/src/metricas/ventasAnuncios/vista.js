export const CACHE_TTL_MS = 15 * 60 * 1000;
export const PAGE_SIZE_TABLA = 20;
export const ATRIBUCION_PENDIENTE = "Pendiente de atribución";
export const AVISO_ORIGEN =
  "MacBot no conserva actualmente si el origen es un anuncio o una publicación.";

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
    if (origen.ventas != null) {
      throw new Error("La respuesta incluye ventas atribuidas antes de tiempo");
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
  return data;
}
