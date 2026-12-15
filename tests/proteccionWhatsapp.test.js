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
  obtenerVistaProteccion,
  consultarLineaManual,
} = require("../services/proteccionWhatsapp/sincronizar");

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
  assert.equal(vacia.detalle, "Pulsa «Consultar estado» para obtener información actualizada.");
  assert.equal(String(vacia.detalle).includes("Cuando el monitor consulte Meta"), false);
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
      return { data: [body] };
    },
  };
  const repo = crearRepositorio({
    http,
    supabaseUrl: "https://example.supabase.co",
    supabaseKey: "service-key",
  });

  const primeraEscritura = await repo.guardarEstado({
    usuario_id: "usuario-1",
    conexion_whatsapp_id: "conexion-1",
    phone_id: "111",
    quality_rating: "GREEN",
    consulta_ok: true,
    token: TOKEN,
    consultado_en: "2026-12-13T12:00:00.000Z",
    actualizado_en: "2026-12-13T12:00:00.000Z",
  });
  const segundaEscritura = await repo.guardarEstado({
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
  assert.equal(
    patches[0].url.includes(
      `actualizado_en=eq.${encodeURIComponent("2026-12-13T12:00:00.000Z")}`
    ),
    true
  );
  assert.equal(primeraEscritura.aplicado, true);
  assert.equal(segundaEscritura.aplicado, true);
});

