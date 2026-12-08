/**
 * Precio Remarketing opcional del nodo OpenAI.
 * No abre red ni escribe en Supabase.
 * Ejecutar: node tests/precioRemarketingOpenAI.test.js
 */
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

process.env.SUPABASE_URL = "http://127.0.0.1:54321";
process.env.SUPABASE_SECRET_KEY = "test-key";
process.env.OPENAI_API_KEY = "sk-test-precio-remarketing";

const axios = require("axios");
const openaiPath = require.resolve("openai");

let createCalls = 0;
let lastMessages = null;

class FakeOpenAI {
  constructor() {
    this.chat = {
      completions: {
        create: async (body) => {
          createCalls += 1;
          lastMessages = body.messages;
          return { choices: [{ message: { content: "Te cuento la oferta." } }] };
        },
      },
    };
  }
}

require.cache[openaiPath] = {
  id: openaiPath,
  filename: openaiPath,
  loaded: true,
  exports: FakeOpenAI,
};

const axiosGet = axios.get;
const axiosPost = axios.post;
const axiosPatch = axios.patch;

const {
  decidirPrecioRemarketing,
  corteDeCicloTrasExpiracion,
  resolverCondicionPrecioRemarketing,
  cancelarRemarketingPendientePorConversion,
} = require("../services/openaiPrecioRemarketing");
const { registrarConversion } = require("../services/conversionService");
const {
  parseOpenAIAgentFromNodo,
  construirMensajesOpenAI,
  generarReply,
} = require("../services/openaiAgentService");

const RAIZ = path.join(__dirname, "..");
const ALCANCE = {
  usuarioId: "user-1",
  numero: "59170000000",
  conexionWhatsappId: "conn-1",
  flujoId: "flujo-1",
};
const PROMPT = "Eres un vendedor amable.\nPrecio: 100 Bs.\nIncluye acceso de por vida.";
const ENVIADO_EN = "2026-12-01T12:00:00.000Z";

let passed = 0;
let gets = [];
let configsGet = [];
let patches = [];
let seguimientos = [];
let conversiones = [];
let marcasResetbot = [];
let sesionesCiclo = [];
let fallarLectura = false;
let fallarLecturaSesiones = false;

function ok(nombre) {
  passed += 1;
  console.log("ok", nombre);
}

function leer(rel) {
  return fs.readFileSync(path.join(RAIZ, rel), "utf8");
}

function q(url, key) {
  const match = String(url).match(new RegExp(key + "=eq\\.([^&]+)"));
  return match ? decodeURIComponent(match[1]) : null;
}

function envio(extra) {
  return {
    id: "env-1",
    usuario_id: ALCANCE.usuarioId,
    cliente_numero: ALCANCE.numero,
    conexion_whatsapp_id: ALCANCE.conexionWhatsappId,
    flujo_id: ALCANCE.flujoId,
    familia: "remarketing",
    estado: "enviado",
    enviado_en: ENVIADO_EN,
    meta_message_id: "wamid.test",
    ...extra,
  };
}

function decidir(envios, conversionesFilas) {
  return decidirPrecioRemarketing({
    precio: "70 Bs.",
    envios,
    conversiones: conversionesFilas,
    alcance: ALCANCE,
  });
}

function nodoOpenAI(cfg) {
  const json = JSON.stringify(cfg);
  return {
    id: "nodo_openai",
    html:
      '<textarea class="openai-agent-data" style="display:none;">' +
      json +
      "</textarea>",
  };
}

function productoDe(messages) {
  return (messages || []).find(
    (m) =>
      m.role === "user" &&
      String(m.content || "").startsWith("Instrucciones y datos del producto:\n")
  );
}

function instruccionDe(messages) {
  return (messages || []).find((m) =>
    String(m.content || "").includes("Instrucción temporal de Precio Remarketing")
  );
}

function instruccionCierreDe(messages) {
  return (messages || []).find((m) =>
    String(m.content || "").includes(
      "Instrucción temporal de cierre de Precio Remarketing"
    )
  );
}

function assertInstruccionesExcluyentes(messages) {
  const activa = instruccionDe(messages);
  const cierre = instruccionCierreDe(messages);
  assert.ok(!(activa && cierre));
}

function instalarMock() {
  gets = [];
  configsGet = [];
  patches = [];
  seguimientos = [];
  conversiones = [];
  marcasResetbot = [];
  sesionesCiclo = [];
  fallarLectura = false;
  fallarLecturaSesiones = false;
  createCalls = 0;
  lastMessages = null;

  axios.get = async (url, config) => {
    gets.push(url);
    configsGet.push(config || {});
    if (fallarLectura && (url.includes("/seguimientos_v2") || url.includes("/crm_conversiones"))) {
      throw new Error("supabase_no_disponible");
    }
    if (url.includes("/seguimientos_v2")) {
      return {
        data: seguimientos.filter(
          (row) =>
            q(url, "usuario_id") === String(row.usuario_id) &&
            q(url, "cliente_numero") === String(row.cliente_numero) &&
            q(url, "conexion_whatsapp_id") === String(row.conexion_whatsapp_id) &&
            q(url, "flujo_id") === String(row.flujo_id) &&
            q(url, "familia") === String(row.familia) &&
            q(url, "estado") === String(row.estado)
        ),
      };
    }
    if (url.includes("/crm_conversiones")) {
      return {
        data: conversiones.filter(
          (row) =>
            q(url, "usuario_id") === String(row.usuario_id) &&
            q(url, "cliente_numero") === String(row.cliente_numero) &&
            q(url, "conexion_whatsapp_id") === String(row.conexion_whatsapp_id)
        ),
      };
    }
    if (url.includes("/flow_sessions")) {
      const esCiclo =
        url.includes("flujo_id=eq.") && !url.includes("current_node_id=eq.resetbot");
      if (esCiclo) {
        if (
          fallarLecturaSesiones === true ||
          (fallarLecturaSesiones === "expiracion" && url.includes("status=eq.expired")) ||
          (fallarLecturaSesiones === "posterior" && url.includes("started_at=gt."))
        ) {
          throw new Error("flow_sessions_no_disponible");
        }
        const flujo = q(url, "flujo_id");
        let filas = sesionesCiclo.filter(
          (row) =>
            q(url, "usuario_id") === String(row.usuario_id) &&
            q(url, "conexion_whatsapp_id") === String(row.conexion_whatsapp_id) &&
            q(url, "cliente_numero") === String(row.cliente_numero) &&
            flujo === String(row.flujo_id)
        );
        const status = q(url, "status");
        if (status) filas = filas.filter((row) => status === String(row.status));
        if (url.includes("expires_at=not.is.null")) {
          filas = filas.filter(
            (row) => row.expires_at != null && String(row.expires_at).trim() !== ""
          );
        }
        const posterior = String(url).match(/(?:^|[?&])started_at=gt\.([^&]+)/);
        if (posterior) {
          const corte = Date.parse(decodeURIComponent(posterior[1]));
          filas = filas.filter((row) => {
            const inicio = Date.parse(row.started_at);
            return Number.isFinite(corte) && Number.isFinite(inicio) && inicio > corte;
          });
          filas.sort((a, b) => Date.parse(a.started_at) - Date.parse(b.started_at));
        } else if (url.includes("order=expires_at.desc")) {
          filas.sort((a, b) => {
            const diff = Date.parse(b.expires_at) - Date.parse(a.expires_at);
            if (diff !== 0) return diff;
            return Date.parse(b.started_at) - Date.parse(a.started_at);
          });
        }
        const limite = String(url).match(/(?:^|[?&])limit=(\d+)/);
        const n = limite ? Number(limite[1]) : filas.length;
        return { data: filas.slice(0, n) };
      }
      const filas = marcasResetbot
        .filter(
          (row) =>
            q(url, "usuario_id") === String(row.usuario_id) &&
            q(url, "conexion_whatsapp_id") === String(row.conexion_whatsapp_id) &&
            q(url, "cliente_numero") === String(row.cliente_numero) &&
            q(url, "status") === String(row.status) &&
            q(url, "current_node_id") === String(row.current_node_id) &&
            (row.flujo_id == null || String(row.flujo_id).trim() === "")
        )
        .sort(
          (a, b) => new Date(b.started_at).getTime() - new Date(a.started_at).getTime()
        );
      return { data: filas };
    }
    return { data: [] };
  };

  axios.post = async (url, body) => {
    if (url.includes("/crm_conversiones")) {
      const row = {
        id: "conv-" + (conversiones.length + 1),
        creado_en: "2026-12-06T15:00:00.000Z",
        ...body,
      };
      conversiones.push(row);
      return { data: [row] };
    }
    return { data: [] };
  };

  axios.patch = async (url, body) => {
    patches.push({ url, body });
    if (!url.includes("/seguimientos_v2")) return { data: [] };
    const estados = decodeURIComponent(url.split("estado=in.(")[1].split(")")[0]).split(",");
    const flujo = q(url, "flujo_id");
    const tocadas = seguimientos.filter(
      (row) =>
        q(url, "usuario_id") === String(row.usuario_id) &&
        q(url, "cliente_numero") === String(row.cliente_numero) &&
        q(url, "conexion_whatsapp_id") === String(row.conexion_whatsapp_id) &&
        q(url, "familia") === String(row.familia) &&
        estados.includes(String(row.estado)) &&
        (!flujo || String(row.flujo_id) === flujo)
    );
    tocadas.forEach((row) => Object.assign(row, body));
    return { data: tocadas.map((row) => ({ ...row })) };
  };
}

function restaurarAxios() {
  axios.get = axiosGet;
  axios.post = axiosPost;
  axios.patch = axiosPatch;
}

function consultasSeguimiento() {
  return gets.filter((url) => url.includes("/seguimientos_v2"));
}

function consultasConversion() {
  return gets.filter((url) => url.includes("/crm_conversiones"));
}

async function responder(config, historial) {
  const antesPrompt = config.openaiPrompt;
  const copia = JSON.stringify(historial);
  const antesCreates = createCalls;
  const antesGets = gets.length;
  const respuesta = await generarReply(
    config,
    "¿cuánto cuesta?",
    historial,
    [],
    null,
    ALCANCE
  );
  return {
    respuesta,
    promptIgual: config.openaiPrompt === antesPrompt,
    historialIgual: JSON.stringify(historial) === copia,
    creates: createCalls - antesCreates,
    gets: gets.length - antesGets,
    seguimiento: consultasSeguimiento().length,
    conversionesLeidas: consultasConversion().length,
  };
}

