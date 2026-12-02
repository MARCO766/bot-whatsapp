/**
 * La imagen JPEG/PNG del Inbox no se copia a archivos/whatsapp-meta.
 * No llama a Meta ni a Supabase.
 * Ejecutar: node tests/inboxImagenSinRehost.test.js
 */
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { LIMITE_IMAGEN_BYTES, LIMITE_INBOX_BYTES } = require("../services/mediaRamLimits");
const {
  enlaceImagenInboxListo,
  elegirUrlImagenEnvio,
} = require("../services/whatsappService");
const {
  handleInboxResponder,
  subirYEnviarMediaSalienteInbox,
} = require("../routes/flows");

const USUARIO = "11111111-1111-4111-8111-111111111111";
const CONEXION = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const NUMERO = "59170000000";
const UUID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const RAIZ =
  "https://proj.supabase.co/storage/v1/object/public/conversations-media/" +
  USUARIO +
  "/" +
  CONEXION +
  "/" +
  NUMERO +
  "/images/saliente/" +
  UUID;
const JPEG = RAIZ + ".jpg";
const PNG = RAIZ + ".png";
const WEBP = RAIZ + ".webp";
const OTRO_BUCKET =
  "https://proj.supabase.co/storage/v1/object/public/archivos/whatsapp-meta/" +
  USUARIO +
  "/171000-imagen.jpg";
const COPIA_REHOST =
  "https://proj.supabase.co/storage/v1/object/public/archivos/whatsapp-meta/" +
  USUARIO +
  "/rehost.jpg";

let passed = 0;
function ok(nombre) {
  passed += 1;
  console.log("ok", nombre);
}

function depsSubida(cliente, extra = {}) {
  return {
    supabaseUrl: "https://proj.supabase.co",
    supabaseKey: "test-key",
    crearUuid: () => UUID,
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
    buffer: Buffer.from("imagen"),
    mimetype: "image/jpeg",
    tipo: "images",
    tipoWhatsApp: "image",
    maxBytes: LIMITE_IMAGEN_BYTES,
    usuarioSesion: USUARIO,
    conexionId: CONEXION,
    clienteNumero: NUMERO,
    numero: NUMERO,
    caption: "pie",
    ...extra,
  };
}

function resolverQueRehostea(estado) {
  return async () => {
    estado.resoluciones += 1;
    estado.rehosts += 1;
    estado.escriturasArchivos += 1;
    return COPIA_REHOST;
  };
}

async function elegir(url, opciones, tipo = "image") {
  const estado = { resoluciones: 0, rehosts: 0, escriturasArchivos: 0 };
  const resultado = await elegirUrlImagenEnvio(url, opciones, {
    tipo,
    resolverLinkImagenWhatsApp: resolverQueRehostea(estado),
  });
  return { resultado, estado };
}

async function testJpegYPngUsanLaUrlOriginal() {
  for (const url of [JPEG, PNG, RAIZ + ".jpeg"]) {
    const { resultado, estado } = await elegir(url, { enlaceInboxListo: true });
    assert.strictEqual(resultado, url);
    assert.strictEqual(estado.resoluciones, 0);
    assert.strictEqual(estado.rehosts, 0);
    assert.strictEqual(estado.escriturasArchivos, 0);
    assert.ok(!resultado.includes("/archivos/"));
  }
  ok("JPEG y PNG del Inbox usan la URL original y no rehostean");
}

