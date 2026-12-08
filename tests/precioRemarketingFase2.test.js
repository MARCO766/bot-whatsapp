/**
 * Fase 2 — conexión de la compra y última puerta de Remarketing.
 * Sin SQL, sin Meta y sin red. Ejecutar: node tests/precioRemarketingFase2.test.js
 */
process.env.SUPABASE_URL = "https://example.supabase.co";
process.env.SUPABASE_SECRET_KEY = "test-key";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const axios = require("axios");

const USER = "user-fase2";
const OTRO = "user-ajeno";
const NUM = "591700111";
const CONN_A = "conn-a";
const CONN_B = "conn-b";
const CONN_AJENA = "conn-ajena";
const RAIZ = path.join(__dirname, "..");

const db = {
  conversaciones: [],
  conexiones: [],
  conversiones: [],
};
const http = { gets: [], posts: [], patches: [] };

function eq(url, campo) {
  const q = String(url).split("?")[1] || "";
  const raw = new URLSearchParams(q).get(campo) || "";
  if (!raw.startsWith("eq.")) return null;
  return decodeURIComponent(raw.slice(3));
}

function instalarMock() {
  axios.get = async (url) => {
    http.gets.push(url);
    if (url.includes("/seguimientos_v2")) {
      return {
        data: [
          {
            id: "rm-no-usar",
            usuario_id: USER,
            cliente_numero: NUM,
            conexion_whatsapp_id: CONN_B,
            familia: "remarketing",
            estado: "pendiente",
          },
        ],
      };
    }
    if (url.includes("/conversaciones")) {
      const uid = eq(url, "usuario_id");
      const num = eq(url, "cliente_numero");
      let rows = db.conversaciones.filter(
        (row) => !uid || String(row.usuario_id) === String(uid)
      );
      if (num) rows = rows.filter((row) => String(row.cliente_numero) === String(num));
      const conexionEq = eq(url, "conexion_whatsapp_id");
      if (conexionEq) {
        rows = rows.filter((row) => String(row.conexion_whatsapp_id) === String(conexionEq));
      } else if (url.includes("conexion_whatsapp_id=not.is.null")) {
        rows = rows.filter((row) => row.conexion_whatsapp_id);
      }
      return { data: rows };
    }
    if (url.includes("/conexiones_whatsapp")) {
      if (url.includes("pixel_id")) return { data: [] };
      const uid = eq(url, "usuario_id");
      const id = eq(url, "id");
      let rows = db.conexiones.filter(
        (row) => !uid || String(row.usuario_id) === String(uid)
      );
      if (id) rows = rows.filter((row) => String(row.id) === String(id));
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
            estado_embudo: "interesado",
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
      const row = {
        id: "conv-" + (db.conversiones.length + 1),
        creado_en: "2026-12-06T15:00:00.000Z",
        ...body,
      };
      db.conversiones.push(row);
      return { data: [row] };
    }
    return { data: [] };
  };

  axios.patch = async (url, body) => {
    http.patches.push({ url, body });
    return { data: [] };
  };

  axios.delete = async (url) => {
    http.posts.push({ url, body: null, method: "delete" });
    return { data: [] };
  };
}

function reset() {
  db.conversaciones = [];
  db.conexiones = [];
  db.conversiones = [];
  http.gets = [];
  http.posts = [];
  http.patches = [];
}

function postsConversion() {
  return http.posts.filter((item) => item.url.includes("/crm_conversiones"));
}

function patchesRemarketing() {
  return http.patches.filter(
    (item) =>
      item.url.includes("/seguimientos_v2") && item.url.includes("familia=eq.remarketing")
  );
}

function linea(id, usuarioId, nombre) {
  return { id, usuario_id: usuarioId, nombre, numero: "591111" + id.slice(-1) };
}

function conversacion(conexionId, numero = NUM, usuarioId = USER) {
  return {
    usuario_id: usuarioId,
    cliente_numero: numero,
    conexion_whatsapp_id: conexionId,
  };
}