test("el módulo no borra historial ni depende de envío, webhook o workers actuales", () => {
  const archivos = [
    "services/proteccionWhatsapp/consultaCalidad.js",
    "services/proteccionWhatsapp/repositorio.js",
    "services/proteccionWhatsapp/sincronizar.js",
    "routes/proteccionWhatsappApi.js",
    "frontend/src/panel/ProteccionWhatsappCard.jsx",
    "frontend/src/panel/proteccionWhatsappApi.js",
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
  assert.equal(server.includes("startProteccionWhatsappWorker"), false);
  assert.equal(server.includes("proteccionWhatsappWorker"), false);
  assert.equal(server.includes("PROTECCION_WHATSAPP_ENABLED"), false);
  assert.equal(server.includes("startSeguimientoWorker"), true);
  assert.equal(server.includes("startSeguimientoV2Worker"), true);
  assert.equal(server.includes('require("./routes/webhook")'), true);
  assert.equal(fs.existsSync(path.join(ROOT, "jobs/proteccionWhatsappWorker.js")), false);
  assert.equal(fs.existsSync(path.join(ROOT, "services/proteccionWhatsapp/candado.js")), false);

  const ruta = leer("routes/proteccionWhatsappApi.js");
  assert.equal(ruta.includes("req.session?.usuario?.id"), true);
  assert.equal(ruta.includes("req.query"), false);
  assert.equal(ruta.includes("req.body?.usuario_id"), false);
  assert.equal(ruta.includes("req.body.usuario_id"), false);
  assert.equal(ruta.includes("conexionWhatsappId"), true);
  assert.equal(ruta.includes("setInterval"), false);
  assert.equal(leer("services/proteccionWhatsapp/sincronizar.js").includes("setInterval"), false);
  assert.equal(leer("frontend/src/panel/ProteccionWhatsappCard.jsx").includes("setInterval"), false);
});

const SUPABASE_PRUEBA = {
  supabaseUrl: "https://example.supabase.co",
  supabaseKey: "service-key",
};


test("la lectura del panel filtra por usuario y no pide el token", async () => {
  const urls = [];
  const http = {
    async get(url) {
      urls.push(url);
      return { data: [] };
    },
  };
  const repo = crearRepositorio({ http, ...SUPABASE_PRUEBA });
  await repo.listarConexionesUsuario("usuario-1");
  await repo.listarEstados("usuario-1");
  await repo.listarAlertas("usuario-1");

  assert.equal(urls.length, 3);
  assert.ok(urls.every((url) => url.includes("usuario_id=eq.usuario-1")));
  assert.ok(urls.every((url) => !url.includes("usuario-2")));
  const conexiones = urls.find((url) => url.includes("conexiones_whatsapp"));
  assert.equal(conexiones.includes("token"), false);

  const vista = await obtenerVistaProteccion("usuario-1", {
    repo: {
      async listarConexionesUsuario(usuarioId) {
        assert.equal(usuarioId, "usuario-1");
        return [
          { id: "conexion-1", usuario_id: "usuario-1", nombre: "Ventas", numero: "591111" },
          { id: "conexion-2", usuario_id: "usuario-2", nombre: "Ajena", numero: "591222" },
        ];
      },
      async listarEstados(usuarioId) {
        assert.equal(usuarioId, "usuario-1");
        return [
          {
            usuario_id: "usuario-1",
            conexion_whatsapp_id: "conexion-1",
            display_phone_number: "+591 111",
            quality_rating: "GREEN",
            consulta_ok: true,
            consultado_en: "2026-12-13T12:00:00.000Z",
          },
          {
            usuario_id: "usuario-2",
            conexion_whatsapp_id: "conexion-2",
            quality_rating: "RED",
            consulta_ok: true,
            consultado_en: "2026-12-13T12:00:00.000Z",
          },
        ];
      },
      async listarAlertas(usuarioId) {
        assert.equal(usuarioId, "usuario-1");
        return [
          {
            id: "alerta-1",
            usuario_id: "usuario-1",
            conexion_whatsapp_id: "conexion-1",
            campo: "quality_rating",
            valor_anterior: "GREEN",
            valor_nuevo: "YELLOW",
            creado_en: "2026-12-13T12:05:00.000Z",
          },
          {
            id: "alerta-ajena",
            usuario_id: "usuario-2",
            conexion_whatsapp_id: "conexion-2",
            campo: "quality_rating",
            valor_anterior: "GREEN",
            valor_nuevo: "RED",
          },
        ];
      },
    },
  });

  assert.equal(vista.lineas.length, 1);
  assert.equal(vista.lineas[0].conexionWhatsappId, "conexion-1");
  assert.equal(vista.alertas.length, 1);
  assert.equal(vista.alertas[0].numero, "+591 111");
  assert.equal(vista.alertas[0].nombre, "Ventas");
  assert.equal(JSON.stringify(vista).includes("591222"), false);
  assert.equal(JSON.stringify(vista).includes("EAA"), false);
});


test("dos lecturas del mismo cambio generan una alerta y un cambio posterior sí se registra", async () => {
  let fila = {
    usuario_id: "usuario-1",
    conexion_whatsapp_id: "conexion-1",
    phone_id: "111",
    quality_rating: "GREEN",
    status: "CONNECTED",
    messaging_limit_tier: "TIER_250",
    throughput_level: "STANDARD",
    display_phone_number: "+591 70000000",
    consulta_ok: true,
    actualizado_en: "2026-12-13T12:00:00.000Z",
    consultado_en: "2026-12-13T12:00:00.000Z",
  };
  const alertas = [];
  const http = {
    async get(url) {
      if (String(url).includes("proteccion_whatsapp_estado")) {
        return { data: fila ? [{ ...fila }] : [] };
      }
      return { data: [] };
    },
    async patch(url, body) {
      const marca = "actualizado_en=eq.";
      const i = String(url).indexOf(marca);
      const version = i < 0 ? "" : decodeURIComponent(String(url).slice(i + marca.length).split("&")[0]);
      if (!fila || fila.actualizado_en !== version) return { data: [] };
      fila = { ...fila, ...body };
      return { data: [{ ...fila }] };
    },
    async post(url, body) {
      if (String(url).includes("proteccion_whatsapp_alertas")) {
        alertas.push(body);
        return { data: [] };
      }
      const err = new Error("duplicado");
      err.response = { status: 409, data: { code: "23505" } };
      throw err;
    },
  };
  const repo = crearRepositorio({ http, ...SUPABASE_PRUEBA });
  const conexion = {
    id: "conexion-1",
    usuario_id: "usuario-1",
    phone_id: "111",
    token: TOKEN,
    nombre: "Ventas",
    numero: "59170000000",
  };
  const roja = {
    ok: true,
    quality_rating: "RED",
    status: "CONNECTED",
    messaging_limit_tier: "TIER_250",
    throughput_level: "STANDARD",
    display_phone_number: "+591 70000000",
  };
  const resultados = await Promise.all([
    sincronizarConexion(conexion, { repo, consultar: async () => roja, ahora: "2026-12-13T13:00:00.000Z" }),
    sincronizarConexion(conexion, { repo, consultar: async () => roja, ahora: "2026-12-13T13:00:00.000Z" }),
  ]);
  assert.equal(resultados.filter((resultado) => resultado.aplicado === false).length, 1);
  assert.equal(alertas.length, 1);
  assert.equal(alertas[0].usuario_id, "usuario-1");
  assert.equal(alertas[0].conexion_whatsapp_id, "conexion-1");
  assert.equal(alertas[0].campo, "quality_rating");
  assert.equal(alertas[0].valor_anterior, "GREEN");
  assert.equal(alertas[0].valor_nuevo, "RED");

  const vuelta = await sincronizarConexion(conexion, {
    repo,
    ahora: "2026-12-13T14:00:00.000Z",
    consultar: async () => ({ ...roja, quality_rating: "GREEN" }),
  });
  assert.equal(vuelta.alertas.length, 1);
  assert.equal(alertas.length, 2);
  assert.equal(alertas[1].valor_anterior, "RED");
  assert.equal(alertas[1].valor_nuevo, "GREEN");
  assert.equal(JSON.stringify(alertas).includes(TOKEN), false);
});

test("un token sin permiso conserva la calidad anterior y no alerta", async () => {
  const repo = repoMemoria();
  repo.estados.push({
    usuario_id: "usuario-1",
    conexion_whatsapp_id: "conexion-1",
    phone_id: "111",
    quality_rating: "GREEN",
    status: "CONNECTED",
    consulta_ok: true,
    actualizado_en: "2026-12-13T12:00:00.000Z",
  });
  const resultado = await sincronizarConexion(
    {
      id: "conexion-1",
      usuario_id: "usuario-1",
      phone_id: "111",
      token: TOKEN,
      nombre: "Ventas",
      numero: "59170000000",
    },
    {
      repo,
      consultar: async () => ({
        ok: false,
        error_codigo: "sin_permiso",
        error_detalle: "permission",
      }),
    }
  );
  assert.equal(resultado.alertas.length, 0);
  assert.equal(repo.estados.length, 1);
  assert.equal(repo.estados[0].quality_rating, "GREEN");
  assert.equal(repo.estados[0].consulta_ok, false);
  assert.equal(repo.estados[0].error_codigo, "sin_permiso");
  assert.equal(JSON.stringify(repo.estados).includes(TOKEN), false);

  const vista = armarVistaPublica(
    "usuario-1",
    [{ id: "conexion-1", usuario_id: "usuario-1", nombre: "Ventas", numero: "59170000000" }],
    repo.estados,
    []
  );
  assert.equal(vista.lineas[0].errorCodigo, "sin_permiso");
  assert.equal(vista.lineas[0].qualityLabel, "GREEN");
});

test("la tarjeta explica el permiso y el número de cada alerta", () => {
  const tarjeta = leer("frontend/src/panel/ProteccionWhatsappCard.jsx");
  assert.equal(
    tarjeta.includes(
      "No se pudo leer la calidad de este número. El token necesita el permiso whatsapp_business_management."
    ),
    true
  );
  assert.equal(tarjeta.includes("numeroDeAlerta"), true);
  assert.equal(tarjeta.includes("mensajePermiso(linea.errorCodigo)"), true);
  assert.equal(tarjeta.includes("Consultar estado"), true);
  assert.equal(tarjeta.includes("Cuando el monitor consulte Meta"), false);
  assert.equal(
    tarjeta.includes("Pulsa «Consultar estado» para obtener información actualizada."),
    true
  );
  assert.equal(
    leer("services/proteccionWhatsapp/sincronizar.js").includes("Cuando el monitor consulte Meta"),
    false
  );
  assert.equal(tarjeta.includes("Consultando con Meta..."), true);
  assert.equal(tarjeta.includes("consultandoRef"), true);
  assert.equal(tarjeta.includes("setInterval"), false);
});

function repoDeLinea(conexion, estadoInicial) {
  const repo = repoMemoria();
  if (estadoInicial) repo.estados.push(estadoInicial);
  repo.obtenerConexionPropia = async (usuarioId, conexionId) => {
    if (!conexion) return null;
    if (String(conexion.usuario_id) !== String(usuarioId)) return null;
    if (String(conexion.id) !== String(conexionId)) return null;
    return conexion;
  };
  return repo;
}

const CONEXION_PROPIA = {
  id: "conexion-1",
  usuario_id: "usuario-1",
  nombre: "Ventas",
  numero: "59170000000",
  phone_id: "111",
  token: TOKEN,
};

function lecturaMeta(calidad, status = "CONNECTED") {
  return {
    ok: true,
    quality_rating: calidad,
    status,
    messaging_limit_tier: "TIER_250",
    throughput_level: "STANDARD",
    display_phone_number: "+591 70000000",
  };
}

function estadoVerde(conexionId = "conexion-1") {
  return {
    usuario_id: "usuario-1",
    conexion_whatsapp_id: conexionId,
    phone_id: conexionId === "conexion-2" ? "222" : "111",
    display_phone_number: conexionId === "conexion-2" ? "+591 70000001" : "+591 70000000",
    quality_rating: "GREEN",
    status: "CONNECTED",
    messaging_limit_tier: "TIER_250",
    throughput_level: "STANDARD",
    consulta_ok: true,
    error_codigo: null,
    error_detalle: null,
    consultado_en: "2026-12-13T12:00:00.000Z",
    actualizado_en: "2026-12-13T12:00:00.000Z",
  };
}

function leerEq(url, campo) {
  const textoUrl = String(url);
  const marca = `${campo}=eq.`;
  const i = textoUrl.indexOf(marca);
  if (i < 0) return "";
  return decodeURIComponent(textoUrl.slice(i + marca.length).split("&")[0]);
}

function crearClienteEstados(inicial = [], conexiones = null) {
  const filas = inicial.map((fila) => ({ ...fila }));
  const alertas = [];
  const operaciones = [];
  const lista = conexiones || [CONEXION_PROPIA];
  let cadena = Promise.resolve();

  function enSerie(fn) {
    const resultado = cadena.then(() => fn());
    cadena = resultado.then(
      () => undefined,
      () => undefined
    );
    return resultado;
  }

  function indice(usuarioId, conexionId) {
    return filas.findIndex(
      (fila) => fila.usuario_id === usuarioId && fila.conexion_whatsapp_id === conexionId
    );
  }

  const http = {
    async get(url) {
      return enSerie(() => {
        operaciones.push({ tipo: "get", url: String(url) });
        if (String(url).includes("conexiones_whatsapp")) {
          const usuarioId = leerEq(url, "usuario_id");
          const id = leerEq(url, "id");
          const conexion = lista.find(
            (item) => String(item.usuario_id) === usuarioId && String(item.id) === id
          );
          return { data: conexion ? [{ ...conexion }] : [] };
        }
        const usuarioId = leerEq(url, "usuario_id");
        const conexionId = leerEq(url, "conexion_whatsapp_id");
        if (conexionId) {
          const i = indice(usuarioId, conexionId);
          return { data: i < 0 ? [] : [{ ...filas[i] }] };
        }
        return {
          data: filas.filter((fila) => fila.usuario_id === usuarioId).map((fila) => ({ ...fila })),
        };
      });
    },
    async patch(url, body) {
      return enSerie(() => {
        operaciones.push({ tipo: "patch", url: String(url), body: { ...body } });
        const usuarioId = leerEq(url, "usuario_id");
        const conexionId = leerEq(url, "conexion_whatsapp_id");
        const version = leerEq(url, "actualizado_en");
        const i = indice(usuarioId, conexionId);
        if (i < 0 || filas[i].actualizado_en !== version) return { data: [] };
        filas[i] = { ...filas[i], ...body };
        return { data: [{ ...filas[i] }] };
      });
    },
    async post(url, body) {
      return enSerie(() => {
        operaciones.push({ tipo: "post", url: String(url), body: { ...body } });
        if (String(url).includes("proteccion_whatsapp_alertas")) {
          alertas.push(body);
          return { data: [] };
        }
        if (indice(body.usuario_id, body.conexion_whatsapp_id) >= 0) {
          const err = new Error("duplicado");
          err.response = { status: 409, data: { code: "23505" } };
          throw err;
        }
        filas.push({ ...body });
        return { data: [{ ...filas[filas.length - 1] }] };
      });
    },
  };

  return {
    filas,
    alertas,
    operaciones,
    repo: crearRepositorio({ http, ...SUPABASE_PRUEBA }),
  };
}

test("un usuario consulta su propio número y la respuesta no lleva el token", async () => {
  const repo = repoDeLinea(CONEXION_PROPIA);
  let consultas = 0;
  const resultado = await consultarLineaManual("usuario-1", "conexion-1", {
    repo,
    consultar: async ({ phoneId, token }) => {
      consultas += 1;
      assert.equal(phoneId, "111");
      assert.equal(token, TOKEN);
      return lecturaMeta("GREEN");
    },
  });

  assert.equal(consultas, 1);
  assert.equal(resultado.linea.conexionWhatsappId, "conexion-1");
  assert.equal(resultado.linea.qualityLabel, "GREEN");
  assert.equal(resultado.linea.numero, "+591 70000000");
  assert.equal(resultado.alertas.length, 0);
  assert.equal(JSON.stringify(resultado).includes(TOKEN), false);
  assert.equal(Object.prototype.hasOwnProperty.call(resultado, "token"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(resultado.linea, "token"), false);
});

test("un usuario no puede consultar el número de otro", async () => {
  const repo = repoDeLinea(CONEXION_PROPIA);
  let consultas = 0;
  await assert.rejects(
    () =>
      consultarLineaManual("usuario-2", "conexion-1", {
        repo,
        consultar: async () => {
          consultas += 1;
          return lecturaMeta("RED");
        },
      }),
    (error) => error.status === 404
  );
  assert.equal(consultas, 0);
  assert.equal(repo.estados.length, 0);
});

test("la vista del panel no consulta Meta", async () => {
  let consultas = 0;
  const vista = await obtenerVistaProteccion("usuario-1", {
    repo: {
      async listarConexionesUsuario() {
        return [CONEXION_PROPIA];
      },
      async listarEstados() {
        return [];
      },
      async listarAlertas() {
        return [];
      },
      async obtenerConexionPropia() {
        consultas += 1;
        return CONEXION_PROPIA;
      },
    },
    consultar: async () => {
      consultas += 1;
      return lecturaMeta("GREEN");
    },
  });
  assert.equal(consultas, 0);
  assert.equal(vista.lineas.length, 1);
  assert.equal(JSON.stringify(vista).includes(TOKEN), false);
});

test("la conexión propia se busca con el usuario y el id, no con un usuario del cliente", async () => {
  let url = "";
  const http = {
    async get(direccion) {
      url = direccion;
      return { data: [] };
    },
  };
  const repo = crearRepositorio({ http, ...SUPABASE_PRUEBA });
  const fila = await repo.obtenerConexionPropia("usuario-1", "conexion-1");
  assert.equal(fila, null);
  assert.equal(url.includes("usuario_id=eq.usuario-1"), true);
  assert.equal(url.includes("id=eq.conexion-1"), true);
  assert.equal(url.includes("usuario-2"), false);
});

test("dos clics concurrentes consultan Meta una vez y generan una sola alerta", async () => {
  const { repo, alertas, filas, operaciones } = crearClienteEstados([estadoVerde()]);
  let consultas = 0;
  let soltar;
  const espera = new Promise((resolve) => {
    soltar = resolve;
  });
  const consultar = async () => {
    consultas += 1;
    if (consultas > 1) soltar();
    await espera;
    return lecturaMeta("RED");
  };
  const deps = { repo, consultar, ahora: "2026-12-13T13:00:00.000Z" };
  const primera = consultarLineaManual("usuario-1", "conexion-1", deps);
  const segunda = consultarLineaManual("usuario-1", "conexion-1", deps);
  const rapida = await Promise.race([primera, segunda]);

  assert.equal(rapida.consultaEnCurso, true);
  assert.equal(rapida.linea.qualityLabel, "GREEN");
  assert.equal(rapida.linea.errorCodigo, null);
  assert.equal(rapida.alertas.length, 0);
  assert.equal(rapida.mensaje, "Ya hay una consulta en curso para este número.");
  assert.equal(consultas, 1);
  assert.equal(alertas.length, 0);

  const tercera = await consultarLineaManual("usuario-1", "conexion-1", {
    repo,
    consultar,
    ahora: "2026-12-13T13:00:05.000Z",
  });
  assert.equal(tercera.consultaEnCurso, true);
  assert.equal(tercera.linea.qualityLabel, "GREEN");
  assert.equal(tercera.alertas.length, 0);
  assert.equal(consultas, 1);

  soltar();
  const resultados = await Promise.all([primera, segunda]);
  const ganador = resultados.find((resultado) => resultado.consultaEnCurso !== true);
  assert.ok(ganador);
  assert.equal(ganador.linea.qualityLabel, "RED");
  assert.equal(ganador.alertas.length, 1);
  assert.equal(alertas.length, 1);
  assert.equal(alertas[0].usuario_id, "usuario-1");
  assert.equal(alertas[0].conexion_whatsapp_id, "conexion-1");
  assert.equal(alertas[0].campo, "quality_rating");
  assert.equal(alertas[0].valor_anterior, "GREEN");
  assert.equal(alertas[0].valor_nuevo, "RED");
  assert.equal(consultas, 1);
  assert.equal(filas[0].quality_rating, "RED");
  assert.equal(filas[0].error_codigo, null);
  assert.equal(JSON.stringify(resultados).includes(TOKEN), false);
  assert.equal(JSON.stringify(tercera).includes(TOKEN), false);

  const reclamos = operaciones.filter((op) => op.body?.error_codigo === "consulta_en_curso");
  assert.ok(reclamos.length >= 1);
  assert.ok(
    reclamos.every(
      (op) =>
        op.url.includes("usuario_id=eq.usuario-1") &&
        op.url.includes("conexion_whatsapp_id=eq.conexion-1") &&
        !Object.prototype.hasOwnProperty.call(op.body, "quality_rating")
    )
  );
});

test("una consulta manual con error conserva la calidad y un cambio real posterior sí alerta", async () => {
  const repo = repoDeLinea(CONEXION_PROPIA, {
    usuario_id: "usuario-1",
    conexion_whatsapp_id: "conexion-1",
    phone_id: "111",
    quality_rating: "GREEN",
    status: "CONNECTED",
    messaging_limit_tier: "TIER_250",
    throughput_level: "STANDARD",
    consulta_ok: true,
    actualizado_en: "2026-12-13T12:00:00.000Z",
  });
  const fallo = await consultarLineaManual("usuario-1", "conexion-1", {
    repo,
    consultar: async () => ({
      ok: false,
      error_codigo: "sin_permiso",
      error_detalle: "permission",
    }),
  });
  assert.equal(fallo.alertas.length, 0);
  assert.equal(fallo.linea.qualityLabel, "GREEN");
  assert.equal(fallo.linea.errorCodigo, "sin_permiso");
  assert.equal(fallo.mensaje.includes("whatsapp_business_management"), true);
  assert.equal(repo.estados[0].quality_rating, "GREEN");

  const igual = await consultarLineaManual("usuario-1", "conexion-1", {
    repo,
    consultar: async () => lecturaMeta("GREEN"),
  });
  assert.equal(igual.alertas.length, 0);
  assert.equal(repo.alertas.length, 0);

  const cambio = await consultarLineaManual("usuario-1", "conexion-1", {
    repo,
    consultar: async () => lecturaMeta("YELLOW"),
  });
  assert.equal(cambio.alertas.length, 1);
  assert.equal(cambio.alertas[0].valorAnterior, "GREEN");
  assert.equal(cambio.alertas[0].valorNuevo, "YELLOW");
  assert.equal(JSON.stringify(cambio).includes(TOKEN), false);
});

test("si Meta falla se conserva la calidad, no queda el reclamo y se puede intentar de nuevo", async () => {
  const { repo, alertas, filas } = crearClienteEstados([estadoVerde()]);
  let consultas = 0;
  const fallo = await consultarLineaManual("usuario-1", "conexion-1", {
    repo,
    ahora: "2026-12-13T13:00:00.000Z",
    consultar: async () => {
      consultas += 1;
      return { ok: false, error_codigo: "meta_no_disponible", error_detalle: "timeout" };
    },
  });

  assert.equal(consultas, 1);
  assert.equal(fallo.consultaEnCurso, undefined);
  assert.equal(fallo.alertas.length, 0);
  assert.equal(alertas.length, 0);
  assert.equal(fallo.linea.qualityLabel, "GREEN");
  assert.equal(fallo.linea.errorCodigo, "meta_no_disponible");
  assert.equal(fallo.mensaje, "Meta no respondió. Se conservó la última información válida.");
  assert.equal(filas.length, 1);
  assert.equal(filas[0].quality_rating, "GREEN");
  assert.equal(filas[0].status, "CONNECTED");
  assert.equal(filas[0].consulta_ok, false);
  assert.equal(filas[0].error_codigo, "meta_no_disponible");
  assert.equal(JSON.stringify(filas).includes(TOKEN), false);

  const recuperada = await consultarLineaManual("usuario-1", "conexion-1", {
    repo,
    ahora: "2026-12-13T13:05:00.000Z",
    consultar: async () => {
      consultas += 1;
      return lecturaMeta("GREEN");
    },
  });
  assert.equal(consultas, 2);
  assert.equal(recuperada.consultaEnCurso, undefined);
  assert.equal(recuperada.linea.qualityLabel, "GREEN");
  assert.equal(recuperada.linea.errorCodigo, null);
  assert.equal(alertas.length, 0);
  assert.equal(filas[0].consulta_ok, true);
  assert.equal(filas[0].error_codigo, null);

  const cambio = await consultarLineaManual("usuario-1", "conexion-1", {
    repo,
    ahora: "2026-12-13T13:10:00.000Z",
    consultar: async () => {
      consultas += 1;
      return lecturaMeta("RED", "FLAGGED");
    },
  });
  assert.equal(consultas, 3);
  assert.equal(cambio.alertas.length, 2);
  assert.deepEqual(
    cambio.alertas.map((alerta) => alerta.campo).sort(),
    ["quality_rating", "status"]
  );
  assert.equal(alertas.length, 2);
  assert.ok(alertas.every((alerta) => alerta.usuario_id === "usuario-1"));
  assert.ok(alertas.every((alerta) => alerta.conexion_whatsapp_id === "conexion-1"));
  assert.equal(filas[0].quality_rating, "RED");
  assert.equal(JSON.stringify(cambio).includes(TOKEN), false);
});

test("una conexión sin estado previo solo consulta Meta una vez y no alerta por el reclamo", async () => {
  const { repo, alertas, filas, operaciones } = crearClienteEstados([]);
  let consultas = 0;
  let soltar;
  const espera = new Promise((resolve) => {
    soltar = resolve;
  });
  const consultar = async () => {
    consultas += 1;
    if (consultas > 1) soltar();
    await espera;
    return lecturaMeta("GREEN");
  };
  const deps = { repo, consultar, ahora: "2026-12-13T13:00:00.000Z" };
  const primera = consultarLineaManual("usuario-1", "conexion-1", deps);
  const segunda = consultarLineaManual("usuario-1", "conexion-1", deps);
  const rapida = await Promise.race([primera, segunda]);

  assert.equal(rapida.consultaEnCurso, true);
  assert.equal(rapida.linea.qualityLabel, "Desconocida");
  assert.equal(rapida.alertas.length, 0);
  assert.equal(rapida.mensaje, "Ya hay una consulta en curso para este número.");
  assert.equal(consultas, 1);
  assert.equal(alertas.length, 0);
  assert.equal(filas.length, 1);
  assert.equal(filas[0].quality_rating, undefined);
  assert.equal(filas[0].usuario_id, "usuario-1");
  assert.equal(filas[0].conexion_whatsapp_id, "conexion-1");

  soltar();
  const resultados = await Promise.all([primera, segunda]);
  const ganador = resultados.find((resultado) => resultado.consultaEnCurso !== true);
  assert.ok(ganador);
  assert.equal(ganador.linea.qualityLabel, "GREEN");
  assert.equal(ganador.alertas.length, 0);
  assert.equal(alertas.length, 0);
  assert.equal(consultas, 1);
  assert.equal(filas.length, 1);
  assert.equal(filas[0].quality_rating, "GREEN");
  assert.equal(filas[0].consulta_ok, true);
  assert.equal(filas[0].error_codigo, null);
  assert.equal(JSON.stringify(resultados).includes(TOKEN), false);

  const altas = operaciones.filter(
    (op) => op.tipo === "post" && String(op.url).includes("proteccion_whatsapp_estado")
  );
  assert.equal(altas.length, 2);
  assert.ok(
    altas.every(
      (op) =>
        op.body.usuario_id === "usuario-1" &&
        op.body.conexion_whatsapp_id === "conexion-1" &&
        !Object.prototype.hasOwnProperty.call(op.body, "quality_rating") &&
        !Object.prototype.hasOwnProperty.call(op.body, "token")
    )
  );
});

test("dos números se consultan a la vez y el reclamo de uno no bloquea al otro", async () => {
  const conexionDos = {
    id: "conexion-2",
    usuario_id: "usuario-1",
    nombre: "Soporte",
    numero: "59170000001",
    phone_id: "222",
    token: TOKEN,
  };
  const { repo, alertas, filas } = crearClienteEstados(
    [estadoVerde("conexion-1"), estadoVerde("conexion-2")],
    [CONEXION_PROPIA, conexionDos]
  );
  const llamadas = [];
  let soltarPrimera;
  let avisoPrimera;
  const esperaPrimera = new Promise((resolve) => {
    soltarPrimera = resolve;
  });
  const entroPrimera = new Promise((resolve) => {
    avisoPrimera = resolve;
  });
  const consultar = async ({ phoneId }) => {
    llamadas.push(phoneId);
    if (phoneId === "111") {
      avisoPrimera();
      await esperaPrimera;
      return lecturaMeta("RED", "FLAGGED");
    }
    return lecturaMeta("YELLOW");
  };

  const primera = consultarLineaManual("usuario-1", "conexion-1", {
    repo,
    consultar,
    ahora: "2026-12-13T13:00:00.000Z",
  });
  await entroPrimera;

  const segunda = await consultarLineaManual("usuario-1", "conexion-2", {
    repo,
    consultar,
    ahora: "2026-12-13T13:00:00.000Z",
  });
  assert.equal(segunda.consultaEnCurso, undefined);
  assert.equal(segunda.linea.qualityLabel, "YELLOW");
  assert.equal(segunda.linea.conexionWhatsappId, "conexion-2");
  assert.equal(segunda.alertas.length, 1);
  assert.equal(segunda.alertas[0].campo, "quality_rating");
  assert.equal(segunda.alertas[0].valorAnterior, "GREEN");
  assert.equal(segunda.alertas[0].valorNuevo, "YELLOW");
  assert.equal(llamadas.filter((phoneId) => phoneId === "222").length, 1);
  assert.equal(llamadas.filter((phoneId) => phoneId === "111").length, 1);
  assert.deepEqual(
    alertas.map((alerta) => alerta.conexion_whatsapp_id),
    ["conexion-2"]
  );
  const durante = () => ({
    uno: filas.find((fila) => fila.conexion_whatsapp_id === "conexion-1"),
    dos: filas.find((fila) => fila.conexion_whatsapp_id === "conexion-2"),
  });
  assert.equal(durante().dos.quality_rating, "YELLOW");
  assert.equal(durante().uno.quality_rating, "GREEN");
  assert.equal(durante().uno.error_codigo, "consulta_en_curso");

  soltarPrimera();
  const resultadoUno = await primera;
  assert.equal(resultadoUno.consultaEnCurso, undefined);
  assert.equal(resultadoUno.linea.qualityLabel, "RED");
  assert.equal(resultadoUno.alertas.length, 2);
  assert.equal(alertas.length, 3);
  assert.equal(
    alertas.filter((alerta) => alerta.conexion_whatsapp_id === "conexion-1").length,
    2
  );
  assert.equal(
    alertas.filter((alerta) => alerta.conexion_whatsapp_id === "conexion-2").length,
    1
  );
  assert.ok(alertas.every((alerta) => alerta.usuario_id === "usuario-1"));
  assert.equal(durante().uno.quality_rating, "RED");
  assert.equal(durante().uno.error_codigo, null);
  assert.equal(durante().dos.quality_rating, "YELLOW");
  assert.equal(JSON.stringify([resultadoUno, segunda]).includes(TOKEN), false);
});