async function testDecisiones() {
  assert.strictEqual(decidir([]).aplica, false);
  assert.strictEqual(decidir([envio({ estado: "pendiente" })]).motivo, "envio_no_confirmado");
  assert.strictEqual(decidir([envio({ estado: "procesando" })]).aplica, false);
  assert.strictEqual(decidir([envio({ estado: "fallido" })]).aplica, false);
  assert.strictEqual(decidir([envio({ estado: "cancelado" })]).aplica, false);
  assert.strictEqual(
    decidir([envio({ cliente_numero: "59179999999" })]).aplica,
    false
  );
  assert.strictEqual(
    decidir([envio({ conexion_whatsapp_id: "conn-2" })]).aplica,
    false
  );
  assert.strictEqual(decidir([envio({ flujo_id: "flujo-2" })]).aplica, false);
  assert.strictEqual(
    decidir([envio({ familia: "seguimiento_crm_v2" })]).aplica,
    false
  );
  assert.strictEqual(
    decidir([envio({ meta_message_id: null })]).motivo,
    "envio_no_confirmado"
  );
  assert.strictEqual(decidir([envio({ meta_message_id: "  " })]).aplica, false);
  assert.strictEqual(
    decidir([envio({ enviado_en: null })]).motivo,
    "envio_no_confirmado"
  );
  assert.strictEqual(decidir([envio({ enviado_en: "   " })]).aplica, false);

  const CORTE = Date.parse("2026-12-05T00:00:00.000Z");
  assert.strictEqual(
    decidirPrecioRemarketing({
      precio: "70 Bs.",
      envios: [envio({ enviado_en: "2026-12-01T00:00:00.000Z" })],
      conversiones: [],
      alcance: ALCANCE,
      corteResetbotMs: CORTE,
    }).aplica,
    false
  );
  assert.strictEqual(
    decidirPrecioRemarketing({
      precio: "70 Bs.",
      envios: [envio({ enviado_en: "2026-12-05T00:00:00.000Z" })],
      conversiones: [],
      alcance: ALCANCE,
      corteResetbotMs: CORTE,
    }).motivo,
    "envio_no_confirmado"
  );
  const posteriorCorte = decidirPrecioRemarketing({
    precio: "70 Bs.",
    envios: [
      envio({ id: "antes", enviado_en: "2026-12-01T00:00:00.000Z" }),
      envio({ id: "post", enviado_en: "2026-12-06T00:00:00.000Z" }),
    ],
    conversiones: [],
    alcance: ALCANCE,
    corteResetbotMs: CORTE,
  });
  assert.strictEqual(posteriorCorte.aplica, true);
  assert.strictEqual(posteriorCorte.envio.id, "post");
  assert.strictEqual(posteriorCorte.instruccion.includes("70 Bs."), true);

  const vigente = decidir([
    envio({ id: "viejo", enviado_en: "2026-11-01T00:00:00.000Z" }),
    envio({ id: "nuevo", enviado_en: ENVIADO_EN }),
  ]);
  assert.strictEqual(vigente.aplica, true);
  assert.strictEqual(vigente.envio.id, "nuevo");
  const compraEntreEnvios = decidir(
    [
      envio({ id: "viejo", enviado_en: "2026-11-01T00:00:00.000Z" }),
      envio({ id: "nuevo", enviado_en: ENVIADO_EN }),
    ],
    [
      {
        usuario_id: ALCANCE.usuarioId,
        cliente_numero: ALCANCE.numero,
        conexion_whatsapp_id: ALCANCE.conexionWhatsappId,
        creado_en: "2026-11-15T00:00:00.000Z",
      },
    ]
  );
  assert.strictEqual(compraEntreEnvios.motivo, "oferta_vigente");
  assert.strictEqual(compraEntreEnvios.aplica, true);
  assert.strictEqual(compraEntreEnvios.envio.id, "nuevo");
  assert.ok(compraEntreEnvios.instruccion.includes("70 Bs."));
  assert.ok(!compraEntreEnvios.instruccion.includes("cierre de Precio Remarketing"));
  assert.ok(vigente.instruccion.includes("70 Bs."));
  assert.ok(vigente.instruccion.includes("único precio vigente"));
  assert.ok(!vigente.instruccion.includes("No reemplaza las instrucciones del producto"));

  const otraVez = decidir([envio()]);
  assert.strictEqual(otraVez.aplica, true);

  const posterior = decidir(
    [envio()],
    [
      {
        usuario_id: ALCANCE.usuarioId,
        cliente_numero: ALCANCE.numero,
        conexion_whatsapp_id: ALCANCE.conexionWhatsappId,
        creado_en: "2026-12-02T12:00:00.000Z",
      },
    ]
  );
  assert.strictEqual(posterior.aplica, false);
  assert.strictEqual(posterior.motivo, "conversion_posterior");
  assert.ok(posterior.instruccion.includes("Instrucción temporal de cierre de Precio Remarketing"));
  assert.ok(posterior.instruccion.includes("ya terminó"));
  assert.ok(posterior.instruccion.includes("Ningún precio promocional"));
  assert.ok(!posterior.instruccion.includes("único precio vigente"));
  assert.ok(!posterior.instruccion.includes("100 Bs."));
  assert.ok(!posterior.instruccion.includes("$29"));

  const anterior = decidir(
    [envio()],
    [
      {
        usuario_id: ALCANCE.usuarioId,
        cliente_numero: ALCANCE.numero,
        conexion_whatsapp_id: ALCANCE.conexionWhatsappId,
        creado_en: "2026-11-20T12:00:00.000Z",
      },
    ]
  );
  assert.strictEqual(anterior.aplica, true);
  assert.strictEqual(anterior.motivo, "oferta_vigente");
  assert.ok(anterior.instruccion.includes("70 Bs."));
  assert.ok(!anterior.instruccion.includes("cierre de Precio Remarketing"));

  const igual = decidir(
    [envio()],
    [
      {
        usuario_id: ALCANCE.usuarioId,
        cliente_numero: ALCANCE.numero,
        conexion_whatsapp_id: ALCANCE.conexionWhatsappId,
        creado_en: ENVIADO_EN,
      },
    ]
  );
  assert.strictEqual(igual.aplica, false);
  assert.strictEqual(igual.motivo, "conversion_posterior");

  const mezcla = decidir(
    [envio()],
    [
      {
        usuario_id: ALCANCE.usuarioId,
        cliente_numero: ALCANCE.numero,
        conexion_whatsapp_id: ALCANCE.conexionWhatsappId,
        creado_en: "2026-11-20T12:00:00.000Z",
      },
      {
        usuario_id: ALCANCE.usuarioId,
        cliente_numero: ALCANCE.numero,
        conexion_whatsapp_id: ALCANCE.conexionWhatsappId,
        creado_en: "2026-12-02T12:00:00.000Z",
      },
    ]
  );
  assert.strictEqual(mezcla.aplica, false);
  assert.strictEqual(mezcla.motivo, "conversion_posterior");

  const otroFlujo = decidir(
    [envio()],
    [
      {
        usuario_id: ALCANCE.usuarioId,
        cliente_numero: ALCANCE.numero,
        conexion_whatsapp_id: ALCANCE.conexionWhatsappId,
        flujo_id: "flujo-2",
        creado_en: "2026-12-02T12:00:00.000Z",
      },
    ]
  );
  assert.strictEqual(otroFlujo.aplica, false);
  assert.strictEqual(otroFlujo.motivo, "conversion_posterior");

  const ilegible = decidir(
    [envio()],
    [
      {
        usuario_id: ALCANCE.usuarioId,
        cliente_numero: ALCANCE.numero,
        conexion_whatsapp_id: ALCANCE.conexionWhatsappId,
        creado_en: "fecha-ilegible",
      },
    ]
  );
  assert.strictEqual(ilegible.aplica, false);
  assert.strictEqual(ilegible.motivo, "conversion_no_comparable");
  assert.strictEqual(ilegible.instruccion, "");

  const otraConexion = decidir(
    [envio()],
    [
      {
        usuario_id: ALCANCE.usuarioId,
        cliente_numero: ALCANCE.numero,
        conexion_whatsapp_id: "conn-2",
        creado_en: "2026-12-02T12:00:00.000Z",
      },
    ]
  );
  assert.strictEqual(otraConexion.aplica, true);

  const sinFecha = decidirPrecioRemarketing({
    precio: "",
    envios: [envio()],
    conversiones: [],
    alcance: ALCANCE,
  });
  assert.strictEqual(sinFecha.consultado, false);
  assert.strictEqual(sinFecha.aplica, false);

  ok("1-13. La decisión usa solo el envío confirmado del mismo alcance y se cierra con la conversión");
}

async function testConsultasYRespuesta() {
  instalarMock();
  const nodoViejo = nodoOpenAI({ version: 1, openaiPrompt: PROMPT });
  const htmlViejo = nodoViejo.html;
  const configVieja = parseOpenAIAgentFromNodo(nodoViejo);
  assert.strictEqual(configVieja.precioRemarketing, "");
  assert.strictEqual(configVieja.openaiPrompt, PROMPT);
  assert.strictEqual(nodoViejo.html, htmlViejo);

  const historial = [
    { role: "user", text: "hola" },
    { role: "assistant", text: "El precio normal es 100 Bs." },
  ];
  const viejo = await responder(configVieja, historial);
  assert.strictEqual(viejo.gets, 0);
  assert.strictEqual(viejo.creates, 1);
  assert.strictEqual(viejo.promptIgual, true);
  assert.strictEqual(viejo.historialIgual, true);
  assert.ok(!instruccionDe(lastMessages));
  assert.ok(productoDe(lastMessages).content.includes("Precio: 100 Bs."));
  ok("1-2. Nodo antiguo y campo vacío no consultan ni cambian el prompt ni el historial");

  const vacio = parseOpenAIAgentFromNodo(
    nodoOpenAI({ version: 1, openaiPrompt: PROMPT, precioRemarketing: "   " })
  );
  gets = [];
  const vacioRes = await responder(vacio, historial);
  assert.strictEqual(vacioRes.gets, 0);
  assert.strictEqual(vacioRes.creates, 1);
  assert.ok(!instruccionDe(lastMessages));
  ok("2. Campo vacío: cero consultas adicionales y una llamada");

  seguimientos = [envio()];
  gets = [];
  createCalls = 0;
  const configOferta = parseOpenAIAgentFromNodo(
    nodoOpenAI({ version: 1, openaiPrompt: PROMPT, precioRemarketing: "70 Bs." })
  );
  const primera = await responder(configOferta, historial);
  assert.strictEqual(consultasSeguimiento().length, 1);
  assert.strictEqual(consultasConversion().length, 1);
  assert.strictEqual(primera.creates, 1);
  assert.strictEqual(primera.promptIgual, true);
  assert.strictEqual(primera.historialIgual, true);
  assert.strictEqual(configOferta.openaiPrompt, PROMPT);
  assert.ok(productoDe(lastMessages).content.includes("Precio: 100 Bs."));
  assert.ok(!productoDe(lastMessages).content.includes("70 Bs."));
  assert.ok(instruccionDe(lastMessages).content.includes("70 Bs."));
  assert.strictEqual(lastMessages[lastMessages.length - 1], instruccionDe(lastMessages));
  assert.ok(
    !instruccionDe(lastMessages).content.includes(
      "No reemplaza las instrucciones del producto"
    )
  );
  const urlEnvio = consultasSeguimiento()[0];
  assert.ok(urlEnvio.includes("familia=eq.remarketing"));
  assert.ok(urlEnvio.includes("estado=eq.enviado"));
  assert.ok(urlEnvio.includes("meta_message_id=not.is.null"));
  assert.ok(!urlEnvio.includes("enviado_en=gt."));
  assert.ok(urlEnvio.includes("usuario_id=eq.user-1"));
  assert.ok(urlEnvio.includes("cliente_numero=eq.59170000000"));
  assert.ok(urlEnvio.includes("conexion_whatsapp_id=eq.conn-1"));
  assert.ok(urlEnvio.includes("flujo_id=eq.flujo-1"));
  assert.ok(urlEnvio.includes("order=enviado_en.desc"));
  ok("3. Envío confirmado aplica 70 Bs. sin reescribir el prompt ni el historial");

  gets = [];
  const segundaConfig = parseOpenAIAgentFromNodo(
    nodoOpenAI({ version: 1, openaiPrompt: PROMPT, precioRemarketing: "70 Bs." })
  );
  const segunda = await responder(segundaConfig, [
    { role: "user", text: "¿sigue en oferta?" },
    { role: "assistant", text: "Sigue en 70 Bs." },
  ]);
  assert.strictEqual(segunda.creates, 1);
  assert.strictEqual(consultasSeguimiento().length, 1);
  assert.strictEqual(consultasConversion().length, 1);
  assert.ok(instruccionDe(lastMessages));
  ok("11 y 17. Otra respuesta mantiene la oferta con una sola llamada y una sola lectura");

  for (const estado of ["pendiente", "procesando", "fallido", "cancelado"]) {
    seguimientos = [envio({ estado })];
    gets = [];
    const cfg = parseOpenAIAgentFromNodo(
      nodoOpenAI({ version: 1, openaiPrompt: PROMPT, precioRemarketing: "70 Bs." })
    );
    const res = await responder(cfg, historial);
    assert.strictEqual(res.creates, 1, estado);
    assert.strictEqual(consultasConversion().length, 0, estado);
    assert.ok(!instruccionDe(lastMessages), estado);
  }
  ok("4-6. Pendiente, procesando, fallido y cancelado no aplican el precio");

  const ajenos = [
    envio({ cliente_numero: "59171111111" }),
    envio({ conexion_whatsapp_id: "conn-9" }),
    envio({ flujo_id: "flujo-9" }),
    envio({ familia: "seguimiento_crm_v2" }),
  ];
  for (const fila of ajenos) {
    seguimientos = [fila];
    gets = [];
    const cfg = parseOpenAIAgentFromNodo(
      nodoOpenAI({ version: 1, openaiPrompt: PROMPT, precioRemarketing: "70 Bs." })
    );
    const res = await responder(cfg, historial);
    assert.strictEqual(consultasSeguimiento().length, 1);
    assert.ok(!instruccionDe(lastMessages));
    assert.strictEqual(res.promptIgual, true);
  }
  ok("7-10. Otro cliente, otra conexión, otro flujo y Seguimiento V2 no activan el precio");

  seguimientos = [envio()];
  conversiones = [
    {
      id: "c-post",
      usuario_id: ALCANCE.usuarioId,
      cliente_numero: ALCANCE.numero,
      conexion_whatsapp_id: ALCANCE.conexionWhatsappId,
      creado_en: "2026-12-03T12:00:00.000Z",
    },
  ];
  gets = [];
  const cfgPost = parseOpenAIAgentFromNodo(
    nodoOpenAI({ version: 1, openaiPrompt: PROMPT, precioRemarketing: "70 Bs." })
  );
  await responder(cfgPost, historial);
  assert.ok(!instruccionDe(lastMessages));
  assert.ok(instruccionCierreDe(lastMessages));
  assert.strictEqual(lastMessages[lastMessages.length - 1], instruccionCierreDe(lastMessages));
  assert.ok(!instruccionCierreDe(lastMessages).content.includes("100 Bs."));
  assertInstruccionesExcluyentes(lastMessages);
  assert.strictEqual(cfgPost.openaiPrompt, PROMPT);

  conversiones = [
    {
      id: "c-ant",
      usuario_id: ALCANCE.usuarioId,
      cliente_numero: ALCANCE.numero,
      conexion_whatsapp_id: ALCANCE.conexionWhatsappId,
      creado_en: "2026-11-01T12:00:00.000Z",
    },
  ];
  gets = [];
  const cfgAnt = parseOpenAIAgentFromNodo(
    nodoOpenAI({ version: 1, openaiPrompt: PROMPT, precioRemarketing: "70 Bs." })
  );
  const ant = await resolverCondicionPrecioRemarketing({
    precio: "70 Bs.",
    ...ALCANCE,
  });
  assert.strictEqual(ant.motivo, "oferta_vigente");
  assert.strictEqual(ant.aplica, true);
  assert.ok(ant.instruccion.includes("70 Bs."));
  const respuestaAnt = await responder(cfgAnt, historial);
  assert.ok(instruccionDe(lastMessages).content.includes("70 Bs."));
  assert.ok(productoDe(lastMessages).content.includes("Precio: 100 Bs."));
  assert.ok(!productoDe(lastMessages).content.includes("70 Bs."));
  assert.strictEqual(respuestaAnt.promptIgual, true);
  assert.strictEqual(respuestaAnt.historialIgual, true);
  assert.strictEqual(cfgAnt.openaiPrompt, PROMPT);
  ok("12-13. La conversión posterior desactiva el precio y la anterior lo mantiene");

  fallarLectura = true;
  gets = [];
  createCalls = 0;
  const cfgError = parseOpenAIAgentFromNodo(
    nodoOpenAI({ version: 1, openaiPrompt: PROMPT, precioRemarketing: "70 Bs." })
  );
  const errorRes = await responder(cfgError, historial);
  assert.strictEqual(errorRes.creates, 1);
  assert.strictEqual(errorRes.promptIgual, true);
  assert.strictEqual(errorRes.historialIgual, true);
  assert.ok(!instruccionDe(lastMessages));
  assert.ok(productoDe(lastMessages).content.includes("Precio: 100 Bs."));
  ok("15. Si Supabase falla se mantiene el precio del prompt y una sola llamada");
}

