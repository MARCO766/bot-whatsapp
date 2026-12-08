/**
 * Fase 3 — idempotencia de la compra manual, 409 en el CRM,
 * catálogo de líneas completo y error real si la conversión no se registra.
 * Sin SQL, sin red y sin commit. Ejecutar: node tests/precioRemarketingFase3.test.js
 */
process.env.SUPABASE_URL = "https://example.supabase.co";
process.env.SUPABASE_SECRET_KEY = "test-key";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const axios = require("axios");

const USER = "user-fase3";
const NUM = "591700111";
const CONN_A = "conn-a";
const CONN_B = "conn-b";
const OP_A = "11111111-1111-4111-8111-111111111111";
const OP_B = "22222222-2222-4222-8222-222222222222";
const RAIZ = path.join(__dirname, "..");

const db = {
  conversaciones: [],
  conexiones: [],
  conversiones: [],
};
const estadoLead = { embudo: "interesado" };
const http = { gets: [], posts: [], patches: [], perderRespuesta: false, falloConversion: null };

function eq(url, campo) {
  const q = String(url).split("?")[1] || "";
  const raw = new URLSearchParams(q).get(campo) || "";
  if (!raw.startsWith("eq.")) return null;
  return decodeURIComponent(raw.slice(3));
}

function params(url) {
  return new URLSearchParams(String(url).split("?")[1] || "");
}

function conversacionesDe(url) {
  const uid = eq(url, "usuario_id");
  const num = eq(url, "cliente_numero");
  let rows = db.conversaciones.filter(
    (row) => !uid || String(row.usuario_id) === String(uid)
  );
  if (num) rows = rows.filter((row) => String(row.cliente_numero) === String(num));
  const conexionEq = eq(url, "conexion_whatsapp_id");
  if (conexionEq) {
    rows = rows.filter((row) => String(row.conexion_whatsapp_id) === String(conexionEq));
  }
  const limit = Number(params(url).get("limit") || 0);
  const offset = Number(params(url).get("offset") || 0);
  if (!conexionEq && limit >= 200 && rows.length > limit) {
    rows = [...rows].sort((a, b) =>
      String(a.conexion_whatsapp_id).localeCompare(String(b.conexion_whatsapp_id))
    );
  }
  if (limit > 0) rows = rows.slice(offset, offset + limit);
  return rows;
}

function instalarMock() {
  axios.get = async (url) => {
    http.gets.push(url);
    if (url.includes("/crm_conversiones")) {
      const id = eq(url, "id");
      let rows = db.conversiones.filter(
        (row) => !eq(url, "usuario_id") || String(row.usuario_id) === eq(url, "usuario_id")
      );
      if (id) rows = rows.filter((row) => String(row.id) === String(id));
      return { data: rows };
    }
    if (url.includes("/conversaciones")) return { data: conversacionesDe(url) };
    if (url.includes("/conexiones_whatsapp")) {
      const uid = eq(url, "usuario_id");
      const id = eq(url, "id");
      let rows = db.conexiones.filter(
        (row) => !uid || String(row.usuario_id) === String(uid)
      );
      if (id) rows = rows.filter((row) => String(row.id) === String(id));
      const limit = Number(params(url).get("limit") || 0);
      const offset = Number(params(url).get("offset") || 0);
      if (limit > 0) rows = rows.slice(offset, offset + limit);
      return { data: rows };
    }
    if (url.includes("/rest/v1/clientes?")) {
      return {
        data: [
          {
            id: "cli-1",
            numero: eq(url, "numero") || NUM,
            nombre: "Ana",
            estado: "nuevo",
            estado_embudo: estadoLead.embudo,
            score: "medio",
            notas: "",
            fuente: "whatsapp",
            pais: "Bolivia",
            archivado: false,
            creado_en: "2026-12-01T00:00:00.000Z",
            ultima_actividad: "2026-12-06T00:00:00.000Z",
            total_gastado: 0,
            usuario_id: USER,
          },
        ],
      };
    }
    return { data: [] };
  };

  axios.post = async (url, body) => {
    http.posts.push({ url, body });
    if (url.includes("/crm_conversiones")) {
      if (http.falloConversion) {
        const error = new Error(http.falloConversion.message || "supabase down");
        error.response = {
          status: http.falloConversion.status || 500,
          data: http.falloConversion.data || { message: error.message },
        };
        throw error;
      }
      if (body?.id && db.conversiones.some((row) => row.id === body.id)) {
        const error = new Error(
          'duplicate key value violates unique constraint "crm_conversiones_pkey"'
        );
        error.response = { status: 409, data: { code: "23505", message: error.message } };
        throw error;
      }
      const row = {
        id: body?.id || "conv-" + (db.conversiones.length + 1),
        creado_en: "2026-12-07T16:00:00.000Z",
        ...body,
      };
      db.conversiones.push(row);
      if (http.perderRespuesta) {
        http.perderRespuesta = false;
        const error = new Error("timeout of 10000ms exceeded");
        error.code = "ECONNABORTED";
        throw error;
      }
      return { data: [row] };
    }
    return { data: [{ id: "post-ok" }] };
  };

  axios.patch = async (url, body) => {
    http.patches.push({ url, body });
    if (url.includes("/clientes?") && body?.estado_embudo) {
      estadoLead.embudo = body.estado_embudo;
    }
    return { data: [] };
  };

  axios.delete = async () => ({ data: [] });
}

