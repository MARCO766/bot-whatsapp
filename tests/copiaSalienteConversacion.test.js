/**
 * Copia central de multimedia saliente en conversations-media.
 * No llama a Meta ni a Supabase reales.
 * Ejecutar: node tests/copiaSalienteConversacion.test.js
 */
process.env.SUPABASE_URL = "https://proj.supabase.co";
process.env.SUPABASE_SECRET_KEY = "test-key";
process.env.TOKEN = "meta-token";
process.env.PHONE_ID = "phone-global";
process.env.VENTANA24H_GUARD_MODE = "log_only";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const axios = require("axios");
const sharp = require("sharp");
const { LIMITE_DOCUMENTO_BYTES } = require("../services/mediaRamLimits");
const {
  enviarMediaWhatsApp,
  asegurarCopiaSalienteConversacion,
  sha256Contenido,
  uuidCopiaSalienteDeterminista,
} = require("../services/whatsappService");

const BASE = "https://proj.supabase.co";
const USUARIO_A = "11111111-1111-4111-8111-111111111111";
const USUARIO_B = "99999999-9999-4999-8999-999999999999";
const CONEXION_A = "22222222-2222-4222-8222-222222222222";
const CONEXION_B = "88888888-8888-4888-8888-888888888888";
const TEL_A = "59170000001";
const TEL_B = "59170000002";
const UUID_REUSO = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

const axiosGet = axios.get;
const axiosPost = axios.post;
const axiosPatch = axios.patch;
const axiosHead = axios.head;

let passed = 0;
function ok(nombre) {
  passed += 1;
  console.log("ok", nombre);
}

function leer(rel) {
  return fs.readFileSync(path.join(__dirname, "..", rel), "utf8");
}

const ctx = {
  mime: "application/octet-stream",
  buffer: Buffer.from("archivo"),
  fallarStorage: false,
  descargasFallidas: 0,
  intentosStorage: 0,
  falloStatus: 503,
  ceder: false,
  rutas: [],
  mediaGets: 0,
  storage: [],
  archivos: [],
  meta: [],
  mensajes: [],
};

function reiniciar(extra = {}) {
  ctx.mime = "application/octet-stream";
  ctx.buffer = Buffer.from("archivo");
  ctx.fallarStorage = false;
  ctx.descargasFallidas = 0;
  ctx.intentosStorage = 0;
  ctx.falloStatus = 503;
  ctx.ceder = false;
  ctx.rutas = [];
  ctx.mediaGets = 0;
  ctx.storage = [];
  ctx.archivos = [];
  ctx.meta = [];
  ctx.mensajes = [];
  Object.assign(ctx, extra);
}

function parametro(url, nombre) {
  const marca = `${nombre}=eq.`;
  const i = String(url).indexOf(marca);
  if (i < 0) return "";
  const resto = String(url).slice(i + marca.length);
  const fin = resto.indexOf("&");
  return decodeURIComponent(fin < 0 ? resto : resto.slice(0, fin));
}

function instalarAxios() {
  axios.get = async (url) => {
    const texto = String(url);
    if (texto.includes("/rest/v1/conexiones_whatsapp")) {
      if (texto.includes("activo=eq.true") && !texto.includes("id=eq.")) {
        return { data: [], headers: {} };
      }
      const id = parametro(texto, "id");
      if (!id) return { data: [], headers: {} };
      return {
        data: [
          {
            id,
            token: "tok-linea",
            phone_id: "phone-linea",
            activo: true,
            nombre: "Linea",
          },
        ],
        headers: {},
      };
    }
    if (texto.includes("/rest/v1/")) {
      return { data: [], headers: {} };
    }
    ctx.mediaGets += 1;
    if (ctx.descargasFallidas > 0) {
      ctx.descargasFallidas -= 1;
      const err = new Error("descarga caida");
      err.response = { status: 502, data: { message: "descarga" } };
      throw err;
    }
    return {
      status: 200,
      data: ctx.buffer,
      headers: { "content-type": ctx.mime },
    };
  };
  axios.post = async (url, body, config) => {
    const texto = String(url);
    if (texto.includes("graph.facebook.com")) {
      ctx.meta.push(body);
      return { data: { messages: [{ id: "wamid.copia" }] } };
    }
    if (texto.includes("/storage/v1/object/conversations-media/")) {
      ctx.intentosStorage += 1;
      if (ctx.fallarStorage) {
        const err = new Error("storage caido");
        err.response = {
          status: ctx.falloStatus,
          data: { message: ctx.falloStatus === 409 ? "already exists" : "fallo de bucket" },
        };
        throw err;
      }
      if (ctx.rutas.includes(texto)) {
        const err = new Error("already exists");
        err.response = { status: 409, data: { message: "The resource already exists" } };
        throw err;
      }
      ctx.rutas.push(texto);
      if (ctx.ceder) await new Promise((resolver) => setImmediate(resolver));
      ctx.storage.push({
        url: texto,
        body,
        contentType: config?.headers?.["Content-Type"] || "",
        upsert: config?.headers?.["x-upsert"] || "",
      });
      return { status: 200, data: {} };
    }
    if (texto.includes("/storage/v1/object/archivos/")) {
      ctx.archivos.push(texto);
      return { status: 200, data: {} };
    }
    if (texto.includes("/rest/v1/mensajes")) {
      ctx.mensajes.push(body);
      return {
        data: [
          {
            id: "mensaje-1",
            whatsapp_message_id: body.whatsapp_message_id,
            imagen_url: body.imagen_url,
            creado_en: "2026-12-02T00:00:00.000Z",
          },
        ],
      };
    }
    if (texto.includes("/rest/v1/conversaciones")) {
      return { data: [{ id: "conv-1" }] };
    }
    throw new Error("POST no esperado");
  };
  axios.patch = async () => ({ data: [] });
  axios.head = async () => {
    throw new Error("HEAD no esperado");
  };
}