async function testPrioridadAbsoluta() {
  instalarMock();
  const prompt =
    "Eres un vendedor.\nEl precio promocional vigente es de $29 MXN.\nCuando pregunten el precio, informa $29 MXN.";
  const historial = [
    { role: "assistant", text: "Ahora: solo $29 MXN" },
    { role: "user", text: "A cuánto esta" },
  ];
  const copiaHistorial = JSON.stringify(historial);

  seguimientos = [];
  conversiones = [];
  createCalls = 0;
  const sinEnvio = parseOpenAIAgentFromNodo(
    nodoOpenAI({ version: 1, openaiPrompt: prompt, precioRemarketing: "20 MXN" })
  );
  await generarReply(sinEnvio, "A cuánto esta", historial, [], null, ALCANCE);
  assert.strictEqual(createCalls, 1);
  assert.ok(!instruccionDe(lastMessages));
  assert.strictEqual(lastMessages[lastMessages.length - 1].role, "user");
  assert.strictEqual(lastMessages[lastMessages.length - 1].content, "A cuánto esta");
  assert.ok(productoDe(lastMessages).content.includes("$29 MXN"));
  assert.ok(!productoDe(lastMessages).content.includes("20 MXN"));
  assert.strictEqual(sinEnvio.openaiPrompt, prompt);
  assert.strictEqual(JSON.stringify(historial), copiaHistorial);
  ok("prioridad. Sin Remarketing confirmado sigue el precio del prompt");

  seguimientos = [envio()];
  createCalls = 0;
  const conOferta = parseOpenAIAgentFromNodo(
    nodoOpenAI({ version: 1, openaiPrompt: prompt, precioRemarketing: "20 MXN" })
  );
  await generarReply(conOferta, "A cuánto esta", historial, [], null, ALCANCE);
  assert.strictEqual(createCalls, 1);
  const ultima = lastMessages[lastMessages.length - 1];
  assert.strictEqual(ultima.role, "system");
  assert.strictEqual(ultima, instruccionDe(lastMessages));
  assert.ok(ultima.content.includes("único precio vigente"));
  assert.ok(ultima.content.includes("20 MXN"));
  assert.ok(ultima.content.includes("precio anterior"));
  assert.ok(!ultima.content.includes("No reemplaza las instrucciones del producto"));
  const idx29 = lastMessages.findIndex(
    (m) => m.role === "assistant" && String(m.content).includes("$29 MXN")
  );
  const idxPregunta = lastMessages.findIndex(
    (m) => m.role === "user" && m.content === "A cuánto esta"
  );
  assert.ok(idx29 >= 0 && idx29 < lastMessages.length - 1);
  assert.ok(idxPregunta >= 0 && idxPregunta < lastMessages.length - 1);
  assert.ok(productoDe(lastMessages).content.includes("$29 MXN"));
  assert.ok(!productoDe(lastMessages).content.includes("20 MXN"));
  assert.strictEqual(conOferta.openaiPrompt, prompt);
  assert.strictEqual(JSON.stringify(historial), copiaHistorial);
  ok("prioridad. La instrucción de 20 MXN queda al final sin reescribir prompt ni historial");

  createCalls = 0;
  const citaConfig = parseOpenAIAgentFromNodo(
    nodoOpenAI({ version: 1, openaiPrompt: prompt, precioRemarketing: "20 MXN" })
  );
  const historialCita = [
    { role: "assistant", text: "Ahora: solo $29 MXN" },
    { role: "user", text: "Ahí dice 29" },
  ];
  const copiaCita = JSON.stringify(historialCita);
  await generarReply(citaConfig, "Ahí dice 29", historialCita, [], null, ALCANCE);
  assert.strictEqual(createCalls, 1);
  const finCita = lastMessages[lastMessages.length - 1];
  assert.strictEqual(finCita.role, "system");
  assert.ok(finCita.content.includes("20 MXN"));
  assert.ok(finCita.content.includes("Si el cliente menciona el precio anterior"));
  const cita = lastMessages.find((m) => m.role === "user" && m.content === "Ahí dice 29");
  assert.ok(cita);
  assert.ok(lastMessages.indexOf(cita) < lastMessages.length - 1);
  assert.ok(
    lastMessages.some((m) => m.role === "assistant" && m.content === "Ahora: solo $29 MXN")
  );
  assert.strictEqual(citaConfig.openaiPrompt, prompt);
  assert.strictEqual(JSON.stringify(historialCita), copiaCita);
  ok("prioridad. «Ahí dice 29» mantiene la instrucción final de 20 MXN");

  conversiones = [
    {
      id: "c-post-prio",
      usuario_id: ALCANCE.usuarioId,
      cliente_numero: ALCANCE.numero,
      conexion_whatsapp_id: ALCANCE.conexionWhatsappId,
      creado_en: "2026-12-03T12:00:00.000Z",
    },
  ];
  createCalls = 0;
  const cerrado = parseOpenAIAgentFromNodo(
    nodoOpenAI({ version: 1, openaiPrompt: prompt, precioRemarketing: "20 MXN" })
  );
  const historialPromo = [
    { role: "assistant", text: "La promo está en 20 MXN." },
    { role: "user", text: "A cuánto esta" },
  ];
  const copiaPromo = JSON.stringify(historialPromo);
  await generarReply(cerrado, "A cuánto esta", historialPromo, [], null, ALCANCE);
  assert.strictEqual(createCalls, 1);
  assert.ok(!instruccionDe(lastMessages));
  const cierrePrio = instruccionCierreDe(lastMessages);
  assert.ok(cierrePrio);
  assert.strictEqual(lastMessages[lastMessages.length - 1], cierrePrio);
  assert.ok(!cierrePrio.content.includes("$29"));
  assert.ok(!cierrePrio.content.includes("29 MXN"));
  assert.ok(
    lastMessages.some(
      (m) => m.role === "assistant" && m.content === "La promo está en 20 MXN."
    )
  );
  assertInstruccionesExcluyentes(lastMessages);
  assert.strictEqual(cerrado.openaiPrompt, prompt);
  assert.strictEqual(JSON.stringify(historial), copiaHistorial);
  assert.strictEqual(JSON.stringify(historialPromo), copiaPromo);
  ok("prioridad. La compra posterior quita la oferta y agrega el cierre");

  conversiones = [];
  createCalls = 0;
  const antiguo = parseOpenAIAgentFromNodo(
    nodoOpenAI({ version: 1, openaiPrompt: prompt })
  );
  await generarReply(antiguo, "A cuánto esta", historial, [], null, ALCANCE);
  assert.strictEqual(createCalls, 1);
  assert.strictEqual(antiguo.precioRemarketing, "");
  assert.ok(!instruccionDe(lastMessages));
  assert.strictEqual(antiguo.openaiPrompt, prompt);

  const vacio = parseOpenAIAgentFromNodo(
    nodoOpenAI({ version: 1, openaiPrompt: prompt, precioRemarketing: "   " })
  );
  const createsAntes = createCalls;
  await generarReply(vacio, "A cuánto esta", historial, [], null, ALCANCE);
  assert.strictEqual(createCalls - createsAntes, 1);
  assert.ok(!instruccionDe(lastMessages));
  assert.strictEqual(vacio.openaiPrompt, prompt);
  assert.strictEqual(JSON.stringify(historial), copiaHistorial);
  ok("prioridad. Nodo antiguo y campo vacío conservan el comportamiento anterior");
}

