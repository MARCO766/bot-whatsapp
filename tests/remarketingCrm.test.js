/**
 * Nodo Remarketing (remarketing_crm), aislado de Seguimiento V2 y RM24h.
 * Ejecutar: node tests/remarketingCrm.test.js
 */
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const axios = require("axios");

process.env.SUPABASE_URL = process.env.SUPABASE_URL || "http://127.0.0.1:54321";
process.env.SUPABASE_SECRET_KEY = process.env.SUPABASE_SECRET_KEY || "test-key";

const { detectarTipoNodo } = require("../services/seguimiento/detectarTipoNodo");
const {
  esNodoSeguimientoV2,
  parseSeguimientoV2Node,
} = require("../services/seguimientoV2/seguimientoV2Parser");
const {
  esNodoRemarketingCrm,
  parseRemarketingCrmNode,
  clonarConfigRemarketing,
} = require("../services/remarketingCrm/remarketingCrmParser");
const { programarSeguimientoV2EnFlujo } = require("../services/seguimientoV2/seguimientoV2Service");
const { programarRemarketingCrmEnFlujo } = require("../services/remarketingCrm/remarketingCrmService");
const {
  FAMILIA_REMARKETING,
  FAMILIA_SEGUIMIENTO_CRM_V2,
  ESTADOS_SEGUIMIENTO_V2,
} = require("../services/seguimientoV2/constants");
const {
  cancelarSeguimientosV2PorRespuesta,
} = require("../services/seguimientoV2/seguimientoV2CancelOnReply");
const {
  cancelarSeguimientosV2PorResetbot,
} = require("../services/seguimientoV2/seguimientoV2CancelOnResetbot");
const { debePermitirRevisitaEnBucleIA } = require("../services/iaLoopReentry");
const { procesarSeguimientoV2Item } = require("../services/seguimientoV2/seguimientoV2Worker");
const { cancelarSeguimientosPorBotPause } = require("../services/conversaciones/cancelarSeguimientosPorBotPause");

const RAIZ = path.join(__dirname, "..");
const USUARIO = "user-rm";
const NUMERO = "5491110002222";
const CONEXION = "conn-rm";
const FLUJO = "flujo-1";
const SESION_RM = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

function ejecucionRemarketingVigente() {
  return {
    flowSessionId: SESION_RM,
    deps: {
      leerSesion: async (id) => ({
        id,
        usuario_id: USUARIO,
        cliente_numero: NUMERO,
        conexion_whatsapp_id: CONEXION,
        started_at: "2099-01-01T00:00:00.000Z",
        status: "active",
        flujo_id: FLUJO,
        current_node_id: "nodo_inicio",
      }),
      leerMarca: async () => null,
      cancelarIds: async () => [],
    },
  };
}

let passed = 0;
function ok(name) {
  passed += 1;
  console.log("✅", name);
}

const axiosGet = axios.get;
const axiosPost = axios.post;
const axiosPatch = axios.patch;
let db = [];
let gets = [];
let posts = [];
let patches = [];

function q(url, key) {
  const match = String(url).match(new RegExp(key + "=eq\\.([^&]+)"));
  return match ? decodeURIComponent(match[1]) : null;
}

function coincideTriple(url, row) {
  return (
    q(url, "usuario_id") === String(row.usuario_id) &&
    q(url, "cliente_numero") === String(row.cliente_numero) &&
    q(url, "conexion_whatsapp_id") === String(row.conexion_whatsapp_id)
  );
}