function restaurarAxios() {
  axios.get = axiosGet;
  axios.post = axiosPost;
  axios.patch = axiosPatch;
  axios.head = axiosHead;
}

function opcionesDe(extra = {}) {
  return {
    usuarioId: USUARIO_A,
    conexionWhatsappId: CONEXION_A,
    strictConexionWhatsappId: true,
    ...extra,
  };
}

async function enviar(numero, tipo, url, opciones) {
  return enviarMediaWhatsApp(numero, tipo, url, "pie", opcionesDe(opciones));
}

function enlaceMeta(tipo) {
  const body = ctx.meta[ctx.meta.length - 1];
  assert.ok(body, "Meta no recibió el mensaje");
  if (tipo === "image") return body.image.link;
  if (tipo === "video") return body.video.link;
  if (tipo === "audio") return body.audio.link;
  if (tipo === "document") return body.document.link;
  throw new Error("tipo meta desconocido");
}

function assertCopia(tipoCarpeta, extension, identidad = {}) {
  const usuario = identidad.usuarioId || USUARIO_A;
  const conexion = identidad.conexionWhatsappId || CONEXION_A;
  const telefono = identidad.clienteNumero || TEL_A;
  const marca = `/conversations-media/${usuario}/${conexion}/${telefono}/${tipoCarpeta}/saliente/`;
  const url = ctx.mensajes[ctx.mensajes.length - 1].imagen_url;
  assert.ok(url.includes(marca), url);
  assert.ok(url.endsWith(`.${extension}`), url);
  assert.ok(!url.includes("/archivos/"));
  assert.strictEqual(enlaceMeta(tipoCarpeta === "images" ? "image" : tipoCarpeta === "videos" ? "video" : tipoCarpeta === "audios" ? "audio" : "document"), url);
  assert.strictEqual(ctx.archivos.length, 0);
  assert.ok(ctx.storage.some((item) => item.url.includes(marca)));
  return url;
}

async function testContenidoCuatroTipos() {
  const casos = [
    ["image", "images", "jpg", "image/jpeg", `${BASE}/storage/v1/object/public/flujos-media/imagenes/${USUARIO_A}/foto.jpg`],
    ["video", "videos", "mp4", "video/mp4", `${BASE}/storage/v1/object/public/flujos-media/videos/${USUARIO_A}/clip.mp4`],
    ["audio", "audios", "mp3", "audio/mpeg", `${BASE}/storage/v1/object/public/flujos-media/audios/${USUARIO_A}/nota.mp3`],
    ["document", "documents", "pdf", "application/pdf", `${BASE}/storage/v1/object/public/flujos-media/documentos/${USUARIO_A}/archivo.pdf`],
  ];
  for (const [tipo, carpeta, ext, mime, url] of casos) {
    reiniciar({ mime, buffer: Buffer.from(tipo) });
    const row = await enviar(TEL_A, tipo, url);
    assert.ok(row && row.whatsapp_message_id);
    assertCopia(carpeta, ext);
    assert.strictEqual(ctx.storage[ctx.storage.length - 1].contentType, mime === "audio/mpeg" ? "audio/mpeg" : mime);
  }
  const flujo = leer("services/flowService.js");
  assert.ok(flujo.includes('enviarMediaWhatsApp(numero, "image"'));
  assert.ok(flujo.includes('enviarMediaWhatsApp(numero, "video"'));
  assert.ok(flujo.includes('enviarMediaWhatsApp(numero, "audio"'));
  assert.ok(flujo.includes('enviarMediaWhatsApp(numero, "document"'));
  ok("1-4. Contenido guarda imagen, video, audio y documento en saliente");
}

