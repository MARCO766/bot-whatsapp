/**
 * Carrera entre RESETBOT y la programación de Remarketing CRM.
 * No abre red ni envía WhatsApp.
 * Ejecutar: node tests/resetbotRemarketingCarrera.test.js
 */
const assert = require("assert");
const fs = require("fs");
const path = require("path");

process.env.SUPABASE_URL = "http://127.0.0.1:54321";
process.env.SUPABASE_SECRET_KEY = "test-key";

const axios = require("axios");
const {
  programarRemarketingCrmEnFlujo,
  evaluarEjecucionRemarketing,
} = require("../services/remarketingCrm/remarketingCrmService");
const {
  esFilaMarcaResetbot,
  MARCA_NODO_RESETBOT,
  obtenerUltimaMarcaResetbot,
} = require("../services/flowSessionService");
const { asegurarReferenciaCanceladaResetbot } = require("../services/resetFlujoLeadService");
const { FAMILIA_REMARKETING, FAMILIA_SEGUIMIENTO_CRM_V2 } = require("../services/seguimientoV2/constants");

const USUARIO = "11111111-1111-4111-8111-111111111111";
const OTRO_USUARIO = "22222222-2222-4222-8222-222222222222";
const NUMERO = "5215511112222";
const OTRO_NUMERO = "5215500009999";
const CONEXION = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OTRA_CONEXION = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const FLUJO = "ffffffff-ffff-4fff-8fff-ffffffffffff";
const SESION_VIEJA = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const SESION_NUEVA = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

const T_VIEJA = "2026-12-07T17:00:00.000Z";
const T_MARCA = "2026-12-07T18:00:00.000Z";
const T_NUEVA = "2026-12-07T18:00:01.000Z";
const T_ACTIVIDAD = "2026-12-07T19:00:00.000Z";

const axiosGet = axios.get;
const axiosPatch = axios.patch;

let passed = 0;
let db = [];
let sesiones = [];
let patches = [];

function ok(nombre) {
  passed += 1;
  console.log("ok", nombre);
}

function q(url, key) {
  const match = String(url).match(new RegExp("(?:^|[?&])" + key + "=eq\\.([^&]+)"));
  return match ? decodeURIComponent(match[1]) : null;
}

function idsDe(url) {
  const match = String(url).match(/id=in\.\(([^)]+)\)/);
  if (!match) return null;
  return decodeURIComponent(match[1]).split(",").filter(Boolean);
}

function estadosDe(url) {
  const inn = String(url).match(/estado=in\.\(([^)]+)\)/);
  if (!inn) return null;
  return inn[1].split(",").map((estado) => decodeURIComponent(estado));
}

function mismaClaveUrl(url, row) {
  return (
    q(url, "usuario_id") === String(row.usuario_id) &&
    q(url, "cliente_numero") === String(row.cliente_numero) &&
    q(url, "conexion_whatsapp_id") === String(row.conexion_whatsapp_id)
  );
}

function nodoRemarketing() {
  const data = {
    version: 1,
    nodeType: "remarketing_crm",
    cancelarSiResponde: false,
    pasos: [
      {
        pasoId: "paso_1",
        delay: { valor: 1, unidad: "minutos" },
        tipo: "texto",
        contenido: "Oferta de esta ejecucion",
      },
      {
        pasoId: "paso_2",
        delay: { valor: 5, unidad: "minutos" },
        tipo: "texto",
        contenido: "Segundo paso",
      },
    ],
  };
  return {
    id: "nodo_rm",
    html: '<textarea class="remarketing-crm-data">' + JSON.stringify(data) + "</textarea>",
  };
}

