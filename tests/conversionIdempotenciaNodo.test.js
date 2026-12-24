/**
 * Idempotencia controlada del nodo Conversión.
 * Mocks y datos simulados. No carga .env, no inicia server.js y no consulta Supabase real.
 * Ejecutar: node --test --test-concurrency=1 tests/conversionIdempotenciaNodo.test.js
 */
process.env.SUPABASE_URL = "http://conversion-idempotencia-nodo.test";
process.env.SUPABASE_SECRET_KEY = "test-no-real";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const test = require("node:test");
const axios = require("axios");

const waPath = require.resolve("../services/whatsappService");
require.cache[waPath] = {
  id: waPath,
  filename: waPath,
  loaded: true,
  exports: {
    enviarTextoWhatsApp: async () => {},
    enviarMediaWhatsApp: async () => {},
    enviarBotonesWhatsApp: async () => {},
  },
};

const { ejecutarFlujo } = require("../services/flowService");
const { registrarConversion } = require("../services/conversionService");
const { resolverClaveConversionNodo } = require("../services/conversionNodoClave");

const USER = "11111111-1111-4111-8111-111111111111";
const OTHER_USER = "22222222-2222-4222-8222-222222222222";
const LINE_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const LINE_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const PHONE = "59170000001";
const FLOW = "ffffffff-ffff-4fff-8fff-ffffffffffff";
const OTHER_FLOW = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const NODE_A = "nodo_conversion_a";
const NODE_B = "nodo_conversion_b";
const LECTOR = "nodo_lector";
const ESTADO_1 = 91;
const ESTADO_2 = 92;

const axiosGet = axios.get;
const axiosPost = axios.post;
const axiosPatch = axios.patch;

function nodoConversion(id) {
  return {
    id,
    className: "conversion-node",
    html:
      '<div class="conversion-title">Venta</div><textarea class="conversion-data">{"valor":40,"moneda":"BOB","origen":"flujo","tipo":"venta"}</textarea>',
  };
}

function flujoConversion() {
  return {
    nodos: [{ id: "nodo_inicio", className: "node-start", html: "" }, nodoConversion(NODE_A)],
    conexiones: [{ desde: "nodo_inicio", hasta: NODE_A }],
  };
}

function flujoDosConversiones() {
  return {
    nodos: [
      { id: "nodo_inicio", className: "node-start", html: "" },
      nodoConversion(NODE_A),
      nodoConversion(NODE_B),
    ],
    conexiones: [
      { desde: "nodo_inicio", hasta: NODE_A },
      { desde: NODE_A, hasta: NODE_B },
    ],
  };
}

function flujoConLector() {
  return {
    nodos: [
      { id: "nodo_inicio", className: "node-start", html: "" },
      { id: LECTOR, className: "lector-pago-node", html: "lector" },
      nodoConversion(NODE_A),
    ],
    conexiones: [
      { desde: "nodo_inicio", hasta: LECTOR },
      { desde: LECTOR, hasta: NODE_A },
    ],
  };
}

function estadoLector(overrides = {}) {
  return {
    id: ESTADO_1,
    usuario_id: USER,
    cliente_numero: PHONE,
    conexion_whatsapp_id: LINE_A,
    flujo_id: FLOW,
    nodo_id: LECTOR,
    esperando_pago: false,
    estado_pago: "valido",
    pagado_en: "2026-12-01T14:50:00.000Z",
    ...overrides,
  };
}

function crearDb(extra = {}) {
  return {
    conversiones: [],
    atribuciones: [],
    leads: [
      {
        id: "lead-a",
        usuario_id: USER,
        cliente_numero: PHONE,
        conexion_whatsapp_id: LINE_A,
        message_id: "wamid.A",
        ctwa_ad_id: "ad-A",
        source_type: "ad",
        evento_en: "2026-12-01T14:00:00.000Z",
      },
    ],
    lector: [estadoLector(), estadoLector({ id: ESTADO_2 })],
    sesiones: [],
    clientes: [
      {
        id: "cli-1",
        numero: PHONE,
        usuario_id: USER,
        estado_embudo: "interesado",
      },
    ],
    conversaciones: [
      {
        usuario_id: USER,
        cliente_numero: PHONE,
        conexion_whatsapp_id: LINE_A,
      },
    ],
    conexiones: [{ id: LINE_A, usuario_id: USER }],
    fallarAtribucion: false,
    fallarLecturaLector: false,
    lecturasLector: [],
    ...extra,
  };
}