async function testOpenAI() {
  reiniciar({ mime: "image/jpeg", buffer: Buffer.from("biblioteca") });
  const url = `${BASE}/storage/v1/object/public/flujos-media/imagenes/${USUARIO_A}/biblioteca.jpg`;
  await enviar(TEL_A, "image", url);
  assertCopia("images", "jpg");
  const agente = leer("services/openaiAgentService.js");
  assert.ok(agente.includes("enviarMediaWhatsApp("));
  assert.ok(agente.includes('"image"'));
  assert.ok(!agente.includes('enviarMediaWhatsApp(\n        numeroCanon,\n        "video"'));
  ok("5. La imagen de la biblioteca OpenAI queda en conversations-media");
}

async function testSeguimientoV2() {
  reiniciar({ mime: "image/jpeg", buffer: Buffer.from("segv2") });
  const url = `${BASE}/storage/v1/object/public/seguimiento-v2-media/${USUARIO_A}/${CONEXION_A}/2026/12/origen.jpg`;
  await enviar(TEL_A, "image", url, {
    origen: "seguimiento_v2",
    seguimientoV2Id: "seg-v2-1",
    contenidoInbox: "Oferta",
  });
  const copia = assertCopia("images", "jpg");
  assert.ok(!copia.includes("/segv2/"));
  assert.ok(ctx.storage.every((item) => !item.url.includes("/archivos/") && !item.url.includes("segv2")));
  assert.strictEqual(ctx.mensajes[ctx.mensajes.length - 1].contenido, "Oferta");
  const sender = leer("services/seguimientoV2/seguimientoV2Sender.js");
  assert.ok(!sender.includes("asegurarCopiaConversacionSeguimientoV2"));
  assert.ok(!sender.includes("/segv2/"));
  ok("6. Seguimiento V2 crea una sola copia en conversations-media y no abre segv2");
}

async function testRemarketing() {
  reiniciar({ mime: "video/mp4", buffer: Buffer.from("rm") });
  const url = `${BASE}/storage/v1/object/public/rm24h-media/rm24h/test-campana.mp4`;
  await enviar(TEL_A, "video", url, { origin: "remarketing24h" });
  assertCopia("videos", "mp4");
  const contenidos = leer("services/remarketing24h/rm24hContenidos.js");
  assert.ok(contenidos.includes('enviarMediaWhatsApp('));
  assert.ok(contenidos.includes('"audio"'));
  assert.ok(contenidos.includes('"video"'));
  assert.ok(contenidos.includes('"document"'));
  ok("7. Remarketing 24h queda copiado por el envío central");
}

async function testMiniFlujo() {
  reiniciar({ mime: "audio/ogg", buffer: Buffer.from("ogg") });
  const url = `${BASE}/storage/v1/object/public/rm24h-media/rm24h/test-nota.ogg`;
  await enviar(TEL_A, "audio", url, { origin: "remarketing_mini_flow" });
  assertCopia("audios", "ogg");
  const mini = leer("services/remarketing24h/rmMiniFlowRuntime.js");
  assert.ok(mini.includes("enviarContenidosRemarketing(ctx.numero, lista, opciones)"));
  ok("8. El mini-flujo de remarketing usa el mismo envío y queda copiado");
}

async function testSeguimientoV1() {
  reiniciar({ mime: "application/pdf", buffer: Buffer.from("%PDF") });
  const url = `${BASE}/storage/v1/object/public/archivos/whatsapp/${USUARIO_A}/paso.pdf`;
  await enviar(TEL_A, "document", url, {
    origen: "seguimiento",
    seguimientoId: "seg-v1-1",
  });
  assertCopia("documents", "pdf");
  const v1 = leer("services/seguimiento/executeSeguimiento.js");
  assert.ok(v1.includes('enviarMediaWhatsApp(item.cliente_numero, "audio"'));
  assert.ok(v1.includes('"image"'));
  assert.ok(v1.includes('"document"'));
  assert.ok(v1.includes('"video"'));
  ok("9. Seguimiento CRM V1 copia la multimedia que realmente envía");
}