function sesionFlujo(id, startedAt, extra = {}) {
  return {
    id,
    usuario_id: extra.usuario_id || USUARIO,
    cliente_numero: extra.cliente_numero || NUMERO,
    conexion_whatsapp_id: extra.conexion_whatsapp_id || CONEXION,
    status: extra.status || "active",
    flujo_id: extra.flujo_id === undefined ? FLUJO : extra.flujo_id,
    current_node_id: extra.current_node_id || "nodo_inicio",
    started_at: startedAt,
    last_activity_at: extra.last_activity_at || startedAt,
    updated_at: extra.updated_at || startedAt,
  };
}

function marcaResetbot(startedAt, extra = {}) {
  return sesionFlujo("marca-" + startedAt + "-" + (extra.usuario_id || USUARIO), startedAt, {
    ...extra,
    status: "cancelled",
    flujo_id: null,
    current_node_id: MARCA_NODO_RESETBOT,
    last_activity_at: "2099-01-01T00:00:00.000Z",
    updated_at: "2099-01-01T00:00:00.000Z",
  });
}

function filaSeguimiento(extra) {
  return {
    id: extra.id,
    usuario_id: extra.usuario_id || USUARIO,
    cliente_numero: extra.cliente_numero || NUMERO,
    conexion_whatsapp_id: extra.conexion_whatsapp_id || CONEXION,
    familia: extra.familia || FAMILIA_REMARKETING,
    estado: extra.estado || "pendiente",
    meta_message_id: null,
    contenido: extra.contenido || "ajena",
  };
}

function ultimaMarca(args) {
  const propias = sesiones
    .filter(
      (fila) =>
        esFilaMarcaResetbot(fila) &&
        String(fila.usuario_id) === String(args.usuarioId) &&
        String(fila.cliente_numero) === String(args.clienteNumero) &&
        String(fila.conexion_whatsapp_id) === String(args.conexionWhatsappId)
    )
    .sort((a, b) => Date.parse(b.started_at) - Date.parse(a.started_at));
  return propias[0] || null;
}

function instalarMock() {
  db = [];
  patches = [];
  axios.get = async () => ({ data: [] });
  axios.patch = async (url, body) => {
    patches.push({ url, body });
    if (!String(url).includes("/seguimientos_v2")) return { data: [] };
    const ids = idsDe(url);
    const familia = q(url, "familia");
    const estados = estadosDe(url);
    const tocadas = db.filter((row) => {
      if (!mismaClaveUrl(url, row)) return false;
      if (familia && row.familia !== familia) return false;
      if (ids && !ids.includes(String(row.id))) return false;
      if (estados && !estados.includes(String(row.estado))) return false;
      if (String(url).includes("meta_message_id=is.null")) {
        if (row.meta_message_id != null && String(row.meta_message_id).trim() !== "") {
          return false;
        }
      }
      return true;
    });
    tocadas.forEach((row) => Object.assign(row, body));
    return { data: tocadas.map((row) => ({ ...row })) };
  };
}

function restaurarAxios() {
  axios.get = axiosGet;
  axios.patch = axiosPatch;
}

function sembrarAjenos() {
  db.push(
    filaSeguimiento({ id: "viejo-mismo-lead", contenido: "campana previa" }),
    filaSeguimiento({ id: "otro-cliente", usuario_id: OTRO_USUARIO, contenido: "otro cliente" }),
    filaSeguimiento({ id: "otro-numero", cliente_numero: OTRO_NUMERO, contenido: "otro numero" }),
    filaSeguimiento({
      id: "otra-conexion",
      conexion_whatsapp_id: OTRA_CONEXION,
      contenido: "otra conexion",
    }),
    filaSeguimiento({
      id: "seguimiento-v2",
      familia: FAMILIA_SEGUIMIENTO_CRM_V2,
      contenido: "seguimiento",
    })
  );
}