function instalarMock() {
  db = [];
  gets = [];
  posts = [];
  patches = [];

  axios.get = async (url) => {
    gets.push(url);
    const activos = db.filter(
      (row) =>
        coincideTriple(url, row) &&
        (row.estado === "pendiente" || row.estado === "procesando")
    );

    if (url.includes("estado=eq.enviado")) {
      const familia = q(url, "familia");
      const flujo = q(url, "flujo_id");
      return {
        data: db.filter(
          (row) =>
            coincideTriple(url, row) &&
            row.estado === "enviado" &&
            row.familia === familia &&
            String(row.flujo_id) === String(flujo)
        ),
      };
    }

    if (url.includes("nodo_id=eq.") && url.includes("familia=eq.")) {
      const nodo = q(url, "nodo_id");
      const familia = q(url, "familia");
      const flujo = q(url, "flujo_id");
      const match = activos.filter(
        (row) =>
          String(row.nodo_id) === String(nodo) &&
          row.familia === familia &&
          String(row.flujo_id || "") === String(flujo || "")
      );
      return {
        data: match.slice(0, 1).map((row) => ({
          campana_id: row.campana_id,
          estado: row.estado,
          conexion_whatsapp_id: row.conexion_whatsapp_id,
          familia: row.familia,
        })),
      };
    }

    if (url.includes("estado=in.(")) {
      return { data: activos };
    }

    return { data: [] };
  };

  axios.post = async (url, body) => {
    posts.push({ url, body });
    const rows = (Array.isArray(body) ? body : [body]).map((row, index) => ({
      ...row,
      id: row.id || "row-" + (db.length + index + 1),
    }));
    db.push(...rows);
    return { data: rows };
  };

  axios.patch = async (url, body) => {
    patches.push({ url, body });
    const ahoraActivos = (row) => row.estado === "pendiente" || row.estado === "procesando";
    let tocadas = [];

    if (url.includes("id=in.(")) {
      const ids = decodeURIComponent(url.split("id=in.(")[1].split(")")[0]).split(",");
      const exigeFlag = url.includes("cancelar_si_responde=eq.true");
      tocadas = db.filter(
        (row) =>
          ids.includes(String(row.id)) &&
          ahoraActivos(row) &&
          (!exigeFlag || row.cancelar_si_responde === true)
      );
    } else if (url.includes("campana_id=eq.")) {
      const campana = q(url, "campana_id");
      tocadas = db.filter(
        (row) => row.campana_id === campana && coincideTriple(url, row) && ahoraActivos(row)
      );
    }

    tocadas.forEach((row) => Object.assign(row, body));
    return { data: tocadas.map((row) => ({ ...row })) };
  };
}

function restaurarAxios() {
  axios.get = axiosGet;
  axios.post = axiosPost;
  axios.patch = axiosPatch;
}

function nodoRemarketing(extra) {
  const data = {
    version: 1,
    nodeType: "remarketing_crm",
    type: "remarketing_crm",
    familia: "remarketing",
    label: "Remarketing",
    cancelarSiResponde: true,
    pasos: [
      {
        pasoId: "paso_1",
        delay: { valor: 1, unidad: "minutos" },
        tipo: "texto",
        contenido: "Oferta de remarketing",
      },
      {
        pasoId: "paso_2",
        delay: { valor: 5, unidad: "minutos" },
        tipo: "imagen",
        contenido: "Mira esta promo",
        media_url: "https://cdn.example/seguimiento-v2-media/promo.jpg",
        media_type: "image",
      },
    ],
  };
  return {
    id: "nodo_rm",
    type: "remarketing_crm",
    tipo: "remarketing_crm",
    className: "node remarketing-crm-node",
    html:
      '<div class="rmcrm-shell" data-tipo="remarketing_crm">' +
      '<textarea class="remarketing-crm-data">' +
      JSON.stringify(data).replace(/</g, "\\u003c") +
      "</textarea></div>",
    data: extra?.data || data,
  };
}

function nodoSeguimiento() {
  const data = {
    version: 1,
    type: "seguimiento_crm_v2",
    cancelarSiResponde: true,
    pasos: [
      {
        pasoId: "paso_1",
        delay: { valor: 2, unidad: "minutos" },
        tipo: "texto",
        contenido: "Seguimiento original",
      },
    ],
  };
  return {
    id: "nodo_sv",
    type: "seguimiento_crm_v2",
    tipo: "seguimiento_crm_v2",
    className: "node seguimiento-v2-node follow-node-v2",
    html:
      '<div class="segv2-shell" data-tipo="seguimiento_crm_v2">' +
      '<textarea class="seguimiento-v2-data">' +
      JSON.stringify(data) +
      "</textarea></div>",
    data,
  };
}

