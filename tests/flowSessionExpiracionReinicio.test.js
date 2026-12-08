/**
 * Expiración y reinicio de flow_sessions.
 * No abre red, no ejecuta SQL y no cubre concurrencia entre procesos.
 * Ejecutar: node tests/flowSessionExpiracionReinicio.test.js
 */
const assert = require("assert");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

process.env.SUPABASE_URL = "http://127.0.0.1:54321";
process.env.SUPABASE_SECRET_KEY = "test-key";

const axios = require("axios");
const {
  evaluarCicloVidaSesionFlujo,
  actualizarNodo,
  registrarInicioSesionFlujo,
  cancelarSesionPorResetbot,
  camposSesionCanceladaResetbot,
  STATUS_CANCELLED,
} = require("../services/flowSessionService");
const {
  reanudacionBloqueadaPorExpiracion,
  limpiarEstadosTemporalesPorExpiracion,
  buscarYEjecutarActivador,
} = require("../services/flowService");
const {
  guardarSesionIAPendiente,
  obtenerSesionIAPendiente,
  limpiarSesionIAPendiente,
} = require("../services/iaFlowSession");
const openai = require("../services/openaiAgentService");
const ai = require("../services/aiService");
const lector = require("../services/lectorPagoService");
const reset = require("../services/resetFlujoLeadService");

const USUARIO = "11111111-1111-4111-8111-111111111111";
const USUARIO_B = "22222222-2222-4222-8222-222222222222";
const CONN_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CONN_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const FLUJO = "ffffffff-ffff-4fff-8fff-ffffffffffff";
const NUMERO = "59170000000";
const NUMERO_B = "59170000001";
const VENTANA_MS = 2 * 60 * 60 * 1000;

const futuro = () => new Date(Date.now() + 60 * 60 * 1000).toISOString();
const pasado = () => new Date(Date.now() - 60 * 60 * 1000).toISOString();

let passed = 0;
let sesiones = new Map();
let lectores = [];
let iaRows = new Map();
let patches = [];
let posts = [];
let deletes = [];
let activadores = [];
let builderMode = "on";
let retardarInsert = false;
let resetbotFlujo = 0;
let resetbotLector = 0;
let llamadasReplies = [];
let llamadasPagoIA = [];

const limpiarLastRepliesReal = openai.limpiarLastReplies;
openai.limpiarLastReplies = function (usuarioId, conexionWhatsappId, numero) {
  llamadasReplies.push([String(usuarioId), String(conexionWhatsappId), String(numero)]);
  return limpiarLastRepliesReal(usuarioId, conexionWhatsappId, numero);
};

const limpiarPagoIAReal = ai.limpiarIAPaymentReaderStatus;
ai.limpiarIAPaymentReaderStatus = function (usuarioId, conexionWhatsappId, numero) {
  llamadasPagoIA.push([String(usuarioId), String(conexionWhatsappId), String(numero)]);
  return limpiarPagoIAReal(usuarioId, conexionWhatsappId, numero);
};

const resetReal = reset.resetearFlujoLead;
reset.resetearFlujoLead = async function (...args) {
  resetbotFlujo += 1;
  return resetReal.apply(this, args);
};

const lectorResetReal = lector.cancelarEsperaLectorPagoPorResetbot;
lector.cancelarEsperaLectorPagoPorResetbot = async function (...args) {
  resetbotLector += 1;
  return lectorResetReal.apply(this, args);
};

function ok(nombre) {
  passed += 1;
  console.log("ok", nombre);
}

function q(url, key) {
  const match = String(url).match(new RegExp("(?:^|[?&])" + key + "=eq\\.([^&]+)"));
  return match ? decodeURIComponent(match[1]) : null;
}

function iaClave(usuarioId, conexionId, numero) {
  return `${usuarioId}|${conexionId}|${numero}`;
}

function flujoBuilderBody() {
  const enabled = builderMode === "on";
  return {
    id: FLUJO,
    nombre: "Flujo prueba",
    usuario_id: USUARIO,
    conexion_whatsapp_id: CONN_A,
    data: {
      nodos: [
        {
          id: "nodo_inicio",
          tipo: "inicio",
          data: {
            lifecycle: enabled
              ? { enabled: true, value: 2, unit: "horas" }
              : { enabled: false, value: 2, unit: "horas" },
          },
        },
      ],
      conexiones: [],
      macbot_meta: { estado: "activo" },
    },
  };
}

function filasFlow(url) {
  const id = q(url, "id");
  let rows = [...sesiones.values()];
  if (id) rows = rows.filter((row) => row.id === id);
  else {
    rows = rows.filter((row) => {
      const uid = q(url, "usuario_id");
      const conn = q(url, "conexion_whatsapp_id");
      const num = q(url, "cliente_numero");
      const status = q(url, "status");
      const flujoId = q(url, "flujo_id");
      if (uid && uid !== row.usuario_id) return false;
      if (conn && conn !== row.conexion_whatsapp_id) return false;
      if (num && num !== row.cliente_numero) return false;
      if (status && status !== row.status) return false;
      if (flujoId && flujoId !== row.flujo_id) return false;
      const inn = String(url).match(/status=in\.\(([^)]+)\)/);
      if (inn && !inn[1].split(",").includes(row.status)) return false;
      return true;
    });
  }
  rows.sort((a, b) => String(b.started_at).localeCompare(String(a.started_at)));
  return rows;
}

