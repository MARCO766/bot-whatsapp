/**
 * Retiro de Agente IA Pro.
 * No abre red ni escribe en Supabase.
 * Ejecutar: node tests/retiroAgenteIAPro.test.js
 */
delete process.env.SUPABASE_URL;
delete process.env.SUPABASE_SECRET_KEY;
delete process.env.SUPABASE_SERVICE_ROLE_KEY;
delete process.env.OPENAI_API_KEY;

const assert = require("assert");
const fs = require("fs");
const path = require("path");

const raiz = path.join(__dirname, "..");
const envios = [];
const waPath = require.resolve("../services/whatsappService");
require.cache[waPath] = {
  id: waPath,
  filename: waPath,
  loaded: true,
  exports: {
    enviarTextoWhatsApp: async (...args) => {
      envios.push({ tipo: "texto", args });
    },
    enviarMediaWhatsApp: async (...args) => {
      envios.push({ tipo: "media", args });
    },
    enviarBotonesWhatsApp: async (...args) => {
      envios.push({ tipo: "botones", args });
    },
  },
};

const { ejecutarFlujo } = require("../services/flowService");
const {
  detectarTipoNodo,
  esTipoIA,
  esTipoIAPro,
  esTipoOpenAIAgent,
} = require("../services/seguimiento/detectarTipoNodo");
const { esNodoIAReentrable, esEtiquetaRutaIA } = require("../services/iaLoopReentry");
const { flujoTieneNodoIA } = require("../services/onboardingService");
const { resetearFlujoLead, esComandoResetFlujo } = require("../services/resetFlujoLeadService");
const pythonAi = require("../services/pythonAiClient");
const aiService = require("../services/aiService");
const openaiAgentService = require("../services/openaiAgentService");
const lectorPagoService = require("../services/lectorPagoService");

function leer(rel) {
  return fs.readFileSync(path.join(raiz, rel), "utf8");
}

function ok(msg) {
  console.log("ok", msg);
}

function nodoViejoIAPro() {
  return {
    id: "nodo_iap",
    tipo: "ia_pro",
    type: "ia_pro",
    className: "node ia-pro-node",
    html:
      '<p>texto: ESTE_TEXTO_NO_DEBE_ENVIARSE</p>' +
      '<textarea class="ia-pro-data">{"nombreNodo":"Agente IA Pro"}</textarea>',
  };
}

