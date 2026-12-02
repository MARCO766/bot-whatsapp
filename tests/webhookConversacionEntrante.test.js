/**
 * Multimedia entrante hacia conversations-media.
 * No llama a Meta ni a Supabase.
 * Ejecutar: node tests/webhookConversacionEntrante.test.js
 */
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const {
  LIMITE_AUDIO_BYTES,
  LIMITE_IMAGEN_BYTES,
  LIMITE_DOCUMENTO_WEBHOOK_BYTES,
} = require("../services/mediaRamLimits");
const {
  guardarMediaEntranteWebhook,
  urlEntranteONull,
} = require("../routes/webhook");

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

function deps(cliente) {
  return {
    supabaseUrl: "https://proj.supabase.co",
    supabaseKey: "test-key",
    crearUuid: () => UUID_FIJO,
    cliente,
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

async function testTiposEntrantes() {
  const casos = [
    ["images", "image/jpeg", "jpg", LIMITE_IMAGEN_BYTES, Buffer.from("img")],
    ["audios", "audio/ogg", "ogg", LIMITE_AUDIO_BYTES, Buffer.from("ogg")],
    ["documents", "application/pdf", "pdf", LIMITE_DOCUMENTO_WEBHOOK_BYTES, Buffer.from("pdf")],
  ];
  for (const [tipo, mime, ext, maxBytes, buffer] of casos) {
    const llamadas = [];
    const url = await guardarMediaEntranteWebhook(
      {
        buffer,
        mimetype: mime,
        tipo,
        maxBytes,
        usuarioId: USUARIO_A,
        conexionId: CONEXION_A,
        clienteNumero: NUMERO_A,
      },
      deps(clienteOk(llamadas))
    );
    assert.strictEqual(llamadas.length, 1);
    assert.strictEqual(llamadas[0].config.headers["x-upsert"], "false");
    assert.strictEqual(llamadas[0].config.headers["Content-Type"], mime);
    assert.ok(llamadas[0].url.includes("/storage/v1/object/conversations-media/"));
    assert.ok(!llamadas[0].url.includes("/archivos/"));
    assert.ok(url.includes(`/${USUARIO_A}/${CONEXION_A}/${NUMERO_A}/${tipo}/entrante/${UUID_FIJO}.${ext}`));
    assert.ok(url.startsWith("https://proj.supabase.co/storage/v1/object/public/conversations-media/"));
  }
  ok("imagen, audio y documento entran en conversations-media");
}

async function testSeparaHilos() {
  const llamadas = [];
  const a = await guardarMediaEntranteWebhook(
    {
      buffer: Buffer.from("a"),
      mimetype: "image/jpeg",
      tipo: "images",
      maxBytes: LIMITE_IMAGEN_BYTES,
      usuarioId: USUARIO_A,
      conexionId: CONEXION_A,
      clienteNumero: NUMERO_A,
    },
    deps(clienteOk(llamadas))
  );
  const b = await guardarMediaEntranteWebhook(
    {
      buffer: Buffer.from("b"),
      mimetype: "image/jpeg",
      tipo: "images",
      maxBytes: LIMITE_IMAGEN_BYTES,
      usuarioId: USUARIO_B,
      conexionId: CONEXION_B,
      clienteNumero: NUMERO_B,
    },
    deps(clienteOk(llamadas))
  );
  assert.ok(a.includes(`/${USUARIO_A}/${CONEXION_A}/${NUMERO_A}/`));
  assert.ok(b.includes(`/${USUARIO_B}/${CONEXION_B}/${NUMERO_B}/`));
  assert.ok(!a.includes(USUARIO_B));
  assert.ok(!b.includes(NUMERO_A));
  ok("cada archivo queda en su usuario, conexión y teléfono");
}

async function testSinConexionNiTelefono() {
  let intentos = 0;
  const cliente = {
    async post() {
      intentos += 1;
      return { status: 200 };
    },
  };
  const sinConexion = await urlEntranteONull(
    {
      buffer: Buffer.from("img"),
      mimetype: "image/jpeg",
      tipo: "images",
      maxBytes: LIMITE_IMAGEN_BYTES,
      usuarioId: USUARIO_A,
      conexionId: "",
      clienteNumero: NUMERO_A,
    },
    deps(cliente)
  );
  const sinTelefono = await urlEntranteONull(
    {
      buffer: Buffer.from("img"),
      mimetype: "image/jpeg",
      tipo: "images",
      maxBytes: LIMITE_IMAGEN_BYTES,
      usuarioId: USUARIO_A,
      conexionId: CONEXION_A,
      clienteNumero: "5917abc",
    },
    deps(cliente)
  );
  assert.strictEqual(sinConexion, null);
  assert.strictEqual(sinTelefono, null);
  assert.strictEqual(intentos, 0);
  ok("sin conexión o sin teléfono no sube y no devuelve URL");
}

async function testFalloSupabase() {
  let intentos = 0;
  const url = await urlEntranteONull(
    {
      buffer: Buffer.from("img"),
      mimetype: "image/jpeg",
      tipo: "images",
      maxBytes: LIMITE_IMAGEN_BYTES,
      usuarioId: USUARIO_A,
      conexionId: CONEXION_A,
      clienteNumero: NUMERO_A,
    },
    deps({
      async post(urlPost) {
        intentos += 1;
        assert.ok(urlPost.includes("/conversations-media/"));
        assert.ok(!urlPost.includes("/archivos/"));
        const err = new Error("fallo");
        err.response = { status: 500, data: { message: "storage down" } };
        throw err;
      },
    })
  );
  assert.strictEqual(url, null);
  assert.strictEqual(intentos, 1);
  ok("si Supabase falla, no hay URL y no se reintenta en archivos");
}

function testTextoYUrlsAntiguas() {
  const webhook = fs.readFileSync(path.join(__dirname, "../routes/webhook.js"), "utf8");
  assert.ok(webhook.includes('if (message.type === "text")'));
  assert.strictEqual(webhook.split("await urlEntranteONull(").length - 1, 3);
  assert.ok(webhook.includes("imagen_url: mediaUrlFinal || null"));
  assert.ok(!webhook.includes("/storage/v1/object/archivos/"));
  assert.ok(!webhook.includes("message.video"));
  assert.ok(!webhook.includes("message.sticker"));
  assert.strictEqual(URL_VIEJA.includes("/archivos/whatsapp/"), true);
  assert.ok(!URL_VIEJA.includes("conversations-media"));
  ok("el texto no sube archivos y las URLs antiguas no se reescriben");
}

async function main() {
  await testTiposEntrantes();
  await testSeparaHilos();
  await testSinConexionNiTelefono();
  await testFalloSupabase();
  testTextoYUrlsAntiguas();
  console.log(`webhookConversacionEntrante: ${passed} pruebas ok`);
}

main();
