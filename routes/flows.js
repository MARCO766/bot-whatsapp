const express = require("express");
const router = express.Router();

const axios = require("axios");
const {
  crearUploadMemoria,
  crearUploadPorTipo,
  recibirArchivo,
  limiteSubidaPanel,
  limiteSubidaInbox,
  limiteSubidaRm24h,
} = require("../middlewares/uploadMemoriaLimitada");
const {
  LIMITE_IMAGEN_BYTES,
  LIMITE_VIDEO_BYTES,
  LIMITE_INBOX_BYTES,
  LIMITE_AUDIO_SALIDA_BYTES,
} = require("../services/mediaRamLimits");
const { convertirAudioInbox } = require("../services/audioInboxConvert");

const uploadSubirArchivo = crearUploadPorTipo(limiteSubidaPanel, LIMITE_VIDEO_BYTES);
const uploadRm24h = crearUploadPorTipo(limiteSubidaRm24h, LIMITE_VIDEO_BYTES);
const uploadImagenNodo = crearUploadMemoria(LIMITE_IMAGEN_BYTES);
const uploadInbox = crearUploadPorTipo(limiteSubidaInbox, LIMITE_INBOX_BYTES);

const { protegerPanel } = require("../middlewares/auth");
const {
  verificarLimiteNuevoFlujo,
  verificarLimiteNuevoFlujoSiempre,
  verificarLimiteNuevaConexionWhatsappSiempre,
} = require("../middlewares/planLimits");
const {
  enviarTextoWhatsApp,
  enviarMediaWhatsApp,
  enlaceImagenInboxListo,
} = require("../services/whatsappService");
const {
  esArchivoImagen,
  prepararImagenParaWhatsApp,
} = require("../services/imageWhatsAppService");
const { optimizarImagenFlujoStorage } = require("../services/flowImageStorageService");
const { subirArchivoRm24hMedia } = require("../services/rm24hMediaStorage");
const { subirMediaFlujo } = require("../services/flujosMediaStorage");
const { subirMediaConversacion } = require("../services/conversationsMediaStorage");

const MAX_IMAGEN_NODO_FLUJO = LIMITE_IMAGEN_BYTES;

function responderLimiteRm24h(req, res) {
  const mime = String(req._mediaUploadMime || "").toLowerCase();
  const tipo = String(req.body?.tipo || "").toLowerCase();
  let max = 5;
  if (tipo === "imagen" || (!tipo && mime.startsWith("image/"))) max = 2;
  else if (tipo === "video" || (!tipo && mime.startsWith("video/"))) max = 15;
  else if (tipo === "audio" || (!tipo && mime.startsWith("audio/"))) max = 5;
  return res.status(400).json({
    error: `El archivo supera el máximo de ${max} MB`,
  });
}

function responderLimiteSubirArchivo(req, res) {
  const file = {
    mimetype: req._mediaUploadMime,
    originalname: req._mediaUploadName,
  };
  const mime = String(file.mimetype || "").toLowerCase();
  let error = "El documento debe ser menor a 5MB";
  if (mime.startsWith("image/") || esArchivoImagen(file)) {
    error = "La imagen debe ser menor a 2MB";
  } else if (mime.startsWith("video/")) {
    error = "El video debe ser menor a 15MB";
  } else if (mime.startsWith("audio/")) {
    error = "El audio debe ser menor a 5MB";
  }
  return res.status(400).json({ error });
}

function responderLimiteImagenNodo(_req, res) {
  return res.status(400).json({
    error: "⚠️ La imagen supera el límite de 2MB. Usa una imagen más ligera.",
  });
}

function responderErrorMediaFlujo(res, error, fallback) {
  const status = Number(error?.status) || 500;
  const http = status >= 400 && status < 600 ? status : 500;
  const mensaje = error?.publico === true && error.message ? error.message : fallback;
  console.log(fallback + ":", error?.detalle || error?.response?.data || error?.message);
  return res.status(http).json({ error: mensaje });
}

function responderLimiteInbox(req, res) {
  const file = {
    mimetype: req._mediaUploadMime,
    originalname: req._mediaUploadName,
  };
  const mime = String(file.mimetype || "").toLowerCase();
  if (mime.startsWith("image/") || esArchivoImagen(file)) {
    return res.send("❌ Imagen máxima 2MB");
  }
  if (mime.startsWith("video/")) {
    if (wantsInboxJson(req)) {
      return res.status(400).json({
        ok: false,
        error: "El video debe ser menor a 15MB",
      });
    }
    return res.send("❌ El video debe ser menor a 15MB");
  }
  if (mime.startsWith("audio/")) {
    if (wantsInboxJson(req)) {
      return res.status(400).json({
        ok: false,
        error: "El audio debe ser menor a 15MB",
      });
    }
    return res.send("❌ El audio debe ser menor a 15MB");
  }
  if (wantsInboxJson(req)) {
    return res.status(400).json({
      ok: false,
      error: "El documento debe ser menor a 15MB",
    });
  }
  return res.send("❌ El documento debe ser menor a 15MB");
}
const seguimientoRoutes = require("./seguimiento");
const rt = require("../services/realtimeService");
const {
  mergeFlowDataForSave,
  createVersionSafe,
} = require("../services/flujosVersionService");
const {
  validarEscrituraPromptOpenAI,
  mensajeLimitePromptOpenAI,
  estadoHttpLimitePrompt,
} = require("../services/openaiPromptLimit");

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_KEY = process.env.SUPABASE_SECRET_KEY;

function wantsInboxJson(req) {
  return (
    req.get("X-Inbox-Api") === "1" ||
    (req.get("Accept") || "").includes("application/json")
  );
}

function finishInbox(req, res, numero) {
  if (wantsInboxJson(req)) {
    return res.json({ ok: true, numero: numero || null });
  }
  if (numero) return res.redirect("/inbox?numero=" + numero);
  return res.redirect("/inbox");
}