function sembrarSesionesEnganosas() {
  sesiones = [
    marcaResetbot(T_MARCA),
    marcaResetbot("2099-01-01T00:00:00.000Z", { usuario_id: OTRO_USUARIO }),
    marcaResetbot("2099-01-01T00:00:00.000Z", { conexion_whatsapp_id: OTRA_CONEXION }),
    marcaResetbot("2099-01-01T00:00:00.000Z", { cliente_numero: OTRO_NUMERO }),
    sesionFlujo("cancel-normal", "2099-06-01T00:00:00.000Z", {
      status: "cancelled",
      flujo_id: FLUJO,
      current_node_id: "nodo_inicio",
      last_activity_at: "2099-12-01T00:00:00.000Z",
      updated_at: "2099-12-01T00:00:00.000Z",
    }),
    sesionFlujo("referencia-primer", "2099-06-01T00:00:00.000Z", {
      status: "cancelled",
      flujo_id: null,
      current_node_id: null,
      last_activity_at: "2099-12-01T00:00:00.000Z",
      updated_at: "2099-12-01T00:00:00.000Z",
    }),
  ];
}

async function programar(flowSessionId, sesion, insertar) {
  const lecturas = [];
  const resultado = await programarRemarketingCrmEnFlujo({
    numero: NUMERO,
    usuarioId: USUARIO,
    flujoId: FLUJO,
    nodoId: "nodo_rm",
    nodo: nodoRemarketing(),
    conexionWhatsappId: CONEXION,
    flowSessionId,
    deps: {
      leerSesion: async (id) => {
        lecturas.push(id);
        assert.strictEqual(id, flowSessionId);
        return sesion;
      },
      leerMarca: async (args) => {
        assert.strictEqual(args.usuarioId, USUARIO);
        assert.strictEqual(args.clienteNumero, NUMERO);
        assert.strictEqual(args.conexionWhatsappId, CONEXION);
        return ultimaMarca(args);
      },
      insertarPasos: insertar,
    },
  });
  return { resultado, lecturas };
}

function testMarcaNoSeConfundeConUnaCancelacionNormal() {
  assert.strictEqual(esFilaMarcaResetbot(marcaResetbot(T_MARCA)), true);
  assert.strictEqual(
    esFilaMarcaResetbot(
      sesionFlujo("x", T_MARCA, {
        status: "cancelled",
        flujo_id: FLUJO,
        current_node_id: "resetbot",
      })
    ),
    false
  );
  assert.strictEqual(
    esFilaMarcaResetbot(
      sesionFlujo("y", T_MARCA, {
        status: "cancelled",
        flujo_id: null,
        current_node_id: null,
      })
    ),
    false
  );
  assert.strictEqual(
    esFilaMarcaResetbot(
      sesionFlujo("z", T_MARCA, {
        status: "cancelled",
        flujo_id: null,
        current_node_id: "nodo_inicio",
        last_activity_at: T_ACTIVIDAD,
        updated_at: T_ACTIVIDAD,
      })
    ),
    false
  );

  const clave = { usuarioId: USUARIO, numero: NUMERO, conexionId: CONEXION };
  const vieja = sesionFlujo(SESION_VIEJA, T_VIEJA, { last_activity_at: T_ACTIVIDAD, updated_at: T_ACTIVIDAD });
  const anterior = evaluarEjecucionRemarketing(vieja, marcaResetbot(T_MARCA), clave);
  assert.strictEqual(anterior.vigente, false);
  assert.strictEqual(anterior.motivo, "ejecucion_anterior_a_resetbot");

  const igual = evaluarEjecucionRemarketing(
    sesionFlujo(SESION_VIEJA, T_MARCA, { last_activity_at: T_ACTIVIDAD }),
    marcaResetbot(T_MARCA),
    clave
  );
  assert.strictEqual(igual.vigente, false);

  const nueva = evaluarEjecucionRemarketing(sesionFlujo(SESION_NUEVA, T_NUEVA), marcaResetbot(T_MARCA), clave);
  assert.strictEqual(nueva.vigente, true);

  const ajena = evaluarEjecucionRemarketing(
    sesionFlujo(SESION_NUEVA, T_NUEVA, { usuario_id: OTRO_USUARIO }),
    null,
    clave
  );
  assert.strictEqual(ajena.vigente, false);
  ok("1. La marca es la fila resetbot y el corte es started_at");
}

