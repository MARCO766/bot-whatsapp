import { resolveApiUrl } from "../../flujos/apiBase";
import { CONEXION_TODAS } from "../../utils/conexionesInbox";
import { validarRespuestaVentasAnuncios } from "./vista.js";

export class VentasAnunciosApiError extends Error {
  constructor(message, code, status = 0) {
    super(message);
    this.name = "VentasAnunciosApiError";
    this.code = code;
    this.status = status;
  }
}

function buildQuery(params = {}) {
  const q = new URLSearchParams();
  Object.entries(params).forEach(([key, value]) => {
    if (value !== null && value !== undefined && value !== "" && value !== CONEXION_TODAS) {
      q.set(key, value);
    }
  });
  const text = q.toString();
  return text ? `?${text}` : "";
}

export async function fetchVentasPorAnuncios(params = {}) {
  const url = resolveApiUrl(`/api/metricas/ventas-anuncios${buildQuery(params)}`);
  let res;
  try {
    res = await fetch(url, {
      credentials: "include",
      headers: { "Content-Type": "application/json" },
    });
  } catch {
    throw new VentasAnunciosApiError(
      "No se pudo conectar al servidor. Revisa que el backend esté en línea.",
      "NETWORK"
    );
  }

  if (res.status === 401) {
    throw new VentasAnunciosApiError(
      "Sesión no válida. Inicia sesión en el panel MacBot.",
      "NO_AUTH",
      401
    );
  }

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new VentasAnunciosApiError(
      data.error || `Error del servidor (${res.status})`,
      "SERVER",
      res.status
    );
  }
  return validarRespuestaVentasAnuncios(data);
}