function aplicarPatch(row, body) {
  for (const [key, value] of Object.entries(body || {})) {
    row[key] = value;
  }
  return row;
}

function filasLector(url) {
  return lectores.filter((row) => {
    const uid = q(url, "usuario_id");
    const num = q(url, "cliente_numero");
    if (uid && uid !== String(row.usuario_id)) return false;
    if (num && num !== String(row.cliente_numero)) return false;
    if (String(url).includes("conexion_whatsapp_id=is.null")) {
      if (row.conexion_whatsapp_id != null) return false;
    } else {
      const conn = q(url, "conexion_whatsapp_id");
      if (conn && conn !== String(row.conexion_whatsapp_id)) return false;
    }
    if (String(url).includes("esperando_pago=eq.true") && row.esperando_pago !== true) {
      return false;
    }
    return true;
  });
}

function instalarMock() {
  axios.get = async (url) => {
    const texto = String(url);
    if (texto.includes("/flujos_builder")) {
      if (builderMode === "error") {
        const err = new Error("flujos_builder down");
        err.response = { status: 500, data: { message: "down" } };
        throw err;
      }
      return { data: [flujoBuilderBody()] };
    }
    if (texto.includes("/flow_sessions")) {
      const rows = filasFlow(texto);
      return { data: texto.includes("limit=1") ? rows.slice(0, 1) : rows };
    }
    if (texto.includes("/ia_sessions")) {
      const clave = iaClave(
        q(texto, "usuario_id"),
        q(texto, "conexion_whatsapp_id"),
        q(texto, "cliente_numero")
      );
      const row = iaRows.get(clave);
      return { data: row ? [row] : [] };
    }
    if (texto.includes("/activadores")) return { data: activadores };
    return { data: [] };
  };

  axios.patch = async (url, body) => {
    const texto = String(url);
    patches.push({ url: texto, body: { ...(body || {}) } });
    if (texto.includes("/lector_pagos_estado")) {
      const tocadas = filasLector(texto);
      tocadas.forEach((row) => aplicarPatch(row, body));
      return { data: tocadas.map((row) => ({ ...row })) };
    }
    if (texto.includes("/flow_sessions")) {
      let rows = filasFlow(texto);
      if (texto.includes("limit=1")) rows = rows.slice(0, 1);
      rows.forEach((row) => aplicarPatch(row, body));
      return { data: rows.map((row) => ({ ...row })) };
    }
    return { data: [] };
  };

  axios.post = async (url, body) => {
    const texto = String(url);
    if (texto.includes("/ia_sessions")) {
      const clave = iaClave(body.usuario_id, body.conexion_whatsapp_id, body.cliente_numero);
      iaRows.set(clave, { ...body });
      return { data: null };
    }
    if (texto.includes("/flow_sessions")) {
      if (retardarInsert) {
        await new Promise((resolve) => setTimeout(resolve, 40));
      }
      const row = {
        id: crypto.randomUUID(),
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        ...body,
      };
      sesiones.set(row.id, row);
      posts.push({ ...row });
      return { data: [{ ...row }] };
    }
    return { data: [] };
  };

  axios.delete = async (url) => {
    const texto = String(url);
    deletes.push(texto);
    if (texto.includes("/ia_sessions")) {
      const clave = iaClave(
        q(texto, "usuario_id"),
        q(texto, "conexion_whatsapp_id"),
        q(texto, "cliente_numero")
      );
      iaRows.delete(clave);
    }
    return { data: [] };
  };
}

function ponerSesion(parcial) {
  const row = {
    id: parcial.id || crypto.randomUUID(),
    usuario_id: USUARIO,
    conexion_whatsapp_id: CONN_A,
    cliente_numero: NUMERO,
    flujo_id: FLUJO,
    current_node_id: "nodo_pregunta",
    status: "active",
    started_at: "2026-12-08T12:00:00.000Z",
    last_activity_at: "2026-12-08T12:00:00.000Z",
    expires_at: futuro(),
    finished_at: null,
    created_at: "2026-12-08T12:00:00.000Z",
    updated_at: "2026-12-08T12:00:00.000Z",
    ...parcial,
  };
  sesiones.set(row.id, row);
  return row;
}

function ponerLector(parcial) {
  const row = {
    id: crypto.randomUUID(),
    usuario_id: USUARIO,
    cliente_numero: NUMERO,
    conexion_whatsapp_id: CONN_A,
    flujo_id: FLUJO,
    nodo_id: "nodo_pago",
    esperando_pago: true,
    estado_pago: "esperando",
    ...parcial,
  };
  lectores.push(row);
  return row;
}