async function testIdentidadYParser() {
  const rm = nodoRemarketing();
  const sv = nodoSeguimiento();
  const rm24 = {
    id: "nodo_rm24",
    type: "remarketing_global",
    className: "node remarketing-global-node",
    html: '<textarea class="remarketing-global-data">{}</textarea>',
    data: { type: "remarketing_global" },
  };
  const legacyPasos = {
    id: "nodo_legacy_shape",
    data: {
      version: 1,
      pasos: [{ pasoId: "paso_1", delay: { valor: 1, unidad: "minutos" }, tipo: "texto", contenido: "Hola" }],
    },
  };

  assert.strictEqual(detectarTipoNodo(rm), "remarketing_crm");
  assert.strictEqual(esNodoRemarketingCrm(rm), true);
  assert.strictEqual(esNodoSeguimientoV2(rm), false);
  assert.notStrictEqual(detectarTipoNodo(rm), "seguimiento_crm_v2");
  assert.notStrictEqual(detectarTipoNodo(rm), "remarketing_global");

  assert.strictEqual(detectarTipoNodo(sv), "seguimiento_crm_v2");
  assert.strictEqual(esNodoSeguimientoV2(sv), true);
  assert.strictEqual(esNodoRemarketingCrm(sv), false);

  assert.strictEqual(detectarTipoNodo(rm24), "remarketing_global");
  assert.strictEqual(esNodoRemarketingCrm(rm24), false);
  assert.strictEqual(esNodoSeguimientoV2(rm24), false);

  assert.strictEqual(detectarTipoNodo(legacyPasos), "seguimiento_crm_v2");
  assert.strictEqual(esNodoRemarketingCrm(legacyPasos), false);

  const parsed = parseRemarketingCrmNode(rm);
  assert.strictEqual(parsed.nodeType, "remarketing_crm");
  assert.strictEqual(parsed.familia, "remarketing");
  assert.strictEqual(rm.data.cancelarSiResponde, true);
  assert.strictEqual(parsed.cancelarSiResponde, false);
  assert.strictEqual(parsed.pasos[1].media_url, "https://cdn.example/seguimiento-v2-media/promo.jpg");
  assert.strictEqual(parseSeguimientoV2Node(rm).error, "no_es_seguimiento_v2");
  assert.strictEqual(parseSeguimientoV2Node(sv).cancelarSiResponde, true);
  assert.strictEqual(parseSeguimientoV2Node(sv).pasos[0].contenido, "Seguimiento original");

  const ui = fs.readFileSync(path.join(RAIZ, "public/js/builder/remarketing-crm.js"), "utf8");
  assert.ok(ui.includes('aria-checked="false"'));
  assert.ok(ui.includes('aria-disabled="true"'));
  assert.ok(ui.includes('tabindex="-1"'));
  assert.ok(ui.includes("rmcrm-lock"));
  assert.ok(!ui.includes('type="checkbox"'));
  assert.ok(ui.includes("Continuar aunque responda"));

  const clon = clonarConfigRemarketing(parsed);
  assert.notStrictEqual(clon.pasos, parsed.pasos);
  assert.strictEqual(clon.pasos[1].media_url, parsed.pasos[1].media_url);
  assert.strictEqual(clon.familia, "remarketing");
  assert.strictEqual(clon.cancelarSiResponde, false);
  assert.strictEqual(clonarConfigRemarketing({ cancelarSiResponde: true, pasos: [] }).cancelarSiResponde, false);
  assert.strictEqual(clonarConfigRemarketing({ cancelarSiResponde: false, pasos: [] }).cancelarSiResponde, false);
  ok("1-2. Identidad propia y el parser no lo confunde con V2 ni RM24h");
}

