/**
 * Atribución de ventas a anuncios. Mocks y datos simulados.
 * No carga .env, no inicia server.js y no consulta Supabase.
 * Ejecutar: node --test tests/ventaAtribucion.test.js
 */
const assert = require("assert");
const test = require("node:test");
const {
  ESTADO_ATRIBUIDA,
  seleccionarUltimoAnuncio,
  armarAtribucion,
} = require("../services/ventaAtribucion/seleccion");
const {
  atribuirVentaConversion,
  atribuirVentaConversionSinRomper,
  reintentarAtribucionPorConversionId,
  reintentarAtribucionesTrasLeadNuevo,
} = require("../services/ventaAtribucion/ventaAtribucionService");
const { registrarEntradaCtwa } = require("../services/ctwaLeadService");

const USER = "11111111-1111-4111-8111-111111111111";
const OTHER_USER = "22222222-2222-4222-8222-222222222222";
const LINE_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const LINE_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const PHONE = "59170000001";
const COMPRA = "2026-12-01T15:00:00.000Z";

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
    created_at: "2026-12-01T14:00:05.000Z",
    ...overrides,
  };
}

function conversion(overrides = {}) {
  return {
    id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
    usuario_id: USER,
    cliente_numero: PHONE,
    conexion_whatsapp_id: LINE_A,
    creado_en: COMPRA,
    valor: 40,
    moneda: "BOB",
    ...overrides,
  };
}

function atribuir(leads, conv = conversion()) {
  const elegido = seleccionarUltimoAnuncio({ leads, conversion: conv });
  return armarAtribucion({ conversion: conv, lead: elegido });
}

test("1. lead del anuncio A y compra: atribuir A", () => {
  const resultado = atribuir([lead()]);
  assert.equal(resultado.estado, ESTADO_ATRIBUIDA);
  assert.equal(resultado.ctwa_ad_id, "ad-A");
  assert.equal(resultado.source_type, "ad");
  assert.equal(resultado.evento_en, "2026-12-01T14:00:00.000Z");
});

test("2. lead A, luego lead B y compra: atribuir B", () => {
  const resultado = atribuir([
    lead(),
    lead({
      id: "lead-b",
      message_id: "wamid.B",
      ctwa_ad_id: "ad-B",
      evento_en: "2026-12-01T14:30:00.000Z",
    }),
  ]);
  assert.equal(resultado.ctwa_ad_id, "ad-B");
});

test("3. lead de publicación y compra: no arma venta atribuida", () => {
  const resultado = atribuir([
    lead({
      ctwa_ad_id: "120363post",
      source_type: "post",
    }),
  ]);
  assert.equal(resultado, null);
});

test("4. lead sin source_type y compra: no arma venta atribuida", () => {
  const resultado = atribuir([lead({ source_type: null })]);
  assert.equal(resultado, null);
});

test("source_type con espacios se atribuye y post no se confunde con ad", () => {
  const conEspacios = atribuir([lead({ source_type: " ad " })]);
  assert.equal(conEspacios.ctwa_ad_id, "ad-A");
  assert.equal(conEspacios.source_type, "ad");

  assert.equal(atribuir([lead({ source_type: "Ad" })]), null);
  assert.equal(atribuir([lead({ source_type: "AD" })]), null);
  assert.equal(atribuir([lead({ source_type: " post ", ctwa_ad_id: "120363post" })]), null);
  assert.equal(atribuir([lead({ source_type: "POST", ctwa_ad_id: "120363post" })]), null);
  assert.equal(atribuir([lead({ source_type: "Post", ctwa_ad_id: "120363post" })]), null);
});

test("una conversión sin flujo_id arma la atribución con flujo_id nulo", () => {
  const resultado = atribuir([lead()], conversion({ flujo_id: null }));
  assert.equal(resultado.conversion_id, "cccccccc-cccc-4ccc-8ccc-cccccccccccc");
  assert.equal(resultado.flujo_id, null);
});

test("5. anuncio recibido después de la compra: no atribuirlo", () => {
  const resultado = atribuir([
    lead({
      ctwa_ad_id: "ad-despues",
      evento_en: "2026-12-01T15:00:01.000Z",
    }),
  ]);
  assert.equal(resultado, null);
});

test("6. dos conexiones distintas del mismo cliente: no mezclar anuncios", () => {
  const resultado = atribuir([
    lead({ conexion_whatsapp_id: LINE_B, ctwa_ad_id: "ad-otra-linea" }),
    lead({ ctwa_ad_id: "ad-A" }),
  ]);
  assert.equal(resultado.ctwa_ad_id, "ad-A");

  const soloOtraLinea = atribuir([
    lead({ conexion_whatsapp_id: LINE_B, ctwa_ad_id: "ad-otra-linea" }),
  ]);
  assert.equal(soloOtraLinea, null);
});

test("7. dos usuarios distintos con el mismo número: no mezclar datos", () => {
  const resultado = atribuir([
    lead({ usuario_id: OTHER_USER, ctwa_ad_id: "ad-otro-usuario" }),
  ]);
  assert.equal(resultado, null);
});

test("8. un cliente realiza dos compras reales: contar dos ventas", () => {
  const primera = conversion({ id: "venta-1", creado_en: "2026-12-01T15:00:00.000Z" });
  const segunda = conversion({ id: "venta-2", creado_en: "2026-12-01T16:00:00.000Z" });
  const leads = [
    lead(),
    lead({
      id: "lead-b",
      ctwa_ad_id: "ad-B",
      evento_en: "2026-12-01T15:30:00.000Z",
    }),
  ];
  const attr1 = armarAtribucion({
    conversion: primera,
    lead: seleccionarUltimoAnuncio({ leads, conversion: primera }),
  });
  const attr2 = armarAtribucion({
    conversion: segunda,
    lead: seleccionarUltimoAnuncio({ leads, conversion: segunda }),
  });
  assert.equal(attr1.conversion_id, "venta-1");
  assert.equal(attr2.conversion_id, "venta-2");
  assert.equal(attr1.ctwa_ad_id, "ad-A");
  assert.equal(attr2.ctwa_ad_id, "ad-B");
});

