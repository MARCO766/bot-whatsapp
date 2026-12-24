/**
 * Aislamiento de Ventas por Anuncios.
 * Mocks y datos simulados. No carga .env, no inicia server.js y no consulta Supabase real.
 * Ejecutar: node --test --test-concurrency=1 tests/ventasAnunciosAislamiento.test.js
 */
process.env.SUPABASE_URL = "http://ventas-anuncios-aislamiento.test";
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
const { computeVentasPorAnuncios } = require("../services/ventasAnuncios/resumen");
const {
  atribuirVentaConversion,
} = require("../services/ventaAtribucion/ventaAtribucionService");

const USER = "11111111-1111-4111-8111-111111111111";
const OTHER_USER = "22222222-2222-4222-8222-222222222222";
const LINE_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const LINE_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const PHONE = "59170000001";
const FLOW = "ffffffff-ffff-4fff-8fff-ffffffffffff";
const NODE = "nodo_conversion_a";
const COMPRA = "2026-12-01T15:00:00.000Z";

function flujoConversion() {
  return {
    nodos: [
      { id: "nodo_inicio", className: "node-start", html: "" },
      {
        id: NODE,
        className: "conversion-node",
        html:
          '<div class="conversion-title">Venta</div><textarea class="conversion-data">{"valor":40,"moneda":"BOB","origen":"flujo","tipo":"venta"}</textarea>',
      },
    ],
    conexiones: [{ desde: "nodo_inicio", hasta: NODE }],
  };
}

function lead(overrides = {}) {
  return {
    id: "lead-a",
    usuario_id: USER,
    cliente_numero: PHONE,
    conexion_whatsapp_id: LINE_A,
    message_id: "wamid.A",
    ctwa_ad_id: "ad-A",
    source_type: "ad",
    evento_en: "2026-12-01T14:00:00.000Z",
    ...overrides,
  };
}

function crearDb(extra = {}) {
  return {
    ejecucionesFlujo: [],
    ejecucionesConversion: [],
    conversiones: [],
    atribuciones: [],
    leads: [lead()],
    lector: [],
    sesiones: [],
    fallarAtribucion: false,
    ...extra,
  };
}