async function testProgramacionIndependiente() {
  instalarMock();
  const sv = nodoSeguimiento();
  const rm = nodoRemarketing();

  const a = await programarSeguimientoV2EnFlujo({
    numero: NUMERO,
    usuarioId: USUARIO,
    flujoId: FLUJO,
    nodoId: "nodo_sv",
    nodo: sv,
    conexionWhatsappId: CONEXION,
  });
  const b = await programarRemarketingCrmEnFlujo({
    numero: NUMERO,
    usuarioId: USUARIO,
    flujoId: FLUJO,
    nodoId: "nodo_rm",
    nodo: rm,
    conexionWhatsappId: CONEXION,
    ...ejecucionRemarketingVigente(),
  });

  assert.ok(a.programados > 0);
  assert.strictEqual(b.programados, 2);
  assert.notStrictEqual(a.campanaId, b.campanaId);
  assert.ok(posts.every((p) => String(p.url).includes("/seguimientos_v2")));
  assert.ok(!posts.some((p) => String(p.url).includes("remarketing_crm")));

  const filasSv = db.filter((row) => row.familia === FAMILIA_SEGUIMIENTO_CRM_V2);
  const filasRm = db.filter((row) => row.familia === FAMILIA_REMARKETING);
  assert.strictEqual(filasSv.length, 1);
  assert.strictEqual(filasRm.length, 2);
  assert.strictEqual(filasSv[0].cancelar_si_responde, true);
  assert.strictEqual(filasRm[0].cancelar_si_responde, false);
  assert.strictEqual(filasRm[1].cancelar_si_responde, false);
  assert.strictEqual(rm.data.cancelarSiResponde, true);
  assert.strictEqual(filasRm[1].media_url, "https://cdn.example/seguimiento-v2-media/promo.jpg");
  assert.ok(gets.some((url) => url.includes("familia=eq.seguimiento_crm_v2")));
  assert.ok(gets.some((url) => url.includes("familia=eq.remarketing")));

  const repetidoSv = await programarSeguimientoV2EnFlujo({
    numero: NUMERO,
    usuarioId: USUARIO,
    flujoId: FLUJO,
    nodoId: "nodo_sv",
    nodo: sv,
    conexionWhatsappId: CONEXION,
  });
  const repetidoRm = await programarRemarketingCrmEnFlujo({
    numero: NUMERO,
    usuarioId: USUARIO,
    flujoId: FLUJO,
    nodoId: "nodo_rm",
    nodo: rm,
    conexionWhatsappId: CONEXION,
    ...ejecucionRemarketingVigente(),
  });
  assert.strictEqual(repetidoSv.omitido, true);
  assert.strictEqual(repetidoRm.omitido, true);
  assert.strictEqual(db.filter((row) => row.familia === FAMILIA_SEGUIMIENTO_CRM_V2).length, 1);
  assert.strictEqual(db.filter((row) => row.familia === FAMILIA_REMARKETING).length, 2);

  const respuesta = await cancelarSeguimientosV2PorRespuesta({
    usuarioId: USUARIO,
    numero: NUMERO,
    conexionWhatsappId: CONEXION,
    mensajeAt: "2099-01-01T00:00:00.000Z",
  });
  const filasRmTrasRespuesta = db.filter((row) => row.familia === FAMILIA_REMARKETING);
  const filasSvTrasRespuesta = db.filter((row) => row.familia === FAMILIA_SEGUIMIENTO_CRM_V2);
  assert.strictEqual(respuesta.cancelados, 1);
  assert.ok(filasRmTrasRespuesta.every((row) => row.estado === "pendiente"));
  assert.ok(filasSvTrasRespuesta.every((row) => row.estado === ESTADOS_SEGUIMIENTO_V2.RESPONDIDO));
  ok("3-4. Ambos programan en la misma tabla con familias distintas y sin pisarse");
}