async function testEjecucionAntiguaNoPrograma() {
  instalarMock();
  sembrarAjenos();
  sembrarSesionesEnganosas();
  let inserciones = 0;
  const { resultado, lecturas } = await programar(
    SESION_VIEJA,
    sesionFlujo(SESION_VIEJA, T_VIEJA, {
      last_activity_at: T_ACTIVIDAD,
      updated_at: T_ACTIVIDAD,
    }),
    async () => {
      inserciones += 1;
      return [];
    }
  );

  assert.strictEqual(resultado.omitido, true);
  assert.strictEqual(resultado.motivo, "ejecucion_anterior_a_resetbot");
  assert.strictEqual(resultado.programados, 0);
  assert.strictEqual(inserciones, 0);
  assert.deepStrictEqual(lecturas, [SESION_VIEJA]);
  assert.strictEqual(patches.length, 0);
  assert.ok(db.every((row) => row.estado === "pendiente"));
  ok("2. La ejecucion anterior a RESETBOT no programa Remarketing");
}

async function testEjecucionNuevaPrograma() {
  instalarMock();
  sembrarAjenos();
  sembrarSesionesEnganosas();
  let inserciones = 0;
  const { resultado, lecturas } = await programar(
    SESION_NUEVA,
    sesionFlujo(SESION_NUEVA, T_NUEVA),
    async (rows) => {
      inserciones += 1;
      const creados = rows.map((row, index) => ({
        ...row,
        id: "nueva-" + (index + 1),
        meta_message_id: null,
      }));
      db.push(...creados);
      return creados;
    }
  );

  assert.strictEqual(resultado.programados, 2);
  assert.strictEqual(resultado.omitido, undefined);
  assert.strictEqual(inserciones, 1);
  assert.deepStrictEqual(lecturas, [SESION_NUEVA, SESION_NUEVA]);
  assert.strictEqual(patches.length, 0);
  assert.strictEqual(db.filter((row) => String(row.id).startsWith("nueva-") && row.estado === "pendiente").length, 2);
  assert.strictEqual(db.find((row) => row.id === "viejo-mismo-lead").estado, "pendiente");
  assert.strictEqual(db.find((row) => row.id === "otro-cliente").estado, "pendiente");
  assert.strictEqual(db.find((row) => row.id === "otro-numero").estado, "pendiente");
  assert.strictEqual(db.find((row) => row.id === "otra-conexion").estado, "pendiente");
  assert.strictEqual(db.find((row) => row.id === "seguimiento-v2").estado, "pendiente");
  ok("3. Una ejecucion nueva, despues de RESETBOT, programa Remarketing");
}