function guardarIa(usuarioId, conexionId, numero, nodoId) {
  return guardarSesionIAPendiente({
    usuarioId,
    conexionWhatsappId: conexionId,
    numero,
    flujoId: FLUJO,
    nodoId,
    visitados: ["nodo_inicio", nodoId],
    flowContext: {
      conexionWhatsappId: conexionId,
      chat_history: [{ role: "user", text: "antes-" + numero }],
      memoriaIA: { producto: "viejo" },
    },
  });
}

async function flush() {
  await new Promise((resolve) => setImmediate(resolve));
}

function clave(usuarioId, conexionId, numero) {
  return {
    usuarioId,
    conexionWhatsappId: conexionId,
    clienteNumero: numero,
  };
}

function parchesExpiracion() {
  return patches.filter(
    (item) => item.url.includes("/flow_sessions") && item.body.status === "expired"
  );
}

function assertNoBorraExpires(fechaEsperada) {
  const borrados = patches.filter(
    (item) =>
      item.url.includes("/flow_sessions") &&
      Object.prototype.hasOwnProperty.call(item.body, "expires_at") &&
      item.body.expires_at == null
  );
  assert.strictEqual(borrados.length, 0);
  if (fechaEsperada !== undefined) {
    const row = [...sesiones.values()].find((item) => item.expires_at === fechaEsperada);
    assert.ok(row, "la fecha guardada sigue en la fila");
  }
}

function deletesProhibidos() {
  return deletes.filter((url) =>
    /\/(mensajes|conversaciones|compras|conversiones|etiquetas|seguimientos)/.test(url)
  );
}

function limpiarContadores() {
  patches = [];
  posts = [];
  deletes = [];
  resetbotFlujo = 0;
  resetbotLector = 0;
  llamadasReplies = [];
  llamadasPagoIA = [];
}

function limpiarRamConocida() {
  for (const usuarioId of [USUARIO, USUARIO_B]) {
    for (const conexionId of [CONN_A, CONN_B]) {
      for (const numero of [NUMERO, NUMERO_B]) {
        limpiarSesionIAPendiente(usuarioId, conexionId, numero);
        openai.limpiarPaymentReaderStatus(usuarioId, conexionId, numero);
        limpiarPagoIAReal(usuarioId, conexionId, numero);
        limpiarLastRepliesReal(usuarioId, conexionId, numero);
      }
    }
  }
}

function preparar() {
  sesiones = new Map();
  lectores = [];
  iaRows = new Map();
  activadores = [];
  builderMode = "on";
  retardarInsert = false;
  limpiarRamConocida();
  limpiarContadores();
}

async function testVigenteContinua() {
  preparar();
  const fecha = futuro();
  const sesion = ponerSesion({ expires_at: fecha, current_node_id: "nodo_pregunta" });
  guardarIa(USUARIO, CONN_A, NUMERO, "nodo_pregunta");
  await flush();

  const ciclo = await evaluarCicloVidaSesionFlujo(clave(USUARIO, CONN_A, NUMERO));
  assert.strictEqual(ciclo.expirada, false);
  assert.strictEqual(ciclo.puedeContinuar, true);
  assert.strictEqual(ciclo.esActiva, true);
  assert.strictEqual(ciclo.status, "active");
  assert.strictEqual(ciclo.sesion.expires_at, fecha);
  assert.strictEqual(ciclo.sesion.current_node_id, "nodo_pregunta");
  assert.strictEqual(reanudacionBloqueadaPorExpiracion(ciclo), false);
  assert.strictEqual(parchesExpiracion().length, 0);

  const pendiente = await obtenerSesionIAPendiente(USUARIO, CONN_A, NUMERO);
  assert.strictEqual(pendiente.nodoId, "nodo_pregunta");
  assert.deepStrictEqual(pendiente.visitados, ["nodo_inicio", "nodo_pregunta"]);
  assert.strictEqual(pendiente.flowContext.memoriaIA.producto, "viejo");
  assert.strictEqual(sesiones.get(sesion.id).status, "active");
  ok("1. sesión vigente continúa desde donde quedó");
}

async function testVencidaNoReanuda() {
  preparar();
  builderMode = "error";
  const fecha = pasado();
  const sesion = ponerSesion({ expires_at: fecha, current_node_id: "nodo_pregunta" });
  guardarIa(USUARIO, CONN_A, NUMERO, "nodo_pregunta");
  await flush();

  const ciclo = await evaluarCicloVidaSesionFlujo(clave(USUARIO, CONN_A, NUMERO));
  assert.strictEqual(ciclo.expirada, true);
  assert.strictEqual(ciclo.puedeContinuar, false);
  assert.strictEqual(ciclo.status, "expired");
  assert.strictEqual(reanudacionBloqueadaPorExpiracion(ciclo), true);
  assert.strictEqual(sesiones.get(sesion.id).status, "expired");
  assert.strictEqual(sesiones.get(sesion.id).expires_at, fecha);
  assert.strictEqual(parchesExpiracion().length, 1);
  assert.strictEqual(
    Object.prototype.hasOwnProperty.call(parchesExpiracion()[0].body, "expires_at"),
    false
  );
  ok("2. sesión vencida no puede reanudarse");
}

