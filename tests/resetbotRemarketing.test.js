/**
 * RESETBOT cancela Remarketing CRM pendiente o en proceso.
 * No abre red ni envía WhatsApp.
 * Ejecutar: node tests/resetbotRemarketing.test.js
 */
const assert = require("assert");
const axios = require("axios");

process.env.SUPABASE_URL = "http://127.0.0.1:54321";
process.env.SUPABASE_SECRET_KEY = "test-key";

const {
  esComandoResetFlujo,
  resetearFlujoLead,
  MENSAJE_CONFIRMACION,
} = require("../services/resetFlujoLeadService");
const {
  cancelarRemarketingPorResetbot,
} = require("../services/seguimientoV2/seguimientoV2CancelOnResetbot");
const { programarRemarketingCrmEnFlujo } = require("../services/remarketingCrm/remarketingCrmService");
const { procesarSeguimientoV2Item } = require("../services/seguimientoV2/seguimientoV2Worker");
const { ultimaPuertaRemarketing } = require("../services/seguimientoV2/seguimientoV2Sender");
const {
  ESTADOS_SEGUIMIENTO_V2,
  FAMILIA_REMARKETING,
  FAMILIA_SEGUIMIENTO_CRM_V2,
} = require("../services/seguimientoV2/constants");

const USUARIO = "11111111-1111-4111-8111-111111111111";
const OTRO_USUARIO = "22222222-2222-4222-8222-222222222222";
const NUMERO = "5215511112222";
const OTRO_NUMERO = "5215500009999";
const CONEXION = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OTRA_CONEXION = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const FLUJO = "flujo-rm";

const axiosGet = axios.get;
const axiosPost = axios.post;
const axiosPatch = axios.patch;
const axiosDelete = axios.delete;

let passed = 0;
let db = [];
let deletes = [];
let patches = [];
let flowPosts = [];

function ok(nombre) {
  passed += 1;
  console.log("ok", nombre);
}

function q(url, key) {
  const match = String(url).match(new RegExp("(?:^|[?&])" + key + "=eq\\.([^&]+)"));
  return match ? decodeURIComponent(match[1]) : null;
}

function estadosDe(url) {
  const texto = String(url);
  const inn = texto.match(/estado=in\.\(([^)]+)\)/);
  if (inn) return inn[1].split(",").map((estado) => decodeURIComponent(estado));
  const eq = q(texto, "estado");
  return eq ? [eq] : null;
}

function mismaClave(url, row) {
  return (
    q(url, "usuario_id") === String(row.usuario_id) &&
    q(url, "cliente_numero") === String(row.cliente_numero) &&
    q(url, "conexion_whatsapp_id") === String(row.conexion_whatsapp_id)
  );
}

function fila(extra) {
  return {
    id: "rm-1",
    usuario_id: USUARIO,
    cliente_numero: NUMERO,
    conexion_whatsapp_id: CONEXION,
    flujo_id: FLUJO,
    nodo_id: "nodo_rm",
    campana_id: "camp-rm",
    familia: FAMILIA_REMARKETING,
    estado: ESTADOS_SEGUIMIENTO_V2.PENDIENTE,
    meta_message_id: null,
    contenido: "Oferta vieja",
    ...extra,
  };
}

function nodoRemarketing(texto) {
  const data = {
    version: 1,
    nodeType: "remarketing_crm",
    cancelarSiResponde: false,
    pasos: [
      {
        pasoId: "paso_1",
        delay: { valor: 1, unidad: "minutos" },
        tipo: "texto",
        contenido: texto,
      },
    ],
  };
  return {
    id: "nodo_rm_nuevo",
    html:
      '<textarea class="remarketing-crm-data">' +
      JSON.stringify(data) +
      "</textarea>",
  };
}

function coincidePatch(url, row) {
  if (String(url).includes("/seguimientos_v2") && !mismaClave(url, row)) return false;
  const familia = q(url, "familia");
  if (familia && row.familia !== familia) return false;
  const campana = q(url, "campana_id");
  if (campana && String(row.campana_id) !== campana) return false;
  const id = q(url, "id");
  if (id && String(row.id) !== id) return false;
  const estados = estadosDe(url);
  if (estados && !estados.includes(String(row.estado))) return false;
  if (String(url).includes("meta_message_id=is.null")) {
    if (row.meta_message_id != null && String(row.meta_message_id).trim() !== "") {
      return false;
    }
  }
  return true;
}

