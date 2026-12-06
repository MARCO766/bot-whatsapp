/**
 * Límite de 5.000 caracteres del prompt OpenAI.
 * No abre red ni escribe en Supabase.
 * Ejecutar: node tests/openaiPromptLimit.test.js
 */
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const {
  LIMITE_PROMPT_OPENAI,
  validarLimitePromptOpenAI,
  mensajeLimitePromptOpenAI,
  estadoHttpLimitePrompt,
} = require("../services/openaiPromptLimit");
const {
  inspeccionarPromptOpenAI,
  parseOpenAIAgentFromNodo,
} = require("../services/openaiAgentService");
const {
  esPlanAgency,
  canonizarPlan,
  leerPlanUsuarioConfiable,
} = require("../services/planesService");

const RAIZ = path.join(__dirname, "..");
let passed = 0;

function ok(nombre) {
  passed += 1;
  console.log("ok", nombre);
}

function leer(rel) {
  return fs.readFileSync(path.join(RAIZ, rel), "utf8");
}

function repetir(n) {
  return "a".repeat(n);
}

function nodoOpenAI(id, prompt, extra) {
  const cfg = Object.assign({ version: 1, openaiPrompt: prompt }, extra || {});
  const json = JSON.stringify(cfg);
  return {
    id,
    tipo: "openai_agent",
    className: "node openai-agent-node",
    html:
      '<textarea class="openai-agent-data" style="display:none;">' +
      json +
      "</textarea>",
  };
}

function validar(esAgency, modo, entrantes, dataGuardada) {
  return validarLimitePromptOpenAI({
    esAgency,
    modo,
    nodosEntrantes: entrantes,
    dataGuardada,
  });
}

async function planDe(valor) {
  return leerPlanUsuarioConfiable("usuario-test", {
    fetchPlanRow: async () => ({ plan: valor, estado_plan: "activo" }),
  });
}

function testPlanes() {
  assert.strictEqual(canonizarPlan("free"), "free");
  assert.strictEqual(canonizarPlan("starter"), "macbot");
  assert.strictEqual(canonizarPlan("pro"), "macbot");
  assert.strictEqual(canonizarPlan("macbot"), "macbot");
  assert.strictEqual(canonizarPlan("agency"), "agency");
  assert.strictEqual(esPlanAgency("free"), false);
  assert.strictEqual(esPlanAgency("starter"), false);
  assert.strictEqual(esPlanAgency("pro"), false);
  assert.strictEqual(esPlanAgency("macbot"), false);
  assert.strictEqual(esPlanAgency("agency"), true);
  assert.strictEqual(LIMITE_PROMPT_OPENAI, 5000);
  ok("planes FREE, STARTER, PRO y MACBOT quedan limitados; AGENCY no");
}

async function testLecturaDePlan() {
  const free = await planDe("free");
  const starter = await planDe("starter");
  const pro = await planDe("pro");
  const macbot = await planDe("macbot");
  const agency = await planDe("agency");
  assert.strictEqual(free.ok && free.esAgency, false);
  assert.strictEqual(starter.ok && starter.plan.plan, "macbot");
  assert.strictEqual(starter.esAgency, false);
  assert.strictEqual(pro.ok && pro.plan.plan, "macbot");
  assert.strictEqual(pro.esAgency, false);
  assert.strictEqual(macbot.esAgency, false);
  assert.strictEqual(agency.ok && agency.esAgency, true);

  const caido = await leerPlanUsuarioConfiable("usuario-test", {
    fetchPlanRow: async () => {
      throw new Error("supabase caido");
    },
  });
  const ausente = await leerPlanUsuarioConfiable("usuario-test", {
    fetchPlanRow: async () => null,
  });
  assert.strictEqual(caido.ok, false);
  assert.strictEqual(ausente.ok, false);
  assert.strictEqual(estadoHttpLimitePrompt({ code: "PLAN_NO_VERIFICADO" }), 503);
  ok("si el plan no se puede leer, no se trata como free ni como agency");
}

function testTopeNuevo() {
  assert.strictEqual(validar(false, "creacion", [nodoOpenAI("nodo_1", repetir(5000))]).ok, true);
  const largo = validar(false, "creacion", [nodoOpenAI("nodo_1", repetir(5001))]);
  assert.strictEqual(largo.ok, false);
  assert.strictEqual(largo.code, "PROMPT_LIMITE");
  assert.strictEqual(validar(true, "creacion", [nodoOpenAI("nodo_1", repetir(9000))]).ok, true);
  ok("nodo nuevo: 5000 para FREE/MACBOT y sin tope para AGENCY");
}