function reset() {
  db.conversaciones = [];
  db.conexiones = [];
  db.conversiones = [];
  estadoLead.embudo = "interesado";
  http.gets = [];
  http.posts = [];
  http.patches = [];
  http.perderRespuesta = false;
  http.falloConversion = null;
}

function postsConversion() {
  return http.posts.filter((item) => item.url.includes("/crm_conversiones"));
}

function patchesLeadCompro() {
  return http.patches.filter(
    (item) => item.url.includes("/clientes?") && item.body?.estado_embudo === "compro"
  );
}

function patchesRemarketing() {
  return http.patches.filter(
    (item) =>
      item.url.includes("/seguimientos_v2") && item.url.includes("familia=eq.remarketing")
  );
}

function linea(id, nombre) {
  return { id, usuario_id: USER, nombre, numero: "591111" + id.slice(-1) };
}

function conversacion(conexionId, numero = NUM) {
  return {
    usuario_id: USER,
    cliente_numero: numero,
    conexion_whatsapp_id: conexionId,
  };
}

function memoria() {
  const map = new Map();
  return {
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(key, String(value));
    },
  };
}

let passed = 0;
function ok(name) {
  passed += 1;
  console.log("✅", name);
}

function invocar(router, method, url, body) {
  return new Promise((resolve, reject) => {
    const req = {
      method,
      url,
      originalUrl: url,
      path: url,
      baseUrl: "",
      body: body || {},
      query: {},
      headers: { host: "localhost" },
      session: { usuario: { id: USER } },
      app: { get: () => null },
    };
    let settled = false;
    const res = {
      statusCode: 200,
      body: null,
      status(code) {
        this.statusCode = code;
        return this;
      },
      json(payload) {
        this.body = payload;
        if (!settled) {
          settled = true;
          resolve(this);
        }
        return this;
      },
    };
    const timer = setTimeout(() => {
      if (!settled) reject(new Error("la ruta no respondió: " + method + " " + url));
    }, 2000);
    router(req, res, (err) => {
      clearTimeout(timer);
      if (err) reject(err);
      else if (!settled) {
        settled = true;
        resolve(res);
      }
    });
  });
}