test("9. reintento técnico de una misma conversión: no duplicar", async () => {
  const store = { atribuciones: [] };
  const deps = mockDeps(store, [lead()]);
  const venta = conversion({ id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc" });
  const primera = await atribuirVentaConversion(venta, deps);
  const segunda = await atribuirVentaConversion(venta, deps);
  assert.equal(primera.duplicada, false);
  assert.equal(segunda.duplicada, true);
  assert.equal(store.atribuciones.length, 1);
  assert.equal(store.atribuciones[0].conversion_id, venta.id);
  assert.equal(store.atribuciones[0].ctwa_ad_id, "ad-A");
  assert.equal(String(store.atribuciones[0].conversion_id).includes(PHONE), false);
});

test("10. dos compras reales consecutivas: no confundirlas", async () => {
  const store = { atribuciones: [] };
  const deps = mockDeps(store, [
    lead(),
    lead({
      id: "lead-b",
      message_id: "wamid.B",
      ctwa_ad_id: "ad-B",
      evento_en: "2026-12-01T15:30:00.000Z",
    }),
  ]);
  const primera = conversion({
    id: "venta-1",
    creado_en: "2026-12-01T15:00:00.000Z",
  });
  const segunda = conversion({
    id: "venta-2",
    creado_en: "2026-12-01T16:00:00.000Z",
  });
  const attr1 = await atribuirVentaConversion(primera, deps);
  const attr2 = await atribuirVentaConversion(segunda, deps);
  assert.equal(attr1.duplicada, false);
  assert.equal(attr2.duplicada, false);
  assert.equal(store.atribuciones.length, 2);
  assert.equal(store.atribuciones[0].conversion_id, "venta-1");
  assert.equal(store.atribuciones[1].conversion_id, "venta-2");
  assert.equal(store.atribuciones[0].ctwa_ad_id, "ad-A");
  assert.equal(store.atribuciones[1].ctwa_ad_id, "ad-B");
});

test("11. dos anuncios con la misma fecha: orden determinista sin inventar fechas", () => {
  const mismaFecha = "2026-12-01T14:00:00.000Z";
  const resultado = atribuir([
    lead({ id: "lead-1", ctwa_ad_id: "ad-1", evento_en: mismaFecha }),
    lead({ id: "lead-2", ctwa_ad_id: "ad-2", evento_en: mismaFecha }),
  ]);
  assert.equal(resultado.evento_en, mismaFecha);
  assert.equal(resultado.lead_id, "lead-2");
  assert.equal(resultado.ctwa_ad_id, "ad-2");
});

test("12. datos históricos sin evento_en: no utilizarlos para atribuciones nuevas", () => {
  const resultado = atribuir([
    lead({
      evento_en: null,
      created_at: "2026-12-01T14:50:00.000Z",
      ctwa_ad_id: "ad-historico",
    }),
  ]);
  assert.equal(resultado, null);
});

test("created_at no sustituye a evento_en aunque sea anterior a la compra", () => {
  const resultado = atribuir([
    lead({
      evento_en: null,
      created_at: "2026-11-01T00:00:00.000Z",
    }),
  ]);
  assert.equal(resultado, null);
});

test("la consulta de leads filtra usuario, cliente y conexión", async () => {
  const store = { atribuciones: [] };
  const consultas = [];
  const deps = mockDeps(store, [
    lead({ usuario_id: OTHER_USER, ctwa_ad_id: "ad-otro-usuario" }),
    lead({ cliente_numero: "59170000999", ctwa_ad_id: "ad-otro-cliente" }),
    lead({ conexion_whatsapp_id: LINE_B, ctwa_ad_id: "ad-otra-linea" }),
    lead(),
  ]);
  const getOriginal = deps.get;
  deps.get = async (url) => {
    consultas.push(String(url));
    return getOriginal(url);
  };
  const resultado = await atribuirVentaConversion(conversion(), deps);
  const consultaLeads = consultas.find((url) => url.includes("/macbot_ctwa_leads"));
  assert.equal(resultado.ok, true);
  assert.equal(store.atribuciones.length, 1);
  assert.equal(store.atribuciones[0].ctwa_ad_id, "ad-A");
  assert.equal(consultaLeads.includes(`usuario_id=eq.${USER}`), true);
  assert.equal(consultaLeads.includes(`cliente_numero=eq.${PHONE}`), true);
  assert.equal(consultaLeads.includes(`conexion_whatsapp_id=eq.${LINE_A}`), true);
  assert.equal(consultaLeads.includes("conexion_whatsapp_id=is.null"), false);
});

test("sin conexión la consulta exige conexion_whatsapp_id nulo", async () => {
  const store = { atribuciones: [] };
  const consultas = [];
  const deps = mockDeps(store, [
    lead({ conexion_whatsapp_id: LINE_A, ctwa_ad_id: "ad-con-linea" }),
    lead({
      id: "lead-sin-linea",
      conexion_whatsapp_id: null,
      ctwa_ad_id: "ad-sin-linea",
    }),
  ]);
  const getOriginal = deps.get;
  deps.get = async (url) => {
    consultas.push(String(url));
    return getOriginal(url);
  };
  const resultado = await atribuirVentaConversion(
    conversion({ conexion_whatsapp_id: null }),
    deps
  );
  const consultaLeads = consultas.find((url) => url.includes("/macbot_ctwa_leads"));
  assert.equal(resultado.ok, true);
  assert.equal(store.atribuciones.length, 1);
  assert.equal(store.atribuciones[0].ctwa_ad_id, "ad-sin-linea");
  assert.equal(consultaLeads.includes("conexion_whatsapp_id=is.null"), true);
});

test("un evento_en igual a la conversión no se atribuye", () => {
  const resultado = atribuir([
    lead({
      ctwa_ad_id: "ad-mismo-instante",
      evento_en: COMPRA,
    }),
  ]);
  assert.equal(resultado, null);
});

test("el fallo de atribución no revierte la conversión ya registrada", async () => {
  const venta = conversion();
  const store = { atribuciones: [], conversiones: [venta] };
  const deps = mockDeps(store, [lead()]);
  deps.post = async () => {
    throw new Error("atribucion caida");
  };
  const resultado = await atribuirVentaConversionSinRomper(venta, deps);
  assert.equal(resultado.ok, false);
  assert.equal(resultado.error, true);
  assert.equal(store.conversiones.length, 1);
  assert.equal(store.conversiones[0].id, venta.id);
  assert.equal(store.conversiones[0].valor, 40);
  assert.equal(store.atribuciones.length, 0);
});

test("un anuncio posterior a la compra no pisa la atribución ya guardada", async () => {
  const store = { atribuciones: [] };
  const deps = mockDeps(store, [lead()]);
  const venta = conversion();
  await atribuirVentaConversion(venta, deps);
  store.leads.push(
    lead({
      id: "lead-despues",
      ctwa_ad_id: "ad-despues",
      evento_en: "2026-12-01T15:00:01.000Z",
    })
  );
  const otra = await atribuirVentaConversion(venta, deps);
  assert.equal(otra.duplicada, true);
  assert.equal(store.atribuciones.length, 1);
  assert.equal(store.atribuciones[0].ctwa_ad_id, "ad-A");
});

test("un anuncio válido más reciente anterior a la compra actualiza la atribución", async () => {
  const store = { atribuciones: [] };
  const deps = mockDeps(store, [lead()]);
  const venta = conversion();
  await atribuirVentaConversion(venta, deps);
  store.leads.push(
    lead({
      id: "lead-nuevo",
      ctwa_ad_id: "ad-nuevo",
      evento_en: "2026-12-01T14:50:00.000Z",
    })
  );
  const otra = await atribuirVentaConversion(venta, deps);
  assert.equal(otra.actualizada, true);
  assert.equal(store.atribuciones.length, 1);
  assert.equal(store.atribuciones[0].ctwa_ad_id, "ad-nuevo");
  assert.equal(store.atribuciones[0].lead_id, "lead-nuevo");
});

test("sin anuncio válido no inserta atribución", async () => {
  const store = { atribuciones: [] };
  const deps = mockDeps(store, [lead({ source_type: "post", ctwa_ad_id: "120363post" })]);
  const resultado = await atribuirVentaConversion(conversion(), deps);
  assert.equal(resultado.ok, true);
  assert.equal(resultado.omitida, true);
  assert.equal(store.atribuciones.length, 0);
});

test("con limit=1 sigue eligiendo el anuncio válido más reciente anterior a la compra", async () => {
  const store = { atribuciones: [] };
  const consultas = [];
  const deps = mockDeps(store, [
    lead({
      id: "lead-viejo",
      ctwa_ad_id: "ad-viejo",
      evento_en: "2026-12-01T13:00:00.000Z",
    }),
    lead({
      id: "lead-b",
      message_id: "wamid.B",
      ctwa_ad_id: "ad-B",
      evento_en: "2026-12-01T14:30:00.000Z",
    }),
    lead({
      id: "lead-despues",
      ctwa_ad_id: "ad-despues",
      evento_en: "2026-12-01T15:00:01.000Z",
    }),
  ]);
  const getOriginal = deps.get;
  deps.get = async (url) => {
    consultas.push(String(url));
    return getOriginal(url);
  };
  const resultado = await atribuirVentaConversion(conversion(), deps);
  const consultaLeads = consultas.find((url) => url.includes("/macbot_ctwa_leads"));
  assert.equal(resultado.ok, true);
  assert.equal(store.atribuciones.length, 1);
  assert.equal(store.atribuciones[0].ctwa_ad_id, "ad-B");
  assert.equal(store.atribuciones[0].lead_id, "lead-b");
  assert.equal(consultaLeads.includes("limit=1"), true);
  assert.equal(consultaLeads.includes("limit=20"), false);
  assert.equal(consultaLeads.includes("order=evento_en.desc,id.desc"), true);
  assert.equal(consultaLeads.includes("source_type=eq.ad"), true);
  assert.equal(consultaLeads.includes("ctwa_ad_id=not.is.null"), true);
  assert.equal(consultaLeads.includes("evento_en=lt."), true);
  assert.equal(consultaLeads.includes(`usuario_id=eq.${USER}`), true);
  assert.equal(consultaLeads.includes(`cliente_numero=eq.${PHONE}`), true);
  assert.equal(consultaLeads.includes(`conexion_whatsapp_id=eq.${LINE_A}`), true);
});

function eqParam(params, key) {
  const raw = params.get(key);
  if (!raw) return null;
  return raw.startsWith("eq.") ? raw.slice(3) : raw;
}

function leadsDeConsulta(rows, url) {
  const parsed = new URL(url);
  const params = parsed.searchParams;
  const usuario = eqParam(params, "usuario_id");
  const cliente = eqParam(params, "cliente_numero");
  const sourceType = eqParam(params, "source_type");
  const conexionRaw = params.get("conexion_whatsapp_id");
  const conexionEq =
    conexionRaw && conexionRaw.startsWith("eq.") ? conexionRaw.slice(3) : null;
  const conexionNula = conexionRaw === "is.null";
  const eventoLt = (params.get("evento_en") || "").startsWith("lt.")
    ? params.get("evento_en").slice(3)
    : (params.getAll("evento_en").find((value) => value.startsWith("lt.")) || "").slice(3);
  const limit = Number(params.get("limit") || rows.length);
  return rows
    .filter((row) => {
      if (usuario && row.usuario_id !== usuario) return false;
      if (cliente && row.cliente_numero !== cliente) return false;
      if (sourceType && row.source_type !== sourceType) return false;
      if (conexionNula && row.conexion_whatsapp_id != null) return false;
      if (conexionEq && row.conexion_whatsapp_id !== conexionEq) return false;
      if (!row.ctwa_ad_id) return false;
      if (!row.evento_en) return false;
      if (eventoLt && !(String(row.evento_en) < eventoLt)) return false;
      return true;
    })
    .sort((a, b) => {
      const fecha = String(b.evento_en).localeCompare(String(a.evento_en));
      if (fecha !== 0) return fecha;
      return String(b.id).localeCompare(String(a.id));
    })
    .slice(0, limit);
}

function cursorDeConsulta(params) {
  const raw = params.get("or") || "";
  const creado = (raw.match(/creado_en\.gt\.([^,)]+)/) || [])[1] || "";
  const id = (raw.match(/id\.gt\.([^,)]+)/) || [])[1] || "";
  if (!creado || !id) return null;
  return { creado_en: decodeURIComponent(creado), id: decodeURIComponent(id) };
}