function instalarMock() {
  db = [];
  deletes = [];
  patches = [];
  flowPosts = [];

  axios.get = async (url) => {
    if (!String(url).includes("/seguimientos_v2")) return { data: [] };

    if (String(url).includes("nodo_id=eq.") && String(url).includes("familia=eq.")) {
      const nodo = q(url, "nodo_id");
      const familia = q(url, "familia");
      const flujo = q(url, "flujo_id");
      const estados = estadosDe(url);
      const match = db.filter(
        (row) =>
          mismaClave(url, row) &&
          String(row.nodo_id) === String(nodo) &&
          row.familia === familia &&
          String(row.flujo_id || "") === String(flujo || "") &&
          (!estados || estados.includes(String(row.estado)))
      );
      return { data: match.slice(0, 1) };
    }

    return {
      data: db.filter((row) => coincidePatch(url, row)).map((row) => ({ ...row })),
    };
  };

  axios.post = async (url, body) => {
    if (String(url).includes("/seguimientos_v2")) {
      const filas = (Array.isArray(body) ? body : [body]).map((row, index) => ({
        id: "nuevo-" + db.length + "-" + index,
        meta_message_id: null,
        ...row,
      }));
      db.push(...filas);
      return { data: filas.map((row) => ({ ...row })) };
    }
    if (!String(url).includes("/flow_sessions")) return { data: [] };
    const row = { id: "marca-resetbot", ...(body || {}) };
    flowPosts.push(row);
    return { data: [row] };
  };

  axios.patch = async (url, body) => {
    patches.push({ url: String(url), body });
    if (String(url).includes("/flow_sessions") && String(url).includes("status=in.(active,finished)")) {
      return {
        data: [
          {
            id: "fs-1",
            status: "cancelled",
            usuario_id: USUARIO,
            conexion_whatsapp_id: CONEXION,
            cliente_numero: NUMERO,
          },
        ],
      };
    }
    if (!String(url).includes("/seguimientos_v2")) return { data: [] };

    const tocadas = db.filter((row) => coincidePatch(url, row));
    tocadas.forEach((row) => Object.assign(row, body));
    return { data: tocadas.map((row) => ({ ...row })) };
  };

  axios.delete = async (url) => {
    deletes.push(String(url));
    return { data: [] };
  };
}

function restaurar() {
  axios.get = axiosGet;
  axios.post = axiosPost;
  axios.patch = axiosPatch;
  axios.delete = axiosDelete;
}

async function testDetectaResetbot() {
  assert.strictEqual(esComandoResetFlujo("resetbot"), true);
  assert.strictEqual(esComandoResetFlujo("  ResetBot  "), true);
  assert.strictEqual(esComandoResetFlujo("reset bot"), false);
  assert.strictEqual(esComandoResetFlujo("hola"), false);
  ok("1. La detección de resetbot sigue igual");
}

async function testCancelaSoloRemarketingActivoDeLaClave() {
  instalarMock();
  db.push(
    fila({ id: "pend", estado: "pendiente" }),
    fila({ id: "proc", estado: "procesando", campana_id: "camp-proc", meta_message_id: null }),
    fila({
      id: "aceptado",
      estado: "procesando",
      campana_id: "camp-meta",
      meta_message_id: "wamid.ya",
    }),
    fila({ id: "enviado", estado: "enviado", enviado_en: "2026-12-01T00:00:00.000Z" }),
    fila({ id: "fallido", estado: "fallido" }),
    fila({ id: "respondido", estado: "respondido" }),
    fila({ id: "ya-cancelado", estado: "cancelado", error_detalle: "anterior" }),
    fila({
      id: "seguimiento",
      familia: FAMILIA_SEGUIMIENTO_CRM_V2,
      estado: "pendiente",
      campana_id: "camp-sv",
    }),
    fila({ id: "otro-cliente", usuario_id: OTRO_USUARIO, estado: "pendiente" }),
    fila({ id: "otro-numero", cliente_numero: OTRO_NUMERO, estado: "pendiente" }),
    fila({ id: "otra-conexion", conexion_whatsapp_id: OTRA_CONEXION, estado: "pendiente" })
  );

  const resultado = await cancelarRemarketingPorResetbot({
    usuarioId: USUARIO,
    numero: NUMERO,
    conexionWhatsappId: CONEXION,
  });

  assert.strictEqual(resultado.cancelados, 2);
  assert.strictEqual(db.find((row) => row.id === "pend").estado, "cancelado");
  assert.strictEqual(db.find((row) => row.id === "pend").error_detalle, "resetbot");
  assert.strictEqual(db.find((row) => row.id === "pend").contenido, "Oferta vieja");
  assert.strictEqual(db.find((row) => row.id === "proc").estado, "cancelado");
  assert.strictEqual(db.find((row) => row.id === "aceptado").estado, "procesando");
  assert.strictEqual(db.find((row) => row.id === "aceptado").meta_message_id, "wamid.ya");
  assert.strictEqual(db.find((row) => row.id === "enviado").estado, "enviado");
  assert.strictEqual(db.find((row) => row.id === "enviado").enviado_en, "2026-12-01T00:00:00.000Z");
  assert.strictEqual(db.find((row) => row.id === "fallido").estado, "fallido");
  assert.strictEqual(db.find((row) => row.id === "respondido").estado, "respondido");
  assert.strictEqual(db.find((row) => row.id === "ya-cancelado").estado, "cancelado");
  assert.strictEqual(db.find((row) => row.id === "ya-cancelado").error_detalle, "anterior");
  assert.strictEqual(db.find((row) => row.id === "seguimiento").estado, "pendiente");
  assert.strictEqual(db.find((row) => row.id === "otro-cliente").estado, "pendiente");
  assert.strictEqual(db.find((row) => row.id === "otro-numero").estado, "pendiente");
  assert.strictEqual(db.find((row) => row.id === "otra-conexion").estado, "pendiente");
  assert.strictEqual(deletes.length, 0);
  assert.strictEqual(patches.length, 1);
  assert.ok(patches[0].url.includes("familia=eq.remarketing"));
  assert.ok(patches[0].url.includes("estado=in.(pendiente,procesando)"));
  assert.ok(patches[0].url.includes("meta_message_id=is.null"));
  assert.ok(patches[0].url.includes("usuario_id=eq." + encodeURIComponent(USUARIO)));
  assert.ok(patches[0].url.includes("cliente_numero=eq." + encodeURIComponent(NUMERO)));
  assert.ok(patches[0].url.includes("conexion_whatsapp_id=eq." + encodeURIComponent(CONEXION)));
  assert.deepStrictEqual(Object.keys(patches[0].body).sort(), [
    "cancelado_en",
    "error_detalle",
    "estado",
    "updated_at",
  ]);
  ok("2-7. Cancela pendiente y procesando de esta clave, y conserva enviado, Meta aceptado, otras familias y otras claves");
}