async function main() {
  instalarMock();
  const {
    registrarCompraManual,
    decidirConexionCompra,
    evaluarPaginaCatalogoConexiones,
  } = require("../services/clientesService");
  const { decidirPrecioRemarketing } = require("../services/openaiPrecioRemarketing");
  const clientesRouter = require("../routes/clientesApi");
  const compra = await import("../frontend/src/clientes/compraOperacion.js");

  const vistos = new Set();
  const llena = evaluarPaginaCatalogoConexiones(
    vistos,
    Array.from({ length: 200 }, (_, i) => ({ id: "c" + i })),
    200
  );
  assert.strictEqual(llena.estado, "continuar");
  const repetida = evaluarPaginaCatalogoConexiones(
    vistos,
    Array.from({ length: 200 }, (_, i) => ({ id: "c" + i })),
    200
  );
  assert.strictEqual(repetida.estado, "incompleto");
  const corta = evaluarPaginaCatalogoConexiones(new Set(), [{ id: CONN_A }], 1000);
  assert.strictEqual(corta.estado, "completo");
  const incompleta = decidirConexionCompra({
    conexionesValidas: [{ id: CONN_A, etiqueta: "Ventas" }],
    catalogoCompleto: false,
  });
  assert.strictEqual(incompleta.ok, false);
  assert.strictEqual(incompleta.status, 409);
  assert.strictEqual(incompleta.code, "CONEXION_COMPRA_REQUERIDA");
  assert.strictEqual(incompleta.conexionWhatsappId, undefined);
  ok("una página de 200 filas no autoriza asociar una sola línea");

  function prepararLineaUnica(cantidad = 1) {
    reset();
    db.conexiones = [linea(CONN_A, "Ventas")];
    db.conversaciones = Array.from({ length: cantidad }, () => conversacion(CONN_A));
  }

  prepararLineaUnica();
  await Promise.all([
    registrarCompraManual(USER, NUM, { valor: 39, operacion_id: OP_A }),
    registrarCompraManual(USER, NUM, { valor: 39, operacion_id: OP_A }),
  ]);
  assert.strictEqual(db.conversiones.length, 1);
  assert.strictEqual(db.conversiones[0].id, OP_A);
  assert.strictEqual(postsConversion().length, 2);
  assert.strictEqual(
    http.posts.filter((item) => item.url.includes("/crm_historial_cliente")).length,
    1
  );
  ok("1. Doble clic: una sola conversión");

  prepararLineaUnica();
  await registrarCompraManual(USER, NUM, { valor: 39, operacion_id: OP_A });
  await registrarCompraManual(USER, NUM, { valor: 39, operacion_id: OP_A });
  assert.strictEqual(db.conversiones.length, 1);
  assert.strictEqual(db.conversiones[0].valor, 39);
  assert.strictEqual(estadoLead.embudo, "compro");
  ok("2. Reintento de la misma operación no crea otra conversión");

  prepararLineaUnica();
  await registrarCompraManual(USER, NUM, { valor: 41, operacion_id: OP_A });
  await registrarCompraManual(USER, NUM, { valor: 41, operacion_id: OP_A });
  assert.strictEqual(db.conversiones.length, 1);
  assert.strictEqual(db.conversiones[0].id, OP_A);
  ok("3. Dos pestañas con la misma operación comparten una conversión");

  prepararLineaUnica();
  await registrarCompraManual(USER, NUM, { valor: 39, operacion_id: OP_A });
  await registrarCompraManual(USER, NUM, { valor: 80, operacion_id: OP_B });
  assert.strictEqual(db.conversiones.length, 2);
  assert.deepStrictEqual(
    db.conversiones.map((row) => row.id).sort(),
    [OP_A, OP_B].sort()
  );
  assert.deepStrictEqual(
    db.conversiones.map((row) => row.valor).sort((a, b) => a - b),
    [39, 80]
  );
  ok("4. Dos compras legítimas del mismo cliente se registran las dos");

  prepararLineaUnica();
  http.perderRespuesta = true;
  await assert.rejects(
    () => registrarCompraManual(USER, NUM, { valor: 40, operacion_id: OP_A }),
    (err) => err.code === "CONVERSION_NO_REGISTRADA"
  );
  assert.strictEqual(db.conversiones.length, 1);
  assert.strictEqual(patchesLeadCompro().length, 0);
  assert.strictEqual(estadoLead.embudo, "interesado");
  assert.strictEqual(patchesRemarketing().length, 0);
  const recuperada = await registrarCompraManual(USER, NUM, {
    valor: 40,
    operacion_id: OP_A,
  });
  assert.strictEqual(db.conversiones.length, 1);
  assert.strictEqual(estadoLead.embudo, "compro");
  assert.strictEqual(recuperada.compra.conexion_whatsapp_id, CONN_A);
  assert.strictEqual(patchesRemarketing().length, 1);
  assert.ok(patchesRemarketing()[0].url.includes("conexion_whatsapp_id=eq." + CONN_A));
  assert.ok(patchesRemarketing()[0].url.includes("familia=eq.remarketing"));
  ok("5. Timeout después del insert: el reintento no duplica y completa la compra");

  const storage = memoria();
  let secuencia = 0;
  const crearId = () => {
    secuencia += 1;
    return `00000000-0000-4000-8000-${String(secuencia).padStart(12, "0")}`;
  };
  let borrador = compra.asegurarOperacionId(
    { valor: "39", operacionId: null },
    { numero: "+591 700-111", storage, crearId }
  );
  const otraPestana = compra.asegurarOperacionId(
    { valor: "39", operacionId: null },
    { numero: NUM, storage, crearId }
  );
  assert.strictEqual(otraPestana.operacionId, borrador.operacionId);
  const mismoReintento = compra.asegurarOperacionId(
    { valor: "39.00", operacionId: null },
    { numero: NUM, storage, crearId }
  );
  assert.strictEqual(mismoReintento.operacionId, borrador.operacionId);

  reset();
  db.conexiones = [linea(CONN_A, "Ventas"), linea(CONN_B, "Soporte")];
  db.conversaciones = [conversacion(CONN_A), conversacion(CONN_B)];
  const respuesta409 = await invocar(clientesRouter, "POST", "/" + NUM + "/compra", {
    valor: 39,
    operacion_id: borrador.operacionId,
  });
  assert.strictEqual(respuesta409.statusCode, 409);
  assert.strictEqual(respuesta409.body.code, "CONEXION_COMPRA_REQUERIDA");
  assert.strictEqual(respuesta409.body.conexiones.length, 2);
  assert.strictEqual(postsConversion().length, 0);
  borrador = compra.aplicarErrorCompra(borrador, {
    status: 409,
    code: respuesta409.body.code,
    message: respuesta409.body.error,
    conexiones: respuesta409.body.conexiones,
  });
  assert.strictEqual(borrador.valor, "39");
  assert.strictEqual(borrador.operacionId, otraPestana.operacionId);
  assert.strictEqual(compra.selectorCompraVisible("unica", borrador.conexiones409), true);
  const elegida = compra.cuerpoCompra({
    valor: borrador.valor,
    operacionId: borrador.operacionId,
    conexionSel: CONN_B,
    forzarEleccion: true,
  });
  assert.strictEqual(elegida.valor, 39);
  assert.strictEqual(elegida.operacion_id, borrador.operacionId);
  assert.strictEqual(elegida.conexion_whatsapp_id, CONN_B);
  const guardada = await registrarCompraManual(USER, NUM, elegida);
  assert.strictEqual(db.conversiones.length, 1);
  assert.strictEqual(guardada.compra.conexion_whatsapp_id, CONN_B);
  assert.strictEqual(patchesLeadCompro().length, 1);
  ok("6. El 409 entrega las líneas y el frontend conserva valor y operación al elegir");

  reset();
  db.conexiones = [linea(CONN_A, "Ventas"), linea(CONN_B, "Soporte")];
  db.conversaciones = [conversacion(CONN_A), conversacion(CONN_B)];
  const sin = compra.cuerpoCompra({
    valor: "39",
    operacionId: OP_A,
    conexionSel: compra.SIN_LINEA,
    forzarEleccion: true,
  });
  assert.strictEqual(sin.sin_conexion, true);
  assert.strictEqual(compra.avisoRegistroSinLinea(compra.SIN_LINEA, true), true);
  const sinLinea = await registrarCompraManual(USER, NUM, sin);
  assert.strictEqual(sinLinea.compra.conexion_whatsapp_id, null);
  assert.strictEqual(sinLinea.compra.sin_conexion, true);
  assert.strictEqual(postsConversion()[0].body.conexion_whatsapp_id, null);
  assert.strictEqual(patchesRemarketing().length, 0);
  await registrarCompraManual(USER, NUM, sin);
  assert.strictEqual(db.conversiones.length, 1);
  ok("7. Registrar sin conexión guarda null, no cancela remarketing y no duplica");

  reset();
  db.conexiones = [linea(CONN_A, "Ventas"), linea(CONN_B, "Soporte")];
  db.conversaciones = [
    ...Array.from({ length: 250 }, () => conversacion(CONN_A)),
    conversacion(CONN_B),
  ];
  await assert.rejects(
    () => registrarCompraManual(USER, NUM, { valor: 15, operacion_id: OP_A }),
    (err) =>
      err.status === 409 &&
      err.code === "CONEXION_COMPRA_REQUERIDA" &&
      err.conexiones.length === 2
  );
  const consultas = http.gets.filter((url) => url.includes("/conversaciones"));
  assert.ok(consultas.length >= 2);
  assert.ok(
    consultas.every(
      (url) => url.includes("conexion_whatsapp_id=eq.") && url.includes("limit=1")
    )
  );
  assert.ok(!consultas.some((url) => url.includes("limit=200")));
  assert.strictEqual(postsConversion().length, 0);
  assert.strictEqual(patchesLeadCompro().length, 0);

  reset();
  prepararLineaUnica(250);
  const unaSola = await registrarCompraManual(USER, NUM, { valor: 15, operacion_id: OP_A });
  assert.strictEqual(unaSola.compra.modo, "unica");
  assert.strictEqual(unaSola.compra.conexion_whatsapp_id, CONN_A);
  assert.strictEqual(db.conversiones.length, 1);
  ok("8. Más de 200 conversaciones no ocultan una segunda línea ni impiden la única real");

  prepararLineaUnica();
  http.falloConversion = { status: 500, message: "relation timeout", data: { message: "db" } };
  await assert.rejects(
    () => registrarCompraManual(USER, NUM, { valor: 22, operacion_id: OP_A }),
    (err) => err.status === 502 && err.code === "CONVERSION_NO_REGISTRADA"
  );
  assert.strictEqual(db.conversiones.length, 0);
  assert.strictEqual(patchesLeadCompro().length, 0);
  assert.strictEqual(estadoLead.embudo, "interesado");
  assert.strictEqual(patchesRemarketing().length, 0);
  ok("9. Un error de Supabase al registrar la conversión llega como error");

  assert.strictEqual(estadoLead.embudo, "interesado");
  assert.ok(!patchesLeadCompro().some((item) => item.body.estado_embudo === "compro"));
  ok("10. El lead no queda comprado si la conversión no se registró");

  prepararLineaUnica();
  const antigua = await invocar(clientesRouter, "POST", "/" + NUM + "/compra", {
    valor: 11,
    moneda: "BOB",
  });
  assert.strictEqual(antigua.statusCode, 200);
  assert.strictEqual(antigua.body.compra.conexion_whatsapp_id, CONN_A);
  assert.ok(!Object.prototype.hasOwnProperty.call(postsConversion()[0].body, "id"));
  assert.strictEqual(postsConversion()[0].body.moneda, "BOB");
  assert.strictEqual(postsConversion()[0].body.origen, "manual");
  const segundaAntigua = await registrarCompraManual(USER, NUM, { valor: 12, moneda: "USD" });
  assert.strictEqual(db.conversiones.length, 2);
  assert.strictEqual(segundaAntigua.compra.modo, "unica");
  ok("11. El formato antiguo, sin operacion_id, sigue registrando la compra");

  prepararLineaUnica();
  await registrarCompraManual(USER, NUM, { valor: 70, operacion_id: OP_A });
  const guardadaRm = db.conversiones[0];
  const cerrada = decidirPrecioRemarketing({
    precio: "70 Bs.",
    envios: [
      {
        id: "rm-1",
        usuario_id: USER,
        cliente_numero: NUM,
        conexion_whatsapp_id: CONN_A,
        flujo_id: "flujo-1",
        familia: "remarketing",
        estado: "enviado",
        enviado_en: "2026-12-06T12:00:00.000Z",
        meta_message_id: "wamid.fase3",
      },
    ],
    conversiones: [guardadaRm],
    alcance: {
      usuarioId: USER,
      numero: NUM,
      conexionWhatsappId: CONN_A,
      flujoId: "flujo-1",
    },
  });
  assert.strictEqual(cerrada.aplica, false);
  assert.strictEqual(cerrada.motivo, "conversion_posterior");
  assert.strictEqual(patchesRemarketing().length, 1);
  assert.ok(patchesRemarketing()[0].url.includes("familia=eq.remarketing"));
  assert.ok(patchesRemarketing()[0].url.includes("conexion_whatsapp_id=eq." + CONN_A));
  assert.strictEqual(patchesRemarketing()[0].body.estado, "cancelado");
  ok("12. Precio Remarketing se apaga en la línea de la compra");

  const otroMonto = compra.asegurarOperacionId(
    { valor: "80", operacionId: null },
    { numero: NUM, storage, crearId }
  );
  assert.notStrictEqual(otroMonto.operacionId, borrador.operacionId);
  compra.confirmarExitoCompra(borrador, { numero: NUM, storage });
  const despues = compra.asegurarOperacionId(
    { valor: "39", operacionId: null },
    { numero: NUM, storage, crearId }
  );
  assert.notStrictEqual(despues.operacionId, borrador.operacionId);

  prepararLineaUnica();
  await registrarCompraManual(USER, NUM, { valor: 10, operacion_id: OP_A });
  await assert.rejects(
    () => registrarCompraManual(USER, NUM, { valor: 99, operacion_id: OP_A }),
    (err) => err.status === 409 && err.code === "OPERACION_COMPRA_DIVERGENTE"
  );
  assert.strictEqual(db.conversiones.length, 1);
  assert.strictEqual(db.conversiones[0].valor, 10);

  const ui = fs.readFileSync(path.join(RAIZ, "frontend/src/clientes/LeadProfile.jsx"), "utf8");
  const api = fs.readFileSync(path.join(RAIZ, "frontend/src/clientes/api.js"), "utf8");
  const hook = fs.readFileSync(path.join(RAIZ, "frontend/src/clientes/useClientes.js"), "utf8");
  assert.ok(ui.includes('res?.code === "CONEXION_COMPRA_REQUERIDA"'));
  assert.ok(ui.includes("sin_conexion: true"));
  assert.ok(ui.includes("el remarketing podría continuar"));
  assert.ok(ui.includes("Selecciona la línea donde se realizó la compra"));
  assert.ok(api.includes("err.conexiones = data.conexiones"));
  assert.ok(hook.includes('api.code === "CONEXION_COMPRA_REQUERIDA"'));
  assert.ok(hook.includes("conexiones: Array.isArray(api.conexiones)"));
  const precio = fs.readFileSync(path.join(RAIZ, "services/openaiPrecioRemarketing.js"), "utf8");
  assert.ok(!precio.includes("operacion_id"));
  assert.ok(!precio.includes("CONEXION_COMPRA_REQUERIDA"));
  ok("el selector 409, el id de operación y el aislamiento de OpenAI quedan cableados");

  console.log("\n" + passed + " grupos OK");
}

main().catch((err) => {
  console.error("❌", err);
  process.exitCode = 1;
});
