import { resolveApiUrl } from "../flujos/apiBase";

const JSON_HEADERS = { "Content-Type": "application/json" };

export class ProteccionApiError extends Error {
  constructor(message, status = 0) {
    super(message);
    this.name = "ProteccionApiError";
    this.status = status;
  }
}

export async function fetchProteccionWhatsapp() {
  const url = resolveApiUrl("/api/proteccion-whatsapp");
  let res;
  try {
    res = await fetch(url, { credentials: "include", headers: JSON_HEADERS });
  } catch {
    throw new ProteccionApiError("No se pudo conectar al servidor.");
  }

  const data = await res.json().catch(() => ({}));
  if (res.status === 401) {
    throw new ProteccionApiError("Sesión no válida. Inicia sesión en MacBot.", 401);
  }
  if (!res.ok || data.ok === false) {
    throw new ProteccionApiError(
      data.error || "No se pudo cargar Protección WhatsApp.",
      res.status
    );
  }
  return data;
}