async function testFinishedVencida() {
  preparar();
  const fecha = pasado();
  const sesion = ponerSesion({
    status: "finished",
    expires_at: fecha,
    finished_at: fecha,
    current_node_id: "nodo_fin",
  });
  guardarIa(USUARIO, CONN_A, NUMERO, "nodo_fin");
  await flush();

  const ciclo = await evaluarCicloVidaSesionFlujo(clave(USUARIO, CONN_A, NUMERO));
  assert.strictEqual(ciclo.expirada, true);
  assert.strictEqual(ciclo.esActiva, false);
  assert.strictEqual(ciclo.puedeContinuar, false);
  assert.strictEqual(ciclo.status, "expired");
  assert.strictEqual(reanudacionBloqueadaPorExpiracion(ciclo), true);
  assert.strictEqual(sesiones.get(sesion.id).status, "expired");
  assert.strictEqual(sesiones.get(sesion.id).expires_at, fecha);
  ok("3. sesión finished vencida no puede reanudarse");
}

async function testYaExpired() {
  preparar();
  const sesion = ponerSesion({
    status: "expired",
    expires_at: futuro(),
    current_node_id: "nodo_viejo",
  });

  const ciclo = await evaluarCicloVidaSesionFlujo(clave(USUARIO, CONN_A, NUMERO));
  assert.strictEqual(ciclo.expirada, true);
  assert.strictEqual(ciclo.puedeContinuar, false);
  assert.strictEqual(ciclo.status, "expired");
  assert.strictEqual(reanudacionBloqueadaPorExpiracion(ciclo), true);
  assert.strictEqual(patches.length, 0);
  assert.strictEqual(sesiones.get(sesion.id).status, "expired");
  assert.strictEqual(sesiones.get(sesion.id).expires_at, sesion.expires_at);
  ok("4. sesión expired no puede reanudarse");
}

async function testCancelledResetbot() {
  preparar();
  const fecha = pasado();
  const sesion = ponerSesion({
    status: "cancelled",
    expires_at: fecha,
    current_node_id: "resetbot",
    flujo_id: null,
  });
  guardarIa(USUARIO, CONN_A, NUMERO, "nodo_reset");
  await flush();

  const ciclo = await evaluarCicloVidaSesionFlujo(clave(USUARIO, CONN_A, NUMERO));
  assert.strictEqual(ciclo.expirada, false);
  assert.strictEqual(ciclo.status, "cancelled");
  assert.strictEqual(reanudacionBloqueadaPorExpiracion(ciclo), false);
  assert.strictEqual(patches.length, 0);
  assert.strictEqual(sesiones.get(sesion.id).status, "cancelled");
  assert.strictEqual(sesiones.get(sesion.id).expires_at, fecha);

  const campos = camposSesionCanceladaResetbot(clave(USUARIO, CONN_A, NUMERO));
  assert.strictEqual(campos.status, STATUS_CANCELLED);
  assert.strictEqual(campos.expiresAt, null);
  assert.strictEqual(campos.currentNodeId, null);

  ponerSesion({
    id: crypto.randomUUID(),
    status: "active",
    current_node_id: "nodo_vivo",
    started_at: "2026-12-08T13:00:00.000Z",
  });
  await cancelarSesionPorResetbot(clave(USUARIO, CONN_A, NUMERO));
  const parche = patches.find((item) => item.url.includes("status=in.(active,finished)"));
  assert.ok(parche);
  assert.strictEqual(parche.body.status, "cancelled");
  assert.notStrictEqual(parche.body.status, "expired");
  assert.strictEqual(resetbotFlujo, 0);
  ok("5. sesión cancelled por RESETBOT conserva su comportamiento");
}

async function testErrorLecturaNoBorraFecha() {
  preparar();
  builderMode = "error";
  const fecha = futuro();
  ponerSesion({ expires_at: fecha });

  const ciclo = await evaluarCicloVidaSesionFlujo(clave(USUARIO, CONN_A, NUMERO));
  assert.strictEqual(ciclo.expirada, false);
  assert.strictEqual(ciclo.puedeContinuar, true);
  assert.strictEqual(ciclo.sesion.expires_at, fecha);
  assert.strictEqual(patches.length, 0);
  assertNoBorraExpires(fecha);
  ok("6. error de lectura de flujos_builder no borra expires_at");
}