function despuesDeCursor(row, cursor) {
  if (!cursor) return true;
  if (String(row.creado_en) > cursor.creado_en) return true;
  return String(row.creado_en) === cursor.creado_en && String(row.id) > cursor.id;
}

function conversionesDeConsulta(rows, url) {
  const parsed = new URL(url);
  const params = parsed.searchParams;
  const id = eqParam(params, "id");
  const usuario = eqParam(params, "usuario_id");
  const cliente = eqParam(params, "cliente_numero");
  const origen = eqParam(params, "origen");
  const conexionRaw = params.get("conexion_whatsapp_id");
  const conexionEq =
    conexionRaw && conexionRaw.startsWith("eq.") ? conexionRaw.slice(3) : null;
  const conexionNula = conexionRaw === "is.null";
  const creadoGt = (params.get("creado_en") || "").startsWith("gt.")
    ? params.get("creado_en").slice(3)
    : "";
  const cursor = cursorDeConsulta(params);
  const limit = Number(params.get("limit") || rows.length);
  return rows
    .filter((row) => {
      if (id && row.id !== id) return false;
      if (usuario && row.usuario_id !== usuario) return false;
      if (cliente && row.cliente_numero !== cliente) return false;
      if (origen && row.origen !== origen) return false;
      if (conexionNula && row.conexion_whatsapp_id != null) return false;
      if (conexionEq && row.conexion_whatsapp_id !== conexionEq) return false;
      if (creadoGt && !(String(row.creado_en) > creadoGt)) return false;
      if (!despuesDeCursor(row, cursor)) return false;
      return true;
    })
    .sort((a, b) => {
      const fecha = String(a.creado_en).localeCompare(String(b.creado_en));
      if (fecha !== 0) return fecha;
      return String(a.id).localeCompare(String(b.id));
    })
    .slice(0, limit);
}