async function testResetbotDuranteLaInsercionCancelaSoloLosIdsNuevos() {
  instalarMock();
  sembrarAjenos();
  sesiones = [];
  const { resultado, lecturas } = await programar(
    SESION_VIEJA,
    sesionFlujo(SESION_VIEJA, T_VIEJA, {
      last_activity_at: T_ACTIVIDAD,
      updated_at: T_ACTIVIDAD,
    }),
    async (rows) => {
      sesiones.push(marcaResetbot(T_MARCA));
      const creados = rows.map((row, index) => ({
        ...row,
        id: "nuevo-" + (index + 1),
        meta_message_id: null,
      }));
      db.push(...creados);
      return creados;
    }
  );

  assert.strictEqual(resultado.omitido, true);
  assert.strictEqual(resultado.motivo, "resetbot_durante_insercion");
  assert.strictEqual(resultado.programados, 0);
  assert.strictEqual(resultado.cancelados, 2);
  assert.deepStrictEqual(lecturas, [SESION_VIEJA, SESION_VIEJA]);
  assert.strictEqual(patches.length, 1);
  const url = patches[0].url;
  assert.ok(url.includes("id=in.("));
  assert.ok(url.includes("nuevo-1"));
  assert.ok(url.includes("nuevo-2"));
  assert.ok(!url.includes("viejo-mismo-lead"));
  assert.ok(!url.includes("otro-cliente"));
  assert.ok(!url.includes("otro-numero"));
  assert.ok(!url.includes("otra-conexion"));
  assert.ok(!url.includes("seguimiento-v2"));
  assert.ok(!url.includes(OTRO_USUARIO));
  assert.ok(!url.includes(OTRO_NUMERO));
  assert.ok(!url.includes(OTRA_CONEXION));
  assert.ok(url.includes("familia=eq." + FAMILIA_REMARKETING));
  assert.ok(url.includes("usuario_id=eq." + USUARIO));
  assert.ok(url.includes("cliente_numero=eq." + NUMERO));
  assert.ok(url.includes("conexion_whatsapp_id=eq." + CONEXION));
  assert.ok(url.includes("estado=in.(pendiente,procesando)"));
  assert.strictEqual(db.find((row) => row.id === "nuevo-1").estado, "cancelado");
  assert.strictEqual(db.find((row) => row.id === "nuevo-2").estado, "cancelado");
  assert.strictEqual(db.find((row) => row.id === "viejo-mismo-lead").estado, "pendiente");
  assert.strictEqual(db.find((row) => row.id === "otro-cliente").estado, "pendiente");
  assert.strictEqual(db.find((row) => row.id === "otro-numero").estado, "pendiente");
  assert.strictEqual(db.find((row) => row.id === "otra-conexion").estado, "pendiente");
  assert.strictEqual(db.find((row) => row.id === "seguimiento-v2").estado, "pendiente");
  assert.strictEqual(db.find((row) => row.id === "seguimiento-v2").familia, FAMILIA_SEGUIMIENTO_CRM_V2);
  ok("4. RESETBOT durante la insercion cancela solo los ids nuevos");
}

async function testConsultaDeLaMarcaUsaStartedAtYLaClave() {
  let url = "";
  axios.get = async (solicitada) => {
    url = String(solicitada);
    return { data: [] };
  };
  const fila = await obtenerUltimaMarcaResetbot({
    usuarioId: USUARIO,
    conexionWhatsappId: CONEXION,
    clienteNumero: NUMERO,
  });
  assert.strictEqual(fila, null);
  assert.ok(url.includes("/flow_sessions"));
  assert.ok(url.includes("usuario_id=eq." + encodeURIComponent(USUARIO)));
  assert.ok(url.includes("conexion_whatsapp_id=eq." + encodeURIComponent(CONEXION)));
  assert.ok(url.includes("cliente_numero=eq." + encodeURIComponent(NUMERO)));
  assert.ok(url.includes("status=eq.cancelled"));
  assert.ok(url.includes("flujo_id=is.null"));
  assert.ok(url.includes("current_node_id=eq.resetbot"));
  assert.ok(url.includes("order=started_at.desc"));
  assert.ok(!url.includes("order=last_activity_at"));
  assert.ok(!url.includes("order=updated_at"));
  ok("5. La lectura de la marca filtra la clave y ordena por started_at");
}

async function testResetEscribeLaMarcaEnSuFila() {
  const inicioMs = Date.parse("2026-12-07T18:00:00.000Z");
  const marcas = [];
  let creaciones = 0;
  const resultado = await asegurarReferenciaCanceladaResetbot({
    usuarioId: USUARIO,
    conexionWhatsappId: CONEXION,
    clienteNumero: NUMERO,
    inicioMs,
    cancelar: async () => [{ id: "activa", status: "cancelled" }],
    leer: async () => {
      throw new Error("no debe leer");
    },
    crear: async () => {
      creaciones += 1;
      return {};
    },
    marcar: async (args) => {
      marcas.push(args);
      return {
        id: "marca-1",
        status: "cancelled",
        current_node_id: "resetbot",
        flujo_id: null,
        started_at: args.ahora,
      };
    },
  });

  assert.strictEqual(creaciones, 0);
  assert.strictEqual(marcas.length, 1);
  assert.strictEqual(marcas[0].ahora, new Date(inicioMs - 1).toISOString());
  assert.strictEqual(marcas[0].usuarioId, USUARIO);
  assert.strictEqual(marcas[0].conexionWhatsappId, CONEXION);
  assert.strictEqual(marcas[0].clienteNumero, NUMERO);
  assert.strictEqual(resultado.resultado, "sesiones_canceladas");
  assert.strictEqual(resultado.sesion_creada, false);
  ok("6. RESETBOT escribe su marca sin crear la referencia de primer mensaje");
}

