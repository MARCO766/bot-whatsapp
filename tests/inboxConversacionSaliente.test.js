/**
 * Multimedia saliente del Inbox hacia conversations-media.
 * No llama a Meta ni a Supabase.
 * Ejecutar: node tests/inboxConversacionSaliente.test.js
 */
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const {
  LIMITE_IMAGEN_BYTES,
  LIMITE_VIDEO_BYTES,
  LIMITE_INBOX_BYTES,
  LIMITE_AUDIO_SALIDA_BYTES,
} = require("../services/mediaRamLimits");
const {
  handleInboxResponder,
  subirMediaSalienteInbox,
  subirYEnviarMediaSalienteInbox,
} = require("../routes/flows");

const USUARIO_A = "11111111-1111-4111-8111-111111111111";
const USUARIO_B = "22222222-2222-4222-8222-222222222222";
const CONEXION_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CONEXION_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const NUMERO_A = "59170000000";
const NUMERO_B = "59171111111";
const UUID_FIJO = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const URL_VIEJA =
  "https://proj.supabase.co/storage/v1/object/public/archivos/whatsapp/" +
  USUARIO_A +
  "/171000-imagen.jpg";

let passed = 0;
function ok(nombre) {
  passed += 1;
  console.log("ok", nombre);
}

function deps(cliente, extra = {}) {
  return {
    supabaseUrl: "https://proj.supabase.co",
    supabaseKey: "test-key",
    crearUuid: () => UUID_FIJO,
    cliente,
    buscarConexion: async (conexionId, usuarioId) => ({
      id: conexionId,
      usuario_id: usuarioId,
    }),
    ...extra,
  };
}

function clienteOk(llamadas) {
  return {
    async post(url, body, config) {
      llamadas.push({ url, body, config });
      return { status: 200 };
    },
  };
}

function pedido(extra = {}) {
  return {
    buffer: Buffer.from("archivo"),
    mimetype: "image/jpeg",
    tipo: "images",
    tipoWhatsApp: "image",
    maxBytes: LIMITE_IMAGEN_BYTES,
    usuarioSesion: USUARIO_A,
    conexionId: CONEXION_A,
    clienteNumero: NUMERO_A,
    numero: NUMERO_A,
    caption: "hola",
    originalname: "foto.png",
    ruta: "archivos/whatsapp/evil.jpg",
    ...extra,
  };
}

async function testTiposSalientes() {
  const casos = [
    ["images", "image/jpeg", "jpg", "image", LIMITE_IMAGEN_BYTES],
    ["videos", "video/mp4", "mp4", "video", LIMITE_VIDEO_BYTES],
    ["audios", "audio/mpeg", "mp3", "audio", LIMITE_AUDIO_SALIDA_BYTES],
    ["documents", "application/pdf", "pdf", "document", LIMITE_INBOX_BYTES],
  ];
  for (const [tipo, mime, ext, tipoWhatsApp, maxBytes] of casos) {
    const llamadas = [];
    const envios = [];
    const url = await subirYEnviarMediaSalienteInbox(
      pedido({
        buffer: Buffer.from(tipo),
        mimetype: mime,
        tipo,
        tipoWhatsApp,
        maxBytes,
      }),
      deps(clienteOk(llamadas), {
        enviarMedia: async (numero, tipoEnvio, urlEnvio, _caption, opciones) => {
          envios.push({ numero, tipoEnvio, urlEnvio, opciones });
          return { id: "mensaje-1" };
        },
      })
    );
    assert.strictEqual(llamadas.length, 1);
    assert.strictEqual(llamadas[0].config.headers["x-upsert"], "false");
    assert.strictEqual(llamadas[0].config.headers["Content-Type"], mime);
    assert.ok(llamadas[0].url.includes("/storage/v1/object/conversations-media/"));
    assert.ok(!llamadas[0].url.includes("/archivos/"));
    assert.ok(!llamadas[0].url.includes("evil.jpg"));
    assert.ok(!llamadas[0].url.includes("foto.png"));
    const ruta = `/${USUARIO_A}/${CONEXION_A}/${NUMERO_A}/${tipo}/saliente/${UUID_FIJO}.${ext}`;
    assert.ok(url.includes(ruta));
    assert.ok(url.startsWith("https://proj.supabase.co/storage/v1/object/public/conversations-media/"));
    assert.ok(!url.includes("/entrante/"));
    assert.strictEqual(envios.length, 1);
    assert.strictEqual(envios[0].numero, NUMERO_A);
    assert.strictEqual(envios[0].tipoEnvio, tipoWhatsApp);
    assert.strictEqual(envios[0].urlEnvio, url);
    if (tipoWhatsApp === "image") {
      assert.strictEqual(envios[0].opciones.enlaceInboxListo, true);
    } else {
      assert.strictEqual(envios[0].opciones.enlaceInboxListo, undefined);
    }
  }
  ok("imagen, video, audio y documento salen por conversations-media");
}

