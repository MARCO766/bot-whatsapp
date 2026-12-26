/**
 * API de Ventas por anuncios con Supabase simulado.
 * No inicia server.js, no carga el .env real y no consulta Supabase.
 * Ejecutar: node --test tests/ventasAnunciosApi.test.js
 */
const assert = require("assert");
const http = require("http");
const test = require("node:test");
const express = require("express");
const axios = require("axios");

process.env.SUPABASE_URL = "https://ventas-anuncios.test";
process.env.SUPABASE_SECRET_KEY = "test-secret-ventas-anuncios";

const ventasAnunciosApi = require("../routes/ventasAnunciosApi");
const {
  resetEstadoParaTests,
  maxActivasObservado,
} = require("../services/ventasAnuncios/repositorio");
const {
  VENTANA_INFORME_MS,
  computeVentasAnuncios,
} = require("../services/ventasAnuncios/ventasAnunciosService");

const USER = "usuario-sesion";
const OTHER = "usuario-ajeno";
const LINE_A = "linea-a";
const LINE_B = "linea-b";
const PHONE = "59171112222";
const HOST = "https://ventas-anuncios.test";
const RANGO = "periodo=custom&desde=2026-11-01T04:00:00.000Z&hasta=2026-11-08T03:59:59.999Z";

const originalGet = axios.get;
const calls = [];
const state = {
  leads: [],
  ventas: [],
  flujos: [],
  lineas: [{ id: LINE_A, usuario_id: USER }],
  delayMs: 0,
  failUrl: null,
  inflight: 0,
  maxInflight: 0,
  hold: null,
};

function lead(overrides = {}) {
  return {
    id: "lead-1",
    usuario_id: USER,
    cliente_numero: PHONE,
    conexion_whatsapp_id: LINE_A,
    ctwa_ad_id: "ad-origen-1",
    source_type: "ad",
    evento_en: "2026-11-02T12:00:00.000Z",
    created_at: "2026-11-02T12:00:00.000Z",
    ...overrides,
  };
}

function venta(overrides = {}) {
  const creado = overrides.conversion_creado_en || overrides.creado_en || "2026-11-02T13:00:00.000Z";
  return {
    id: "venta-1",
    conversion_id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
    usuario_id: USER,
    valor: 40,
    moneda: "BOB",
    creado_en: creado,
    conversion_creado_en: creado,
    conexion_whatsapp_id: LINE_A,
    cliente_numero: PHONE,
    ctwa_ad_id: "ad-origen-1",
    source_type: "ad",
    estado: "atribuida",
    flujo_id: "flujo-a",
    ...overrides,
    conversion_creado_en: overrides.conversion_creado_en || overrides.creado_en || creado,
  };
}

function flujo(overrides = {}) {
  return {
    id: "flujo-a",
    nombre: "RESINA LIBROS - copia",
    usuario_id: USER,
    conexion_whatsapp_id: LINE_A,
    meta_ads: { ad_ids: ["120253712983970116"] },
    ...overrides,
  };
}

function many(prefix, count, factory) {
  return Array.from({ length: count }, (_, index) =>
    factory({
      id: `${prefix}-${String(index + 1).padStart(5, "0")}`,
      evento_en: new Date(Date.UTC(2026, 10, 2, 12, 0, index)).toISOString(),
      created_at: new Date(Date.UTC(2026, 10, 2, 18, 0, index)).toISOString(),
      creado_en: new Date(Date.UTC(2026, 10, 2, 13, 0, index)).toISOString(),
    })
  );
}

function paramsOf(url) {
  return new URL(String(url)).searchParams;
}

function eqValue(params, key) {
  const raw = params.get(key);
  if (!raw) return null;
  return raw.startsWith("eq.") ? raw.slice(3) : raw;
}

function bound(params, key, prefix) {
  const raw = params.getAll(key).find((value) => value.startsWith(prefix));
  if (!raw) return null;
  return raw.slice(prefix.length);
}

function cursorOf(params, campo) {
  const raw = params.get("or");
  if (!raw) return null;
  const match = raw.match(
    new RegExp(`^\\(${campo}\\.gt\\.(.+),and\\(${campo}\\.eq\\.(.+),id\\.gt\\.(.+)\\)\\)$`)
  );
  if (!match) throw new Error(`cursor inválido: ${raw}`);
  return { fecha: match[1], id: match[3] };
}

function afterCursor(row, campo, cursor) {
  if (!cursor) return true;
  const fecha = String(row[campo]);
  if (fecha > cursor.fecha) return true;
  if (fecha < cursor.fecha) return false;
  return String(row.id) > String(cursor.id);
}

function filtrar(rows, params, campo) {
  const usuario = eqValue(params, "usuario_id");
  const conexion = eqValue(params, "conexion_whatsapp_id");
  const sourceType = eqValue(params, "source_type");
  const estado = eqValue(params, "estado");
  const adNoNulo = params.get("ctwa_ad_id") === "not.is.null";
  const desde = bound(params, campo, "gte.");
  const hasta = bound(params, campo, "lte.");
  const cursor = cursorOf(params, campo);
  return rows
    .filter((row) => {
      if (usuario && row.usuario_id !== usuario) return false;
      if (conexion && row.conexion_whatsapp_id !== conexion) return false;
      if (sourceType && row.source_type !== sourceType) return false;
      if (estado && row.estado !== estado) return false;
      if (adNoNulo && !String(row.ctwa_ad_id || "").trim()) return false;
      const flujo = eqValue(params, "flujo_id");
      if (flujo && row.flujo_id !== flujo) return false;
      if (row[campo] == null || String(row[campo]).trim() === "") return false;
      const fecha = String(row[campo]);
      if (desde && fecha < desde) return false;
      if (hasta && fecha > hasta) return false;
      return afterCursor(row, campo, cursor);
    })
    .sort((a, b) => {
      const fecha = String(a[campo]).localeCompare(String(b[campo]));
      if (fecha !== 0) return fecha;
      return String(a.id).localeCompare(String(b.id));
    });
}

