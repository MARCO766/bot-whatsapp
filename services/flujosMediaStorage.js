/**
 * Multimedia nueva del Flow Builder.
 * Solo escribe en el bucket flujos-media. No lee, mueve ni borra objetos
 * de archivos, seguimiento-v2-media ni rm24h-media.
 */
const axios = require("axios");

const BUCKET = "flujos-media";

const CARPETAS = {
  imagen: "imagenes",
  video: "videos",
  audio: "audios",
  documento: "documentos",
};

const EXT_BLOQUEADAS = new Set([
  "exe",
  "bat",
  "cmd",
  "com",
  "scr",
  "js",
  "mjs",
  "sh",
  "ps1",
  "dll",
  "msi",
]);

const EXT_IMAGEN = new Set(["jpg", "jpeg", "png", "webp", "gif", "bmp", "heic", "heif"]);
const EXT_VIDEO = new Set(["mp4", "mov", "webm", "3gp", "mkv"]);
const EXT_AUDIO = new Set(["mp3", "ogg", "m4a", "aac", "wav", "webm"]);
const EXT_DOCUMENTO = new Set([
  "pdf",
  "doc",
  "docx",
  "xls",
  "xlsx",
  "ppt",
  "pptx",
  "txt",
  "csv",
  "zip",
  "bin",
]);

const EXT_POR_MIME = {
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/pjpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/bmp": "bmp",
  "image/heic": "heic",
  "image/heif": "heif",
  "video/mp4": "mp4",
  "video/mpeg4": "mp4",
  "video/quicktime": "mov",
  "video/webm": "webm",
  "video/3gpp": "3gp",
  "audio/mpeg": "mp3",
  "audio/mp3": "mp3",
  "audio/ogg": "ogg",
  "audio/webm": "webm",
  "audio/mp4": "m4a",
  "audio/x-m4a": "m4a",
  "audio/aac": "aac",
  "audio/wav": "wav",
  "audio/x-wav": "wav",
  "application/pdf": "pdf",
  "application/msword": "doc",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/vnd.ms-excel": "xls",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "text/plain": "txt",
  "text/csv": "csv",
};

const UUID_USUARIO =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function errorFlujo(message, status, codigo) {
  const err = new Error(message);
  err.status = status;
  err.publico = true;
  err.codigo = codigo;
  return err;
}

function clasificarTipoPorMime(mimetype) {
  const mime = String(mimetype || "").toLowerCase().trim();
  if (mime.startsWith("image/")) return "imagen";
  if (mime.startsWith("video/")) return "video";
  if (mime.startsWith("audio/")) return "audio";
  return "documento";
}

function carpetaDeTipo(tipo) {
  return CARPETAS[tipo] || null;
}

function familiaExtension(ext) {
  if (EXT_IMAGEN.has(ext)) return "imagen";
  if (EXT_VIDEO.has(ext)) return "video";
  if (EXT_AUDIO.has(ext)) return "audio";
  if (EXT_DOCUMENTO.has(ext)) return "documento";
  return null;
}

function sanitizarExtension(extension) {
  const limpia = String(extension || "")
    .toLowerCase()
    .replace(/^\.+/, "")
    .replace(/[^a-z0-9]/g, "");
  if (!limpia || limpia.length > 8 || EXT_BLOQUEADAS.has(limpia)) return "";
  return limpia;
}

function extensionParaGuardar(mimetype, extensionPreferida) {
  const tipo = clasificarTipoPorMime(mimetype);
  const preferida = sanitizarExtension(extensionPreferida);
  const familia = preferida ? familiaExtension(preferida) : null;
  if (preferida && (familia === tipo || (familia == null && tipo === "documento"))) {
    return preferida;
  }
  const mime = String(mimetype || "").toLowerCase().trim();
  if (EXT_POR_MIME[mime]) return EXT_POR_MIME[mime];
  if (tipo === "imagen") return "jpg";
  if (tipo === "video") return "mp4";
  if (tipo === "audio") return "mp3";
  return "bin";
}

function validarUsuarioId(usuarioId) {
  const id = String(usuarioId || "").trim();
  if (!UUID_USUARIO.test(id)) {
    throw errorFlujo("Usuario no válido para almacenar el archivo", 401, "USUARIO_INVALIDO");
  }
  return id;
}

