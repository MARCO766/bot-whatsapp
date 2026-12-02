/**
 * Bucket flujos-media: clasificación, ruta por usuario y separación de buckets.
 * No abre red ni escribe en Supabase.
 * Ejecutar: node tests/flujosMediaStorage.test.js
 */
const assert = require("assert");
const fs = require("fs");
const path = require("path");

const {
  BUCKET_FLUJOS_MEDIA,
  clasificarTipoPorMime,
  extensionParaGuardar,
  construirRutaFlujoMedia,
  subirMediaFlujo,
} = require("../services/flujosMediaStorage");
const { mergeFlowDataForSave } = require("../services/flujosVersionService");

const USUARIO_A = "11111111-1111-4111-8111-111111111111";
const USUARIO_B = "22222222-2222-4222-8222-222222222222";
const RAIZ = path.join(__dirname, "..");

let passed = 0;
function ok(nombre) {
  passed += 1;
  console.log("ok", nombre);
}

function leer(rel) {
  return fs.readFileSync(path.join(RAIZ, rel), "utf8");
}

function testClasificacion() {
  assert.strictEqual(clasificarTipoPorMime("image/webp"), "imagen");
  assert.strictEqual(clasificarTipoPorMime("image/jpeg"), "imagen");
  assert.strictEqual(clasificarTipoPorMime("video/mp4"), "video");
  assert.strictEqual(clasificarTipoPorMime("audio/mpeg"), "audio");
  assert.strictEqual(clasificarTipoPorMime("audio/ogg"), "audio");
  assert.strictEqual(clasificarTipoPorMime("application/pdf"), "documento");
  assert.strictEqual(
    clasificarTipoPorMime("application/vnd.openxmlformats-officedocument.wordprocessingml.document"),
    "documento"
  );
  assert.strictEqual(clasificarTipoPorMime("application/octet-stream"), "documento");
  assert.strictEqual(clasificarTipoPorMime(""), "documento");
  ok("el MIME del servidor elige imagen, video, audio o documento");
}

function testNoConfiaEnExtension() {
  const pdfConCaraDeVideo = construirRutaFlujoMedia({
    mimetype: "application/pdf",
    extension: "mp4",
    usuarioId: USUARIO_A,
    nombreArchivo: "informe",
  });
  assert.strictEqual(pdfConCaraDeVideo.carpeta, "documentos");
  assert.ok(pdfConCaraDeVideo.ruta.endsWith(".pdf"));
  assert.ok(pdfConCaraDeVideo.ruta.startsWith(`documentos/${USUARIO_A}/`));

  const videoConCaraDeImagen = construirRutaFlujoMedia({
    mimetype: "video/mp4",
    extension: "jpg",
    usuarioId: USUARIO_A,
    nombreArchivo: "clip",
  });
  assert.strictEqual(videoConCaraDeImagen.carpeta, "videos");
  assert.ok(videoConCaraDeImagen.ruta.endsWith(".mp4"));

  const genericoNombradoJpg = construirRutaFlujoMedia({
    mimetype: "application/octet-stream",
    extension: "jpg",
    usuarioId: USUARIO_A,
    nombreArchivo: "adjunto",
  });
  assert.strictEqual(genericoNombradoJpg.carpeta, "documentos");
  assert.ok(!genericoNombradoJpg.ruta.endsWith(".jpg"));

  assert.strictEqual(extensionParaGuardar("image/webp", "exe"), "webp");
  ok("la extensión del cliente no mueve el archivo de carpeta");
}

function testCarpetasYAislamiento() {
  const casos = [
    ["image/webp", "webp", "imagenes"],
    ["video/mp4", "mp4", "videos"],
    ["audio/mpeg", "mp3", "audios"],
    ["application/pdf", "pdf", "documentos"],
  ];
  for (const [mime, ext, carpeta] of casos) {
    const destino = construirRutaFlujoMedia({
      mimetype: mime,
      extension: ext,
      usuarioId: USUARIO_A,
      nombreArchivo: "archivo",
    });
    assert.strictEqual(destino.carpeta, carpeta);
    assert.strictEqual(destino.ruta.split("/").length, 3);
    assert.ok(destino.ruta.startsWith(`${carpeta}/${USUARIO_A}/`));
    assert.ok(!destino.ruta.includes(USUARIO_B));
  }

  const ajeno = construirRutaFlujoMedia({
    mimetype: "image/png",
    extension: "png",
    usuarioId: USUARIO_B,
    nombreArchivo: "../../" + USUARIO_A + "/secreto",
  });
  assert.ok(ajeno.ruta.startsWith(`imagenes/${USUARIO_B}/`));
  assert.ok(!ajeno.ruta.includes(`${USUARIO_A}/`));
  assert.ok(!ajeno.ruta.includes(".."));

  assert.throws(() => {
    construirRutaFlujoMedia({
      mimetype: "image/png",
      extension: "png",
      usuarioId: "../" + USUARIO_B,
      nombreArchivo: "foto",
    });
  });
  ok("cada archivo queda en la carpeta del tipo y del usuario de la sesión");
}

