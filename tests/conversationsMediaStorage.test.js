/**
 * Bucket conversations-media: ruta, MIME y subida sin red.
 * Ejecutar: node tests/conversationsMediaStorage.test.js
 */
const assert = require("assert");
const { randomUUID } = require("crypto");
const {
  BUCKET_CONVERSATIONS_MEDIA,
  LIMITE_BUCKET_BYTES,
  construirRutaConversacionMedia,
  subirMediaConversacion,
} = require("../services/conversationsMediaStorage");

const USUARIO = "11111111-1111-4111-8111-111111111111";
const CONEXION = "22222222-2222-4222-8222-222222222222";
const NUMERO = "59170000000";
const UUID_FIJO = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

let passed = 0;
function ok(nombre) {
  passed += 1;
  console.log("ok", nombre);
}

function pedido(extra = {}) {
  return {
    buffer: Buffer.from("archivo"),
    mimetype: "image/png",
    tipo: "images",
    direccion: "entrante",
    usuarioId: USUARIO,
    conexionWhatsappId: CONEXION,
    clienteNumero: NUMERO,
    maxBytes: 2 * 1024 * 1024,
    ...extra,
  };
}

function deps(extra = {}) {
  return {
    supabaseUrl: "https://proj.supabase.co",
    supabaseKey: "test-key",
    crearUuid: () => UUID_FIJO,
    cliente: {
      async post() {
        return { status: 200 };
      },
    },
    ...extra,
  };
}

function testRutaValida() {
  const destino = construirRutaConversacionMedia(pedido(), { crearUuid: () => UUID_FIJO });
  assert.strictEqual(
    destino.ruta,
    `${USUARIO}/${CONEXION}/${NUMERO}/images/entrante/${UUID_FIJO}.png`
  );
  assert.strictEqual(destino.mimetype, "image/png");
  assert.ok(!destino.ruta.includes("archivos"));
  ok("la ruta válida separa usuario, conexión, número, tipo y dirección");
}

function testCincoTiposYDosDirecciones() {
  const casos = [
    ["images", "image/jpeg", "jpg"],
    ["videos", "video/mp4", "mp4"],
    ["audios", "audio/ogg", "ogg"],
    ["documents", "application/pdf", "pdf"],
    ["stickers", "image/webp", "webp"],
  ];
  for (const [tipo, mime, ext] of casos) {
    for (const direccion of ["entrante", "saliente"]) {
      const destino = construirRutaConversacionMedia(
        pedido({ tipo, mimetype: mime, direccion }),
        { crearUuid: () => UUID_FIJO }
      );
      assert.strictEqual(destino.tipo, tipo);
      assert.strictEqual(destino.direccion, direccion);
      assert.ok(destino.ruta.endsWith(`/${tipo}/${direccion}/${UUID_FIJO}.${ext}`));
    }
  }
  ok("los cinco tipos y las dos direcciones quedan en su carpeta");
}

function testIdentificadoresInvalidos() {
  const invalidos = [
    [{ usuarioId: "" }, "USUARIO_INVALIDO"],
    [{ usuarioId: "a/b" }, "USUARIO_INVALIDO"],
    [{ usuarioId: "../otro" }, "USUARIO_INVALIDO"],
    [{ usuarioId: "x".repeat(81) }, "USUARIO_INVALIDO"],
    [{ conexionWhatsappId: "" }, "CONEXION_INVALIDA"],
    [{ conexionWhatsappId: "con espacio" }, "CONEXION_INVALIDA"],
    [{ clienteNumero: "" }, "NUMERO_INVALIDO"],
    [{ clienteNumero: "59170000a" }, "NUMERO_INVALIDO"],
    [{ clienteNumero: "1234567" }, "NUMERO_INVALIDO"],
    [{ clienteNumero: "1".repeat(21) }, "NUMERO_INVALIDO"],
    [{ tipo: "imagenes" }, "TIPO_INVALIDO"],
    [{ direccion: "incoming" }, "DIRECCION_INVALIDA"],
  ];
  for (const [extra, codigo] of invalidos) {
    assert.throws(
      () => construirRutaConversacionMedia(pedido(extra), { crearUuid: () => UUID_FIJO }),
      (err) => err.codigo === codigo
    );
  }
  ok("rechaza id vacío, número con letras o longitud incorrecta y tipo ajeno");
}

function testMimeYExtension() {
  assert.throws(
    () =>
      construirRutaConversacionMedia(
        pedido({ tipo: "videos", mimetype: "image/png", extension: "mp4", nombreArchivo: "clip.mp4" }),
        { crearUuid: () => UUID_FIJO }
      ),
    (err) => err.codigo === "MIME_INCOMPATIBLE"
  );
  const destino = construirRutaConversacionMedia(
    pedido({
      mimetype: "image/webp",
      extension: "exe",
      nombreArchivo: "virus.exe",
      ruta: "archivos/whatsapp/secreto.jpg",
    }),
    { crearUuid: () => UUID_FIJO }
  );
  assert.ok(destino.ruta.endsWith(`/${UUID_FIJO}.webp`));
  assert.ok(!destino.ruta.includes("virus"));
  assert.ok(!destino.ruta.includes("exe"));
  assert.ok(!destino.ruta.includes("secreto"));
  assert.ok(!destino.ruta.includes("archivos"));
  ok("la extensión sale del MIME y se ignora el nombre o la ruta del cliente");
}