async function testCancelacionPorCompra() {
  instalarMock();
  seguimientos = [
    envio({ id: "pend", estado: "pendiente", enviado_en: null }),
    envio({ id: "proc", estado: "procesando", enviado_en: null }),
    envio({ id: "ya", estado: "enviado" }),
    envio({
      id: "otro-flujo",
      estado: "pendiente",
      flujo_id: "flujo-2",
      enviado_en: null,
    }),
    envio({
      id: "seguimiento",
      estado: "pendiente",
      familia: "seguimiento_crm_v2",
      enviado_en: null,
    }),
    envio({
      id: "otro-cliente",
      estado: "pendiente",
      cliente_numero: "59172222222",
      enviado_en: null,
    }),
  ];

  const row = await registrarConversion({
    usuarioId: ALCANCE.usuarioId,
    flujoId: ALCANCE.flujoId,
    nodoId: "nodo_conversion",
    clienteNumero: ALCANCE.numero,
    conexionWhatsappId: ALCANCE.conexionWhatsappId,
    valor: 100,
    moneda: "BOB",
    origen: "flujo",
  });

  assert.ok(row && row.id);
  assert.strictEqual(seguimientos.find((f) => f.id === "pend").estado, "cancelado");
  assert.strictEqual(seguimientos.find((f) => f.id === "proc").estado, "cancelado");
  assert.strictEqual(seguimientos.find((f) => f.id === "ya").estado, "enviado");
  assert.strictEqual(seguimientos.find((f) => f.id === "otro-flujo").estado, "pendiente");
  assert.strictEqual(seguimientos.find((f) => f.id === "seguimiento").estado, "cancelado");
  assert.strictEqual(seguimientos.find((f) => f.id === "otro-cliente").estado, "pendiente");
  assert.ok(patches[0].url.includes("familia=eq.remarketing"));
  assert.ok(patches[0].url.includes("estado=in.(pendiente,procesando)"));
  assert.ok(patches[0].url.includes("flujo_id=eq.flujo-1"));
  assert.strictEqual(patches[0].body.estado, "cancelado");
  assert.ok(
    patches.some(
      (patch) =>
        patch.url.includes("/seguimientos_v2") &&
        patch.url.includes("familia=eq.seguimiento_crm_v2") &&
        patch.url.includes("flujo_id=eq.flujo-1")
    )
  );

  const antes = patches.length;
  await cancelarRemarketingPendientePorConversion({
    usuarioId: ALCANCE.usuarioId,
    clienteNumero: ALCANCE.numero,
    flujoId: ALCANCE.flujoId,
  });
  assert.strictEqual(patches.length, antes);
  ok("14. La compra cancela remarketing y el CRM normal del mismo flujo, y no el resto");
}

function testAislamiento() {
  const ia = leer("services/aiService.js");
  const flow = leer("services/flowService.js");
  const worker = leer("services/seguimientoV2/seguimientoV2Worker.js");
  const repo = leer("services/seguimientoV2/seguimientoV2Repository.js");
  const rm = leer("services/remarketingCrm/remarketingCrmService.js");
  const lector = leer("services/openaiPaymentReaderService.js");
  const ui = leer("public/js/builder/openai-agent.js");
  const limite = leer("services/openaiPromptLimit.js");

  assert.ok(!ia.includes("precioRemarketing"));
  assert.ok(!ia.includes("openaiPrecioRemarketing"));
  assert.ok(ia.includes("async function ejecutarNodoIA"));
  assert.ok(flow.includes("⚡ AGENTE RAPIDO intacto"));
  assert.ok(flow.includes("ejecutarNodoIA("));
  assert.ok(!flow.includes("precioRemarketing"));
  assert.ok(!worker.includes("openaiPrecioRemarketing"));
  assert.ok(!repo.includes("openaiPrecioRemarketing"));
  assert.ok(!rm.includes("precioRemarketing"));
  assert.ok(!lector.includes("precioRemarketing"));
  assert.ok(!limite.includes("precioRemarketing"));
  for (const fuente of [ia, flow, worker, repo, rm, lector, limite]) {
    assert.ok(!fuente.includes("Instrucción temporal de cierre de Precio Remarketing"));
    assert.ok(!fuente.includes("construirInstruccionPrecioRemarketingVencido"));
  }
  assert.ok(ui.includes('id="openaiAgentPrecioRemarketing"'));
  assert.ok(ui.includes("precioRemarketing: normalizarPrecioRemarketingUi"));
  assert.strictEqual(ui.includes("openaiAgentPrecioRemarketing"), true);
  const contador = ui.slice(
    ui.indexOf("function actualizarContadorPrompt"),
    ui.indexOf("function mostrarAvisoPrompt")
  );
  assert.ok(!contador.includes("PrecioRemarketing"));
  assert.ok(contador.includes("openaiAgentPrompt"));
  ok("16. Agent Rápido, el worker, el lector de pagos y el límite del prompt quedan intactos");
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
    get() {
      return el._class;
    },
    set(v) {
      el._class = String(v || "");
    },
  });
  el.classList = {
    contains(c) {
      return el._class.split(/\s+/).includes(c);
    },
    add(c) {
      if (!el.classList.contains(c)) el._class = (el._class + " " + c).trim();
    },
    remove(c) {
      el._class = el._class
        .split(/\s+/)
        .filter((x) => x && x !== c)
        .join(" ");
    },
    toggle(c, on) {
      if (on) el.classList.add(c);
      else el.classList.remove(c);
    },
  };
  el.setAttribute = (k, v) => {
    el.attrs[k] = String(v);
  };
  el.appendChild = (child) => {
    child.parent = el;
    el.children.push(child);
    return child;
  };
  el.insertBefore = (child) => el.appendChild(child);
  el.remove = () => {};
  el.addEventListener = () => {};
  el.querySelector = (sel) => el.querySelectorAll(sel)[0] || null;
  el.querySelectorAll = (sel) => {
    const all = [];
    (function walk(n) {
      n.children.forEach((c) => {
        all.push(c);
        walk(c);
      });
    })(el);
    return all.filter((n) => {
      if (sel.startsWith(".")) return n.classList.contains(sel.slice(1).split(":")[0]);
      return n.tagName.toLowerCase() === String(sel).toLowerCase();
    });
  };
  return el;
}

function testPanel() {
  const window = { location: { search: "" } };
  const document = {
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: (tag) => elemento(tag),
    getElementById: () => null,
  };
  window.document = document;
  window.fetch = async () => ({ ok: false });
  vm.runInNewContext(
    leer("public/js/builder/openai-agent.js"),
    {
      window,
      document,
      fetch: window.fetch,
      console,
      setTimeout,
      clearTimeout,
      URLSearchParams,
    },
    { filename: "openai-agent.js" }
  );
  const api = window.MacBotOpenAIAgent;
  const prompt = "Precio: 100 Bs.\nTono cercano.";
  const nodo = elemento("div");
  nodo.id = "nodo_precio";
  nodo.className = "node openai-agent-node";
  const ta = elemento("textarea");
  ta.className = "openai-agent-data";
  const original = {
    version: 1,
    openaiPrompt: prompt,
    notaLegacy: "conservar",
  };
  const json = JSON.stringify(original);
  ta.value = json;
  ta.textContent = json;
  nodo.appendChild(ta);

  const leido = api.leerConfigDeNodo(nodo);
  assert.strictEqual(leido.precioRemarketing, "");
  assert.strictEqual(leido.openaiPrompt, prompt);
  assert.strictEqual(ta.value, json);

  const cargado = {
    version: 1,
    nombreNodo: "Agente OpenAI",
    scoreMinimo: 40,
    temperature: 0.7,
    model: "gpt-4o-mini",
    openaiPrompt: prompt,
    precioRemarketing: "70 Bs.",
    mediaLibrary: leido.mediaLibrary,
    caminos: [],
    routes: [],
  };
  ta.value = JSON.stringify(cargado);
  ta.textContent = ta.value;
  const conPrecio = api.leerConfigDeNodo(nodo);
  assert.strictEqual(conPrecio.precioRemarketing, "70 Bs.");
  assert.strictEqual(conPrecio.openaiPrompt, prompt);

  const contenido = elemento("div");
  const panel = elemento("div");
  const promptInput = elemento("textarea");
  promptInput.value = prompt;
  const precioInput = elemento("input");
  precioInput.value = "70 Bs.";
  const campo = (valor) => {
    const el = elemento("input");
    el.value = valor;
    return el;
  };
  document.getElementById = (id) => {
    const mapa = {
      panelNodoContenido: contenido,
      panelNodo: panel,
      openaiAgentNombreNodo: campo("Agente OpenAI"),
      openaiAgentScoreMinimo: campo("40"),
      openaiAgentTemperature: campo("0.7"),
      openaiAgentModel: campo("gpt-4o-mini"),
      openaiAgentPrompt: promptInput,
      openaiAgentPrecioRemarketing: precioInput,
    };
    return mapa[id] || null;
  };

  api.renderPanel(nodo);
  assert.ok(contenido.innerHTML.includes('id="openaiAgentPrecioRemarketing"'));
  assert.ok(contenido.innerHTML.includes('value="70 Bs."'));
  assert.ok(contenido.innerHTML.includes("Precio: 100 Bs."));
  assert.ok(!contenido.innerHTML.includes("maxlength=\"5000\""));

  precioInput.value = "80 Bs.";
  api.flushPanelToNode({ mode: "persist" });
  const guardado = JSON.parse(ta.value);
  assert.strictEqual(guardado.precioRemarketing, "80 Bs.");
  assert.strictEqual(guardado.openaiPrompt, prompt);
  assert.ok(!guardado.openaiPrompt.includes("80 Bs."));
  ok("panel. El campo se carga, se guarda y no altera el prompt");
}

function conversionEn(creadoEn, extra) {
  return {
    id: "c-" + creadoEn,
    usuario_id: ALCANCE.usuarioId,
    cliente_numero: ALCANCE.numero,
    conexion_whatsapp_id: ALCANCE.conexionWhatsappId,
    flujo_id: ALCANCE.flujoId,
    creado_en: creadoEn,
    ...extra,
  };
}

function configPrecio(prompt, precio) {
  const cfg = { version: 1, openaiPrompt: prompt };
  if (precio !== undefined) cfg.precioRemarketing = precio;
  return parseOpenAIAgentFromNodo(nodoOpenAI(cfg));
}