function construirRutaFlujoMedia({ mimetype, extension, usuarioId, nombreArchivo }) {
  const usuario = validarUsuarioId(usuarioId);
  const tipo = clasificarTipoPorMime(mimetype);
  const carpeta = carpetaDeTipo(tipo);
  const ext = extensionParaGuardar(mimetype, extension);
  const base = String(nombreArchivo || "")
    .replace(/[^a-zA-Z0-9_-]/g, "")
    .slice(0, 80);
  const archivo = `${base || `${Date.now()}-${Math.random().toString(36).slice(2)}`}.${ext}`;
  if (archivo.includes("/") || archivo.includes("\\") || archivo.includes("..")) {
    throw errorFlujo("Nombre de archivo no válido", 400, "NOMBRE_INVALIDO");
  }
  return {
    tipo,
    carpeta,
    usuarioId: usuario,
    archivo,
    ruta: `${carpeta}/${usuario}/${archivo}`,
  };
}

function codificarRuta(ruta) {
  return String(ruta || "")
    .split("/")
    .map((parte) => encodeURIComponent(parte))
    .join("/");
}

function urlPublicaFlujoMedia(ruta, supabaseUrl) {
  const base = String(supabaseUrl || "").replace(/\/+$/, "");
  return `${base}/storage/v1/object/public/${BUCKET}/${codificarRuta(ruta)}`;
}

function mensajeErrorSupabase(err) {
  const body = err?.response?.data;
  if (typeof body === "string" && body.trim()) return body;
  if (body && typeof body === "object") {
    return body.message || body.error || body.statusCode || JSON.stringify(body);
  }
  return err?.message || "Error subiendo a Storage";
}

function esBucketAusente(err) {
  const status = err?.response?.status;
  const detalle = mensajeErrorSupabase(err).toLowerCase();
  return (
    status === 404 ||
    detalle.includes("bucket not found") ||
    detalle.includes("bucket_not_found")
  );
}

async function subirMediaFlujo({ buffer, mimetype, extension, usuarioId, nombreArchivo }, deps = {}) {
  const supabaseUrl = deps.supabaseUrl || process.env.SUPABASE_URL;
  const supabaseKey = deps.supabaseKey || process.env.SUPABASE_SECRET_KEY;
  if (!supabaseUrl || !supabaseKey) {
    throw errorFlujo("Supabase no configurado en el servidor", 500, "SUPABASE_NO_CONFIGURADO");
  }
  if (!buffer || !Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw errorFlujo("No se recibió archivo", 400, "ARCHIVO_VACIO");
  }

  const destino = construirRutaFlujoMedia({
    mimetype,
    extension,
    usuarioId,
    nombreArchivo:
      nombreArchivo ||
      `${Date.now()}-${Math.random().toString(36).substring(2)}`,
  });
  const mime = String(mimetype || "application/octet-stream").toLowerCase().trim();
  const cliente = deps.cliente || axios;

  try {
    await cliente.post(
      `${String(supabaseUrl).replace(/\/+$/, "")}/storage/v1/object/${BUCKET}/${codificarRuta(destino.ruta)}`,
      buffer,
      {
        headers: {
          apikey: supabaseKey,
          Authorization: `Bearer ${supabaseKey}`,
          "Content-Type": mime || "application/octet-stream",
          "x-upsert": "false",
        },
      }
    );
  } catch (uploadErr) {
    if (esBucketAusente(uploadErr)) {
      throw errorFlujo(
        "Bucket flujos-media no encontrado. Créalo como público en Supabase Storage antes de subir archivos de flujos nuevos.",
        503,
        "BUCKET_AUSENTE"
      );
    }
    const err = errorFlujo("Error subiendo archivo del flujo", uploadErr.response?.status || 500, "UPLOAD_FALLO");
    err.publico = false;
    err.detalle = mensajeErrorSupabase(uploadErr);
    throw err;
  }

  return {
    ok: true,
    url: urlPublicaFlujoMedia(destino.ruta, supabaseUrl),
    path: destino.ruta,
    bucket: BUCKET,
    carpeta: destino.carpeta,
    tipo: destino.tipo,
    mimetype: mime || "application/octet-stream",
  };
}

module.exports = {
  BUCKET_FLUJOS_MEDIA: BUCKET,
  CARPETAS_FLUJOS_MEDIA: CARPETAS,
  clasificarTipoPorMime,
  carpetaDeTipo,
  extensionParaGuardar,
  validarUsuarioId,
  construirRutaFlujoMedia,
  urlPublicaFlujoMedia,
  subirMediaFlujo,
};
