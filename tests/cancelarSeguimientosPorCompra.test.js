/**
 * Compra confirmada cancela y bloquea el seguimiento CRM normal.
 * Supabase simulado. Sin SQL, sin Meta y sin campañas reales.
 * Ejecutar: node tests/cancelarSeguimientosPorCompra.test.js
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
const { registrarConversion } = require("../services/conversionService");
const {
  conversionBloqueaSeguimiento,
  buscarConversionQueBloquea,
  ultimaPuertaCrm,
  ultimaPuertaCrmLegacy,
} = require("../services/seguimiento/cancelarSeguimientosPorCompra");
const { programarSeguimientoV2EnFlujo } = require("../services/seguimientoV2/seguimientoV2Service");
const { enviarSeguimientoV2 } = require("../services/seguimientoV2/seguimientoV2Sender");
const { procesarSeguimientoV2Item } = require("../services/seguimientoV2/seguimientoV2Worker");
const { procesarSeguimientoItem } = require("../services/seguimiento/executeSeguimiento");
const { decidirPrecioRemarketing } = require("../services/openaiPrecioRemarketing");
const {
  FAMILIA_REMARKETING,
  FAMILIA_SEGUIMIENTO_CRM_V2,
  ESTADOS_SEGUIMIENTO_V2,
} = require("../services/seguimientoV2/constants");

const axiosGet = axios.get;
const axiosPost = axios.post;
const axiosPatch = axios.patch;

const RAIZ = path.join(__dirname, "..");
const USER = "11111111-1111-4111-8111-111111111111";
const NUM = "59171111111";
const OTRO_NUM = "59172222222";
const CONN = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CONN_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const FLUJO = "ffffffff-ffff-4fff-8fff-ffffffffffff";
const FLUJO_B = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const FRONTERA = "2026-12-08T11:00:00.000Z";
const ANTES = "2026-12-08T10:00:00.000Z";
const DESPUES = "2026-12-08T12:00:00.000Z";

let filas = [];
let conversiones = [];
let marcas = [];
let sesiones = [];
let patches = [];
let posts = [];
let gets = [];
let passed = 0;

function ok(nombre) {
  passed += 1;
  console.log("ok", nombre);
}

function q(url, key) {
  const match = String(url).match(new RegExp("(?:^|[?&])" + key + "=eq\\.([^&]+)"));
  return match ? decodeURIComponent(match[1]) : null;
}

function fila(extra) {
  return {
    id: "fila",
    usuario_id: USER,
    cliente_numero: NUM,
    conexion_whatsapp_id: CONN,
    flujo_id: FLUJO,
    familia: FAMILIA_SEGUIMIENTO_CRM_V2,
    estado: "pendiente",
    nodo_id: "nodo_seg",
    ...extra,
  };
}

function sesionActiva(extra = {}) {
  return {
    id: "sesion-activa",
    usuario_id: USER,
    cliente_numero: NUM,
    conexion_whatsapp_id: CONN,
    flujo_id: FLUJO,
    status: "active",
    current_node_id: "nodo_seg",
    started_at: FRONTERA,
    ...extra,
  };
}

function marcaResetbot(extra = {}) {
  return {
    id: "marca-resetbot",
    usuario_id: USER,
    cliente_numero: NUM,
    conexion_whatsapp_id: CONN,
    flujo_id: null,
    status: "cancelled",
    current_node_id: "resetbot",
    started_at: FRONTERA,
    ...extra,
  };
}

function conversionDe(extra = {}) {
  return {
    id: "conv-visita",
    usuario_id: USER,
    cliente_numero: NUM,
    conexion_whatsapp_id: CONN,
    flujo_id: FLUJO,
    creado_en: DESPUES,
    ...extra,
  };
}

function mismaClave(texto, row) {
  return (
    q(texto, "usuario_id") === String(row.usuario_id) &&
    q(texto, "cliente_numero") === String(row.cliente_numero) &&
    q(texto, "conexion_whatsapp_id") === String(row.conexion_whatsapp_id)
  );
}

function instalarMock() {
  filas = [];
  conversiones = [];
  marcas = [];
  sesiones = [];
  patches = [];
  posts = [];
  gets = [];

  axios.get = async (url) => {
    const texto = String(url);
    gets.push(texto);
    if (texto.includes("/crm_conversiones")) {
      return {
        data: conversiones.filter((row) => {
          if (!mismaClave(texto, row)) return false;
          if (texto.includes("flujo_id=is.null")) {
            return row.flujo_id == null || row.flujo_id === "";
          }
          const flujo = q(texto, "flujo_id");
          if (!flujo) return true;
          return String(row.flujo_id || "") === flujo;
        }),
      };
    }
    if (texto.includes("/flow_sessions")) {
      const lista = texto.includes("current_node_id=eq.resetbot")
        ? marcas
        : texto.includes("status=eq.active")
          ? sesiones
          : [];
      const flujo = q(texto, "flujo_id");
      return {
        data: lista.filter((row) => {
          if (!mismaClave(texto, row)) return false;
          if (flujo && String(row.flujo_id || "") !== flujo) return false;
          return true;
        }),
      };
    }
    if (texto.includes("/seguimientos_v2") || texto.includes("/seguimientos_programados")) {
      return { data: [] };
    }
    return { data: [] };
  };

  axios.post = async (url, body) => {
    posts.push({ url, body });
    if (String(url).includes("/crm_conversiones")) {
      const row = {
        id: "conv-" + (conversiones.length + 1),
        creado_en: "2026-12-08T12:00:00.000Z",
        ...body,
      };
      conversiones.push(row);
      return { data: [row] };
    }
    if (String(url).includes("/seguimientos_v2")) {
      const rows = (Array.isArray(body) ? body : [body]).map((row, index) => ({
        ...row,
        id: "prog-" + (filas.length + index + 1),
      }));
      filas.push(...rows);
      return { data: rows };
    }
    return { data: [] };
  };

  axios.patch = async (url, body) => {
    patches.push({ url, body });
    const texto = String(url);
    const tabla = texto.includes("/seguimientos_programados")
      ? "legacy"
      : texto.includes("/seguimientos_v2")
        ? "v2"
        : "";
    if (!tabla) return { data: [] };

    const estados = texto.includes("estado=in.(")
      ? decodeURIComponent(texto.split("estado=in.(")[1].split(")")[0]).split(",")
      : texto.includes("estado=eq.")
        ? [q(texto, "estado")]
        : null;
    const tocadas = filas.filter((row) => {
      if (tabla === "legacy" && row.tabla !== "legacy") return false;
      if (tabla === "v2" && row.tabla === "legacy") return false;
      if (q(texto, "id") && q(texto, "id") !== String(row.id)) return false;
      if (q(texto, "usuario_id") !== String(row.usuario_id)) return false;
      if (q(texto, "cliente_numero") !== String(row.cliente_numero)) return false;
      if (q(texto, "conexion_whatsapp_id") !== String(row.conexion_whatsapp_id)) return false;
      const flujo = q(texto, "flujo_id");
      if (flujo && String(row.flujo_id || "") !== flujo) return false;
      const familia = q(texto, "familia");
      if (familia && String(row.familia || "") !== familia) return false;
      if (estados && !estados.includes(String(row.estado))) return false;
      if (texto.includes("nodo_id.neq.crm_recordatorio") && row.nodo_id === "crm_recordatorio") {
        return false;
      }
      return true;
    });
    tocadas.forEach((row) => Object.assign(row, body));
    return { data: tocadas.map((row) => ({ ...row })) };
  };
}

function restaurarAxios() {
  axios.get = axiosGet;
  axios.post = axiosPost;
  axios.patch = axiosPatch;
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
        contenido: "Seguimiento de venta",
      },
    ],
  };
  return {
    id: "nodo_sv",
    type: "seguimiento_crm_v2",
    data,
    html:
      '<textarea class="seguimiento-v2-data">' + JSON.stringify(data) + "</textarea>",
  };
}

function leer(rel) {
  return fs.readFileSync(path.join(RAIZ, rel), "utf8");
}

async function testCompraConFlujo() {
  instalarMock();
  filas = [
    fila({ id: "v2-pend", estado: "pendiente" }),
    fila({ id: "v2-proc", estado: "procesando" }),
    fila({ id: "v2-enviado", estado: "enviado" }),
    fila({ id: "v2-otro-cliente", cliente_numero: OTRO_NUM, estado: "pendiente" }),
    fila({ id: "v2-otra-conexion", conexion_whatsapp_id: CONN_B, estado: "pendiente" }),
    fila({ id: "v2-otro-flujo", flujo_id: FLUJO_B, estado: "pendiente" }),
    fila({
      id: "rm-pend",
      familia: FAMILIA_REMARKETING,
      estado: "pendiente",
    }),
    fila({ id: "leg-pend", tabla: "legacy", estado: "pendiente", familia: null }),
    fila({ id: "leg-proc", tabla: "legacy", estado: "procesando", familia: null }),
    fila({ id: "leg-enviado", tabla: "legacy", estado: "enviado", familia: null }),
    fila({
      id: "leg-otro-flujo",
      tabla: "legacy",
      flujo_id: FLUJO_B,
      estado: "pendiente",
      familia: null,
    }),
    fila({
      id: "leg-recordatorio",
      tabla: "legacy",
      nodo_id: "crm_recordatorio",
      flujo_id: null,
      estado: "pendiente",
      familia: null,
    }),
    fila({
      id: "leg-otra-conexion",
      tabla: "legacy",
      conexion_whatsapp_id: CONN_B,
      estado: "pendiente",
      familia: null,
    }),
  ];

  const row = await registrarConversion({
    usuarioId: USER,
    flujoId: FLUJO,
    nodoId: "nodo_conversion",
    clienteNumero: NUM,
    conexionWhatsappId: CONN,
    valor: 80,
    moneda: "BOB",
    origen: "flujo",
  });

  assert.ok(row && row.id);
  assert.strictEqual(filas.find((f) => f.id === "v2-pend").estado, "cancelado");
  assert.strictEqual(filas.find((f) => f.id === "v2-proc").estado, "cancelado");
  assert.strictEqual(filas.find((f) => f.id === "v2-enviado").estado, "enviado");
  assert.strictEqual(filas.find((f) => f.id === "v2-otro-cliente").estado, "pendiente");
  assert.strictEqual(filas.find((f) => f.id === "v2-otra-conexion").estado, "pendiente");
  assert.strictEqual(filas.find((f) => f.id === "v2-otro-flujo").estado, "pendiente");
  assert.strictEqual(filas.find((f) => f.id === "rm-pend").estado, "cancelado");
  assert.strictEqual(filas.find((f) => f.id === "leg-pend").estado, "cancelado");
  assert.strictEqual(filas.find((f) => f.id === "leg-proc").estado, "cancelado");
  assert.strictEqual(filas.find((f) => f.id === "leg-enviado").estado, "enviado");
  assert.strictEqual(filas.find((f) => f.id === "leg-otro-flujo").estado, "pendiente");
  assert.strictEqual(filas.find((f) => f.id === "leg-recordatorio").estado, "pendiente");
  assert.strictEqual(filas.find((f) => f.id === "leg-otra-conexion").estado, "pendiente");

  const crm = patches.find(
    (patch) =>
      patch.url.includes("/seguimientos_v2") &&
      patch.url.includes("familia=eq.seguimiento_crm_v2")
  );
  const legacy = patches.find((patch) => patch.url.includes("/seguimientos_programados"));
  const remarketing = patches.find(
    (patch) =>
      patch.url.includes("/seguimientos_v2") && patch.url.includes("familia=eq.remarketing")
  );
  assert.ok(crm.url.includes("flujo_id=eq." + FLUJO));
  assert.ok(crm.url.includes("estado=in.(pendiente,procesando)"));
  assert.ok(!crm.url.includes(OTRO_NUM));
  assert.ok(!crm.url.includes(CONN_B));
  assert.ok(legacy.url.includes("flujo_id=eq." + FLUJO));
  assert.ok(legacy.url.includes("nodo_id.neq.crm_recordatorio"));
  assert.ok(remarketing.url.includes("familia=eq.remarketing"));
  ok("1-2 y 5-9. La compra del flujo cancela CRM V2 y legacy pendiente o procesando, y deja intacto el resto");
}

async function testCompraManualYEndpoint() {
  instalarMock();
  filas = [
    fila({ id: "manual-a", estado: "pendiente" }),
    fila({ id: "manual-b", flujo_id: FLUJO_B, estado: "pendiente" }),
    fila({ id: "manual-otra", conexion_whatsapp_id: CONN_B, estado: "pendiente" }),
    fila({
      id: "manual-recordatorio",
      tabla: "legacy",
      nodo_id: "crm_recordatorio",
      flujo_id: null,
      estado: "pendiente",
      familia: null,
    }),
  ];

  await registrarConversion({
    usuarioId: USER,
    clienteNumero: NUM,
    conexionWhatsappId: CONN,
    valor: 10,
    moneda: "USD",
    origen: "manual",
  });

  assert.strictEqual(conversiones.length, 1);
  assert.strictEqual(filas.find((f) => f.id === "manual-a").estado, "pendiente");
  assert.strictEqual(filas.find((f) => f.id === "manual-b").estado, "pendiente");
  assert.strictEqual(filas.find((f) => f.id === "manual-otra").estado, "pendiente");
  assert.strictEqual(filas.find((f) => f.id === "manual-recordatorio").estado, "pendiente");
  assert.ok(
    !patches.some(
      (patch) =>
        patch.url.includes("familia=eq.seguimiento_crm_v2") ||
        patch.url.includes("/seguimientos_programados")
    )
  );

  instalarMock();
  filas = [
    fila({ id: "endpoint", estado: "pendiente" }),
    fila({ id: "endpoint-otro-flujo", flujo_id: FLUJO_B, estado: "pendiente" }),
  ];
  await registrarConversion({
    usuarioId: USER,
    flujoId: FLUJO,
    nodoId: null,
    clienteNumero: NUM,
    conexionWhatsappId: CONN,
    valor: 20,
    moneda: "USD",
    origen: "webhook",
    metadata: { source: "api" },
  });
  assert.strictEqual(filas.find((f) => f.id === "endpoint").estado, "cancelado");
  assert.strictEqual(filas.find((f) => f.id === "endpoint-otro-flujo").estado, "pendiente");

  const flujo = leer("services/flowService.js");
  const clientes = leer("services/clientesService.js");
  const ruta = leer("routes/flujosApi.js");
  assert.ok(flujo.includes("registrarConversion({"));
  assert.ok(clientes.includes('origen: "manual"'));
  assert.ok(ruta.includes('router.post("/api/flujos/conversiones"'));
  assert.ok(ruta.includes("registrarConversion({"));
  ok("3-4. La compra sin flujo no cancela ningún seguimiento; la compra con flujo cancela solo ese flujo");
}

async function testCarreraAntesDelPost() {
  instalarMock();
  const item = fila({
    id: "carrera",
    estado: ESTADOS_SEGUIMIENTO_V2.PROCESANDO,
    tipo: "texto",
    contenido: "¿Seguimos con la oferta?",
    run_at: "2026-12-08T11:00:00.000Z",
  });
  let lecturas = 0;
  let cancelaciones = 0;
  let postsMeta = 0;

  const resultado = await enviarSeguimientoV2(item, {
    deps: {
      existeMensajePorSeguimientoV2Id: async () => null,
      resolverConexionV2: async () => ({ id: CONN, phone_id: "phone", token: "tok" }),
      evaluarVentana24hSeguimientoV2: async () => ({ permitir: true }),
      obtenerCrmPorId: async () => ({ ...item }),
      buscarConversionCrm: async () => {
        lecturas += 1;
        if (lecturas === 1) return null;
        return {
          id: "conv-carrera",
          usuario_id: USER,
          cliente_numero: NUM,
          conexion_whatsapp_id: CONN,
          flujo_id: FLUJO,
        };
      },
      cancelarCrmSiProcesando: async () => {
        cancelaciones += 1;
        item.estado = "cancelado";
        return { ...item };
      },
      enviarTextoWhatsApp: async (_numero, _texto, opciones) => {
        const decision = await opciones.comprobarCrmAntesDelPost();
        if (decision?.bloquear) {
          const error = new Error(decision.motivo);
          error.bloqueoCrm = decision;
          throw error;
        }
        postsMeta += 1;
        return { whatsapp_message_id: "wamid.no" };
      },
    },
  });

  assert.strictEqual(resultado.ok, false);
  assert.strictEqual(resultado.bloqueadoCrm, true);
  assert.strictEqual(resultado.motivo, "conversion_registrada");
  assert.strictEqual(postsMeta, 0);
  assert.strictEqual(lecturas, 2);
  assert.strictEqual(cancelaciones, 1);

  const legacy = fila({
    id: "carrera-legacy",
    tabla: "legacy",
    estado: "procesando",
    familia: null,
  });
  let lecturasLegacy = 0;
  const primera = await ultimaPuertaCrmLegacy(legacy, {
    obtenerLegacyPorId: async () => ({ ...legacy }),
    buscarConversionCrm: async () => {
      lecturasLegacy += 1;
      return null;
    },
    cancelarLegacySiProcesando: async () => null,
  });
  const segunda = await ultimaPuertaCrmLegacy(legacy, {
    obtenerLegacyPorId: async () => ({ ...legacy }),
    buscarConversionCrm: async () => ({
      id: "conv-legacy",
      usuario_id: USER,
      cliente_numero: NUM,
      conexion_whatsapp_id: CONN,
      flujo_id: FLUJO,
    }),
    cancelarLegacySiProcesando: async () => ({ estado: "cancelado" }),
  });
  assert.strictEqual(primera.bloquear, false);
  assert.strictEqual(segunda.bloquear, true);
  assert.strictEqual(segunda.motivo, "conversion_registrada");
  assert.strictEqual(lecturasLegacy, 1);

  const execute = leer("services/seguimiento/executeSeguimiento.js");
  const whatsapp = leer("services/whatsappService.js");
  assert.ok(execute.includes("comprobarCrmAntesDelPost"));
  assert.ok(execute.includes("ultimaPuertaCrmLegacy(item)"));
  assert.ok(whatsapp.includes("await aplicarComprobacionCrmInmediata(opciones);"));
  assert.ok(whatsapp.includes("await aplicarComprobacionCrmInmediata(opcionesEnvio);"));
  ok("10. Una compra entre la reserva y el POST no llama a Meta");
}

async function puertaDe(item) {
  return ultimaPuertaCrm(item, {
    obtenerCrmPorId: async (id) => ({ ...item, id, estado: "procesando" }),
    buscarConversionCrm: buscarConversionQueBloquea,
    cancelarCrmSiProcesando: async () => ({ estado: "cancelado" }),
  });
}

async function testNodoDespuesDeLaCompra() {
  instalarMock();
  sesiones = [sesionActiva()];
  conversiones = [conversionDe({ id: "conv-ya", creado_en: DESPUES })];

  const programado = await programarSeguimientoV2EnFlujo({
    numero: NUM,
    usuarioId: USER,
    flujoId: FLUJO,
    nodoId: "nodo_sv",
    nodo: nodoSeguimiento(),
    conexionWhatsappId: CONN,
  });
  assert.strictEqual(programado.programados, 0);
  assert.strictEqual(programado.motivo, "conversion_registrada");
  assert.ok(!posts.some((post) => String(post.url).includes("/seguimientos_v2")));

  const otro = await programarSeguimientoV2EnFlujo({
    numero: NUM,
    usuarioId: USER,
    flujoId: FLUJO_B,
    nodoId: "nodo_sv",
    nodo: nodoSeguimiento(),
    conexionWhatsappId: CONN,
  });
  assert.ok(otro.programados > 0);

  const bloqueo = await puertaDe(
    fila({ id: "posterior", estado: "procesando", tipo: "texto", contenido: "oferta" })
  );
  assert.strictEqual(bloqueo.bloquear, true);
  assert.strictEqual(bloqueo.motivo, "conversion_registrada");
  assert.ok(
    gets.some(
      (url) =>
        url.includes("/crm_conversiones") &&
        url.includes("flujo_id=eq." + FLUJO) &&
        !url.includes("flujo_id.is.null")
    )
  );
  ok("11. Un seguimiento programado después de la compra, dentro de la misma visita, sigue bloqueado");
}

async function testVisitaNueva() {
  instalarMock();
  marcas = [marcaResetbot({ started_at: FRONTERA })];
  sesiones = [sesionActiva({ started_at: ANTES })];
  conversiones = [conversionDe({ creado_en: ANTES })];
  const antesDeReset = await programarSeguimientoV2EnFlujo({
    numero: NUM,
    usuarioId: USER,
    flujoId: FLUJO,
    nodoId: "nodo_sv",
    nodo: nodoSeguimiento(),
    conexionWhatsappId: CONN,
  });
  assert.ok(antesDeReset.programados > 0);
  const puertaReset = await puertaDe(
    fila({ id: "antes-reset", estado: "procesando", tipo: "texto", contenido: "oferta" })
  );
  assert.strictEqual(puertaReset.bloquear, false);

  instalarMock();
  sesiones = [sesionActiva({ started_at: FRONTERA })];
  conversiones = [conversionDe({ creado_en: ANTES })];
  const antesDeSesion = await programarSeguimientoV2EnFlujo({
    numero: NUM,
    usuarioId: USER,
    flujoId: FLUJO,
    nodoId: "nodo_sv",
    nodo: nodoSeguimiento(),
    conexionWhatsappId: CONN,
  });
  assert.ok(antesDeSesion.programados > 0);
  const puertaSesion = await puertaDe(
    fila({ id: "antes-sesion", estado: "procesando", tipo: "texto", contenido: "oferta" })
  );
  assert.strictEqual(puertaSesion.bloquear, false);

  instalarMock();
  sesiones = [sesionActiva({ started_at: FRONTERA })];
  conversiones = [conversionDe({ creado_en: FRONTERA })];
  const enLaVisita = await programarSeguimientoV2EnFlujo({
    numero: NUM,
    usuarioId: USER,
    flujoId: FLUJO,
    nodoId: "nodo_sv",
    nodo: nodoSeguimiento(),
    conexionWhatsappId: CONN,
  });
  assert.strictEqual(enLaVisita.programados, 0);
  assert.strictEqual(enLaVisita.motivo, "conversion_registrada");
  const puertaIgual = await puertaDe(
    fila({ id: "en-visita", estado: "procesando", tipo: "texto", contenido: "oferta" })
  );
  assert.strictEqual(puertaIgual.bloquear, true);

  instalarMock();
  sesiones = [sesionActiva()];
  conversiones = [
    conversionDe({ id: "conv-otro-cliente", cliente_numero: OTRO_NUM, creado_en: DESPUES }),
    conversionDe({
      id: "conv-otra-conexion",
      conexion_whatsapp_id: CONN_B,
      creado_en: DESPUES,
    }),
  ];
  filas = [
    fila({ id: "propio", estado: "pendiente" }),
    fila({ id: "otro-cliente", cliente_numero: OTRO_NUM, estado: "pendiente" }),
    fila({ id: "otra-conexion", conexion_whatsapp_id: CONN_B, estado: "pendiente" }),
  ];
  await registrarConversion({
    usuarioId: USER,
    flujoId: FLUJO,
    nodoId: "nodo_conversion",
    clienteNumero: OTRO_NUM,
    conexionWhatsappId: CONN,
    valor: 15,
    moneda: "BOB",
    origen: "flujo",
  });
  assert.strictEqual(filas.find((f) => f.id === "propio").estado, "pendiente");
  assert.strictEqual(filas.find((f) => f.id === "otra-conexion").estado, "pendiente");
  assert.strictEqual(filas.find((f) => f.id === "otro-cliente").estado, "cancelado");
  const puertaAjena = await puertaDe(
    fila({ id: "propio-envio", estado: "procesando", tipo: "texto", contenido: "oferta" })
  );
  assert.strictEqual(puertaAjena.bloquear, false);

  const recordatorio = fila({
    id: "recordatorio",
    tabla: "legacy",
    nodo_id: "crm_recordatorio",
    flujo_id: null,
    estado: "procesando",
    familia: null,
  });
  const puertaRecordatorio = await ultimaPuertaCrmLegacy(recordatorio, {
    obtenerLegacyPorId: async () => {
      throw new Error("el recordatorio no debe releerse");
    },
    buscarConversionCrm: async () => {
      throw new Error("el recordatorio no debe consultar compras");
    },
  });
  assert.strictEqual(puertaRecordatorio.bloquear, false);
  ok("visita. La compra anterior a la visita no bloquea; la de la visita sí; cliente, conexión y recordatorio quedan aislados");
}

async function testRemarketingIntacta() {
  const envio = {
    id: "rm",
    usuario_id: USER,
    cliente_numero: NUM,
    conexion_whatsapp_id: CONN,
    flujo_id: FLUJO,
    familia: FAMILIA_REMARKETING,
    estado: "enviado",
    enviado_en: "2026-12-08T10:00:00.000Z",
    meta_message_id: "wamid.rm",
  };
  const cerrado = decidirPrecioRemarketing({
    precio: "70 Bs.",
    envios: [envio],
    conversiones: [
      {
        id: "conv",
        usuario_id: USER,
        cliente_numero: NUM,
        conexion_whatsapp_id: CONN,
        flujo_id: FLUJO_B,
        creado_en: "2026-12-08T11:00:00.000Z",
      },
    ],
    alcance: {
      usuarioId: USER,
      numero: NUM,
      conexionWhatsappId: CONN,
      flujoId: FLUJO,
    },
  });
  assert.strictEqual(cerrado.aplica, false);
  assert.strictEqual(cerrado.motivo, "conversion_posterior");

  const rm = leer("services/remarketingCrm/remarketingCrmService.js");
  const precio = leer("services/openaiPrecioRemarketing.js");
  assert.ok(!rm.includes("programacionBloqueadaPorCompra"));
  assert.ok(!rm.includes("cancelarSeguimientosCrmPorConversion"));
  assert.ok(precio.includes("familia=eq.${encodeURIComponent(FAMILIA_REMARKETING)}"));
  assert.ok(!precio.includes("seguimiento_crm_v2"));
  ok("12. Remarketing y Precio Remarketing conservan su cierre y no usan la cancelación CRM");
}

function testIdentidad() {
  const base = {
    usuario_id: USER,
    cliente_numero: NUM,
    conexion_whatsapp_id: CONN,
    flujo_id: FLUJO,
  };
  assert.strictEqual(
    conversionBloqueaSeguimiento(base, { ...base, creado_en: DESPUES }, FRONTERA),
    true
  );
  assert.strictEqual(
    conversionBloqueaSeguimiento(base, { ...base, creado_en: FRONTERA }, FRONTERA),
    true
  );
  assert.strictEqual(
    conversionBloqueaSeguimiento(base, { ...base, creado_en: ANTES }, FRONTERA),
    false
  );
  assert.strictEqual(
    conversionBloqueaSeguimiento(
      base,
      { ...base, flujo_id: null, creado_en: DESPUES },
      FRONTERA
    ),
    false
  );
  assert.strictEqual(
    conversionBloqueaSeguimiento(base, { ...base, flujo_id: FLUJO_B, creado_en: DESPUES }, FRONTERA),
    false
  );
  assert.strictEqual(
    conversionBloqueaSeguimiento(base, { ...base, conexion_whatsapp_id: CONN_B }),
    false
  );
  assert.strictEqual(
    conversionBloqueaSeguimiento(base, { ...base, cliente_numero: OTRO_NUM }),
    false
  );
  assert.strictEqual(
    conversionBloqueaSeguimiento(
      { ...base, flujo_id: null },
      { ...base, flujo_id: FLUJO }
    ),
    false
  );
  ok("identidad. Usuario, cliente, conexión y flujo cuando la compra lo trae");
}

function decisionBloqueada(decision) {
  const error = new Error(decision?.motivo || "bloqueado");
  error.bloqueoCrm = decision || { motivo: "comprobacion_crm_no_disponible" };
  throw error;
}

async function correrRecuperacionV2({ contenido, buscar, duranteLectura, cancelarEnPuerta }) {
  let estado = "pendiente";
  let posts = 0;
  let lecturas = 0;
  const item = fila({
    id: "v2-reintento",
    estado: "pendiente",
    tipo: "texto",
    contenido,
    flujo_id: FLUJO,
  });
  const resultado = await procesarSeguimientoV2Item(item, {
    deps: {
      estaBotPausado: async () => false,
      reservarParaEnvio: async () => {
        if (estado !== "pendiente") return null;
        estado = "procesando";
        return { ...item, estado };
      },
      obtenerPorId: async () => ({ ...item, estado }),
      insertarLog: async () => null,
      actualizarEstadoSiEn: async (_id, nuevo, desde) => {
        if (!(desde || []).map(String).includes(estado)) return null;
        estado = nuevo;
        return { ...item, estado };
      },
      enviarSeguimientoV2: (pre) =>
        enviarSeguimientoV2(pre, {
          deps: {
            existeMensajePorSeguimientoV2Id: async () => null,
            resolverConexionV2: async () => ({ id: CONN, phone_id: "phone", token: "tok" }),
            evaluarVentana24hSeguimientoV2: async () => ({ permitir: true }),
            obtenerCrmPorId: async () => ({
              ...pre,
              estado: "procesando",
              familia: FAMILIA_SEGUIMIENTO_CRM_V2,
              flujo_id: FLUJO,
            }),
            buscarConversionCrm: async () => {
              lecturas += 1;
              if (duranteLectura) {
                duranteLectura(lecturas, (nuevo) => {
                  estado = nuevo;
                });
              }
              return buscar(lecturas);
            },
            cancelarCrmSiProcesando: async () => {
              if (!cancelarEnPuerta || estado !== "procesando") return null;
              estado = "cancelado";
              return { ...item, estado };
            },
            enviarTextoWhatsApp: async (_numero, _texto, opciones) => {
              const decision = await opciones.comprobarCrmAntesDelPost();
              if (decision?.bloquear) decisionBloqueada(decision);
              posts += 1;
              return { whatsapp_message_id: "wamid.reintento" };
            },
          },
        }),
    },
  });
  return { resultado, estado, posts };
}

async function testRecuperacionLecturaV2() {
  const fallo = await correrRecuperacionV2({
    contenido: "seguimiento",
    buscar: (lectura) => {
      if (lectura === 1) return null;
      throw new Error("timeout supabase");
    },
  });
  assert.strictEqual(fallo.resultado.ok, false);
  assert.strictEqual(fallo.resultado.motivo, "comprobacion_crm_no_disponible");
  assert.strictEqual(fallo.estado, "pendiente");
  assert.strictEqual(fallo.posts, 0);

  const cancelada = await correrRecuperacionV2({
    contenido: "seguimiento",
    duranteLectura: (lectura, marcar) => {
      if (lectura >= 2) marcar("cancelado");
    },
    buscar: (lectura) => {
      if (lectura === 1) return null;
      throw new Error("timeout supabase");
    },
  });
  assert.strictEqual(cancelada.estado, "cancelado");
  assert.strictEqual(cancelada.posts, 0);

  const enviada = await correrRecuperacionV2({
    contenido: "seguimiento",
    duranteLectura: (lectura, marcar) => {
      if (lectura >= 2) marcar("enviado");
    },
    buscar: (lectura) => {
      if (lectura === 1) return null;
      throw new Error("timeout supabase");
    },
  });
  assert.strictEqual(enviada.estado, "enviado");
  assert.strictEqual(enviada.posts, 0);

  const compra = await correrRecuperacionV2({
    contenido: "seguimiento",
    cancelarEnPuerta: true,
    buscar: () => conversionDe({ id: "conv-reintento", creado_en: DESPUES }),
  });
  assert.strictEqual(compra.resultado.motivo, "conversion_registrada");
  assert.strictEqual(compra.estado, "cancelado");
  assert.strictEqual(compra.posts, 0);

  const otro = await correrRecuperacionV2({
    contenido: "",
    buscar: () => null,
  });
  assert.strictEqual(otro.resultado.motivo, "contenido_vacio");
  assert.strictEqual(otro.estado, "fallido");
  assert.strictEqual(otro.posts, 0);
  ok("recuperación V2. Fallo de lectura vuelve a pendiente; compra cancela; otro error sigue en fallido");
}

async function testRecuperacionLectura() {
  await testRecuperacionLecturaV2();

  let filaLegacy = null;
  let postsLegacy = 0;
  let lecturasLegacy = 0;
  let efectoSegundaLectura = null;

  function legacyBase() {
    return {
      id: "legacy-reintento",
      usuario_id: USER,
      cliente_numero: NUM,
      conexion_whatsapp_id: CONN,
      flujo_id: FLUJO,
      nodo_id: "nodo_seg",
      estado: "pendiente",
      mensaje_tipo: "texto",
      mensaje_payload: { tipo: "texto", texto: "Hola legacy" },
      paso_index: 0,
    };
  }

  axios.get = async (url) => {
    const texto = String(url);
    if (texto.includes("/crm_conversiones")) {
      lecturasLegacy += 1;
      if (filaLegacy.modo === "conversion") {
        return { data: [conversionDe({ creado_en: DESPUES })] };
      }
      if (lecturasLegacy >= 2 && efectoSegundaLectura) {
        filaLegacy.estado = efectoSegundaLectura;
        throw new Error("timeout supabase");
      }
      if (filaLegacy.modo === "fallo" && lecturasLegacy >= 2) {
        throw new Error("timeout supabase");
      }
      return { data: [] };
    }
    if (texto.includes("/flow_sessions")) {
      return {
        data: [
          {
            id: "sesion-legacy",
            usuario_id: USER,
            cliente_numero: NUM,
            conexion_whatsapp_id: CONN,
            flujo_id: FLUJO,
            status: "active",
            current_node_id: "nodo_seg",
            started_at: FRONTERA,
          },
        ],
      };
    }
    if (texto.includes("/conexiones_whatsapp")) {
      return {
        data: [{ id: CONN, token: "tok", phone_id: "phone-legacy", activo: true, nombre: "Linea" }],
      };
    }
    if (texto.includes("/seguimientos_programados") && texto.includes("id=eq.")) {
      return { data: [{ ...filaLegacy }] };
    }
    return { data: [] };
  };

  axios.post = async (url) => {
    if (String(url).includes("graph.facebook.com")) {
      postsLegacy += 1;
      return { data: { messages: [{ id: "wamid.legacy" }] } };
    }
    return { data: [] };
  };

  axios.patch = async (url, body) => {
    const texto = String(url);
    if (!texto.includes("/seguimientos_programados") || !texto.includes("id=eq.")) {
      return { data: [] };
    }
    const exigido = q(texto, "estado");
    if (exigido && filaLegacy.estado !== exigido) return { data: [] };
    Object.assign(filaLegacy, body);
    return { data: [{ ...filaLegacy }] };
  };

  async function correr(modo, extra = {}) {
    lecturasLegacy = 0;
    postsLegacy = 0;
    efectoSegundaLectura = extra.efecto || null;
    filaLegacy = { ...legacyBase(), ...extra.fila, modo };
    const resultado = await procesarSeguimientoItem(filaLegacy, null);
    return { resultado, estado: filaLegacy.estado, posts: postsLegacy };
  }

  const fallo = await correr("fallo");
  assert.strictEqual(fallo.resultado.motivo, "comprobacion_crm_no_disponible");
  assert.strictEqual(fallo.estado, "pendiente");
  assert.strictEqual(fallo.posts, 0);

  const cancelada = await correr("fallo", { efecto: "cancelado" });
  assert.strictEqual(cancelada.estado, "cancelado");
  assert.strictEqual(cancelada.posts, 0);

  const enviada = await correr("fallo", { efecto: "enviado" });
  assert.strictEqual(enviada.estado, "enviado");
  assert.strictEqual(enviada.posts, 0);

  const compra = await correr("conversion");
  assert.strictEqual(compra.resultado.motivo, "conversion_registrada");
  assert.strictEqual(compra.estado, "cancelado");
  assert.strictEqual(compra.posts, 0);

  const otro = await correr("otro", {
    fila: { mensaje_payload: { tipo: "texto", texto: "" } },
  });
  assert.notStrictEqual(otro.resultado.motivo, "comprobacion_crm_no_disponible");
  assert.strictEqual(otro.estado, "cancelado");
  assert.strictEqual(otro.posts, 0);
  ok("recuperación legacy. Fallo de lectura vuelve a pendiente; cancelado y enviado no se reescriben");
}

async function main() {
  try {
    testIdentidad();
    await testCompraConFlujo();
    await testCompraManualYEndpoint();
    await testCarreraAntesDelPost();
    await testNodoDespuesDeLaCompra();
    await testVisitaNueva();
    await testRemarketingIntacta();
    await testRecuperacionLectura();
    console.log("\n" + passed + " pruebas ok");
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  } finally {
    restaurarAxios();
  }
}

main();