function instalarAxios(db) {
  axios.get = async (url) => {
    const texto = String(url);
    if (!texto.includes("conversion-idempotencia-nodo.test") && !texto.includes("example.supabase.co")) {
      throw new Error("llamada de red no simulada: " + texto);
    }
    const parsed = new URL(texto);
    if (parsed.pathname.endsWith("/crm_conversiones")) {
      const id = (parsed.searchParams.get("id") || "").replace(/^eq\./, "");
      return { data: db.conversiones.filter((row) => !id || String(row.id) === String(id)) };
    }
    if (parsed.pathname.endsWith("/macbot_venta_atribuciones")) {
      const conversionId = (parsed.searchParams.get("conversion_id") || "").replace(/^eq\./, "");
      return { data: db.atribuciones.filter((row) => String(row.conversion_id) === String(conversionId)) };
    }
    if (parsed.pathname.endsWith("/macbot_ctwa_leads")) return { data: db.leads };
    if (parsed.pathname.endsWith("/lector_pagos_estado")) {
      db.lecturasLector.push(texto);
      if (db.fallarLecturaLector) {
        const err = new Error("lector caido");
        err.response = { status: 500, data: { message: "lector caido" } };
        throw err;
      }
      const id = (parsed.searchParams.get("id") || "").replace(/^eq\./, "");
      if (!id) {
        throw new Error("consulta ambigua del lector: " + texto);
      }
      return { data: db.lector.filter((row) => String(row.id) === String(id)) };
    }
    if (parsed.pathname.endsWith("/flow_sessions")) return { data: db.sesiones };
    if (parsed.pathname.endsWith("/clientes")) return { data: db.clientes };
    if (parsed.pathname.endsWith("/conversaciones")) return { data: db.conversaciones };
    if (parsed.pathname.endsWith("/conexiones_whatsapp")) return { data: db.conexiones };
    return { data: [] };
  };

  axios.post = async (url, body) => {
    const texto = String(url);
    if (texto.includes("/crm_conversiones")) {
      if (body.id && db.conversiones.some((row) => String(row.id) === String(body.id))) {
        const err = new Error("duplicate key");
        err.response = { status: 409, data: { code: "23505", message: "duplicate key value" } };
        throw err;
      }
      const row = {
        ...body,
        id: body.id || `conv-${db.conversiones.length + 1}`,
        creado_en: "2026-12-01T15:00:00.000Z",
      };
      db.conversiones.push(row);
      return { data: [row] };
    }
    if (texto.includes("/macbot_venta_atribuciones")) {
      if (db.fallarAtribucion) throw new Error("atribucion caida");
      const existente = db.atribuciones.find((row) => row.conversion_id === body.conversion_id);
      if (existente) return { data: [] };
      const row = { id: `attr-${db.atribuciones.length + 1}`, ...body };
      db.atribuciones.push(row);
      return { data: [row] };
    }
    if (texto.includes("/flow_sessions")) {
      const row = { id: `sesion-${db.sesiones.length + 1}`, status: "active", ...body };
      db.sesiones.push(row);
      return { data: [row] };
    }
    if (texto.includes("/crm_historial_cliente")) return { data: [body] };
    return { data: [] };
  };

  axios.patch = async (url, body) => {
    const texto = String(url);
    if (texto.includes("/clientes")) {
      if (db.clientes[0]) Object.assign(db.clientes[0], body);
      return { data: db.clientes };
    }
    return { data: [] };
  };
}

function restaurarAxios() {
  axios.get = axiosGet;
  axios.post = axiosPost;
  axios.patch = axiosPatch;
}

async function correrConversion(opts = {}) {
  await ejecutarFlujo(PHONE, flujoConversion(), USER, FLOW, {
    conexionWhatsappId: LINE_A,
    ...opts,
  });
}

async function continuarDesdeLector(estadoId, extra = {}) {
  await ejecutarFlujo(PHONE, flujoConLector(), extra.usuarioId || USER, extra.flujoId || FLOW, {
    conexionWhatsappId: extra.conexionWhatsappId || LINE_A,
    lectorContinuarDesdeNodoId: extra.nodoLectorId || LECTOR,
    visitadosLector: [extra.nodoLectorId || LECTOR],
    lectorPagoEstadoId: estadoId,
  });
}

test.afterEach(() => {
  restaurarAxios();
});

test("el mismo messageId produce una conversión y una atribución", { concurrency: false }, async () => {
  const db = crearDb();
  instalarAxios(db);
  await correrConversion({ messageId: "wamid.COMPRA.1" });
  await correrConversion({ messageId: "wamid.COMPRA.1" });
  assert.equal(db.conversiones.length, 1);
  assert.equal(db.atribuciones.length, 1);
  assert.equal(db.conversiones[0].metadata.idempotencia_tipo, "message_id");
  assert.match(db.conversiones[0].metadata.idempotencia_clave, /msg:wamid\.COMPRA\.1/);
});