function leerConexionWhatsappId(req) {
  const raw =
    req.body?.conexion_whatsapp_id ??
    req.body?.conexionWhatsappId ??
    req.query?.conexion_whatsapp_id;
  if (raw == null || String(raw).trim() === "") return null;
  return String(raw).trim();
}

router.use(seguimientoRoutes);

/** RM24H — media a bucket rm24h-media (session, service role servidor) */
router.post(
  "/subir-rm24h-media",
  protegerPanel,
  recibirArchivo(uploadRm24h, responderLimiteRm24h),
  async (req, res) => {
    try {
      if (!req.file) {
        return res.status(400).json({ error: "No se recibió archivo" });
      }

      const tipo = String(req.body?.tipo || "").toLowerCase();
      if (!["imagen", "video", "audio", "documento"].includes(tipo)) {
        return res.status(400).json({ error: "Tipo de media inválido" });
      }

      const resultado = await subirArchivoRm24hMedia(req.file, tipo);

      res.json(resultado);
    } catch (error) {
      const status = error.status || 500;
      console.error("[RM24H_UPLOAD] error:", error.message);
      res.status(status).json({
        error: error.message || "Error subiendo archivo RM24H",
      });
    }
  }
);

router.post("/subir-archivo", protegerPanel, recibirArchivo(uploadSubirArchivo, responderLimiteSubirArchivo), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: "No se recibió archivo" });
    }

    const mime = String(req.file.mimetype || "").toLowerCase();
    const esImagen = mime.startsWith("image/") || esArchivoImagen(req.file);
    const esVideo = mime.startsWith("video/");
    const esAudio = mime.startsWith("audio/");

    let maxBytes;
    let errorLimite;
    if (esImagen) {
      maxBytes = 2 * 1024 * 1024;
      errorLimite = "La imagen debe ser menor a 2MB";
    } else if (esVideo) {
      maxBytes = 15 * 1024 * 1024;
      errorLimite = "El video debe ser menor a 15MB";
    } else if (esAudio) {
      maxBytes = 5 * 1024 * 1024;
      errorLimite = "El audio debe ser menor a 5MB";
    } else {
      maxBytes = 5 * 1024 * 1024;
      errorLimite = "El documento debe ser menor a 5MB";
    }

    if (req.file.size > maxBytes) {
      return res.status(400).json({
        error: errorLimite,
      });
    }

    let bufferSubir = req.file.buffer;
    let mimeSubir = req.file.mimetype;
    let extension = req.file.originalname.split(".").pop();

    if (esArchivoImagen(req.file)) {
      try {
        const preparada = await prepararImagenParaWhatsApp(
          req.file.buffer,
          req.file.mimetype,
          req.file.originalname
        );
        bufferSubir = preparada.buffer;
        mimeSubir = preparada.mimetype;
        extension = preparada.extension;
      } catch (convErr) {
        return res.status(400).json({
          error: convErr.message || "No se pudo convertir la imagen",
        });
      }
    }

    const subida = await subirMediaFlujo({
      buffer: bufferSubir,
      mimetype: mimeSubir,
      extension,
      usuarioId: req.session.usuario.id,
    });

    res.json({
      ok: true,
      url: subida.url,
      tipo: mimeSubir
    });

  } catch (error) {
    return responderErrorMediaFlujo(res, error, "Error subiendo archivo");
  }
});

/** Imagen nueva del Flow Builder (Contenido y biblioteca del agente) — WEBP, máx 2MB */
router.post(
  "/subir-imagen-nodo-flujo",
  protegerPanel,
  recibirArchivo(uploadImagenNodo, responderLimiteImagenNodo),
  async (req, res) => {
    try {
      if (!req.file) {
        return res.status(400).json({ error: "No se recibió archivo" });
      }

      if (!esArchivoImagen(req.file)) {
        return res.status(400).json({ error: "El archivo no es una imagen" });
      }

      if (req.file.size > MAX_IMAGEN_NODO_FLUJO) {
        return res.status(400).json({
          error:
            "⚠️ La imagen supera el límite de 2MB. Usa una imagen más ligera.",
        });
      }

      let preparada;
      try {
        preparada = await optimizarImagenFlujoStorage(
          req.file.buffer,
          req.file.mimetype,
          req.file.originalname
        );
      } catch (convErr) {
        return res.status(400).json({
          error: convErr.message || "No se pudo optimizar la imagen",
        });
      }

      console.log("☁️ subiendo a supabase");

      const subida = await subirMediaFlujo({
        buffer: preparada.buffer,
        mimetype: preparada.mimetype,
        extension: preparada.extension,
        usuarioId: req.session.usuario.id,
      });

      console.log("✅ upload completado");

      res.json({
        ok: true,
        url: subida.url,
        tipo: preparada.mimetype,
        size: preparada.buffer.length,
      });
    } catch (error) {
      return responderErrorMediaFlujo(res, error, "Error subiendo imagen");
    }
  }
);

// ✅ CREAR FLUJO
router.post("/crear-flujo", protegerPanel, verificarLimiteNuevoFlujoSiempre, async (req, res) => {
  try {
    const { nombre } = req.body;

    await axios.post(
  `${SUPABASE_URL}/rest/v1/flujos_builder`,
  {
  nombre,
  usuario_id: req.session.usuario.id,
  data: {
    nodos: [],
    conexiones: []
  }
},
      {
        headers: {
          apikey: SUPABASE_KEY,
          Authorization: `Bearer ${SUPABASE_KEY}`,
          "Content-Type": "application/json"
        }
      }
    );

    res.redirect("/admin?tab=flujos");

  } catch (error) {
    console.log(error.response?.data || error.message);
    res.send("Error creando flujo");
  }
});


// 🚀 SERVIDOR
const PORT = process.env.PORT || 3000;

