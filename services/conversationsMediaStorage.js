/**
 * Multimedia nueva de conversaciones.
 * Solo escribe en el bucket conversations-media.
 * No lee ni reintenta en archivos, flujos-media, seguimiento-v2-media ni rm24h-media.
 */
const axios = require("axios");
const { randomUUID } = require("crypto");

const BUCKET = "conversations-media";
const LIMITE_BUCKET_BYTES = 16 * 1024 * 1024;

const TIPOS = new Set(["images", "videos", "audios", "documents", "stickers"]);
const DIRECCIONES = new Set(["entrante", "saliente"]);
const SEGMENTO = /^[A-Za-z0-9_-]{1,80}$/;
const NUMERO = /^\d{8,20}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const MIME_EXT = {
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
  "audio/opus": "ogg",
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
  "application/vnd.ms-powerpoint": "ppt",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
  "text/plain": "txt",
  "text/csv": "csv",
};

const MIME_POR_TIPO = {
  images: [
    "image/jpeg",
    "image/jpg",
    "image/pjpeg",
    "image/png",
    "image/webp",
    "image/gif",
    "image/bmp",
    "image/heic",
    "image/heif",
  ],
  videos: ["video/mp4", "video/mpeg4", "video/quicktime", "video/webm", "video/3gpp"],
  audios: [
    "audio/mpeg",
    "audio/mp3",
    "audio/ogg",
    "audio/opus",
    "audio/webm",
    "audio/mp4",
    "audio/x-m4a",
    "audio/aac",
    "audio/wav",
    "audio/x-wav",
  ],
  documents: [
    "application/pdf",
    "application/msword",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "application/vnd.ms-excel",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "application/vnd.ms-powerpoint",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    "text/plain",
    "text/csv",
  ],
  stickers: ["image/webp"],
};

function errorMedia(message, status, codigo) {
  const err = new Error(message);
  err.status = status;
  err.codigo = codigo;
  err.publico = true;
  return err;
}

function normalizarMime(mimetype) {
  return String(mimetype || "")
    .toLowerCase()
    .split(";")[0]
    .trim();
}

function segmentoIdentidad(valor, codigo) {
  const texto = String(valor == null ? "" : valor).trim();
  if (!SEGMENTO.test(texto) || texto.includes("..")) {
    throw errorMedia("Identificador no válido para almacenar el archivo", 400, codigo);
  }
  return texto;
}

function segmentoNumero(valor) {
  const texto = String(valor == null ? "" : valor).trim();
  if (!NUMERO.test(texto)) {
    throw errorMedia("Número de cliente no válido para almacenar el archivo", 400, "NUMERO_INVALIDO");
  }
  return texto;
}

function limiteEfectivo(maxBytes) {
  if (maxBytes == null || maxBytes === "") return LIMITE_BUCKET_BYTES;
  const n = Number(maxBytes);
  if (!Number.isFinite(n) || n <= 0) {
    throw errorMedia("Límite de tamaño no válido", 400, "LIMITE_INVALIDO");
  }
  return Math.min(Math.floor(n), LIMITE_BUCKET_BYTES);
}

function extensionPorMime(tipo, mimetype) {
  const tipoNorm = String(tipo || "");
  if (!TIPOS.has(tipoNorm)) {
    throw errorMedia("Tipo de archivo no permitido", 400, "TIPO_INVALIDO");
  }
  const mime = normalizarMime(mimetype);
  if (!MIME_POR_TIPO[tipoNorm].includes(mime) || !MIME_EXT[mime]) {
    throw errorMedia("El formato no corresponde al tipo de archivo", 400, "MIME_INCOMPATIBLE");
  }
  return { mime, extension: MIME_EXT[mime] };
}