async function testConservaElResolvedor() {
  const casos = [
    [OTRO_BUCKET, { enlaceInboxListo: true }, "image"],
    [WEBP, { enlaceInboxListo: true }, "image"],
    [JPEG.replace("https://", "http://"), { enlaceInboxListo: true }, "image"],
    [JPEG + "?token=abc", { enlaceInboxListo: true }, "image"],
    [
      "https://proj.supabase.co/storage/v1/object/sign/conversations-media/a.jpg",
      { enlaceInboxListo: true },
      "image",
    ],
    [JPEG, {}, "image"],
    [JPEG, { enlaceInboxListo: "true" }, "image"],
    [JPEG, { enlaceInboxListo: true }, "document"],
  ];
  for (const [url, opciones, tipo] of casos) {
    const { resultado, estado } = await elegir(url, opciones, tipo);
    assert.strictEqual(estado.resoluciones, 1);
    assert.strictEqual(estado.rehosts, 1);
    assert.strictEqual(resultado, COPIA_REHOST);
  }
  const v2 =
    "https://proj.supabase.co/storage/v1/object/public/archivos/whatsapp/u/segv2/c/n/a.jpg";
  const listo = await elegir(v2, { origen: "seguimiento_v2", segv2EnlaceListo: true });
  assert.strictEqual(listo.resultado, v2);
  assert.strictEqual(listo.estado.rehosts, 0);
  ok("otro bucket, WebP, URL firmada y módulos sin marca conservan el resolvedor");
}

function testOtrosModulosNoTienenLaMarca() {
  const archivos = [
    "services/flowService.js",
    "services/openaiAgentService.js",
    "services/seguimiento/executeSeguimiento.js",
    "services/seguimientoV2/seguimientoV2Sender.js",
    "services/remarketing24h/rm24hContenidos.js",
  ];
  for (const archivo of archivos) {
    const texto = fs.readFileSync(path.join(__dirname, "..", archivo), "utf8");
    assert.ok(!texto.includes("enlaceInboxListo"));
  }
  assert.strictEqual(enlaceImagenInboxListo({ origen: "seguimiento" }, JPEG, "image"), false);
  assert.strictEqual(
    enlaceImagenInboxListo({ origen: "seguimiento_v2", segv2EnlaceListo: true }, JPEG, "image"),
    false
  );
  ok("flujos, agente, seguimientos y remarketing no activan la excepción");
}

async function testLaMarcaSaleDelBackend() {
  const llamadas = [];
  const envios = [];
  await subirYEnviarMediaSalienteInbox(
    pedido({ enlaceInboxListo: false, marcaCliente: true }),
    depsSubida(clienteOk(llamadas), {
      enviarMedia: async (_numero, _tipo, url, _caption, opciones) => {
        envios.push({ url, opciones });
        return { id: "mensaje-1", whatsapp_message_id: "wamid.1" };
      },
    })
  );
  assert.strictEqual(envios.length, 1);
  assert.strictEqual(envios[0].opciones.enlaceInboxListo, true);
  assert.strictEqual(envios[0].opciones.marcaCliente, undefined);
  assert.strictEqual(envios[0].url, JPEG);
  assert.strictEqual(llamadas.length, 1);
  assert.ok(llamadas[0].url.includes("/conversations-media/"));
  assert.ok(!llamadas[0].url.includes("/archivos/"));

  const documentos = [];
  await assert.rejects(
    () =>
      subirYEnviarMediaSalienteInbox(
        pedido({
          tipo: "documents",
          tipoWhatsApp: "document",
          mimetype: "application/pdf",
          maxBytes: LIMITE_INBOX_BYTES,
          enlaceInboxListo: true,
        }),
        depsSubida(clienteOk([]), {
          enviarMedia: async (_numero, _tipo, _url, _caption, opciones) => {
            documentos.push(opciones);
            return false;
          },
        })
      ),
    (error) => {
      assert.strictEqual(error.codigo, "ENVIO_NO_CONFIRMADO");
      return true;
    }
  );
  assert.strictEqual(documentos[0].enlaceInboxListo, undefined);
  ok("la marca la genera el backend y el cliente no la activa");
}

function respuesta() {
  return {
    codigo: null,
    cuerpo: null,
    mensaje: null,
    redirigido: null,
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
    redirect(url) {
      this.redirigido = url;
      return this;
    },
  };
}