async function testSinClaveNoTocaNada() {
  instalarMock();
  db.push(fila({ id: "pend", estado: "pendiente" }));
  const resultado = await cancelarRemarketingPorResetbot({
    usuarioId: USUARIO,
    numero: NUMERO,
    conexionWhatsappId: "",
  });
  assert.strictEqual(resultado.cancelados, 0);
  assert.strictEqual(resultado.motivo, "parametros_incompletos");
  assert.strictEqual(db[0].estado, "pendiente");
  assert.strictEqual(patches.length, 0);
  ok("2b. Sin conexión no cancela campañas");
}

async function testProcesandoCanceladoNoSeEnvia() {
  const item = fila({ id: "proc-worker", estado: "procesando" });
  let envios = 0;
  const worker = await procesarSeguimientoV2Item(item, {
    deps: {
      estaBotPausado: async () => false,
      reservarParaEnvio: async () => ({ ...item, estado: "procesando" }),
      obtenerPorId: async () => ({ ...item, estado: "cancelado" }),
      enviarSeguimientoV2: async () => {
        envios += 1;
        return { ok: true, metaMessageId: "wamid.no" };
      },
    },
  });
  assert.strictEqual(worker.motivo, "ya_cancelado_o_respondido");
  assert.strictEqual(envios, 0);

  let consultas = 0;
  const puerta = await ultimaPuertaRemarketing(item, {
    obtenerPorId: async () => ({ ...item, estado: "cancelado" }),
    buscarConversionesRemarketing: async () => {
      consultas += 1;
      return null;
    },
  });
  assert.strictEqual(puerta.bloquear, true);
  assert.strictEqual(puerta.motivo, "ya_cancelado");
  assert.strictEqual(consultas, 0);
  ok("3. Un Remarketing que pasó a cancelado no llega a Meta");
}

async function testNuevoFlujoProgramaDespues() {
  instalarMock();
  db.push(
    fila({ id: "viejo", estado: "pendiente", nodo_id: "nodo_rm", contenido: "Oferta vieja" })
  );
  await cancelarRemarketingPorResetbot({
    usuarioId: USUARIO,
    numero: NUMERO,
    conexionWhatsappId: CONEXION,
  });

  const programado = await programarRemarketingCrmEnFlujo({
    numero: NUMERO,
    usuarioId: USUARIO,
    flujoId: FLUJO,
    nodoId: "nodo_rm_nuevo",
    nodo: nodoRemarketing("Oferta nueva"),
    conexionWhatsappId: CONEXION,
    flowSessionId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
    deps: {
      leerSesion: async () => ({
        id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
        usuario_id: USUARIO,
        cliente_numero: NUMERO,
        conexion_whatsapp_id: CONEXION,
        started_at: "2099-06-01T00:00:00.000Z",
        status: "active",
        flujo_id: FLUJO,
        current_node_id: "nodo_inicio",
      }),
      leerMarca: async () => ({
        id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
        usuario_id: USUARIO,
        cliente_numero: NUMERO,
        conexion_whatsapp_id: CONEXION,
        status: "cancelled",
        flujo_id: null,
        current_node_id: "resetbot",
        started_at: "2099-01-01T00:00:00.000Z",
        last_activity_at: "2099-12-01T00:00:00.000Z",
        updated_at: "2099-12-01T00:00:00.000Z",
      }),
      cancelarIds: async () => [],
    },
  });

  assert.strictEqual(programado.omitido, undefined);
  assert.ok(programado.programados > 0);
  assert.ok(
    db.some(
      (row) =>
        row.familia === FAMILIA_REMARKETING &&
        row.estado === "pendiente" &&
        row.contenido === "Oferta nueva" &&
        row.usuario_id === USUARIO &&
        row.cliente_numero === NUMERO &&
        row.conexion_whatsapp_id === CONEXION
    )
  );
  assert.strictEqual(db.find((row) => row.id === "viejo").estado, "cancelado");
  ok("8. Después del reinicio un flujo nuevo puede programar Remarketing");
}

