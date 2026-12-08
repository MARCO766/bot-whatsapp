/**
 * Referencia cancelled de resetbot para Primer mensaje. No abre red.
 * Ejecutar: node tests/resetbotPrimerMensaje.test.js
 */
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const {
  decidirReferenciaCanceladaResetbot,
  asegurarReferenciaCanceladaResetbot,
  referenciaDejaPrimerMensajeListo,
} = require("../services/resetFlujoLeadService");
const {
  camposSesionCanceladaResetbot,
  camposMarcaResetbot,
  MARCA_NODO_RESETBOT,
  STATUS_CANCELLED,
} = require("../services/flowSessionService");
const { evaluarPrimerMensaje } = require("../services/firstMessageService");

const USUARIO = "11111111-1111-4111-8111-111111111111";
const CONEXION = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const NUMERO = "59170000000";
const FUTURO = new Date(Date.now() + 60 * 60 * 1000).toISOString();
const PASADO = new Date(Date.now() - 60 * 60 * 1000).toISOString();

let passed = 0;
function ok(nombre) {
  passed += 1;
  console.log("ok", nombre);
}

function clave() {
  return {
    usuarioId: USUARIO,
    conexionWhatsappId: CONEXION,
    clienteNumero: NUMERO,
  };
}

function sesion(status, expiresAt, startedAt) {
  return {
    status,
    expires_at: expiresAt === undefined ? null : expiresAt,
    started_at: startedAt,
  };
}

function filaCreada() {
  return { id: "sess-1", status: "cancelled" };
}

async function marcaTest() {
  return {
    id: "marca-resetbot",
    status: "cancelled",
    current_node_id: "resetbot",
    flujo_id: null,
  };
}

async function testCancelaFilasSinCrear() {
  let lecturas = 0;
  let creaciones = 0;
  const marcas = [];
  const inicioMs = Date.parse("2026-12-07T18:00:00.000Z");
  const resultado = await asegurarReferenciaCanceladaResetbot({
    ...clave(),
    inicioMs,
    cancelar: async () => [sesion("cancelled"), sesion("cancelled")],
    leer: async () => {
      lecturas += 1;
      return null;
    },
    crear: async () => {
      creaciones += 1;
      return {};
    },
    marcar: async (args) => {
      marcas.push(args);
      return marcaTest();
    },
  });

  assert.strictEqual(lecturas, 0);
  assert.strictEqual(creaciones, 0);
  assert.strictEqual(marcas.length, 1);
  assert.strictEqual(marcas[0].usuarioId, USUARIO);
  assert.strictEqual(marcas[0].conexionWhatsappId, CONEXION);
  assert.strictEqual(marcas[0].clienteNumero, NUMERO);
  assert.strictEqual(marcas[0].ahora, new Date(inicioMs - 1).toISOString());
  assert.strictEqual(resultado.sesiones_canceladas, 2);
  assert.strictEqual(resultado.sesion_creada, false);
  assert.strictEqual(resultado.resultado, "sesiones_canceladas");
  assert.strictEqual(resultado.usuario_id, USUARIO);
  assert.strictEqual(resultado.conexion_whatsapp_id, CONEXION);
  assert.strictEqual(resultado.cliente_numero, NUMERO);
  ok("cancelar active|finished no crea la referencia de primer mensaje y deja la marca resetbot");
}

async function testSinSesionCreaCancelledConLaMismaClave() {
  const creaciones = [];
  const resultado = await asegurarReferenciaCanceladaResetbot({
    ...clave(),
    marcar: marcaTest,
    cancelar: async (args) => {
      assert.deepStrictEqual(args, clave());
      return [];
    },
    leer: async (args) => {
      assert.deepStrictEqual(args, clave());
      return null;
    },
    crear: async (args) => {
      creaciones.push(args);
      return filaCreada();
    },
  });

  assert.strictEqual(creaciones.length, 1);
  assert.strictEqual(creaciones[0].usuarioId, USUARIO);
  assert.strictEqual(creaciones[0].conexionWhatsappId, CONEXION);
  assert.strictEqual(creaciones[0].clienteNumero, NUMERO);
  const inicio = Date.parse(creaciones[0].ahora);
  assert.ok(Number.isFinite(inicio));
  assert.ok(inicio < Date.now());
  assert.strictEqual(resultado.sesiones_canceladas, 0);
  assert.strictEqual(resultado.sesion_creada, true);
  assert.strictEqual(resultado.resultado, "sesion_cancelled_creada");
  assert.strictEqual(referenciaDejaPrimerMensajeListo(resultado.resultado), true);
  ok("sin filas y sin sesión crea cancelled con la misma clave");
}

