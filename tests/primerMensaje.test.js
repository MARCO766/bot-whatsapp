/**
 * Contrato de Primer mensaje. No abre red.
 * Ejecutar: node tests/primerMensaje.test.js
 */
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const {
  evaluarPrimerMensaje,
  urlHistorialPrimerMensaje,
} = require("../services/firstMessageService");
const { matchActivador, TIPOS } = require("../services/activadorUtils");

const FUTURO = new Date(Date.now() + 60 * 60 * 1000).toISOString();
const PASADO = new Date(Date.now() - 60 * 60 * 1000).toISOString();
const CONN_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CONN_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const USUARIO = "11111111-1111-4111-8111-111111111111";
const NUMERO = "59170000000";

let passed = 0;
function ok(nombre) {
  passed += 1;
  console.log("ok", nombre);
}

function sesion(status, expiresAt) {
  return { status, expires_at: expiresAt === undefined ? null : expiresAt };
}

function activador(tipo, frase) {
  return { tipo_activador: tipo, frase: frase || "*", coincidencia: "contiene" };
}

function testContactoNuevo() {
  const decision = evaluarPrimerMensaje({
    sesion: null,
    existeHistorialEntrante: false,
  });
  assert.strictEqual(decision.esPrimerMensaje, true);
  assert.strictEqual(decision.motivo, "historial_vacio");
  const match = matchActivador("hola", activador(TIPOS.PRIMER_MENSAJE), {
    esPrimerMensaje: true,
  });
  assert.strictEqual(match.matched, true);
  assert.strictEqual(match.detalle, "primer_mensaje");
  ok("contacto sin historial ni sesión activa Primer mensaje");
}

function testHistorialPrevio() {
  const decision = evaluarPrimerMensaje({
    sesion: null,
    existeHistorialEntrante: true,
  });
  assert.strictEqual(decision.esPrimerMensaje, false);
  assert.strictEqual(decision.motivo, "historial_existente");
  const match = matchActivador("hola", activador(TIPOS.PRIMER_MENSAJE), {
    esPrimerMensaje: false,
  });
  assert.strictEqual(match.matched, false);
  ok("historial entrante previo no es Primer mensaje");
}

function testSesiones() {
  const active = evaluarPrimerMensaje({
    sesion: sesion("active", FUTURO),
    existeHistorialEntrante: false,
  });
  assert.strictEqual(active.esPrimerMensaje, false);
  assert.strictEqual(active.motivo, "sesion_active");

  const activeSinVencimiento = evaluarPrimerMensaje({
    sesion: sesion("active", null),
    existeHistorialEntrante: false,
  });
  assert.strictEqual(activeSinVencimiento.esPrimerMensaje, false);

  const finished = evaluarPrimerMensaje({
    sesion: sesion("finished", FUTURO),
    existeHistorialEntrante: true,
  });
  assert.strictEqual(finished.esPrimerMensaje, false);
  assert.strictEqual(finished.motivo, "sesion_finished");

  const finishedVencida = evaluarPrimerMensaje({
    sesion: sesion("finished", PASADO),
    existeHistorialEntrante: true,
  });
  assert.strictEqual(finishedVencida.esPrimerMensaje, true);
  assert.strictEqual(finishedVencida.motivo, "sesion_expires_at_vencido");

  const cancelled = evaluarPrimerMensaje({
    sesion: sesion("cancelled", FUTURO),
    existeHistorialEntrante: true,
  });
  assert.strictEqual(cancelled.esPrimerMensaje, true);
  assert.strictEqual(cancelled.motivo, "sesion_cancelled");

  const expired = evaluarPrimerMensaje({
    sesion: sesion("expired", PASADO),
    existeHistorialEntrante: true,
  });
  assert.strictEqual(expired.esPrimerMensaje, true);
  assert.strictEqual(expired.motivo, "sesion_expired");

  ok("active y finished vigente bloquean; cancelled, expired y ventana vencida permiten reingreso");
}