const NUMERO_CONVERSACION = /^\d{8,20}$/;

async function buscarConexionPropiaInbox(conexionId, usuarioId) {
  const respuesta = await axios.get(
    `${SUPABASE_URL}/rest/v1/conexiones_whatsapp?id=eq.${encodeURIComponent(conexionId)}&usuario_id=eq.${encodeURIComponent(usuarioId)}&select=id,usuario_id`,
    {
      headers: {
        apikey: SUPABASE_KEY,
        Authorization: `Bearer ${SUPABASE_KEY}`,
      },
    }
  );
  return respuesta.data?.[0] || null;
}

async function resolverIdentidadSalienteInbox(pedido, deps = {}) {
  const usuarioSesion = String(pedido.usuarioSesion ?? pedido.usuarioId ?? "").trim();
  const conexionId = String(pedido.conexionId ?? pedido.conexionWhatsappId ?? "").trim();
  const clienteNumero = String(pedido.clienteNumero ?? pedido.numero ?? "").trim();
  if (!usuarioSesion || !conexionId || !NUMERO_CONVERSACION.test(clienteNumero)) {
    const err = new Error("Faltan identificadores de la conversación");
    err.codigo = "IDENTIDAD_INVALIDA";
    throw err;
  }
  const buscar = deps.buscarConexion || buscarConexionPropiaInbox;
  const fila = await buscar(conexionId, usuarioSesion);
  if (!fila || String(fila.id) !== conexionId || String(fila.usuario_id) !== usuarioSesion) {
    const err = new Error("La conexión no corresponde a esta conversación");
    err.codigo = "CONEXION_AJENA";
    throw err;
  }
  return {
    usuarioId: String(fila.usuario_id),
    conexionId: String(fila.id),
    clienteNumero,
  };
}

async function subirMediaSalienteInbox(pedido, deps = {}) {
  const identidad = await resolverIdentidadSalienteInbox(pedido, deps);
  const tipos = new Set(["images", "videos", "audios", "documents"]);
  if (!tipos.has(pedido.tipo)) {
    const err = new Error("Tipo de archivo no permitido");
    err.codigo = "TIPO_INVALIDO";
    throw err;
  }
  const buffer = Buffer.isBuffer(pedido.buffer) ? pedido.buffer : Buffer.from(pedido.buffer || []);
  const subida = await subirMediaConversacion(
    {
      buffer,
      mimetype: pedido.mimetype,
      tipo: pedido.tipo,
      direccion: "saliente",
      usuarioId: identidad.usuarioId,
      conexionWhatsappId: identidad.conexionId,
      clienteNumero: identidad.clienteNumero,
      maxBytes: pedido.maxBytes,
    },
    deps
  );
  const url = String(subida?.url || "");
  if (
    subida?.bucket !== "conversations-media" ||
    !url.includes("/object/public/conversations-media/") ||
    url.includes("/archivos/")
  ) {
    const err = new Error("almacenamiento de conversación rechazado");
    err.codigo = "BUCKET_INCORRECTO";
    throw err;
  }
  return { url, identidad };
}

async function subirYEnviarMediaSalienteInbox(pedido, deps = {}) {
  const subida = await subirMediaSalienteInbox(pedido, deps);
  const enviar = deps.enviarMedia || enviarMediaWhatsApp;
  const opciones = {
    usuarioId: subida.identidad.usuarioId,
    conexionWhatsappId: subida.identidad.conexionId,
  };
  if (enlaceImagenInboxListo({ enlaceInboxListo: true }, subida.url, pedido.tipoWhatsApp)) {
    opciones.enlaceInboxListo = true;
  }
  const resultado = await enviar(
    pedido.numero || subida.identidad.clienteNumero,
    pedido.tipoWhatsApp,
    subida.url,
    pedido.caption || "",
    opciones
  );
  if (!resultado) {
    const err = new Error("No se pudo enviar el archivo");
    err.codigo = "ENVIO_NO_CONFIRMADO";
    throw err;
  }
  return subida.url;
}

function mensajeEnvioNoConfirmado(tipo) {
  if (tipo === "image") return "No se pudo enviar la imagen";
  if (tipo === "video") return "No se pudo enviar el video";
  if (tipo === "audio") return "No se pudo enviar el audio";
  if (tipo === "document") return "No se pudo enviar el documento";
  return "No se pudo enviar el archivo";
}

// =========================
// ✍️ RESPONDER MANUAL
// =========================