function project(row, select) {
  const fields = String(select || "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  const out = {};
  for (const field of fields) out[field] = row[field];
  return out;
}

async function fakeGet(url, config = {}) {
  const target = String(url);
  if (!target.startsWith(HOST)) {
    throw new Error(`consulta fuera del host simulado: ${target}`);
  }
  if (target.includes("/clientes") || target.includes("offset=") || target.includes("count=exact")) {
    throw new Error(`consulta no permitida: ${target}`);
  }
  calls.push({ url: target, timeout: config.timeout, headers: config.headers || {} });
  state.inflight += 1;
  state.maxInflight = Math.max(state.maxInflight, state.inflight);
  try {
    if (state.hold) await state.hold;
    if (state.delayMs) await new Promise((resolve) => setTimeout(resolve, state.delayMs));
    if (state.failUrl && target.includes(state.failUrl)) {
      throw new Error("fallo simulado");
    }
    const parsed = new URL(target);
    const table = parsed.pathname.split("/").pop();
    const params = parsed.searchParams;
    const limit = Number(params.get("limit") || 1000);
    let rows = [];
    if (table === "macbot_ctwa_leads") rows = filtrar(state.leads, params, "evento_en");
    else if (table === "macbot_venta_atribuciones") {
      rows = filtrar(state.ventas, params, "conversion_creado_en");
    }
    else if (table === "conexiones_whatsapp") {
      const id = eqValue(params, "id");
      const usuario = eqValue(params, "usuario_id");
      rows = state.lineas.filter((row) => row.id === id && row.usuario_id === usuario);
    } else if (table === "flujos_builder") {
      const usuario = eqValue(params, "usuario_id");
      const conexion = eqValue(params, "conexion_whatsapp_id");
      const despues = (() => {
        const raw = params.get("id");
        if (!raw || !raw.startsWith("gt.")) return null;
        return raw.slice(3);
      })();
      rows = state.flujos
        .filter((row) => {
          if (usuario && row.usuario_id !== usuario) return false;
          if (conexion && row.conexion_whatsapp_id !== conexion) return false;
          if (despues && String(row.id) <= String(despues)) return false;
          return true;
        })
        .sort((a, b) => String(a.id).localeCompare(String(b.id)));
      return { data: rows.slice(0, limit) };
    } else {
      throw new Error(`tabla no simulada: ${table}`);
    }
    return { data: rows.slice(0, limit).map((row) => project(row, params.get("select"))) };
  } finally {
    state.inflight -= 1;
  }
}

function createServer() {
  const app = express();
  app.use((req, _res, next) => {
    const user = req.headers["x-test-user"];
    req.session = user ? { usuario: { id: String(user) } } : {};
    next();
  });
  app.use(ventasAnunciosApi);
  return app.listen(0);
}

function request(server, { user = USER, query = RANGO } = {}) {
  const { port } = server.address();
  return new Promise((resolve, reject) => {
    const req = http.get(
      {
        hostname: "127.0.0.1",
        port,
        path: `/api/metricas/ventas-anuncios?${query}`,
        headers: user ? { "x-test-user": user } : {},
      },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => {
          const raw = Buffer.concat(chunks).toString("utf8");
          resolve({ status: res.statusCode, body: raw ? JSON.parse(raw) : null, raw });
        });
      }
    );
    req.on("error", reject);
  });
}

test.beforeEach(() => {
  resetEstadoParaTests();
  calls.length = 0;
  state.leads = [lead()];
  state.ventas = [venta()];
  state.flujos = [];
  state.lineas = [
    { id: LINE_A, usuario_id: USER },
    { id: LINE_B, usuario_id: OTHER },
  ];
  state.delayMs = 0;
  state.failUrl = null;
  state.inflight = 0;
  state.maxInflight = 0;
  state.hold = null;
  axios.get = fakeGet;
});

test.after(() => {
  axios.get = originalGet;
});

test("401 sin sesión y no consulta datos", async () => {
  const server = createServer();
  try {
    const res = await request(server, { user: null });
    assert.equal(res.status, 401);
    assert.equal(calls.length, 0);
  } finally {
    server.close();
  }
});