async function testSubidaSoloAlBucketNuevo() {
  const llamadas = [];
  const resultado = await subirMediaFlujo(
    {
      buffer: Buffer.from("webp"),
      mimetype: "image/webp",
      extension: "png",
      usuarioId: USUARIO_A,
      nombreArchivo: "nodo",
    },
    {
      supabaseUrl: "https://proj.supabase.co",
      supabaseKey: "test-key",
      cliente: {
        async post(url, body, config) {
          llamadas.push({ url, body, config });
          return { status: 200 };
        },
      },
    }
  );

  assert.strictEqual(llamadas.length, 1);
  assert.ok(llamadas[0].url.includes("/storage/v1/object/flujos-media/imagenes/" + USUARIO_A + "/"));
  assert.ok(llamadas[0].url.endsWith(".png"));

  const forzada = await subirMediaFlujo(
    {
      buffer: Buffer.from("webp"),
      mimetype: "image/webp",
      extension: "pdf",
      usuarioId: USUARIO_A,
      nombreArchivo: "nodo",
    },
    {
      supabaseUrl: "https://proj.supabase.co",
      supabaseKey: "test-key",
      cliente: {
        async post(url) {
          assert.ok(url.includes("/flujos-media/imagenes/"));
          assert.ok(url.endsWith(".webp"));
          return { status: 200 };
        },
      },
    }
  );
  assert.ok(forzada.url.endsWith(".webp"));
  assert.ok(!llamadas[0].url.includes("/archivos/"));
  assert.ok(!llamadas[0].url.includes("seguimiento-v2-media"));
  assert.ok(!llamadas[0].url.includes("rm24h-media"));
  assert.strictEqual(llamadas[0].config.headers["x-upsert"], "false");
  assert.strictEqual(llamadas[0].config.headers["Content-Type"], "image/webp");
  assert.strictEqual(resultado.bucket, BUCKET_FLUJOS_MEDIA);
  assert.ok(resultado.url.startsWith("https://proj.supabase.co/storage/v1/object/public/flujos-media/imagenes/"));
  assert.ok(resultado.url.includes("/" + USUARIO_A + "/"));
  ok("la subida nueva apunta a flujos-media y conserva la URL pública");
}

async function testBucketAusenteNoTocaOtros() {
  let intentos = 0;
  await assert.rejects(
    () =>
      subirMediaFlujo(
        {
          buffer: Buffer.from("pdf"),
          mimetype: "application/pdf",
          extension: "pdf",
          usuarioId: USUARIO_A,
        },
        {
          supabaseUrl: "https://proj.supabase.co",
          supabaseKey: "test-key",
          cliente: {
            async post(url) {
              intentos += 1;
              assert.ok(url.includes("/flujos-media/documentos/"));
              const err = new Error("Bucket not found");
              err.response = { status: 404, data: { message: "Bucket not found" } };
              throw err;
            },
          },
        }
      ),
    (err) => err.codigo === "BUCKET_AUSENTE" && err.publico === true
  );
  assert.strictEqual(intentos, 1);
  ok("si falta el bucket, el error es explícito y no reintenta en archivos");
}

function testGuardadoNoReescribeUrls() {
  const vieja =
    "https://proj.supabase.co/storage/v1/object/public/archivos/whatsapp/" +
    USUARIO_A +
    "/171000-vieja.webp";
  const nueva =
    "https://proj.supabase.co/storage/v1/object/public/flujos-media/videos/" +
    USUARIO_A +
    "/nueva.mp4";
  const merged = mergeFlowDataForSave(
    {
      nodos: [{ id: "n1", valor: vieja }],
      conexiones: [{ id: "c1" }],
      macbot_meta: { carpeta: "ventas", etiquetas: ["a"] },
    },
    {
      nodos: [
        {
          id: "n1",
          bloques: [
            { tipo: "imagen", valor: vieja },
            { tipo: "video", valor: nueva },
          ],
        },
      ],
      conexiones: [{ id: "c1" }],
    }
  );
  assert.strictEqual(merged.nodos[0].bloques[0].valor, vieja);
  assert.strictEqual(merged.nodos[0].bloques[1].valor, nueva);
  assert.strictEqual(merged.macbot_meta.carpeta, "ventas");
  assert.deepStrictEqual(merged.macbot_meta.etiquetas, ["a"]);
  ok("guardar un flujo conserva la URL antigua y la URL nueva juntas");
}