async function handleInboxResponder(req, res, deps = {}) {

  try {

    const { numero, respuesta } = req.body;
    const conexionWhatsappId = leerConexionWhatsappId(req);

    if (!conexionWhatsappId) {
      if (wantsInboxJson(req)) {
        return res.status(400).json({
          ok: false,
          error: "Falta conexion_whatsapp_id",
        });
      }
      return res.send("❌ Falta la línea WhatsApp (conexion_whatsapp_id)");
    }

    // =========================
    // SOLO TEXTO
    // =========================

    if (!req.file) {

      if (!respuesta || !respuesta.trim()) {
        return finishInbox(req, res, numero);
      }

      const usuarioIdManual = String(req.session.usuario.id).trim();
      await enviarTextoWhatsApp(numero, respuesta, {
        usuarioId: usuarioIdManual,
        conexionWhatsappId,
      });

      return finishInbox(req, res, numero);
    }

    // =========================
    // ARCHIVO
    // =========================

    const mime = req.file.mimetype;
    const sizeMB = req.file.size / 1024 / 1024;

    let tipoWhatsApp = null;
    let tipoAlmacen = null;
    let maxBytesAlmacen = null;

    // =========================
    // IMAGEN
    // =========================

    if (mime.startsWith("image/") || esArchivoImagen(req.file)) {

      if (sizeMB > 2) {
        return res.send("❌ Imagen máxima 2MB");
      }

      try {
        const preparada = await prepararImagenParaWhatsApp(
          req.file.buffer,
          req.file.mimetype,
          req.file.originalname
        );
        req.file.buffer = preparada.buffer;
        req.file.mimetype = preparada.mimetype;
        req.file.originalname =
          "imagen." + preparada.extension;
      } catch (convErr) {
        if (wantsInboxJson(req)) {
          return res.status(400).json({
            ok: false,
            error: convErr.message || "No se pudo convertir la imagen",
          });
        }
        return res.send(
          "❌ " + (convErr.message || "No se pudo convertir la imagen")
        );
      }

      tipoWhatsApp = "image";
      tipoAlmacen = "images";
      maxBytesAlmacen = LIMITE_IMAGEN_BYTES;
    }

    // =========================
    // VIDEO (sin ffmpeg: evita OOM en Render ≤512MB)
    // Límite 15MB alineado con /subir-archivo, RM24H y Seguimiento V2.
    // =========================

    else if (mime.startsWith("video/")) {

      const mimeVideo = String(mime || "").toLowerCase();
      const extVideo = String(req.file.originalname || "")
        .split(".")
        .pop()
        .toLowerCase();
      const esMp4 =
        mimeVideo === "video/mp4" ||
        mimeVideo === "video/mpeg4" ||
        extVideo === "mp4";

      if (!esMp4) {
        if (wantsInboxJson(req)) {
          return res.status(400).json({
            ok: false,
            error: "El video debe ser MP4 (video/mp4)",
          });
        }
        return res.send("❌ El video debe ser MP4 (video/mp4)");
      }

      if (req.file.size > LIMITE_VIDEO_BYTES) {
        if (wantsInboxJson(req)) {
          return res.status(400).json({
            ok: false,
            error: "El video debe ser menor a 15MB",
          });
        }
        return res.send("❌ El video debe ser menor a 15MB");
      }

      // Conservar buffer y MIME originales — sin temps ni ffmpeg
      req.file.mimetype = "video/mp4";
      if (!String(req.file.originalname || "").toLowerCase().endsWith(".mp4")) {
        req.file.originalname = "video.mp4";
      }
      tipoWhatsApp = "video";
      tipoAlmacen = "videos";
      maxBytesAlmacen = LIMITE_VIDEO_BYTES;

    }

    // =========================
// AUDIO
// =========================

else if (mime.startsWith("audio/")) {

  tipoWhatsApp = "audio";

  let convertido;
  try {
    convertido = await convertirAudioInbox(req.file);
  } catch (audioErr) {
    if (audioErr && audioErr.code === "AUDIO_DEMASIADO_GRANDE") {
      const mensaje = audioErr.message || "El audio debe ser menor a 15MB";
      if (wantsInboxJson(req)) {
        return res.status(400).json({ ok: false, error: mensaje });
      }
      return res.send("❌ " + mensaje);
    }
    if (audioErr && audioErr.code === "AUDIO_COLA_LLENA") {
      const mensaje =
        audioErr.message ||
        "Hay demasiadas conversiones de audio en curso. Inténtalo de nuevo en unos segundos.";
      if (wantsInboxJson(req)) {
        return res.status(429).json({ ok: false, error: mensaje });
      }
      return res.status(429).send("❌ " + mensaje);
    }
    throw audioErr;
  }

  req.file.buffer = convertido.buffer;
  req.file.mimetype = convertido.mimetype;
  req.file.originalname = convertido.originalname;
  req.file.size = convertido.buffer.length;
  tipoAlmacen = "audios";
  maxBytesAlmacen = LIMITE_AUDIO_SALIDA_BYTES;

}

    // =========================
    // DOCUMENTOS
    // =========================

    else if (

      mime === "application/pdf" ||

      mime === "application/msword" ||

      mime === "application/vnd.openxmlformats-officedocument.wordprocessingml.document" ||

      mime === "application/vnd.ms-excel" ||

      mime === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"

    ) {

      tipoWhatsApp = "document";
      tipoAlmacen = "documents";
      maxBytesAlmacen = LIMITE_INBOX_BYTES;

    }

    else {

      return res.send("❌ Archivo no permitido");

    }

    const enviarSaliente = deps.enviarSaliente || subirYEnviarMediaSalienteInbox;
    try {
      await enviarSaliente({
        buffer: req.file.buffer,
        mimetype: req.file.mimetype,
        tipo: tipoAlmacen,
        tipoWhatsApp,
        maxBytes: maxBytesAlmacen,
        usuarioSesion: String(req.session.usuario.id).trim(),
        conexionId: conexionWhatsappId,
        clienteNumero: String(numero || "").trim(),
        numero,
        caption: respuesta || "",
      });
    } catch (errorSubida) {
      const codigo = errorSubida.codigo || "";
      if (codigo === "ARCHIVO_DEMASIADO_GRANDE") {
        if (tipoWhatsApp === "image") return res.send("❌ Imagen máxima 2MB");
        if (tipoWhatsApp === "video") {
          const mensaje = "El video debe ser menor a 15MB";
          if (wantsInboxJson(req)) return res.status(400).json({ ok: false, error: mensaje });
          return res.send("❌ " + mensaje);
        }
        if (tipoWhatsApp === "audio") {
          const mensaje = "El audio debe ser menor a 16MB";
          if (wantsInboxJson(req)) return res.status(400).json({ ok: false, error: mensaje });
          return res.send("❌ " + mensaje);
        }
        const mensaje = "El documento debe ser menor a 15MB";
        if (wantsInboxJson(req)) return res.status(400).json({ ok: false, error: mensaje });
        return res.send("❌ " + mensaje);
      }
      if (codigo === "ENVIO_NO_CONFIRMADO") {
        const mensaje = mensajeEnvioNoConfirmado(tipoWhatsApp);
        console.log("ERROR ARCHIVO:", codigo);
        if (wantsInboxJson(req)) {
          return res.status(502).json({ ok: false, error: mensaje });
        }
        return res.send("❌ " + mensaje);
      }
      if (
        codigo === "IDENTIDAD_INVALIDA" ||
        codigo === "CONEXION_AJENA" ||
        codigo === "MIME_INCOMPATIBLE" ||
        codigo === "BUCKET_INCORRECTO" ||
        codigo === "TIPO_INVALIDO"
      ) {
        console.log("ERROR ARCHIVO:", codigo);
        if (wantsInboxJson(req)) {
          return res.status(400).json({ ok: false, error: "No se pudo guardar el archivo" });
        }
        return res.send("❌ No se pudo guardar el archivo");
      }
      throw errorSubida;
    }

    return finishInbox(req, res, numero);

  }

  catch (error) {

    console.log(
      "ERROR ARCHIVO:",
      error.response?.data || error.message
    );

    if (wantsInboxJson(req)) {
      return res.status(500).json({ ok: false, error: "Error enviando archivo" });
    }
    res.send("Error enviando archivo");

  }

}