async function testInboxNoDuplica() {
  const url =
    `${BASE}/storage/v1/object/public/conversations-media/` +
    `${USUARIO_A}/${CONEXION_A}/${TEL_A}/images/saliente/${UUID_REUSO}.jpg`;
  reiniciar({ mime: "image/jpeg", buffer: Buffer.from("inbox") });
  await enviar(TEL_A, "image", url, { enlaceInboxListo: true });
  assert.strictEqual(ctx.storage.length, 0);
  assert.strictEqual(ctx.mediaGets, 0);
  assert.strictEqual(ctx.archivos.length, 0);
  assert.strictEqual(enlaceMeta("image"), url);
  assert.strictEqual(ctx.mensajes[ctx.mensajes.length - 1].imagen_url, url);
  ok("10. El Inbox no genera una segunda copia");
}

async function testReutilizaUrlPropia() {
  const url =
    `${BASE}/storage/v1/object/public/conversations-media/` +
    `${USUARIO_A}/${CONEXION_A}/${TEL_A}/videos/saliente/${UUID_REUSO}.mp4`;
  reiniciar({ mime: "video/mp4", buffer: Buffer.from("ya-esta") });
  await enviar(TEL_A, "video", url);
  assert.strictEqual(ctx.storage.length, 0);
  assert.strictEqual(ctx.mediaGets, 0);
  assert.strictEqual(enlaceMeta("video"), url);
  ok("11. Una URL saliente de la misma conversación se reutiliza");
}

async function testFalloDeSubidaEnviaOriginal() {
  reiniciar({
    mime: "video/mp4",
    buffer: Buffer.from("video"),
    fallarStorage: true,
  });
  const url = `${BASE}/storage/v1/object/public/flujos-media/videos/${USUARIO_A}/clip.mp4`;
  const row = await enviar(TEL_A, "video", url);
  assert.ok(row);
  assert.strictEqual(ctx.storage.length, 0);
  assert.strictEqual(enlaceMeta("video"), url);
  assert.strictEqual(ctx.mensajes[ctx.mensajes.length - 1].imagen_url, url);
  ok("12. Si falla la subida, se envía y se registra la URL original");
}

async function testSinIdentidadNoInventaRuta() {
  reiniciar({ mime: "video/mp4", buffer: Buffer.from("video") });
  const url = `${BASE}/storage/v1/object/public/flujos-media/videos/${USUARIO_A}/clip.mp4`;
  const row = await enviarMediaWhatsApp(TEL_A, "video", url, "pie", {});
  assert.ok(row);
  assert.strictEqual(ctx.storage.length, 0);
  assert.strictEqual(ctx.mediaGets, 0);
  assert.strictEqual(enlaceMeta("video"), url);
  assert.strictEqual(ctx.mensajes[ctx.mensajes.length - 1].imagen_url, url);
  ok("13. Sin conexión válida no se crea ruta y el envío actual sigue");
}

async function testWebpSeConvierte() {
  const webp = await sharp({
    create: { width: 4, height: 4, channels: 3, background: { r: 20, g: 40, b: 60 } },
  })
    .webp()
    .toBuffer();
  reiniciar({ mime: "image/webp", buffer: webp });
  const url = `${BASE}/storage/v1/object/public/flujos-media/imagenes/${USUARIO_A}/promo.webp`;
  await enviar(TEL_A, "image", url);
  const copia = assertCopia("images", "jpg");
  assert.strictEqual(ctx.storage[0].contentType, "image/jpeg");
  assert.ok(!copia.endsWith(".webp"));
  ok("14-15. El WebP se convierte a JPEG y el historial guarda la URL enviada");
}

async function testNoMezclaConversaciones() {
  reiniciar({ mime: "application/pdf", buffer: Buffer.from("%PDF-A") });
  await enviar(TEL_A, "document", `${BASE}/storage/v1/object/public/flujos-media/documentos/a.pdf`);
  const urlA = ctx.mensajes[0].imagen_url;
  reiniciar({ mime: "application/pdf", buffer: Buffer.from("%PDF-B") });
  await enviar(TEL_B, "document", `${BASE}/storage/v1/object/public/flujos-media/documentos/b.pdf`, {
    usuarioId: USUARIO_B,
    conexionWhatsappId: CONEXION_B,
  });
  const urlB = ctx.mensajes[0].imagen_url;
  assert.ok(urlA.includes(`/${USUARIO_A}/${CONEXION_A}/${TEL_A}/documents/saliente/`));
  assert.ok(urlB.includes(`/${USUARIO_B}/${CONEXION_B}/${TEL_B}/documents/saliente/`));
  assert.ok(!urlA.includes(USUARIO_B) && !urlA.includes(TEL_B));
  assert.ok(!urlB.includes(USUARIO_A) && !urlB.includes(TEL_A));
  assert.notStrictEqual(urlA, urlB);
  ok("16. No se mezclan usuario, conexión ni teléfono");
}