async function testResetbotCompletoSigueYCancela() {
  instalarMock();
  db.push(
    fila({ id: "pend", estado: "pendiente" }),
    fila({ id: "proc", estado: "procesando", meta_message_id: null }),
    fila({ id: "enviado", estado: "enviado", enviado_en: "2026-12-01T00:00:00.000Z" }),
    fila({
      id: "seguimiento",
      familia: FAMILIA_SEGUIMIENTO_CRM_V2,
      estado: "pendiente",
      campana_id: "camp-sv",
    }),
    fila({ id: "otra-conexion", conexion_whatsapp_id: OTRA_CONEXION, estado: "pendiente" })
  );

  const resultado = await resetearFlujoLead(NUMERO, USUARIO, CONEXION);

  assert.strictEqual(resultado.ok, true);
  assert.strictEqual(db.find((row) => row.id === "pend").estado, "cancelado");
  assert.strictEqual(db.find((row) => row.id === "proc").estado, "cancelado");
  assert.strictEqual(db.find((row) => row.id === "enviado").estado, "enviado");
  assert.strictEqual(db.find((row) => row.id === "otra-conexion").estado, "pendiente");
  assert.ok(patches.some((patch) => String(patch.url).includes("/flow_sessions")));
  assert.strictEqual(flowPosts.length, 1);
  assert.strictEqual(flowPosts[0].status, "cancelled");
  assert.strictEqual(flowPosts[0].flujo_id, null);
  assert.strictEqual(flowPosts[0].current_node_id, "resetbot");
  assert.strictEqual(flowPosts[0].usuario_id, USUARIO);
  assert.strictEqual(flowPosts[0].cliente_numero, NUMERO);
  assert.strictEqual(flowPosts[0].conexion_whatsapp_id, CONEXION);
  const corte = Date.parse(flowPosts[0].started_at);
  assert.ok(Number.isFinite(corte));
  assert.ok(Date.now() - corte < 5000);
  assert.ok(Date.now() - corte >= 1);
  assert.ok(patches.some((patch) => String(patch.url).includes("familia=eq.remarketing")));
  assert.ok(deletes.every((url) => !url.includes("/seguimientos_v2")));
  assert.ok(deletes.every((url) => !url.includes("/mensajes")));
  assert.strictEqual(MENSAJE_CONFIRMACION.includes("Flujo reiniciado"), true);
  ok("1b. RESETBOT completo sigue habilitando el reinicio y cancela el Remarketing de esta línea");
}

async function testFalloDeRemarketingNoFrenaResetbot() {
  instalarMock();
  db.push(
    fila({
      id: "seguimiento",
      familia: FAMILIA_SEGUIMIENTO_CRM_V2,
      estado: "pendiente",
      campana_id: "camp-sv",
    })
  );
  const patchReal = axios.patch;
  axios.patch = async (url, body) => {
    if (String(url).includes("familia=eq.remarketing")) {
      throw new Error("supabase remarketing caido");
    }
    return patchReal(url, body);
  };

  const resultado = await resetearFlujoLead(NUMERO, USUARIO, CONEXION);
  assert.strictEqual(resultado.ok, true);
  assert.strictEqual(db.find((row) => row.id === "seguimiento").estado, "cancelado");
  ok("1c. Si la cancelación de Remarketing falla, RESETBOT igual termina y conserva su cancelación previa");
}

async function main() {
  try {
    await testDetectaResetbot();
    await testCancelaSoloRemarketingActivoDeLaClave();
    await testSinClaveNoTocaNada();
    await testProcesandoCanceladoNoSeEnvia();
    await testNuevoFlujoProgramaDespues();
    await testResetbotCompletoSigueYCancela();
    await testFalloDeRemarketingNoFrenaResetbot();
    console.log("\n" + passed + " pruebas ok");
  } finally {
    restaurar();
  }
}

main().catch((err) => {
  restaurar();
  console.error(err);
  process.exit(1);
});