router.post("/inbox/responder", protegerPanel, recibirArchivo(uploadInbox, responderLimiteInbox), handleInboxResponder);

router.post("/guardar-flujo-builder", protegerPanel, verificarLimiteNuevoFlujo, async (req, res) => {
  try {
    const { id, nombre, data } = req.body;
    const usuarioId = req.session.usuario.id;

    if (!nombre || !data) {
      return res.status(400).send("Falta nombre o data del flujo");
    }

    const nodosEntrantes = data?.nodos;

    if(id){
      const flujoRes = await axios.get(
        `${SUPABASE_URL}/rest/v1/flujos_builder?id=eq.${encodeURIComponent(id)}&usuario_id=eq.${usuarioId}&select=id,nombre,data,conexion_whatsapp_id`,
        {
          headers: {
            apikey: SUPABASE_KEY,
            Authorization: `Bearer ${SUPABASE_KEY}`,
          },
        }
      );

      const existing = flujoRes.data?.[0];
      if (!existing) {
        return res.status(404).send("Flujo no encontrado");
      }

      const veredictoPrompt = await validarEscrituraPromptOpenAI({
        usuarioId,
        modo: "actualizacion",
        nodosEntrantes,
        dataGuardada: existing.data,
      });
      if (!veredictoPrompt.ok) {
        return res
          .status(estadoHttpLimitePrompt(veredictoPrompt))
          .send(mensajeLimitePromptOpenAI(veredictoPrompt, "guardado"));
      }

      const mergedData = mergeFlowDataForSave(existing.data, data);

      await createVersionSafe({
        flujoId: id,
        usuarioId,
        conexionWhatsappId: existing.conexion_whatsapp_id,
        nombre: nombre || existing.nombre,
        dataSnapshot: mergedData,
        motivo: "guardado_builder",
      });

      await axios.patch(
        `${SUPABASE_URL}/rest/v1/flujos_builder?id=eq.${encodeURIComponent(id)}&usuario_id=eq.${usuarioId}`,
        {
          nombre,
          data: mergedData,
        },
        {
          headers: {
            apikey: SUPABASE_KEY,
            Authorization: `Bearer ${SUPABASE_KEY}`,
            "Content-Type": "application/json",
            Prefer: "return=minimal",
          },
        }
      );

      rt.flujoGuardado(req, usuarioId, {
        id,
        nombre,
        accion: "actualizado",
      });
      return res.send("✅ Flujo actualizado correctamente");
    }

    const veredictoPromptNuevo = await validarEscrituraPromptOpenAI({
      usuarioId,
      modo: "creacion",
      nodosEntrantes,
    });
    if (!veredictoPromptNuevo.ok) {
      return res
        .status(estadoHttpLimitePrompt(veredictoPromptNuevo))
        .send(mensajeLimitePromptOpenAI(veredictoPromptNuevo, "guardado"));
    }

    const conexionWhatsappId = leerConexionWhatsappId(req);
    const payloadCreate = {
      nombre,
      usuario_id: req.session.usuario.id,
      data,
    };
    if (conexionWhatsappId) {
      payloadCreate.conexion_whatsapp_id = conexionWhatsappId;
    }

    const createRes = await axios.post(
  `${SUPABASE_URL}/rest/v1/flujos_builder`,
  payloadCreate,
      {
        headers: {
          apikey: SUPABASE_KEY,
          Authorization: `Bearer ${SUPABASE_KEY}`,
          "Content-Type": "application/json",
          Prefer: "return=representation"
        }
      }
    );

    const nuevoId = createRes.data?.[0]?.id;
    rt.flujoGuardado(req, req.session.usuario.id, {
      id: nuevoId,
      nombre,
      accion: "creado",
    });

    res.send("✅ Flujo guardado correctamente");

  } catch (error) {
    console.log("ERROR GUARDANDO FLUJO:", error.response?.data || error.message);
    res.status(500).send("❌ Error guardando flujo. Mira Railway logs.");
  }
});
router.post("/editar-nombre-flujo/:id", protegerPanel, async (req, res) => {
  try {
    const { id } = req.params;
    const { nombre } = req.body;

    await axios.patch(
      `${SUPABASE_URL}/rest/v1/flujos_builder?id=eq.${id}`,
      { nombre },
      {
        headers: {
          apikey: SUPABASE_KEY,
          Authorization: `Bearer ${SUPABASE_KEY}`,
          "Content-Type": "application/json",
          Prefer: "return=minimal"
        }
      }
    );

    res.send("✅ Nombre actualizado");

  } catch (error) {
    console.log(error.response?.data || error.message);
    res.status(500).send("❌ Error editando nombre");
  }
});

