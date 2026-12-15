const LINEAS_VACIAS = [];
let lineasWhatsapp = LINEAS_VACIAS;
const oyentes = new Set();

export function publicarLineasWhatsapp(lineas) {
  const next = Array.isArray(lineas) && lineas.length > 0 ? lineas : LINEAS_VACIAS;
  if (next === lineasWhatsapp) return;
  lineasWhatsapp = next;
  oyentes.forEach((oyente) => oyente());
}

export function suscribirLineasWhatsapp(oyente) {
  oyentes.add(oyente);
  return () => oyentes.delete(oyente);
}

export function leerLineasWhatsapp() {
  return lineasWhatsapp;
}

function idConexion(conexion) {
  return String(conexion?.id ?? "");
}

function idProteccion(linea) {
  return String(linea?.conexionWhatsappId ?? "");
}

export function emparejarLineasWhatsapp(conexiones, proteccionLineas) {
  const listaConexiones = Array.isArray(conexiones) ? conexiones : [];
  const listaProteccion = Array.isArray(proteccionLineas) ? proteccionLineas : [];
  const proteccionPorId = new Map();

  for (const linea of listaProteccion) {
    const id = idProteccion(linea);
    if (!id || proteccionPorId.has(id)) continue;
    proteccionPorId.set(id, linea);
  }

  const usadas = new Set();
  const filas = [];

  for (const conexion of listaConexiones) {
    const id = idConexion(conexion);
    const proteccion = id && proteccionPorId.has(id) ? proteccionPorId.get(id) : null;
    if (proteccion) usadas.add(id);
    filas.push({
      key: id || `conexion-${filas.length}`,
      conexion,
      proteccion,
    });
  }

  for (const linea of listaProteccion) {
    const id = idProteccion(linea);
    if (id && usadas.has(id)) continue;
    if (id) usadas.add(id);
    filas.push({
      key: id || `proteccion-${filas.length}`,
      conexion: null,
      proteccion: linea,
    });
  }

  return filas;
}