async function testLifecycleDeshabilitadoNoAlteraFecha() {
  preparar();
  builderMode = "off";
  const fecha = futuro();
  ponerSesion({ expires_at: fecha });

  const ciclo = await evaluarCicloVidaSesionFlujo(clave(USUARIO, CONN_A, NUMERO));
  assert.strictEqual(ciclo.expirada, false);
  assert.strictEqual(ciclo.puedeContinuar, true);
  assert.strictEqual(ciclo.status, "active");
  assert.strictEqual(ciclo.sesion.expires_at, fecha);
  assert.strictEqual(patches.length, 0);
  assertNoBorraExpires(fecha);

  const vencida = pasado();
  const vieja = ponerSesion({
    id: crypto.randomUUID(),
    cliente_numero: NUMERO_B,
    expires_at: vencida,
    started_at: "2026-12-08T11:00:00.000Z",
  });
  const cicloVieja = await evaluarCicloVidaSesionFlujo(clave(USUARIO, CONN_A, NUMERO_B));
  assert.strictEqual(cicloVieja.expirada, true);
  assert.strictEqual(sesiones.get(vieja.id).expires_at, vencida);
  assert.strictEqual(sesiones.get(vieja.id).status, "expired");
  assertNoBorraExpires(vencida);
  ok("7. lifecycle deshabilitado no altera una fecha válida existente");
}

async function testLimpiaTemporales() {
  preparar();
  const fecha = pasado();
  ponerSesion({ expires_at: fecha });
  guardarIa(USUARIO, CONN_A, NUMERO, "nodo_ia");
  guardarIa(USUARIO, CONN_B, NUMERO, "nodo_otra_linea");
  await flush();
  openai.setPaymentReaderStatus(USUARIO, CONN_A, NUMERO, "waiting");
  openai.setPaymentReaderStatus(USUARIO, CONN_B, NUMERO, "validating");

  const ciclo = await evaluarCicloVidaSesionFlujo(clave(USUARIO, CONN_A, NUMERO));
  assert.strictEqual(ciclo.expirada, true);
  await limpiarEstadosTemporalesPorExpiracion(clave(USUARIO, CONN_A, NUMERO));
  await flush();

  assert.strictEqual(await obtenerSesionIAPendiente(USUARIO, CONN_A, NUMERO), null);
  const otra = await obtenerSesionIAPendiente(USUARIO, CONN_B, NUMERO);
  assert.strictEqual(otra.nodoId, "nodo_otra_linea");
  assert.strictEqual(otra.flowContext.memoriaIA.producto, "viejo");
  assert.strictEqual(openai.getPaymentReaderStatus(USUARIO, CONN_A, NUMERO), null);
  assert.strictEqual(openai.getPaymentReaderStatus(USUARIO, CONN_B, NUMERO), "validating");
  assert.deepStrictEqual(llamadasReplies, [[USUARIO, CONN_A, NUMERO]]);
  assert.deepStrictEqual(llamadasPagoIA, [[USUARIO, CONN_A, NUMERO]]);
  assert.strictEqual(resetbotFlujo, 0);
  assert.strictEqual(resetbotLector, 0);
  assert.strictEqual(deletesProhibidos().length, 0);
  assert.ok(deletes.some((url) => url.includes("/ia_sessions") && url.includes(NUMERO)));
  assert.ok(!deletes.some((url) => url.includes(CONN_B)));
  ok("8. se limpian estados temporales de IA y comprobantes");
}

async function testLimpiaLector() {
  preparar();
  const propia = ponerLector({});
  const otraLinea = ponerLector({ conexion_whatsapp_id: CONN_B, nodo_id: "nodo_b" });
  const otroCliente = ponerLector({
    cliente_numero: NUMERO_B,
    nodo_id: "nodo_c",
  });

  const resultado = await lector.cancelarEsperaLectorPagoPorExpiracion(
    clave(USUARIO, CONN_A, NUMERO)
  );
  assert.strictEqual(resultado.ok, true);
  assert.strictEqual(resultado.filasCerradas, 1);
  assert.strictEqual(propia.esperando_pago, false);
  assert.strictEqual(propia.estado_pago, "expirado_sesion");
  assert.strictEqual(otraLinea.esperando_pago, true);
  assert.strictEqual(otraLinea.estado_pago, "esperando");
  assert.strictEqual(otroCliente.esperando_pago, true);
  assert.strictEqual(resetbotLector, 0);
  const parche = patches.find((item) => item.url.includes("/lector_pagos_estado"));
  assert.ok(parche.url.includes(USUARIO));
  assert.ok(parche.url.includes(CONN_A));
  assert.ok(parche.url.includes(NUMERO));
  assert.ok(parche.url.includes("esperando_pago=eq.true"));
  assert.strictEqual(parche.body.estado_pago, "expirado_sesion");
  assert.notStrictEqual(parche.body.estado_pago, "cancelado_resetbot");
  ok("9. se limpia correctamente el lector de pagos");
}

