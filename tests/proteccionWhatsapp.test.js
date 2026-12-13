/**
 * Protección WhatsApp — módulo aislado.
 * Ejecutar: node --test tests/proteccionWhatsapp.test.js
 */
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const test = require("node:test");

const {
  consultarCalidadNumero,
  versionGraphMacbot,
  sanitizarTexto,
} = require("../services/proteccionWhatsapp/consultaCalidad");
const { crearRepositorio, COLUMNAS_ESTADO } = require("../services/proteccionWhatsapp/repositorio");
const {
  armarVistaPublica,
  detectarCambios,
  sincronizarConexion,
  etiquetaCalidad,
} = require("../services/proteccionWhatsapp/sincronizar");
const {
  ejecutarCiclo,
  startProteccionWhatsappWorker,
  workerHabilitado,
} = require("../jobs/proteccionWhatsappWorker");

const ROOT = path.join(__dirname, "..");
const TOKEN = "EAAsupersecretoDePrueba";

function leer(rel) {
  return fs.readFileSync(path.join(ROOT, rel), "utf8");
}

function repoMemoria() {
  const estados = [];
  const alertas = [];
  return {
    estados,
    alertas,
    async obtenerEstado(usuarioId, conexionId) {
      return (
        estados.find(
          (fila) =>
            fila.usuario_id === usuarioId && fila.conexion_whatsapp_id === conexionId
        ) || null
      );
    },
    async guardarEstado(fila) {
      assert.equal(Object.prototype.hasOwnProperty.call(fila, "token"), false);
      const idx = estados.findIndex(
        (actual) =>
          actual.usuario_id === fila.usuario_id &&
          actual.conexion_whatsapp_id === fila.conexion_whatsapp_id
      );
      if (idx >= 0) estados[idx] = fila;
      else estados.push(fila);
      return fila;
    },
    async insertarAlerta(fila) {
      alertas.push(fila);
      return { ...fila, id: `alerta-${alertas.length}` };
    },
  };
}