async function testPptxYTamanoYUrlAjena() {
  reiniciar({
    mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    buffer: Buffer.from("pptx"),
  });
  await enviar(
    TEL_A,
    "document",
    `${BASE}/storage/v1/object/public/flujos-media/documentos/${USUARIO_A}/deck.pptx`
  );
  assertCopia("documents", "pptx");
  assert.strictEqual(
    ctx.storage[0].contentType,
    "application/vnd.openxmlformats-officedocument.presentationml.presentation"
  );

  let subidasGrandes = 0;
  const grande = await asegurarCopiaSalienteConversacion(
    {
      url: `${BASE}/storage/v1/object/public/flujos-media/documentos/grande.pdf`,
      tipoApi: "document",
      usuarioId: USUARIO_A,
      conexionWhatsappId: CONEXION_A,
      clienteNumero: TEL_A,
    },
    {
      descargar: async () => ({
        buffer: Buffer.alloc(LIMITE_DOCUMENTO_BYTES + 1),
        mimetype: "application/pdf",
      }),
      subirMediaConversacion: async () => {
        subidasGrandes += 1;
        return { bucket: "conversations-media", url: "https://no" };
      },
    }
  );
  assert.strictEqual(grande.url, null);
  assert.strictEqual(subidasGrandes, 0);

  const ajena =
    `${BASE}/storage/v1/object/public/conversations-media/` +
    `${USUARIO_B}/${CONEXION_B}/${TEL_B}/documents/saliente/${UUID_REUSO}.pdf`;
  let subioPara = null;
  const propia = await asegurarCopiaSalienteConversacion(
    {
      url: ajena,
      tipoApi: "document",
      usuarioId: USUARIO_A,
      conexionWhatsappId: CONEXION_A,
      clienteNumero: TEL_A,
    },
    {
      descargar: async () => ({ buffer: Buffer.from("%PDF"), mimetype: "application/pdf" }),
      crearUuid: () => UUID_REUSO,
      supabaseUrl: BASE,
      supabaseKey: "test-key",
      cliente: {
        async post(urlPost) {
          subioPara = urlPost;
          return { status: 200 };
        },
      },
    }
  );
  assert.ok(propia.url.includes(`/${USUARIO_A}/${CONEXION_A}/${TEL_A}/documents/saliente/`));
  assert.ok(!propia.url.includes(USUARIO_B));
  assert.ok(String(subioPara).includes(`/${USUARIO_A}/${CONEXION_A}/${TEL_A}/`));

  let postsExe = 0;
  const exe = await asegurarCopiaSalienteConversacion(
    {
      url: `${BASE}/storage/v1/object/public/flujos-media/documentos/virus.exe`,
      tipoApi: "document",
      usuarioId: USUARIO_A,
      conexionWhatsappId: CONEXION_A,
      clienteNumero: TEL_A,
    },
    {
      descargar: async () => ({
        buffer: Buffer.from("MZ"),
        mimetype: "application/octet-stream",
      }),
      supabaseUrl: BASE,
      supabaseKey: "test-key",
      cliente: {
        async post() {
          postsExe += 1;
          return { status: 200 };
        },
      },
    }
  );
  assert.strictEqual(exe.url, null);
  assert.strictEqual(postsExe, 0);
  ok("PPTX se conserva, el exceso de tamaño no se sube y una URL ajena no se reutiliza");
}

function assertEnvioOriginal(tipo, url, row) {
  assert.ok(row && row.whatsapp_message_id, "el envío se interrumpió");
  assert.strictEqual(enlaceMeta(tipo), url);
  assert.strictEqual(ctx.mensajes[ctx.mensajes.length - 1].imagen_url, url);
  assert.strictEqual(ctx.archivos.length, 0);
  assert.ok(!url.includes("whatsapp-meta"));
  assert.ok(!enlaceMeta(tipo).includes("/conversations-media/"));
}