test("dos messageId distintos producen dos conversiones y dos atribuciones", { concurrency: false }, async () => {
  const db = crearDb();
  instalarAxios(db);
  await correrConversion({ messageId: "wamid.COMPRA.1" });
  db.leads.push({
    id: "lead-b",
    usuario_id: USER,
    cliente_numero: PHONE,
    conexion_whatsapp_id: LINE_A,
    message_id: "wamid.B",
    ctwa_ad_id: "ad-B",
    source_type: "ad",
    evento_en: "2026-12-01T15:30:00.000Z",
  });
  await correrConversion({ messageId: "wamid.COMPRA.2" });
  assert.equal(db.conversiones.length, 2);
  assert.notEqual(db.conversiones[0].id, db.conversiones[1].id);
  assert.equal(db.atribuciones.length, 2);
});

test("el mismo estadoId del lector produce una conversión", { concurrency: false }, async () => {
  const db = crearDb();
  instalarAxios(db);
  await continuarDesdeLector(ESTADO_1);
  await continuarDesdeLector(ESTADO_1);
  assert.equal(db.conversiones.length, 1);
  assert.equal(db.conversiones[0].metadata.idempotencia_tipo, "lector_pago");
  assert.match(db.conversiones[0].metadata.idempotencia_clave, /lector:91/);
  assert.equal(String(db.lector[0].id), "91");
  assert.equal(db.lecturasLector.every((url) => url.includes("id=eq.")), true);
  assert.equal(db.lecturasLector.some((url) => url.includes("order=actualizado_en")), false);
});

test("dos estadoId distintos producen dos conversiones", { concurrency: false }, async () => {
  const db = crearDb();
  instalarAxios(db);
  await continuarDesdeLector(ESTADO_1);
  await continuarDesdeLector(ESTADO_2);
  assert.equal(db.conversiones.length, 2);
  assert.notEqual(db.conversiones[0].id, db.conversiones[1].id);
});

test("un estadoId de otro usuario, conexión, flujo o nodo no usa clave", { concurrency: false }, async () => {
  const casos = [
    { lector: estadoLector({ usuario_id: OTHER_USER }), run: {} },
    { lector: estadoLector({ conexion_whatsapp_id: LINE_B }), run: {} },
    { lector: estadoLector({ flujo_id: OTHER_FLOW }), run: {} },
    { lector: estadoLector({ nodo_id: "otro_lector" }), run: {} },
  ];

  for (const caso of casos) {
    const db = crearDb({ lector: [caso.lector] });
    instalarAxios(db);
    await continuarDesdeLector(ESTADO_1, caso.run);
    assert.equal(db.conversiones.length, 1);
    assert.equal(db.conversiones[0].metadata.idempotencia_clave, undefined);
    const clave = resolverClaveConversionNodo({
      usuarioId: USER,
      conexionWhatsappId: LINE_A,
      flujoId: FLOW,
      nodoId: NODE_A,
      lectorPagoEstadoId: ESTADO_1,
    });
    assert.notEqual(db.conversiones[0].id, clave.conversionId);
    restaurarAxios();
  }
});

test("sin messageId ni estadoId registra la venta normalmente", { concurrency: false }, async () => {
  const db = crearDb();
  instalarAxios(db);
  await correrConversion();
  await correrConversion();
  assert.equal(db.conversiones.length, 2);
  assert.equal(db.conversiones[0].metadata.idempotencia_clave, undefined);
  assert.equal(db.conversiones[1].metadata.idempotencia_clave, undefined);
  assert.notEqual(db.conversiones[0].id, db.conversiones[1].id);
});

test("un fallo de atribución y el reintento dejan una conversión y una atribución", { concurrency: false }, async () => {
  const db = crearDb({ fallarAtribucion: true });
  instalarAxios(db);
  await correrConversion({ messageId: "wamid.COMPRA.ATTR" });
  assert.equal(db.conversiones.length, 1);
  assert.equal(db.atribuciones.length, 0);
  db.fallarAtribucion = false;
  await correrConversion({ messageId: "wamid.COMPRA.ATTR" });
  assert.equal(db.conversiones.length, 1);
  assert.equal(db.atribuciones.length, 1);
  assert.equal(db.atribuciones[0].conversion_id, db.conversiones[0].id);
});