test("aísla por sesión, ignora el flujo y no devuelve teléfonos", async () => {
  state.leads.push(lead({ id: "ajeno", usuario_id: OTHER, cliente_numero: "59170009999" }));
  const server = createServer();
  try {
    const res = await request(server, {
      query: `${RANGO}&flujo_id=flujo-a&usuario_id=${OTHER}`,
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.ok, true);
    assert.equal(res.body.flujoIgnorado, false);
    assert.equal(res.body.kpis.leadsUnicos, 1);
    assert.equal(res.body.origenes[0].origenId, "ad-origen-1");
    assert.equal(res.body.origenes[0].ventas, 1);
    assert.equal(res.body.kpis.ventas, 1);
    assert.match(res.body.avisoOrigen, /ctwa_ad_id válido/);
    assert.equal(res.raw.includes(PHONE), false);
    assert.equal(res.raw.includes(USER), false);
    assert.equal(res.raw.includes("cliente_numero"), false);
    assert.equal(
      calls.some(
        (call) =>
          call.url.includes("macbot_venta_atribuciones") && call.url.includes("flujo_id=eq.flujo-a")
      ),
      true
    );
    assert.equal(
      calls.some((call) => call.url.includes("macbot_ctwa_leads") && call.url.includes("flujo_id")),
      false
    );
    assert.equal(calls.some((call) => call.url.includes(`usuario_id=eq.${OTHER}`)), false);
    assert.equal(calls.some((call) => call.url.includes("/crm_conversiones")), false);
    assert.equal(calls.some((call) => call.url.includes("/macbot_venta_atribuciones")), true);
    assert.equal(calls.some((call) => call.url.includes("source_type=eq.ad")), true);
    assert.equal(
      calls.some((call) => {
        const url = decodeURIComponent(call.url);
        return (
          url.includes("/macbot_ctwa_leads") &&
          url.includes("evento_en=gte.") &&
          url.includes("evento_en=lte.") &&
          url.includes("order=evento_en.asc,id.asc") &&
          url.includes("select=id,cliente_numero,conexion_whatsapp_id,ctwa_ad_id,source_type,evento_en")
        );
      }),
      true
    );
    assert.equal(
      calls.some((call) => {
        const url = decodeURIComponent(call.url);
        return (
          url.includes("/macbot_venta_atribuciones") &&
          url.includes("conversion_creado_en=gte.") &&
          url.includes("conversion_creado_en=lte.") &&
          url.includes("order=conversion_creado_en.asc,id.asc")
        );
      }),
      true
    );
    assert.equal(
      calls.some((call) =>
        decodeURIComponent(call.url).includes(
          "select=id,conversion_id,ctwa_ad_id,source_type,estado,valor,moneda,conversion_creado_en,conexion_whatsapp_id,flujo_id"
        )
      ),
      true
    );
    assert.equal(calls.every((call) => call.timeout <= 8000), true);
    assert.equal(calls.some((call) => call.headers.Prefer), false);
  } finally {
    server.close();
  }
});

test("una línea ajena responde 404 y no entrega cifras", async () => {
  const server = createServer();
  try {
    const res = await request(server, {
      query: `${RANGO}&conexion_whatsapp_id=${LINE_B}`,
    });
    assert.equal(res.status, 404);
    assert.equal(res.body.kpis, undefined);
    assert.equal(calls.at(-1).url.includes("conexiones_whatsapp"), true);
  } finally {
    server.close();
  }
});

test("separa ventas sin línea gracias a conexion_whatsapp_id", async () => {
  state.ventas.push(venta({ id: "venta-sin", conexion_whatsapp_id: null, valor: 15, moneda: "USD" }));
  const server = createServer();
  try {
    const res = await request(server, { query: RANGO });
    assert.equal(res.status, 200);
    assert.equal(res.body.kpis.ventas, 1);
    assert.equal(res.body.sinLinea.ventas, 1);
    assert.deepEqual(res.body.sinLinea.ingresosPorMoneda, [{ moneda: "USD", monto: 15, ventas: 1 }]);
  } finally {
    server.close();
  }
});

async function informeConFilas(count, { linea = false } = {}) {
  state.leads = many("lead", count, (row) => lead(row));
  state.ventas = many("venta", count, (row) => venta(row));
  const server = createServer();
  try {
    const query = linea ? `${RANGO}&conexion_whatsapp_id=${LINE_A}` : RANGO;
    const res = await request(server, { query });
    return { res, requests: calls.length };
  } finally {
    server.close();
  }
}

test("límites 999, 1000, 1001, 9999 y 10000 con línea", async () => {
  const casos = [
    [999, 6],
    [1000, 10],
    [1001, 14],
    [9999, 46],
    [10000, 46],
  ];
  for (const [count, expected] of casos) {
    resetEstadoParaTests();
    calls.length = 0;
    const { res, requests } = await informeConFilas(count, { linea: true });
    assert.equal(res.status, 200, `estado para ${count}`);
    assert.equal(res.body.kpis.ventas, count);
    assert.equal(requests, expected, `consultas para ${count}`);
  }
});

test("la fila 10001 anula el informe y no supera 25 consultas", async () => {
  state.leads = many("lead", 10001, (row) => lead(row));
  state.ventas = many("venta", 20, (row) => venta(row));
  const server = createServer();
  try {
    const res = await request(server, { query: RANGO });
    assert.equal(res.status, 422);
    assert.equal(res.body.kpis, undefined);
    assert.equal(calls.length <= 25, true);
    const otra = calls.length;
    const repetida = await request(server, { query: RANGO });
    assert.equal(repetida.status, 422);
    assert.equal(calls.length, otra);
  } finally {
    server.close();
  }
});

test("una página fallida o un id repetido no devuelve cifras", async () => {
  const server = createServer();
  try {
    state.failUrl = "macbot_ctwa_leads";
    const fallo = await request(server, { query: RANGO });
    assert.equal(fallo.status, 503);
    assert.equal(fallo.body.kpis, undefined);

    resetEstadoParaTests();
    state.failUrl = null;
    state.leads = [lead({ id: "dup" }), lead({ id: "dup", evento_en: "2026-11-02T12:00:01.000Z" })];
    const repetido = await request(server, { query: RANGO });
    assert.equal(repetido.status, 503);
    assert.equal(repetido.body.kpis, undefined);
  } finally {
    server.close();
  }
});

test("dos informes iguales en vuelo comparten la lectura", async () => {
  state.leads = [];
  state.ventas = [];
  state.delayMs = 40;
  const server = createServer();
  try {
    const [a, b] = await Promise.all([
      request(server, { query: RANGO }),
      request(server, { query: RANGO }),
    ]);
    assert.equal(a.status, 200);
    assert.equal(b.status, 200);
    assert.equal(calls.length, 3);
  } finally {
    server.close();
  }
});

test("no hay más de 2 consultas simultáneas y el sexto informe se rechaza", async () => {
  let release;
  state.hold = new Promise((resolve) => {
    release = resolve;
  });
  const server = createServer();
  try {
    const pendientes = Array.from({ length: 5 }, (_, index) =>
      request(server, { user: `usuario-${index}`, query: RANGO })
    );
    await new Promise((resolve) => setTimeout(resolve, 30));
    const sexto = await request(server, { user: "usuario-6", query: RANGO });
    assert.equal(sexto.status, 429);
    assert.equal(state.maxInflight <= 2, true);
    assert.equal(maxActivasObservado() <= 2, true);
    release();
    const resultados = await Promise.all(pendientes);
    assert.equal(resultados.every((item) => item.status === 200), true);
  } finally {
    release?.();
    server.close();
  }
});

test("si la segunda pasada no cuadra, no entrega cifras", async () => {
  state.leads = many("lead", 1000, (row) => lead(row));
  state.ventas = [];
  let lecturasLeads = 0;
  axios.get = async (url, config) => {
    const res = await fakeGet(url, config);
    if (String(url).includes("macbot_ctwa_leads") && String(url).includes("select=id%2Cevento_en")) {
      lecturasLeads += 1;
      if (lecturasLeads === 1) {
        return { data: res.data.map((row, index) => (index === 0 ? { ...row, id: "otro" } : row)) };
      }
    }
    return res;
  };
  const server = createServer();
  try {
    const res = await request(server, { query: RANGO });
    assert.equal(res.status, 503);
    assert.equal(res.body.kpis, undefined);
  } finally {
    server.close();
  }
});

function limitesConsultados() {
  const valores = calls.flatMap((call) => {
    const params = new URL(call.url).searchParams;
    return [
      ...params.getAll("evento_en"),
      ...params.getAll("conversion_creado_en"),
    ];
  });
  return {
    desde: [...new Set(valores.filter((value) => value.startsWith("gte.")).map((value) => value.slice(4)))],
    hasta: [...new Set(valores.filter((value) => value.startsWith("lte.")).map((value) => value.slice(4)))],
  };
}

function depsInforme(now) {
  return {
    now,
    supabaseUrl: HOST,
    supabaseKey: "test-secret-ventas-anuncios",
    get: (...args) => axios.get(...args),
  };
}

test("si el rango incluye hoy, hasta queda en el inicio de la ventana estable", async () => {
  const server = createServer();
  try {
    const res = await request(server, { query: "periodo=hoy" });
    assert.equal(res.status, 200);
    const limites = limitesConsultados();
    assert.equal(limites.hasta.length, 1);
    const corte = new Date(limites.hasta[0]).getTime();
    assert.equal(corte % VENTANA_INFORME_MS, 0);
    assert.equal(corte <= Date.now(), true);
    assert.equal(new Date(res.body.rango.hasta).getTime(), corte);
  } finally {
    server.close();
  }
});

test("dos peticiones dinámicas de la misma ventana comparten lectura y límites", async () => {
  state.leads = [];
  state.ventas = [];
  state.delayMs = 40;
  const primera = new Date("2026-12-23T18:10:20.500Z");
  const segunda = new Date("2026-12-23T18:10:50.000Z");
  const ventana = new Date(Math.floor(primera.getTime() / VENTANA_INFORME_MS) * VENTANA_INFORME_MS).toISOString();
  const [a, b] = await Promise.all([
    computeVentasAnuncios(USER, { periodo: "hoy" }, depsInforme(primera)),
    computeVentasAnuncios(USER, { periodo: "hoy" }, depsInforme(segunda)),
  ]);
  assert.equal(a.rango.hasta, ventana);
  assert.equal(b.rango.hasta, ventana);
  assert.equal(a.rango.desde, b.rango.desde);
  assert.equal(calls.length, 3);
  const limites = limitesConsultados();
  assert.deepEqual(limites.hasta, [ventana]);
  assert.equal(limites.desde.length, 1);
});

test("peticiones dinámicas de ventanas distintas no comparten la lectura", async () => {
  state.leads = [];
  state.ventas = [];
  const primera = new Date("2026-12-23T18:10:20.000Z");
  const siguiente = new Date("2026-12-23T18:11:00.000Z");
  await computeVentasAnuncios(USER, { periodo: "7d" }, depsInforme(primera));
  const llamadasPrimera = calls.length;
  const hastaPrimera = limitesConsultados().hasta[0];
  await computeVentasAnuncios(USER, { periodo: "7d" }, depsInforme(siguiente));
  assert.equal(calls.length > llamadasPrimera, true);
  const hasta = limitesConsultados().hasta;
  assert.equal(hasta.includes(hastaPrimera), true);
  assert.equal(hasta.includes("2026-12-23T18:11:00.000Z"), true);
  assert.notEqual(hastaPrimera, "2026-12-23T18:11:00.000Z");
});

test("dos usuarios distintos no comparten el informe", async () => {
  state.leads = [];
  state.ventas = [];
  state.delayMs = 40;
  const now = new Date("2026-12-23T18:10:20.000Z");
  await Promise.all([
    computeVentasAnuncios(USER, { periodo: "hoy" }, depsInforme(now)),
    computeVentasAnuncios(OTHER, { periodo: "hoy" }, depsInforme(now)),
  ]);
  assert.equal(calls.length, 6);
  assert.equal(calls.some((call) => call.url.includes(`usuario_id=eq.${USER}`)), true);
  assert.equal(calls.some((call) => call.url.includes(`usuario_id=eq.${OTHER}`)), true);
});

test("dos líneas distintas no comparten el informe", async () => {
  state.leads = [];
  state.ventas = [];
  state.lineas = [
    { id: LINE_A, usuario_id: USER },
    { id: "linea-c", usuario_id: USER },
  ];
  state.delayMs = 40;
  const now = new Date("2026-12-23T18:10:20.000Z");
  await Promise.all([
    computeVentasAnuncios(
      USER,
      { periodo: "hoy", conexion_whatsapp_id: LINE_A },
      depsInforme(now)
    ),
    computeVentasAnuncios(
      USER,
      { periodo: "hoy", conexion_whatsapp_id: "linea-c" },
      depsInforme(now)
    ),
  ]);
  assert.equal(calls.some((call) => call.url.includes(`conexion_whatsapp_id=eq.${LINE_A}`)), true);
  assert.equal(calls.some((call) => call.url.includes("conexion_whatsapp_id=eq.linea-c")), true);
  assert.equal(calls.filter((call) => call.url.includes("macbot_ctwa_leads")).length, 2);
});

test("rangos personalizados distintos no se mezclan y conservan su precisión", async () => {
  state.leads = [];
  state.ventas = [];
  state.delayMs = 40;
  const now = new Date("2026-12-23T18:10:20.000Z");
  const [a, b] = await Promise.all([
    computeVentasAnuncios(
      USER,
      {
        periodo: "custom",
        desde: "2026-11-01T04:00:00.000Z",
        hasta: "2026-11-08T03:59:59.999Z",
      },
      depsInforme(now)
    ),
    computeVentasAnuncios(
      USER,
      {
        periodo: "custom",
        desde: "2026-11-01T04:00:00.000Z",
        hasta: "2026-11-08T03:59:59.998Z",
      },
      depsInforme(now)
    ),
  ]);
  assert.equal(a.rango.hasta, "2026-11-08T03:59:59.999Z");
  assert.equal(b.rango.hasta, "2026-11-08T03:59:59.998Z");
  assert.equal(calls.length, 6);
  const limites = limitesConsultados();
  assert.equal(limites.hasta.includes("2026-11-08T03:59:59.999Z"), true);
  assert.equal(limites.hasta.includes("2026-11-08T03:59:59.998Z"), true);
});

test("flujo A seleccionado muestra solo ventas del flujo A", async () => {
  state.ventas = [
    venta({ id: "venta-a", flujo_id: "flujo-a", valor: 10 }),
    venta({ id: "venta-b", flujo_id: "flujo-b", valor: 20 }),
  ];
  const server = createServer();
  try {
    const res = await request(server, { query: `${RANGO}&flujo_id=flujo-a` });
    assert.equal(res.status, 200);
    assert.equal(res.body.kpis.ventas, 1);
    assert.deepEqual(res.body.kpis.ingresosPorMoneda, [{ moneda: "BOB", monto: 10, ventas: 1 }]);
  } finally {
    server.close();
  }
});

test("flujo B seleccionado muestra solo ventas del flujo B", async () => {
  state.ventas = [
    venta({ id: "venta-a", flujo_id: "flujo-a", valor: 10 }),
    venta({ id: "venta-b", flujo_id: "flujo-b", valor: 20 }),
  ];
  const server = createServer();
  try {
    const res = await request(server, { query: `${RANGO}&flujo_id=flujo-b` });
    assert.equal(res.status, 200);
    assert.equal(res.body.kpis.ventas, 1);
    assert.deepEqual(res.body.kpis.ingresosPorMoneda, [{ moneda: "BOB", monto: 20, ventas: 1 }]);
  } finally {
    server.close();
  }
});

test("sin filtro de flujo muestra todas las ventas atribuidas", async () => {
  state.ventas = [
    venta({ id: "venta-a", flujo_id: "flujo-a", valor: 10 }),
    venta({ id: "venta-b", flujo_id: "flujo-b", valor: 20 }),
  ];
  const server = createServer();
  try {
    const res = await request(server, { query: RANGO });
    assert.equal(res.status, 200);
    assert.equal(res.body.kpis.ventas, 2);
    assert.equal(res.body.avisoFlujo, null);
    assert.equal(calls.some((call) => call.url.includes("flujo_id=")), false);
  } finally {
    server.close();
  }
});

test("sin filtro de flujo una atribución con flujo_id nulo sí cuenta", async () => {
  state.ventas = [venta({ id: "historica", flujo_id: null, valor: 15 })];
  const server = createServer();
  try {
    const res = await request(server, { query: RANGO });
    assert.equal(res.status, 200);
    assert.equal(res.body.kpis.ventas, 1);
    assert.deepEqual(res.body.kpis.ingresosPorMoneda, [{ moneda: "BOB", monto: 15, ventas: 1 }]);
  } finally {
    server.close();
  }
});

test("con flujo seleccionado una atribución histórica sin flujo_id no entra", async () => {
  state.ventas = [
    venta({ id: "venta-a", flujo_id: "flujo-a", valor: 10 }),
    venta({ id: "historica", flujo_id: null, valor: 15 }),
  ];
  const server = createServer();
  try {
    const res = await request(server, { query: `${RANGO}&flujo_id=flujo-a` });
    assert.equal(res.status, 200);
    assert.equal(res.body.kpis.ventas, 1);
    assert.deepEqual(res.body.kpis.ingresosPorMoneda, [{ moneda: "BOB", monto: 10, ventas: 1 }]);
    assert.match(res.body.avisoFlujo, /flujo seleccionado/);
    assert.match(res.body.avisoFlujo, /toda la conexión WhatsApp/);
    assert.equal(res.body.kpis.leadsUnicos, 1);
    assert.equal(
      calls.some((call) => call.url.includes("macbot_ctwa_leads") && call.url.includes("flujo_id")),
      false
    );
  } finally {
    server.close();
  }
});

test("los leads no se filtran por flujo aunque se seleccione un flujo", async () => {
  state.leads = [
    lead({ id: "lead-1" }),
    lead({ id: "lead-2", cliente_numero: "59170000002", ctwa_ad_id: "ad-origen-2" }),
  ];
  state.ventas = [
    venta({ id: "venta-a", flujo_id: "flujo-a", valor: 10 }),
    venta({ id: "venta-b", flujo_id: "flujo-b", ctwa_ad_id: "ad-origen-2", valor: 20 }),
  ];
  const server = createServer();
  try {
    const sinFlujo = await request(server, { query: RANGO });
    const conFlujo = await request(server, { query: `${RANGO}&flujo_id=flujo-a` });
    assert.equal(sinFlujo.body.kpis.leadsUnicos, 2);
    assert.equal(conFlujo.body.kpis.leadsUnicos, 2);
    assert.equal(conFlujo.body.kpis.ventas, 1);
    assert.equal(
      calls.filter((call) => call.url.includes("macbot_ctwa_leads") && call.url.includes("flujo_id")).length,
      0
    );
  } finally {
    server.close();
  }
});

test("los totales y la tabla incluyen una venta cuyo anuncio no tiene leads en el periodo", async () => {
  state.leads = [lead({ ctwa_ad_id: "ad-origen-1" })];
  state.ventas = [
    venta({ id: "con-lead", ctwa_ad_id: "ad-origen-1", valor: 10 }),
    venta({ id: "sin-lead", ctwa_ad_id: "ad-sin-lead", valor: 25, moneda: "USD" }),
  ];
  const server = createServer();
  try {
    const res = await request(server, { query: RANGO });
    const ventasTabla = res.body.origenes.reduce((suma, item) => suma + item.ventas, 0);
    const origenSinLead = res.body.origenes.find((item) => item.origenId === "ad-sin-lead");
    assert.equal(res.status, 200);
    assert.equal(res.body.kpis.ventas, 2);
    assert.equal(ventasTabla, res.body.kpis.ventas);
    assert.equal(res.body.ventasFueraDeTabla, 0);
    assert.equal(origenSinLead.leadsUnicos, 0);
    assert.equal(origenSinLead.entradas, 0);
    assert.equal(origenSinLead.ventas, 1);
    assert.deepEqual(res.body.kpis.ingresosPorMoneda, [
      { moneda: "BOB", monto: 10, ventas: 1 },
      { moneda: "USD", monto: 25, ventas: 1 },
    ]);
  } finally {
    server.close();
  }
});

test("el filtro de flujo no mezcla ventas de otra conexión", async () => {
  state.lineas.push({ id: LINE_B, usuario_id: USER });
  state.ventas = [
    venta({ id: "venta-a", flujo_id: "flujo-a", conexion_whatsapp_id: LINE_A, valor: 10 }),
    venta({ id: "venta-b", flujo_id: "flujo-a", conexion_whatsapp_id: LINE_B, valor: 30 }),
  ];
  const server = createServer();
  try {
    const res = await request(server, {
      query: `${RANGO}&flujo_id=flujo-a&conexion_whatsapp_id=${LINE_A}`,
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.kpis.ventas, 1);
    assert.deepEqual(res.body.kpis.ingresosPorMoneda, [{ moneda: "BOB", monto: 10, ventas: 1 }]);
  } finally {
    server.close();
  }
});

test("el filtro de flujo no incorpora conversiones sin anuncio válido", async () => {
  state.ventas = [
    venta({ id: "venta-ok", flujo_id: "flujo-a", valor: 10 }),
    venta({
      id: "venta-sin-anuncio",
      flujo_id: "flujo-a",
      source_type: null,
      ctwa_ad_id: null,
      estado: null,
      valor: 99,
    }),
  ];
  const server = createServer();
  try {
    const res = await request(server, { query: `${RANGO}&flujo_id=flujo-a` });
    assert.equal(res.status, 200);
    assert.equal(res.body.kpis.ventas, 1);
    assert.deepEqual(res.body.kpis.ingresosPorMoneda, [{ moneda: "BOB", monto: 10, ventas: 1 }]);
  } finally {
    server.close();
  }
});

test("el recuerdo de 60 segundos funciona con un periodo dinámico excedido", async () => {
  const now = new Date("2026-12-23T18:10:20.000Z");
  state.leads = many("lead-hoy", 10001, (row) =>
    lead({
      ...row,
      evento_en: new Date(Date.UTC(2026, 11, 23, 12, 0, Number(row.id.slice(-5)))).toISOString(),
      created_at: new Date(Date.UTC(2026, 11, 24, 12, 0, Number(row.id.slice(-5)))).toISOString(),
    })
  );
  state.ventas = [];
  await assert.rejects(
    () => computeVentasAnuncios(USER, { periodo: "hoy" }, depsInforme(now)),
    (error) => error.status === 422
  );
  const consultas = calls.length;
  assert.equal(consultas > 0, true);
  assert.equal(consultas <= 25, true);
  await assert.rejects(
    () =>
      computeVentasAnuncios(
        USER,
        { periodo: "hoy" },
        depsInforme(new Date("2026-12-23T18:10:40.000Z"))
      ),
    (error) => error.status === 422 && error.code === "VENTAS_ANUNCIOS_LIMIT"
  );
  assert.equal(calls.length, consultas);
});

test("el periodo de leads usa evento_en y no created_at", async () => {
  state.leads = [
    lead({
      id: "lead-evento-dentro",
      evento_en: "2026-11-02T12:00:00.000Z",
      created_at: "2026-10-01T12:00:00.000Z",
    }),
    lead({
      id: "lead-created-dentro",
      cliente_numero: "59170000002",
      ctwa_ad_id: "ad-fuera",
      evento_en: "2026-10-15T12:00:00.000Z",
      created_at: "2026-11-03T12:00:00.000Z",
    }),
    lead({
      id: "lead-sin-evento",
      cliente_numero: "59170000003",
      ctwa_ad_id: "ad-sin-fecha",
      evento_en: null,
      created_at: "2026-11-03T12:00:00.000Z",
    }),
  ];
  state.ventas = [
    venta({
      id: "venta-periodo",
      conversion_creado_en: "2026-11-04T13:00:00.000Z",
      valor: 40,
    }),
    venta({
      id: "venta-fuera",
      conversion_id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
      conversion_creado_en: "2026-10-20T13:00:00.000Z",
      valor: 99,
    }),
  ];
  const server = createServer();
  try {
    const res = await request(server, { query: RANGO });
    assert.equal(res.status, 200);
    assert.equal(res.body.kpis.leadsUnicos, 1);
    assert.equal(res.body.kpis.ventas, 1);
    assert.deepEqual(res.body.kpis.ingresosPorMoneda, [{ moneda: "BOB", monto: 40, ventas: 1 }]);
    assert.equal(res.body.origenes.some((item) => item.origenId === "ad-origen-1"), true);
    assert.equal(res.body.origenes.some((item) => item.origenId === "ad-fuera"), false);
    assert.equal(
      calls.some((call) => decodeURIComponent(call.url).includes("macbot_ctwa_leads") && call.url.includes("created_at=")),
      false
    );
    assert.equal(
      calls.some((call) => call.url.includes("macbot_venta_atribuciones") && call.url.includes("conversion_creado_en=gte.")),
      true
    );
  } finally {
    server.close();
  }
});

test("la paginación de leads usa evento_en e id", async () => {
  state.leads = many("lead", 1001, (row) =>
    lead({
      ...row,
      cliente_numero: `5917${row.id.slice(-5)}`,
    })
  );
  state.ventas = [];
  const server = createServer();
  try {
    const res = await request(server, { query: RANGO });
    assert.equal(res.status, 200);
    assert.equal(res.body.kpis.leadsUnicos, 1001);
    const cursores = calls
      .map((call) => decodeURIComponent(call.url))
      .filter((url) => url.includes("/macbot_ctwa_leads") && url.includes("or=("));
    assert.equal(cursores.length > 0, true);
    assert.equal(
      cursores.every((url) => url.includes("or=(evento_en.gt.") && url.includes("id.gt.")),
      true
    );
    assert.equal(
      calls.some((call) => decodeURIComponent(call.url).includes("select=id,evento_en")),
      true
    );
  } finally {
    server.close();
  }
});

test("agrupa los anuncios con la configuración actual y conserva los KPIs", async () => {
  state.flujos = [
    flujo({
      id: "flujo-resina",
      meta_ads: {
        ad_ids: ["120253712983970116", "120253712969200116", "120253712983960116"],
      },
    }),
    flujo({
      id: "flujo-otro",
      nombre: "Otro flujo",
      meta_ads: { ad_ids: ["120200000000000001"] },
    }),
    flujo({
      id: "flujo-vacio",
      nombre: "Flujo sin anuncios",
      meta_ads: { ad_ids: [] },
    }),
  ];
  state.leads = [
    lead({ id: "l1", ctwa_ad_id: "120253712983970116" }),
    lead({ id: "l2", cliente_numero: "59170000002", ctwa_ad_id: "120253712969200116" }),
    lead({ id: "l3", cliente_numero: "59170000003", ctwa_ad_id: "120200000000000001" }),
    lead({ id: "l4", cliente_numero: "59170000004", ctwa_ad_id: "120299999999999999" }),
  ];
  state.ventas = [
    venta({ id: "v1", ctwa_ad_id: "120253712983970116", flujo_id: "flujo-resina", valor: 10 }),
    venta({
      id: "v2",
      conversion_id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
      ctwa_ad_id: "120200000000000001",
      flujo_id: "flujo-otro",
      valor: 20,
    }),
  ];
  const server = createServer();
  try {
    const res = await request(server, { query: RANGO });
    assert.equal(res.status, 200);
    assert.equal(res.body.kpis.leadsUnicos, 4);
    assert.equal(res.body.kpis.ventas, 2);
    assert.deepEqual(res.body.kpis.ingresosPorMoneda, [{ moneda: "BOB", monto: 30, ventas: 2 }]);
    const resina = res.body.grupos.find((grupo) => grupo.flujoId === "flujo-resina");
    const otro = res.body.grupos.find((grupo) => grupo.flujoId === "flujo-otro");
    const sinFlujo = res.body.grupos.find((grupo) => grupo.tipo === "sin_flujo");
    assert.equal(resina.nombre, "RESINA LIBROS - copia");
    assert.equal(resina.anunciosConfigurados, 3);
    assert.deepEqual(
      resina.origenes.map((item) => item.origenId).sort(),
      ["120253712969200116", "120253712983970116"]
    );
    assert.equal(otro.origenes[0].origenId, "120200000000000001");
    assert.equal(sinFlujo.origenes[0].origenId, "120299999999999999");
    assert.equal(res.body.grupos.some((grupo) => grupo.flujoId === "flujo-vacio"), false);
    const ids = res.body.grupos.flatMap((grupo) => grupo.origenes.map((item) => item.origenId));
    assert.equal(ids.length, new Set(ids).size);
    assert.equal(
      calls.some((call) => decodeURIComponent(call.url).includes("/flujos_builder")),
      true
    );
    assert.equal(
      calls.some((call) => call.url.includes("/crm_conversiones")),
      false
    );
  } finally {
    server.close();
  }
});

test("un anuncio repetido en dos flujos queda una sola vez en el grupo compartido", async () => {
  state.flujos = [
    flujo({ id: "flujo-a", nombre: "Flujo A", meta_ads: { ad_ids: ["120211111111111111"] } }),
    flujo({ id: "flujo-b", nombre: "Flujo B", meta_ads: { ad_ids: ["120211111111111111"] } }),
  ];
  state.leads = [lead({ ctwa_ad_id: "120211111111111111" })];
  state.ventas = [venta({ ctwa_ad_id: "120211111111111111", flujo_id: "flujo-a", valor: 40 })];
  const server = createServer();
  try {
    const res = await request(server, { query: RANGO });
    assert.equal(res.status, 200);
    assert.equal(res.body.kpis.leadsUnicos, 1);
    assert.equal(res.body.kpis.ventas, 1);
    const varios = res.body.grupos.find((grupo) => grupo.tipo === "varios_flujos");
    assert.equal(varios.origenes.length, 1);
    assert.equal(varios.origenes[0].leadsUnicos, 1);
    assert.equal(varios.origenes[0].ventas, 1);
    assert.equal(
      res.body.grupos.some((grupo) => grupo.tipo === "flujo"),
      false
    );
  } finally {
    server.close();
  }
});

test("el filtro de flujo muestra solo ese grupo y no cambia los KPIs de leads", async () => {
  state.flujos = [
    flujo({
      id: "flujo-a",
      nombre: "Flujo A",
      meta_ads: { ad_ids: ["120211111111111111"] },
    }),
    flujo({
      id: "flujo-b",
      nombre: "Flujo B",
      meta_ads: { ad_ids: ["120222222222222222"] },
    }),
  ];
  state.leads = [
    lead({ id: "la", ctwa_ad_id: "120211111111111111" }),
    lead({ id: "lb", cliente_numero: "59170000002", ctwa_ad_id: "120222222222222222" }),
  ];
  state.ventas = [
    venta({ id: "va", ctwa_ad_id: "120211111111111111", flujo_id: "flujo-a", valor: 10 }),
    venta({
      id: "vb",
      conversion_id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
      ctwa_ad_id: "120222222222222222",
      flujo_id: "flujo-b",
      valor: 20,
    }),
  ];
  const server = createServer();
  try {
    const todos = await request(server, { query: RANGO });
    const soloA = await request(server, { query: `${RANGO}&flujo_id=flujo-a` });
    assert.equal(todos.body.grupos.length, 2);
    assert.equal(soloA.body.grupos.length, 1);
    assert.equal(soloA.body.grupos[0].flujoId, "flujo-a");
    assert.equal(soloA.body.grupos[0].origenes[0].origenId, "120211111111111111");
    assert.equal(soloA.body.kpis.leadsUnicos, todos.body.kpis.leadsUnicos);
    assert.equal(soloA.body.kpis.ventas, 1);
    assert.equal(todos.body.kpis.ventas, 2);
    assert.equal(soloA.body.origenes.length, todos.body.origenes.length);
  } finally {
    server.close();
  }
});

test("un fallo de flujos_builder no pierde KPIs ni orígenes", async () => {
  state.flujos = [
    flujo({ id: "flujo-a", nombre: "Flujo A", meta_ads: { ad_ids: ["120211111111111111"] } }),
  ];
  state.leads = [lead({ ctwa_ad_id: "120211111111111111" })];
  state.ventas = [venta({ ctwa_ad_id: "120211111111111111", flujo_id: "flujo-a", valor: 40 })];
  state.failUrl = "flujos_builder";
  const server = createServer();
  try {
    const res = await request(server, { query: RANGO });
    assert.equal(res.status, 200);
    assert.equal(res.body.ok, true);
    assert.equal(res.body.agrupacionDisponible, false);
    assert.match(res.body.avisoAgrupacion, /No se pudo cargar la agrupación/);
    assert.equal(res.body.kpis.leadsUnicos, 1);
    assert.equal(res.body.kpis.ventas, 1);
    assert.deepEqual(res.body.kpis.ingresosPorMoneda, [{ moneda: "BOB", monto: 40, ventas: 1 }]);
    assert.equal(res.body.origenes.length, 1);
    assert.equal(res.body.origenes[0].origenId, "120211111111111111");
    assert.equal(res.body.origenes[0].leadsUnicos, 1);
    assert.equal(res.body.origenes[0].entradas, 1);
    assert.equal(res.body.origenes[0].ventas, 1);
    assert.equal(res.body.grupos.length, 1);
    assert.equal(res.body.grupos[0].origenes[0].origenId, "120211111111111111");
    assert.equal(res.body.grupos[0].origenes[0].ventas, 1);
  } finally {
    server.close();
  }
});

test("al filtrar un flujo, un anuncio compartido se muestra una sola vez", async () => {
  state.flujos = [
    flujo({
      id: "flujo-a",
      nombre: "Flujo A",
      meta_ads: { ad_ids: ["120211111111111111", "120222222222222222"] },
    }),
    flujo({ id: "flujo-b", nombre: "Flujo B", meta_ads: { ad_ids: ["120211111111111111"] } }),
  ];
  state.leads = [
    lead({ id: "l-compartido", ctwa_ad_id: "120211111111111111" }),
    lead({ id: "l-exclusivo", cliente_numero: "59170000002", ctwa_ad_id: "120222222222222222" }),
  ];
  state.ventas = [
    venta({ id: "v-compartido", ctwa_ad_id: "120211111111111111", flujo_id: "flujo-a", valor: 10 }),
    venta({
      id: "v-exclusivo",
      conversion_id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
      ctwa_ad_id: "120222222222222222",
      flujo_id: "flujo-a",
      valor: 20,
    }),
  ];
  const server = createServer();
  try {
    const todos = await request(server, { query: RANGO });
    const soloA = await request(server, { query: `${RANGO}&flujo_id=flujo-a` });
    assert.equal(soloA.status, 200);
    assert.equal(soloA.body.kpis.leadsUnicos, todos.body.kpis.leadsUnicos);
    assert.equal(soloA.body.kpis.ventas, 2);
    assert.equal(soloA.body.grupos.length, 1);
    assert.equal(soloA.body.grupos[0].flujoId, "flujo-a");
    assert.equal(soloA.body.grupos[0].origenes.length, 2);
    const compartido = soloA.body.grupos[0].origenes.find(
      (item) => item.origenId === "120211111111111111"
    );
    const exclusivo = soloA.body.grupos[0].origenes.find(
      (item) => item.origenId === "120222222222222222"
    );
    assert.equal(compartido.compartidoConOtrosFlujos, true);
    assert.equal(compartido.ventas, 1);
    assert.equal(exclusivo.compartidoConOtrosFlujos, undefined);
    assert.equal(exclusivo.ventas, 1);
    const ids = soloA.body.grupos.flatMap((grupo) => grupo.origenes.map((item) => item.origenId));
    assert.equal(ids.length, new Set(ids).size);
  } finally {
    server.close();
  }
});

test("un periodo sin orígenes no muestra acordeones vacíos", async () => {
  state.leads = [];
  state.ventas = [];
  state.flujos = [
    flujo({ id: "flujo-a", nombre: "Flujo A", meta_ads: { ad_ids: ["120211111111111111"] } }),
    flujo({ id: "flujo-b", nombre: "Flujo B", meta_ads: { ad_ids: ["120222222222222222"] } }),
  ];
  const server = createServer();
  try {
    const res = await request(server, { query: RANGO });
    assert.equal(res.status, 200);
    assert.equal(res.body.kpis.leadsUnicos, 0);
    assert.equal(res.body.kpis.ventas, 0);
    assert.deepEqual(res.body.origenes, []);
    assert.deepEqual(res.body.grupos, []);
  } finally {
    server.close();
  }
});

test("más de 1.000 flujos se paginan y no pierden la agrupación", async () => {
  state.flujos = Array.from({ length: 1001 }, (_, index) =>
    flujo({
      id: `flujo-${String(index + 1).padStart(4, "0")}`,
      nombre: `Flujo ${String(index + 1).padStart(4, "0")}`,
      meta_ads: {
        ad_ids: [index === 1000 ? "120288888888888888" : `1202${String(index + 1).padStart(14, "0")}`],
      },
    })
  );
  state.leads = [lead({ ctwa_ad_id: "120288888888888888" })];
  state.ventas = [
    venta({ ctwa_ad_id: "120288888888888888", flujo_id: "flujo-1001", valor: 15 }),
  ];
  const server = createServer();
  try {
    const res = await request(server, { query: RANGO });
    assert.equal(res.status, 200);
    assert.equal(res.body.kpis.leadsUnicos, 1);
    assert.equal(res.body.kpis.ventas, 1);
    assert.deepEqual(res.body.kpis.ingresosPorMoneda, [{ moneda: "BOB", monto: 15, ventas: 1 }]);
    const grupo = res.body.grupos.find((item) => item.flujoId === "flujo-1001");
    assert.equal(grupo.origenes[0].origenId, "120288888888888888");
    assert.equal(res.body.grupos.some((item) => item.tipo === "sin_flujo"), false);
    const consultasFlujos = calls.filter((call) => call.url.includes("/flujos_builder"));
    assert.equal(consultasFlujos.length, 2);
    assert.equal(
      consultasFlujos.every((call) => call.url.includes(`usuario_id=eq.${USER}`)),
      true
    );
    assert.equal(
      consultasFlujos.some((call) => decodeURIComponent(call.url).includes("id=gt.")),
      true
    );
  } finally {
    server.close();
  }
});

test("la agrupación aísla los flujos por usuario de sesión", async () => {
  state.flujos = [
    flujo({
      id: "flujo-propio",
      nombre: "Propio",
      usuario_id: USER,
      meta_ads: { ad_ids: ["120211111111111111"] },
    }),
    flujo({
      id: "flujo-ajeno",
      nombre: "Ajeno",
      usuario_id: OTHER,
      meta_ads: { ad_ids: ["120211111111111111"] },
    }),
  ];
  state.leads = [lead({ ctwa_ad_id: "120211111111111111" })];
  state.ventas = [venta({ ctwa_ad_id: "120211111111111111", flujo_id: "flujo-propio", valor: 40 })];
  const server = createServer();
  try {
    const res = await request(server, { query: `${RANGO}&usuario_id=${OTHER}` });
    assert.equal(res.status, 200);
    assert.equal(res.body.kpis.leadsUnicos, 1);
    assert.equal(res.body.kpis.ventas, 1);
    assert.equal(res.body.grupos.length, 1);
    assert.equal(res.body.grupos[0].flujoId, "flujo-propio");
    assert.equal(res.body.grupos[0].origenes[0].origenId, "120211111111111111");
    assert.equal(
      calls.some((call) => call.url.includes("/flujos_builder") && call.url.includes(`usuario_id=eq.${USER}`)),
      true
    );
    assert.equal(
      calls.some((call) => call.url.includes(`usuario_id=eq.${OTHER}`)),
      false
    );
  } finally {
    server.close();
  }
});