async function testFalloDeCopiaConservaOriginalSinRehost() {
  const webp = await sharp({
    create: { width: 4, height: 4, channels: 3, background: { r: 10, g: 20, b: 30 } },
  })
    .webp()
    .toBuffer();
  const imagen = `${BASE}/storage/v1/object/public/flujos-media/imagenes/${USUARIO_A}/promo.webp`;

  reiniciar({
    mime: "image/webp",
    buffer: webp,
    descargasFallidas: 1,
  });
  assertEnvioOriginal("image", imagen, await enviar(TEL_A, "image", imagen));
  assert.strictEqual(ctx.intentosStorage, 0);
  assert.strictEqual(ctx.mediaGets, 1);

  reiniciar({ mime: "image/webp", buffer: Buffer.from("no-es-webp") });
  assertEnvioOriginal("image", imagen, await enviar(TEL_A, "image", imagen));
  assert.strictEqual(ctx.intentosStorage, 0);
  assert.strictEqual(ctx.mediaGets, 1);

  reiniciar({ mime: "image/webp", buffer: webp, fallarStorage: true });
  assertEnvioOriginal("image", imagen, await enviar(TEL_A, "image", imagen));
  assert.strictEqual(ctx.intentosStorage, 1);
  assert.strictEqual(ctx.storage.length, 0);

  const medios = [
    ["video", "video/mp4", `${BASE}/storage/v1/object/public/flujos-media/videos/${USUARIO_A}/clip.mp4`],
    ["audio", "audio/mpeg", `${BASE}/storage/v1/object/public/flujos-media/audios/${USUARIO_A}/nota.mp3`],
    ["document", "application/pdf", `${BASE}/storage/v1/object/public/flujos-media/documentos/${USUARIO_A}/archivo.pdf`],
  ];
  for (const [tipo, mime, url] of medios) {
    reiniciar({ mime, buffer: Buffer.from(tipo), descargasFallidas: 1 });
    assertEnvioOriginal(tipo, url, await enviar(TEL_A, tipo, url));
    assert.strictEqual(ctx.intentosStorage, 0);

    reiniciar({ mime, buffer: Buffer.from(tipo), fallarStorage: true });
    assertEnvioOriginal(tipo, url, await enviar(TEL_A, tipo, url));
    assert.strictEqual(ctx.intentosStorage, 1);
    assert.strictEqual(ctx.storage.length, 0);
  }

  reiniciar({ mime: "image/jpeg", buffer: Buffer.from("jpeg-listo") });
  const jpeg = `${BASE}/storage/v1/object/public/flujos-media/imagenes/${USUARIO_A}/foto.jpg`;
  const row = await enviar(TEL_A, "image", jpeg);
  assert.ok(row && row.whatsapp_message_id);
  const copia = assertCopia("images", "jpg");
  assert.ok(copia.includes("/conversations-media/"));
  assert.strictEqual(ctx.archivos.length, 0);
  ok("si la copia falla, Meta recibe la URL original y no hay rehost; si funciona, recibe conversations-media");
}

function uuidDe(buffer, tipo, extra = {}) {
  return uuidCopiaSalienteDeterminista(
    {
      usuarioId: extra.usuarioId || USUARIO_A,
      conexionWhatsappId: extra.conexionWhatsappId || CONEXION_A,
      clienteNumero: extra.clienteNumero || TEL_A,
    },
    tipo,
    sha256Contenido(buffer)
  );
}

function paramsCopia(url, tipo) {
  return {
    url,
    tipoApi: tipo,
    usuarioId: USUARIO_A,
    conexionWhatsappId: CONEXION_A,
    clienteNumero: TEL_A,
  };
}