(async function main() {
  assert.strictEqual(fs.existsSync(path.join(raiz, "public/js/builder/ia-pro.js")), false);
  assert.strictEqual(fs.existsSync(path.join(raiz, "public/css/ia-pro-node.css")), false);
  assert.strictEqual(fs.existsSync(path.join(raiz, "services/iaProService.js")), false);
  ok("archivos exclusivos eliminados");

  const admin = leer("views/adminView.js");
  assert.strictEqual(admin.includes("Agente IA Pro"), false);
  assert.strictEqual(admin.includes("agregarNodoIAPro"), false);
  assert.strictEqual(admin.includes("ia-pro-node.css"), false);
  assert.strictEqual(admin.includes("/js/builder/ia-pro.js"), false);
  assert.ok(admin.includes("Agente Rápido"));
  assert.ok(admin.includes("Agente OpenAI"));
  assert.ok(admin.includes("Lector Pago"));
  ok("la paleta ya no muestra Agente IA Pro");

  const builder = leer("public/js/builder.js");
  assert.strictEqual(builder.includes("MacBotIAPro"), false);
  assert.strictEqual(builder.includes('tipo === "ia_pro"'), false);
  assert.ok(builder.includes('!nodo.classList.contains("ia-pro-node")'));
  assert.ok(builder.includes('!className.includes("ia-pro-node")'));
  assert.ok(builder.includes('!item.html.includes("ia-pro-data")'));
  assert.strictEqual(leer("public/js/builder/minimap.js").includes("ia_pro:"), false);
  ok("el constructor conserva los filtros de nodos antiguos");

  const catalogo = leer("frontend/src/planes/planCatalog.js");
  const pricing = leer("routes/pricingPageLayout.js");
  for (const texto of [catalogo, pricing]) {
    assert.strictEqual(texto.includes("Agente IA Pro"), false);
    assert.ok(texto.includes("Agente Rápido"));
    assert.ok(texto.includes("IA avanzada"));
    assert.ok(texto.includes("OpenAI Node"));
  }
  ok("el texto comercial ya no lista Agente IA Pro");

  const viejo = nodoViejoIAPro();
  assert.strictEqual(detectarTipoNodo(viejo), "ia_pro");
  assert.strictEqual(esTipoIAPro(viejo), true);
  assert.strictEqual(esTipoIA(viejo), false);
  assert.strictEqual(esTipoOpenAIAgent(viejo), false);

  const rapido = {
    tipo: "ia",
    className: "node ia-node",
    html: '<textarea class="ia-data">{"version":3,"caminos":[]}</textarea>',
  };
  assert.strictEqual(detectarTipoNodo(rapido), "ia");
  assert.strictEqual(esTipoIA(rapido), true);
  assert.strictEqual(esNodoIAReentrable(rapido), true);

  const openai = {
    tipo: "openai_agent",
    className: "node openai-agent-node",
    html: '<textarea class="openai-agent-data">{}</textarea>',
  };
  assert.strictEqual(detectarTipoNodo(openai), "openai_agent");
  assert.strictEqual(esTipoOpenAIAgent(openai), true);
  assert.strictEqual(esNodoIAReentrable(openai), true);
  assert.strictEqual(esNodoIAReentrable(viejo), false);
  assert.strictEqual(esEtiquetaRutaIA("ia"), true);
  assert.strictEqual(esEtiquetaRutaIA("openai_agent"), true);
  assert.strictEqual(esEtiquetaRutaIA("ia_pro"), false);
  ok("Agent Rápido y Agente OpenAI siguen distinguiéndose de un nodo retirado");

  assert.strictEqual(flujoTieneNodoIA({ nodos: [{ tipo: "ia" }] }), true);
  assert.strictEqual(flujoTieneNodoIA({ nodos: [{ tipo: "openai_agent" }] }), true);
  assert.strictEqual(flujoTieneNodoIA({ nodos: [viejo] }), false);
  assert.strictEqual(flujoTieneNodoIA({ nodos: [{ tipo: "contenido" }] }), false);
  ok("el onboarding sigue reconociendo los otros nodos IA");

  assert.strictEqual(typeof aiService.ejecutarNodoIA, "function");
  assert.strictEqual(typeof aiService.esConfigRouterLocal, "function");
  assert.strictEqual(typeof openaiAgentService.ejecutarNodoOpenAIAgent, "function");
  assert.strictEqual(typeof openaiAgentService.limpiarLastReplies, "function");
  assert.strictEqual(typeof lectorPagoService.prepararLecturaLector, "function");
  assert.strictEqual(typeof pythonAi.detectarIntentPython, "function");
  assert.strictEqual(typeof pythonAi.usePythonAi, "function");
  assert.strictEqual(typeof pythonAi.buildRoutesFromConfig, "function");
  assert.strictEqual(typeof pythonAi.mapPythonToAnalisis, "function");
  assert.strictEqual(pythonAi.detectarIntentProPython, undefined);
  assert.strictEqual(pythonAi.mapPythonProToResult, undefined);
  assert.ok(pythonAi.resolveDetectIntentEndpoint().endsWith("/detect-intent"));
  assert.strictEqual(pythonAi.resolveDetectIntentEndpoint().includes("detect-intent-pro"), false);
  const rutas = pythonAi.buildRoutesFromConfig({
    caminos: [{ id: "precio", name: "precio", synonyms: ["costo"], priority: 20 }],
  });
  assert.strictEqual(rutas.length, 1);
  assert.strictEqual(rutas[0].id, "precio");
  ok("Python de Agent Rápido y los servicios vecinos siguen cargando");

  const python = leer("python-ai/main.py");
  assert.ok(python.includes('"/detect-intent"'));
  assert.ok(python.includes("def detectar_ruta_ganadora"));
  assert.ok(python.includes('"/health"'));
  assert.strictEqual(python.includes("detect-intent-pro"), false);
  assert.strictEqual(python.includes("def detect_intent_pro"), false);
  ok("el servicio Python conserva /detect-intent");

  const resetSrc = leer("services/resetFlujoLeadService.js");
  assert.strictEqual(resetSrc.includes("iaProService"), false);
  assert.strictEqual(resetSrc.includes("limpiarLastRepliesPro"), false);
  assert.ok(resetSrc.includes("limpiarLastRepliesOpenAI"));
  assert.strictEqual(esComandoResetFlujo("resetbot"), true);
  const resetVacio = await resetearFlujoLead("", null);
  assert.strictEqual(resetVacio.ok, false);
  assert.strictEqual(resetVacio.motivo, "sin_numero");
  ok("el reset de leads carga sin la memoria de IA Pro");

  const flujo = {
    nodos: [
      {
        id: "nodo_inicio",
        tipo: "inicio",
        className: "node node-start",
        html: "",
      },
      viejo,
    ],
    conexiones: [{ desde: "nodo_inicio", hasta: "nodo_iap" }],
  };
  await ejecutarFlujo("59170000000", flujo, null, "flujo-retiro-ia-pro");
  await ejecutarFlujo("59170000000", flujo, null, "flujo-retiro-ia-pro", {
    iaResume: true,
    nodoResumeId: "nodo_iap",
    mensajeResume: "precio",
  });
  assert.strictEqual(envios.length, 0);
  ok("un nodo antiguo ia_pro se detiene sin enviar WhatsApp");

  const flowSrc = leer("services/flowService.js");
  assert.strictEqual(flowSrc.includes("iaProService"), false);
  assert.strictEqual(flowSrc.includes("ejecutarNodoIAPro"), false);
  assert.ok(flowSrc.includes('tipoEjecucion === "ia_pro"'));
  assert.ok(flowSrc.includes("ejecución detenida"));
  ok("no quedan referencias ejecutables de iaProService");

  console.log("retiro Agente IA Pro: todas las comprobaciones pasaron");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