async function testFalloDeMarcaNoProgramaEjecucionAntigua() {
  const errores = [];
  const errorOriginal = console.error;
  console.error = (...args) => {
    errores.push(args);
  };
  let creaciones = 0;
  let resultado;
  try {
    resultado = await asegurarReferenciaCanceladaResetbot({
      usuarioId: USUARIO,
      conexionWhatsappId: CONEXION,
      clienteNumero: NUMERO,
      inicioMs: Date.parse(T_MARCA) + 1,
      cancelar: async () => [{ id: SESION_VIEJA, status: "cancelled" }],
      leer: async () => {
        throw new Error("no debe leer");
      },
      crear: async () => {
        creaciones += 1;
        return {};
      },
      marcar: async () => {
        throw new Error("insert flow_sessions fallo");
      },
    });
  } finally {
    console.error = errorOriginal;
  }

  assert.strictEqual(creaciones, 0);
  assert.strictEqual(resultado.resultado, "sesiones_canceladas");
  assert.strictEqual(resultado.sesion_creada, false);
  const registro = JSON.stringify(errores);
  assert.ok(registro.includes("[RESETBOT_MARCA_FALLO]"));
  assert.ok(registro.includes("insert flow_sessions fallo"));
  assert.ok(registro.includes(USUARIO));
  assert.ok(registro.includes(NUMERO));
  assert.ok(registro.includes(CONEXION));

  instalarMock();
  sembrarAjenos();
  sesiones = [];
  let insercionesViejas = 0;
  const viejo = await programar(
    SESION_VIEJA,
    sesionFlujo(SESION_VIEJA, T_VIEJA, {
      status: "cancelled",
      last_activity_at: T_ACTIVIDAD,
      updated_at: T_ACTIVIDAD,
    }),
    async () => {
      insercionesViejas += 1;
      return [];
    }
  );
  assert.strictEqual(insercionesViejas, 0);
  assert.strictEqual(viejo.resultado.omitido, true);
  assert.strictEqual(viejo.resultado.motivo, "ejecucion_sesion_cancelada");
  assert.strictEqual(viejo.resultado.programados, 0);
  assert.strictEqual(patches.length, 0);
  assert.ok(db.every((row) => row.estado === "pendiente"));

  let insercionesNuevas = 0;
  const nuevo = await programar(
    SESION_NUEVA,
    sesionFlujo(SESION_NUEVA, T_NUEVA, { status: "active" }),
    async (rows) => {
      insercionesNuevas += 1;
      const creados = rows.map((row, index) => ({
        ...row,
        id: "nueva-" + (index + 1),
        meta_message_id: null,
      }));
      db.push(...creados);
      return creados;
    }
  );
  assert.strictEqual(insercionesNuevas, 1);
  assert.strictEqual(nuevo.resultado.programados, 2);
  assert.strictEqual(nuevo.resultado.omitido, undefined);
  assert.strictEqual(db.find((row) => row.id === "viejo-mismo-lead").estado, "pendiente");
  assert.strictEqual(db.find((row) => row.id === "otro-cliente").estado, "pendiente");
  assert.strictEqual(db.find((row) => row.id === "otro-numero").estado, "pendiente");
  assert.strictEqual(db.find((row) => row.id === "otra-conexion").estado, "pendiente");
  assert.strictEqual(db.find((row) => row.id === "seguimiento-v2").estado, "pendiente");

  instalarMock();
  sembrarAjenos();
  sesiones = [];
  const sesionEnVuelo = sesionFlujo(SESION_VIEJA, T_VIEJA, { status: "active" });
  const carrera = await programar(SESION_VIEJA, sesionEnVuelo, async (rows) => {
    sesionEnVuelo.status = "cancelled";
    const creados = rows.map((row, index) => ({
      ...row,
      id: "nuevo-" + (index + 1),
      meta_message_id: null,
    }));
    db.push(...creados);
    return creados;
  });
  assert.strictEqual(carrera.resultado.motivo, "resetbot_durante_insercion");
  assert.strictEqual(carrera.resultado.programados, 0);
  assert.strictEqual(carrera.resultado.cancelados, 2);
  assert.strictEqual(db.find((row) => row.id === "nuevo-1").estado, "cancelado");
  assert.strictEqual(db.find((row) => row.id === "nuevo-2").estado, "cancelado");
  assert.strictEqual(db.find((row) => row.id === "viejo-mismo-lead").estado, "pendiente");
  assert.strictEqual(db.find((row) => row.id === "otro-cliente").estado, "pendiente");
  assert.strictEqual(db.find((row) => row.id === "otro-numero").estado, "pendiente");
  assert.strictEqual(db.find((row) => row.id === "otra-conexion").estado, "pendiente");
  assert.strictEqual(db.find((row) => row.id === "seguimiento-v2").estado, "pendiente");
  assert.strictEqual(patches.length, 1);
  assert.ok(patches[0].url.includes("nuevo-1"));
  assert.ok(patches[0].url.includes("nuevo-2"));
  assert.ok(!patches[0].url.includes("viejo-mismo-lead"));
  assert.ok(!patches[0].url.includes(OTRO_USUARIO));
  assert.ok(!patches[0].url.includes(OTRA_CONEXION));
  ok("8. Si falla la marca, la ejecucion cancelada no programa y un flujo nuevo si");
}