function testUuidUnico() {
  const a = construirRutaConversacionMedia(pedido());
  const b = construirRutaConversacionMedia(pedido());
  assert.notStrictEqual(a.archivo, b.archivo);
  assert.match(a.archivo, /^[0-9a-f-]{36}\.png$/i);
  assert.match(b.archivo, /^[0-9a-f-]{36}\.png$/i);
  assert.notStrictEqual(randomUUID(), randomUUID());
  ok("cada archivo recibe un UUID distinto generado en el servidor");
}

async function testSubidaSinFallback() {
  const llamadas = [];
  const resultado = await subirMediaConversacion(
    pedido({
      ruta: "archivos/whatsapp/u/nota.jpg",
      bucket: "archivos",
      extension: "jpg",
      nombreArchivo: "nota.jpg",
    }),
    deps({
      cliente: {
        async post(url, body, config) {
          llamadas.push({ url, body, config });
          return { status: 200 };
        },
      },
    })
  );
  assert.strictEqual(llamadas.length, 1);
  assert.ok(llamadas[0].url.includes(`/storage/v1/object/${BUCKET_CONVERSATIONS_MEDIA}/`));
  assert.ok(!llamadas[0].url.includes("/archivos/"));
  assert.ok(!llamadas[0].url.includes("flujos-media"));
  assert.strictEqual(llamadas[0].config.headers["x-upsert"], "false");
  assert.strictEqual(llamadas[0].config.headers["Content-Type"], "image/png");
  assert.strictEqual(resultado.bucket, BUCKET_CONVERSATIONS_MEDIA);
  assert.strictEqual(resultado.tipo, "images");
  assert.strictEqual(resultado.mimetype, "image/png");
  assert.ok(resultado.url.startsWith(`https://proj.supabase.co/storage/v1/object/public/${BUCKET_CONVERSATIONS_MEDIA}/`));
  assert.ok(resultado.url.endsWith(`/${UUID_FIJO}.png`));
  assert.ok(!resultado.url.includes("nota.jpg"));
  assert.strictEqual(resultado.ruta, `${USUARIO}/${CONEXION}/${NUMERO}/images/entrante/${UUID_FIJO}.png`);
  ok("la subida usa conversations-media, x-upsert false y no cae en archivos");
}

async function testNoSubeSiFaltaIdentificador() {
  let intentos = 0;
  await assert.rejects(
    () =>
      subirMediaConversacion(pedido({ conexionWhatsappId: null }), deps({
        cliente: {
          async post() {
            intentos += 1;
            return { status: 200 };
          },
        },
      })),
    (err) => err.codigo === "CONEXION_INVALIDA"
  );
  assert.strictEqual(intentos, 0);
  ok("sin conexión no hay subida ni ruta alternativa");
}

async function testRespetaTopeDelLlamadorYDelBucket() {
  let intentos = 0;
  const cliente = {
    async post() {
      intentos += 1;
      return { status: 200 };
    },
  };
  await assert.rejects(
    () =>
      subirMediaConversacion(
        pedido({ buffer: Buffer.alloc(2 * 1024 * 1024 + 1), maxBytes: 2 * 1024 * 1024 }),
        deps({ cliente })
      ),
    (err) => err.codigo === "ARCHIVO_DEMASIADO_GRANDE"
  );
  const grande = Buffer.alloc(LIMITE_BUCKET_BYTES + 1);
  await assert.rejects(
    () => subirMediaConversacion(pedido({ buffer: grande, maxBytes: 20 * 1024 * 1024 }), deps({ cliente })),
    (err) => err.codigo === "ARCHIVO_DEMASIADO_GRANDE"
  );
  assert.strictEqual(intentos, 0);
  await subirMediaConversacion(
    pedido({ buffer: Buffer.alloc(101), maxBytes: 20 * 1024 * 1024 }),
    deps({ cliente })
  );
  assert.strictEqual(intentos, 1);
  ok("no supera el límite de quien llama ni los 16 MB del bucket");
}

async function testBucketAusenteNoReintenta() {
  let intentos = 0;
  await assert.rejects(
    () =>
      subirMediaConversacion(pedido(), deps({
        cliente: {
          async post(url) {
            intentos += 1;
            assert.ok(url.includes(`/object/${BUCKET_CONVERSATIONS_MEDIA}/`));
            const err = new Error("Bucket not found");
            err.response = { status: 404, data: { message: "Bucket not found" } };
            throw err;
          },
        },
      })),
    (err) => err.codigo === "BUCKET_AUSENTE"
  );
  assert.strictEqual(intentos, 1);
  ok("si falta el bucket, el error queda visible y no reintenta en otro");
}

async function main() {
  testRutaValida();
  testCincoTiposYDosDirecciones();
  testIdentificadoresInvalidos();
  testMimeYExtension();
  testUuidUnico();
  await testSubidaSinFallback();
  await testNoSubeSiFaltaIdentificador();
  await testRespetaTopeDelLlamadorYDelBucket();
  await testBucketAusenteNoReintenta();
  console.log(`conversationsMediaStorage: ${passed} pruebas ok`);
}

main();