async function testNoDuplicaSiLaRecienteYaPermitePrimerMensaje() {
  for (const existente of [
    sesion("cancelled", FUTURO),
    sesion("expired", PASADO),
    sesion("finished", PASADO),
    sesion("active", PASADO),
  ]) {
    let creaciones = 0;
    const resultado = await asegurarReferenciaCanceladaResetbot({
      ...clave(),
    marcar: marcaTest,
      cancelar: async () => [],
      leer: async () => existente,
      crear: async () => {
        creaciones += 1;
        return {};
      },
    });
    assert.strictEqual(creaciones, 0);
    assert.strictEqual(resultado.sesion_creada, false);
    assert.strictEqual(
      resultado.resultado,
      "sesion_existente_permite_primer_mensaje"
    );
  }
  ok("cancelled, expired o ventana vencida no se duplican");
}

async function testSesionBloqueanteAnteriorDejaReferenciaMasNueva() {
  const inicioMs = Date.parse("2026-11-27T18:00:00.000Z");
  const bloqueante = sesion("active", FUTURO, "2026-11-27T17:00:00.000Z");
  const decision = decidirReferenciaCanceladaResetbot({
    filasCanceladas: [],
    sesion: bloqueante,
    inicioMs,
  });
  assert.strictEqual(decision.crear, true);
  assert.strictEqual(decision.resultado, "sesion_bloqueante_crear_cancelled");

  const creaciones = [];
  const resultado = await asegurarReferenciaCanceladaResetbot({
    ...clave(),
    marcar: marcaTest,
    inicioMs,
    cancelar: async () => [],
    leer: async () => bloqueante,
    crear: async (args) => {
      creaciones.push(args);
      return filaCreada();
    },
  });

  assert.strictEqual(creaciones.length, 1);
  assert.ok(Date.parse(creaciones[0].ahora) > Date.parse(bloqueante.started_at));
  assert.strictEqual(resultado.sesion_creada, true);
  assert.strictEqual(resultado.resultado, "sesion_cancelled_creada");
  ok("una sesión anterior que sigue bloqueando recibe una cancelled más nueva");
}

async function testNoTapaSesionNacidaDuranteElReset() {
  const inicioMs = Date.parse("2026-11-27T18:00:00.000Z");
  const reciente = sesion("active", FUTURO, "2026-11-27T18:00:01.000Z");
  let creaciones = 0;
  const resultado = await asegurarReferenciaCanceladaResetbot({
    ...clave(),
    marcar: marcaTest,
    inicioMs,
    cancelar: async () => [],
    leer: async () => reciente,
    crear: async () => {
      creaciones += 1;
      return filaCreada();
    },
  });
  assert.strictEqual(creaciones, 0);
  assert.strictEqual(resultado.sesion_creada, false);
  assert.strictEqual(resultado.resultado, "sesion_nueva_durante_reset");
  assert.strictEqual(referenciaDejaPrimerMensajeListo(resultado.resultado), false);
  ok("una sesión nacida durante el reset no se tapa con cancelled");
}