async function testDeduplicacionSha256() {
  const pdf = Buffer.from("%PDF-1.4 mismo-archivo");
  const urlPdf = `${BASE}/storage/v1/object/public/flujos-media/documentos/${USUARIO_A}/archivo.pdf`;
  const uuidPdf = uuidDe(pdf, "document");
  assert.strictEqual(uuidPdf, uuidDe(pdf, "document"));
  assert.match(uuidPdf, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.notStrictEqual(uuidPdf, uuidDe(pdf, "document", { clienteNumero: TEL_B }));
  assert.notStrictEqual(uuidPdf, uuidDe(Buffer.from("%PDF-otro"), "document"));

  reiniciar({ mime: "application/pdf", buffer: pdf });
  const primera = await enviar(TEL_A, "document", urlPdf);
  const segunda = await enviar(TEL_A, "document", urlPdf);
  assert.ok(primera && primera.whatsapp_message_id);
  assert.ok(segunda && segunda.whatsapp_message_id);
  assert.strictEqual(ctx.storage.length, 1);
  assert.strictEqual(ctx.intentosStorage, 2);
  assert.strictEqual(ctx.storage[0].upsert, "false");
  assert.strictEqual(ctx.mensajes[0].imagen_url, ctx.mensajes[1].imagen_url);
  assert.ok(ctx.mensajes[0].imagen_url.endsWith(`/${uuidPdf}.pdf`));
  assert.strictEqual(enlaceMeta("document"), ctx.mensajes[1].imagen_url);
  assert.strictEqual(ctx.archivos.length, 0);

  const webp = await sharp({
    create: { width: 4, height: 4, channels: 3, background: { r: 9, g: 8, b: 7 } },
  })
    .webp()
    .toBuffer();
  const uuidWebp = uuidDe(webp, "image");
  reiniciar({ mime: "image/webp", buffer: webp });
  await enviar(TEL_A, "image", `${BASE}/flujos-media/nodo-a/promo.webp`);
  await enviar(TEL_A, "image", `${BASE}/flujos-media/nodo-b/promo.webp`);
  assert.strictEqual(ctx.storage.length, 1);
  assert.strictEqual(ctx.storage[0].contentType, "image/jpeg");
  assert.ok(!ctx.storage[0].body.equals(webp));
  assert.strictEqual(ctx.storage[0].body[0], 0xff);
  const uuidDelJpeg = uuidCopiaSalienteDeterminista(
    {
      usuarioId: USUARIO_A,
      conexionWhatsappId: CONEXION_A,
      clienteNumero: TEL_A,
    },
    "image",
    sha256Contenido(ctx.storage[0].body)
  );
  assert.notStrictEqual(uuidDelJpeg, uuidWebp);
  assert.ok(ctx.mensajes[0].imagen_url.endsWith(`/${uuidWebp}.jpg`));
  assert.strictEqual(ctx.mensajes[1].imagen_url, ctx.mensajes[0].imagen_url);
  assert.strictEqual(ctx.archivos.length, 0);

  reiniciar({ mime: "application/pdf", buffer: pdf });
  await enviar(TEL_A, "document", urlPdf);
  const copiaClienteA = ctx.mensajes[0].imagen_url;
  reiniciar({ mime: "application/pdf", buffer: pdf });
  await enviar(TEL_B, "document", urlPdf);
  const copiaClienteB = ctx.mensajes[0].imagen_url;
  assert.notStrictEqual(copiaClienteA, copiaClienteB);
  assert.ok(copiaClienteA.includes(`/${USUARIO_A}/${CONEXION_A}/${TEL_A}/documents/saliente/${uuidPdf}.pdf`));
  assert.ok(
    copiaClienteB.includes(
      `/${USUARIO_A}/${CONEXION_A}/${TEL_B}/documents/saliente/${uuidDe(pdf, "document", { clienteNumero: TEL_B })}.pdf`
    )
  );

  reiniciar({ mime: "application/pdf", buffer: pdf });
  await enviar(TEL_A, "document", urlPdf, { conexionWhatsappId: CONEXION_B });
  const copiaLineaB = ctx.mensajes[0].imagen_url;
  assert.notStrictEqual(copiaLineaB, copiaClienteA);
  assert.ok(
    copiaLineaB.includes(
      `/${USUARIO_A}/${CONEXION_B}/${TEL_A}/documents/saliente/${uuidDe(pdf, "document", { conexionWhatsappId: CONEXION_B })}.pdf`
    )
  );

  const jpeg = Buffer.from("jpeg-mismo-contenido");
  reiniciar({ mime: "image/jpeg", buffer: jpeg });
  await enviar(TEL_A, "image", "https://cdn.example.com/foto.jpg?token=aaa");
  await enviar(TEL_A, "image", "https://cdn.example.com/object/sign/flujos-media/foto.jpg?token=bbb");
  assert.strictEqual(ctx.storage.length, 1);
  assert.strictEqual(ctx.mensajes[0].imagen_url, ctx.mensajes[1].imagen_url);
  assert.ok(ctx.mensajes[0].imagen_url.endsWith(`/${uuidDe(jpeg, "image")}.jpg`));
  assert.ok(!ctx.mensajes[0].imagen_url.includes("token="));

  reiniciar({ mime: "application/pdf", buffer: Buffer.from("pdf-uno") });
  await enviar(TEL_A, "document", urlPdf);
  const nombreUno = ctx.mensajes[0].imagen_url;
  reiniciar({ mime: "application/pdf", buffer: Buffer.from("pdf-dos") });
  await enviar(TEL_A, "document", urlPdf);
  const nombreDos = ctx.mensajes[0].imagen_url;
  assert.notStrictEqual(nombreUno, nombreDos);
  assert.ok(nombreUno.endsWith(`/${uuidDe(Buffer.from("pdf-uno"), "document")}.pdf`));
  assert.ok(nombreDos.endsWith(`/${uuidDe(Buffer.from("pdf-dos"), "document")}.pdf`));

  reiniciar({ mime: "application/pdf", buffer: Buffer.from("version-1") });
  await enviar(TEL_A, "document", urlPdf);
  ctx.buffer = Buffer.from("version-2");
  await enviar(TEL_A, "document", urlPdf);
  assert.strictEqual(ctx.storage.length, 2);
  assert.notStrictEqual(ctx.mensajes[0].imagen_url, ctx.mensajes[1].imagen_url);
  assert.ok(ctx.mensajes[0].imagen_url.endsWith(`/${uuidDe(Buffer.from("version-1"), "document")}.pdf`));
  assert.ok(ctx.mensajes[1].imagen_url.endsWith(`/${uuidDe(Buffer.from("version-2"), "document")}.pdf`));

  reiniciar({ mime: "application/pdf", buffer: pdf, ceder: true });
  const paralelos = await Promise.all([
    enviar(TEL_A, "document", urlPdf),
    enviar(TEL_A, "document", urlPdf),
  ]);
  assert.ok(paralelos[0] && paralelos[1]);
  assert.strictEqual(ctx.storage.length, 1);
  assert.strictEqual(ctx.intentosStorage, 2);
  assert.strictEqual(ctx.mensajes[0].imagen_url, ctx.mensajes[1].imagen_url);
  assert.ok(ctx.mensajes[0].imagen_url.endsWith(`/${uuidPdf}.pdf`));

  reiniciar({ mime: "application/pdf", buffer: pdf, descargasFallidas: 1 });
  assertEnvioOriginal("document", urlPdf, await enviar(TEL_A, "document", urlPdf));
  assert.strictEqual(ctx.intentosStorage, 0);

  let subidasHash = 0;
  const hashRoto = await asegurarCopiaSalienteConversacion(paramsCopia(urlPdf, "document"), {
    descargar: async () => ({ buffer: pdf, mimetype: "application/pdf" }),
    sha256Contenido() {
      throw new Error("hash roto");
    },
    subirMediaConversacion: async () => {
      subidasHash += 1;
      return { bucket: "conversations-media", url: "https://no.example/copia.pdf" };
    },
  });
  assert.strictEqual(hashRoto.url, null);
  assert.strictEqual(hashRoto.reutilizada, false);
  assert.strictEqual(subidasHash, 0);

  reiniciar({
    mime: "application/pdf",
    buffer: pdf,
    fallarStorage: true,
    falloStatus: 500,
  });
  assertEnvioOriginal("document", urlPdf, await enviar(TEL_A, "document", urlPdf));
  assert.strictEqual(ctx.storage.length, 0);
  assert.strictEqual(ctx.intentosStorage, 1);

  let postsDistinto = 0;
  const noEs409 = await asegurarCopiaSalienteConversacion(paramsCopia(urlPdf, "document"), {
    descargar: async () => ({ buffer: pdf, mimetype: "application/pdf" }),
    supabaseUrl: BASE,
    supabaseKey: "test-key",
    cliente: {
      async post(urlPost, _body, config) {
        postsDistinto += 1;
        assert.strictEqual(config.headers["x-upsert"], "false");
        assert.ok(urlPost.includes(`/${uuidPdf}.pdf`));
        const err = new Error("already exists");
        err.response = { status: 500, data: { message: "already exists" } };
        throw err;
      },
    },
  });
  assert.strictEqual(noEs409.url, null);
  assert.strictEqual(postsDistinto, 1);

  const inyectado = await asegurarCopiaSalienteConversacion(paramsCopia(urlPdf, "document"), {
    descargar: async () => ({ buffer: pdf, mimetype: "application/pdf" }),
    crearUuid: () => UUID_REUSO,
    supabaseUrl: BASE,
    supabaseKey: "test-key",
    cliente: {
      async post(urlPost) {
        assert.ok(urlPost.includes(`/${UUID_REUSO}.pdf`));
        assert.ok(!urlPost.includes(`/${uuidPdf}.pdf`));
        const err = new Error("already exists");
        err.response = { status: 409, data: { message: "The resource already exists" } };
        throw err;
      },
    },
  });
  assert.strictEqual(inyectado.url, null);
  ok("el mismo archivo se reutiliza por SHA-256; otro contenido, cliente o conexión crea otra copia");
}

async function main() {
  instalarAxios();
  try {
    await testContenidoCuatroTipos();
    await testOpenAI();
    await testSeguimientoV2();
    await testRemarketing();
    await testMiniFlujo();
    await testSeguimientoV1();
    await testInboxNoDuplica();
    await testReutilizaUrlPropia();
    await testFalloDeSubidaEnviaOriginal();
    await testFalloDeCopiaConservaOriginalSinRehost();
    await testDeduplicacionSha256();
    await testSinIdentidadNoInventaRuta();
    await testWebpSeConvierte();
    await testNoMezclaConversaciones();
    await testPptxYTamanoYUrlAjena();
    console.log(`\n${passed} pruebas ok`);
  } finally {
    restaurarAxios();
  }
}

main().catch((err) => {
  restaurarAxios();
  console.error(err);
  process.exit(1);
});
