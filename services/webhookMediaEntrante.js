/**
 * Ruta de los archivos entrantes de WhatsApp dentro del bucket archivos.
 * Solo usa el id de la conexión que recibió el mensaje. No inventa otro.
 */

function segmentoRutaAlmacen(valor) {
  if (typeof valor !== "string" && typeof valor !== "number") return null;
  const texto = String(valor);
  if (!texto || texto !== texto.trim()) return null;
  if (texto === "." || texto === ".." || texto.includes("..")) return null;
  if (/[\s\\/\0?#%&<>]/.test(texto)) return null;
  return texto;
}

function idConexionAlmacenEntrante(conexion) {
  if (!conexion || typeof conexion !== "object") return null;
  return segmentoRutaAlmacen(conexion.id);
}

function motivoSinRutaMediaEntrante(usuarioId, conexionId, nombreArchivo) {
  if (!segmentoRutaAlmacen(conexionId)) return "conexion_whatsapp_id_ausente";
  if (!segmentoRutaAlmacen(usuarioId)) return "usuario_id_ausente";
  if (!segmentoRutaAlmacen(nombreArchivo)) return "nombre_archivo_invalido";
  return null;
}

function rutaMediaEntrante(usuarioId, conexionId, nombreArchivo) {
  const usuario = segmentoRutaAlmacen(usuarioId);
  const conexion = segmentoRutaAlmacen(conexionId);
  const nombre = segmentoRutaAlmacen(nombreArchivo);
  if (!usuario || !conexion || !nombre) return null;
  return `whatsapp/${usuario}/${conexion}/${nombre}`;
}

module.exports = {
  idConexionAlmacenEntrante,
  motivoSinRutaMediaEntrante,
  rutaMediaEntrante,
};