function atribucionEsAnterior(row, body) {
  const actual = new Date(row.evento_en).getTime();
  const nuevo = new Date(body.evento_en).getTime();
  if (!Number.isFinite(actual) || !Number.isFinite(nuevo)) return false;
  if (actual !== nuevo) return actual < nuevo;
  return String(row.lead_id || "") < String(body.lead_id || "");
}

function mockDeps(store, leads) {
  store.leads = leads;
  if (!Array.isArray(store.conversiones)) store.conversiones = [];
  return {
    supabaseUrl: "http://venta-atribucion.test",
    supabaseKey: "test-no-real",
    get: async (url) => {
      const parsed = new URL(url);
      if (parsed.pathname.endsWith("/macbot_venta_atribuciones")) {
        const conversionId = (parsed.searchParams.get("conversion_id") || "").replace(/^eq\./, "");
        return {
          data: store.atribuciones.filter((row) => row.conversion_id === conversionId),
        };
      }
      if (parsed.pathname.endsWith("/macbot_ctwa_leads")) {
        return { data: leadsDeConsulta(store.leads, url) };
      }
      if (parsed.pathname.endsWith("/crm_conversiones")) {
        return { data: conversionesDeConsulta(store.conversiones, url) };
      }
      return { data: [] };
    },
    post: async (_url, body) => {
      const existente = store.atribuciones.find((row) => row.conversion_id === body.conversion_id);
      if (existente) return { data: [] };
      const row = { id: `attr-${store.atribuciones.length + 1}`, ...body };
      store.atribuciones.push(row);
      return { data: [row] };
    },
    patch: async (url, body) => {
      const parsed = new URL(url);
      const conversionId = (parsed.searchParams.get("conversion_id") || "").replace(/^eq\./, "");
      const row = store.atribuciones.find((item) => item.conversion_id === conversionId);
      if (!row || !atribucionEsAnterior(row, body)) return { data: [] };
      Object.assign(row, body);
      return { data: [row] };
    },
  };
}

function capturarLogs() {
  const logs = [];
  const errors = [];
  const logOriginal = console.log;
  const errorOriginal = console.error;
  console.log = (...args) => {
    logs.push(args.map((item) => (typeof item === "string" ? item : JSON.stringify(item))).join(" "));
  };
  console.error = (...args) => {
    errors.push(args.map((item) => (typeof item === "string" ? item : JSON.stringify(item))).join(" "));
  };
  return {
    logs,
    errors,
    restore() {
      console.log = logOriginal;
      console.error = errorOriginal;
    },
  };
}

test("INSERT de conversión que devuelve creado_en atribuye sin releer", async () => {
  const venta = conversion({ flujo_id: "ffffffff-ffff-4fff-8fff-ffffffffffff" });
  const store = { atribuciones: [], conversiones: [venta] };
  const consultas = [];
  const deps = mockDeps(store, [lead()]);
  const getOriginal = deps.get;
  deps.get = async (url) => {
    consultas.push(String(url));
    return getOriginal(url);
  };
  const captura = capturarLogs();
  try {
    const resultado = await atribuirVentaConversion(venta, deps);
    assert.equal(resultado.ok, true);
    assert.equal(resultado.duplicada, false);
    assert.equal(store.atribuciones.length, 1);
    assert.equal(store.atribuciones[0].conversion_creado_en, COMPRA);
    assert.equal(
      consultas.some((url) => url.includes("/crm_conversiones") && url.includes("creado_en")),
      false
    );
    assert.equal(captura.logs.some((line) => line.includes("atribución exitosa")), true);
  } finally {
    captura.restore();
  }
});

test("INSERT que no devuelve creado_en relee la conversión y atribuye", async () => {
  const ventaCompleta = conversion();
  const ventaSinFecha = conversion();
  delete ventaSinFecha.creado_en;
  const store = { atribuciones: [], conversiones: [ventaCompleta] };
  const consultas = [];
  const deps = mockDeps(store, [lead()]);
  const getOriginal = deps.get;
  deps.get = async (url) => {
    consultas.push(String(url));
    return getOriginal(url);
  };
  const captura = capturarLogs();
  try {
    const resultado = await atribuirVentaConversion(ventaSinFecha, deps);
    assert.equal(resultado.ok, true);
    assert.equal(store.atribuciones.length, 1);
    assert.equal(store.atribuciones[0].conversion_id, ventaCompleta.id);
    assert.equal(store.atribuciones[0].conversion_creado_en, COMPRA);
    assert.equal(
      consultas.some((url) => url.includes("/crm_conversiones") && url.includes("creado_en")),
      true
    );
    assert.equal(captura.logs.some((line) => line.includes("atribución exitosa")), true);
  } finally {
    captura.restore();
  }
});