function instalarAxios(db) {
  axios.get = async (url) => {
    const texto = String(url);
    if (!texto.includes("ventas-anuncios-aislamiento.test")) {
      throw new Error("llamada de red no simulada: " + texto);
    }
    const parsed = new URL(texto);
    if (parsed.pathname.endsWith("/macbot_flujo_ejecuciones")) {
      const usuario = (parsed.searchParams.get("usuario_id") || "").replace(/^eq\./, "");
      const clave = (parsed.searchParams.get("clave_inicio") || "").replace(/^eq\./, "");
      return {
        data: db.ejecucionesFlujo.filter((row) => {
          if (usuario && row.usuario_id !== usuario) return false;
          if (clave && row.clave_inicio !== clave) return false;
          return true;
        }),
      };
    }
    if (parsed.pathname.endsWith("/macbot_conversion_ejecuciones")) {
      const usuario = (parsed.searchParams.get("usuario_id") || "").replace(/^eq\./, "");
      const clave = (parsed.searchParams.get("clave_ejecucion") || "").replace(/^eq\./, "");
      return {
        data: db.ejecucionesConversion.filter(
          (row) => row.usuario_id === usuario && row.clave_ejecucion === clave
        ),
      };
    }
    if (parsed.pathname.endsWith("/crm_conversiones")) {
      const id = (parsed.searchParams.get("id") || "").replace(/^eq\./, "");
      return { data: db.conversiones.filter((row) => !id || row.id === id) };
    }
    if (parsed.pathname.endsWith("/macbot_venta_atribuciones")) {
      const conversionId = (parsed.searchParams.get("conversion_id") || "").replace(/^eq\./, "");
      return { data: db.atribuciones.filter((row) => row.conversion_id === conversionId) };
    }
    if (parsed.pathname.endsWith("/macbot_ctwa_leads")) return { data: db.leads };
    if (parsed.pathname.endsWith("/lector_pagos_estado")) return { data: db.lector };
    if (parsed.pathname.endsWith("/flow_sessions")) return { data: db.sesiones };
    return { data: [] };
  };

  axios.post = async (url, body) => {
    const texto = String(url);
    if (!texto.includes("ventas-anuncios-aislamiento.test")) {
      throw new Error("llamada de red no simulada: " + texto);
    }
    if (texto.includes("/macbot_flujo_ejecuciones")) {
      const existente = db.ejecucionesFlujo.find(
        (row) => row.usuario_id === body.usuario_id && row.clave_inicio === body.clave_inicio
      );
      if (existente) return { data: [] };
      db.ejecucionesFlujo.push({ ...body });
      return { data: [{ ...body }] };
    }
    if (texto.includes("/macbot_conversion_ejecuciones")) {
      const existente = db.ejecucionesConversion.find(
        (row) => row.usuario_id === body.usuario_id && row.clave_ejecucion === body.clave_ejecucion
      );
      if (existente) return { data: [] };
      db.ejecucionesConversion.push({ ...body });
      return { data: [{ ...body }] };
    }
    if (texto.includes("/crm_conversiones")) {
      if (body.id && db.conversiones.some((row) => row.id === body.id)) {
        const err = new Error("duplicate key");
        err.response = { status: 409, data: { code: "23505", message: "duplicate key value" } };
        throw err;
      }
      const row = {
        ...body,
        id: body.id || `conv-${db.conversiones.length + 1}`,
        creado_en: COMPRA,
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
    return { data: [] };
  };

  axios.patch = async (url, body) => {
    const texto = String(url);
    if (!texto.includes("ventas-anuncios-aislamiento.test")) {
      throw new Error("llamada de red no simulada: " + texto);
    }
    if (texto.includes("/macbot_flujo_ejecuciones")) {
      const id = decodeURIComponent((texto.match(/id=eq\.([^&]+)/) || [])[1] || "");
      const row = db.ejecucionesFlujo.find((item) => item.id === id);
      if (row) Object.assign(row, body);
      return { data: row ? [row] : [] };
    }
    if (texto.includes("/macbot_conversion_ejecuciones")) {
      const id = decodeURIComponent((texto.match(/id=eq\.([^&]+)/) || [])[1] || "");
      const row = db.ejecucionesConversion.find((item) => item.id === id);
      if (row) Object.assign(row, body);
      return { data: row ? [row] : [] };
    }
    return { data: [] };
  };
}

async function correrConversion(messageId) {
  const opts = { conexionWhatsappId: LINE_A };
  if (messageId) opts.messageId = messageId;
  await ejecutarFlujo(PHONE, flujoConversion(), USER, FLOW, opts);
}

function depsAtribucion(db) {
  return {
    supabaseUrl: "http://ventas-anuncios-aislamiento.test",
    supabaseKey: "test-no-real",
    get: (url) => axios.get(url),
    post: (url, body) => axios.post(url, body),
  };
}

test("1. lead de anuncio válido + conversión = 1 conversión general y 1 venta atribuida", { concurrency: false }, async () => {
  const db = crearDb();
  instalarAxios(db);
  await correrConversion("wamid.COMPRA.1");
  assert.equal(db.conversiones.length, 1);
  assert.equal(db.atribuciones.length, 1);
  assert.equal(db.atribuciones[0].ctwa_ad_id, "ad-A");
  assert.equal(db.atribuciones[0].source_type, "ad");
  assert.equal(db.atribuciones[0].conversion_id, db.conversiones[0].id);
  assert.equal(String(db.atribuciones[0].conversion_id).includes(PHONE), false);
  assert.equal(db.ejecucionesFlujo.length, 0);
  assert.equal(db.ejecucionesConversion.length, 0);
});

test("1b. una venta normal se registra y atribuye aunque no tenga identidad durable", { concurrency: false }, async () => {
  const db = crearDb();
  instalarAxios(db);
  await correrConversion();
  assert.equal(db.conversiones.length, 1);
  assert.equal(db.conversiones[0].id != null, true);
  assert.equal(db.atribuciones.length, 1);
  assert.equal(db.atribuciones[0].conversion_id, db.conversiones[0].id);
  const flow = fs.readFileSync(path.join(__dirname, "..", "services", "flowService.js"), "utf8");
  assert.equal(flow.includes("conversionEjecucionStore"), false);
  assert.equal(flow.includes("flujoEjecucionStore"), false);
  assert.equal(flow.includes("sin clave durable de ejecución"), false);
});

test("2. lead orgánico + conversión = 1 conversión general y 0 ventas atribuidas", { concurrency: false }, async () => {
  const db = crearDb({
    leads: [lead({ source_type: null, ctwa_ad_id: "origen-organico" })],
  });
  instalarAxios(db);
  await correrConversion("wamid.COMPRA.ORG");
  assert.equal(db.conversiones.length, 1);
  assert.equal(db.atribuciones.length, 0);
});

test("3. WhatsApp directo + conversión = 1 conversión general y 0 ventas atribuidas", { concurrency: false }, async () => {
  const db = crearDb({ leads: [] });
  instalarAxios(db);
  await correrConversion("wamid.COMPRA.DIRECTO");
  assert.equal(db.conversiones.length, 1);
  assert.equal(db.atribuciones.length, 0);
});

test("4. lead con source_type = post = 0 ventas atribuidas", { concurrency: false }, async () => {
  const db = crearDb({
    leads: [lead({ source_type: "post", ctwa_ad_id: "120363post" })],
  });
  instalarAxios(db);
  await correrConversion("wamid.COMPRA.POST");
  assert.equal(db.conversiones.length, 1);
  assert.equal(db.atribuciones.length, 0);
});

test("5. lead sin ctwa_ad_id = 0 ventas atribuidas", { concurrency: false }, async () => {
  const db = crearDb({
    leads: [lead({ ctwa_ad_id: "" })],
  });
  instalarAxios(db);
  await correrConversion("wamid.COMPRA.SIN.ID");
  assert.equal(db.conversiones.length, 1);
  assert.equal(db.atribuciones.length, 0);
});

test("6. anuncio posterior a la conversión = 0 ventas atribuidas", { concurrency: false }, async () => {
  const db = crearDb({
    leads: [lead({ ctwa_ad_id: "ad-despues", evento_en: "2026-12-01T15:00:01.000Z" })],
  });
  instalarAxios(db);
  await correrConversion("wamid.COMPRA.DESPUES");
  assert.equal(db.conversiones.length, 1);
  assert.equal(db.atribuciones.length, 0);
});

test("7. dos anuncios anteriores = seleccionar el más reciente", { concurrency: false }, async () => {
  const db = crearDb({
    leads: [
      lead(),
      lead({
        id: "lead-b",
        message_id: "wamid.B",
        ctwa_ad_id: "ad-B",
        evento_en: "2026-12-01T14:30:00.000Z",
      }),
    ],
  });
  instalarAxios(db);
  await correrConversion("wamid.COMPRA.DOS.ADS");
  assert.equal(db.conversiones.length, 1);
  assert.equal(db.atribuciones.length, 1);
  assert.equal(db.atribuciones[0].ctwa_ad_id, "ad-B");
});

test("8. usuario o conexión diferente = no atribuir", { concurrency: false }, async () => {
  const dbUsuario = crearDb({
    leads: [lead({ usuario_id: OTHER_USER, ctwa_ad_id: "ad-otro-usuario" })],
  });
  instalarAxios(dbUsuario);
  await correrConversion("wamid.COMPRA.OTRO.USER");
  assert.equal(dbUsuario.conversiones.length, 1);
  assert.equal(dbUsuario.atribuciones.length, 0);

  const dbLinea = crearDb({
    leads: [lead({ conexion_whatsapp_id: LINE_B, ctwa_ad_id: "ad-otra-linea" })],
  });
  instalarAxios(dbLinea);
  await correrConversion("wamid.COMPRA.OTRA.LINEA");
  assert.equal(dbLinea.conversiones.length, 1);
  assert.equal(dbLinea.atribuciones.length, 0);
});

test("9. reintento de atribución de la misma conversión = no duplicar", { concurrency: false }, async () => {
  const db = crearDb();
  instalarAxios(db);
  await correrConversion("wamid.COMPRA.RETRY");
  assert.equal(db.conversiones.length, 1);
  assert.equal(db.atribuciones.length, 1);
  const repetida = await atribuirVentaConversion(db.conversiones[0], depsAtribucion(db));
  assert.equal(repetida.duplicada, true);
  assert.equal(db.conversiones.length, 1);
  assert.equal(db.atribuciones.length, 1);
});

test("10. compra nueva = nueva venta atribuida si corresponde", { concurrency: false }, async () => {
  const db = crearDb();
  instalarAxios(db);
  await correrConversion("wamid.COMPRA.NUEVA.1");
  await correrConversion("wamid.COMPRA.NUEVA.2");
  assert.equal(db.conversiones.length, 2);
  assert.notEqual(db.conversiones[0].id, db.conversiones[1].id);
  assert.equal(db.atribuciones.length, 2);
  assert.equal(db.atribuciones[0].conversion_id, db.conversiones[0].id);
  assert.equal(db.atribuciones[1].conversion_id, db.conversiones[1].id);
});

test("11. fallo de atribución = la conversión general permanece", { concurrency: false }, async () => {
  const db = crearDb({ fallarAtribucion: true });
  instalarAxios(db);
  await correrConversion("wamid.COMPRA.FALLO");
  assert.equal(db.conversiones.length, 1);
  assert.equal(db.atribuciones.length, 0);
});

test("12. compra manual de Clientes = comportamiento intacto", () => {
  const clientes = fs.readFileSync(path.join(__dirname, "..", "services", "clientesService.js"), "utf8");
  const conversion = fs.readFileSync(path.join(__dirname, "..", "services", "conversionService.js"), "utf8");
  const flow = fs.readFileSync(path.join(__dirname, "..", "services", "flowService.js"), "utf8");
  assert.ok(clientes.includes('origen: "manual"'));
  assert.ok(clientes.includes("conversionId: operacionId"));
  assert.equal(clientes.includes("ventaAtribucion"), false);
  assert.equal(clientes.includes("macbot_venta_atribuciones"), false);
  assert.equal(conversion.includes("ventaAtribucion"), false);
  assert.equal(conversion.includes("macbot_venta_atribuciones"), false);
  assert.ok(conversion.includes("creado_en"));
  assert.equal(flow.includes("conversionEjecucionStore"), false);
  assert.equal(flow.includes("flujoEjecucionStore"), false);
});

test("13. seguimientos y remarketing = comportamiento intacto", () => {
  const seguimiento = fs.readFileSync(
    path.join(__dirname, "..", "services", "seguimiento", "cancelarSeguimientosPorCompra.js"),
    "utf8"
  );
  const remarketing = fs.readFileSync(
    path.join(__dirname, "..", "services", "openaiPrecioRemarketing.js"),
    "utf8"
  );
  assert.equal(seguimiento.includes("ventaAtribucion"), false);
  assert.equal(seguimiento.includes("macbot_venta_atribuciones"), false);
  assert.equal(remarketing.includes("ventaAtribucion"), false);
  assert.equal(remarketing.includes("macbot_venta_atribuciones"), false);
  assert.ok(seguimiento.includes("crm_conversiones"));
  assert.ok(remarketing.includes("crm_conversiones"));
});

test("14. monedas diferentes = no sumar monedas entre sí", () => {
  const resumen = computeVentasPorAnuncios({
    leads: [
      {
        id: "lead-1",
        cliente_numero: PHONE,
        conexion_whatsapp_id: LINE_A,
        ctwa_ad_id: "ad-A",
        source_type: "ad",
      },
    ],
    ventas: [
      {
        id: "v1",
        valor: 10,
        moneda: "BOB",
        conexion_whatsapp_id: LINE_A,
        ctwa_ad_id: "ad-A",
        source_type: "ad",
        estado: "atribuida",
      },
      {
        id: "v2",
        valor: 7,
        moneda: "USD",
        conexion_whatsapp_id: LINE_A,
        ctwa_ad_id: "ad-A",
        source_type: "ad",
        estado: "atribuida",
      },
      {
        id: "v3",
        valor: 99,
        moneda: "USD",
        conexion_whatsapp_id: LINE_A,
        ctwa_ad_id: null,
        source_type: null,
        estado: null,
      },
    ],
  });
  assert.equal(resumen.ventas, 2);
  assert.deepEqual(resumen.ingresosPorMoneda, [
    { moneda: "BOB", monto: 10, ventas: 1 },
    { moneda: "USD", monto: 7, ventas: 1 },
  ]);
});