function testElFlujoConservaElIdDeLaSesion() {
  const src = fs.readFileSync(path.join(__dirname, "..", "services", "flowService.js"), "utf8");
  const llamada = src.indexOf("await programarRemarketingCrmEnFlujo({");
  const bloque = src.slice(llamada, llamada + 400);
  assert.ok(bloque.includes("flowSessionId"));
  assert.ok(src.includes("sesionDeEstaEjecucion.id"));
  const lector = src.indexOf("if (opts.lectorContinuarDesdeNodoId)");
  const ia = src.indexOf("if (opts.iaResume && opts.nodoResumeId)");
  const inicio = src.indexOf("const sesionDeEstaEjecucion = await registrarInicioSesionFlujo({");
  assert.ok(src.slice(lector, lector + 180).includes("capturarSesionActivaDeEstaLinea"));
  assert.ok(src.slice(ia, ia + 180).includes("capturarSesionActivaDeEstaLinea"));
  assert.ok(inicio > ia);
  ok("7. Cada ejecucion conserva el id de su flow_session hasta Remarketing");
}

async function main() {
  try {
    testMarcaNoSeConfundeConUnaCancelacionNormal();
    await testEjecucionAntiguaNoPrograma();
    await testEjecucionNuevaPrograma();
    await testResetbotDuranteLaInsercionCancelaSoloLosIdsNuevos();
    await testConsultaDeLaMarcaUsaStartedAtYLaClave();
    await testResetEscribeLaMarcaEnSuFila();
    await testFalloDeMarcaNoProgramaEjecucionAntigua();
    testElFlujoConservaElIdDeLaSesion();
    console.log(passed + " pruebas ok");
  } finally {
    restaurarAxios();
  }
}

main().catch((err) => {
  console.error(err);
  restaurarAxios();
  process.exit(1);
});