test("la versión de Graph es la del diagnóstico de conexión, no una versión nueva", () => {
  const diagnostico = leer("services/conexionDiagnosticoService.js");
  const match = diagnostico.match(/const\s+GRAPH_VERSION\s*=\s*["'](v\d+(?:\.\d+)?)["']/);
  assert.ok(match);
  assert.equal(versionGraphMacbot(), match[1]);
  assert.equal(leer("services/proteccionWhatsapp/consultaCalidad.js").includes(match[1]), false);
});

test("la consulta de calidad es un GET y no pone el token en la URL", async () => {
  const llamadas = [];
  const lectura = await consultarCalidadNumero(
    { phoneId: "106540352242922", token: TOKEN },
    {
      http: {
        async get(url, config) {
          llamadas.push({ url, config });
          return {
            data: {
              quality_rating: "GREEN",
              status: "CONNECTED",
              messaging_limit_tier: "TIER_1K",
              throughput: { level: "STANDARD" },
              display_phone_number: "+591 70000000",
            },
          };
        },
      },
    }
  );

  assert.equal(llamadas.length, 1);
  assert.equal(lectura.ok, true);
  assert.equal(lectura.quality_rating, "GREEN");
  assert.equal(lectura.status, "CONNECTED");
  assert.equal(lectura.messaging_limit_tier, "TIER_1K");
  assert.equal(lectura.throughput_level, "STANDARD");
  assert.equal(llamadas[0].url.includes("graph.facebook.com"), true);
  assert.equal(llamadas[0].url.includes("/messages"), false);
  assert.equal(llamadas[0].url.includes(TOKEN), false);
  assert.equal(llamadas[0].config.params.fields.includes("quality_rating"), true);
  assert.equal(llamadas[0].config.headers.Authorization, `Bearer ${TOKEN}`);
});

test("si Meta rechaza un campo opcional, reintenta y conserva quality_rating", async () => {
  const fields = [];
  const lectura = await consultarCalidadNumero(
    { phoneId: "99", token: TOKEN },
    {
      http: {
        async get(_url, config) {
          fields.push(config.params.fields);
          if (config.params.fields.includes("messaging_limit_tier")) {
            const error = new Error("field");
            error.response = {
              status: 400,
              data: {
                error: {
                  code: 100,
                  message: "(#100) Tried accessing nonexisting field (messaging_limit_tier)",
                },
              },
            };
            throw error;
          }
          return {
            data: {
              quality_rating: "YELLOW",
              status: "FLAGGED",
              throughput: { level: "HIGH" },
              display_phone_number: "59170000000",
            },
          };
        },
      },
    }
  );

  assert.equal(fields.length, 2);
  assert.equal(lectura.ok, true);
  assert.equal(lectura.quality_rating, "YELLOW");
  assert.equal(lectura.messaging_limit_tier, null);
  assert.equal(lectura.throughput_level, "HIGH");
});

test("un token sin permiso no se filtra en el detalle y no se trata como envío", async () => {
  const lectura = await consultarCalidadNumero(
    { phoneId: "99", token: TOKEN },
    {
      http: {
        async get() {
          const error = new Error("permiso");
          error.response = {
            status: 403,
            data: {
              error: {
                code: 10,
                message: `Application does not have permission for ${TOKEN}`,
              },
            },
          };
          throw error;
        },
      },
    }
  );

  assert.equal(lectura.ok, false);
  assert.equal(lectura.error_codigo, "sin_permiso");
  assert.equal(lectura.error_detalle.includes(TOKEN), false);
  assert.equal(sanitizarTexto(`Bearer ${TOKEN}`).includes(TOKEN), false);
});

test("la vista vacía no incluye tokens y aísla por usuario y conexión", () => {
  const vacia = armarVistaPublica(
    "usuario-1",
    [
      {
        id: "conexion-1",
        usuario_id: "usuario-1",
        nombre: "Ventas",
        numero: "+59170000000",
        phone_id: "111",
        token: TOKEN,
      },
      {
        id: "conexion-2",
        usuario_id: "usuario-2",
        nombre: "Ajena",
        numero: "+1000",
        phone_id: "222",
        token: "EAAajena",
      },
    ],
    [
      {
        usuario_id: "usuario-2",
        conexion_whatsapp_id: "conexion-2",
        quality_rating: "RED",
        consulta_ok: true,
        consultado_en: "2026-12-13T12:00:00.000Z",
      },
    ],
    [
      {
        id: "alerta-ajena",
        usuario_id: "usuario-2",
        conexion_whatsapp_id: "conexion-2",
        campo: "quality_rating",
        valor_anterior: "GREEN",
        valor_nuevo: "RED",
      },
    ]
  );

  assert.equal(vacia.hayConsultas, false);
  assert.equal(vacia.mensaje, "Todavía no hay consultas de calidad.");
  assert.equal(vacia.lineas.length, 1);
  assert.equal(vacia.lineas[0].conexionWhatsappId, "conexion-1");
  assert.equal(vacia.lineas[0].qualityLabel, "Desconocida");
  assert.equal(vacia.lineas[0].consultadoEn, null);
  assert.equal(vacia.alertas.length, 0);
  assert.equal(JSON.stringify(vacia).includes("EAA"), false);
  assert.equal(etiquetaCalidad("NA"), "Desconocida");
  assert.equal(etiquetaCalidad("GREEN"), "GREEN");
});

test("la primera lectura no alerta y un fallo posterior no borra la calidad ni el historial", async () => {
  const repo = repoMemoria();
  const conexion = {
    id: "conexion-1",
    usuario_id: "usuario-1",
    phone_id: "111",
    token: TOKEN,
    nombre: "Ventas",
  };

  const primera = await sincronizarConexion(conexion, {
    repo,
    consultar: async () => ({
      ok: true,
      quality_rating: "GREEN",
      status: "CONNECTED",
      messaging_limit_tier: "TIER_250",
      throughput_level: "STANDARD",
      display_phone_number: "+591 70000000",
    }),
  });
  assert.equal(primera.alertas.length, 0);
  assert.equal(repo.estados.length, 1);
  assert.equal(repo.estados[0].usuario_id, "usuario-1");
  assert.equal(repo.estados[0].conexion_whatsapp_id, "conexion-1");
  assert.equal(JSON.stringify(repo.estados).includes(TOKEN), false);

  const cambio = await sincronizarConexion(conexion, {
    repo,
    consultar: async () => ({
      ok: true,
      quality_rating: "RED",
      status: "FLAGGED",
      messaging_limit_tier: "TIER_250",
      throughput_level: "STANDARD",
      display_phone_number: "+591 70000000",
    }),
  });
  assert.equal(cambio.alertas.length, 2);
  assert.deepEqual(
    cambio.alertas.map((alerta) => alerta.campo).sort(),
    ["quality_rating", "status"]
  );
  assert.equal(cambio.alertas[0].usuario_id, "usuario-1");
  assert.equal(cambio.alertas[0].conexion_whatsapp_id, "conexion-1");

  const antes = repo.alertas.length;
  const fallo = await sincronizarConexion(conexion, {
    repo,
    consultar: async () => ({
      ok: false,
      error_codigo: "meta_no_disponible",
      error_detalle: "timeout",
    }),
  });
  assert.equal(fallo.alertas.length, 0);
  assert.equal(repo.alertas.length, antes);
  assert.equal(repo.estados.length, 1);
  assert.equal(repo.estados[0].quality_rating, "RED");
  assert.equal(repo.estados[0].consulta_ok, false);
  assert.equal(detectarCambios({ consulta_ok: true, quality_rating: "RED" }, fallo.fila).length, 0);
});

test("guardar estado filtra por usuario y conexión y descarta el token", async () => {
  const posts = [];
  const patches = [];
  let guardado = null;
  const http = {
    async get(url) {
      if (url.includes("proteccion_whatsapp_estado") && guardado) return { data: [guardado] };
      return { data: [] };
    },
    async post(_url, body) {
      guardado = body;
      posts.push(body);
      return { data: [] };
    },
    async patch(url, body) {
      patches.push({ url, body });
      guardado = body;
      return { data: [] };
    },
  };
  const repo = crearRepositorio({
    http,
    supabaseUrl: "https://example.supabase.co",
    supabaseKey: "service-key",
  });

  await repo.guardarEstado({
    usuario_id: "usuario-1",
    conexion_whatsapp_id: "conexion-1",
    phone_id: "111",
    quality_rating: "GREEN",
    consulta_ok: true,
    token: TOKEN,
    consultado_en: "2026-12-13T12:00:00.000Z",
    actualizado_en: "2026-12-13T12:00:00.000Z",
  });
  await repo.guardarEstado({
    usuario_id: "usuario-1",
    conexion_whatsapp_id: "conexion-1",
    phone_id: "111",
    quality_rating: "YELLOW",
    consulta_ok: true,
    token: TOKEN,
    consultado_en: "2026-12-13T13:00:00.000Z",
    actualizado_en: "2026-12-13T13:00:00.000Z",
  });

  assert.equal(posts.length, 1);
  assert.equal(patches.length, 1);
  assert.equal(JSON.stringify(posts[0]).includes(TOKEN), false);
  assert.equal(JSON.stringify(patches[0].body).includes(TOKEN), false);
  assert.equal(COLUMNAS_ESTADO.includes("token"), false);
  assert.equal(patches[0].url.includes("usuario_id=eq.usuario-1"), true);
  assert.equal(patches[0].url.includes("conexion_whatsapp_id=eq.conexion-1"), true);
});

test("el worker nace desactivado y no consulta Meta", async () => {
  assert.equal(workerHabilitado({}), false);
  assert.equal(workerHabilitado({ PROTECCION_WHATSAPP_ENABLED: "false" }), false);
  assert.equal(workerHabilitado({ PROTECCION_WHATSAPP_ENABLED: "true" }), true);

  let consultas = 0;
  const apagado = await startProteccionWhatsappWorker({
    env: {},
    consultar: async () => {
      consultas += 1;
      return { ok: true };
    },
    repo: {
      async listarConexionesMonitor() {
        consultas += 1;
        return [];
      },
    },
  });
  assert.equal(apagado.iniciado, false);
  assert.equal(apagado.motivo, "desactivado");
  assert.equal(consultas, 0);

  let ticks = 0;
  const activo = await startProteccionWhatsappWorker({
    env: { PROTECCION_WHATSAPP_ENABLED: "true" },
    intervaloMs: 600000,
    ejecutarCiclo: async () => {
      ticks += 1;
    },
  });
  assert.equal(activo.iniciado, true);
  assert.equal(ticks, 0);
  activo.detener();
});

test("un fallo de una línea no detiene el ciclo de las demás", async () => {
  const repo = repoMemoria();
  let n = 0;
  repo.listarConexionesMonitor = async () => [
    { id: "conexion-1", usuario_id: "usuario-1", phone_id: "111", token: "t1" },
    { id: "conexion-2", usuario_id: "usuario-1", phone_id: "222", token: "t2" },
  ];

  const resumen = await ejecutarCiclo({
    repo,
    consultar: async () => {
      n += 1;
      if (n === 1) throw new Error("meta caida");
      return { ok: true, quality_rating: "YELLOW", status: "CONNECTED" };
    },
  });

  assert.equal(resumen.lineas, 2);
  assert.equal(resumen.errores, 1);
  assert.equal(repo.estados.length, 1);
  assert.equal(repo.estados[0].conexion_whatsapp_id, "conexion-2");
  assert.equal(repo.estados[0].usuario_id, "usuario-1");
});

test("el módulo no borra historial ni depende de envío, webhook o workers actuales", () => {
  const archivos = [
    "services/proteccionWhatsapp/consultaCalidad.js",
    "services/proteccionWhatsapp/repositorio.js",
    "services/proteccionWhatsapp/sincronizar.js",
    "jobs/proteccionWhatsappWorker.js",
    "routes/proteccionWhatsappApi.js",
  ];
  const prohibido = [
    /whatsappService/,
    /conexionesWhatsappService/,
    /routes\/webhook/,
    /limpiezaMedia/,
    /seguimientoWorker/,
    /seguimientoV2/,
    /\.delete\s*\(/,
    /method:\s*["']delete["']/i,
    /on delete cascade/i,
  ];

  for (const archivo of archivos) {
    const fuente = leer(archivo);
    for (const regla of prohibido) {
      assert.equal(regla.test(fuente), false, `${archivo} coincide con ${regla}`);
    }
  }

  const panel = leer("frontend/src/Panel.jsx");
  const whatsapp = panel.indexOf('id="wa-status-title"');
  const cierre = panel.indexOf("</section>");
  const tarjeta = panel.indexOf("<ProteccionWhatsappCard />");
  assert.ok(whatsapp !== -1 && whatsapp < cierre && cierre < tarjeta);
  assert.equal(panel.includes("fetchAjustes"), true);
  assert.equal(panel.includes("leerEstadoWhatsapp"), true);

  const server = leer("server.js");
  assert.equal(server.includes('require("./routes/proteccionWhatsappApi")'), true);
  assert.equal(server.includes("startProteccionWhatsappWorker"), true);
  assert.equal(server.includes("startSeguimientoWorker"), true);
  assert.equal(server.includes("startSeguimientoV2Worker"), true);
  assert.equal(server.includes('require("./routes/webhook")'), true);
});