async function testNuevaSesionNoHereda() {
  preparar();
  const vieja = ponerSesion({
    expires_at: pasado(),
    current_node_id: "nodo_pregunta",
  });
  guardarIa(USUARIO, CONN_A, NUMERO, "nodo_pregunta");
  ponerLector({ nodo_id: "nodo_pago" });
  await flush();
  openai.setPaymentReaderStatus(USUARIO, CONN_A, NUMERO, "waiting");

  const ciclo = await evaluarCicloVidaSesionFlujo(clave(USUARIO, CONN_A, NUMERO));
  assert.strictEqual(reanudacionBloqueadaPorExpiracion(ciclo), true);
  await limpiarEstadosTemporalesPorExpiracion(clave(USUARIO, CONN_A, NUMERO));
  await flush();
  assert.strictEqual(await obtenerSesionIAPendiente(USUARIO, CONN_A, NUMERO), null);

  activadores = [
    {
      id: "act-1",
      frase: "hola",
      flujo_id: FLUJO,
      activo: true,
      prioridad: 1,
      coincidencia: "exacta",
      veces_usado: 0,
      repetible: true,
      tipo_activador: "palabra_unica",
      palabras_clave_array: [],
      conexion_whatsapp_id: CONN_A,
    },
  ];
  const postsAntes = posts.length;
  const ejecuto = await buscarYEjecutarActivador(
    NUMERO,
    "hola",
    USUARIO,
    "msg-nuevo",
    CONN_A,
    {}
  );
  assert.strictEqual(ejecuto, true);
  const nuevas = posts.slice(postsAntes);
  assert.strictEqual(nuevas.length, 1);
  assert.notStrictEqual(nuevas[0].id, vieja.id);
  assert.strictEqual(nuevas[0].current_node_id, "nodo_inicio");
  assert.notStrictEqual(nuevas[0].current_node_id, "nodo_pregunta");
  assert.strictEqual(nuevas[0].status, "active");
  assert.strictEqual(Object.prototype.hasOwnProperty.call(nuevas[0], "visitados"), false);
  assert.strictEqual(Object.prototype.hasOwnProperty.call(nuevas[0], "flow_context"), false);
  assert.strictEqual(Object.prototype.hasOwnProperty.call(nuevas[0], "chat_history"), false);
  assert.strictEqual(Object.prototype.hasOwnProperty.call(nuevas[0], "memoria"), false);
  assert.strictEqual(Object.prototype.hasOwnProperty.call(nuevas[0], "esperando_pago"), false);
  assert.strictEqual(await obtenerSesionIAPendiente(USUARIO, CONN_A, NUMERO), null);
  assert.strictEqual(openai.getPaymentReaderStatus(USUARIO, CONN_A, NUMERO), null);
  const espera = lectores.find((row) => row.nodo_id === "nodo_pago");
  assert.strictEqual(espera.esperando_pago, false);
  assert.strictEqual(espera.estado_pago, "expirado_sesion");

  const postsSinMatch = posts.length;
  activadores = [];
  const sinMatch = await buscarYEjecutarActivador(
    NUMERO,
    "no-existe",
    USUARIO,
    "msg-sin",
    CONN_A,
    {}
  );
  assert.strictEqual(sinMatch, false);
  assert.strictEqual(posts.length, postsSinMatch);
  ok("10. la sesión nueva no hereda estados anteriores y sin activador no abre un flujo");
}

async function testAislamientoConexiones() {
  preparar();
  const fechaA = pasado();
  const fechaB = futuro();
  const a = ponerSesion({ expires_at: fechaA, conexion_whatsapp_id: CONN_A });
  const b = ponerSesion({
    id: crypto.randomUUID(),
    expires_at: fechaB,
    conexion_whatsapp_id: CONN_B,
    current_node_id: "nodo_b",
  });
  guardarIa(USUARIO, CONN_A, NUMERO, "nodo_a");
  guardarIa(USUARIO, CONN_B, NUMERO, "nodo_b");
  ponerLector({ conexion_whatsapp_id: CONN_A });
  ponerLector({ conexion_whatsapp_id: CONN_B, nodo_id: "pago_b" });
  await flush();
  openai.setPaymentReaderStatus(USUARIO, CONN_A, NUMERO, "waiting");
  openai.setPaymentReaderStatus(USUARIO, CONN_B, NUMERO, "waiting");

  const cicloA = await evaluarCicloVidaSesionFlujo(clave(USUARIO, CONN_A, NUMERO));
  const cicloB = await evaluarCicloVidaSesionFlujo(clave(USUARIO, CONN_B, NUMERO));
  assert.strictEqual(cicloA.expirada, true);
  assert.strictEqual(cicloB.expirada, false);
  assert.strictEqual(cicloB.puedeContinuar, true);
  await limpiarEstadosTemporalesPorExpiracion(clave(USUARIO, CONN_A, NUMERO));

  assert.strictEqual(sesiones.get(a.id).status, "expired");
  assert.strictEqual(sesiones.get(b.id).status, "active");
  assert.strictEqual(sesiones.get(b.id).expires_at, fechaB);
  assert.strictEqual(sesiones.get(b.id).current_node_id, "nodo_b");
  assert.strictEqual(await obtenerSesionIAPendiente(USUARIO, CONN_A, NUMERO), null);
  assert.strictEqual((await obtenerSesionIAPendiente(USUARIO, CONN_B, NUMERO)).nodoId, "nodo_b");
  assert.strictEqual(openai.getPaymentReaderStatus(USUARIO, CONN_B, NUMERO), "waiting");
  assert.strictEqual(
    lectores.find((row) => row.conexion_whatsapp_id === CONN_B).esperando_pago,
    true
  );
  ok("11. aislamiento entre dos conexiones del mismo cliente");
}