function peticion(extra = {}) {
  return {
    body: {
      numero: NUMERO,
      respuesta: "pie",
      conexion_whatsapp_id: CONEXION,
      enlaceInboxListo: true,
      ...extra.body,
    },
    file: {
      mimetype: "image/jpeg",
      size: 32,
      buffer: Buffer.from("jpeg"),
      originalname: "foto.jpg",
    },
    session: { usuario: { id: USUARIO } },
    get(nombre) {
      if (nombre === "X-Inbox-Api") return extra.json ? "1" : "";
      return "";
    },
  };
}

async function testFalloYExitoDeMeta() {
  const fallo = respuesta();
  let registros = 0;
  await handleInboxResponder(peticion({ json: true }), fallo, {
    enviarSaliente: async () => {
      registros += 1;
      const err = new Error("No se pudo enviar la imagen");
      err.codigo = "ENVIO_NO_CONFIRMADO";
      throw err;
    },
  });
  assert.strictEqual(registros, 1);
  assert.strictEqual(fallo.codigo, 502);
  assert.strictEqual(fallo.cuerpo.ok, false);
  assert.strictEqual(fallo.redirigido, null);

  const falloTexto = respuesta();
  await handleInboxResponder(peticion(), falloTexto, {
    enviarSaliente: async () => {
      const err = new Error("No se pudo enviar la imagen");
      err.codigo = "ENVIO_NO_CONFIRMADO";
      throw err;
    },
  });
  assert.strictEqual(falloTexto.mensaje, "❌ No se pudo enviar la imagen");
  assert.strictEqual(falloTexto.redirigido, null);

  const exito = respuesta();
  let pedidos = 0;
  await handleInboxResponder(peticion({ json: true }), exito, {
    enviarSaliente: async (pedidoRecibido) => {
      pedidos += 1;
      assert.strictEqual(pedidoRecibido.enlaceInboxListo, undefined);
      assert.strictEqual(pedidoRecibido.tipoWhatsApp, "image");
      return JPEG;
    },
  });
  assert.strictEqual(pedidos, 1);
  assert.deepStrictEqual(exito.cuerpo, { ok: true, numero: NUMERO });
  assert.notStrictEqual(exito.codigo, 502);

  const llamadas = [];
  const url = await subirYEnviarMediaSalienteInbox(
    pedido(),
    depsSubida(clienteOk(llamadas), {
      enviarMedia: async () => ({ id: "mensaje-1", whatsapp_message_id: "wamid.1" }),
    })
  );
  assert.strictEqual(url, JPEG);
  assert.strictEqual(llamadas.length, 1);
  assert.ok(!llamadas[0].url.includes("whatsapp-meta"));

  await assert.rejects(
    () =>
      subirYEnviarMediaSalienteInbox(
        pedido(),
        depsSubida(clienteOk([]), {
          enviarMedia: async () => false,
        })
      ),
    (error) => {
      assert.strictEqual(error.codigo, "ENVIO_NO_CONFIRMADO");
      return true;
    }
  );
  ok("un fallo de Meta no se informa como éxito y un éxito conserva el envío");
}

