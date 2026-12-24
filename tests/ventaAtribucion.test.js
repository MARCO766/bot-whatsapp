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
} = require("../services/ventaAtribucion/ventaAtribucionService");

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

test("un anuncio posterior no pisa la atribución ya guardada", async () => {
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
  assert.equal(otra.duplicada, true);
  assert.equal(store.atribuciones.length, 1);
  assert.equal(store.atribuciones[0].ctwa_ad_id, "ad-A");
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

function mockDeps(store, leads) {
  store.leads = leads;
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
      return { data: [] };
    },
    post: async (_url, body) => {
      const existente = store.atribuciones.find((row) => row.conversion_id === body.conversion_id);
      if (existente) return { data: [] };
      const row = { id: `attr-${store.atribuciones.length + 1}`, ...body };
      store.atribuciones.push(row);
      return { data: [row] };
    },
  };
}