let passed = 0;
function ok(name) {
  passed += 1;
  console.log("✅", name);
}

function invocar(router, method, url, body, usuarioId = USER) {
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
      session: { usuario: { id: usuarioId } },
      app: { get: () => null },
    };
    let settled = false;
    const finish = (res) => {
      if (settled) return;
      settled = true;
      resolve(res);
    };
    const res = {
      statusCode: 200,
      body: null,
      status(code) {
        this.statusCode = code;
        return this;
      },
      json(payload) {
        this.body = payload;
        finish(this);
        return this;
      },
    };
    const timer = setTimeout(() => {
      if (!settled) reject(new Error("la ruta no respondió: " + method + " " + url));
    }, 2000);
    router(req, res, (err) => {
      clearTimeout(timer);
      if (err) reject(err);
      else finish(res);
    });
  });
}

async function main() {
  instalarMock();
  const {
    registrarCompraManual,
    getCliente,
    decidirConexionCompra,
    listarConexionesValidasDeCliente,
  } = require("../services/clientesService");
  const { decidirPrecioRemarketing } = require("../services/openaiPrecioRemarketing");
  const flujosRouter = require("../routes/flujosApi");
  const clientesRouter = require("../routes/clientesApi");
  const {
    enviarSeguimientoV2,
    conversionPosteriorAlEnvioProgramado,
  } = require("../services/seguimientoV2/seguimientoV2Sender");
  const {
    procesarSeguimientoV2Item,
  } = require("../services/seguimientoV2/seguimientoV2Worker");
  const {
    FAMILIA_REMARKETING,
    FAMILIA_SEGUIMIENTO_CRM_V2,
    ESTADOS_SEGUIMIENTO_V2,
  } = require("../services/seguimientoV2/constants");

  const decisionVacia = decidirConexionCompra({
    conexionesValidas: [
      { id: CONN_A, etiqueta: "Ventas" },
      { id: CONN_B, etiqueta: "Soporte" },
    ],
  });
  assert.strictEqual(decisionVacia.ok, false);
  assert.strictEqual(decisionVacia.status, 409);
  assert.strictEqual(decisionVacia.conexionWhatsappId, undefined);
  assert.strictEqual(
    decidirConexionCompra({ conexionesValidas: [{ id: CONN_A }] }).conexionWhatsappId,
    CONN_A
  );
  assert.strictEqual(
    decidirConexionCompra({ conexionesValidas: [] }).conexionWhatsappId,
    null
  );
  assert.strictEqual(
    decidirConexionCompra({
      sinConexion: true,
      conexionesValidas: [{ id: CONN_A }, { id: CONN_B }],
    }).conexionWhatsappId,
    null
  );
  const ajena = decidirConexionCompra({
    conexionSolicitada: CONN_AJENA,
    conexionPropia: null,
    conexionesValidas: [{ id: CONN_A }],
  });
  assert.strictEqual(ajena.ok, false);
  assert.strictEqual(ajena.status, 403);
  ok("decisión: una línea se asocia, varias exigen elección y una ajena no se sustituye");

  reset();
  db.conexiones = [linea(CONN_A, USER, "Ventas")];
  db.conversaciones = [
    conversacion(CONN_A),
    conversacion(CONN_A),
  ];
  const una = await registrarCompraManual(USER, "+591 700-111", { valor: 39 });
  const postUna = postsConversion();
  assert.strictEqual(postUna.length, 1);
  assert.strictEqual(postUna[0].body.cliente_numero, NUM);
  assert.strictEqual(postUna[0].body.conexion_whatsapp_id, CONN_A);
  assert.strictEqual(una.compra.modo, "unica");
  assert.strictEqual(una.conexionCompraModo, "unica");
  assert.strictEqual(patchesRemarketing().length, 1);
  assert.ok(patchesRemarketing()[0].url.includes("conexion_whatsapp_id=eq." + CONN_A));
  assert.ok(patchesRemarketing()[0].url.includes("familia=eq.remarketing"));
  ok("1. Una sola conexión válida se asocia sola y cancela solo esa línea");

  reset();
  db.conexiones = [linea(CONN_A, USER, "Ventas"), linea(CONN_B, USER, "Soporte")];
  db.conversaciones = [conversacion(CONN_A), conversacion(CONN_B)];
  const perfilVarias = await getCliente(USER, NUM);
  assert.strictEqual(perfilVarias.conexionCompraModo, "varias");
  assert.strictEqual(perfilVarias.conexionesCompra.length, 2);
  await assert.rejects(
    () => registrarCompraManual(USER, NUM, { valor: 20 }),
    (err) => err.status === 409 && err.code === "CONEXION_COMPRA_REQUERIDA"
  );
  assert.strictEqual(postsConversion().length, 0);
  assert.strictEqual(patchesRemarketing().length, 0);
  const elegida = await registrarCompraManual(USER, NUM, {
    valor: 20,
    conexion_whatsapp_id: CONN_B,
  });
  assert.strictEqual(elegida.compra.conexion_whatsapp_id, CONN_B);
  assert.ok(patchesRemarketing()[0].url.includes("conexion_whatsapp_id=eq." + CONN_B));
  assert.ok(!patchesRemarketing()[0].url.includes("conexion_whatsapp_id=eq." + CONN_A));
  ok("2. Varias conexiones exigen selección explícita; no se elige la primera");

  reset();
  db.conexiones = [linea(CONN_A, USER, "Ventas"), linea(CONN_B, USER, "Soporte")];
  db.conversaciones = [conversacion(CONN_A), conversacion(CONN_B)];
  const sinAsociar = await registrarCompraManual(USER, NUM, {
    valor: 15,
    sin_conexion: true,
  });
  assert.strictEqual(sinAsociar.compra.conexion_whatsapp_id, null);
  assert.strictEqual(sinAsociar.compra.sin_conexion, true);
  assert.strictEqual(postsConversion()[0].body.conexion_whatsapp_id, null);
  assert.strictEqual(patchesRemarketing().length, 0);
  ok("3. Registrar sin asociar guarda null y no cancela líneas");

  reset();
  db.conexiones = [linea(CONN_A, USER, "Ventas")];
  db.conversaciones = [conversacion(CONN_AJENA)];
  const huerfana = await registrarCompraManual(USER, NUM, { valor: 5 });
  assert.strictEqual(huerfana.compra.conexion_whatsapp_id, null);
  assert.strictEqual(huerfana.conexionCompraModo, "ninguna");
  assert.ok(!http.gets.some((url) => url.includes("/seguimientos_v2")));
  assert.strictEqual(patchesRemarketing().length, 0);

  reset();
  db.conexiones = [];
  db.conversaciones = [];
  const ninguna = await registrarCompraManual(USER, NUM, { valor: 5 });
  assert.strictEqual(ninguna.compra.conexion_whatsapp_id, null);
  assert.strictEqual(ninguna.compra.modo, "ninguna");
  assert.strictEqual(patchesRemarketing().length, 0);
  ok("4. Sin conversación válida la compra queda sin conexión y no usa remarketing para elegir línea");

  reset();
  db.conexiones = [
    linea(CONN_A, USER, "Ventas"),
    linea(CONN_AJENA, OTRO, "Ajena"),
  ];
  db.conversaciones = [conversacion(CONN_A)];
  await assert.rejects(
    () =>
      registrarCompraManual(USER, NUM, {
        valor: 50,
        conexion_whatsapp_id: CONN_AJENA,
        sin_conexion: true,
      }),
    (err) => err.status === 403 && err.code === "CONEXION_AJENA"
  );
  assert.strictEqual(postsConversion().length, 0);
  assert.strictEqual(patchesRemarketing().length, 0);
  const rechazo = await invocar(clientesRouter, "POST", "/" + NUM + "/compra", {
    valor: 50,
    conexion_whatsapp_id: CONN_AJENA,
  });
  assert.strictEqual(rechazo.statusCode, 403);
  assert.strictEqual(rechazo.body.code, "CONEXION_AJENA");
  assert.strictEqual(postsConversion().length, 0);
  ok("5. Una conexión de otro usuario se rechaza y no se sustituye");

  reset();
  db.conexiones = [linea(CONN_A, USER, "Ventas"), linea(CONN_B, USER, "Soporte")];
  db.conversaciones = [conversacion(CONN_A)];
  await registrarCompraManual(USER, NUM, { valor: 70, conexion_whatsapp_id: CONN_A });
  const guardada = db.conversiones[0];
  const envio = {
    id: "rm-1",
    usuario_id: USER,
    cliente_numero: NUM,
    conexion_whatsapp_id: CONN_A,
    flujo_id: "flujo-1",
    familia: "remarketing",
    estado: "enviado",
    enviado_en: "2026-12-06T12:00:00.000Z",
    meta_message_id: "wamid.fase2",
  };
  const cerrada = decidirPrecioRemarketing({
    precio: "70 Bs.",
    envios: [envio],
    conversiones: [guardada],
    alcance: {
      usuarioId: USER,
      numero: NUM,
      conexionWhatsappId: CONN_A,
      flujoId: "flujo-1",
    },
  });
  const otraLinea = decidirPrecioRemarketing({
    precio: "70 Bs.",
    envios: [{ ...envio, id: "rm-2", conexion_whatsapp_id: CONN_B }],
    conversiones: [guardada],
    alcance: {
      usuarioId: USER,
      numero: NUM,
      conexionWhatsappId: CONN_B,
      flujoId: "flujo-1",
    },
  });
  assert.strictEqual(cerrada.aplica, false);
  assert.strictEqual(cerrada.motivo, "conversion_posterior");
  assert.strictEqual(otraLinea.aplica, true);
  assert.strictEqual(patchesRemarketing().length, 1);
  assert.ok(patchesRemarketing()[0].url.includes("familia=eq.remarketing"));
  assert.ok(patchesRemarketing()[0].url.includes("conexion_whatsapp_id=eq." + CONN_A));
  assert.ok(patchesRemarketing()[0].url.includes("estado=in.(pendiente,procesando)"));
  assert.ok(!patchesRemarketing()[0].url.includes(CONN_B));
  ok("6-7. La compra asociada cierra Precio Remarketing y cancela solo pendientes/procesando de esa línea");

  reset();
  const viejo = await invocar(flujosRouter, "POST", "/api/flujos/conversiones", {
    cliente_numero: NUM,
    valor: 12,
    origen: "hotmart",
  });
  assert.strictEqual(viejo.statusCode, 200);
  assert.strictEqual(viejo.body.ok, true);
  assert.strictEqual(postsConversion()[0].body.conexion_whatsapp_id, null);
  assert.strictEqual(patchesRemarketing().length, 0);
  ok("8. POST antiguo sin conexión sigue guardando null");

  reset();
  db.conexiones = [linea(CONN_A, USER, "Ventas")];
  const conLinea = await invocar(flujosRouter, "POST", "/api/flujos/conversiones", {
    cliente_numero: NUM,
    valor: 12,
    conexion_whatsapp_id: CONN_A,
  });
  assert.strictEqual(conLinea.statusCode, 200);
  assert.strictEqual(postsConversion()[0].body.conexion_whatsapp_id, CONN_A);
  assert.ok(patchesRemarketing()[0].url.includes("conexion_whatsapp_id=eq." + CONN_A));
  ok("9. POST con conexión válida guarda esa conexión");

  reset();
  db.conexiones = [linea(CONN_A, USER, "Ventas"), linea(CONN_AJENA, OTRO, "Ajena")];
  const ajenaApi = await invocar(flujosRouter, "POST", "/api/flujos/conversiones", {
    cliente_numero: NUM,
    valor: 12,
    conexion_whatsapp_id: CONN_AJENA,
  });
  assert.strictEqual(ajenaApi.statusCode, 403);
  assert.strictEqual(postsConversion().length, 0);
  assert.strictEqual(patchesRemarketing().length, 0);
  ok("10. POST con conexión ajena se rechaza");

  const flow = fs.readFileSync(path.join(RAIZ, "services/flowService.js"), "utf8");
  const inicioNodo = flow.indexOf("async function ejecutarNodoConversion");
  const finNodo = flow.indexOf("async function ejecutarNodo(", inicioNodo);
  const bloqueNodo = flow.slice(inicioNodo, finNodo);
  assert.ok(bloqueNodo.includes("flowContext.conexionWhatsappId ?? conexionLineaEntrante ?? null"));
  assert.ok(bloqueNodo.includes("conexionWhatsappId: conexionParaConversion"));
  assert.ok(!bloqueNodo.includes("resolverConexionConversionEntrante"));
  const apiSrc = fs.readFileSync(path.join(RAIZ, "routes/flujosApi.js"), "utf8");
  assert.ok(apiSrc.includes("conexionWhatsappId: conexionEntrante.conexionWhatsappId"));
  ok("11. El nodo Conversión sigue enviando su propia conexión y no pasa por la validación del POST");

  const RUN = "2026-12-06T12:00:00.000Z";
  const registro = {
    id: "seg-rm-1",
    usuario_id: USER,
    cliente_numero: NUM,
    conexion_whatsapp_id: CONN_A,
    familia: FAMILIA_REMARKETING,
    estado: ESTADOS_SEGUIMIENTO_V2.PROCESANDO,
    run_at: RUN,
    tipo: "texto",
    contenido: "Oferta remarketing",
    campana_id: "camp-rm",
    paso_index: 0,
  };
  const anterior = conversionPosteriorAlEnvioProgramado(registro, [
    {
      id: "c-antes",
      usuario_id: USER,
      cliente_numero: NUM,
      conexion_whatsapp_id: CONN_A,
      creado_en: "2026-12-06T11:00:00.000Z",
    },
  ]);
  const igual = conversionPosteriorAlEnvioProgramado(registro, [
    {
      id: "c-igual",
      usuario_id: USER,
      cliente_numero: NUM,
      conexion_whatsapp_id: CONN_A,
      creado_en: RUN,
    },
  ]);
  const otra = conversionPosteriorAlEnvioProgramado(registro, [
    {
      id: "c-otra",
      usuario_id: USER,
      cliente_numero: NUM,
      conexion_whatsapp_id: CONN_B,
      creado_en: "2026-12-06T13:00:00.000Z",
    },
  ]);
  assert.strictEqual(anterior, null);
  assert.strictEqual(igual.id, "c-igual");
  assert.strictEqual(otra, null);

  function depsEnvio(extra = {}) {
    return {
      existeMensajePorSeguimientoV2Id: async () => null,
      resolverConexionV2: async () => ({ id: CONN_A, phone_id: "phone-1" }),
      evaluarVentana24hSeguimientoV2: async () => ({ permitir: true, motivo: null }),
      enviarTextoWhatsApp: async () => ({ whatsapp_message_id: "wamid.texto" }),
      enviarMediaWhatsApp: async () => ({ whatsapp_message_id: "wamid.media" }),
      ...extra,
    };
  }

  reset();
  let meta = 0;
  const bloqueado = await enviarSeguimientoV2(registro, {
    deps: depsEnvio({
      obtenerPorId: async () => ({ ...registro }),
      buscarConversionesRemarketing: async () => ({
        id: "conv-puerta",
        usuario_id: USER,
        cliente_numero: NUM,
        conexion_whatsapp_id: CONN_A,
        creado_en: RUN,
      }),
      enviarTextoWhatsApp: async () => {
        meta += 1;
        return { whatsapp_message_id: "wamid.no" };
      },
    }),
  });
  assert.strictEqual(bloqueado.ok, false);
  assert.strictEqual(bloqueado.motivo, "conversion_registrada");
  assert.strictEqual(bloqueado.bloqueadoRemarketing, true);
  assert.strictEqual(meta, 0);
  assert.strictEqual(patchesRemarketing().length, 1);
  assert.ok(patchesRemarketing()[0].url.includes("estado=eq.procesando"));
  assert.ok(patchesRemarketing()[0].url.includes("familia=eq.remarketing"));
  assert.strictEqual(patchesRemarketing()[0].body.estado, "cancelado");
  ok("12. Compra registrada antes de la última comprobación: no hay POST a Meta y se cancela si sigue procesando");

  meta = 0;
  let consultas = 0;
  let cancelaciones = 0;
  const yaCancelado = await enviarSeguimientoV2(registro, {
    deps: depsEnvio({
      obtenerPorId: async () => ({
        ...registro,
        estado: ESTADOS_SEGUIMIENTO_V2.CANCELADO,
      }),
      buscarConversionesRemarketing: async () => {
        consultas += 1;
        return null;
      },
      cancelarRemarketingSiProcesando: async () => {
        cancelaciones += 1;
        return null;
      },
      enviarTextoWhatsApp: async () => {
        meta += 1;
        return { whatsapp_message_id: "wamid.no" };
      },
    }),
  });
  assert.strictEqual(yaCancelado.ok, false);
  assert.strictEqual(yaCancelado.motivo, "ya_cancelado");
  assert.strictEqual(meta, 0);
  assert.strictEqual(consultas, 0);
  assert.strictEqual(cancelaciones, 0);
  ok("13. Registro cancelado antes del envío: no se envía");

  let estadoDb = ESTADOS_SEGUIMIENTO_V2.PENDIENTE;
  const resultadoWorker = await procesarSeguimientoV2Item(
    { ...registro, estado: ESTADOS_SEGUIMIENTO_V2.PENDIENTE },
    {
      deps: {
        estaBotPausado: async () => false,
        reservarParaEnvio: async () => {
          estadoDb = ESTADOS_SEGUIMIENTO_V2.PROCESANDO;
          return { ...registro, estado: estadoDb };
        },
        obtenerPorId: async () => ({ ...registro, estado: estadoDb }),
        actualizarEstadoSiEn: async (_id, estado, desde) => {
          if (!desde.includes(estadoDb)) return null;
          estadoDb = estado;
          return { ...registro, estado };
        },
        insertarLog: async () => null,
        enviarSeguimientoV2: (pre) =>
          enviarSeguimientoV2(pre, {
            deps: depsEnvio({
              obtenerPorId: async () => {
                estadoDb = ESTADOS_SEGUIMIENTO_V2.CANCELADO;
                return { ...registro, estado: estadoDb };
              },
              buscarConversionesRemarketing: async () => {
                throw new Error("no debía consultar una conversión");
              },
              enviarTextoWhatsApp: async () => {
                meta += 1;
                return { whatsapp_message_id: "wamid.no" };
              },
            }),
          }),
      },
    }
  );
  assert.strictEqual(resultadoWorker.ok, false);
  assert.strictEqual(resultadoWorker.motivo, "ya_cancelado");
  assert.strictEqual(estadoDb, ESTADOS_SEGUIMIENTO_V2.CANCELADO);
  assert.strictEqual(meta, 0);
  ok("13b. El worker termina sin convertir un cancelado en fallido ni enviar");

  meta = 0;
  consultas = 0;
  const itemV2 = {
    ...registro,
    id: "seg-v2-1",
    familia: FAMILIA_SEGUIMIENTO_CRM_V2,
    contenido: "Hola seguimiento V2",
    tipo: "texto",
  };
  estadoDb = ESTADOS_SEGUIMIENTO_V2.PENDIENTE;
  const workerV2 = await procesarSeguimientoV2Item(
    { ...itemV2, estado: ESTADOS_SEGUIMIENTO_V2.PENDIENTE },
    {
      deps: {
        estaBotPausado: async () => false,
        reservarParaEnvio: async () => {
          estadoDb = ESTADOS_SEGUIMIENTO_V2.PROCESANDO;
          return { ...itemV2, estado: estadoDb };
        },
        obtenerPorId: async () => ({ ...itemV2, estado: estadoDb }),
        actualizarEstadoSiEn: async (_id, estado, desde) => {
          if (!desde.includes(estadoDb)) return null;
          estadoDb = estado;
          return { ...itemV2, estado };
        },
        insertarLog: async () => null,
        enviarSeguimientoV2: (pre) =>
          enviarSeguimientoV2(pre, {
            deps: depsEnvio({
              obtenerPorId: async () => {
                throw new Error("V2 no debe releer la puerta de remarketing");
              },
              obtenerCrmPorId: async () => ({
                ...pre,
                estado: ESTADOS_SEGUIMIENTO_V2.PROCESANDO,
              }),
              buscarConversionCrm: async () => null,
              buscarConversionesRemarketing: async () => {
                consultas += 1;
                return { id: "no" };
              },
              enviarTextoWhatsApp: async () => {
                meta += 1;
                return { whatsapp_message_id: "wamid.v2" };
              },
            }),
          }),
      },
    }
  );
  assert.strictEqual(workerV2.ok, true);
  assert.strictEqual(workerV2.motivo, "enviado");
  assert.strictEqual(estadoDb, ESTADOS_SEGUIMIENTO_V2.ENVIADO);
  assert.strictEqual(meta, 1);
  assert.strictEqual(consultas, 0);

  meta = 0;
  consultas = 0;
  const mediaV2 = await enviarSeguimientoV2(
    {
      ...itemV2,
      id: "seg-v2-media",
      tipo: "imagen",
      contenido: "Pie V2",
      media_url: "https://example.supabase.co/storage/v1/object/public/archivos/foto.jpg",
      media_filename: "foto.jpg",
      estado: ESTADOS_SEGUIMIENTO_V2.PROCESANDO,
    },
    {
      deps: depsEnvio({
        obtenerCrmPorId: async () => ({
          ...itemV2,
          id: "seg-v2-media",
          tipo: "imagen",
          estado: ESTADOS_SEGUIMIENTO_V2.PROCESANDO,
        }),
        buscarConversionCrm: async () => null,
        buscarConversionesRemarketing: async () => {
          consultas += 1;
          return { id: "no" };
        },
        enviarMediaWhatsApp: async () => {
          meta += 1;
          return { whatsapp_message_id: "wamid.v2m" };
        },
      }),
    }
  );
  assert.strictEqual(mediaV2.ok, true);
  assert.strictEqual(meta, 1);
  assert.strictEqual(consultas, 0);
  ok("14. Seguimiento V2, texto y multimedia, envía si no hay compra y no entra en la puerta de remarketing");

  const senderSrc = fs.readFileSync(
    path.join(RAIZ, "services/seguimientoV2/seguimientoV2Sender.js"),
    "utf8"
  );
  assert.ok(senderSrc.includes("Ventana residual"));
  assert.ok(senderSrc.includes("No hay transacción abierta"));
  assert.ok(senderSrc.includes("esta puerta no cubre esa carrera") || senderSrc.includes("Esta puerta no cubre esa carrera"));

  const orden = [];
  let compraDespues = false;
  const residual = await enviarSeguimientoV2(registro, {
    deps: depsEnvio({
      obtenerPorId: async () => ({ ...registro }),
      buscarConversionesRemarketing: async () => {
        orden.push("consulta");
        return null;
      },
      enviarTextoWhatsApp: async () => {
        compraDespues = true;
        orden.push("meta");
        return { whatsapp_message_id: "wamid.residual" };
      },
    }),
  });
  assert.strictEqual(residual.ok, true);
  assert.deepStrictEqual(orden, ["consulta", "meta"]);
  assert.strictEqual(compraDespues, true);
  ok("15. Si la compra aparece después de la última consulta, el POST a Meta todavía puede salir");

  meta = 0;
  consultas = 0;
  const textoOk = await enviarSeguimientoV2(registro, {
    deps: depsEnvio({
      obtenerPorId: async () => ({ ...registro }),
      buscarConversionesRemarketing: async () => {
        consultas += 1;
        return null;
      },
      enviarTextoWhatsApp: async () => {
        meta += 1;
        return { whatsapp_message_id: "wamid.t" };
      },
    }),
  });
  const mediaBloqueada = await enviarSeguimientoV2(
    {
      ...registro,
      id: "seg-rm-media",
      tipo: "imagen",
      contenido: "Oferta",
      media_url: "https://example.supabase.co/storage/v1/object/public/archivos/oferta.jpg",
      media_filename: "oferta.jpg",
    },
    {
      deps: depsEnvio({
        obtenerPorId: async () => ({
          ...registro,
          id: "seg-rm-media",
          tipo: "imagen",
          estado: ESTADOS_SEGUIMIENTO_V2.PROCESANDO,
          familia: FAMILIA_REMARKETING,
        }),
        buscarConversionesRemarketing: async () => {
          consultas += 1;
          return {
            id: "conv-media",
            usuario_id: USER,
            cliente_numero: NUM,
            conexion_whatsapp_id: CONN_A,
            creado_en: "2026-12-06T12:00:01.000Z",
          };
        },
        cancelarRemarketingSiProcesando: async () => ({ estado: "cancelado" }),
        enviarMediaWhatsApp: async () => {
          meta += 1;
          return { whatsapp_message_id: "wamid.m" };
        },
      }),
    }
  );
  assert.strictEqual(textoOk.ok, true);
  assert.strictEqual(mediaBloqueada.ok, false);
  assert.strictEqual(mediaBloqueada.motivo, "conversion_registrada");
  assert.strictEqual(consultas, 2);
  assert.strictEqual(meta, 1);
  ok("16. Texto y multimedia pasan por la misma puerta, pegada al POST");

  const precioSrc = fs.readFileSync(
    path.join(RAIZ, "services/openaiPrecioRemarketing.js"),
    "utf8"
  );
  const agentSrc = fs.readFileSync(path.join(RAIZ, "services/aiService.js"), "utf8");
  const lectorSrc = fs.readFileSync(
    path.join(RAIZ, "services/openaiPaymentReaderService.js"),
    "utf8"
  );
  const uiSrc = fs.readFileSync(
    path.join(RAIZ, "frontend/src/clientes/LeadProfile.jsx"),
    "utf8"
  );
  assert.ok(precioSrc.includes("function decidirPrecioRemarketing"));
  assert.ok(!precioSrc.includes("ultimaPuertaRemarketing"));
  assert.ok(!agentSrc.includes("ultimaPuertaRemarketing"));
  assert.ok(!lectorSrc.includes("conexionCompraModo"));
  assert.ok(uiSrc.includes("Selecciona la línea donde se realizó la compra"));
  assert.ok(uiSrc.includes("el remarketing podría continuar"));
  assert.ok(uiSrc.includes("sin_conexion: true"));
  assert.ok(
    fs.readFileSync(path.join(RAIZ, "frontend/src/clientes/api.js"), "utf8").includes(
      "JSON.stringify(body)"
    )
  );
  const listadas = await listarConexionesValidasDeCliente(USER, NUM);
  assert.ok(Array.isArray(listadas));
  ok("17-21. Precio Remarketing, Agent Rápido, lector, prompt y el POST antiguo quedan fuera de esta puerta");

  console.log("\n" + passed + " grupos OK");
}

main()
  .catch((err) => {
    console.error("❌", err);
    process.exitCode = 1;
  });
