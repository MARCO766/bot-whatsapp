/**
 * Expiración y reinicio de flow_sessions.
 * No abre red, no ejecuta SQL y no cubre concurrencia entre procesos.
 * Dos webhooks que ya leyeron la misma sesión se simulan repitiendo el PATCH.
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
const { programarRemarketingCrmEnFlujo } = require("../services/remarketingCrm/remarketingCrmService");
const {
  cancelarRemarketingActivoPorExpiracion,
} = require("../services/seguimientoV2/seguimientoV2Repository");
const {
  cancelarRemarketingPorResetbot,
} = require("../services/seguimientoV2/seguimientoV2CancelOnResetbot");
const {
  cancelarRemarketingPendientePorConversion,
  resolverCondicionPrecioRemarketing,
} = require("../services/openaiPrecioRemarketing");
const {
  FAMILIA_REMARKETING,
  FAMILIA_SEGUIMIENTO_CRM_V2,
} = require("../services/seguimientoV2/constants");
const { encodeTimestampFilter } = require("../services/seguimientoV2/timestamps");

const USUARIO = "11111111-1111-4111-8111-111111111111";
const USUARIO_B = "22222222-2222-4222-8222-222222222222";
const CONN_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CONN_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const FLUJO = "ffffffff-ffff-4fff-8fff-ffffffffffff";
const FLUJO_B = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const FLUJO_COMPRA = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const NUMERO_RESET = "59170000099";
const NUMERO = "59170000000";
const NUMERO_B = "59170000001";
const VENTANA_MS = 2 * 60 * 60 * 1000;

const futuro = () => new Date(Date.now() + 60 * 60 * 1000).toISOString();
const pasado = () => new Date(Date.now() - 60 * 60 * 1000).toISOString();

let passed = 0;
let sesiones = new Map();
let lectores = [];
let seguimientos = [];
let iaRows = new Map();
let patches = [];
let posts = [];
let deletes = [];
let gets = [];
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

function metaVacio(valor) {
  return valor == null || String(valor) === "";
}

function filaSeguimientoCoincide(url, row) {
  const texto = String(url);
  const id = q(texto, "id");
  if (id && id !== String(row.id)) return false;
  const uid = q(texto, "usuario_id");
  const conn = q(texto, "conexion_whatsapp_id");
  const num = q(texto, "cliente_numero");
  const flujoId = q(texto, "flujo_id");
  const nodoId = q(texto, "nodo_id");
  const familia = q(texto, "familia");
  const estado = q(texto, "estado");
  if (uid && uid !== String(row.usuario_id)) return false;
  if (conn && conn !== String(row.conexion_whatsapp_id)) return false;
  if (num && num !== String(row.cliente_numero)) return false;
  if (flujoId && flujoId !== String(row.flujo_id)) return false;
  if (nodoId && nodoId !== String(row.nodo_id)) return false;
  if (familia && familia !== String(row.familia)) return false;
  if (estado && estado !== String(row.estado)) return false;
  const inn = texto.match(/estado=in\.\(([^)]+)\)/);
  if (inn && !inn[1].split(",").includes(String(row.estado))) return false;
  if (texto.includes("meta_message_id=not.is.null")) {
    if (metaVacio(row.meta_message_id)) return false;
  } else if (
    texto.includes("meta_message_id=is.null") ||
    texto.includes("or=(meta_message_id.is.null,meta_message_id.eq.)")
  ) {
    if (!metaVacio(row.meta_message_id)) return false;
  }
  const lte = texto.match(/(?:^|[?&])checkpoint_at=lte\.([^&]+)/);
  if (lte) {
    const limite = Date.parse(decodeURIComponent(lte[1]));
    const marca = Date.parse(row.checkpoint_at);
    if (!Number.isFinite(limite) || !Number.isFinite(marca) || marca > limite) {
      return false;
    }
  }
  return true;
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
    gets.push(texto);
    if (texto.includes("/flujos_builder")) {
      if (builderMode === "error") {
        const err = new Error("flujos_builder down");
        err.response = { status: 500, data: { message: "down" } };
        throw err;
      }
      return { data: [flujoBuilderBody()] };
    }
    if (texto.includes("/flow_sessions")) {
      let rows = filasFlow(texto);
      if (texto.includes("expires_at=not.is.null")) {
        rows = rows.filter(
          (row) => row.expires_at != null && String(row.expires_at).trim() !== ""
        );
      }
      const posterior = texto.match(/(?:^|[?&])started_at=gt\.([^&]+)/);
      if (posterior) {
        const corte = Date.parse(decodeURIComponent(posterior[1]));
        rows = rows.filter((row) => {
          const inicio = Date.parse(row.started_at);
          return Number.isFinite(corte) && Number.isFinite(inicio) && inicio > corte;
        });
      }
      if (texto.includes("order=expires_at.desc")) {
        rows.sort((a, b) => {
          const diff = Date.parse(b.expires_at) - Date.parse(a.expires_at);
          if (diff !== 0) return diff;
          return Date.parse(b.started_at) - Date.parse(a.started_at);
        });
      } else if (texto.includes("order=started_at.asc")) {
        rows.sort((a, b) => String(a.started_at).localeCompare(String(b.started_at)));
      }
      const limite = texto.match(/(?:^|[?&])limit=(\d+)/);
      if (limite) rows = rows.slice(0, Number(limite[1]));
      return { data: rows };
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
    if (texto.includes("/seguimientos_v2")) {
      return {
        data: seguimientos
          .filter((row) => filaSeguimientoCoincide(texto, row))
          .map((row) => ({ ...row })),
      };
    }
    if (texto.includes("/crm_conversiones")) return { data: [] };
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
    if (texto.includes("/seguimientos_v2")) {
      const tocadas = seguimientos.filter((row) => filaSeguimientoCoincide(texto, row));
      tocadas.forEach((row) => aplicarPatch(row, body));
      return { data: tocadas.map((row) => ({ ...row })) };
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
    if (texto.includes("/seguimientos_v2")) {
      const filas = Array.isArray(body) ? body : [body];
      const creadas = filas.map((item) => {
        const row = {
          id: crypto.randomUUID(),
          meta_message_id: null,
          ...item,
        };
        seguimientos.push(row);
        return { ...row };
      });
      posts.push({ url: texto, filas: creadas.map((row) => ({ ...row })) });
      return { data: creadas };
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
  gets = [];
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
  seguimientos = [];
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

function filaRm(parcial) {
  const row = {
    id: parcial.id,
    usuario_id: USUARIO,
    cliente_numero: NUMERO,
    conexion_whatsapp_id: CONN_A,
    flujo_id: FLUJO,
    nodo_id: "nodo_rm",
    campana_id: "camp-vieja",
    familia: FAMILIA_REMARKETING,
    estado: "pendiente",
    meta_message_id: null,
    contenido: "oferta vieja",
    enviado_en: null,
    cancelado_en: null,
    error_detalle: null,
    checkpoint_at: "2020-01-01T00:00:00.000Z",
    ...parcial,
  };
  seguimientos.push(row);
  return row;
}

function nodoRemarketing() {
  return {
    id: "nodo_rm",
    type: "remarketing_crm",
    data: {
      version: 1,
      nodeType: "remarketing_crm",
      familia: "remarketing",
      cancelarSiResponde: true,
      pasos: [
        {
          pasoId: "paso_1",
          tipo: "texto",
          contenido: "Oferta del ciclo nuevo",
          delay: { valor: 1, unidad: "minutos" },
        },
      ],
    },
  };
}

async function testRemarketingNoSobreviveExpiracion() {
  preparar();
  const fecha = pasado();
  const vieja = ponerSesion({ expires_at: fecha, current_node_id: "nodo_rm" });
  const pendiente = filaRm({ id: "rm-pendiente", estado: "pendiente", meta_message_id: null });
  const procesando = filaRm({
    id: "rm-procesando",
    estado: "procesando",
    meta_message_id: null,
    campana_id: "camp-proc",
  });
  const procesandoVacio = filaRm({
    id: "rm-vacio",
    estado: "procesando",
    meta_message_id: "",
    campana_id: "camp-vacio",
  });
  const enviado = filaRm({
    id: "rm-enviado",
    estado: "enviado",
    meta_message_id: "wamid.enviado",
    enviado_en: "2026-12-08T15:00:00.000Z",
    campana_id: "camp-enviada",
    contenido: "oferta confirmada",
  });
  const procesandoConMeta = filaRm({
    id: "rm-meta",
    nodo_id: "nodo_rm_meta",
    estado: "procesando",
    meta_message_id: "wamid.en-curso",
    campana_id: "camp-meta",
  });
  const otroFlujo = filaRm({
    id: "rm-otro-flujo",
    flujo_id: FLUJO_B,
    estado: "pendiente",
    campana_id: "camp-otro-flujo",
  });
  const otroCliente = filaRm({
    id: "rm-otro-cliente",
    cliente_numero: NUMERO_B,
    estado: "pendiente",
    campana_id: "camp-otro-cliente",
  });
  const otraConexion = filaRm({
    id: "rm-otra-conexion",
    conexion_whatsapp_id: CONN_B,
    estado: "pendiente",
    campana_id: "camp-otra-conexion",
  });
  const seguimientoV2 = filaRm({
    id: "sv2-pendiente",
    familia: FAMILIA_SEGUIMIENTO_CRM_V2,
    estado: "pendiente",
    campana_id: "camp-v2",
  });

  const sinFlujo = await cancelarRemarketingActivoPorExpiracion({
    usuarioId: USUARIO,
    numero: NUMERO,
    conexionWhatsappId: CONN_A,
  });
  assert.deepStrictEqual(sinFlujo, []);
  assert.strictEqual(pendiente.estado, "pendiente");
  assert.strictEqual(
    patches.filter((item) => item.body.error_detalle === "expirado_sesion").length,
    0
  );

  const ciclo = await evaluarCicloVidaSesionFlujo(clave(USUARIO, CONN_A, NUMERO));
  assert.strictEqual(ciclo.expirada, true);
  assert.strictEqual(reanudacionBloqueadaPorExpiracion(ciclo), true);
  assert.strictEqual(ciclo.sesion.expires_at, fecha);
  await limpiarEstadosTemporalesPorExpiracion({
    ...clave(USUARIO, CONN_A, NUMERO),
    flujoId: ciclo.sesion.flujo_id,
    expiresAt: ciclo.sesion.expires_at,
  });

  const parchesRm = patches.filter((item) => item.body.error_detalle === "expirado_sesion");
  assert.strictEqual(parchesRm.length, 1);
  const url = parchesRm[0].url;
  assert.ok(url.includes("/seguimientos_v2?"));
  assert.ok(url.includes(`usuario_id=eq.${encodeURIComponent(USUARIO)}`));
  assert.ok(url.includes(`cliente_numero=eq.${encodeURIComponent(NUMERO)}`));
  assert.ok(url.includes(`conexion_whatsapp_id=eq.${encodeURIComponent(CONN_A)}`));
  assert.ok(url.includes(`flujo_id=eq.${encodeURIComponent(FLUJO)}`));
  assert.ok(url.includes("familia=eq.remarketing"));
  assert.ok(url.includes("estado=in.(pendiente,procesando)"));
  assert.ok(url.includes("or=(meta_message_id.is.null,meta_message_id.eq.)"));
  assert.ok(url.includes(`checkpoint_at=lte.${encodeTimestampFilter(fecha)}`));
  assert.ok(!url.includes("checkpoint_at=lt."));
  assert.ok(!url.includes("familia=eq.seguimiento_crm_v2"));
  assert.strictEqual(parchesRm[0].body.estado, "cancelado");
  assert.strictEqual(parchesRm[0].body.error_detalle, "expirado_sesion");
  assert.ok(parchesRm[0].body.cancelado_en);
  assert.notStrictEqual(parchesRm[0].body.error_detalle, "resetbot");
  assert.notStrictEqual(parchesRm[0].body.error_detalle, "conversion_registrada");

  assert.strictEqual(pendiente.estado, "cancelado");
  assert.strictEqual(pendiente.error_detalle, "expirado_sesion");
  assert.ok(pendiente.cancelado_en);
  assert.strictEqual(procesando.estado, "cancelado");
  assert.strictEqual(procesando.error_detalle, "expirado_sesion");
  assert.strictEqual(procesandoVacio.estado, "cancelado");
  assert.strictEqual(procesandoVacio.error_detalle, "expirado_sesion");
  assert.ok(seguimientos.find((row) => row.id === "rm-pendiente"));
  assert.ok(seguimientos.find((row) => row.id === "rm-procesando"));
  assert.strictEqual(deletes.filter((item) => item.includes("/seguimientos_v2")).length, 0);
  ok("1-3. el Remarketing pendiente o en proceso del flujo expirado se cancela y la fila queda");

  assert.strictEqual(otroFlujo.estado, "pendiente");
  assert.strictEqual(otroFlujo.error_detalle, null);
  ok("4. otro flujo del mismo lead permanece intacto");

  assert.strictEqual(otroCliente.estado, "pendiente");
  assert.strictEqual(otroCliente.error_detalle, null);
  ok("5. otro cliente permanece intacto");

  assert.strictEqual(otraConexion.estado, "pendiente");
  assert.strictEqual(otraConexion.error_detalle, null);
  ok("6. otra conexión permanece intacta");

  assert.strictEqual(seguimientoV2.estado, "pendiente");
  assert.strictEqual(seguimientoV2.familia, FAMILIA_SEGUIMIENTO_CRM_V2);
  assert.strictEqual(seguimientoV2.error_detalle, null);
  ok("7. Seguimiento V2 permanece intacto");

  assert.strictEqual(enviado.estado, "enviado");
  assert.strictEqual(enviado.meta_message_id, "wamid.enviado");
  assert.strictEqual(enviado.enviado_en, "2026-12-08T15:00:00.000Z");
  assert.strictEqual(enviado.error_detalle, null);
  assert.strictEqual(procesandoConMeta.estado, "procesando");
  assert.strictEqual(procesandoConMeta.meta_message_id, "wamid.en-curso");
  ok("8. un envío con meta_message_id no se cancela");

  const getsAntesHueco = gets.length;
  const decision = await resolverCondicionPrecioRemarketing({
    precio: "70 Bs.",
    usuarioId: USUARIO,
    numero: NUMERO,
    conexionWhatsappId: CONN_A,
    flujoId: FLUJO,
  });
  assert.ok(Date.parse(enviado.enviado_en) <= Date.parse(fecha));
  assert.strictEqual(decision.aplica, false);
  assert.strictEqual(decision.motivo, "envio_no_confirmado");
  assert.strictEqual(decision.instruccion, "");
  assert.strictEqual(enviado.estado, "enviado");
  assert.strictEqual(enviado.meta_message_id, "wamid.enviado");
  const lecturasPrecio = gets.slice(getsAntesHueco).filter(
    (item) => item.includes("/seguimientos_v2") && item.includes("estado=eq.enviado")
  );
  assert.strictEqual(lecturasPrecio.length, 1);
  assert.ok(lecturasPrecio[0].includes("familia=eq.remarketing"));
  assert.ok(lecturasPrecio[0].includes("meta_message_id=not.is.null"));
  assert.ok(lecturasPrecio[0].includes(`flujo_id=eq.${encodeURIComponent(FLUJO)}`));
  assert.ok(lecturasPrecio[0].includes(`usuario_id=eq.${encodeURIComponent(USUARIO)}`));
  assert.ok(lecturasPrecio[0].includes(`cliente_numero=eq.${encodeURIComponent(NUMERO)}`));
  assert.ok(lecturasPrecio[0].includes(`conexion_whatsapp_id=eq.${encodeURIComponent(CONN_A)}`));
  const corteHueco = decodeURIComponent(
    lecturasPrecio[0].match(/enviado_en=gt\.([^&]+)/)[1]
  );
  assert.strictEqual(Date.parse(corteHueco), Date.parse(fecha));
  const lecturaHueco = gets.slice(getsAntesHueco).find(
    (item) => item.includes("/flow_sessions") && item.includes("started_at=gt.")
  );
  assert.ok(lecturaHueco);
  assert.strictEqual(
    Date.parse(decodeURIComponent(lecturaHueco.match(/started_at=gt\.([^&]+)/)[1])),
    Date.parse(fecha)
  );
  ok("9. Entre la expiración y el siguiente ingreso el Remarketing anterior no habilita el precio");

  assert.strictEqual(sesiones.get(vieja.id).expires_at, fecha);
  assert.strictEqual(sesiones.get(vieja.id).status, "expired");
  assertNoBorraExpires(fecha);
  ok("14. expires_at no se modifica durante la limpieza");

  const inicioCicloNuevo = new Date(
    Math.max(Date.parse(fecha), Date.parse(enviado.enviado_en)) + 1000
  ).toISOString();
  const nueva = ponerSesion({
    id: crypto.randomUUID(),
    status: "active",
    current_node_id: "nodo_inicio",
    started_at: inicioCicloNuevo,
    expires_at: futuro(),
  });
  const getsAntesPrecio = gets.length;
  const parchesAntesPrecio = patches.length;
  const decisionNuevoCiclo = await resolverCondicionPrecioRemarketing({
    precio: "70 Bs.",
    usuarioId: USUARIO,
    numero: NUMERO,
    conexionWhatsappId: CONN_A,
    flujoId: FLUJO,
  });
  assert.strictEqual(decisionNuevoCiclo.aplica, false);
  assert.strictEqual(decisionNuevoCiclo.motivo, "envio_no_confirmado");
  assert.strictEqual(decisionNuevoCiclo.instruccion, "");
  assert.strictEqual(enviado.estado, "enviado");
  assert.strictEqual(enviado.meta_message_id, "wamid.enviado");
  assert.strictEqual(enviado.enviado_en, "2026-12-08T15:00:00.000Z");
  assert.strictEqual(patches.length, parchesAntesPrecio);
  const lecturasNuevoCiclo = gets.slice(getsAntesPrecio).filter(
    (item) => item.includes("/seguimientos_v2") && item.includes("estado=eq.enviado")
  );
  assert.strictEqual(lecturasNuevoCiclo.length, 1);
  const corteNuevo = decodeURIComponent(
    lecturasNuevoCiclo[0].match(/enviado_en=gt\.([^&]+)/)[1]
  );
  assert.strictEqual(Date.parse(corteNuevo), Date.parse(inicioCicloNuevo));
  const lecturasSesion = gets.slice(getsAntesPrecio).filter(
    (item) =>
      item.includes("/flow_sessions") &&
      item.includes(`flujo_id=eq.${encodeURIComponent(FLUJO)}`) &&
      !item.includes("current_node_id=eq.resetbot")
  );
  const lecturaExpiracion = lecturasSesion.find((item) => item.includes("status=eq.expired"));
  const lecturaPosterior = lecturasSesion.find((item) => item.includes("started_at=gt."));
  assert.ok(lecturaExpiracion.includes("expires_at=not.is.null"));
  assert.ok(lecturaExpiracion.includes("order=expires_at.desc,started_at.desc"));
  assert.ok(lecturaExpiracion.includes("limit=1"));
  assert.ok(lecturaExpiracion.includes(`usuario_id=eq.${encodeURIComponent(USUARIO)}`));
  assert.ok(lecturaExpiracion.includes(`cliente_numero=eq.${encodeURIComponent(NUMERO)}`));
  assert.ok(lecturaExpiracion.includes(`conexion_whatsapp_id=eq.${encodeURIComponent(CONN_A)}`));
  assert.ok(lecturaPosterior.includes("order=started_at.asc"));
  assert.ok(lecturaPosterior.includes("limit=1"));
  assert.ok(!lecturaPosterior.includes("status=eq."));
  ok("15. el ciclo nuevo no hereda el precio del Remarketing del ciclo expirado");
  const programado = await programarRemarketingCrmEnFlujo({
    numero: NUMERO,
    usuarioId: USUARIO,
    flujoId: FLUJO,
    nodoId: "nodo_rm",
    nodo: nodoRemarketing(),
    conexionWhatsappId: CONN_A,
    flowSessionId: nueva.id,
  });
  assert.ok(programado.programados > 0);
  assert.ok(programado.campanaId);
  assert.notStrictEqual(programado.campanaId, "camp-vieja");
  assert.notStrictEqual(programado.omitido, true);
  const creada = seguimientos.find((row) => row.campana_id === programado.campanaId);
  assert.ok(creada);
  assert.strictEqual(creada.estado, "pendiente");
  assert.strictEqual(creada.familia, FAMILIA_REMARKETING);
  assert.strictEqual(creada.flujo_id, FLUJO);
  assert.strictEqual(pendiente.estado, "cancelado");
  ok("12. el ciclo nuevo programa una campaña distinta");

  const parchesAntes = patches.length;
  const cicloNuevo = await evaluarCicloVidaSesionFlujo(clave(USUARIO, CONN_A, NUMERO));
  assert.strictEqual(cicloNuevo.expirada, false);
  assert.strictEqual(cicloNuevo.puedeContinuar, true);
  assert.strictEqual(cicloNuevo.sesion.id, nueva.id);
  assert.strictEqual(patches.length, parchesAntes);
  assert.strictEqual(creada.estado, "pendiente");
  assert.strictEqual(creada.error_detalle == null || creada.error_detalle === "", true);
  ok("13. el siguiente mensaje del ciclo nuevo no cancela la campaña recién creada");

  const marcaReset = filaRm({
    id: "rm-resetbot",
    cliente_numero: NUMERO_RESET,
    estado: "pendiente",
    meta_message_id: null,
    campana_id: "camp-reset",
  });
  const resetResultado = await cancelarRemarketingPorResetbot({
    usuarioId: USUARIO,
    numero: NUMERO_RESET,
    conexionWhatsappId: CONN_A,
  });
  assert.strictEqual(resetResultado.cancelados, 1);
  assert.strictEqual(marcaReset.estado, "cancelado");
  assert.strictEqual(marcaReset.error_detalle, "resetbot");
  const parcheReset = patches.filter((item) => item.body.error_detalle === "resetbot").pop();
  assert.ok(parcheReset.url.includes("familia=eq.remarketing"));
  assert.ok(parcheReset.url.includes("meta_message_id=is.null"));
  assert.ok(parcheReset.url.includes(`cliente_numero=eq.${encodeURIComponent(NUMERO_RESET)}`));
  assert.ok(!parcheReset.url.includes("flujo_id=eq."));
  assert.strictEqual(pendiente.error_detalle, "expirado_sesion");
  assert.strictEqual(otroFlujo.estado, "pendiente");
  ok("10. RESETBOT conserva su motivo y no usa el corte de la expiración");

  const marcaCompra = filaRm({
    id: "rm-compra",
    flujo_id: FLUJO_COMPRA,
    estado: "pendiente",
    meta_message_id: null,
    campana_id: "camp-compra",
  });
  const compra = await cancelarRemarketingPendientePorConversion({
    usuarioId: USUARIO,
    clienteNumero: NUMERO,
    conexionWhatsappId: CONN_A,
    flujoId: FLUJO_COMPRA,
  });
  assert.strictEqual(compra.cancelados, 1);
  assert.strictEqual(marcaCompra.estado, "cancelado");
  assert.strictEqual(marcaCompra.error_detalle, "conversion_registrada");
  const parcheCompra = patches.filter((item) => item.body.error_detalle === "conversion_registrada").pop();
  assert.ok(parcheCompra.url.includes(`flujo_id=eq.${encodeURIComponent(FLUJO_COMPRA)}`));
  assert.ok(parcheCompra.url.includes("familia=eq.remarketing"));
  assert.ok(parcheCompra.url.includes("estado=in.(pendiente,procesando)"));
  assert.strictEqual(enviado.estado, "enviado");
  assert.strictEqual(creada.estado, "pendiente");
  assert.strictEqual(seguimientoV2.estado, "pendiente");
  ok("11. una compra conserva su motivo y no reescribe el envío confirmado");

  const sesionReset = ponerSesion({
    id: crypto.randomUUID(),
    cliente_numero: NUMERO_RESET,
    status: "cancelled",
    current_node_id: "resetbot",
    flujo_id: null,
    started_at: "2026-12-08T18:00:00.000Z",
    expires_at: fecha,
  });
  const cicloReset = await evaluarCicloVidaSesionFlujo(clave(USUARIO, CONN_A, NUMERO_RESET));
  assert.strictEqual(cicloReset.expirada, false);
  assert.strictEqual(reanudacionBloqueadaPorExpiracion(cicloReset), false);
  assert.strictEqual(sesionReset.status, "cancelled");
  ok("la sesión cancelled de RESETBOT no entra en la limpieza de expiración");
}

function parchesRemarketingExpirados() {
  return patches.filter((item) => item.body.error_detalle === "expirado_sesion");
}

function assertFiltroExpiracion(url, expiresAt) {
  assert.ok(url.includes("/seguimientos_v2?"));
  assert.ok(url.includes(`usuario_id=eq.${encodeURIComponent(USUARIO)}`));
  assert.ok(url.includes(`cliente_numero=eq.${encodeURIComponent(NUMERO)}`));
  assert.ok(url.includes(`conexion_whatsapp_id=eq.${encodeURIComponent(CONN_A)}`));
  assert.ok(url.includes(`flujo_id=eq.${encodeURIComponent(FLUJO)}`));
  assert.ok(url.includes("familia=eq.remarketing"));
  assert.ok(url.includes("estado=in.(pendiente,procesando)"));
  assert.ok(url.includes("or=(meta_message_id.is.null,meta_message_id.eq.)"));
  assert.ok(url.includes(`checkpoint_at=lte.${encodeTimestampFilter(expiresAt)}`));
  assert.ok(!url.includes("checkpoint_at=lt."));
  assert.ok(!url.includes("familia=eq.seguimiento_crm_v2"));
  assert.ok(!url.includes("started_at="));
}

function assertMargenEnProgramacionRemarketing() {
  const rmSrc = fs.readFileSync(
    path.join(__dirname, "..", "services", "remarketingCrm", "remarketingCrmService.js"),
    "utf8"
  );
  const helperInicio = rmSrc.indexOf("function checkpointAlProgramar");
  const helperFin = rmSrc.indexOf("function mismaClaveSesion", helperInicio);
  assert.ok(helperInicio > 0 && helperFin > helperInicio);
  assert.ok(rmSrc.slice(helperInicio, helperFin).includes("Date.now() + 2000"));

  const fn = rmSrc.slice(rmSrc.indexOf("async function programarRemarketingCrmEnFlujo"));
  const marcaCheckpoint = fn.indexOf("const checkpointAt = checkpointAlProgramar()");
  const marcaPush = fn.indexOf("rows.push({");
  const marcaInsert = fn.indexOf("await insertar(rows)");
  assert.ok(marcaCheckpoint > 0 && marcaPush > marcaCheckpoint && marcaInsert > marcaPush);
  const filasInsert = fn.slice(marcaPush, marcaInsert);
  assert.strictEqual(filasInsert.split("rows.push({").length - 1, 1);
  assert.ok(filasInsert.includes("checkpoint_at: checkpointAt"));

  const flujoSrc = fs.readFileSync(
    path.join(__dirname, "..", "services", "flowService.js"),
    "utf8"
  );
  const ramaInicio = flujoSrc.indexOf('if (tipoEjecucion === "remarketing_crm")');
  const ramaFin = flujoSrc.indexOf('if (tipoEjecucion === "seguimiento_crm_v2")', ramaInicio);
  const rama = flujoSrc.slice(ramaInicio, ramaFin);
  assert.ok(rama.includes("await programarRemarketingCrmEnFlujo({"));
  assert.strictEqual(rama.split("programarRemarketingCrmEnFlujo(").length - 1, 1);
}

async function testCarreraWebhooksExpiracionRemarketing() {
  preparar();
  const fecha = pasado();
  const startedAt = new Date(Date.parse(fecha) - 60 * 60 * 1000).toISOString();
  const anteriorAt = new Date(Date.parse(fecha) - 1000).toISOString();
  const posteriorAt = new Date(Date.parse(fecha) + 2000).toISOString();
  ponerSesion({
    expires_at: fecha,
    started_at: startedAt,
    current_node_id: "nodo_rm",
  });

  const anterior = filaRm({
    id: "rm-anterior",
    checkpoint_at: anteriorAt,
    campana_id: "camp-anterior",
  });
  const limite = filaRm({
    id: "rm-limite",
    checkpoint_at: fecha,
    campana_id: "camp-limite",
  });
  const posterior = filaRm({
    id: "rm-posterior",
    nodo_id: "nodo_rm_carrera",
    checkpoint_at: posteriorAt,
    campana_id: "camp-posterior",
  });
  const otroFlujo = filaRm({
    id: "rm-carrera-flujo",
    flujo_id: FLUJO_B,
    checkpoint_at: anteriorAt,
    campana_id: "camp-carrera-flujo",
  });
  const otroCliente = filaRm({
    id: "rm-carrera-cliente",
    cliente_numero: NUMERO_B,
    checkpoint_at: anteriorAt,
    campana_id: "camp-carrera-cliente",
  });
  const otraConexion = filaRm({
    id: "rm-carrera-conexion",
    conexion_whatsapp_id: CONN_B,
    checkpoint_at: anteriorAt,
    campana_id: "camp-carrera-conexion",
  });
  const seguimientoV2 = filaRm({
    id: "sv2-carrera",
    familia: FAMILIA_SEGUIMIENTO_CRM_V2,
    checkpoint_at: anteriorAt,
    campana_id: "camp-carrera-v2",
  });
  const enviado = filaRm({
    id: "rm-carrera-enviado",
    estado: "enviado",
    meta_message_id: "wamid.carrera",
    enviado_en: "2026-12-08T15:00:00.000Z",
    checkpoint_at: anteriorAt,
    campana_id: "camp-carrera-enviado",
  });

  const parchesAntes = patches.length;
  const sinParametro = await cancelarRemarketingActivoPorExpiracion({
    usuarioId: USUARIO,
    numero: NUMERO,
    conexionWhatsappId: CONN_A,
    flujoId: FLUJO,
  });
  assert.deepStrictEqual(sinParametro, []);
  for (const expiresAt of [
    null,
    "",
    "   ",
    "no-es-fecha",
    "2026-12-08",
    "2026-12-08T12:00:00",
    "December 8, 2026",
    new Date(fecha),
  ]) {
    const resultado = await cancelarRemarketingActivoPorExpiracion({
      usuarioId: USUARIO,
      numero: NUMERO,
      conexionWhatsappId: CONN_A,
      flujoId: FLUJO,
      expiresAt,
    });
    assert.deepStrictEqual(resultado, []);
  }
  assert.strictEqual(patches.length, parchesAntes);
  await limpiarEstadosTemporalesPorExpiracion({
    ...clave(USUARIO, CONN_A, NUMERO),
    flujoId: FLUJO,
    expiresAt: "no-es-fecha",
  });
  await limpiarEstadosTemporalesPorExpiracion({
    ...clave(USUARIO, CONN_A, NUMERO),
    flujoId: FLUJO,
  });
  assert.strictEqual(parchesRemarketingExpirados().length, 0);
  assert.strictEqual(anterior.estado, "pendiente");
  assert.strictEqual(posterior.estado, "pendiente");
  ok("7. sin expires_at válido no se ejecuta PATCH");

  const ciclo = await evaluarCicloVidaSesionFlujo(clave(USUARIO, CONN_A, NUMERO));
  assert.strictEqual(ciclo.expirada, true);
  assert.strictEqual(ciclo.sesion.expires_at, fecha);
  const limpieza = {
    ...clave(USUARIO, CONN_A, NUMERO),
    flujoId: ciclo.sesion.flujo_id,
    expiresAt: ciclo.sesion.expires_at,
  };
  assert.strictEqual(limpieza.expiresAt, fecha);
  assert.notStrictEqual(limpieza.expiresAt, startedAt);

  await limpiarEstadosTemporalesPorExpiracion(limpieza);

  assert.strictEqual(anterior.estado, "cancelado");
  assert.strictEqual(anterior.error_detalle, "expirado_sesion");
  assert.ok(anterior.cancelado_en);
  assert.strictEqual(limite.estado, "cancelado");
  assert.strictEqual(limite.error_detalle, "expirado_sesion");
  assert.strictEqual(posterior.estado, "pendiente");
  assert.strictEqual(posterior.error_detalle, null);
  assert.strictEqual(posterior.checkpoint_at, posteriorAt);
  let parchesRm = parchesRemarketingExpirados();
  assert.strictEqual(parchesRm.length, 1);
  assertFiltroExpiracion(parchesRm[0].url, fecha);
  assert.strictEqual(parchesRm[0].body.estado, "cancelado");
  assert.strictEqual(parchesRm[0].body.error_detalle, "expirado_sesion");
  ok("1. campaña anterior con checkpoint_at anterior a expires_at se cancela");
  ok("2. campaña nueva con checkpoint_at posterior a expires_at no se cancela");

  assert.strictEqual(otroFlujo.estado, "pendiente");
  assert.strictEqual(otroFlujo.error_detalle, null);
  assert.strictEqual(otroCliente.estado, "pendiente");
  assert.strictEqual(otroCliente.error_detalle, null);
  assert.strictEqual(otraConexion.estado, "pendiente");
  assert.strictEqual(otraConexion.error_detalle, null);
  ok("4. otra conexión, otro cliente y otro flujo permanecen intactos");

  assert.strictEqual(seguimientoV2.estado, "pendiente");
  assert.strictEqual(seguimientoV2.familia, FAMILIA_SEGUIMIENTO_CRM_V2);
  assert.strictEqual(seguimientoV2.error_detalle, null);
  ok("5. Seguimiento V2 permanece intacto");

  assert.strictEqual(enviado.estado, "enviado");
  assert.strictEqual(enviado.meta_message_id, "wamid.carrera");
  assert.strictEqual(enviado.enviado_en, "2026-12-08T15:00:00.000Z");
  assert.strictEqual(enviado.error_detalle, null);
  ok("6. Remarketing enviado con meta_message_id permanece intacto");

  const nueva = ponerSesion({
    id: crypto.randomUUID(),
    status: "active",
    current_node_id: "nodo_inicio",
    started_at: new Date().toISOString(),
    expires_at: futuro(),
  });
  const antesProgramar = Date.now();
  const programado = await programarRemarketingCrmEnFlujo({
    numero: NUMERO,
    usuarioId: USUARIO,
    flujoId: FLUJO,
    nodoId: "nodo_rm",
    nodo: nodoRemarketing(),
    conexionWhatsappId: CONN_A,
    flowSessionId: nueva.id,
  });
  const despuesProgramar = Date.now();
  assert.ok(programado.programados > 0);
  assert.ok(programado.campanaId);
  assert.notStrictEqual(programado.campanaId, "camp-anterior");
  assert.notStrictEqual(programado.omitido, true);
  const creada = seguimientos.find((row) => row.campana_id === programado.campanaId);
  assert.ok(creada);
  assert.strictEqual(creada.estado, "pendiente");
  assert.strictEqual(creada.familia, FAMILIA_REMARKETING);
  assert.strictEqual(creada.flujo_id, FLUJO);
  const marcaNueva = Date.parse(creada.checkpoint_at);
  assert.ok(marcaNueva >= antesProgramar + 2000);
  assert.ok(marcaNueva <= despuesProgramar + 2000);
  assert.ok(marcaNueva > Date.parse(fecha));
  assertMargenEnProgramacionRemarketing();
  ok("10. el nuevo ciclo programa su propia campaña con checkpoint posterior");

  const segundo = await cancelarRemarketingActivoPorExpiracion({
    usuarioId: USUARIO,
    numero: NUMERO,
    conexionWhatsappId: CONN_A,
    flujoId: limpieza.flujoId,
    expiresAt: limpieza.expiresAt,
  });
  assert.ok(!segundo.some((row) => row.id === posterior.id || row.id === creada.id));
  assert.strictEqual(posterior.estado, "pendiente");
  assert.strictEqual(posterior.error_detalle, null);
  assert.strictEqual(creada.estado, "pendiente");
  assert.strictEqual(creada.error_detalle == null || creada.error_detalle === "", true);
  assert.strictEqual(anterior.estado, "cancelado");
  assert.strictEqual(anterior.error_detalle, "expirado_sesion");
  parchesRm = parchesRemarketingExpirados();
  assert.strictEqual(parchesRm.length, 2);
  assertFiltroExpiracion(parchesRm[1].url, fecha);
  assert.strictEqual(parchesRm[0].url.includes(encodeTimestampFilter(fecha)), true);
  assert.strictEqual(parchesRm[1].url.includes(encodeTimestampFilter(fecha)), true);
  assert.ok(!parchesRm[1].url.includes(encodeTimestampFilter(startedAt)));
  ok("3. el segundo webhook con el mismo expires_at no cancela la campaña nueva");

  const marcaReset = filaRm({
    id: "rm-carrera-reset",
    cliente_numero: NUMERO_RESET,
    estado: "pendiente",
    meta_message_id: null,
    checkpoint_at: posteriorAt,
    campana_id: "camp-carrera-reset",
  });
  const resetResultado = await cancelarRemarketingPorResetbot({
    usuarioId: USUARIO,
    numero: NUMERO_RESET,
    conexionWhatsappId: CONN_A,
  });
  assert.strictEqual(resetResultado.cancelados, 1);
  assert.strictEqual(marcaReset.estado, "cancelado");
  assert.strictEqual(marcaReset.error_detalle, "resetbot");
  const parcheReset = patches.filter((item) => item.body.error_detalle === "resetbot").pop();
  assert.ok(parcheReset.url.includes("familia=eq.remarketing"));
  assert.ok(parcheReset.url.includes("meta_message_id=is.null"));
  assert.ok(!parcheReset.url.includes("flujo_id=eq."));
  assert.ok(!parcheReset.url.includes("checkpoint_at=lte."));
  assert.strictEqual(creada.estado, "pendiente");
  assert.strictEqual(posterior.estado, "pendiente");
  assert.strictEqual(seguimientoV2.estado, "pendiente");
  ok("8. RESETBOT conserva su comportamiento");

  const marcaCompra = filaRm({
    id: "rm-carrera-compra",
    flujo_id: FLUJO_COMPRA,
    estado: "pendiente",
    meta_message_id: null,
    checkpoint_at: posteriorAt,
    campana_id: "camp-carrera-compra",
  });
  const compra = await cancelarRemarketingPendientePorConversion({
    usuarioId: USUARIO,
    clienteNumero: NUMERO,
    conexionWhatsappId: CONN_A,
    flujoId: FLUJO_COMPRA,
  });
  assert.strictEqual(compra.cancelados, 1);
  assert.strictEqual(marcaCompra.estado, "cancelado");
  assert.strictEqual(marcaCompra.error_detalle, "conversion_registrada");
  const parcheCompra = patches.filter((item) => item.body.error_detalle === "conversion_registrada").pop();
  assert.ok(parcheCompra.url.includes(`flujo_id=eq.${encodeURIComponent(FLUJO_COMPRA)}`));
  assert.ok(parcheCompra.url.includes("familia=eq.remarketing"));
  assert.ok(parcheCompra.url.includes("estado=in.(pendiente,procesando)"));
  assert.ok(!parcheCompra.url.includes("checkpoint_at=lte."));
  assert.strictEqual(enviado.estado, "enviado");
  assert.strictEqual(creada.estado, "pendiente");
  assert.strictEqual(posterior.estado, "pendiente");
  assert.strictEqual(seguimientoV2.estado, "pendiente");
  assert.strictEqual(deletes.filter((item) => item.includes("/seguimientos_v2")).length, 0);
  ok("9. una compra conserva su comportamiento");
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
  const inicioLlamada = src.indexOf("await limpiarEstadosTemporalesPorExpiracion({", proc);
  const llamadaLimpieza = src.slice(inicioLlamada, src.indexOf("});", inicioLlamada));
  assert.ok(llamadaLimpieza.includes("flujoId: ciclo.sesion?.flujo_id || null"));
  assert.ok(llamadaLimpieza.includes("expiresAt: ciclo.sesion?.expires_at"));
  assert.ok(!llamadaLimpieza.includes("Date.now"));
  assert.ok(!llamadaLimpieza.includes("started_at"));
  assert.ok(
    src.indexOf("await limpiarEstadosTemporalesPorExpiracion({", proc) <
      src.indexOf("buscarYEjecutarActivador(", proc)
  );

  const limpieza = src.slice(
    src.indexOf("async function limpiarEstadosTemporalesPorExpiracion"),
    src.indexOf("function mensajeEntranteYaProcesado")
  );
  assert.ok(!limpieza.includes("resetearFlujoLead"));
  assert.ok(!limpieza.includes("cancelarEsperaLectorPagoPorResetbot"));
  assert.ok(limpieza.includes("cancelarEsperaLectorPagoPorExpiracion"));
  assert.ok(limpieza.includes("cancelarRemarketingActivoPorExpiracion"));
  const llamadaCancel = limpieza.slice(
    limpieza.indexOf("cancelarRemarketingActivoPorExpiracion({"),
    limpieza.indexOf("});", limpieza.indexOf("cancelarRemarketingActivoPorExpiracion({"))
  );
  assert.ok(llamadaCancel.includes("expiresAt"));
  assert.ok(!limpieza.includes("Date.now"));
  assert.ok(!limpieza.includes("started_at"));
  assert.ok(!limpieza.includes("cancelarRemarketingPorResetbot"));
  assert.ok(!limpieza.includes("cancelarRemarketingPendientePorConversion"));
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
  await testRemarketingNoSobreviveExpiracion();
  await testCarreraWebhooksExpiracionRemarketing();
  testCableadoRuntime();
  console.log(passed + " pruebas ok");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