async function testCierreOferta() {
  instalarMock();
  const prompt =
    "Eres un vendedor.\nEl precio promocional vigente es de $29 MXN.\nCuando pregunten el precio, informa $29 MXN.";
  const historial = [
    { role: "user", text: "¿sigue la promo?" },
    { role: "assistant", text: "Sí, la promo está en 20 MXN." },
  ];

  seguimientos = [envio()];
  conversiones = [conversionEn("2026-12-03T12:00:00.000Z")];
  createCalls = 0;
  const copiaPosterior = JSON.stringify(historial);
  const cerrado = configPrecio(prompt, "20 MXN");
  await generarReply(cerrado, "A cuánto esta", historial, [], null, ALCANCE);
  const cierre = instruccionCierreDe(lastMessages);
  assert.strictEqual(createCalls, 1);
  assert.strictEqual(cerrado._precioRemarketingResuelto.aplica, false);
  assert.strictEqual(cerrado._precioRemarketingResuelto.motivo, "conversion_posterior");
  assert.ok(!instruccionDe(lastMessages));
  assert.ok(cierre);
  assert.strictEqual(lastMessages[lastMessages.length - 1], cierre);
  assert.ok(cierre.content.includes("La promoción anterior ya terminó."));
  assert.ok(cierre.content.includes("Ningún precio promocional mencionado"));
  assert.ok(cierre.content.includes("precio normal definido en las instrucciones originales"));
  assert.ok(cierre.content.includes("Si la pregunta actual no es sobre el precio"));
  assert.ok(cierre.content.includes("No ofrezcas descuentos adicionales"));
  assert.ok(!cierre.content.includes("$29"));
  assert.ok(!cierre.content.includes("29 MXN"));
  assert.ok(!cierre.content.includes("100 Bs"));
  assert.ok(productoDe(lastMessages).content.includes("$29 MXN"));
  assert.ok(!productoDe(lastMessages).content.includes("20 MXN"));
  assert.ok(
    lastMessages.some(
      (m) => m.role === "assistant" && m.content === "Sí, la promo está en 20 MXN."
    )
  );
  assert.strictEqual(cerrado.openaiPrompt, prompt);
  assert.strictEqual(JSON.stringify(historial), copiaPosterior);
  assertInstruccionesExcluyentes(lastMessages);
  ok("cierre. La compra posterior anula el precio promocional del historial");

  seguimientos = [envio()];
  conversiones = [conversionEn("2026-11-20T12:00:00.000Z")];
  createCalls = 0;
  const copiaAnterior = JSON.stringify(historial);
  const anterior = configPrecio(prompt, "20 MXN");
  await generarReply(anterior, "A cuánto esta", historial, [], null, ALCANCE);
  assert.strictEqual(createCalls, 1);
  assert.strictEqual(anterior._precioRemarketingResuelto.motivo, "oferta_vigente");
  assert.ok(instruccionDe(lastMessages).content.includes("único precio vigente"));
  assert.ok(instruccionDe(lastMessages).content.includes("20 MXN"));
  assert.ok(!instruccionCierreDe(lastMessages));
  assert.strictEqual(lastMessages[lastMessages.length - 1], instruccionDe(lastMessages));
  assert.strictEqual(anterior.openaiPrompt, prompt);
  assert.strictEqual(JSON.stringify(historial), copiaAnterior);
  assertInstruccionesExcluyentes(lastMessages);
  ok("cierre. Una compra anterior al envío mantiene la oferta activa");

  seguimientos = [
    envio({ id: "viejo", enviado_en: "2026-11-01T00:00:00.000Z" }),
    envio({ id: "nuevo", enviado_en: ENVIADO_EN }),
  ];
  conversiones = [conversionEn("2026-11-15T00:00:00.000Z")];
  createCalls = 0;
  const copiaNueva = JSON.stringify(historial);
  const renovada = configPrecio(prompt, "20 MXN");
  await generarReply(renovada, "A cuánto esta", historial, [], null, ALCANCE);
  assert.strictEqual(createCalls, 1);
  assert.strictEqual(renovada._precioRemarketingResuelto.aplica, true);
  assert.strictEqual(renovada._precioRemarketingResuelto.envio.id, "nuevo");
  assert.ok(instruccionDe(lastMessages).content.includes("20 MXN"));
  assert.ok(!instruccionCierreDe(lastMessages));
  assert.strictEqual(lastMessages[lastMessages.length - 1], instruccionDe(lastMessages));
  assert.strictEqual(renovada.openaiPrompt, prompt);
  assert.strictEqual(JSON.stringify(historial), copiaNueva);
  assertInstruccionesExcluyentes(lastMessages);
  ok("cierre. Un Remarketing nuevo posterior a la compra recupera la oferta");

  seguimientos = [];
  conversiones = [conversionEn("2026-12-03T12:00:00.000Z")];
  createCalls = 0;
  const copiaSinEnvio = JSON.stringify(historial);
  const sinEnvio = configPrecio(prompt, "20 MXN");
  await generarReply(sinEnvio, "A cuánto esta", historial, [], null, ALCANCE);
  assert.strictEqual(createCalls, 1);
  assert.strictEqual(sinEnvio._precioRemarketingResuelto.motivo, "envio_no_confirmado");
  assert.strictEqual(sinEnvio._precioRemarketingResuelto.instruccion, "");
  assert.ok(!instruccionDe(lastMessages));
  assert.ok(!instruccionCierreDe(lastMessages));
  assert.strictEqual(lastMessages[lastMessages.length - 1].content, "A cuánto esta");
  assert.strictEqual(sinEnvio.openaiPrompt, prompt);
  assert.strictEqual(JSON.stringify(historial), copiaSinEnvio);
  ok("cierre. Sin Remarketing confirmado no hay instrucción de cierre");

  createCalls = 0;
  gets = [];
  const copiaVacio = JSON.stringify(historial);
  const vacio = configPrecio(prompt, "   ");
  await generarReply(vacio, "A cuánto esta", historial, [], null, ALCANCE);
  assert.strictEqual(createCalls, 1);
  assert.strictEqual(gets.length, 0);
  assert.strictEqual(vacio.precioRemarketing, "");
  assert.ok(!instruccionCierreDe(lastMessages));
  assert.strictEqual(vacio.openaiPrompt, prompt);
  assert.strictEqual(JSON.stringify(historial), copiaVacio);

  createCalls = 0;
  gets = [];
  const sinCampo = configPrecio(prompt);
  await generarReply(sinCampo, "A cuánto esta", historial, [], null, ALCANCE);
  assert.strictEqual(createCalls, 1);
  assert.strictEqual(gets.length, 0);
  assert.strictEqual(sinCampo.precioRemarketing, "");
  assert.ok(!instruccionCierreDe(lastMessages));
  assert.strictEqual(sinCampo.openaiPrompt, prompt);
  ok("cierre. Campo vacío o sin configurar no consulta ni cierra una oferta");

  seguimientos = [envio()];
  conversiones = [conversionEn("2026-12-03T12:00:00.000Z")];
  fallarLectura = true;
  createCalls = 0;
  const copiaError = JSON.stringify(historial);
  const conError = configPrecio(prompt, "20 MXN");
  await generarReply(conError, "A cuánto esta", historial, [], null, ALCANCE);
  assert.strictEqual(createCalls, 1);
  assert.strictEqual(conError._precioRemarketingResuelto.motivo, "error_consulta");
  assert.strictEqual(conError._precioRemarketingResuelto.instruccion, "");
  assert.ok(!instruccionDe(lastMessages));
  assert.ok(!instruccionCierreDe(lastMessages));
  assert.strictEqual(conError.openaiPrompt, prompt);
  assert.strictEqual(JSON.stringify(historial), copiaError);
  fallarLectura = false;
  ok("cierre. Un error de consulta no inventa el cierre ni una segunda llamada");

  const base = {
    aplica: false,
    motivo: "conversion_no_comparable",
    instruccion: "NO DEBE ENVIARSE",
  };
  const ajenos = [
    "sin_precio",
    "envio_no_confirmado",
    "alcance_incompleto",
    "conversion_no_comparable",
    "envio_sin_fecha",
    "error_consulta",
  ];
  for (const motivo of ajenos) {
    const cfg = configPrecio(prompt, "20 MXN");
    cfg._precioRemarketingResuelto = { ...base, motivo };
    const mensajes = construirMensajesOpenAI(
      cfg,
      "A cuánto esta",
      historial,
      [],
      false,
      null,
      ALCANCE
    );
    assert.ok(!instruccionCierreDe(mensajes), motivo);
    assert.ok(!mensajes.some((m) => m.content === "NO DEBE ENVIARSE"), motivo);
    assert.strictEqual(JSON.stringify(historial), copiaPosterior);
  }

  const soloCierre = configPrecio(prompt, "20 MXN");
  soloCierre._precioRemarketingResuelto = {
    aplica: false,
    motivo: "conversion_posterior",
    instruccion: "Instrucción temporal de cierre de Precio Remarketing\nLa promoción anterior ya terminó.",
  };
  const mensajesCierre = construirMensajesOpenAI(
    soloCierre,
    "A cuánto esta",
    historial,
    [],
    false,
    null,
    ALCANCE
  );
  assert.ok(instruccionCierreDe(mensajesCierre));
  assert.strictEqual(mensajesCierre[mensajesCierre.length - 1], instruccionCierreDe(mensajesCierre));
  assert.ok(!instruccionDe(mensajesCierre));

  const soloOferta = configPrecio(prompt, "20 MXN");
  soloOferta._precioRemarketingResuelto = {
    aplica: true,
    motivo: "oferta_vigente",
    instruccion: "Instrucción temporal de Precio Remarketing\nEl precio del campo Precio Remarketing es el único precio vigente: 20 MXN.",
  };
  const mensajesOferta = construirMensajesOpenAI(
    soloOferta,
    "A cuánto esta",
    historial,
    [],
    false,
    null,
    ALCANCE
  );
  assert.ok(instruccionDe(mensajesOferta));
  assert.ok(!instruccionCierreDe(mensajesOferta));
  assert.strictEqual(mensajesOferta[mensajesOferta.length - 1], instruccionDe(mensajesOferta));
  assert.strictEqual(JSON.stringify(historial), copiaPosterior);
  ok("cierre. La instrucción de cierre solo sale con conversion_posterior");
}

async function testCorteResetbot() {
  instalarMock();
  const alcance = {
    usuarioId: "11111111-1111-4111-8111-111111111111",
    numero: "59170000000",
    conexionWhatsappId: "22222222-2222-4222-8222-222222222222",
    flujoId: "flujo-1",
  };
  const corte = "2026-12-05T00:00:00.000Z";
  const precio = "24 MXN";

  function fila(extra) {
    return {
      id: "env-uuid",
      usuario_id: alcance.usuarioId,
      cliente_numero: alcance.numero,
      conexion_whatsapp_id: alcance.conexionWhatsappId,
      flujo_id: alcance.flujoId,
      familia: "remarketing",
      estado: "enviado",
      enviado_en: "2026-12-06T12:00:00.000Z",
      meta_message_id: "wamid.nuevo",
      ...extra,
    };
  }

  function marca(startedAt) {
    return {
      id: "marca-1",
      usuario_id: alcance.usuarioId,
      conexion_whatsapp_id: alcance.conexionWhatsappId,
      cliente_numero: alcance.numero,
      flujo_id: null,
      current_node_id: "resetbot",
      status: "cancelled",
      started_at: startedAt,
    };
  }

  async function decidirEnVivo(filas, convs) {
    seguimientos = filas.map((row) => ({ ...row }));
    conversiones = convs || [];
    gets = [];
    const antes = JSON.stringify(seguimientos);
    const decision = await resolverCondicionPrecioRemarketing({
      precio,
      ...alcance,
    });
    assert.strictEqual(JSON.stringify(seguimientos), antes);
    return decision;
  }

  marcasResetbot = [marca(corte)];
  const anterior = await decidirEnVivo([
    fila({
      id: "viejo",
      enviado_en: "2026-12-01T00:00:00.000Z",
      meta_message_id: "wamid.viejo",
    }),
  ]);
  assert.strictEqual(anterior.aplica, false);
  assert.strictEqual(anterior.instruccion, "");
  assert.ok(consultasSeguimiento()[0].includes("enviado_en=gt."));
  assert.ok(consultasSeguimiento()[0].includes("meta_message_id=not.is.null"));
  assert.ok(
    gets.some(
      (url) =>
        url.includes("/flow_sessions") && url.includes("current_node_id=eq.resetbot")
    )
  );

  const igual = await decidirEnVivo([
    fila({ id: "igual", enviado_en: corte, meta_message_id: "wamid.igual" }),
  ]);
  assert.strictEqual(igual.aplica, false);
  assert.strictEqual(igual.instruccion, "");

  const posterior = await decidirEnVivo([
    fila({
      id: "viejo",
      enviado_en: "2026-12-01T00:00:00.000Z",
      meta_message_id: "wamid.viejo",
    }),
    fila({ id: "nuevo", enviado_en: "2026-12-06T12:00:00.000Z" }),
  ]);
  assert.strictEqual(posterior.aplica, true);
  assert.strictEqual(posterior.motivo, "oferta_vigente");
  assert.strictEqual(posterior.envio.id, "nuevo");
  assert.ok(posterior.instruccion.includes("24 MXN"));

  for (const estado of ["pendiente", "procesando", "cancelado", "fallido"]) {
    const decision = await decidirEnVivo([
      fila({
        id: estado,
        estado,
        enviado_en: "2026-12-06T12:00:00.000Z",
      }),
    ]);
    assert.strictEqual(decision.aplica, false, estado);
    assert.strictEqual(decision.instruccion, "", estado);
  }

  const sinFecha = await decidirEnVivo([
    fila({ id: "sin-fecha", enviado_en: null, meta_message_id: "wamid.sin" }),
  ]);
  assert.strictEqual(sinFecha.aplica, false);
  assert.strictEqual(sinFecha.instruccion, "");

  const sinMeta = await decidirEnVivo([
    fila({
      id: "sin-meta",
      meta_message_id: null,
      enviado_en: "2026-12-06T12:00:00.000Z",
    }),
  ]);
  assert.strictEqual(sinMeta.aplica, false);
  assert.strictEqual(sinMeta.instruccion, "");

  const cerrada = await decidirEnVivo(
    [fila({ id: "nuevo", enviado_en: "2026-12-06T12:00:00.000Z" })],
    [
      {
        id: "c-nueva",
        usuario_id: alcance.usuarioId,
        cliente_numero: alcance.numero,
        conexion_whatsapp_id: alcance.conexionWhatsappId,
        creado_en: "2026-12-07T12:00:00.000Z",
      },
    ]
  );
  assert.strictEqual(cerrada.aplica, false);
  assert.strictEqual(cerrada.motivo, "conversion_posterior");
  assert.ok(cerrada.instruccion.includes("cierre de Precio Remarketing"));

  const ajeno = await decidirEnVivo([
    fila({ id: "otro-cliente", cliente_numero: "59171111111" }),
    fila({
      id: "otra-conexion",
      conexion_whatsapp_id: "33333333-3333-4333-8333-333333333333",
    }),
    fila({ id: "otro-flujo", flujo_id: "flujo-9" }),
  ]);
  assert.strictEqual(ajeno.aplica, false);
  assert.strictEqual(ajeno.instruccion, "");

  marcasResetbot = [];
  const sinMarca = await decidirEnVivo([
    fila({
      id: "historico",
      enviado_en: "2026-12-01T00:00:00.000Z",
      meta_message_id: "wamid.historico",
    }),
  ]);
  assert.strictEqual(sinMarca.aplica, true);
  assert.strictEqual(sinMarca.motivo, "oferta_vigente");
  assert.ok(!consultasSeguimiento()[0].includes("enviado_en=gt."));

  marcasResetbot = [marca(corte)];
  seguimientos = [
    fila({
      id: "viejo",
      enviado_en: "2026-12-01T00:00:00.000Z",
      meta_message_id: "wamid.viejo",
    }),
  ];
  const historial = [{ role: "user", text: "precio?" }];
  const copia = JSON.stringify(historial);
  const cfgAntes = parseOpenAIAgentFromNodo(
    nodoOpenAI({ version: 1, openaiPrompt: PROMPT, precioRemarketing: precio })
  );
  await generarReply(cfgAntes, "¿cuánto cuesta?", historial, [], null, alcance);
  assert.ok(!instruccionDe(lastMessages));
  assert.strictEqual(cfgAntes.openaiPrompt, PROMPT);
  assert.strictEqual(JSON.stringify(historial), copia);

  seguimientos = [fila({ id: "nuevo", enviado_en: "2026-12-06T12:00:00.000Z" })];
  const cfgDespues = parseOpenAIAgentFromNodo(
    nodoOpenAI({ version: 1, openaiPrompt: PROMPT, precioRemarketing: precio })
  );
  await generarReply(cfgDespues, "¿cuánto cuesta?", historial, [], null, alcance);
  assert.ok(instruccionDe(lastMessages).content.includes("24 MXN"));
  assert.strictEqual(cfgDespues.openaiPrompt, PROMPT);
  assert.strictEqual(JSON.stringify(historial), copia);

  ok("resetbot. Un envío anterior no activa el precio; uno posterior confirmado sí");
}

