/**
 * Fase 4 — última comprobación de Remarketing inmediatamente antes del POST a Meta,
 * y copia propia de Seguimiento V2 restaurada.
 * Sin SQL, sin Meta real y sin red. Ejecutar: node tests/precioRemarketingFase4.test.js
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
const { enviarSeguimientoV2 } = require("../services/seguimientoV2/seguimientoV2Sender");
const { enviarTextoWhatsApp } = require("../services/whatsappService");
const {
  FAMILIA_REMARKETING,
  FAMILIA_SEGUIMIENTO_CRM_V2,
  ESTADOS_SEGUIMIENTO_V2,
} = require("../services/seguimientoV2/constants");

const axiosGet = axios.get;
const axiosPost = axios.post;
const axiosPatch = axios.patch;
const axiosHead = axios.head;

const BASE = "https://proj.supabase.co";
const USER = "11111111-1111-4111-8111-111111111111";
const NUM = "591700111";
const CONN = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const FLUJO = "ffffffff-ffff-4fff-8fff-ffffffffffff";
const RUN = "2026-12-06T12:00:00.000Z";
const VISITA = "2026-12-06T11:00:00.000Z";
const RAIZ = path.join(__dirname, "..");

const eventos = [];
let jpeg = Buffer.alloc(0);
let cuerposMeta = [];
let lecturasCrm = 0;

let passed = 0;
function ok(nombre) {
  passed += 1;
  console.log("✅", nombre);
}

function instalarAxios() {
  axios.get = async (url) => {
    const texto = String(url);
    if (texto.includes("/rest/v1/conexiones_whatsapp")) {
      eventos.push("credenciales");
      return {
        data: [
          {
            id: CONN,
            token: "tok-linea",
            phone_id: "phone-linea",
            activo: true,
            nombre: "Linea",
          },
        ],
        headers: {},
      };
    }
    if (texto.includes("/rest/v1/mensajes")) {
      eventos.push("ventana");
      return { data: [], headers: {} };
    }
    if (texto.includes("/rest/v1/conversaciones")) {
      return { data: [{ id: "conv-1" }], headers: {} };
    }
    if (texto.includes("/rest/v1/seguimientos_v2")) {
      const idMatch = texto.match(/id=eq\.([^&]+)/);
      return {
        data: [
          {
            id: idMatch ? decodeURIComponent(idMatch[1]) : "seg-v2",
            usuario_id: USER,
            cliente_numero: NUM,
            conexion_whatsapp_id: CONN,
            familia: FAMILIA_SEGUIMIENTO_CRM_V2,
            flujo_id: FLUJO,
            estado: ESTADOS_SEGUIMIENTO_V2.PROCESANDO,
            run_at: RUN,
          },
        ],
        headers: {},
      };
    }
    if (texto.includes("/rest/v1/flow_sessions")) {
      return {
        data: [
          {
            id: "sesion-fase4",
            usuario_id: USER,
            cliente_numero: NUM,
            conexion_whatsapp_id: CONN,
            flujo_id: FLUJO,
            status: "active",
            current_node_id: "nodo-fase4",
            started_at: VISITA,
          },
        ],
        headers: {},
      };
    }
    if (texto.includes("/rest/v1/crm_conversiones")) {
      lecturasCrm += 1;
      return { data: [], headers: {} };
    }
    if (texto.includes("/storage/v1/object/")) {
      eventos.push("descarga:" + texto);
      return {
        status: 200,
        data: jpeg,
        headers: { "content-type": "image/jpeg" },
      };
    }
    return { data: [], headers: {} };
  };

  axios.post = async (url, body) => {
    const texto = String(url);
    if (texto.includes("graph.facebook.com")) {
      eventos.push("post_meta");
      cuerposMeta.push(body);
      return { data: { messages: [{ id: "wamid.fase4" }] } };
    }
    if (texto.includes("/storage/v1/object/conversations-media/")) {
      eventos.push("copia_central");
      return { status: 200, data: {} };
    }
    if (texto.includes("/rest/v1/mensajes")) {
      eventos.push("inbox");
      return {
        data: [
          {
            id: "mensaje-1",
            whatsapp_message_id: body.whatsapp_message_id,
            creado_en: "2026-12-07T00:00:00.000Z",
          },
        ],
      };
    }
    if (texto.includes("/rest/v1/conversaciones")) {
      return { data: [{ id: "conv-nueva" }] };
    }
    throw new Error("POST no esperado " + texto);
  };

  axios.patch = async () => ({ data: [] });
  axios.head = async () => ({ status: 404, headers: {} });
}

function restaurarAxios() {
  axios.get = axiosGet;
  axios.post = axiosPost;
  axios.patch = axiosPatch;
  axios.head = axiosHead;
}

function limpiar() {
  eventos.length = 0;
  cuerposMeta = [];
  lecturasCrm = 0;
}

function registro(extra = {}) {
  return {
    id: "seg-rm-fase4",
    usuario_id: USER,
    cliente_numero: NUM,
    conexion_whatsapp_id: CONN,
    familia: FAMILIA_REMARKETING,
    estado: ESTADOS_SEGUIMIENTO_V2.PROCESANDO,
    run_at: RUN,
    tipo: "texto",
    contenido: "Oferta remarketing",
    campana_id: "camp-rm",
    paso_index: 0,
    ...extra,
  };
}

function depsBase(extra = {}) {
  return {
    existeMensajePorSeguimientoV2Id: async () => null,
    resolverConexionV2: async () => ({ id: CONN, phone_id: "phone-linea", token: "tok-linea" }),
    evaluarVentana24hSeguimientoV2: async () => ({ permitir: true, motivo: null }),
    ...extra,
  };
}

function conversionVigente() {
  return {
    id: "conv-final",
    usuario_id: USER,
    cliente_numero: NUM,
    conexion_whatsapp_id: CONN,
    creado_en: RUN,
  };
}

function assertSinPost() {
  assert.ok(!eventos.includes("post_meta"));
  assert.strictEqual(cuerposMeta.length, 0);
}

function puertaPegadaAlPost(fragmento) {
  const marca = "await aplicarComprobacionRemarketingInmediata(opcionesEnvio);";
  const inicio = fragmento.indexOf(marca);
  assert.ok(inicio >= 0);
  const despues = fragmento.slice(inicio + marca.length);
  const post = despues.indexOf("axios.post(");
  assert.ok(post > 0);
  assert.strictEqual(despues.slice(0, post).replace(/\s+/g, " ").trim(), "const respuestaMeta = await");
  assert.ok(despues.slice(post, post + 220).includes("graph.facebook.com"));
}

async function main() {
  jpeg = await sharp({
    create: { width: 8, height: 8, channels: 3, background: { r: 20, g: 40, b: 60 } },
  })
    .jpeg()
    .toBuffer();
  instalarAxios();

  const wa = fs.readFileSync(path.join(RAIZ, "services/whatsappService.js"), "utf8");
  const sender = fs.readFileSync(
    path.join(RAIZ, "services/seguimientoV2/seguimientoV2Sender.js"),
    "utf8"
  );
  const textoFn = wa.slice(
    wa.indexOf("async function enviarTextoWhatsApp"),
    wa.indexOf("function normalizarNumeroWhatsApp")
  );
  const mediaFn = wa.slice(
    wa.indexOf("async function enviarMediaWhatsApp"),
    wa.indexOf("async function enviarBotonesWhatsApp")
  );
  const botonesFn = wa.slice(wa.indexOf("async function enviarBotonesWhatsApp"));
  puertaPegadaAlPost(textoFn);
  puertaPegadaAlPost(mediaFn);
  assert.ok(botonesFn.includes("axios.post("));
  assert.ok(!botonesFn.includes("aplicarComprobacionRemarketingInmediata"));
  assert.ok(wa.includes('if (typeof comprobar !== "function") return;'));
  assert.ok(sender.includes("asegurarCopiaConversacionSeguimientoV2"));
  assert.ok(sender.includes("/segv2/"));
  assert.ok(sender.includes("comprobarRemarketingAntesDelPost"));
  assert.ok(sender.includes("Esta puerta no cubre esa carrera"));
  ok("0. La comprobación queda pegada al POST de texto y de multimedia, y no al de botones");

  limpiar();
  let busquedas = 0;
  let cancelaciones = 0;
  const itemTexto = registro();
  const bloqueadoTexto = await enviarSeguimientoV2(itemTexto, {
    deps: depsBase({
      obtenerPorId: async () => ({ ...itemTexto }),
      buscarConversionesRemarketing: async () => {
        busquedas += 1;
        if (busquedas === 1) return null;
        eventos.push("puerta_final");
        return conversionVigente();
      },
      cancelarRemarketingSiProcesando: async () => {
        cancelaciones += 1;
        return { estado: "cancelado" };
      },
    }),
  });
  assert.strictEqual(bloqueadoTexto.ok, false);
  assert.strictEqual(bloqueadoTexto.motivo, "conversion_registrada");
  assert.strictEqual(bloqueadoTexto.bloqueadoRemarketing, true);
  assert.strictEqual(busquedas, 2);
  assert.strictEqual(cancelaciones, 1);
  assert.ok(eventos.indexOf("credenciales") < eventos.indexOf("ventana"));
  assert.ok(eventos.indexOf("ventana") < eventos.indexOf("puerta_final"));
  assert.strictEqual(eventos[eventos.length - 1], "puerta_final");
  assertSinPost();
  ok("1. Remarketing texto: la conversión se detecta después de credenciales y ventana, y no hay POST");

  limpiar();
  busquedas = 0;
  cancelaciones = 0;
  const itemMedia = registro({
    id: "seg-rm-media",
    tipo: "imagen",
    contenido: "Oferta",
    media_url: `${BASE}/storage/v1/object/public/seguimiento-v2-media/${USER}/${CONN}/foto.jpg`,
    media_filename: "foto.jpg",
  });
  const bloqueadoMedia = await enviarSeguimientoV2(itemMedia, {
    deps: depsBase({
      obtenerPorId: async () => ({ ...itemMedia, estado: ESTADOS_SEGUIMIENTO_V2.PROCESANDO }),
      buscarConversionesRemarketing: async () => {
        busquedas += 1;
        if (busquedas === 1) return null;
        eventos.push("puerta_final");
        return conversionVigente();
      },
      cancelarRemarketingSiProcesando: async () => {
        cancelaciones += 1;
        return { estado: "cancelado" };
      },
      asegurarCopiaConversacionSeguimientoV2: async () => {
        eventos.push("copia_segv2");
        return {
          lista: true,
          enlaceListo: true,
          publicUrl: `${BASE}/storage/v1/object/public/archivos/whatsapp/${USER}/segv2/${CONN}/${NUM}/abc-foto.jpg`,
        };
      },
    }),
  });
  assert.strictEqual(bloqueadoMedia.ok, false);
  assert.strictEqual(bloqueadoMedia.motivo, "conversion_registrada");
  assert.strictEqual(bloqueadoMedia.bloqueadoRemarketing, true);
  assert.strictEqual(cancelaciones, 1);
  assert.ok(eventos.indexOf("copia_segv2") < eventos.indexOf("copia_central"));
  assert.ok(eventos.indexOf("copia_central") < eventos.indexOf("puerta_final"));
  assert.ok(eventos.some((item) => item.startsWith("descarga:") && item.includes("/segv2/")));
  assert.strictEqual(eventos[eventos.length - 1], "puerta_final");
  assertSinPost();
  ok("2. Remarketing multimedia: la conversión se detecta después de las copias, y no hay POST");

  limpiar();
  busquedas = 0;
  cancelaciones = 0;
  const errorConsulta = await enviarSeguimientoV2(itemTexto, {
    deps: depsBase({
      obtenerPorId: async () => ({ ...itemTexto }),
      buscarConversionesRemarketing: async () => {
        busquedas += 1;
        if (busquedas === 1) return null;
        eventos.push("puerta_final");
        throw new Error("supabase caido");
      },
      cancelarRemarketingSiProcesando: async () => {
        cancelaciones += 1;
        return null;
      },
    }),
  });
  assert.strictEqual(errorConsulta.ok, false);
  assert.strictEqual(errorConsulta.motivo, "comprobacion_remarketing_no_disponible");
  assert.strictEqual(errorConsulta.bloqueadoRemarketing, true);
  assert.strictEqual(cancelaciones, 0);
  assert.strictEqual(busquedas, 2);
  assert.strictEqual(eventos[eventos.length - 1], "puerta_final");
  assertSinPost();
  ok("3. Si la consulta final falla, no hay POST y no se marca el envío como hecho");

  limpiar();
  busquedas = 0;
  let lecturas = 0;
  const cancelado = await enviarSeguimientoV2(itemTexto, {
    deps: depsBase({
      obtenerPorId: async () => {
        lecturas += 1;
        if (lecturas === 1) return { ...itemTexto };
        eventos.push("puerta_final");
        return { ...itemTexto, estado: ESTADOS_SEGUIMIENTO_V2.CANCELADO };
      },
      buscarConversionesRemarketing: async () => {
        busquedas += 1;
        return null;
      },
    }),
  });
  assert.strictEqual(cancelado.ok, false);
  assert.strictEqual(cancelado.motivo, "ya_cancelado");
  assert.strictEqual(cancelado.bloqueadoRemarketing, true);
  assert.strictEqual(lecturas, 2);
  assert.strictEqual(busquedas, 1);
  assert.strictEqual(eventos[eventos.length - 1], "puerta_final");
  assertSinPost();
  ok("4. Si el registro ya no está procesando en la lectura final, no hay POST");

  limpiar();
  busquedas = 0;
  const itemV2 = registro({
    id: "seg-v2-texto",
    familia: FAMILIA_SEGUIMIENTO_CRM_V2,
    contenido: "Hola seguimiento V2",
  });
  const textoV2 = await enviarSeguimientoV2(itemV2, {
    deps: depsBase({
      obtenerPorId: async () => {
        throw new Error("V2 no debe releer la puerta de remarketing");
      },
      buscarConversionesRemarketing: async () => {
        busquedas += 1;
        return { id: "no" };
      },
    }),
  });
  assert.strictEqual(textoV2.ok, true);
  assert.strictEqual(textoV2.metaMessageId, "wamid.fase4");
  assert.strictEqual(busquedas, 0);
  assert.ok(eventos.includes("post_meta"));
  assert.ok(!eventos.includes("puerta_final"));
  assert.strictEqual(cuerposMeta[0].text.body, "Hola seguimiento V2");
  assert.ok(lecturasCrm >= 1);
  ok("5. Seguimiento V2 texto envía si no hay compra de ese alcance y no usa la puerta de remarketing");

  limpiar();
  busquedas = 0;
  let urlRecibidaPorCopia = null;
  const itemV2Media = registro({
    id: "seg-v2-media",
    familia: FAMILIA_SEGUIMIENTO_CRM_V2,
    tipo: "imagen",
    contenido: "Pie V2",
    media_url: `${BASE}/storage/v1/object/public/seguimiento-v2-media/${USER}/${CONN}/origen.jpg`,
    media_filename: "origen.jpg",
  });
  const mediaV2 = await enviarSeguimientoV2(itemV2Media, {
    deps: depsBase({
      buscarConversionesRemarketing: async () => {
        busquedas += 1;
        return { id: "no" };
      },
      asegurarCopiaConversacionSeguimientoV2: async (params) => {
        urlRecibidaPorCopia = params.mediaUrl;
        eventos.push("copia_segv2");
        return {
          lista: true,
          enlaceListo: true,
          publicUrl: `${BASE}/storage/v1/object/public/archivos/whatsapp/${USER}/segv2/${CONN}/${NUM}/abc-origen.jpg`,
        };
      },
    }),
  });
  assert.strictEqual(mediaV2.ok, true);
  assert.strictEqual(busquedas, 0);
  assert.strictEqual(urlRecibidaPorCopia, itemV2Media.media_url);
  assert.ok(eventos.indexOf("copia_segv2") < eventos.indexOf("copia_central"));
  assert.ok(eventos.indexOf("copia_central") < eventos.indexOf("post_meta"));
  assert.ok(eventos.some((item) => item.startsWith("descarga:") && item.includes("/segv2/")));
  assert.ok(lecturasCrm >= 1);
  assert.ok(!eventos.includes("puerta_final"));
  const enlace = cuerposMeta[0].image.link;
  assert.ok(enlace.includes("/conversations-media/"));
  assert.ok(!enlace.includes("/segv2/"));
  ok("6-7. Seguimiento V2 multimedia conserva su copia segv2 y la copia central, y sí hace POST");

  limpiar();
  const directo = await enviarTextoWhatsApp(NUM, "mensaje de flujo", {
    usuarioId: USER,
    conexionWhatsappId: CONN,
    strictConexionWhatsappId: true,
  });
  assert.ok(directo);
  assert.ok(eventos.includes("post_meta"));
  assert.strictEqual(cuerposMeta[0].text.body, "mensaje de flujo");
  ok("8. Un mensaje sin la puerta de Remarketing sigue llegando a Meta");

  console.log("\n" + passed + " grupos OK");
}

main()
  .catch((err) => {
    console.error("❌", err);
    process.exitCode = 1;
  })
  .finally(() => {
    restaurarAxios();
  });