function testPromptAntiguo() {
  const original = nodoOpenAI("nodo_4", repetir(8000));
  const htmlOriginal = original.html;
  const data = { nodos: [original, { id: "nodo_2", tipo: "contenido", html: "<p>hola</p>" }] };

  const igual = nodoOpenAI("nodo_4", repetir(8000));
  igual.html = igual.html.replace("Agente OpenAI", "Agente OpenAI");
  const mismo = validar(false, "actualizacion", [igual, { id: "nodo_9", tipo: "espera", html: "" }], data);
  assert.strictEqual(mismo.ok, true);
  assert.strictEqual(original.html, htmlOriginal);

  const otroTextoMismaLargo = validar(
    false,
    "actualizacion",
    [nodoOpenAI("nodo_4", repetir(7999) + "b"), { id: "nodo_2", tipo: "contenido", html: "<p>editado</p>" }],
    data
  );
  assert.strictEqual(otroTextoMismaLargo.ok, true);

  const reducido = validar(false, "actualizacion", [nodoOpenAI("nodo_4", repetir(100))], data);
  assert.strictEqual(reducido.ok, true);

  const aumento = validar(false, "actualizacion", [nodoOpenAI("nodo_4", repetir(8001))], data);
  assert.strictEqual(aumento.code, "PROMPT_AUMENTO");
  assert.strictEqual(estadoHttpLimitePrompt(aumento), 400);
  assert.ok(mensajeLimitePromptOpenAI(aumento, "guardado").includes("nodo_4"));
  assert.strictEqual(original.html, htmlOriginal);

  const dentro = validar(false, "actualizacion", [nodoOpenAI("nodo_3", repetir(5000))], {
    nodos: [nodoOpenAI("nodo_3", repetir(100))],
  });
  assert.strictEqual(dentro.ok, true);

  const sale = validar(false, "actualizacion", [nodoOpenAI("nodo_3", repetir(5001))], {
    nodos: [nodoOpenAI("nodo_3", repetir(100))],
  });
  assert.strictEqual(sale.code, "PROMPT_LIMITE");
  ok("prompt antiguo largo sigue igual o se reduce; no puede crecer");
}

function testPostDirecto() {
  const guardado = {
    nodos: [nodoOpenAI("nodo_7", repetir(6200))],
  };
  const bodyLargo = {
    nodos: [nodoOpenAI("nodo_7", repetir(6200)), nodoOpenAI("nodo_8", "nuevo")],
  };
  assert.strictEqual(validar(false, "actualizacion", bodyLargo.nodos, guardado).ok, true);

  const falsificado = nodoOpenAI("nodo_7", repetir(7000));
  falsificado.promptAnterior = repetir(7000);
  falsificado.plan = "agency";
  const rechazo = validar(false, "actualizacion", [falsificado], guardado);
  assert.strictEqual(rechazo.code, "PROMPT_AUMENTO");

  const idNuevo = validar(false, "actualizacion", [nodoOpenAI("nodo_99", repetir(6200))], guardado);
  assert.strictEqual(idNuevo.code, "PROMPT_LIMITE");
  ok("POST directo no hereda el tope por un campo enviado desde el navegador");
}

function testImportacion() {
  const archivo = [nodoOpenAI("nodo_1", repetir(5001))];
  const free = validar(false, "importacion", archivo, {
    nodos: [nodoOpenAI("nodo_1", repetir(9000))],
  });
  assert.strictEqual(free.code, "PROMPT_LIMITE");
  assert.ok(mensajeLimitePromptOpenAI(free, "importacion").includes("importación"));
  assert.strictEqual(archivo[0].html.includes(repetir(5001)), true);

  assert.strictEqual(validar(false, "importacion", [nodoOpenAI("nodo_1", repetir(5000))]).ok, true);
  assert.strictEqual(validar(true, "importacion", [nodoOpenAI("nodo_1", repetir(12000))]).ok, true);
  assert.strictEqual(
    validar(false, "importacion", [{ id: "nodo_2", tipo: "contenido", html: repetir(9000) }]).ok,
    true
  );
  ok("importar JSON nuevo por encima de 5000 se rechaza en FREE/MACBOT y se permite en AGENCY");
}