async function testCancelacionPorRespuesta() {
  instalarMock();
  const base = {
    usuario_id: USUARIO,
    cliente_numero: NUMERO,
    conexion_whatsapp_id: CONEXION,
    flujo_id: FLUJO,
    estado: "pendiente",
    checkpoint_at: "2020-01-01T00:00:00.000Z",
  };
  db.push(
    { ...base, id: "sv-1", campana_id: "camp-sv", familia: FAMILIA_SEGUIMIENTO_CRM_V2, cancelar_si_responde: true, paso_index: 0 },
    { ...base, id: "rm-1", campana_id: "camp-rm", familia: FAMILIA_REMARKETING, cancelar_si_responde: false, paso_index: 0 },
    { ...base, id: "otro", usuario_id: "otro-user", campana_id: "camp-x", familia: FAMILIA_REMARKETING, cancelar_si_responde: true, paso_index: 0 }
  );

  const res = await cancelarSeguimientosV2PorRespuesta({
    usuarioId: USUARIO,
    numero: NUMERO,
    conexionWhatsappId: CONEXION,
    mensajeAt: "2026-01-01T00:00:00.000Z",
  });

  assert.strictEqual(res.cancelados, 1);
  assert.strictEqual(db.find((row) => row.id === "sv-1").estado, ESTADOS_SEGUIMIENTO_V2.RESPONDIDO);
  assert.strictEqual(db.find((row) => row.id === "rm-1").estado, "pendiente");
  assert.strictEqual(db.find((row) => row.id === "otro").estado, "pendiente");
  assert.ok(patches[0].url.includes("sv-1"));
  assert.ok(!patches[0].url.includes("rm-1"));
  assert.ok(patches[0].url.includes("cancelar_si_responde=eq.true"));

  db.find((row) => row.id === "sv-1").estado = "pendiente";
  db.find((row) => row.id === "sv-1").cancelar_si_responde = false;
  db.find((row) => row.id === "rm-1").cancelar_si_responde = true;
  patches = [];
  const inverso = await cancelarSeguimientosV2PorRespuesta({
    usuarioId: USUARIO,
    numero: NUMERO,
    conexionWhatsappId: CONEXION,
    mensajeAt: "2026-01-01T00:00:00.000Z",
  });
  assert.strictEqual(inverso.cancelados, 1);
  assert.strictEqual(db.find((row) => row.id === "sv-1").estado, "pendiente");
  assert.strictEqual(db.find((row) => row.id === "rm-1").estado, ESTADOS_SEGUIMIENTO_V2.RESPONDIDO);

  db.find((row) => row.id === "rm-1").estado = "pendiente";
  db.find((row) => row.id === "rm-1").checkpoint_at = "2099-01-01T00:00:00.000Z";
  const temprano = await cancelarSeguimientosV2PorRespuesta({
    usuarioId: USUARIO,
    numero: NUMERO,
    conexionWhatsappId: CONEXION,
    mensajeAt: "2026-01-01T00:00:00.000Z",
  });
  assert.strictEqual(temprano.cancelados, 0);
  assert.strictEqual(db.find((row) => row.id === "rm-1").estado, "pendiente");
  ok("5-6. La respuesta cancela solo la campaña con la opción activa, y respeta el checkpoint");
}