test("conversión incompleta no se atribuye", async () => {
  const store = { atribuciones: [], conversiones: [] };
  const deps = mockDeps(store, [lead()]);
  const captura = capturarLogs();
  try {
    const resultado = await atribuirVentaConversion(
      conversion({ id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", creado_en: null }),
      deps
    );
    assert.equal(resultado.ok, false);
    assert.equal(resultado.omitida, true);
    assert.equal(resultado.motivo, "conversion_incompleta");
    assert.equal(store.atribuciones.length, 0);
    assert.equal(captura.logs.some((line) => line.includes("conversión incompleta")), true);
  } finally {
    captura.restore();
  }
});

test("lead válido atribuye la venta", async () => {
  const store = { atribuciones: [] };
  const deps = mockDeps(store, [lead()]);
  const resultado = await atribuirVentaConversion(conversion(), deps);
  assert.equal(resultado.ok, true);
  assert.equal(store.atribuciones.length, 1);
  assert.equal(store.atribuciones[0].ctwa_ad_id, "ad-A");
});

test("lead inexistente no atribuye y deja diagnóstico", async () => {
  const store = { atribuciones: [] };
  const deps = mockDeps(store, []);
  const captura = capturarLogs();
  try {
    const resultado = await atribuirVentaConversion(conversion(), deps);
    assert.equal(resultado.ok, true);
    assert.equal(resultado.omitida, true);
    assert.equal(resultado.motivo, "sin_anuncio_valido");
    assert.equal(store.atribuciones.length, 0);
    assert.equal(
      captura.logs.some((line) => line.includes("lead publicitario no encontrado")),
      true
    );
  } finally {
    captura.restore();
  }
});

test("error HTTP al consultar leads no se trata como lista vacía", async () => {
  const venta = conversion();
  const store = { atribuciones: [], conversiones: [venta] };
  const deps = mockDeps(store, [lead()]);
  const getOriginal = deps.get;
  deps.get = async (url) => {
    if (String(url).includes("/macbot_ctwa_leads")) {
      return { status: 500, data: { message: "leads caidos" } };
    }
    return getOriginal(url);
  };
  const captura = capturarLogs();
  try {
    const resultado = await atribuirVentaConversionSinRomper(venta, deps);
    assert.equal(resultado.ok, false);
    assert.equal(resultado.error, true);
    assert.equal(resultado.motivo, "VENTA_ATRIBUCION_LEADS");
    assert.equal(store.atribuciones.length, 0);
    assert.equal(store.conversiones.length, 1);
    assert.equal(
      captura.errors.some((line) => line.includes("error al consultar leads")),
      true
    );
  } finally {
    captura.restore();
  }
});

test("respuesta inesperada al consultar leads no se convierte en lista vacía", async () => {
  const venta = conversion();
  const store = { atribuciones: [], conversiones: [venta] };
  const deps = mockDeps(store, [lead()]);
  const getOriginal = deps.get;
  deps.get = async (url) => {
    if (String(url).includes("/macbot_ctwa_leads")) {
      return { data: { message: "formato inesperado" } };
    }
    return getOriginal(url);
  };
  await assert.rejects(
    () => atribuirVentaConversion(venta, deps),
    (error) => error.code === "VENTA_ATRIBUCION_LEADS"
  );
  assert.equal(store.atribuciones.length, 0);
});

test("error al insertar atribución no pierde la venta", async () => {
  const venta = conversion();
  const store = { atribuciones: [], conversiones: [venta] };
  const deps = mockDeps(store, [lead()]);
  deps.post = async () => {
    throw new Error("insert atribucion caido");
  };
  const captura = capturarLogs();
  try {
    const resultado = await atribuirVentaConversionSinRomper(venta, deps);
    assert.equal(resultado.ok, false);
    assert.equal(resultado.error, true);
    assert.equal(resultado.motivo, "VENTA_ATRIBUCION_INSERT");
    assert.equal(store.conversiones.length, 1);
    assert.equal(store.conversiones[0].id, venta.id);
    assert.equal(store.atribuciones.length, 0);
    assert.equal(
      captura.errors.some((line) => line.includes("error al insertar atribución")),
      true
    );
  } finally {
    captura.restore();
  }
});

test("atribución duplicada no inserta otra fila", async () => {
  const store = { atribuciones: [] };
  const deps = mockDeps(store, [lead()]);
  const venta = conversion();
  const captura = capturarLogs();
  try {
    const primera = await atribuirVentaConversion(venta, deps);
    const segunda = await atribuirVentaConversion(venta, deps);
    assert.equal(primera.duplicada, false);
    assert.equal(segunda.duplicada, true);
    assert.equal(store.atribuciones.length, 1);
    assert.equal(captura.logs.some((line) => line.includes("atribución duplicada")), true);
  } finally {
    captura.restore();
  }
});

test("aislamiento entre conexiones WhatsApp en la atribución", async () => {
  const store = { atribuciones: [] };
  const deps = mockDeps(store, [
    lead({ conexion_whatsapp_id: LINE_B, ctwa_ad_id: "ad-otra-linea" }),
  ]);
  const resultado = await atribuirVentaConversion(conversion(), deps);
  assert.equal(resultado.omitida, true);
  assert.equal(resultado.motivo, "sin_anuncio_valido");
  assert.equal(store.atribuciones.length, 0);
});

test("reintento seguro relee la conversión y no crea otra venta", async () => {
  const venta = conversion();
  const store = { atribuciones: [], conversiones: [venta] };
  const deps = mockDeps(store, [lead()]);
  const resultado = await reintentarAtribucionPorConversionId(venta.id, deps);
  assert.equal(resultado.ok, true);
  assert.equal(store.conversiones.length, 1);
  assert.equal(store.atribuciones.length, 1);
  assert.equal(store.atribuciones[0].conversion_id, venta.id);

  const repetido = await reintentarAtribucionPorConversionId(venta.id, deps);
  assert.equal(repetido.duplicada, true);
  assert.equal(store.conversiones.length, 1);
  assert.equal(store.atribuciones.length, 1);
});

test("el reintento tras un fallo de atribución conserva la venta original", async () => {
  const venta = conversion();
  const store = { atribuciones: [], conversiones: [venta] };
  const depsFallidas = mockDeps(store, [lead()]);
  depsFallidas.post = async () => {
    throw new Error("atribucion caida");
  };
  const fallo = await atribuirVentaConversionSinRomper(venta, depsFallidas);
  assert.equal(fallo.ok, false);
  assert.equal(store.conversiones.length, 1);
  assert.equal(store.atribuciones.length, 0);

  const depsOk = mockDeps(store, [lead()]);
  const ok = await reintentarAtribucionPorConversionId(venta.id, depsOk);
  assert.equal(ok.ok, true);
  assert.equal(store.conversiones.length, 1);
  assert.equal(store.atribuciones.length, 1);
});

function ventaFlujo(overrides = {}) {
  return conversion({ origen: "flujo", ...overrides });
}

test("lead publicitario insertado después de una venta todavía no atribuida", async () => {
  const venta = ventaFlujo();
  const store = { atribuciones: [], conversiones: [venta] };
  const deps = mockDeps(store, [lead()]);
  const resultado = await reintentarAtribucionesTrasLeadNuevo(lead(), deps);
  assert.equal(resultado.ok, true);
  assert.equal(store.conversiones.length, 1);
  assert.equal(store.atribuciones.length, 1);
  assert.equal(store.atribuciones[0].conversion_id, venta.id);
  assert.equal(store.atribuciones[0].ctwa_ad_id, "ad-A");
});

test("lead orgánico no reintenta atribución", async () => {
  const venta = ventaFlujo();
  const store = { atribuciones: [], conversiones: [venta] };
  const deps = mockDeps(store, [lead({ ctwa_ad_id: "", source_type: null })]);
  const resultado = await reintentarAtribucionesTrasLeadNuevo(
    lead({ ctwa_ad_id: "", source_type: null }),
    deps
  );
  assert.equal(resultado.omitida, true);
  assert.equal(resultado.motivo, "lead_no_reintentable");
  assert.equal(store.conversiones.length, 1);
  assert.equal(store.atribuciones.length, 0);
});

test("source_type post no reintenta atribución", async () => {
  const venta = ventaFlujo();
  const store = { atribuciones: [], conversiones: [venta] };
  const leadPost = lead({ source_type: "post", ctwa_ad_id: "120363post" });
  const deps = mockDeps(store, [leadPost]);
  const resultado = await reintentarAtribucionesTrasLeadNuevo(leadPost, deps);
  assert.equal(resultado.omitida, true);
  assert.equal(store.atribuciones.length, 0);
  assert.equal(store.conversiones.length, 1);
});

test("source_type NULL no reintenta atribución", async () => {
  const venta = ventaFlujo();
  const store = { atribuciones: [], conversiones: [venta] };
  const leadNulo = lead({ source_type: null });
  const deps = mockDeps(store, [leadNulo]);
  const resultado = await reintentarAtribucionesTrasLeadNuevo(leadNulo, deps);
  assert.equal(resultado.omitida, true);
  assert.equal(store.atribuciones.length, 0);
  assert.equal(store.conversiones.length, 1);
});

test("lead posterior a la compra no atribuye en el reintento", async () => {
  const venta = ventaFlujo();
  const leadTarde = lead({
    ctwa_ad_id: "ad-despues",
    evento_en: "2026-12-01T15:00:01.000Z",
  });
  const store = { atribuciones: [], conversiones: [venta] };
  const deps = mockDeps(store, [leadTarde]);
  const resultado = await reintentarAtribucionesTrasLeadNuevo(leadTarde, deps);
  assert.equal(resultado.ok, true);
  assert.equal(resultado.conversiones, 0);
  assert.equal(store.atribuciones.length, 0);
  assert.equal(store.conversiones.length, 1);
});

test("dos leads publicitarios para una misma venta dejan una sola atribución", async () => {
  const venta = ventaFlujo();
  const store = { atribuciones: [], conversiones: [venta] };
  const leadA = lead();
  const leadB = lead({
    id: "lead-b",
    message_id: "wamid.B",
    ctwa_ad_id: "ad-B",
    evento_en: "2026-12-01T14:30:00.000Z",
  });
  const deps = mockDeps(store, [leadA]);
  await reintentarAtribucionesTrasLeadNuevo(leadA, deps);
  store.leads.push(leadB);
  await reintentarAtribucionesTrasLeadNuevo(leadB, deps);
  assert.equal(store.conversiones.length, 1);
  assert.equal(store.atribuciones.length, 1);
  assert.equal(store.atribuciones[0].conversion_id, venta.id);
  assert.equal(store.atribuciones[0].ctwa_ad_id, "ad-B");
});

test("dos ventas distintas del mismo cliente se atribuyen por separado", async () => {
  const primera = ventaFlujo({
    id: "venta-1",
    creado_en: "2026-12-01T15:00:00.000Z",
  });
  const segunda = ventaFlujo({
    id: "venta-2",
    creado_en: "2026-12-01T16:00:00.000Z",
  });
  const store = { atribuciones: [], conversiones: [primera, segunda] };
  const deps = mockDeps(store, [
    lead(),
    lead({
      id: "lead-b",
      message_id: "wamid.B",
      ctwa_ad_id: "ad-B",
      evento_en: "2026-12-01T15:30:00.000Z",
    }),
  ]);
  await reintentarAtribucionesTrasLeadNuevo(lead(), deps);
  assert.equal(store.conversiones.length, 2);
  assert.equal(store.atribuciones.length, 2);
  assert.equal(store.atribuciones[0].conversion_id, "venta-1");
  assert.equal(store.atribuciones[1].conversion_id, "venta-2");
  assert.equal(store.atribuciones[0].ctwa_ad_id, "ad-A");
  assert.equal(store.atribuciones[1].ctwa_ad_id, "ad-B");
});

test("el reintento tras lead aísla conexiones WhatsApp distintas", async () => {
  const venta = ventaFlujo();
  const leadOtraLinea = lead({
    conexion_whatsapp_id: LINE_B,
    ctwa_ad_id: "ad-otra-linea",
  });
  const store = { atribuciones: [], conversiones: [venta] };
  const deps = mockDeps(store, [leadOtraLinea]);
  const resultado = await reintentarAtribucionesTrasLeadNuevo(leadOtraLinea, deps);
  assert.equal(resultado.conversiones, 0);
  assert.equal(store.atribuciones.length, 0);
  assert.equal(store.conversiones.length, 1);
});

test("error de atribución tras lead nuevo no crea otra venta", async () => {
  const venta = ventaFlujo();
  const store = { atribuciones: [], conversiones: [venta] };
  const deps = mockDeps(store, [lead()]);
  deps.post = async () => {
    throw new Error("atribucion caida");
  };
  const resultado = await reintentarAtribucionesTrasLeadNuevo(lead(), deps);
  assert.equal(resultado.ok, true);
  assert.equal(store.conversiones.length, 1);
  assert.equal(store.conversiones[0].id, venta.id);
  assert.equal(store.atribuciones.length, 0);
  assert.equal(resultado.resultados[0].error, true);
});

test("un INSERT nuevo de lead publicitario dispara el reintento acotado", async () => {
  const venta = ventaFlujo();
  const store = { atribuciones: [], conversiones: [venta], leadsInsertados: [] };
  const depsAtribucion = mockDeps(store, [lead()]);
  const resultado = await registrarEntradaCtwa(
    {
      usuarioId: USER,
      clienteNumero: PHONE,
      conexionWhatsappId: LINE_A,
      messageId: "wamid.A",
      ctwaAdId: "ad-A",
      sourceType: "ad",
      eventoEn: "2026-12-01T14:00:00.000Z",
    },
    {
      supabaseUrl: "http://venta-atribucion.test",
      supabaseKey: "test-no-real",
      reintentarTrasLead: true,
      post: async (url, body) => {
        if (String(url).includes("/macbot_ctwa_leads")) {
          const row = { id: "lead-a", ...body };
          store.leadsInsertados.push(row);
          return { data: [row] };
        }
        return depsAtribucion.post(url, body);
      },
      get: depsAtribucion.get,
      patch: depsAtribucion.patch,
    }
  );
  assert.equal(resultado.registered, true);
  assert.equal(store.leadsInsertados.length, 1);
  assert.equal(store.conversiones.length, 1);
  assert.equal(store.atribuciones.length, 1);
  assert.equal(store.atribuciones[0].conversion_id, venta.id);
});

function ventaAntiguaAtribuida(indice) {
  const minuto = String(indice).padStart(2, "0");
  return ventaFlujo({
    id: `venta-antigua-${minuto}`,
    creado_en: `2026-12-01T15:${minuto}:00.000Z`,
  });
}

test("20 conversiones antiguas ya atribuidas no ocultan una venta reciente pendiente", async () => {
  const antiguas = Array.from({ length: 20 }, (_, indice) => ventaAntiguaAtribuida(indice + 1));
  const reciente = ventaFlujo({
    id: "venta-reciente",
    creado_en: "2026-12-01T16:00:00.000Z",
  });
  const store = {
    atribuciones: antiguas.map((venta, indice) => ({
      id: `attr-antigua-${indice + 1}`,
      conversion_id: venta.id,
      ctwa_ad_id: "ad-A",
      evento_en: "2026-12-01T14:00:00.000Z",
      lead_id: "lead-a",
      estado: "atribuida",
      motivo: "ultimo_anuncio_anterior",
    })),
    conversiones: [...antiguas, reciente],
  };
  const deps = mockDeps(store, [lead()]);
  const consultas = [];
  const getOriginal = deps.get;
  deps.get = async (url) => {
    consultas.push(String(url));
    return getOriginal(url);
  };
  const resultado = await reintentarAtribucionesTrasLeadNuevo(lead(), deps);
  const paginas = consultas.filter((url) => url.includes("/crm_conversiones") && url.includes("origen=eq.flujo"));
  assert.equal(resultado.ok, true);
  assert.equal(store.conversiones.length, 21);
  assert.equal(store.atribuciones.length, 21);
  assert.equal(
    store.atribuciones.some((row) => row.conversion_id === "venta-reciente" && row.ctwa_ad_id === "ad-A"),
    true
  );
  assert.equal(paginas.length >= 2, true);
  assert.equal(paginas.every((url) => url.includes("limit=20")), true);
  assert.equal(paginas.some((url) => url.includes("or=")), true);
});

test("más de 20 conversiones pendientes se procesan como máximo 20 por ejecución", async () => {
  const pendientes = Array.from({ length: 25 }, (_, indice) => {
    const minuto = String(indice + 1).padStart(2, "0");
    return ventaFlujo({
      id: `venta-pendiente-${minuto}`,
      creado_en: `2026-12-01T15:${minuto}:00.000Z`,
    });
  });
  const store = { atribuciones: [], conversiones: pendientes };
  const deps = mockDeps(store, [lead()]);
  const primera = await reintentarAtribucionesTrasLeadNuevo(lead(), deps);
  assert.equal(primera.ok, true);
  assert.equal(store.conversiones.length, 25);
  assert.equal(store.atribuciones.length, 20);
  assert.equal(new Set(store.atribuciones.map((row) => row.conversion_id)).size, 20);

  const segunda = await reintentarAtribucionesTrasLeadNuevo(lead(), deps);
  assert.equal(segunda.ok, true);
  assert.equal(store.conversiones.length, 25);
  assert.equal(store.atribuciones.length, 25);
  assert.equal(new Set(store.atribuciones.map((row) => row.conversion_id)).size, 25);
});

test("error al consultar la atribución de una conversión no detiene las siguientes", async () => {
  const primera = ventaFlujo({
    id: "venta-falla",
    creado_en: "2026-12-01T15:00:00.000Z",
  });
  const segunda = ventaFlujo({
    id: "venta-sigue",
    creado_en: "2026-12-01T15:10:00.000Z",
  });
  const store = { atribuciones: [], conversiones: [primera, segunda] };
  const deps = mockDeps(store, [lead()]);
  const getOriginal = deps.get;
  deps.get = async (url) => {
    if (
      String(url).includes("/macbot_venta_atribuciones") &&
      String(url).includes("conversion_id=eq.venta-falla")
    ) {
      throw new Error("lectura de atribucion caida");
    }
    return getOriginal(url);
  };
  const captura = capturarLogs();
  try {
    const resultado = await reintentarAtribucionesTrasLeadNuevo(lead(), deps);
    assert.equal(store.conversiones.length, 2);
    assert.equal(store.conversiones[0].id, "venta-falla");
    assert.equal(store.atribuciones.length, 1);
    assert.equal(store.atribuciones[0].conversion_id, "venta-sigue");
    assert.equal(resultado.resultados.some((item) => item.conversion_id === "venta-falla" && item.error), true);
    assert.equal(
      captura.errors.some((line) => line.includes("error al consultar atribución")),
      true
    );
  } finally {
    captura.restore();
  }
});

test("dos leads publicitarios casi simultáneos respetan el anuncio válido más reciente", async () => {
  const venta = ventaFlujo();
  const leadA = lead();
  const leadB = lead({
    id: "lead-b",
    message_id: "wamid.B",
    ctwa_ad_id: "ad-B",
    evento_en: "2026-12-01T14:30:00.000Z",
  });
  const store = { atribuciones: [], conversiones: [venta] };
  const deps = mockDeps(store, [leadA, leadB]);
  await Promise.all([
    reintentarAtribucionesTrasLeadNuevo(leadA, deps),
    reintentarAtribucionesTrasLeadNuevo(leadB, deps),
  ]);
  assert.equal(store.conversiones.length, 1);
  assert.equal(store.atribuciones.length, 1);
  assert.equal(store.atribuciones[0].conversion_id, venta.id);
  assert.equal(store.atribuciones[0].ctwa_ad_id, "ad-B");
  assert.equal(store.atribuciones[0].lead_id, "lead-b");
});

test("reintentos simultáneos de la misma conversión dejan una sola atribución", async () => {
  const venta = ventaFlujo();
  const store = { atribuciones: [], conversiones: [venta] };
  const deps = mockDeps(store, [lead()]);
  await Promise.all([
    reintentarAtribucionPorConversionId(venta.id, deps),
    reintentarAtribucionPorConversionId(venta.id, deps),
    reintentarAtribucionesTrasLeadNuevo(lead(), deps),
  ]);
  assert.equal(store.conversiones.length, 1);
  assert.equal(store.atribuciones.length, 1);
  assert.equal(store.atribuciones[0].conversion_id, venta.id);
  assert.equal(store.atribuciones[0].ctwa_ad_id, "ad-A");
});

test("dos conexiones diferentes mantienen aislamiento total en el reintento", async () => {
  const ventaA = ventaFlujo({ id: "venta-linea-a", conexion_whatsapp_id: LINE_A });
  const ventaB = ventaFlujo({ id: "venta-linea-b", conexion_whatsapp_id: LINE_B });
  const leadA = lead({ conexion_whatsapp_id: LINE_A, ctwa_ad_id: "ad-A" });
  const leadB = lead({
    id: "lead-b",
    conexion_whatsapp_id: LINE_B,
    ctwa_ad_id: "ad-B",
    message_id: "wamid.B",
  });
  const store = { atribuciones: [], conversiones: [ventaA, ventaB] };
  const deps = mockDeps(store, [leadA, leadB]);
  await reintentarAtribucionesTrasLeadNuevo(leadA, deps);
  assert.equal(store.atribuciones.length, 1);
  assert.equal(store.atribuciones[0].conversion_id, "venta-linea-a");
  assert.equal(store.atribuciones[0].ctwa_ad_id, "ad-A");

  await reintentarAtribucionesTrasLeadNuevo(leadB, deps);
  assert.equal(store.conversiones.length, 2);
  assert.equal(store.atribuciones.length, 2);
  assert.equal(
    store.atribuciones.find((row) => row.conversion_id === "venta-linea-b").ctwa_ad_id,
    "ad-B"
  );
  assert.equal(
    store.atribuciones.find((row) => row.conversion_id === "venta-linea-a").ctwa_ad_id,
    "ad-A"
  );
});

test("lead posterior a la compra nunca atribuye aunque se reintente", async () => {
  const venta = ventaFlujo();
  const leadTarde = lead({
    id: "lead-tarde",
    ctwa_ad_id: "ad-despues",
    evento_en: "2026-12-01T15:00:01.000Z",
  });
  const store = { atribuciones: [], conversiones: [venta] };
  const deps = mockDeps(store, [lead(), leadTarde]);
  await atribuirVentaConversion(venta, deps);
  const resultado = await reintentarAtribucionesTrasLeadNuevo(leadTarde, deps);
  assert.equal(resultado.conversiones, 0);
  assert.equal(store.atribuciones.length, 1);
  assert.equal(store.atribuciones[0].ctwa_ad_id, "ad-A");
  assert.equal(store.conversiones.length, 1);
});

test("leads post, orgánicos y source_type NULL nunca disparan el reintento", async () => {
  const venta = ventaFlujo();
  const store = { atribuciones: [], conversiones: [venta] };
  const deps = mockDeps(store, [lead()]);
  const casos = [
    lead({ source_type: "post", ctwa_ad_id: "120363post" }),
    lead({ source_type: null, ctwa_ad_id: "" }),
    lead({ source_type: null }),
  ];
  for (const caso of casos) {
    const resultado = await reintentarAtribucionesTrasLeadNuevo(caso, deps);
    assert.equal(resultado.omitida, true);
    assert.equal(resultado.motivo, "lead_no_reintentable");
  }
  assert.equal(store.atribuciones.length, 0);
  assert.equal(store.conversiones.length, 1);
});

test("dos conversiones diferentes del mismo cliente reciben atribuciones independientes", async () => {
  const primera = ventaFlujo({
    id: "venta-1",
    creado_en: "2026-12-01T15:00:00.000Z",
  });
  const segunda = ventaFlujo({
    id: "venta-2",
    creado_en: "2026-12-01T16:00:00.000Z",
  });
  const store = { atribuciones: [], conversiones: [primera, segunda] };
  const deps = mockDeps(store, [
    lead(),
    lead({
      id: "lead-b",
      message_id: "wamid.B",
      ctwa_ad_id: "ad-B",
      evento_en: "2026-12-01T15:30:00.000Z",
    }),
  ]);
  await reintentarAtribucionesTrasLeadNuevo(lead(), deps);
  assert.equal(store.conversiones.length, 2);
  assert.equal(store.atribuciones.length, 2);
  assert.equal(store.atribuciones.find((row) => row.conversion_id === "venta-1").ctwa_ad_id, "ad-A");
  assert.equal(store.atribuciones.find((row) => row.conversion_id === "venta-2").ctwa_ad_id, "ad-B");
});

test("repetir el mismo reintento no duplica ni altera las ventas", async () => {
  const venta = ventaFlujo({ valor: 40, moneda: "BOB" });
  const store = { atribuciones: [], conversiones: [venta] };
  const deps = mockDeps(store, [lead()]);
  await reintentarAtribucionesTrasLeadNuevo(lead(), deps);
  const atribucion = { ...store.atribuciones[0] };
  await reintentarAtribucionesTrasLeadNuevo(lead(), deps);
  await reintentarAtribucionPorConversionId(venta.id, deps);
  assert.equal(store.conversiones.length, 1);
  assert.equal(store.conversiones[0].id, venta.id);
  assert.equal(store.conversiones[0].valor, 40);
  assert.equal(store.conversiones[0].moneda, "BOB");
  assert.equal(store.atribuciones.length, 1);
  assert.equal(store.atribuciones[0].conversion_id, atribucion.conversion_id);
  assert.equal(store.atribuciones[0].ctwa_ad_id, atribucion.ctwa_ad_id);
  assert.equal(store.atribuciones[0].lead_id, atribucion.lead_id);
});