function testAislamientoDeLinea() {
  const urlA = urlHistorialPrimerMensaje(USUARIO, NUMERO, CONN_A);
  const urlB = urlHistorialPrimerMensaje(USUARIO, NUMERO, CONN_B);
  assert.notStrictEqual(urlA, urlB);
  assert.ok(urlA.includes(`conexion_whatsapp_id=eq.${CONN_A}`));
  assert.ok(urlB.includes(`conexion_whatsapp_id=eq.${CONN_B}`));
  assert.ok(!urlA.includes(CONN_B));
  assert.ok(!urlB.includes(CONN_A));
  assert.ok(urlA.includes(`cliente_numero=eq.${NUMERO}`));
  assert.ok(urlA.includes("direccion=eq.entrante"));
  assert.ok(!urlA.includes("direccion=eq.saliente"));
  ok("el historial de Primer mensaje filtra la línea y solo entrantes");
}

function testOtrosActivadores() {
  const palabra = activador(TIPOS.PALABRA_UNICA, "hola");
  assert.strictEqual(
    matchActivador("hola", palabra, { esPrimerMensaje: false }).matched,
    true
  );
  assert.strictEqual(
    matchActivador("hola flujo", palabra, { esPrimerMensaje: false }).matched,
    true
  );
  assert.strictEqual(
    matchActivador("adios", palabra, { esPrimerMensaje: true }).matched,
    false
  );

  const cualquier = activador(TIPOS.CUALQUIER);
  assert.strictEqual(
    matchActivador("hola", cualquier, { esPrimerMensaje: false }).matched,
    true
  );

  const multiples = activador(TIPOS.MULTIPLES, "precio,info");
  multiples.palabras_clave_array = ["precio", "info"];
  assert.strictEqual(
    matchActivador("quiero info", multiples, { esPrimerMensaje: false }).matched,
    true
  );
  assert.strictEqual(
    matchActivador("hola", multiples, { esPrimerMensaje: true }).matched,
    false
  );

  const primerConHistorial = matchActivador("hola", activador(TIPOS.PRIMER_MENSAJE), {
    esPrimerMensaje: false,
  });
  assert.strictEqual(primerConHistorial.matched, false);
  ok("Palabra única, Cualquier mensaje y Varias palabras no dependen de Primer mensaje");
}

function testOrdenYUnSoloDisparo() {
  const raiz = path.join(__dirname, "..");
  const webhook = fs.readFileSync(path.join(raiz, "routes", "webhook.js"), "utf8");
  const flow = fs.readFileSync(path.join(raiz, "services", "flowService.js"), "utf8");
  const check = webhook.indexOf("calcularEsPrimerMensaje(");
  const guardar = webhook.indexOf("reclamarMensajeEntrantePorWamid(");
  const duplicado = webhook.indexOf("wamid duplicado");
  const ejecutar = webhook.indexOf("procesarMensajeEntrante(");
  assert.ok(check > 0 && guardar > check, "el cálculo ocurre antes de guardar el entrante");
  assert.ok(duplicado > guardar && duplicado < ejecutar, "un wamid repetido no vuelve a ejecutar el flujo");

  const dedupe = flow.indexOf("mensajeEntranteYaProcesado(messageId)");
  const buscar = flow.indexOf("🔎 BUSCANDO ACTIVADOR:");
  assert.ok(dedupe > 0 && dedupe < buscar, "el mismo messageId no busca activador dos veces");

  const primero = matchActivador("hola", activador(TIPOS.PRIMER_MENSAJE), {
    esPrimerMensaje: true,
  });
  const segundo = matchActivador("hola", activador(TIPOS.PRIMER_MENSAJE), {
    esPrimerMensaje: true,
  });
  assert.strictEqual(primero.matched, true);
  assert.strictEqual(segundo.matched, true);
  ok("un entrante se evalúa una vez; Primer mensaje no se autoejecuta al guardarse");
}

function main() {
  testContactoNuevo();
  testHistorialPrevio();
  testSesiones();
  testAislamientoDeLinea();
  testOtrosActivadores();
  testOrdenYUnSoloDisparo();
  console.log(passed + " pruebas ok");
}

main();