function testSeparacionDeBuckets() {
  const flows = leer("routes/flows.js");
  const webhook = leer("routes/webhook.js");
  const whatsapp = leer("services/whatsappService.js");
  const segv2 = leer("services/seguimientoV2/seguimientoV2MediaStorage.js");
  const rm24 = leer("services/rm24hMediaStorage.js");
  const reglas = leer("services/limpiezaMedia/reglas.js");
  const limpieza = leer("services/limpiezaMedia/limpiezaMediaService.js");
  const segv2Front = leer("public/js/builder/seguimiento-v2.js");
  const rmFront = leer("public/js/builder/remarketing-global.js");
  const openai = leer("public/js/builder/openai-agent.js");
  const contenido = leer("public/js/builder/contenido.js");
  const seguimiento = leer("public/js/builder/seguimiento.js");

  assert.strictEqual(flows.split("subirMediaFlujo(").length - 1, 2);
  assert.strictEqual(flows.split("/storage/v1/object/archivos/").length - 1, 0);
  assert.strictEqual(flows.split("/storage/v1/object/public/archivos/").length - 1, 0);
  assert.ok(flows.includes("subirArchivoRm24hMedia"));
  assert.ok(flows.includes("subirMediaConversacion"));
  assert.ok(flows.includes('direccion: "saliente"'));
  assert.ok(!flows.includes("`whatsapp/${req.session.usuario.id}/${nombreArchivo}`"));

  assert.ok(webhook.includes("subirMediaConversacion"));
  assert.ok(!webhook.includes("/storage/v1/object/archivos/"));
  assert.ok(!webhook.includes("flujos-media"));
  assert.ok(whatsapp.includes("/storage/v1/object/archivos/"));
  assert.ok(whatsapp.includes("whatsapp-meta/"));
  assert.ok(!whatsapp.includes("flujos-media"));

  assert.ok(segv2.includes('const BUCKET = "seguimiento-v2-media"'));
  assert.ok(segv2.includes('const BUCKET_COPIA_CONVERSACION = "archivos"'));
  assert.ok(!segv2.includes("flujos-media"));
  assert.ok(rm24.includes('const BUCKET = "rm24h-media"'));
  assert.ok(!rm24.includes("flujos-media"));
  assert.ok(reglas.includes('"seguimiento-v2-media", "rm24h-media"'));
  assert.ok(!reglas.includes("flujos-media"));
  assert.ok(!limpieza.includes("flujos-media"));

  assert.ok(segv2Front.includes('const UPLOAD_ENDPOINT = "/api/seguimiento-v2/upload-media"'));
  assert.ok(rmFront.includes('const RM24H_BUCKET = "rm24h-media"'));
  assert.ok(openai.includes('const UPLOAD_BIBLIOTECA_ENDPOINT = "/subir-imagen-nodo-flujo"'));
  assert.ok(!openai.includes("/api/seguimiento-v2/upload-media"));
  assert.ok(contenido.includes('xhr.open("POST", "/subir-imagen-nodo-flujo")'));
  assert.ok(contenido.includes('fetch("/subir-archivo"'));
  assert.ok(seguimiento.includes('fetch("/subir-archivo"'));
  assert.ok(leer("services/flowService.js").includes("enviarMediaWhatsApp(numero, tipo, url, caption, opEnvio)"));
  assert.ok(!leer("services/flowService.js").includes("flujos-media"));
  ok("inbox, webhook, seguimiento v2, rm24h y la limpieza siguen en sus buckets");
}

async function main() {
  testClasificacion();
  testNoConfiaEnExtension();
  testCarpetasYAislamiento();
  await testSubidaSoloAlBucketNuevo();
  await testBucketAusenteNoTocaOtros();
  testGuardadoNoReescribeUrls();
  testSeparacionDeBuckets();
  console.log(passed + " pruebas ok");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