async function testAislamientoClientes() {
  preparar();
  const a = ponerSesion({ expires_at: pasado(), cliente_numero: NUMERO });
  const b = ponerSesion({
    id: crypto.randomUUID(),
    cliente_numero: NUMERO_B,
    expires_at: futuro(),
    current_node_id: "nodo_otro",
    usuario_id: USUARIO,
  });
  const otroUsuario = ponerSesion({
    id: crypto.randomUUID(),
    usuario_id: USUARIO_B,
    expires_at: futuro(),
    current_node_id: "nodo_usuario_b",
  });
  guardarIa(USUARIO, CONN_A, NUMERO, "nodo_a");
  guardarIa(USUARIO, CONN_A, NUMERO_B, "nodo_b");
  guardarIa(USUARIO_B, CONN_A, NUMERO, "nodo_u");
  ponerLector({ cliente_numero: NUMERO });
  ponerLector({ cliente_numero: NUMERO_B, nodo_id: "pago_b" });
  await flush();

  const ciclo = await evaluarCicloVidaSesionFlujo(clave(USUARIO, CONN_A, NUMERO));
  assert.strictEqual(ciclo.expirada, true);
  await limpiarEstadosTemporalesPorExpiracion(clave(USUARIO, CONN_A, NUMERO));

  assert.strictEqual(sesiones.get(a.id).status, "expired");
  assert.strictEqual(sesiones.get(b.id).status, "active");
  assert.strictEqual(sesiones.get(otroUsuario.id).status, "active");
  assert.strictEqual(await obtenerSesionIAPendiente(USUARIO, CONN_A, NUMERO), null);
  assert.strictEqual(
    (await obtenerSesionIAPendiente(USUARIO, CONN_A, NUMERO_B)).nodoId,
    "nodo_b"
  );
  assert.strictEqual(
    (await obtenerSesionIAPendiente(USUARIO_B, CONN_A, NUMERO)).nodoId,
    "nodo_u"
  );
  assert.strictEqual(
    lectores.find((row) => row.cliente_numero === NUMERO_B).estado_pago,
    "esperando"
  );
  ok("12. aislamiento entre clientes diferentes");
}

async function testConcurrenciaMismoProceso() {
  preparar();
  retardarInsert = true;
  const primera = registrarInicioSesionFlujo({
    usuarioId: USUARIO,
    conexionWhatsappId: CONN_A,
    clienteNumero: NUMERO,
    flujoId: FLUJO,
  });
  const segunda = registrarInicioSesionFlujo({
    usuarioId: USUARIO,
    conexionWhatsappId: CONN_A,
    clienteNumero: NUMERO,
    flujoId: FLUJO,
  });
  const [a, b] = await Promise.all([primera, segunda]);
  assert.ok(a && a.id);
  assert.strictEqual(a.id, b.id);
  assert.strictEqual(posts.length, 1);
  assert.strictEqual(posts[0].current_node_id, "nodo_inicio");

  retardarInsert = true;
  const otraLinea = registrarInicioSesionFlujo({
    usuarioId: USUARIO,
    conexionWhatsappId: CONN_B,
    clienteNumero: NUMERO,
    flujoId: FLUJO,
  });
  const otroNumero = registrarInicioSesionFlujo({
    usuarioId: USUARIO,
    conexionWhatsappId: CONN_A,
    clienteNumero: NUMERO_B,
    flujoId: FLUJO,
  });
  const [c, d] = await Promise.all([otraLinea, otroNumero]);
  assert.notStrictEqual(c.id, d.id);
  assert.notStrictEqual(c.id, a.id);
  assert.strictEqual(posts.length, 3);
  ok("13. dos mensajes simultáneos no crean dos sesiones dentro del mismo proceso");
}