function sesionCiclo(alcance, extra) {
  return {
    id: "ses-1",
    usuario_id: alcance.usuarioId,
    conexion_whatsapp_id: alcance.conexionWhatsappId,
    cliente_numero: alcance.numero,
    flujo_id: alcance.flujoId,
    current_node_id: "nodo_inicio",
    status: "active",
    started_at: "2026-12-01T10:00:00.000Z",
    expires_at: "2026-12-02T10:00:00.000Z",
    ...extra,
  };
}

function filaEnvio(alcance, extra) {
  return {
    id: "env-1",
    usuario_id: alcance.usuarioId,
    cliente_numero: alcance.numero,
    conexion_whatsapp_id: alcance.conexionWhatsappId,
    flujo_id: alcance.flujoId,
    familia: "remarketing",
    estado: "enviado",
    enviado_en: "2026-12-01T12:00:00.000Z",
    meta_message_id: "wamid.ciclo",
    ...extra,
  };
}

function corteConsultado(url) {
  const match = String(url).match(/enviado_en=gt\.([^&]+)/);
  return match ? decodeURIComponent(match[1]) : null;
}

async function testCorteExpiracion() {
  instalarMock();
  const alcance = {
    usuarioId: "11111111-1111-4111-8111-111111111111",
    numero: "59170000000",
    conexionWhatsappId: "22222222-2222-4222-8222-222222222222",
    flujoId: "33333333-3333-4333-8333-333333333333",
  };
  const precio = "24 MXN";
  const otroFlujo = "44444444-4444-4444-8444-444444444444";
  const otraConexion = "55555555-5555-4555-8555-555555555555";
  const otroNumero = "59171111111";

  function marca(startedAt) {
    return {
      id: "marca-1",
      usuario_id: alcance.usuarioId,
      conexion_whatsapp_id: alcance.conexionWhatsappId,
      cliente_numero: alcance.numero,
      flujo_id: null,
      current_node_id: "resetbot",
      status: "cancelled",
      started_at: startedAt,
    };
  }

  async function decidirEnVivo(filas, convs) {
    seguimientos = filas.map((row) => ({ ...row }));
    conversiones = convs || [];
    gets = [];
    configsGet = [];
    patches = [];
    const antes = JSON.stringify(seguimientos);
    const decision = await resolverCondicionPrecioRemarketing({
      precio,
      ...alcance,
    });
    assert.strictEqual(JSON.stringify(seguimientos), antes);
    assert.strictEqual(patches.length, 0);
    return decision;
  }

  function consultaCiclo() {
    return gets.filter(
      (url) =>
        url.includes("/flow_sessions") &&
        url.includes("flujo_id=eq.") &&
        !url.includes("current_node_id=eq.resetbot")
    );
  }

  function assertClavesSesion(url) {
    assert.ok(url);
    assert.ok(url.includes(`usuario_id=eq.${encodeURIComponent(alcance.usuarioId)}`));
    assert.ok(
      url.includes(`conexion_whatsapp_id=eq.${encodeURIComponent(alcance.conexionWhatsappId)}`)
    );
    assert.ok(url.includes(`cliente_numero=eq.${encodeURIComponent(alcance.numero)}`));
    assert.ok(url.includes(`flujo_id=eq.${encodeURIComponent(alcance.flujoId)}`));
    assert.ok(url.includes("limit=1"));
    assert.ok(!url.includes("limit=20"));
    assert.ok(!url.includes("current_node_id=eq.resetbot"));
    assert.ok(!url.includes("flujo_id=is.null"));
  }

  function assertConsultaExpiracion() {
    const url = consultaCiclo().find((item) => item.includes("status=eq.expired"));
    assertClavesSesion(url);
    assert.ok(url.includes("expires_at=not.is.null"));
    assert.ok(url.includes("order=expires_at.desc,started_at.desc"));
    assert.ok(url.includes("status,started_at,expires_at"));
    assert.strictEqual(configsGet[gets.indexOf(url)].timeout, 2000);
    return url;
  }

  function assertConsultaPosterior(expiresAtIso) {
    const url = consultaCiclo().find((item) => item.includes("started_at=gt."));
    assertClavesSesion(url);
    assert.ok(url.includes("order=started_at.asc"));
    assert.ok(!url.includes("status=eq."));
    const gt = decodeURIComponent(url.match(/started_at=gt\.([^&]+)/)[1]);
    assert.strictEqual(gt, expiresAtIso);
    assert.strictEqual(configsGet[gets.indexOf(url)].timeout, 2000);
    return url;
  }

  sesionesCiclo = [
    sesionCiclo(alcance, {
      id: "ciclo-original",
      status: "active",
      started_at: "2026-12-01T10:00:00.000Z",
      expires_at: "2026-12-02T10:00:00.000Z",
    }),
  ];
  const original = filaEnvio(alcance, { id: "rm-original" });
  const enCiclo = await decidirEnVivo([original]);
  assert.strictEqual(enCiclo.aplica, true);
  assert.strictEqual(enCiclo.motivo, "oferta_vigente");
  assert.strictEqual(enCiclo.envio.id, "rm-original");
  assert.ok(enCiclo.instruccion.includes("24 MXN"));
  assertConsultaExpiracion();
  assert.strictEqual(consultaCiclo().some((url) => url.includes("started_at=gt.")), false);
  assert.ok(!consultasSeguimiento()[0].includes("enviado_en=gt."));
  assert.strictEqual(seguimientos[0].estado, "enviado");
  assert.strictEqual(seguimientos[0].meta_message_id, "wamid.ciclo");
  ok("1. Remarketing enviado en el ciclo original activa el precio promocional");

  sesionesCiclo = [
    sesionCiclo(alcance, {
      id: "ciclo-expirado",
      status: "expired",
      started_at: "2026-12-01T10:00:00.000Z",
      expires_at: "2026-12-02T10:00:00.000Z",
      current_node_id: "nodo_rm",
    }),
    sesionCiclo(alcance, {
      id: "ciclo-nuevo",
      status: "active",
      started_at: "2026-12-03T10:00:00.000Z",
      expires_at: "2026-12-04T10:00:00.000Z",
    }),
  ];
  const viejo = filaEnvio(alcance, {
    id: "rm-viejo",
    enviado_en: "2026-12-01T12:00:00.000Z",
    meta_message_id: "wamid.viejo",
  });
  const nuevoCiclo = await decidirEnVivo([viejo]);
  assert.strictEqual(nuevoCiclo.aplica, false);
  assert.strictEqual(nuevoCiclo.motivo, "envio_no_confirmado");
  assert.strictEqual(nuevoCiclo.instruccion, "");
  assert.strictEqual(
    corteConsultado(consultasSeguimiento()[0]),
    "2026-12-03T10:00:00.000Z"
  );
  assert.ok(consultasSeguimiento()[0].includes("familia=eq.remarketing"));
  assert.ok(consultasSeguimiento()[0].includes("estado=eq.enviado"));
  assert.ok(consultasSeguimiento()[0].includes("meta_message_id=not.is.null"));
  assertConsultaExpiracion();
  assertConsultaPosterior("2026-12-02T10:00:00.000Z");
  ok("2. Expiración y ciclo nuevo: el Remarketing anterior no activa el precio");

  assert.strictEqual(seguimientos[0].id, "rm-viejo");
  assert.strictEqual(seguimientos[0].estado, "enviado");
  assert.strictEqual(seguimientos[0].meta_message_id, "wamid.viejo");
  assert.strictEqual(seguimientos[0].enviado_en, "2026-12-01T12:00:00.000Z");
  assert.strictEqual(patches.length, 0);
  ok("3. El envío antiguo sigue conservado");

  const confirmado = await decidirEnVivo([
    viejo,
    filaEnvio(alcance, {
      id: "rm-nuevo",
      enviado_en: "2026-12-03T12:00:00.000Z",
      meta_message_id: "wamid.nuevo",
    }),
  ]);
  assert.strictEqual(confirmado.aplica, true);
  assert.strictEqual(confirmado.motivo, "oferta_vigente");
  assert.strictEqual(confirmado.envio.id, "rm-nuevo");
  assert.ok(confirmado.instruccion.includes("24 MXN"));
  assert.strictEqual(seguimientos.find((row) => row.id === "rm-viejo").estado, "enviado");
  ok("4. Un Remarketing confirmado después del ciclo nuevo activa el precio");

  const enHueco = await decidirEnVivo([
    filaEnvio(alcance, {
      id: "rm-hueco",
      enviado_en: "2026-12-02T18:00:00.000Z",
      meta_message_id: "wamid.hueco",
    }),
  ]);
  assert.strictEqual(enHueco.aplica, false);
  assert.strictEqual(enHueco.motivo, "envio_no_confirmado");
  assert.strictEqual(enHueco.instruccion, "");
  assert.strictEqual(
    corteConsultado(consultasSeguimiento()[0]),
    "2026-12-03T10:00:00.000Z"
  );
  assert.notStrictEqual(corteConsultado(consultasSeguimiento()[0]), "2026-12-02T10:00:00.000Z");
  assert.strictEqual(seguimientos[0].estado, "enviado");
  ok("5. Un envío entre la expiración y el inicio del ciclo nuevo no activa el precio");

  sesionesCiclo = [
    sesionCiclo(alcance, {
      id: "solo-expirada",
      status: "expired",
      started_at: "2026-12-01T10:00:00.000Z",
      expires_at: "2026-12-02T10:00:00.000Z",
    }),
  ];
  const antesDelReingreso = await decidirEnVivo([
    filaEnvio(alcance, {
      id: "rm-antes-de-reingresar",
      enviado_en: "2026-12-01T12:00:00.000Z",
      meta_message_id: "wamid.antes-de-reingresar",
    }),
  ]);
  assert.strictEqual(antesDelReingreso.aplica, false);
  assert.strictEqual(antesDelReingreso.motivo, "envio_no_confirmado");
  assert.strictEqual(antesDelReingreso.instruccion, "");
  assert.strictEqual(
    corteConsultado(consultasSeguimiento()[0]),
    "2026-12-02T10:00:00.000Z"
  );
  assertConsultaPosterior("2026-12-02T10:00:00.000Z");
  assert.strictEqual(seguimientos[0].estado, "enviado");
  assert.strictEqual(
    corteDeCicloTrasExpiracion(sesionesCiclo, alcance).corteMs,
    Date.parse("2026-12-02T10:00:00.000Z")
  );
  const igualAExpires = await decidirEnVivo([
    filaEnvio(alcance, {
      id: "rm-igual-expires",
      enviado_en: "2026-12-02T10:00:00.000Z",
      meta_message_id: "wamid.igual-expires",
    }),
  ]);
  assert.strictEqual(igualAExpires.aplica, false);
  assert.strictEqual(igualAExpires.motivo, "envio_no_confirmado");
  ok("5c. Sin sesión posterior el piso es expires_at y el envío anterior no habilita el precio");

  sesionesCiclo = [
    sesionCiclo(alcance, {
      id: "c1-expired",
      status: "expired",
      started_at: "2026-12-01T10:00:00.000Z",
      expires_at: "2026-12-02T10:00:00.000Z",
    }),
    sesionCiclo(alcance, {
      id: "c2-finished",
      status: "finished",
      started_at: "2026-12-03T10:00:00.000Z",
      expires_at: "2026-12-04T10:00:00.000Z",
    }),
    sesionCiclo(alcance, {
      id: "c3-active",
      status: "active",
      started_at: "2026-12-05T10:00:00.000Z",
      expires_at: "2026-12-06T10:00:00.000Z",
    }),
  ];
  const trasFinishedPermanente = await decidirEnVivo([
    filaEnvio(alcance, {
      id: "rm-ciclo-1",
      enviado_en: "2026-12-01T12:00:00.000Z",
      meta_message_id: "wamid.ciclo-1",
    }),
  ]);
  assert.strictEqual(trasFinishedPermanente.aplica, false);
  assert.strictEqual(trasFinishedPermanente.motivo, "envio_no_confirmado");
  assert.strictEqual(trasFinishedPermanente.instruccion, "");
  assert.strictEqual(corteConsultado(consultasSeguimiento()[0]), "2026-12-03T10:00:00.000Z");
  assertConsultaPosterior("2026-12-02T10:00:00.000Z");
  assert.strictEqual(seguimientos[0].estado, "enviado");
  assert.strictEqual(seguimientos[0].meta_message_id, "wamid.ciclo-1");
  assert.strictEqual(
    corteDeCicloTrasExpiracion(sesionesCiclo, alcance).corteMs,
    Date.parse("2026-12-03T10:00:00.000Z")
  );
  ok("3-4. Ciclo 2 finished y ciclo 3 active no reactivan el Remarketing del ciclo 1");

  const promoEnCiclo3 = await decidirEnVivo([
    filaEnvio(alcance, {
      id: "rm-ciclo-1",
      enviado_en: "2026-12-01T12:00:00.000Z",
      meta_message_id: "wamid.ciclo-1",
    }),
    filaEnvio(alcance, {
      id: "rm-ciclo-2",
      enviado_en: "2026-12-03T12:00:00.000Z",
      meta_message_id: "wamid.ciclo-2",
    }),
  ]);
  assert.strictEqual(promoEnCiclo3.aplica, true);
  assert.strictEqual(promoEnCiclo3.motivo, "oferta_vigente");
  assert.strictEqual(promoEnCiclo3.envio.id, "rm-ciclo-2");
  assert.ok(promoEnCiclo3.instruccion.includes("24 MXN"));
  assert.strictEqual(seguimientos.find((row) => row.id === "rm-ciclo-1").estado, "enviado");
  ok("5b. Un Remarketing posterior al corte del ciclo 2 activa el precio en el ciclo 3");

  sesionesCiclo = [
    sesionCiclo(alcance, {
      id: "ciclo-finished",
      status: "finished",
      started_at: "2026-12-01T10:00:00.000Z",
      expires_at: "2026-12-02T10:00:00.000Z",
    }),
    sesionCiclo(alcance, {
      id: "ciclo-reingreso",
      status: "active",
      started_at: "2026-12-05T10:00:00.000Z",
      expires_at: "2026-12-06T10:00:00.000Z",
    }),
  ];
  const trasFinished = await decidirEnVivo([
    filaEnvio(alcance, {
      id: "rm-finished",
      enviado_en: "2026-12-01T12:00:00.000Z",
      meta_message_id: "wamid.finished",
    }),
  ]);
  assert.strictEqual(trasFinished.aplica, true);
  assert.strictEqual(trasFinished.motivo, "oferta_vigente");
  assert.strictEqual(trasFinished.envio.id, "rm-finished");
  assert.ok(!consultasSeguimiento()[0].includes("enviado_en=gt."));
  assert.strictEqual(consultaCiclo().some((url) => url.includes("started_at=gt.")), false);
  assert.strictEqual(
    corteDeCicloTrasExpiracion(sesionesCiclo, alcance).corteMs,
    null
  );
  ok("6. Reingreso después de finished, sin expiración, conserva el precio");

  sesionesCiclo = [];
  marcasResetbot = [marca("2026-12-05T00:00:00.000Z")];
  const trasReset = await decidirEnVivo([
    filaEnvio(alcance, {
      id: "rm-antes-reset",
      enviado_en: "2026-12-01T12:00:00.000Z",
      meta_message_id: "wamid.antes-reset",
    }),
  ]);
  assert.strictEqual(trasReset.aplica, false);
  assert.strictEqual(trasReset.motivo, "envio_no_confirmado");
  assert.strictEqual(trasReset.instruccion, "");
  assert.strictEqual(corteConsultado(consultasSeguimiento()[0]), "2026-12-05T00:00:00.000Z");
  assert.ok(
    gets.some(
      (url) =>
        url.includes("/flow_sessions") && url.includes("current_node_id=eq.resetbot")
    )
  );
  ok("7. RESETBOT posterior al envío deja el precio normal");

  const despuesReset = await decidirEnVivo([
    filaEnvio(alcance, {
      id: "rm-despues-reset",
      enviado_en: "2026-12-06T12:00:00.000Z",
      meta_message_id: "wamid.despues-reset",
    }),
  ]);
  assert.strictEqual(despuesReset.aplica, true);
  assert.strictEqual(despuesReset.motivo, "oferta_vigente");
  assert.strictEqual(despuesReset.envio.id, "rm-despues-reset");
  assert.ok(despuesReset.instruccion.includes("24 MXN"));
  ok("8. RESETBOT y un envío confirmado posterior activan el precio");

  sesionesCiclo = [
    sesionCiclo(alcance, {
      id: "ciclo-expirado",
      status: "expired",
      started_at: "2026-12-01T10:00:00.000Z",
      expires_at: "2026-12-02T10:00:00.000Z",
    }),
    sesionCiclo(alcance, {
      id: "ciclo-nuevo",
      status: "active",
      started_at: "2026-12-03T10:00:00.000Z",
      expires_at: "2026-12-04T10:00:00.000Z",
    }),
  ];
  marcasResetbot = [marca("2026-12-03T18:00:00.000Z")];
  const entreCortes = await decidirEnVivo([
    filaEnvio(alcance, {
      id: "rm-entre-cortes",
      enviado_en: "2026-12-03T12:00:00.000Z",
      meta_message_id: "wamid.entre",
    }),
  ]);
  assert.strictEqual(entreCortes.aplica, false);
  assert.strictEqual(corteConsultado(consultasSeguimiento()[0]), "2026-12-03T18:00:00.000Z");
  const trasAmbos = await decidirEnVivo([
    filaEnvio(alcance, {
      id: "rm-tras-ambos",
      enviado_en: "2026-12-03T19:00:00.000Z",
      meta_message_id: "wamid.ambos",
    }),
  ]);
  assert.strictEqual(trasAmbos.aplica, true);
  assert.strictEqual(trasAmbos.envio.id, "rm-tras-ambos");
  ok("7-8. El corte efectivo es el más reciente entre RESETBOT y el ciclo nuevo");

  marcasResetbot = [];
  const cerrada = await decidirEnVivo(
    [
      filaEnvio(alcance, {
        id: "rm-vigente",
        enviado_en: "2026-12-03T12:00:00.000Z",
        meta_message_id: "wamid.vigente",
      }),
    ],
    [
      {
        id: "compra-nueva",
        usuario_id: alcance.usuarioId,
        cliente_numero: alcance.numero,
        conexion_whatsapp_id: alcance.conexionWhatsappId,
        flujo_id: "otro-flujo-compra",
        creado_en: "2026-12-03T15:00:00.000Z",
      },
    ]
  );
  assert.strictEqual(cerrada.aplica, false);
  assert.strictEqual(cerrada.motivo, "conversion_posterior");
  assert.ok(cerrada.instruccion.includes("cierre de Precio Remarketing"));
  assert.strictEqual(seguimientos[0].estado, "enviado");
  ok("9. Una compra posterior al envío vigente cierra la oferta");

  sesionesCiclo = [
    sesionCiclo(alcance, {
      id: "ciclo-propio",
      status: "active",
      started_at: "2026-12-01T10:00:00.000Z",
    }),
    sesionCiclo(alcance, {
      id: "expirado-ajeno",
      flujo_id: otroFlujo,
      status: "expired",
      started_at: "2026-12-01T09:00:00.000Z",
      expires_at: "2026-12-01T11:00:00.000Z",
    }),
    sesionCiclo(alcance, {
      id: "activo-ajeno",
      flujo_id: otroFlujo,
      status: "active",
      started_at: "2026-12-06T10:00:00.000Z",
      expires_at: "2026-12-07T10:00:00.000Z",
    }),
  ];
  const otroFlujoDecision = await decidirEnVivo([
    filaEnvio(alcance, { id: "rm-propio", meta_message_id: "wamid.propio" }),
    filaEnvio(alcance, {
      id: "rm-otro-flujo",
      flujo_id: otroFlujo,
      enviado_en: "2026-12-06T12:00:00.000Z",
      meta_message_id: "wamid.otro-flujo",
    }),
  ]);
  assert.strictEqual(otroFlujoDecision.aplica, true);
  assert.strictEqual(otroFlujoDecision.envio.id, "rm-propio");
  assert.ok(!consultasSeguimiento()[0].includes("enviado_en=gt."));
  assert.ok(
    consultaCiclo()[0].includes(`flujo_id=eq.${encodeURIComponent(alcance.flujoId)}`)
  );
  assert.ok(!consultaCiclo()[0].includes(`flujo_id=eq.${encodeURIComponent(otroFlujo)}`));
  ok("10. Otro flujo no hereda el corte");

  sesionesCiclo = [
    sesionCiclo(alcance, {
      id: "ciclo-propio",
      status: "active",
      started_at: "2026-12-01T10:00:00.000Z",
    }),
    sesionCiclo(alcance, {
      id: "expirado-otro-cliente",
      cliente_numero: otroNumero,
      status: "expired",
      started_at: "2026-12-01T09:00:00.000Z",
      expires_at: "2026-12-01T11:00:00.000Z",
    }),
    sesionCiclo(alcance, {
      id: "activo-otro-cliente",
      cliente_numero: otroNumero,
      status: "active",
      started_at: "2026-12-06T10:00:00.000Z",
    }),
    sesionCiclo(alcance, {
      id: "expirado-otra-conexion",
      conexion_whatsapp_id: otraConexion,
      status: "expired",
      started_at: "2026-12-01T09:00:00.000Z",
      expires_at: "2026-12-01T11:00:00.000Z",
    }),
    sesionCiclo(alcance, {
      id: "activo-otra-conexion",
      conexion_whatsapp_id: otraConexion,
      status: "active",
      started_at: "2026-12-06T10:00:00.000Z",
    }),
  ];
  const ajenos = await decidirEnVivo([
    filaEnvio(alcance, { id: "rm-propio", meta_message_id: "wamid.propio" }),
  ]);
  assert.strictEqual(ajenos.aplica, true);
  assert.strictEqual(ajenos.envio.id, "rm-propio");
  assert.ok(!consultasSeguimiento()[0].includes("enviado_en=gt."));
  const urlAjenos = assertConsultaExpiracion();
  assert.ok(!urlAjenos.includes(`cliente_numero=eq.${encodeURIComponent(otroNumero)}`));
  assert.ok(!urlAjenos.includes(`conexion_whatsapp_id=eq.${encodeURIComponent(otraConexion)}`));
  ok("11. Otro cliente y otra conexión no heredan el corte");

  sesionesCiclo = [
    sesionCiclo(alcance, {
      id: "exp-1",
      status: "expired",
      started_at: "2026-12-01T10:00:00.000Z",
      expires_at: "2026-12-02T10:00:00.000Z",
    }),
    sesionCiclo(alcance, {
      id: "exp-2",
      status: "expired",
      started_at: "2026-12-03T10:00:00.000Z",
      expires_at: "2026-12-04T10:00:00.000Z",
    }),
    sesionCiclo(alcance, {
      id: "ciclo-3",
      status: "active",
      started_at: "2026-12-05T10:00:00.000Z",
      expires_at: "2026-12-06T10:00:00.000Z",
    }),
  ];
  const tercerCiclo = await decidirEnVivo([
    filaEnvio(alcance, {
      id: "rm-primero",
      enviado_en: "2026-12-01T12:00:00.000Z",
      meta_message_id: "wamid.primero",
    }),
    filaEnvio(alcance, {
      id: "rm-intermedio",
      enviado_en: "2026-12-03T15:00:00.000Z",
      meta_message_id: "wamid.intermedio",
    }),
  ]);
  assert.strictEqual(tercerCiclo.aplica, false);
  assert.strictEqual(tercerCiclo.motivo, "envio_no_confirmado");
  assert.strictEqual(corteConsultado(consultasSeguimiento()[0]), "2026-12-05T10:00:00.000Z");
  assert.strictEqual(seguimientos.find((row) => row.id === "rm-intermedio").estado, "enviado");
  const tercerConNuevo = await decidirEnVivo([
    filaEnvio(alcance, {
      id: "rm-intermedio",
      enviado_en: "2026-12-03T15:00:00.000Z",
      meta_message_id: "wamid.intermedio",
    }),
    filaEnvio(alcance, {
      id: "rm-tercero",
      enviado_en: "2026-12-05T12:00:00.000Z",
      meta_message_id: "wamid.tercero",
    }),
  ]);
  assert.strictEqual(tercerConNuevo.aplica, true);
  assert.strictEqual(tercerConNuevo.envio.id, "rm-tercero");
  assertConsultaPosterior("2026-12-04T10:00:00.000Z");
  ok("12. Dos expiraciones: el envío del ciclo intermedio no activa el tercero");

  const muchas = [];
  for (let i = 0; i < 22; i += 1) {
    muchas.push(
      sesionCiclo(alcance, {
        id: "exp-" + i,
        status: "expired",
        started_at: new Date(Date.UTC(2026, 0, 1 + i, 10)).toISOString(),
        expires_at: new Date(Date.UTC(2026, 0, 2 + i, 10)).toISOString(),
      })
    );
  }
  const ultimaExpiracion = "2026-01-23T10:00:00.000Z";
  const inicioTrasVeintiuna = "2026-01-24T10:00:00.000Z";
  muchas.push(
    sesionCiclo(alcance, {
      id: "ciclo-tras-veintiuna",
      status: "active",
      started_at: inicioTrasVeintiuna,
      expires_at: "2026-01-25T10:00:00.000Z",
    })
  );
  sesionesCiclo = muchas;
  const conHistorialLargo = await decidirEnVivo([
    filaEnvio(alcance, {
      id: "rm-antes-de-veinte",
      enviado_en: "2026-01-22T12:00:00.000Z",
      meta_message_id: "wamid.antes-de-veinte",
    }),
  ]);
  assert.strictEqual(conHistorialLargo.aplica, false);
  assert.strictEqual(corteConsultado(consultasSeguimiento()[0]), inicioTrasVeintiuna);
  assertConsultaPosterior(ultimaExpiracion);
  assert.ok(!consultaCiclo().some((url) => url.includes("limit=20")));
  const despuesDelPiso = await decidirEnVivo([
    filaEnvio(alcance, {
      id: "rm-despues-del-piso",
      enviado_en: "2026-01-24T12:00:00.000Z",
      meta_message_id: "wamid.despues-del-piso",
    }),
  ]);
  assert.strictEqual(despuesDelPiso.aplica, true);
  assert.strictEqual(despuesDelPiso.envio.id, "rm-despues-del-piso");
  ok("9. Más de 20 sesiones no ocultan la última expiración ni el primer ciclo posterior");

  sesionesCiclo = [
    sesionCiclo(alcance, {
      id: "marca-cancelada",
      flujo_id: alcance.flujoId,
      status: "cancelled",
      current_node_id: "resetbot",
      started_at: "2026-12-04T10:00:00.000Z",
      expires_at: null,
    }),
    sesionCiclo(alcance, {
      id: "ciclo-tras-cancel",
      status: "active",
      current_node_id: "nodo_inicio",
      started_at: "2026-12-04T11:00:00.000Z",
      expires_at: "2026-12-05T11:00:00.000Z",
    }),
    {
      id: "marca-sin-flujo",
      usuario_id: alcance.usuarioId,
      conexion_whatsapp_id: alcance.conexionWhatsappId,
      cliente_numero: alcance.numero,
      flujo_id: null,
      current_node_id: "resetbot",
      status: "cancelled",
      started_at: "2026-12-04T10:30:00.000Z",
      expires_at: null,
    },
  ];
  marcasResetbot = [];
  const noEsExpiracion = await decidirEnVivo([
    filaEnvio(alcance, {
      id: "rm-previo",
      enviado_en: "2026-12-01T12:00:00.000Z",
      meta_message_id: "wamid.previo",
    }),
  ]);
  assert.strictEqual(noEsExpiracion.aplica, true);
  assert.strictEqual(noEsExpiracion.motivo, "oferta_vigente");
  assert.ok(!consultasSeguimiento()[0].includes("enviado_en=gt."));
  assert.strictEqual(corteDeCicloTrasExpiracion(sesionesCiclo, alcance).corteMs, null);
  ok("13. Una sesión cancelled de RESETBOT no se toma como expiración");

  sesionesCiclo = [
    sesionCiclo(alcance, {
      id: "ciclo-original",
      status: "active",
      started_at: "2026-12-01T10:00:00.000Z",
    }),
  ];
  marcasResetbot = [];
  fallarLecturaSesiones = true;
  const avisos = [];
  const warn = console.warn;
  console.warn = (...args) => {
    avisos.push(args.map((item) => String(item && item.message ? item.message : item)).join(" "));
  };
  let fallida;
  try {
    fallida = await decidirEnVivo([
      filaEnvio(alcance, {
        id: "rm-sin-validar",
        enviado_en: "2026-12-01T12:00:00.000Z",
        meta_message_id: "wamid.sin-validar",
      }),
    ]);
  } finally {
    console.warn = warn;
    fallarLecturaSesiones = false;
  }
  assert.strictEqual(fallida.aplica, false);
  assert.strictEqual(fallida.motivo, "error_consulta");
  assert.strictEqual(fallida.instruccion, "");
  assert.strictEqual(consultasSeguimiento().length, 0);
  assert.strictEqual(seguimientos[0].estado, "enviado");
  assert.strictEqual(seguimientos[0].meta_message_id, "wamid.sin-validar");
  assert.ok(
    avisos.some((texto) =>
      texto.includes("no se pudo leer la última expiración en flow_sessions")
    )
  );
  assert.strictEqual(consultaCiclo().some((url) => url.includes("started_at=gt.")), false);
  ok("14. Si falla la consulta de la última expiración no se concede la promoción");

  sesionesCiclo = [
    sesionCiclo(alcance, {
      id: "exp-para-fallo",
      status: "expired",
      started_at: "2026-12-01T10:00:00.000Z",
      expires_at: "2026-12-02T10:00:00.000Z",
    }),
    sesionCiclo(alcance, {
      id: "posterior-para-fallo",
      status: "finished",
      started_at: "2026-12-03T10:00:00.000Z",
      expires_at: "2026-12-04T10:00:00.000Z",
    }),
  ];
  fallarLecturaSesiones = "posterior";
  const avisosPosteriores = [];
  console.warn = (...args) => {
    avisosPosteriores.push(
      args.map((item) => String(item && item.message ? item.message : item)).join(" ")
    );
  };
  let anteriorAlPiso;
  let posteriorAlPiso;
  try {
    anteriorAlPiso = await decidirEnVivo([
      filaEnvio(alcance, {
        id: "rm-anterior-al-piso-seguro",
        enviado_en: "2026-12-01T12:00:00.000Z",
        meta_message_id: "wamid.anterior-al-piso-seguro",
      }),
    ]);
    posteriorAlPiso = await decidirEnVivo([
      filaEnvio(alcance, {
        id: "rm-posterior-al-piso-seguro",
        enviado_en: "2026-12-02T12:00:00.000Z",
        meta_message_id: "wamid.posterior-al-piso-seguro",
      }),
    ]);
  } finally {
    console.warn = warn;
    fallarLecturaSesiones = false;
  }
  assert.strictEqual(anteriorAlPiso.aplica, false);
  assert.strictEqual(anteriorAlPiso.motivo, "envio_no_confirmado");
  assert.strictEqual(anteriorAlPiso.instruccion, "");
  assert.strictEqual(
    corteConsultado(consultasSeguimiento()[0]),
    "2026-12-02T10:00:00.000Z"
  );
  assert.strictEqual(posteriorAlPiso.aplica, true);
  assert.strictEqual(posteriorAlPiso.motivo, "oferta_vigente");
  assert.strictEqual(posteriorAlPiso.envio.id, "rm-posterior-al-piso-seguro");
  assert.strictEqual(seguimientos[0].estado, "enviado");
  assert.ok(consultaCiclo().some((url) => url.includes("status=eq.expired")));
  assert.ok(consultaCiclo().some((url) => url.includes("started_at=gt.")));
  assert.ok(
    avisosPosteriores.some((texto) =>
      texto.includes("no se pudo leer la primera sesión posterior a la expiración")
    )
  );
  assert.ok(
    avisosPosteriores.some((texto) => texto.includes("se usa expires_at como piso"))
  );
  ok("14b. Si falla la consulta de la sesión posterior el piso seguro es expires_at");

  sesionesCiclo = [
    sesionCiclo(alcance, {
      id: "exp-ilegible",
      status: "expired",
      started_at: "2026-12-01T10:00:00.000Z",
      expires_at: "fecha-ilegible",
    }),
  ];
  const avisosIlegible = [];
  console.warn = (...args) => {
    avisosIlegible.push(
      args.map((item) => String(item && item.message ? item.message : item)).join(" ")
    );
  };
  let ilegible;
  try {
    ilegible = await decidirEnVivo([
      filaEnvio(alcance, {
        id: "rm-expires-ilegible",
        enviado_en: "2026-12-01T12:00:00.000Z",
        meta_message_id: "wamid.expires-ilegible",
      }),
    ]);
  } finally {
    console.warn = warn;
  }
  assert.strictEqual(ilegible.aplica, false);
  assert.strictEqual(ilegible.motivo, "error_consulta");
  assert.strictEqual(ilegible.instruccion, "");
  assert.strictEqual(consultasSeguimiento().length, 0);
  assert.ok(consultaCiclo().some((url) => url.includes("status=eq.expired")));
  assert.strictEqual(consultaCiclo().some((url) => url.includes("started_at=gt.")), false);
  assert.ok(!gets.some((url) => /1970-01-01|fecha-artificial|Invalid Date/.test(url)));
  assert.strictEqual(seguimientos[0].estado, "enviado");
  assert.ok(
    avisosIlegible.some((texto) =>
      texto.includes("expires_at de la última expiración no es comparable")
    )
  );
  ok("15. expires_at ilegible no fabrica una fecha ni consulta la sesión posterior");
}

async function main() {
  try {
    await testDecisiones();
    await testConsultasYRespuesta();
    await testCorteResetbot();
    await testCorteExpiracion();
    await testPrioridadAbsoluta();
    await testCierreOferta();
    await testCancelacionPorCompra();
    testAislamiento();
    testPanel();
    console.log("\n" + passed + " grupos OK");
  } finally {
    restaurarAxios();
  }
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    restaurarAxios();
    console.error(err);
    process.exit(1);
  });