async function testSegundaLecturaEvitaDuplicar() {
  const lecturas = [];
  let creaciones = 0;
  const resultado = await asegurarReferenciaCanceladaResetbot({
    ...clave(),
    marcar: marcaTest,
    cancelar: async () => [],
    leer: async () => {
      lecturas.push(1);
      return lecturas.length === 1 ? null : sesion("cancelled", null, "2020-01-01T00:00:00.000Z");
    },
    crear: async () => {
      creaciones += 1;
      return filaCreada();
    },
  });
  assert.strictEqual(lecturas.length, 2);
  assert.strictEqual(creaciones, 0);
  assert.strictEqual(resultado.resultado, "sesion_existente_permite_primer_mensaje");
  ok("la segunda lectura no crea si otro reset ya dejó cancelled");
}

async function testErroresNoCrean() {
  let creaciones = 0;
  const crear = async () => {
    creaciones += 1;
    return {};
  };

  const cancelacion = await asegurarReferenciaCanceladaResetbot({
    ...clave(),
    marcar: marcaTest,
    cancelar: async () => {
      throw new Error("patch fallo");
    },
    leer: async () => null,
    crear,
  });
  assert.strictEqual(cancelacion.resultado, "error_cancelacion");
  assert.strictEqual(cancelacion.sesion_creada, false);

  const forma = await asegurarReferenciaCanceladaResetbot({
    ...clave(),
    marcar: marcaTest,
    cancelar: async () => null,
    leer: async () => null,
    crear,
  });
  assert.strictEqual(forma.resultado, "error_cancelacion");

  const lectura = await asegurarReferenciaCanceladaResetbot({
    ...clave(),
    marcar: marcaTest,
    cancelar: async () => [],
    leer: async () => {
      throw new Error("lectura fallo");
    },
    crear,
  });
  assert.strictEqual(lectura.resultado, "error_lectura");

  const alta = await asegurarReferenciaCanceladaResetbot({
    ...clave(),
    marcar: marcaTest,
    cancelar: async () => [],
    leer: async () => null,
    crear: async () => {
      creaciones += 1;
      throw new Error("insert fallo");
    },
  });
  assert.strictEqual(alta.resultado, "error_crear_cancelled");
  assert.strictEqual(alta.sesion_creada, false);

  const vacia = await asegurarReferenciaCanceladaResetbot({
    ...clave(),
    marcar: marcaTest,
    cancelar: async () => [],
    leer: async () => null,
    crear: async () => {
      creaciones += 1;
      return {};
    },
  });
  assert.strictEqual(vacia.resultado, "error_crear_cancelled");
  assert.strictEqual(vacia.sesion_creada, false);
  assert.strictEqual(referenciaDejaPrimerMensajeListo(vacia.resultado), false);
  assert.strictEqual(creaciones, 2);
  ok("un error de cancelación, lectura o alta no finge una sesión creada");
}

function testCamposObligatoriosYPrimerMensaje() {
  const ahora = "2026-11-27T18:00:00.000Z";
  const campos = camposSesionCanceladaResetbot({
    ...clave(),
    ahora,
  });

  assert.strictEqual(campos.usuarioId, USUARIO);
  assert.strictEqual(campos.conexionWhatsappId, CONEXION);
  assert.strictEqual(campos.clienteNumero, NUMERO);
  assert.strictEqual(campos.status, STATUS_CANCELLED);
  assert.strictEqual(campos.status, "cancelled");
  assert.ok(String(campos.status).trim().length > 0);
  assert.strictEqual(campos.startedAt, ahora);
  assert.strictEqual(campos.lastActivityAt, ahora);
  assert.strictEqual(campos.flujoId, null);
  assert.strictEqual(campos.currentNodeId, null);
  assert.strictEqual(campos.expiresAt, null);
  assert.strictEqual(campos.finishedAt, null);

  const decision = evaluarPrimerMensaje({
    sesion: { status: campos.status, expires_at: campos.expiresAt },
    existeHistorialEntrante: true,
  });
  assert.strictEqual(decision.esPrimerMensaje, true);
  assert.strictEqual(decision.motivo, "sesion_cancelled");

  const marca = camposMarcaResetbot({
    ...clave(),
    ahora,
  });
  assert.strictEqual(marca.status, "cancelled");
  assert.strictEqual(marca.flujoId, null);
  assert.strictEqual(marca.currentNodeId, MARCA_NODO_RESETBOT);
  assert.strictEqual(marca.currentNodeId, "resetbot");
  assert.strictEqual(marca.startedAt, ahora);
  assert.strictEqual(campos.currentNodeId, null);
  const decisionMarca = evaluarPrimerMensaje({
    sesion: { status: marca.status, expires_at: marca.expiresAt },
    existeHistorialEntrante: true,
  });
  assert.strictEqual(decisionMarca.esPrimerMensaje, true);
  ok("la fila cancelled cumple el esquema y permite Primer mensaje con historial");
}