async function testRenovacionDeslizante() {
  preparar();
  builderMode = "on";
  const antes = Date.now();
  const creada = await registrarInicioSesionFlujo({
    usuarioId: USUARIO,
    conexionWhatsappId: CONN_A,
    clienteNumero: NUMERO,
    flujoId: FLUJO,
  });
  const despues = Date.now();
  const inicial = Date.parse(creada.expires_at);
  assert.ok(inicial >= antes + VENTANA_MS - 1000);
  assert.ok(inicial <= despues + VENTANA_MS + 1000);

  const corta = new Date(Date.now() + 60 * 1000).toISOString();
  creada.expires_at = corta;
  sesiones.get(creada.id).expires_at = corta;
  limpiarContadores();

  const renovada = await actualizarNodo({
    usuarioId: USUARIO,
    conexionWhatsappId: CONN_A,
    clienteNumero: NUMERO,
    flujoId: FLUJO,
    currentNodeId: "nodo_pregunta",
  });
  const marca = Date.now();
  const renovadaMs = Date.parse(renovada.expires_at);
  assert.ok(renovadaMs >= marca + VENTANA_MS - 3000);
  assert.ok(renovadaMs <= marca + VENTANA_MS + 3000);
  assert.ok(renovadaMs > Date.parse(corta) + 30 * 60 * 1000);
  assert.strictEqual(renovada.current_node_id, "nodo_pregunta");
  assert.strictEqual(sesiones.get(creada.id).expires_at, renovada.expires_at);

  const congelada = renovada.expires_at;
  builderMode = "off";
  limpiarContadores();
  await actualizarNodo({
    usuarioId: USUARIO,
    conexionWhatsappId: CONN_A,
    clienteNumero: NUMERO,
    flujoId: FLUJO,
    currentNodeId: "nodo_siguiente",
  });
  assert.strictEqual(sesiones.get(creada.id).expires_at, congelada);
  assert.ok(
    patches.every(
      (item) => !Object.prototype.hasOwnProperty.call(item.body, "expires_at")
    )
  );
  ok("14. la renovación deslizante sigue funcionando exactamente como antes");
}

async function testFechaInvalidaNoInventa() {
  preparar();
  builderMode = "error";
  const invalida = ponerSesion({ expires_at: "no-es-fecha" });
  const ciclo = await evaluarCicloVidaSesionFlujo(clave(USUARIO, CONN_A, NUMERO));
  assert.strictEqual(ciclo.expirada, false);
  assert.strictEqual(ciclo.puedeContinuar, true);
  assert.strictEqual(sesiones.get(invalida.id).expires_at, "no-es-fecha");
  assert.strictEqual(patches.length, 0);

  invalida.expires_at = null;
  const sinFecha = await evaluarCicloVidaSesionFlujo(clave(USUARIO, CONN_A, NUMERO));
  assert.strictEqual(sinFecha.expirada, false);
  assert.strictEqual(sinFecha.puedeContinuar, true);
  assert.strictEqual(patches.length, 0);
  ok("fecha desconocida o inválida no se convierte en una expiración inventada");
}

function testCableadoRuntime() {
  const src = fs.readFileSync(
    path.join(__dirname, "..", "services", "flowService.js"),
    "utf8"
  );
  const proc = src.indexOf("async function procesarMensajeEntrante");
  const gate = src.indexOf("reanudacionBloqueadaPorExpiracion(ciclo)", proc);
  const leerIa = src.indexOf(
    "obtenerSesionIAPendiente(usuarioId, conexionWhatsappIdEntrante, numero)",
    proc
  );
  const guardaLectura = src.slice(Math.max(proc, leerIa - 220), leerIa);
  const activador = src.indexOf("buscarYEjecutarActivador(", leerIa);
  assert.ok(gate > proc && leerIa > gate && activador > leerIa);
  assert.ok(guardaLectura.includes("!bloquearReanudacionPorExpiracion"));

  const limpieza = src.slice(
    src.indexOf("async function limpiarEstadosTemporalesPorExpiracion"),
    src.indexOf("function mensajeEntranteYaProcesado")
  );
  assert.ok(!limpieza.includes("resetearFlujoLead"));
  assert.ok(!limpieza.includes("cancelarEsperaLectorPagoPorResetbot"));
  assert.ok(limpieza.includes("cancelarEsperaLectorPagoPorExpiracion"));
  assert.ok(limpieza.includes("limpiarIAPaymentReaderStatus"));
  assert.ok(limpieza.includes("limpiarPaymentReaderStatus"));
  assert.ok(limpieza.includes("limpiarLastReplies"));

  const marcaEjecucion = src.indexOf(
    "await ejecutarFlujo(numero, flujoDatos, usuarioId, flujo.id, {",
    src.indexOf("async function buscarYEjecutarActivador")
  );
  const ejecucion = src.slice(
    marcaEjecucion,
    src.indexOf("await registrarUsoActivador(activador)", marcaEjecucion)
  );
  assert.ok(!ejecucion.includes("flowContextResume"));
  assert.ok(!ejecucion.includes("visitadosResume"));
  assert.ok(!ejecucion.includes("iaResume"));
  assert.ok(!ejecucion.includes("esperando_pago"));
  ok("el mensaje expirado cae a activadores sin reanudar ni usar RESETBOT");
}

async function main() {
  instalarMock();
  await testVigenteContinua();
  await testVencidaNoReanuda();
  await testFinishedVencida();
  await testYaExpired();
  await testCancelledResetbot();
  await testErrorLecturaNoBorraFecha();
  await testLifecycleDeshabilitadoNoAlteraFecha();
  await testLimpiaTemporales();
  await testLimpiaLector();
  await testNuevaSesionNoHereda();
  await testAislamientoConexiones();
  await testAislamientoClientes();
  await testConcurrenciaMismoProceso();
  await testRenovacionDeslizante();
  await testFechaInvalidaNoInventa();
  testCableadoRuntime();
  console.log(passed + " pruebas ok");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