test("al recuperar una conversión se conserva la metadata original", { concurrency: false }, async () => {
  const db = crearDb();
  instalarAxios(db);
  const clave = resolverClaveConversionNodo({
    usuarioId: USER,
    conexionWhatsappId: LINE_A,
    flujoId: FLOW,
    nodoId: NODE_A,
    messageId: "wamid.COMPRA.META",
  });
  const primera = await registrarConversion({
    usuarioId: USER,
    flujoId: FLOW,
    nodoId: NODE_A,
    clienteNumero: PHONE,
    conexionWhatsappId: LINE_A,
    valor: 40,
    moneda: "BOB",
    origen: "flujo",
    conversionId: clave.conversionId,
    metadata: {
      source: "conversion_node",
      nodeName: "Original",
      trigger: "nodo_flujo",
      tipo: "venta",
      idempotencia_tipo: clave.tipo,
      idempotencia_clave: clave.clave,
    },
  });
  const recuperada = await registrarConversion({
    usuarioId: USER,
    flujoId: FLOW,
    nodoId: NODE_A,
    clienteNumero: PHONE,
    conexionWhatsappId: LINE_A,
    valor: 40,
    moneda: "BOB",
    origen: "flujo",
    conversionId: clave.conversionId,
    metadata: {
      source: "conversion_node",
      nodeName: "Reintento",
      trigger: "nodo_flujo",
      tipo: "venta",
      idempotencia_tipo: clave.tipo,
      idempotencia_clave: clave.clave,
    },
  });
  assert.equal(db.conversiones.length, 1);
  assert.equal(primera.metadata.nodeName, "Original");
  assert.equal(recuperada.metadata.nodeName, "Original");
  assert.equal(recuperada.metadata.idempotencia_clave, clave.clave);
  assert.equal(db.conversiones[0].metadata.nodeName, "Original");
});

test("dos nodos Conversión diferentes registran dos conversiones", { concurrency: false }, async () => {
  const db = crearDb();
  instalarAxios(db);
  await ejecutarFlujo(PHONE, flujoDosConversiones(), USER, FLOW, {
    conexionWhatsappId: LINE_A,
    messageId: "wamid.COMPRA.DOS.NODOS",
  });
  assert.equal(db.conversiones.length, 2);
  assert.notEqual(db.conversiones[0].nodo_id, db.conversiones[1].nodo_id);
  assert.notEqual(db.conversiones[0].id, db.conversiones[1].id);
});

test("la compra manual de Clientes permanece intacta", { concurrency: false }, async () => {
  const clientes = fs.readFileSync(path.join(__dirname, "..", "services", "clientesService.js"), "utf8");
  const inicio = clientes.indexOf("async function registrarCompraManual");
  const fin = clientes.indexOf("async function crearRecordatorio", inicio);
  const bloque = clientes.slice(inicio, fin);
  assert.ok(bloque.includes("conversionId: operacionId"));
  assert.equal(bloque.includes("idempotencia_clave"), false);
  assert.equal(bloque.includes("lectorPagoEstadoId"), false);
  assert.equal(bloque.includes("messageId"), false);

  const db = crearDb();
  instalarAxios(db);
  const operacionId = "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa";
  const fila = await registrarConversion({
    usuarioId: USER,
    clienteNumero: PHONE,
    conexionWhatsappId: LINE_A,
    valor: 25,
    moneda: "USD",
    origen: "manual",
    conversionId: operacionId,
    exigirRegistro: true,
  });
  assert.equal(fila.id, operacionId);
  assert.equal(db.conversiones.length, 1);
  assert.equal(db.conversiones[0].origen, "manual");
  assert.equal(db.conversiones[0].metadata?.idempotencia_clave, undefined);
});

test("si falla la lectura del lector la venta se registra igual", { concurrency: false }, async () => {
  const db = crearDb({ fallarLecturaLector: true });
  instalarAxios(db);
  await continuarDesdeLector(ESTADO_1);
  assert.equal(db.conversiones.length, 1);
  assert.equal(db.atribuciones.length, 1);
  assert.equal(db.conversiones[0].metadata.idempotencia_clave, undefined);
});

test("la continuación transporta el estadoId exacto y no consulta el último pago", () => {
  const flow = fs.readFileSync(path.join(__dirname, "..", "services", "flowService.js"), "utf8");
  const lector = fs.readFileSync(path.join(__dirname, "..", "services", "lectorPagoService.js"), "utf8");
  const inicio = flow.indexOf("async function continuarFlujoDesdeLectorPago");
  const fin = flow.indexOf("async function reanudarFlujoIAPendiente", inicio);
  const bloque = flow.slice(inicio, fin);
  assert.ok(bloque.includes("resultado?.estadoId"));
  assert.ok(bloque.includes("lectorPagoEstadoId: estadoId"));
  assert.equal(bloque.includes("obtenerUltimoEstadoLector"), false);
  assert.equal(bloque.includes("order=actualizado_en"), false);
  assert.ok(lector.includes("estadoId: estado.id || null"));
  assert.ok(lector.includes("id=eq.${estado.id}&esperando_pago=eq.true"));
  assert.ok(flow.includes("opts.lectorPagoEstadoId"));
  assert.ok(flow.includes("opts.messageId"));
  assert.equal(flow.includes("conversionEjecucionId"), false);
  assert.equal(flow.includes("flujoEjecucionId"), false);
});