async function testResetbotYPausa() {
  instalarMock();
  const base = {
    usuario_id: USUARIO,
    cliente_numero: NUMERO,
    conexion_whatsapp_id: CONEXION,
    flujo_id: FLUJO,
    estado: "pendiente",
    checkpoint_at: "2020-01-01T00:00:00.000Z",
  };
  db.push(
    { ...base, id: "sv-r", campana_id: "camp-sv", familia: FAMILIA_SEGUIMIENTO_CRM_V2, cancelar_si_responde: true },
    { ...base, id: "rm-r", campana_id: "camp-rm", familia: FAMILIA_REMARKETING, cancelar_si_responde: false }
  );

  const reset = await cancelarSeguimientosV2PorResetbot({
    usuarioId: USUARIO,
    numero: NUMERO,
    conexionWhatsappId: CONEXION,
    motivo: "resetbot",
  });
  assert.strictEqual(reset.cancelados, 2);
  assert.ok(db.every((row) => row.estado === ESTADOS_SEGUIMIENTO_V2.CANCELADO));
  assert.ok(db.every((row) => row.error_detalle === "resetbot"));

  db.forEach((row) => {
    row.estado = "pendiente";
    delete row.error_detalle;
  });
  const pausa = await cancelarSeguimientosPorBotPause({
    usuarioId: USUARIO,
    clienteNumero: NUMERO,
    conexionWhatsappId: CONEXION,
  });
  assert.strictEqual(pausa.ok, true);
  assert.strictEqual(pausa.cancelados_v2, 2);
  assert.ok(db.every((row) => row.estado === ESTADOS_SEGUIMIENTO_V2.CANCELADO));

  let envios = 0;
  const item = {
    id: "rm-worker",
    estado: "pendiente",
    usuario_id: USUARIO,
    cliente_numero: NUMERO,
    conexion_whatsapp_id: CONEXION,
    familia: FAMILIA_REMARKETING,
    cancelar_si_responde: false,
  };
  const worker = await procesarSeguimientoV2Item(item, {
    deps: {
      estaBotPausado: async () => true,
      actualizarEstadoSiEn: async (_id, estado, _desde, extra) => {
        item.estado = estado;
        item.error_detalle = extra.error_detalle;
        return { ...item };
      },
      enviarSeguimientoV2: async () => {
        envios += 1;
        return { ok: true };
      },
    },
  });
  assert.strictEqual(worker.motivo, "bot_pausado");
  assert.strictEqual(item.estado, ESTADOS_SEGUIMIENTO_V2.CANCELADO);
  assert.strictEqual(envios, 0);
  ok("7. Resetbot y la pausa cancelan ambas familias aunque Remarketing continúe si responde");
}

async function testConversionesYEjecucion() {
  const flow = fs.readFileSync(path.join(RAIZ, "services/flowService.js"), "utf8");
  const convStart = flow.indexOf('if (tipoEjecucion === "conversion")');
  const rmStart = flow.indexOf('if (tipoEjecucion === "remarketing_crm")');
  const svStart = flow.indexOf('if (tipoEjecucion === "seguimiento_crm_v2")');
  const bloqueConversion = flow.slice(convStart, rmStart);
  const bloqueRm = flow.slice(rmStart, svStart);
  const bloqueSv = flow.slice(svStart, flow.indexOf('if (tipoEjecucion === "seguimiento")', svStart));

  assert.ok(!bloqueConversion.includes("cancelarRemarketing24h"));
  assert.ok(!bloqueConversion.includes("programarRemarketingCrmEnFlujo"));
  assert.ok(!bloqueConversion.includes("cancelarSeguimientosV2"));
  assert.ok(bloqueConversion.includes('continuarASiguientes(nodoId, visitados, "conversion")'));

  assert.ok(bloqueRm.includes("programarRemarketingCrmEnFlujo"));
  assert.ok(bloqueRm.includes("return;"));
  assert.ok(!bloqueRm.includes("continuarASiguientes("));
  assert.ok(bloqueSv.includes("programarSeguimientoV2EnFlujo"));
  assert.ok(!bloqueSv.includes("continuarASiguientes("));
  assert.ok(bloqueSv.includes("esNodoSeguimientoV2Test"));

  const worker = fs.readFileSync(
    path.join(RAIZ, "services/seguimientoV2/seguimientoV2Repository.js"),
    "utf8"
  );
  const fn = worker.slice(
    worker.indexOf("async function obtenerPendientesVencidos"),
    worker.indexOf("async function reservarParaEnvio")
  );
  assert.ok(!fn.includes("familia=eq"));

  const loopNodos = [
    { id: "ia1", type: "openai_agent", className: "openai-agent-node", html: "openai-agent-data" },
    { id: "rm1", type: "remarketing_crm", className: "remarketing-crm-node", html: "remarketing-crm-data" },
    { id: "sv1", type: "seguimiento_crm_v2", className: "seguimiento-v2-node", html: "seguimiento-v2-data" },
    { id: "c1", type: "contenido", className: "content-node", html: "contenido-variantes-data" },
  ];
  const visitados = new Set(["ia1", "rm1", "sv1", "c1"]);
  assert.strictEqual(debePermitirRevisitaEnBucleIA(visitados, "rm1", loopNodos), false);
  assert.strictEqual(debePermitirRevisitaEnBucleIA(visitados, "sv1", loopNodos), false);
  assert.strictEqual(debePermitirRevisitaEnBucleIA(visitados, "c1", loopNodos), true);
  ok("8-9b. Conversión intacta, ejecución terminal y la reentrada no trata Remarketing como V2");
}