function testNoConfiable() {
  const roto = {
    id: "nodo_1",
    tipo: "openai_agent",
    html: '<textarea class="openai-agent-data">{</textarea>',
  };
  const ilegible = validar(false, "actualizacion", [nodoOpenAI("nodo_1", "hola")], {
    nodos: [roto],
  });
  assert.strictEqual(ilegible.code, "ORIGINAL_NO_CONFIABLE");

  const entranteRoto = validar(false, "actualizacion", [roto], {
    nodos: [nodoOpenAI("nodo_1", "hola")],
  });
  assert.strictEqual(entranteRoto.code, "PROMPT_NO_CONFIABLE");

  const duplicado = validar(
    false,
    "actualizacion",
    [nodoOpenAI("nodo_1", "a"), nodoOpenAI("nodo_1", "b")],
    { nodos: [nodoOpenAI("nodo_1", "a")] }
  );
  assert.strictEqual(duplicado.code, "NODO_ID_AMBIGUO");

  const sinLista = validar(false, "actualizacion", null, { nodos: [] });
  assert.strictEqual(sinLista.code, "NODOS_INVALIDOS");
  ok("sin prompt original confiable no hay excepción ni escritura implícita");
}

function testResolucionYEntidades() {
  const conComillas = 'dice "hola" & listo';
  const json = JSON.stringify({ openaiPrompt: conComillas }).replace(/"/g, "&quot;");
  const nodo = {
    id: "nodo_1",
    tipo: "openai_agent",
    html: '<textarea class="openai-agent-data">' + json + "</textarea>",
  };
  const leido = inspeccionarPromptOpenAI(nodo);
  assert.strictEqual(leido.ok, true);
  assert.strictEqual(leido.prompt, conComillas);
  assert.strictEqual(leido.longitud, parseOpenAIAgentFromNodo(nodo).openaiPrompt.length);

  const soloProducto = nodoOpenAI("nodo_5", "", {
    productData: { name: repetir(6000) },
  });
  const efectivo = inspeccionarPromptOpenAI(soloProducto);
  assert.ok(efectivo.longitud > 5000);
  assert.strictEqual(validar(false, "creacion", [soloProducto]).code, "PROMPT_LIMITE");

  const cortoConProducto = nodoOpenAI("nodo_5", "precio 10", {
    productData: { name: repetir(6000) },
  });
  assert.strictEqual(validar(false, "creacion", [cortoConProducto]).ok, true);
  ok("el límite usa el mismo prompt resuelto que la ejecución");
}

function testIntegridadAgency() {
  const roto = {
    id: "nodo_1",
    tipo: "openai_agent",
    html: '<textarea class="openai-agent-data">{</textarea>',
  };
  assert.strictEqual(validar(true, "creacion", [roto]).code, "PROMPT_NO_CONFIABLE");
  assert.strictEqual(validar(true, "importacion", [roto]).code, "PROMPT_NO_CONFIABLE");
  assert.strictEqual(
    validar(true, "creacion", [nodoOpenAI("nodo_1", "a"), nodoOpenAI("nodo_1", "b")]).code,
    "NODO_ID_AMBIGUO"
  );
  assert.strictEqual(
    validar(true, "actualizacion", [nodoOpenAI("nodo_1", repetir(9000))], { nodos: [roto] }).code,
    "ORIGINAL_NO_CONFIABLE"
  );
  const legado = nodoOpenAI("nodo_1", repetir(9000) + " \n", { notaLegacy: "x" });
  const html = legado.html;
  const aceptado = validar(
    true,
    "actualizacion",
    [legado, { id: "nodo_2", tipo: "contenido", html: "<p>editado</p>" }],
    { nodos: [legado] }
  );
  assert.strictEqual(aceptado.ok, true);
  assert.strictEqual(aceptado.exento, true);
  assert.strictEqual(legado.html, html);
  assert.strictEqual(validar(false, "creacion", [nodoOpenAI("nodo_1", repetir(5001))]).code, "PROMPT_LIMITE");
  ok("AGENCY supera 5000 y rechaza JSON ilegible e ids duplicados");
}

function elemento(tag) {
  const el = {
    tagName: String(tag || "div").toUpperCase(),
    children: [],
    parent: null,
    attrs: {},
    id: "",
    _class: "",
    value: "",
    textContent: "",
    style: {},
    dataset: {},
    innerHTML: "",
  };
  Object.defineProperty(el, "className", {
    get() { return el._class; },
    set(v) { el._class = String(v || ""); },
  });
  el.classList = {
    contains(c) { return el._class.split(/\s+/).includes(c); },
    add(c) { if (!el.classList.contains(c)) el._class = (el._class + " " + c).trim(); },
    remove(c) { el._class = el._class.split(/\s+/).filter((x) => x && x !== c).join(" "); },
    toggle(c, on) { if (on) el.classList.add(c); else el.classList.remove(c); },
  };
  el.setAttribute = (k, v) => { el.attrs[k] = String(v); };
  el.getAttribute = (k) => (k in el.attrs ? el.attrs[k] : null);
  el.appendChild = (child) => { child.parent = el; el.children.push(child); return child; };
  el.insertBefore = (child, ref) => {
    child.parent = el;
    const i = ref ? el.children.indexOf(ref) : -1;
    el.children.splice(i < 0 ? el.children.length : i, 0, child);
    return child;
  };
  el.remove = () => {
    if (!el.parent) return;
    el.parent.children = el.parent.children.filter((c) => c !== el);
  };
  el.addEventListener = () => {};
  el.querySelector = (sel) => el.querySelectorAll(sel)[0] || null;
  el.querySelectorAll = (sel) => {
    const all = [];
    (function walk(n) { n.children.forEach((c) => { all.push(c); walk(c); }); })(el);
    return all.filter((n) => {
      if (sel.startsWith(".")) return n.classList.contains(sel.slice(1).split(":")[0]);
      return n.tagName.toLowerCase() === String(sel).toLowerCase();
    });
  };
  return el;
}

function testPreservaHtmlAlAbrirYGuardarOtroNodo() {
  const window = { location: { search: "" } };
  const document = {
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: (tag) => elemento(tag),
    getElementById: () => null,
  };
  window.document = document;
  window.fetch = async () => ({ ok: false });
  const code = fs.readFileSync(path.join(RAIZ, "public/js/builder/openai-agent.js"), "utf8");
  vm.runInNewContext(code, {
    window,
    document,
    fetch: window.fetch,
    console,
    setTimeout,
    clearTimeout,
    URLSearchParams,
  }, { filename: "openai-agent.js" });
  const api = window.MacBotOpenAIAgent;

  const prompt = repetir(8000) + "  \n\n";
  const cfg = {
    version: 1,
    openaiPrompt: prompt,
    notaLegacy: "no-borrar",
    campoExtra: { sigue: true },
  };
  const json = JSON.stringify(cfg);
  const htmlOriginal =
    '<div class="openai-agent-node-shell"><h3 class="openai-agent-title">Agente</h3>' +
    '<div class="openai-agent-body"></div></div>' +
    '<textarea class="openai-agent-data" style="display:none;">' + json + "</textarea>";

  const nodo = elemento("div");
  nodo.id = "nodo_4";
  nodo.className = "node openai-agent-node";
  nodo.innerHTML = htmlOriginal;
  const ta = elemento("textarea");
  ta.className = "openai-agent-data";
  ta.value = json;
  ta.textContent = json;
  const shell = elemento("div");
  shell.className = "openai-agent-node-shell";
  const title = elemento("h3");
  title.className = "openai-agent-title";
  const body = elemento("div");
  body.className = "openai-agent-body";
  shell.appendChild(title);
  shell.appendChild(body);
  nodo.appendChild(shell);
  nodo.appendChild(ta);

  api.refrescarNodoCargado(nodo, { lineaBase: true });
  assert.strictEqual(ta.value, json);
  assert.strictEqual(ta.textContent, json);
  assert.ok(ta.value.includes('"notaLegacy":"no-borrar"'));
  assert.strictEqual(JSON.parse(ta.value).openaiPrompt, prompt);
  assert.strictEqual(JSON.parse(ta.value).campoExtra.sigue, true);
  assert.strictEqual(api.htmlOriginalSiIntacta(nodo), htmlOriginal);

  const campo = (valor) => ({ value: valor, addEventListener() {} });
  const promptInput = campo(prompt.trim());
  const contenido = elemento("div");
  document.getElementById = (id) => {
    const campos = {
      panelNodoContenido: contenido,
      panelNodo: elemento("div"),
      openaiAgentNombreNodo: campo("Agente OpenAI"),
      openaiAgentScoreMinimo: campo("40"),
      openaiAgentTemperature: campo("0.7"),
      openaiAgentModel: campo("gpt-4o-mini"),
      openaiAgentPrompt: promptInput,
    };
    return campos[id] || null;
  };
  api.renderPanel(nodo);
  api.flushPanelToNode({ mode: "persist" });
  assert.strictEqual(ta.value, json);
  assert.strictEqual(api.htmlOriginalSiIntacta(nodo), htmlOriginal);

  const otro = { id: "nodo_2", tipo: "contenido", html: "<p>editado</p>" };
  const guardadoOpenAI = {
    id: "nodo_4",
    tipo: "openai_agent",
    html: api.htmlOriginalSiIntacta(nodo),
  };
  assert.strictEqual(guardadoOpenAI.html, htmlOriginal);
  const sinEditar = validar(false, "actualizacion", [guardadoOpenAI, otro], {
    nodos: [guardadoOpenAI, { id: "nodo_2", tipo: "contenido", html: "<p>antes</p>" }],
  });
  assert.strictEqual(sinEditar.ok, true);
  assert.strictEqual(guardadoOpenAI.html, htmlOriginal);

  promptInput.value = prompt.trim() + "x";
  api.flushPanelToNode({ mode: "persist" });
  assert.notStrictEqual(ta.value, json);
  assert.strictEqual(JSON.parse(ta.value).openaiPrompt, prompt.trim() + "x");
  assert.strictEqual(api.htmlOriginalSiIntacta(nodo), null);
  const editado = validar(false, "actualizacion", [{
    id: "nodo_4",
    tipo: "openai_agent",
    html: '<textarea class="openai-agent-data">' + ta.value + "</textarea>",
  }], { nodos: [guardadoOpenAI] });
  assert.strictEqual(editado.code, "PROMPT_AUMENTO");
  assert.strictEqual(validar(true, "actualizacion", [{
    id: "nodo_4",
    tipo: "openai_agent",
    html: '<textarea class="openai-agent-data">' + JSON.stringify({ openaiPrompt: repetir(9000) }) + "</textarea>",
  }], { nodos: [nodoOpenAI("nodo_4", repetir(100))] }).ok, true);

  const ejecutado = parseOpenAIAgentFromNodo(guardadoOpenAI);
  assert.ok(ejecutado.openaiPrompt.length >= 8000);
  ok("abrir y guardar otro nodo conserva el HTML original; editar el prompt sí valida");
}

function testRutasNoAlteranCopiaNiRestauracion() {
  const flows = leer("routes/flows.js");
  const guardar = flows.slice(
    flows.indexOf('router.post("/guardar-flujo-builder"'),
    flows.indexOf('router.post("/editar-nombre-flujo')
  );
  const dup = flows.slice(
    flows.indexOf('router.get("/duplicar-flujo'),
    flows.indexOf('router.get("/exportar-flujo')
  );
  assert.ok(guardar.includes("validarEscrituraPromptOpenAI"));
  assert.ok(guardar.indexOf("validarEscrituraPromptOpenAI") < guardar.indexOf("createVersionSafe"));
  assert.ok(guardar.indexOf("validarEscrituraPromptOpenAI") < guardar.indexOf("axios.patch"));
  assert.strictEqual(dup.includes("validarEscrituraPromptOpenAI"), false);
  assert.strictEqual(dup.includes("openaiPromptLimit"), false);

  const api = leer("routes/flujosApi.js");
  const restore = api.slice(
    api.indexOf('"/versiones/:versionId/restore"'),
    api.indexOf("GET /api/flujos/:id/export")
  );
  const importJson = api.slice(
    api.indexOf("POST /api/flujos/import-json"),
    api.indexOf("POST /api/flujos/import —")
  );
  assert.strictEqual(restore.includes("validarEscrituraPromptOpenAI"), false);
  assert.ok(importJson.includes("validarEscrituraPromptOpenAI"));
  assert.ok(importJson.indexOf("validarEscrituraPromptOpenAI") < importJson.indexOf("axios.post"));

  const versiones = leer("services/flujosVersionService.js");
  const ejecucion = leer("services/flowService.js");
  assert.strictEqual(versiones.includes("openaiPromptLimit"), false);
  assert.strictEqual(ejecucion.includes("openaiPromptLimit"), false);
  assert.strictEqual(leer("services/openaiAgentService.js").includes("LIMITE_PROMPT_OPENAI"), false);
  ok("duplicar y restaurar no aplican el tope; el guardado valida antes de escribir");
}

async function main() {
  testPlanes();
  await testLecturaDePlan();
  testTopeNuevo();
  testPromptAntiguo();
  testPostDirecto();
  testImportacion();
  testNoConfiable();
  testResolucionYEntidades();
  testIntegridadAgency();
  testPreservaHtmlAlAbrirYGuardarOtroNodo();
  testRutasNoAlteranCopiaNiRestauracion();
  console.log("openaiPromptLimit:", passed, "grupos ok");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