function testContratoDeCodigo() {
  const raiz = path.join(__dirname, "..");
  const reset = fs.readFileSync(
    path.join(raiz, "services", "resetFlujoLeadService.js"),
    "utf8"
  );
  const sesiones = fs.readFileSync(
    path.join(raiz, "services", "flowSessionService.js"),
    "utf8"
  );
  const activadores = fs.readFileSync(
    path.join(raiz, "services", "activadorUtils.js"),
    "utf8"
  );

  assert.ok(!reset.includes("/mensajes"));
  assert.ok(reset.includes("asegurarReferenciaCanceladaResetbot"));
  const asegurar = reset.slice(
    reset.indexOf("async function asegurarReferenciaCanceladaResetbot"),
    reset.indexOf("async function finalizarFlujoLeadTrasRemarketing")
  );
  const posCancelar = asegurar.indexOf("await cancelar(");
  const posMarca = asegurar.indexOf("await escribirMarcaResetbot(");
  const posLeer = asegurar.indexOf("await leer(");
  const posDecidir = asegurar.indexOf("decidirReferenciaCanceladaResetbot(");
  const posCrear = asegurar.indexOf("await crear(");
  assert.ok(posCancelar > 0 && posCancelar < posMarca && posMarca < posLeer);
  assert.ok(posLeer < posDecidir && posDecidir < posCrear);
  assert.ok(reset.includes("inicioMs - 1"));
  assert.ok(!reset.includes("order=last_activity_at"));
  assert.ok(!reset.includes("order=updated_at"));

  const alta = sesiones.slice(
    sesiones.indexOf("async function crearSesionCanceladaResetbot"),
    sesiones.indexOf("async function expirarSesion")
  );
  assert.ok(alta.includes("crearFlowSession("));
  assert.ok(alta.includes("camposSesionCanceladaResetbot("));
  assert.ok(alta.includes("ahora"));
  assert.ok(!alta.includes("crearSesion("));
  assert.ok(!activadores.includes("resetbot"));

  const webhook = fs.readFileSync(path.join(raiz, "routes", "webhook.js"), "utf8");
  const resetEnWebhook = webhook.indexOf("esComandoResetFlujo(textoParaActivador)");
  const returnReset = webhook.indexOf("return responderSoltar(sueltaReset, 200)");
  const ejecutar = webhook.indexOf("procesarMensajeEntrante(");
  const calcular = webhook.indexOf("calcularEsPrimerMensaje(");
  const guardar = webhook.indexOf("reclamarMensajeEntrantePorWamid(");
  assert.ok(calcular > 0 && calcular < guardar);
  assert.ok(resetEnWebhook > guardar);
  assert.ok(returnReset > resetEnWebhook && returnReset < ejecutar);
  ok("el alta no abre un flujo real ni toca mensajes o matchActivador");
}

async function main() {
  await testCancelaFilasSinCrear();
  await testSinSesionCreaCancelledConLaMismaClave();
  await testNoDuplicaSiLaRecienteYaPermitePrimerMensaje();
  await testSesionBloqueanteAnteriorDejaReferenciaMasNueva();
  await testNoTapaSesionNacidaDuranteElReset();
  await testSegundaLecturaEvitaDuplicar();
  await testErroresNoCrean();
  testCamposObligatoriosYPrimerMensaje();
  testContratoDeCodigo();
  console.log(passed + " pruebas ok");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