async function testSeparaHilos() {
  const llamadas = [];
  const a = await subirMediaSalienteInbox(
    pedido(),
    deps(clienteOk(llamadas))
  );
  const b = await subirMediaSalienteInbox(
    pedido({
      usuarioSesion: USUARIO_B,
      conexionId: CONEXION_B,
      clienteNumero: NUMERO_B,
      numero: NUMERO_B,
    }),
    deps(clienteOk(llamadas))
  );
  assert.ok(a.url.includes(`/${USUARIO_A}/${CONEXION_A}/${NUMERO_A}/images/saliente/`));
  assert.ok(b.url.includes(`/${USUARIO_B}/${CONEXION_B}/${NUMERO_B}/images/saliente/`));
  assert.ok(!a.url.includes(USUARIO_B));
  assert.ok(!b.url.includes(NUMERO_A));
  ok("cada archivo queda en su usuario, conexión y teléfono");
}

async function testIdentidadInvalida() {
  let posts = 0;
  const cliente = {
    async post() {
      posts += 1;
      return { status: 200 };
    },
  };
  const casos = [
    pedido({ usuarioSesion: "" }),
    pedido({ conexionId: "" }),
    pedido({ clienteNumero: "" }),
    pedido({ clienteNumero: "5917abc" }),
    pedido({ clienteNumero: "123" }),
    pedido({ clienteNumero: "no-es-un-id-de-cliente" }),
  ];
  for (const caso of casos) {
    await assert.rejects(() => subirMediaSalienteInbox(caso, deps(cliente)), (error) => {
      assert.strictEqual(error.codigo, "IDENTIDAD_INVALIDA");
      return true;
    });
  }
  await assert.rejects(
    () =>
      subirMediaSalienteInbox(
        pedido(),
        deps(cliente, {
          buscarConexion: async () => null,
        })
      ),
    (error) => {
      assert.strictEqual(error.codigo, "CONEXION_AJENA");
      return true;
    }
  );
  await assert.rejects(
    () =>
      subirMediaSalienteInbox(
        pedido(),
        deps(cliente, {
          buscarConexion: async () => ({ id: CONEXION_B, usuario_id: USUARIO_B }),
        })
      ),
    (error) => {
      assert.strictEqual(error.codigo, "CONEXION_AJENA");
      return true;
    }
  );
  assert.strictEqual(posts, 0);
  ok("sin usuario, conexión o teléfono válido no sube");
}

async function testLimites() {
  const casos = [
    ["images", "image/jpeg", LIMITE_IMAGEN_BYTES],
    ["videos", "video/mp4", LIMITE_VIDEO_BYTES],
    ["audios", "audio/mpeg", LIMITE_AUDIO_SALIDA_BYTES],
    ["documents", "application/pdf", LIMITE_INBOX_BYTES],
  ];
  let posts = 0;
  const cliente = {
    async post() {
      posts += 1;
      return { status: 200 };
    },
  };
  for (const [tipo, mime, maxBytes] of casos) {
    await assert.rejects(
      () =>
        subirMediaSalienteInbox(
          pedido({
            buffer: Buffer.alloc(maxBytes + 1),
            mimetype: mime,
            tipo,
            maxBytes,
          }),
          deps(cliente)
        ),
      (error) => {
        assert.strictEqual(error.codigo, "ARCHIVO_DEMASIADO_GRANDE");
        return true;
      }
    );
  }
  assert.strictEqual(posts, 0);
  const exacto = [];
  const url = await subirMediaSalienteInbox(
    pedido({ buffer: Buffer.alloc(LIMITE_IMAGEN_BYTES) }),
    deps(clienteOk(exacto))
  );
  assert.strictEqual(exacto.length, 1);
  assert.ok(url.url.includes("/conversations-media/"));
  ok("un archivo sobre el límite del Inbox no se sube");
}