async function testTodosLosArchivosConfirmanElEnvio() {
  const casos = [
    ["images", "image/jpeg", "image", "No se pudo enviar la imagen"],
    ["videos", "video/mp4", "video", "No se pudo enviar el video"],
    ["audios", "audio/mpeg", "audio", "No se pudo enviar el audio"],
    ["documents", "application/pdf", "document", "No se pudo enviar el documento"],
  ];
  for (const [tipo, mime, tipoWhatsApp, mensaje] of casos) {
    const postsFallo = [];
    let enviosFallo = 0;
    await assert.rejects(
      () =>
        subirYEnviarMediaSalienteInbox(
          pedido({
            tipo,
            mimetype: mime,
            tipoWhatsApp,
            maxBytes: LIMITE_INBOX_BYTES,
          }),
          depsSubida(clienteOk(postsFallo), {
            enviarMedia: async () => {
              enviosFallo += 1;
              return false;
            },
          })
        ),
      (error) => {
        assert.strictEqual(error.codigo, "ENVIO_NO_CONFIRMADO");
        return true;
      }
    );
    assert.strictEqual(enviosFallo, 1);
    assert.strictEqual(postsFallo.length, 1);
    assert.ok(postsFallo[0].url.includes("/conversations-media/"));
    assert.ok(!postsFallo[0].url.includes("/archivos/"));
    assert.ok(!postsFallo[0].url.includes("/rest/v1/mensajes"));

    const postsExito = [];
    let enviosExito = 0;
    const url = await subirYEnviarMediaSalienteInbox(
      pedido({
        tipo,
        mimetype: mime,
        tipoWhatsApp,
        maxBytes: LIMITE_INBOX_BYTES,
      }),
      depsSubida(clienteOk(postsExito), {
        enviarMedia: async (_numero, tipoEnvio, urlEnvio) => {
          enviosExito += 1;
          assert.strictEqual(tipoEnvio, tipoWhatsApp);
          assert.ok(urlEnvio.includes("/conversations-media/"));
          return { id: "mensaje-" + tipo, whatsapp_message_id: "wamid." + tipo };
        },
      })
    );
    assert.strictEqual(enviosExito, 1);
    assert.strictEqual(postsExito.length, 1);
    assert.ok(url.includes("/object/public/conversations-media/"));
    assert.ok(!url.includes("/archivos/"));

    if (tipoWhatsApp === "audio") continue;
    const peticionTipo = {
      body: {
        numero: NUMERO,
        respuesta: "pie",
        conexion_whatsapp_id: CONEXION,
      },
      file: {
        mimetype: mime,
        size: 32,
        buffer: Buffer.from(tipo),
        originalname: tipo === "documents" ? "archivo.pdf" : "archivo." + mime.split("/")[1],
      },
      session: { usuario: { id: USUARIO } },
      get(nombre) {
        return nombre === "X-Inbox-Api" ? "1" : "";
      },
    };
    const fallo = respuesta();
    await handleInboxResponder(peticionTipo, fallo, {
      enviarSaliente: async () => {
        const err = new Error("No se pudo enviar el archivo");
        err.codigo = "ENVIO_NO_CONFIRMADO";
        throw err;
      },
    });
    assert.strictEqual(fallo.codigo, 502);
    assert.strictEqual(fallo.cuerpo.ok, false);
    assert.strictEqual(fallo.cuerpo.error, mensaje);
    assert.strictEqual(fallo.redirigido, null);

    const exito = respuesta();
    await handleInboxResponder(peticionTipo, exito, {
      enviarSaliente: async () => url,
    });
    assert.deepStrictEqual(exito.cuerpo, { ok: true, numero: NUMERO });
    assert.notStrictEqual(exito.codigo, 502);
  }
  ok("imagen, video, audio y documento no informan éxito si Meta no confirma");
}

function testTextoSinCambio() {
  const flows = fs.readFileSync(path.join(__dirname, "../routes/flows.js"), "utf8");
  const soloTexto = flows.slice(flows.indexOf("SOLO TEXTO"), flows.indexOf("ARCHIVO"));
  assert.ok(soloTexto.includes("enviarTextoWhatsApp"));
  assert.ok(!soloTexto.includes("ENVIO_NO_CONFIRMADO"));
  assert.ok(!soloTexto.includes("enlaceInboxListo"));
  ok("el texto del Inbox no usa la marca ni el control de la imagen");
}

async function main() {
  await testJpegYPngUsanLaUrlOriginal();
  await testConservaElResolvedor();
  testOtrosModulosNoTienenLaMarca();
  await testLaMarcaSaleDelBackend();
  await testFalloYExitoDeMeta();
  await testTodosLosArchivosConfirmanElEnvio();
  testTextoSinCambio();
  console.log(`inboxImagenSinRehost: ${passed} pruebas ok`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