router.get("/eliminar-flujo/:id", protegerPanel, async (req, res) => {
  try {
    const { id } = req.params;

    await axios.delete(
      `${SUPABASE_URL}/rest/v1/flujos_builder?id=eq.${id}`,
      {
        headers: {
          apikey: SUPABASE_KEY,
          Authorization: `Bearer ${SUPABASE_KEY}`
        }
      }
    );

    res.redirect("/admin?tab=flujos");

  } catch (error) {
    console.log(error.response?.data || error.message);
    res.send("Error eliminando flujo");
  }
});

router.get("/duplicar-flujo/:id", protegerPanel, verificarLimiteNuevoFlujoSiempre, async (req, res) => {
  try {
    const { id } = req.params;

    const flujo = await axios.get(
      `${SUPABASE_URL}/rest/v1/flujos_builder?id=eq.${id}&select=*`,
      {
        headers: {
          apikey: SUPABASE_KEY,
          Authorization: `Bearer ${SUPABASE_KEY}`
        }
      }
    );

    const original = flujo.data[0];

    if(!original){
      return res.send("Flujo no encontrado");
    }

    await axios.post(
      `${SUPABASE_URL}/rest/v1/flujos_builder`,
      {
        nombre: original.nombre + " - copia",
        data: original.data
      },
      {
        headers: {
          apikey: SUPABASE_KEY,
          Authorization: `Bearer ${SUPABASE_KEY}`,
          "Content-Type": "application/json",
          Prefer: "return=minimal"
        }
      }
    );

    res.redirect("/admin?tab=flujos");

  } catch (error) {
    console.log(error.response?.data || error.message);
    res.send("Error duplicando flujo");
  }
});

router.get("/exportar-flujo/:id", protegerPanel, async (req, res) => {
  try {
    const { id } = req.params;

    const flujo = await axios.get(
      `${SUPABASE_URL}/rest/v1/flujos_builder?id=eq.${id}&select=*`,
      {
        headers: {
          apikey: SUPABASE_KEY,
          Authorization: `Bearer ${SUPABASE_KEY}`
        }
      }
    );

    const data = flujo.data[0];

    if(!data){
      return res.send("Flujo no encontrado");
    }

    res.setHeader("Content-Type", "application/json");
    res.setHeader("Content-Disposition", `attachment; filename="${data.nombre}.json"`);
    res.send(JSON.stringify(data, null, 2));

  } catch (error) {
    console.log(error.response?.data || error.message);
    res.send("Error exportando flujo");
  }
});


router.post("/guardar-activador", protegerPanel, async (req, res) => {
  try {
    const { id, nombre, flujo_id, conexion, frase } = req.body;

    const activo = req.body.activo === "on";
    const repetible = req.body.repetible === "on";

    if(id){
      await axios.patch(
        `${SUPABASE_URL}/rest/v1/activadores?id=eq.${id}`,
        {
  nombre,
  flujo_id,
  conexion,
  frase,
  activo,
  repetible,
  usuario_id: req.session.usuario.id
},
        {
          headers: {
            apikey: SUPABASE_KEY,
            Authorization: `Bearer ${SUPABASE_KEY}`,
            "Content-Type": "application/json",
            Prefer: "return=minimal"
          }
        }
      );

      return res.redirect("/admin?tab=activadores");
    }

    await axios.post(
      `${SUPABASE_URL}/rest/v1/activadores`,
      {
  nombre,
  flujo_id,
  conexion,
  frase,
  activo,
  repetible,
  usuario_id: req.session.usuario.id
},
      {
        headers: {
          apikey: SUPABASE_KEY,
          Authorization: `Bearer ${SUPABASE_KEY}`,
          "Content-Type": "application/json",
          Prefer: "return=minimal"
        }
      }
    );

    res.redirect("/admin?tab=activadores");

  } catch (error) {
    console.log("ERROR GUARDANDO ACTIVADOR:", error.response?.data || error.message);
    res.send("Error guardando activador");
  }
});

router.get("/eliminar-activador/:id", protegerPanel, async (req, res) => {
  try {
    const { id } = req.params;

    await axios.delete(
      `${SUPABASE_URL}/rest/v1/activadores?id=eq.${id}`,
      {
        headers: {
          apikey: SUPABASE_KEY,
          Authorization: `Bearer ${SUPABASE_KEY}`
        }
      }
    );

    res.redirect("/admin?tab=activadores");

  } catch (error) {
    console.log("ERROR ELIMINANDO ACTIVADOR:", error.response?.data || error.message);
    res.send("Error eliminando activador");
  }
});
router.post("/crear-etiqueta", protegerPanel, async (req, res) => {
  try {
    const { nombre, color } = req.body;

    if (!nombre) {
      return res.send("Falta nombre de etiqueta");
    }

    await axios.post(
      `${SUPABASE_URL}/rest/v1/etiquetas`,
      {
  nombre: nombre.trim(),
  color: color || "#25d366",
  usuario_id: req.session.usuario.id
},
      {
        headers: {
          apikey: SUPABASE_KEY,
          Authorization: `Bearer ${SUPABASE_KEY}`,
          "Content-Type": "application/json",
          Prefer: "return=minimal"
        }
      }
    );

    res.redirect("/admin?tab=etiquetas");

  } catch (error) {
    console.log("ERROR CREANDO ETIQUETA:", error.response?.data || error.message);
    res.send("Error creando etiqueta");
  }
});

router.get("/eliminar-etiqueta/:id", protegerPanel, async (req, res) => {
  try {
    const { id } = req.params;

    await axios.delete(
      `${SUPABASE_URL}/rest/v1/etiquetas?id=eq.${id}`,
      {
        headers: {
          apikey: SUPABASE_KEY,
          Authorization: `Bearer ${SUPABASE_KEY}`
        }
      }
    );

    res.redirect("/admin?tab=etiquetas");

  } catch (error) {
    console.log("ERROR ELIMINANDO ETIQUETA:", error.response?.data || error.message);
    res.send("Error eliminando etiqueta");
  }
});