async function testMultimediaDuplicadoYBorrado() {
  const ui = fs.readFileSync(path.join(RAIZ, "public/js/builder/remarketing-crm.js"), "utf8");
  const storage = fs.readFileSync(
    path.join(RAIZ, "services/seguimientoV2/seguimientoV2MediaStorage.js"),
    "utf8"
  );
  const sender = fs.readFileSync(path.join(RAIZ, "services/seguimientoV2/seguimientoV2Sender.js"), "utf8");
  const route = fs.readFileSync(path.join(RAIZ, "routes/seguimientoV2Api.js"), "utf8");
  const builder = fs.readFileSync(path.join(RAIZ, "public/js/builder.js"), "utf8");

  assert.ok(ui.includes('const UPLOAD_ENDPOINT = "/api/seguimiento-v2/upload-media"'));
  assert.ok(!ui.includes("remarketing-crm-media"));
  assert.ok(storage.includes('const BUCKET = "seguimiento-v2-media"'));
  assert.ok(sender.includes("enviarMediaWhatsApp"));
  assert.ok(route.includes('"/api/seguimiento-v2/upload-media"'));
  assert.ok(ui.includes("clonarConfig(leerConfigDeNodo(origen))"));
  assert.ok(ui.includes('nodo.id = "nodo_" + nodoCount'));
  assert.ok(!/deleteObject|storage\.from|method:\s*"DELETE"|unlinkSync/.test(ui));

  const borrarStart = builder.indexOf("function borrarNodo(");
  const borrarEnd = builder.indexOf("/* =========================", borrarStart);
  const borrar = builder.slice(borrarStart, borrarEnd);
  assert.ok(borrar.includes("nodo.remove()"));
  assert.ok(!/storage|seguimiento-v2-media|deleteObject|unlink/i.test(borrar));
  ok("9-11. Multimedia reutilizada; duplicar conserva config y borrar no toca archivos");
}

async function testSinIntegracionOpenAI() {
  const openai = fs.readFileSync(path.join(RAIZ, "services/openaiAgentService.js"), "utf8");
  const flow = fs.readFileSync(path.join(RAIZ, "services/flowService.js"), "utf8");
  const repo = fs.readFileSync(
    path.join(RAIZ, "services/seguimientoV2/seguimientoV2Repository.js"),
    "utf8"
  );
  const llamada = flow.slice(
    flow.indexOf("flowContext = await ejecutarNodoOpenAIAgent("),
    flow.indexOf("logChatHistorySource(\"flowService_despues_openai_agent\"")
  );

  assert.ok(!fs.existsSync(path.join(RAIZ, "services/remarketingCrm/remarketingCrmContextoOpenAI.js")));
  assert.ok(!openai.includes("remarketingCrm"));
  assert.ok(!openai.includes("textosRemarketing"));
  assert.ok(!openai.includes("remarketingCrmPrompt"));
  assert.ok(llamada.includes("flujoId"));
  assert.ok(!llamada.includes("remarketing"));
  assert.ok(!llamada.includes("precioRemarketing"));
  assert.ok(!repo.includes("listarEnviadosPorAlcance"));
  ok("10. OpenAI recibe flujoId sin campañas ni textos de Remarketing en el historial");
}

async function main() {
  try {
    await testIdentidadYParser();
    await testProgramacionIndependiente();
    await testCancelacionPorRespuesta();
    await testResetbotYPausa();
    await testConversionesYEjecucion();
    await testMultimediaDuplicadoYBorrado();
    await testSinIntegracionOpenAI();
    console.log("\n" + passed + " grupos OK");
  } finally {
    restaurarAxios();
  }
}

main().catch((err) => {
  restaurarAxios();
  console.error("❌", err);
  process.exit(1);
});