function construirRutaConversacionMedia(pedido = {}, deps = {}) {
  const usuario = segmentoIdentidad(pedido.usuarioId, "USUARIO_INVALIDO");
  const conexion = segmentoIdentidad(pedido.conexionWhatsappId, "CONEXION_INVALIDA");
  const numero = segmentoNumero(pedido.clienteNumero);
  const tipo = String(pedido.tipo || "");
  const direccion = String(pedido.direccion || "");
  if (!TIPOS.has(tipo)) {
    throw errorMedia("Tipo de archivo no permitido", 400, "TIPO_INVALIDO");
  }
  if (!DIRECCIONES.has(direccion)) {
    throw errorMedia("Dirección no permitida", 400, "DIRECCION_INVALIDA");
  }
  const { mime, extension } = extensionPorMime(tipo, pedido.mimetype);
  const crearUuid = deps.crearUuid || randomUUID;
  const uuid = String(crearUuid() || "");
  if (!UUID.test(uuid)) {
    throw errorMedia("No se pudo nombrar el archivo", 500, "UUID_INVALIDO");
  }
  const archivo = `${uuid}.${extension}`;
  const ruta = `${usuario}/${conexion}/${numero}/${tipo}/${direccion}/${archivo}`;
  return {
    ruta,
    archivo,
    tipo,
    direccion,
    mimetype: mime,
    extension,
    usuarioId: usuario,
    conexionWhatsappId: conexion,
    clienteNumero: numero,
  };
}

function codificarRuta(ruta) {
  return String(ruta || "")
    .split("/")
    .map((parte) => encodeURIComponent(parte))
    .join("/");
}

function urlPublicaConversacionMedia(ruta, supabaseUrl) {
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
  return status === 404 || detalle.includes("bucket not found") || detalle.includes("bucket_not_found");
}

async function subirMediaConversacion(pedido = {}, deps = {}) {
  const supabaseUrl = deps.supabaseUrl || process.env.SUPABASE_URL;
  const supabaseKey = deps.supabaseKey || process.env.SUPABASE_SECRET_KEY;
  if (!supabaseUrl || !supabaseKey) {
    throw errorMedia("Supabase no configurado en el servidor", 500, "SUPABASE_NO_CONFIGURADO");
  }
  if (!pedido.buffer || !Buffer.isBuffer(pedido.buffer) || pedido.buffer.length === 0) {
    throw errorMedia("No se recibió archivo", 400, "ARCHIVO_VACIO");
  }
  const tope = limiteEfectivo(pedido.maxBytes);
  if (pedido.buffer.length > tope) {
    throw errorMedia("El archivo supera el máximo permitido", 400, "ARCHIVO_DEMASIADO_GRANDE");
  }

  const destino = construirRutaConversacionMedia(pedido, deps);
  const cliente = deps.cliente || axios;

  try {
    await cliente.post(
      `${String(supabaseUrl).replace(/\/+$/, "")}/storage/v1/object/${BUCKET}/${codificarRuta(destino.ruta)}`,
      pedido.buffer,
      {
        headers: {
          apikey: supabaseKey,
          Authorization: `Bearer ${supabaseKey}`,
          "Content-Type": destino.mimetype,
          "x-upsert": "false",
        },
      }
    );
  } catch (uploadErr) {
    if (esBucketAusente(uploadErr)) {
      throw errorMedia(
        "Bucket conversations-media no encontrado",
        503,
        "BUCKET_AUSENTE"
      );
    }
    const status = Number(uploadErr?.response?.status || uploadErr?.status);
    if (deps.reutilizarSiExiste === true && status === 409) {
      return {
        ok: true,
        ruta: destino.ruta,
        url: urlPublicaConversacionMedia(destino.ruta, supabaseUrl),
        tipo: destino.tipo,
        mimetype: destino.mimetype,
        direccion: destino.direccion,
        bucket: BUCKET,
        reutilizado: true,
      };
    }
    const err = errorMedia(
      "Error subiendo archivo de la conversación",
      Number.isInteger(status) && status > 0 ? status : 500,
      "UPLOAD_FALLO"
    );
    err.publico = false;
    err.detalle = mensajeErrorSupabase(uploadErr);
    throw err;
  }

  return {
    ok: true,
    ruta: destino.ruta,
    url: urlPublicaConversacionMedia(destino.ruta, supabaseUrl),
    tipo: destino.tipo,
    mimetype: destino.mimetype,
    direccion: destino.direccion,
    bucket: BUCKET,
  };
}

module.exports = {
  BUCKET_CONVERSATIONS_MEDIA: BUCKET,
  LIMITE_BUCKET_BYTES,
  TIPOS_CONVERSATION_MEDIA: TIPOS,
  extensionPorMime,
  construirRutaConversacionMedia,
  urlPublicaConversacionMedia,
  subirMediaConversacion,
};