router.post("/probar-whatsapp", protegerPanel, async (req, res) => {
  try {
    const { numero } = req.body;

    if (!numero) {
      return res.send("Falta número");
    }

    const responseConexion = await axios.get(
      `${SUPABASE_URL}/rest/v1/conexiones_whatsapp?usuario_id=eq.${req.session.usuario.id}&activo=eq.true&select=*`,
      {
        headers: {
          apikey: SUPABASE_KEY,
          Authorization: `Bearer ${SUPABASE_KEY}`
        }
      }
    );

    const conexion = responseConexion.data?.[0];

    if (!conexion || !conexion.token || !conexion.phone_id) {
      return res.send("❌ Primero conecta tu WhatsApp en la pestaña Conexiones");
    }

    await enviarTextoWhatsApp(numero, "✅ MacBot conectado correctamente. Esta es una prueba de WhatsApp API.", {
      usuarioId: req.session.usuario.id,
      conexionWhatsappId: conexion.id,
      strictConexionWhatsappId: true,
      origen: "probar_whatsapp_admin",
    });

    res.redirect("/admin?tab=inicio");

  } catch (error) {
    console.log("ERROR PROBANDO WHATSAPP:", error.response?.data || error.message);
    res.send("❌ Error enviando prueba. Revisa Railway logs.");
  }
});
router.post("/guardar-conexion", protegerPanel, verificarLimiteNuevaConexionWhatsappSiempre, async (req, res) => {
  try {

    const { 
      nombre, 
      numero, 
      token, 
      phone_id,
      pixel_id,
      capi_token
    } = req.body;

    await axios.patch(
      `${SUPABASE_URL}/rest/v1/conexiones_whatsapp?usuario_id=eq.${req.session.usuario.id}`,
      {
        activo: false
      },
      {
        headers: {
          apikey: SUPABASE_KEY,
          Authorization: `Bearer ${SUPABASE_KEY}`,
          "Content-Type": "application/json"
        }
      }
    );

    await axios.post(
      `${SUPABASE_URL}/rest/v1/conexiones_whatsapp`,
      {
        usuario_id: req.session.usuario.id,
        nombre,
        numero,
        token,
        phone_id,
        pixel_id: pixel_id || null,
        capi_token: capi_token || null,
        activo: true
      },
      {
        headers: {
          apikey: SUPABASE_KEY,
          Authorization: `Bearer ${SUPABASE_KEY}`,
          "Content-Type": "application/json"
        }
      }
    );

    res.redirect("/admin?tab=conexiones");

  } catch (error) {

    console.log(
      "ERROR GUARDANDO CONEXION:",
      error.response?.data || error.message
    );

    res.send("Error guardando conexión");

  }
});

router.post("/desconectar-whatsapp", protegerPanel, async (req, res) => {

  try {

    await axios.delete(
      `${SUPABASE_URL}/rest/v1/conexiones_whatsapp?usuario_id=eq.${req.session.usuario.id}`,
      {
        headers: {
          apikey: SUPABASE_KEY,
          Authorization: `Bearer ${SUPABASE_KEY}`
        }
      }
    );

    res.redirect("/admin?tab=inicio");

  } catch (error) {

    console.log(
      "ERROR DESCONECTANDO:",
      error.response?.data || error.message
    );

    res.send("Error desconectando WhatsApp");
  }

});

router.get("/eliminar-chat", protegerPanel, async (req, res) => {
  try {
    const numero = req.query.numero;

    await axios.delete(
      `${SUPABASE_URL}/rest/v1/mensajes?cliente_numero=eq.${numero}&usuario_id=eq.${req.session.usuario.id}`,
      {
        headers: {
          apikey: SUPABASE_KEY,
          Authorization: `Bearer ${SUPABASE_KEY}`
        }
      }
    );

    await axios.delete(
      `${SUPABASE_URL}/rest/v1/clientes_etiquetas?cliente_numero=eq.${numero}&usuario_id=eq.${req.session.usuario.id}`,
      {
        headers: {
          apikey: SUPABASE_KEY,
          Authorization: `Bearer ${SUPABASE_KEY}`
        }
      }
    );

await axios.delete(
  `${SUPABASE_URL}/rest/v1/conversaciones?cliente_numero=eq.${numero}&usuario_id=eq.${req.session.usuario.id}`,
  {
    headers: {
      apikey: SUPABASE_KEY,
      Authorization: `Bearer ${SUPABASE_KEY}`
    }
  }
);

await axios.delete(
  `${SUPABASE_URL}/rest/v1/clientes?numero=eq.${numero}&usuario_id=eq.${req.session.usuario.id}`,
  {
    headers: {
      apikey: SUPABASE_KEY,
      Authorization: `Bearer ${SUPABASE_KEY}`
    }
  }
);

    res.redirect("/inbox");

  } catch (error) {
    console.log("ERROR ELIMINANDO CHAT:", error.response?.data || error.message);
    res.send("Error eliminando chat");
  }
});

router.get("/bloquear-chat", protegerPanel, async (req, res) => {
  try {
    const numero = req.query.numero;

    await axios.patch(
      `${SUPABASE_URL}/rest/v1/clientes?numero=eq.${numero}&usuario_id=eq.${req.session.usuario.id}`,
      { estado: "bloqueado" },
      {
        headers: {
          apikey: SUPABASE_KEY,
          Authorization: `Bearer ${SUPABASE_KEY}`,
          "Content-Type": "application/json"
        }
      }
    );

    await axios.post(
      `${SUPABASE_URL}/rest/v1/mensajes`,
      {
        cliente_numero: numero,
        usuario_id: req.session.usuario.id,
        direccion: "sistema",
        tipo: "texto",
        contenido: "🚫 Chat bloqueado",
        imagen_url: null
      },
      {
        headers: {
          apikey: SUPABASE_KEY,
          Authorization: `Bearer ${SUPABASE_KEY}`,
          "Content-Type": "application/json"
        }
      }
    );

    res.redirect("/inbox?numero=" + numero);

  } catch (error) {
    console.log("ERROR BLOQUEANDO CHAT:", error.response?.data || error.message);
    res.send("Error bloqueando chat");
  }
});

