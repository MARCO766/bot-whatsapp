/**
 * Borrador de una compra manual.
 * La clave guardada incluye número, valor y moneda: no es solo el cliente.
 * El id se crea una vez y se reutiliza en reintentos, doble clic y otras pestañas.
 * Una compra ya confirmada borra el id para que la siguiente, aunque sea del
 * mismo monto, sea otra operación.
 */

export const SIN_LINEA = "__sin__";
export const CODIGO_CONEXION_REQUERIDA = "CONEXION_COMPRA_REQUERIDA";

const STORAGE_KEY = "macbot.compraManual.operacion.v1";
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function esOperacionId(valor) {
  return UUID_RE.test(String(valor || "").trim());
}

export function crearIdOperacion() {
  const cryptoApi = globalThis.crypto;
  if (typeof cryptoApi?.randomUUID === "function") return cryptoApi.randomUUID();
  const bytes = new Uint8Array(16);
  if (typeof cryptoApi?.getRandomValues === "function") {
    cryptoApi.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function claveBorradorCompra(numero, valor, moneda = "USD") {
  const digits = String(numero || "").replace(/\D/g, "");
  const amount = Number.parseFloat(valor);
  const normal = Number.isFinite(amount) ? (Math.round(amount * 100) / 100).toFixed(2) : "0.00";
  const money = String(moneda || "USD").trim().toUpperCase() || "USD";
  return `${digits}|${normal}|${money}`;
}

function leerMapa(storage) {
  try {
    const raw = storage?.getItem?.(STORAGE_KEY);
    if (!raw) return {};
    const data = JSON.parse(raw);
    return data && typeof data === "object" && !Array.isArray(data) ? data : {};
  } catch {
    return {};
  }
}

function guardarMapa(storage, mapa) {
  try {
    storage?.setItem?.(STORAGE_KEY, JSON.stringify(mapa));
    return true;
  } catch {
    return false;
  }
}

export function asegurarOperacionId(estado, { numero, storage, crearId, moneda = "USD" } = {}) {
  const actual = estado && typeof estado === "object" ? estado : {};
  const clave = claveBorradorCompra(numero, actual.valor, moneda);
  const mapa = leerMapa(storage);
  const guardada = mapa[clave]?.id;
  if (guardada && esOperacionId(guardada)) {
    if (actual.operacionId === guardada) return actual;
    return { ...actual, operacionId: guardada };
  }
  if (actual.operacionId && esOperacionId(actual.operacionId)) {
    mapa[clave] = { id: actual.operacionId };
    guardarMapa(storage, mapa);
    return actual;
  }
  const id = (crearId || crearIdOperacion)();
  mapa[clave] = { id };
  guardarMapa(storage, mapa);
  return { ...actual, operacionId: id };
}

export function confirmarExitoCompra(estado, { numero, storage, moneda = "USD" } = {}) {
  const actual = estado && typeof estado === "object" ? estado : {};
  const clave = claveBorradorCompra(numero, actual.valor, moneda);
  const mapa = leerMapa(storage);
  if (mapa[clave]) {
    delete mapa[clave];
    guardarMapa(storage, mapa);
  }
  return {
    ...actual,
    operacionId: null,
    conexiones409: null,
    mensaje409: "",
    conexionSel: "",
  };
}

export function aplicarErrorCompra(estado, error) {
  const actual = estado && typeof estado === "object" ? estado : {};
  if (error?.status === 409 && error?.code === CODIGO_CONEXION_REQUERIDA) {
    return {
      ...actual,
      conexiones409: Array.isArray(error.conexiones) ? error.conexiones : [],
      mensaje409: String(error.message || ""),
    };
  }
  return actual;
}

export function cuerpoCompra({
  valor,
  operacionId,
  conexionSel = "",
  forzarEleccion = false,
  lineaUnicaId = "",
} = {}) {
  const body = {
    valor: Number.parseFloat(valor) || 0,
  };
  if (operacionId) body.operacion_id = operacionId;
  if (conexionSel === SIN_LINEA) {
    body.sin_conexion = true;
    return body;
  }
  if (conexionSel) {
    body.conexion_whatsapp_id = conexionSel;
    return body;
  }
  if (!forzarEleccion && lineaUnicaId) {
    body.conexion_whatsapp_id = lineaUnicaId;
  }
  return body;
}

export function selectorCompraVisible(modoConexion, conexiones409) {
  if (Array.isArray(conexiones409)) return true;
  return modoConexion === "varias";
}

export function avisoRegistroSinLinea(conexionSel, selectorVisible) {
  return Boolean(selectorVisible) && (conexionSel === SIN_LINEA || conexionSel === "");
}
