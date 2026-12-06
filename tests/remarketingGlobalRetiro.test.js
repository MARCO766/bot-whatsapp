/**
 * Retiro del nodo remarketing_global.
 * El salto debe ocurrir antes del parser genérico y no debe quedar runtime exclusivo.
 * Ejecutar: node tests/remarketingGlobalRetiro.test.js
 */
const assert = require("assert");
const fs = require("fs");
const path = require("path");

const RAIZ = path.join(__dirname, "..");
const { detectarTipoNodo } = require("../services/seguimiento/detectarTipoNodo");
const { esNodoRemarketingCrm } = require("../services/remarketingCrm/remarketingCrmParser");

let passed = 0;
function ok(msg) {
  passed += 1;
  console.log("ok", msg);
}

function leer(rel) {
  return fs.readFileSync(path.join(RAIZ, rel), "utf8");
}

function nodoAntiguo() {
  return {
    id: "nodo_rm24",
    type: "remarketing_global",
    tipo: "remarketing_global",
    className: "node remarketing-global-node node-remarketing-global rm24-node",
    html:
      '<textarea class="remarketing-global-data">{"mensajeRemarketing":"OFERTA QUE NO DEBE ENVIARSE","rm24h_contenidos":[{"tipo":"texto","texto":"OFERTA QUE NO DEBE ENVIARSE"}]}</textarea>',
  };
}

function testDeteccionYCrmIntactos() {
  const nodo = nodoAntiguo();
  assert.strictEqual(detectarTipoNodo(nodo), "remarketing_global");
  assert.strictEqual(esNodoRemarketingCrm(nodo), false);
  const crm = {
    type: "remarketing_crm",
    className: "node remarketing-crm-node",
    html: '<textarea class="remarketing-crm-data">{}</textarea>',
  };
  assert.strictEqual(detectarTipoNodo(crm), "remarketing_crm");
  assert.strictEqual(esNodoRemarketingCrm(crm), true);
  ok("1. El nodo antiguo se reconoce y no se confunde con remarketing_crm");
}

function testSaltoAntesDelParser() {
  const flow = leer("services/flowService.js");
  assert.ok(!flow.includes('require("./remarketing24h/'));
  assert.ok(!flow.includes("iniciarRemarketing24h"));
  assert.ok(!flow.includes("procesarRespuestaRemarketing"));
  assert.ok(!flow.includes("obtenerContextoRemarketingPostEnvio"));

  const salto = flow.indexOf('if (tipoEjecucion === "remarketing_global")');
  const parser = flow.indexOf("const acciones = extraerAccionesLegacyHtml(html);");
  const envio = flow.indexOf("enviarTextoFlujoSeguro(numero, accion.valor");
  assert.ok(salto > 0 && parser > salto && envio > salto);

  const bloque = flow.slice(salto, flow.indexOf('if (tipoEjecucion === "conversion")'));
  assert.ok(bloque.includes("continuarASiguientes(nodoId, visitados, \"remarketing_global\")"));
  assert.ok(bloque.includes("return;"));
  assert.ok(!bloque.includes("enviarTexto"));
  assert.ok(!bloque.includes("enviarMedia"));
  assert.ok(!bloque.includes("OFERTA"));
  assert.ok(!bloque.includes("extraerAccionesLegacyHtml"));
  ok("2. El salto vuelve al siguiente nodo sin pasar la configuración al parser genérico");
}

function testRuntimeExclusivoAusente() {
  const ausentes = [
    "public/js/builder/remarketing-global.js",
    "services/rm24hMediaStorage.js",
    "jobs/remarketing24hWorker.js",
    "services/remarketing24h/remarketing24hService.js",
    "services/remarketing24h/executeRemarketing24h.js",
    "services/remarketing24h/rmMiniFlowRuntime.js",
  ];
  for (const rel of ausentes) {
    assert.ok(!fs.existsSync(path.join(RAIZ, rel)), rel);
  }

  const server = leer("server.js");
  assert.ok(!server.includes("startRemarketing24hWorker"));
  assert.ok(server.includes("startSeguimientoWorker"));
  assert.ok(server.includes("startSeguimientoV2Worker"));

  const cron = leer("routes/internalCronApi.js");
  assert.ok(!cron.includes('router.post("/rm24h"'));
  assert.ok(!cron.includes("procesarRemarketing24hWorker"));
  assert.ok(cron.includes('router.post("/limpieza-media"'));
  assert.ok(cron.includes('router.post("/seguimientos"'));

  const flows = leer("routes/flows.js");
  assert.ok(!flows.includes("/subir-rm24h-media"));
  assert.ok(!flows.includes("subirArchivoRm24hMedia"));
  assert.ok(flows.includes("/subir-archivo"));

  const admin = leer("views/adminView.js");
  assert.ok(!admin.includes("agregarNodoRemarketingGlobal"));
  assert.ok(!admin.includes("remarketing-global.js"));
  assert.ok(admin.includes("agregarNodoRemarketingCrm()"));
  assert.ok(admin.includes("Agente Rápido"));
  assert.ok(admin.includes("Agente OpenAI"));
  assert.ok(admin.includes("Seguimiento CRM V2"));

  const reglas = leer("services/limpiezaMedia/reglas.js");
  assert.ok(reglas.includes("rm24h-media"));
  ok("3. Paleta, worker, cron y subida exclusivos salieron; limpieza y workers compartidos siguen");
}

function testModulosProtegidosSiguen() {
  const presentes = [
    "public/js/builder/remarketing-crm.js",
    "services/remarketingCrm/remarketingCrmService.js",
    "services/seguimientoV2/seguimientoV2Service.js",
    "jobs/seguimientoV2Worker.js",
    "jobs/workerBackoff.js",
    "public/js/builder/openai-agent.js",
    "public/js/builder/ia.js",
    "services/archivoMensajes/index.js",
  ];
  for (const rel of presentes) {
    assert.ok(fs.existsSync(path.join(RAIZ, rel)), rel);
  }
  const parser = leer("services/remarketingCrm/remarketingCrmParser.js");
  assert.ok(parser.includes('tipo === "remarketing_global"'));
  assert.ok(parser.includes("remarketing-global-node"));
  ok("4. Remarketing CRM, Seguimiento V2, agentes y archivo de mensajes siguen en su sitio");
}

testDeteccionYCrmIntactos();
testSaltoAntesDelParser();
testRuntimeExclusivoAusente();
testModulosProtegidosSiguen();

require("../services/flowService");
require("../services/resetFlujoLeadService");
ok("5. flowService y resetbot cargan sin el motor retirado");

console.log(`\n${passed} tests OK`);