router.get("/desbloquear-chat", protegerPanel, async (req, res) => {
  try {
    const numero = req.query.numero;

    await axios.patch(
      `${SUPABASE_URL}/rest/v1/clientes?numero=eq.${numero}&usuario_id=eq.${req.session.usuario.id}`,
      { estado: "nuevo" },
      {
        headers: {
          apikey: SUPABASE_KEY,
          Authorization: `Bearer ${SUPABASE_KEY}`,
          "Content-Type": "application/json"
        }
      }
    );

    await axios.post(
      `${SUPABASE_URL}/rest/v1/mensajes`,
      {
        cliente_numero: numero,
        usuario_id: req.session.usuario.id,
        direccion: "sistema",
        tipo: "texto",
        contenido: "✅ Chat desbloqueado",
        imagen_url: null
      },
      {
        headers: {
          apikey: SUPABASE_KEY,
          Authorization: `Bearer ${SUPABASE_KEY}`,
          "Content-Type": "application/json"
        }
      }
    );

    res.redirect("/inbox?numero=" + numero);

  } catch (error) {
    console.log("ERROR DESBLOQUEANDO CHAT:", error.response?.data || error.message);
    res.send("Error desbloqueando chat");
  }
});

router.get("/chat-etiqueta", protegerPanel, async (req, res) => {
  try {
    const numero = req.query.numero;

    const responseEtiquetas = await axios.get(
      `${SUPABASE_URL}/rest/v1/etiquetas?usuario_id=eq.${req.session.usuario.id}&select=*`,
      {
        headers: {
          apikey: SUPABASE_KEY,
          Authorization: `Bearer ${SUPABASE_KEY}`
        }
      }
    );

    const etiquetas = responseEtiquetas.data || [];

    res.send(`
      <body style="background:#0b141a;color:white;font-family:Arial;padding:30px;">
        <h2>🏷️ Etiqueta para ${numero}</h2>

        <form method="POST" action="/guardar-etiqueta-chat">
          <input type="hidden" name="numero" value="${numero}">

          <select name="etiqueta" style="width:100%;padding:14px;border-radius:10px;margin:15px 0;">
            ${etiquetas.map(e => `<option value="${e.nombre}">${e.nombre}</option>`).join("")}
          </select>

          <button style="background:#25d366;color:white;border:none;padding:14px 20px;border-radius:10px;font-weight:bold;">
            Guardar etiqueta
          </button>
        </form>

        <form method="POST" action="/quitar-etiqueta-chat" style="margin-top:15px;">
          <input type="hidden" name="numero" value="${numero}">
          <button style="background:#ff4d4d;color:white;border:none;padding:14px 20px;border-radius:10px;font-weight:bold;">
            Quitar etiqueta
          </button>
        </form>

        <br>
        <a href="/inbox" style="color:#25d366;">← Volver</a>
        
      </body>
    `);

  } catch (error) {
    res.send("Error abriendo etiquetas");
  }
});

router.post("/guardar-etiqueta-chat", protegerPanel, async (req, res) => {
  try {
  const body = req.body || {};
const numero = body.numero;
const etiqueta = body.etiqueta;

  await axios.delete(
    `${SUPABASE_URL}/rest/v1/clientes_etiquetas?cliente_numero=eq.${encodeURIComponent(numero)}`,
    {
      headers: {
        apikey: SUPABASE_KEY,
        Authorization: `Bearer ${SUPABASE_KEY}`
      }
    }
  );

  await axios.post(
    `${SUPABASE_URL}/rest/v1/clientes_etiquetas`,
    {
      cliente_numero: numero,
      usuario_id: req.session.usuario.id,
      etiqueta: etiqueta
    },
    {
      headers: {
        apikey: SUPABASE_KEY,
        Authorization: `Bearer ${SUPABASE_KEY}`,
        "Content-Type": "application/json",
        Prefer: "return=minimal"
      }
    }
  );

  return finishInbox(req, res, numero);

} catch (error) {
  console.log("ERROR GUARDANDO ETIQUETA CHAT:", error.response?.data || error.message);
  if (wantsInboxJson(req)) {
    return res.status(500).json({ ok: false });
  }
  return res.redirect("/inbox?numero=" + req.body.numero);
}
});

router.post("/quitar-etiqueta-chat", protegerPanel, async (req, res) => {
  try {
    const body = req.body || {};
const numero = body.numero;

    await axios.delete(
      `${SUPABASE_URL}/rest/v1/clientes_etiquetas?cliente_numero=eq.${numero}&usuario_id=eq.${req.session.usuario.id}`,
      {
        headers: {
          apikey: SUPABASE_KEY,
          Authorization: `Bearer ${SUPABASE_KEY}`
        }
      }
    );

    return finishInbox(req, res, numero);

  } catch (error) {
    console.log("ERROR QUITANDO ETIQUETA:", error.response?.data || error.message);
    if (wantsInboxJson(req)) {
      return res.status(500).json({ ok: false });
    }
    res.send("Error quitando etiqueta");
  }
});

module.exports = router;
module.exports.handleInboxResponder = handleInboxResponder;
module.exports.leerConexionWhatsappId = leerConexionWhatsappId;
module.exports.responderLimiteInbox = responderLimiteInbox;
module.exports.subirMediaSalienteInbox = subirMediaSalienteInbox;
module.exports.subirYEnviarMediaSalienteInbox = subirYEnviarMediaSalienteInbox;