function respuestaHttp() {
  return {
    codigo: null,
    mensaje: null,
    cuerpo: null,
    status(codigo) {
      this.codigo = codigo;
      return this;
    },
    json(cuerpo) {
      this.cuerpo = cuerpo;
      return this;
    },
    send(mensaje) {
      this.mensaje = mensaje;
      return this;
    },
  };
}

function peticionInbox(file) {
  return {
    body: {
      numero: NUMERO_A,
      respuesta: "pie",
      conexion_whatsapp_id: CONEXION_A,
    },
    file,
    session: { usuario: { id: USUARIO_A } },
    get() {
      return "";
    },
  };
}

async function testMimeNoAdmitido() {
  const casos = [
    ["images", "image/svg+xml"],
    ["videos", "video/x-msvideo"],
    ["audios", "audio/amr"],
    ["documents", "application/zip"],
  ];
  let posts = 0;
  const cliente = {
    async post() {
      posts += 1;
      return { status: 200 };
    },
  };
  for (const [tipo, mime] of casos) {
    await assert.rejects(
      () =>
        subirMediaSalienteInbox(
          pedido({
            mimetype: mime,
            tipo,
            maxBytes: LIMITE_INBOX_BYTES,
          }),
          deps(cliente)
        ),
      (error) => {
        assert.strictEqual(error.codigo, "MIME_INCOMPATIBLE");
        return true;
      }
    );
  }
  assert.strictEqual(posts, 0);

  const texto = respuestaHttp();
  await handleInboxResponder(
    peticionInbox({
      mimetype: "text/plain",
      size: 4,
      buffer: Buffer.from("hola"),
      originalname: "nota.txt",
    }),
    texto
  );
  assert.strictEqual(texto.mensaje, "❌ Archivo no permitido");

  const webm = respuestaHttp();
  await handleInboxResponder(
    peticionInbox({
      mimetype: "video/webm",
      size: 4,
      buffer: Buffer.from("webm"),
      originalname: "clip.webm",
    }),
    webm
  );
  assert.strictEqual(webm.mensaje, "❌ El video debe ser MP4 (video/mp4)");
  ok("un MIME no admitido no se sube");
}

async function testFalloStorageNoEnvia() {
  let posts = 0;
  let envios = 0;
  await assert.rejects(
    () =>
      subirYEnviarMediaSalienteInbox(
        pedido(),
        deps(
          {
            async post(url) {
              posts += 1;
              assert.ok(url.includes("/conversations-media/"));
              assert.ok(!url.includes("/archivos/"));
              const err = new Error("fallo");
              err.response = { status: 500, data: { message: "storage down" } };
              throw err;
            },
          },
          {
            enviarMedia: async () => {
              envios += 1;
            },
          }
        )
      )
  );
  assert.strictEqual(posts, 1);
  assert.strictEqual(envios, 0);
  ok("si Storage falla, no hay envío ni fallback a archivos");
}

function testTextoYUrlsAntiguas() {
  const flows = fs.readFileSync(path.join(__dirname, "../routes/flows.js"), "utf8");
  const soloTexto = flows.slice(flows.indexOf("SOLO TEXTO"), flows.indexOf("ARCHIVO"));
  assert.ok(soloTexto.includes("enviarTextoWhatsApp"));
  assert.ok(!soloTexto.includes("subirMediaConversacion"));
  assert.ok(!soloTexto.includes("subirYEnviarMediaSalienteInbox"));
  assert.ok(flows.includes("deps.enviarSaliente || subirYEnviarMediaSalienteInbox"));
  assert.strictEqual(flows.split("await enviarSaliente(").length - 1, 1);
  assert.ok(flows.includes('direccion: "saliente"'));
  assert.ok(!flows.includes("/storage/v1/object/archivos/"));
  assert.ok(!flows.includes("/storage/v1/object/public/archivos/"));
  assert.strictEqual(URL_VIEJA.includes("/archivos/whatsapp/"), true);
  assert.ok(!URL_VIEJA.includes("conversations-media"));
  ok("el texto no sube archivos y las URLs antiguas no se reescriben");
}

async function main() {
  await testTiposSalientes();
  await testSeparaHilos();
  await testIdentidadInvalida();
  await testLimites();
  await testMimeNoAdmitido();
  await testFalloStorageNoEnvia();
  testTextoYUrlsAntiguas();
  console.log(`inboxConversacionSaliente: ${passed} pruebas ok`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
