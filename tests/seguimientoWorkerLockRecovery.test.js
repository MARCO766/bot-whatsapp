/**
 * Recuperación de workers V1/V2 ante fallo temporal del lock.
 * Mocks locales — sin Meta, sin Supabase real, sin escrituras.
 * Ejecutar: node tests/seguimientoWorkerLockRecovery.test.js
 */
const assert = require("assert");
const path = require("path");
const Module = require("module");

let passed = 0;
function ok(name) {
  passed += 1;
  console.log("✅", name);
}

function clearRequireCache(substr) {
  for (const key of Object.keys(require.cache)) {
    if (key.includes(substr)) delete require.cache[key];
  }
}

function withMockedRequires(mocksByResolvedPath, fn) {
  const originalLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (parent && parent.filename) {
      try {
        const resolved = Module._resolveFilename(request, parent, isMain);
        if (mocksByResolvedPath[resolved]) {
          return mocksByResolvedPath[resolved];
        }
      } catch (_) {
        /* ignore resolve errors for builtins */
      }
    }
    return originalLoad.apply(this, arguments);
  };
  try {
    return fn();
  } finally {
    Module._load = originalLoad;
  }
}

function resolveFrom(fromFile, request) {
  return require.resolve(request, { paths: [path.dirname(fromFile)] });
}

/* ─── Clasificación pura exportada por jobs ─── */

function testClasificacionMotivos() {
  clearRequireCache(`${path.sep}jobs${path.sep}seguimientoWorker.js`);
  clearRequireCache(`${path.sep}jobs${path.sep}seguimientoV2Worker.js`);

  const v1 = require("../jobs/seguimientoWorker");
  const v2 = require("../jobs/seguimientoV2Worker");

  assert.strictEqual(v1.esMotivoLockPermanente("sin_supabase"), true);
  assert.strictEqual(v1.esMotivoLockPermanente("lock_tabla_ausente"), false);
  assert.strictEqual(v1.esMotivoLockPermanente("schema_cache"), false);
  assert.strictEqual(v1.esMotivoLockPermanente("lock_verificacion_fallida"), false);
  assert.strictEqual(v1.esMotivoLockPermanente("lock_vigente"), false);

  assert.strictEqual(v2.esMotivoLockPermanente("sin_supabase"), true);
  assert.strictEqual(v2.esMotivoLockPermanente("lock_tabla_ausente"), false);
  assert.strictEqual(v2.esMotivoLockPermanente("schema_cache"), false);
  assert.strictEqual(v2.esMotivoLockPermanente("lock_verificacion_fallida"), false);
  assert.strictEqual(v2.esMotivoLockPermanente("lock_vigente"), false);

  assert.deepStrictEqual(v1.MOTIVOS_LOCK_PERMANENTE, ["sin_supabase"]);
  assert.deepStrictEqual(v2.MOTIVOS_LOCK_PERMANENTE, ["sin_supabase"]);

  ok("V1/V2: solo sin_supabase apaga; tabla ausente y caché reintentan");
}

/* ─── Contrato procesar* sin lock ─── */

async function testV1ClasificacionLock() {
  const executePath = path.resolve(__dirname, "../services/seguimiento/executeSeguimiento.js");
  const lockPath = resolveFrom(executePath, "./seguimientoWorkerLock");
  const repoPath = resolveFrom(executePath, "./seguimientoRepository");

  const casos = [
    {
      motivo: "lock_verificacion_fallida",
      expectLock: "skipped",
      label: "V1: lock_verificacion_fallida → skipped (no no_lock_db)",
    },
    {
      motivo: "schema_cache",
      expectLock: "skipped",
      label: "V1: schema_cache → skipped y no lista pendientes",
    },
    {
      motivo: "lock_vigente",
      expectLock: "skipped",
      label: "V1: lock_vigente → skipped",
    },
    {
      motivo: "lock_tabla_ausente",
      expectLock: "no_lock_db",
      label: "V1: lock_tabla_ausente → no_lock_db",
    },
    {
      motivo: "sin_supabase",
      expectLock: "no_lock_db",
      label: "V1: sin_supabase → no_lock_db",
    },
  ];

  for (const caso of casos) {
    clearRequireCache(`${path.sep}services${path.sep}seguimiento${path.sep}`);
    let listarLlamado = false;

    const resultado = await withMockedRequires(
      {
        [lockPath]: {
          adquirirLockWorkerSeguimiento: async () => ({
            acquired: false,
            motivo: caso.motivo,
          }),
          liberarLockWorkerSeguimiento: async () => {
            throw new Error("no debe liberar sin acquire");
          },
          verificarTablaLockDisponible: async () => ({ ok: true }),
          LOCK_TTL_MS: 28000,
        },
        [repoPath]: {
          obtenerPendientesVencidos: async () => {
            listarLlamado = true;
            return [{ id: "no-debe-verse" }];
          },
        },
      },
      async () => {
        const { procesarSeguimientosVencidos } = require("../services/seguimiento/executeSeguimiento");
        return procesarSeguimientosVencidos(null, { fromWorker: true });
      }
    );

    assert.strictEqual(resultado.lock, caso.expectLock);
    assert.strictEqual(resultado.procesados, 0);
    assert.strictEqual(resultado.enviados, 0);
    assert.strictEqual(listarLlamado, false, "sin lock no debe listar pendientes");
    if (caso.expectLock === "no_lock_db" || caso.expectLock === "skipped") {
      assert.strictEqual(resultado.motivo, caso.motivo);
    }
    ok(caso.label);
  }
}

async function testV1LockAdquiridoProcesa() {
  const executePath = path.resolve(__dirname, "../services/seguimiento/executeSeguimiento.js");
  const lockPath = resolveFrom(executePath, "./seguimientoWorkerLock");
  const repoPath = resolveFrom(executePath, "./seguimientoRepository");

  clearRequireCache(`${path.sep}services${path.sep}seguimiento${path.sep}`);
  let liberarLlamado = false;
  let listarLlamado = false;

  const resultado = await withMockedRequires(
    {
      [lockPath]: {
        adquirirLockWorkerSeguimiento: async () => ({
          acquired: true,
          workerId: "test-worker-1",
        }),
        liberarLockWorkerSeguimiento: async (id) => {
          assert.strictEqual(id, "test-worker-1");
          liberarLlamado = true;
        },
        verificarTablaLockDisponible: async () => ({ ok: true }),
        LOCK_TTL_MS: 28000,
      },
      [repoPath]: {
        obtenerPendientesVencidos: async () => {
          listarLlamado = true;
          return [];
        },
      },
    },
    async () => {
      const { procesarSeguimientosVencidos } = require("../services/seguimiento/executeSeguimiento");
      return procesarSeguimientosVencidos(null, { fromWorker: true });
    }
  );

  assert.strictEqual(resultado.lock, "acquired");
  assert.strictEqual(listarLlamado, true);
  assert.strictEqual(liberarLlamado, true);
  ok("V1: lock adquirido → lista pendientes y libera lock");
}

async function testV2ClasificacionLock() {
  const workerPath = path.resolve(__dirname, "../services/seguimientoV2/seguimientoV2Worker.js");
  const lockPath = resolveFrom(workerPath, "./seguimientoV2WorkerLock");
  const repoPath = resolveFrom(workerPath, "./seguimientoV2Repository");

  const casos = [
    {
      motivo: "lock_verificacion_fallida",
      expectLock: "skipped",
      label: "V2: lock_verificacion_fallida → skipped (no no_lock_db)",
    },
    {
      motivo: "schema_cache",
      expectLock: "skipped",
      label: "V2: schema_cache → skipped y no lista pendientes",
    },
    {
      motivo: "lock_vigente",
      expectLock: "skipped",
      label: "V2: lock_vigente → skipped",
    },
    {
      motivo: "lock_tabla_ausente",
      expectLock: "no_lock_db",
      label: "V2: lock_tabla_ausente → no_lock_db",
    },
    {
      motivo: "sin_supabase",
      expectLock: "no_lock_db",
      label: "V2: sin_supabase → no_lock_db",
    },
  ];

  for (const caso of casos) {
    clearRequireCache(`${path.sep}services${path.sep}seguimientoV2${path.sep}`);
    let listarLlamado = false;

    const resultado = await withMockedRequires(
      {
        [lockPath]: {
          adquirirLockWorkerSeguimientoV2: async () => ({
            acquired: false,
            motivo: caso.motivo,
          }),
          liberarLockWorkerSeguimientoV2: async () => {
            throw new Error("no debe liberar sin acquire");
          },
          verificarTablaLockDisponible: async () => ({ ok: true }),
          LOCK_TTL_MS: 28000,
        },
        [repoPath]: {
          obtenerPendientesVencidos: async () => {
            listarLlamado = true;
            return [{ id: "no-debe-verse" }];
          },
        },
      },
      async () => {
        const { procesarSeguimientosV2Vencidos } = require("../services/seguimientoV2/seguimientoV2Worker");
        return procesarSeguimientosV2Vencidos({ fromWorker: true });
      }
    );

    assert.strictEqual(resultado.lock, caso.expectLock);
    assert.strictEqual(resultado.procesados, 0);
    assert.strictEqual(listarLlamado, false);
    assert.strictEqual(resultado.motivo, caso.motivo);
    ok(caso.label);
  }
}

async function testV2LockAdquiridoProcesa() {
  const workerPath = path.resolve(__dirname, "../services/seguimientoV2/seguimientoV2Worker.js");
  const lockPath = resolveFrom(workerPath, "./seguimientoV2WorkerLock");
  const repoPath = resolveFrom(workerPath, "./seguimientoV2Repository");

  clearRequireCache(`${path.sep}services${path.sep}seguimientoV2${path.sep}`);
  let liberarLlamado = false;
  let listarLlamado = false;

  const resultado = await withMockedRequires(
    {
      [lockPath]: {
        adquirirLockWorkerSeguimientoV2: async () => ({
          acquired: true,
          workerId: "segv2-test",
        }),
        liberarLockWorkerSeguimientoV2: async (id) => {
          assert.strictEqual(id, "segv2-test");
          liberarLlamado = true;
        },
        verificarTablaLockDisponible: async () => ({ ok: true }),
        LOCK_TTL_MS: 28000,
      },
      [repoPath]: {
        obtenerPendientesVencidos: async () => {
          listarLlamado = true;
          return [];
        },
      },
    },
    async () => {
      const { procesarSeguimientosV2Vencidos } = require("../services/seguimientoV2/seguimientoV2Worker");
      return procesarSeguimientosV2Vencidos({ fromWorker: true });
    }
  );

  assert.strictEqual(resultado.lock, "acquired");
  assert.strictEqual(listarLlamado, true);
  assert.strictEqual(liberarLlamado, true);
  ok("V2: lock adquirido → lista pendientes y libera lock");
}

/* ─── Job: intervalo no se apaga ante transient; sí ante permanente ─── */

async function testJobV1IntervaloAnteLocks() {
  const jobFile = path.resolve(__dirname, "../jobs/seguimientoWorker.js");
  const executePath = resolveFrom(jobFile, "../services/seguimiento/executeSeguimiento");
  const lockModPath = resolveFrom(jobFile, "../services/seguimiento/seguimientoWorkerLock");

  async function runScenario({ tickResults, expectIntervalAlive, label, avanzarMs = 0 }) {
    clearRequireCache(`${path.sep}jobs${path.sep}seguimientoWorker.js`);
    clearRequireCache(`${path.sep}services${path.sep}seguimiento${path.sep}`);
    delete global.__macbotSeguimientoWorkerIniciado;
    delete global.__macbotSeguimientoWorkerInstanceId;

    const realSetInterval = global.setInterval;
    const realClearInterval = global.clearInterval;
    const realNow = Date.now;
    let reloj = realNow();
    let tickFn = null;
    let intervalCleared = false;
    let acquireAttempts = 0;

    global.setInterval = (fn) => {
      tickFn = fn;
      return { __fakeInterval: true };
    };
    global.clearInterval = (id) => {
      if (id && id.__fakeInterval) intervalCleared = true;
    };
    Date.now = () => reloj;

    let tickIndex = 0;
    try {
      await withMockedRequires(
        {
          [lockModPath]: {
            verificarTablaLockDisponible: async () => ({ ok: true }),
            adquirirLockWorkerSeguimiento: async () => ({ acquired: false }),
            liberarLockWorkerSeguimiento: async () => {},
            LOCK_TTL_MS: 28000,
          },
          [executePath]: {
            procesarSeguimientosVencidos: async () => {
              acquireAttempts += 1;
              const r = tickResults[Math.min(tickIndex, tickResults.length - 1)];
              tickIndex += 1;
              return r;
            },
          },
        },
        async () => {
          const { startSeguimientoWorker } = require("../jobs/seguimientoWorker");
          await startSeguimientoWorker({ get: () => null });
          assert.ok(tickFn, "debe registrar setInterval");
          await tickFn();
          reloj += avanzarMs;
          await tickFn();
        }
      );
    } finally {
      global.setInterval = realSetInterval;
      global.clearInterval = realClearInterval;
      Date.now = realNow;
      delete global.__macbotSeguimientoWorkerIniciado;
      delete global.__macbotSeguimientoWorkerInstanceId;
    }

    assert.strictEqual(acquireAttempts, 2, "segundo tick debe reintentar");
    assert.strictEqual(intervalCleared, !expectIntervalAlive, label);
    ok(label);
  }

  await runScenario({
    tickResults: [
      { procesados: 0, enviados: 0, lock: "skipped", motivo: "lock_verificacion_fallida" },
      { procesados: 0, enviados: 0, lock: "acquired" },
    ],
    expectIntervalAlive: true,
    avanzarMs: 61000,
    label: "V1 job: transient skipped no hace clearInterval; 2º tick reintenta",
  });

  await runScenario({
    tickResults: [
      { procesados: 0, enviados: 0, lock: "skipped", motivo: "lock_vigente" },
      { procesados: 0, enviados: 0, lock: "skipped", motivo: "lock_vigente" },
    ],
    expectIntervalAlive: true,
    label: "V1 job: lock_vigente omite ciclo sin apagar",
  });

  await runScenario({
    tickResults: [
      { procesados: 0, enviados: 0, lock: "no_lock_db", motivo: "lock_tabla_ausente" },
      { procesados: 0, enviados: 0, lock: "no_lock_db", motivo: "lock_tabla_ausente" },
    ],
    expectIntervalAlive: true,
    avanzarMs: 61000,
    label: "V1 job: 42P01 no hace clearInterval y reintenta tras el backoff",
  });

  // Defensa en profundidad: si aún llegara no_lock_db con motivo temporal, no apagar.
  await runScenario({
    tickResults: [
      {
        procesados: 0,
        enviados: 0,
        lock: "no_lock_db",
        motivo: "lock_verificacion_fallida",
      },
      { procesados: 0, enviados: 0, lock: "acquired" },
    ],
    expectIntervalAlive: true,
    avanzarMs: 61000,
    label: "V1 job: no_lock_db+lock_verificacion_fallida NO apaga (defensa)",
  });

  await runScenario({
    tickResults: [
      { procesados: 0, enviados: 0, lock: "skipped", motivo: "schema_cache" },
      { procesados: 0, enviados: 0, lock: "acquired" },
    ],
    expectIntervalAlive: true,
    avanzarMs: 61000,
    label: "V1 job: PGRST205 en un tick no hace clearInterval y el siguiente reintenta",
  });
}

async function testJobV2IntervaloAnteLocks() {
  const jobFile = path.resolve(__dirname, "../jobs/seguimientoV2Worker.js");
  const servicePath = resolveFrom(jobFile, "../services/seguimientoV2/seguimientoV2Worker");
  const lockModPath = resolveFrom(jobFile, "../services/seguimientoV2/seguimientoV2WorkerLock");

  async function runScenario({ tickResults, expectIntervalAlive, label, avanzarMs = 0 }) {
    clearRequireCache(`${path.sep}jobs${path.sep}seguimientoV2Worker.js`);
    clearRequireCache(`${path.sep}services${path.sep}seguimientoV2${path.sep}`);
    delete global.__macbotSeguimientoV2WorkerIniciado;
    delete global.__macbotSeguimientoV2WorkerInstanceId;

    const realSetInterval = global.setInterval;
    const realClearInterval = global.clearInterval;
    const realNow = Date.now;
    let reloj = realNow();
    let tickFn = null;
    let intervalCleared = false;
    let acquireAttempts = 0;

    global.setInterval = (fn) => {
      tickFn = fn;
      return { __fakeInterval: true };
    };
    global.clearInterval = (id) => {
      if (id && id.__fakeInterval) intervalCleared = true;
    };
    Date.now = () => reloj;

    let tickIndex = 0;
    try {
      await withMockedRequires(
        {
          [lockModPath]: {
            verificarTablaLockDisponible: async () => ({ ok: true }),
            adquirirLockWorkerSeguimientoV2: async () => ({ acquired: false }),
            liberarLockWorkerSeguimientoV2: async () => {},
            LOCK_TTL_MS: 28000,
          },
          [servicePath]: {
            procesarSeguimientosV2Vencidos: async () => {
              acquireAttempts += 1;
              const r = tickResults[Math.min(tickIndex, tickResults.length - 1)];
              tickIndex += 1;
              return r;
            },
          },
        },
        async () => {
          const { startSeguimientoV2Worker } = require("../jobs/seguimientoV2Worker");
          await startSeguimientoV2Worker({ get: () => null });
          assert.ok(tickFn, "debe registrar setInterval");
          await tickFn();
          reloj += avanzarMs;
          await tickFn();
        }
      );
    } finally {
      global.setInterval = realSetInterval;
      global.clearInterval = realClearInterval;
      Date.now = realNow;
      delete global.__macbotSeguimientoV2WorkerIniciado;
      delete global.__macbotSeguimientoV2WorkerInstanceId;
    }

    assert.strictEqual(acquireAttempts, 2, "segundo tick debe reintentar");
    assert.strictEqual(intervalCleared, !expectIntervalAlive, label);
    ok(label);
  }

  await runScenario({
    tickResults: [
      { procesados: 0, enviados: 0, lock: "skipped", motivo: "lock_verificacion_fallida" },
      { procesados: 0, enviados: 0, lock: "acquired" },
    ],
    expectIntervalAlive: true,
    avanzarMs: 61000,
    label: "V2 job: transient skipped no hace clearInterval; 2º tick reintenta",
  });

  await runScenario({
    tickResults: [
      { procesados: 0, enviados: 0, lock: "no_lock_db", motivo: "sin_supabase" },
      { procesados: 0, enviados: 0, lock: "no_lock_db", motivo: "sin_supabase" },
    ],
    expectIntervalAlive: false,
    label: "V2 job: sin_supabase hace clearInterval",
  });

  await runScenario({
    tickResults: [
      { procesados: 0, enviados: 0, lock: "skipped", motivo: "schema_cache" },
      { procesados: 0, enviados: 0, lock: "acquired" },
    ],
    expectIntervalAlive: true,
    avanzarMs: 61000,
    label: "V2 job: PGRST205 en un tick no hace clearInterval y el siguiente reintenta",
  });

  await runScenario({
    tickResults: [
      { procesados: 0, enviados: 0, lock: "no_lock_db", motivo: "lock_tabla_ausente" },
      { procesados: 0, enviados: 0, lock: "acquired" },
    ],
    expectIntervalAlive: true,
    avanzarMs: 61000,
    label: "V2 job: 42P01 no hace clearInterval y reintenta tras el backoff",
  });
}

async function testProcesandoSeLiberaTrasTransient() {
  const jobFile = path.resolve(__dirname, "../jobs/seguimientoWorker.js");
  const executePath = resolveFrom(jobFile, "../services/seguimiento/executeSeguimiento");
  const lockModPath = resolveFrom(jobFile, "../services/seguimiento/seguimientoWorkerLock");

  clearRequireCache(`${path.sep}jobs${path.sep}seguimientoWorker.js`);
  delete global.__macbotSeguimientoWorkerIniciado;

  const realSetInterval = global.setInterval;
  const realClearInterval = global.clearInterval;
  const realNow = Date.now;
  let reloj = realNow();
  let tickFn = null;
  let calls = 0;

  global.setInterval = (fn) => {
    tickFn = fn;
    return { __fakeInterval: true };
  };
  global.clearInterval = () => {};
  Date.now = () => reloj;

  try {
    await withMockedRequires(
      {
        [lockModPath]: {
          verificarTablaLockDisponible: async () => ({ ok: true }),
          LOCK_TTL_MS: 28000,
        },
        [executePath]: {
          procesarSeguimientosVencidos: async () => {
            calls += 1;
            return {
              procesados: 0,
              enviados: 0,
              lock: "skipped",
              motivo: "lock_verificacion_fallida",
            };
          },
        },
      },
      async () => {
        const { startSeguimientoWorker } = require("../jobs/seguimientoWorker");
        await startSeguimientoWorker({ get: () => null });
        await tickFn();
        reloj += 61000;
        await tickFn();
        reloj += 121000;
        await tickFn();
      }
    );
  } finally {
    global.setInterval = realSetInterval;
    global.clearInterval = realClearInterval;
    Date.now = realNow;
    delete global.__macbotSeguimientoWorkerIniciado;
  }

  assert.strictEqual(calls, 3, "procesando debe liberarse en finally tras cada tick");
  ok("V1 job: procesando se libera tras transient (3 ticks ejecutados)");
}

function errorHttp(status, data, code, message) {
  const error = new Error(message || (data && data.message) || "fallo");
  if (code) error.code = code;
  if (data || status) error.response = { status: status || 400, data: data || {} };
  return error;
}

function testClasificadorPuro() {
  clearRequireCache(`${path.sep}seguimientoWorkerLock.js`);
  clearRequireCache(`${path.sep}seguimientoV2WorkerLock.js`);
  const v1 = require("../services/seguimiento/seguimientoWorkerLock");
  const v2 = require("../services/seguimientoV2/seguimientoV2WorkerLock");

  const pgrst = errorHttp(404, {
    code: "PGRST205",
    message: "Could not find the table 'public.seguimiento_worker_lock' in the schema cache",
  });
  assert.strictEqual(v1.clasificarErrorLock(pgrst), "schema_cache");
  assert.strictEqual(v2.clasificarErrorLock(pgrst), "schema_cache");

  const soloNombre = new Error("seguimiento_worker_lock");
  soloNombre.response = { status: 500, data: { message: "seguimiento_worker_lock" } };
  assert.strictEqual(v1.clasificarErrorLock(soloNombre), "lock_verificacion_fallida");
  assert.notStrictEqual(v1.clasificarErrorLock(soloNombre), "lock_tabla_ausente");

  const soloNombreV2 = new Error("seguimiento_v2_worker_lock");
  soloNombreV2.response = { status: 500, data: { message: "seguimiento_v2_worker_lock" } };
  assert.strictEqual(v2.clasificarErrorLock(soloNombreV2), "lock_verificacion_fallida");
  assert.notStrictEqual(v2.clasificarErrorLock(soloNombreV2), "lock_tabla_ausente");

  const red = new Error("socket hang up");
  red.code = "ECONNRESET";
  assert.strictEqual(v1.clasificarErrorLock(red), "lock_verificacion_fallida");
  assert.strictEqual(v2.clasificarErrorLock(red), "lock_verificacion_fallida");

  const timeout = new Error("timeout of 8000ms exceeded");
  timeout.code = "ECONNABORTED";
  assert.strictEqual(v1.clasificarErrorLock(timeout), "lock_verificacion_fallida");
  assert.strictEqual(v2.clasificarErrorLock(timeout), "lock_verificacion_fallida");

  const ausente = errorHttp(404, {
    code: "42P01",
    message: 'relation "public.seguimiento_worker_lock" does not exist',
  });
  assert.strictEqual(v1.clasificarErrorLock(ausente), "lock_tabla_ausente");
  assert.strictEqual(v2.clasificarErrorLock(ausente), "lock_tabla_ausente");

  const columna = errorHttp(400, {
    code: "42703",
    message: 'column "foo" of relation "seguimiento_worker_lock" does not exist',
  });
  assert.strictEqual(v1.clasificarErrorLock(columna), "lock_verificacion_fallida");

  ok("Clasificador: 42P01 es ausencia; PGRST205, nombre, red y timeout no lo son");
}

function axiosSegunModo(modoRef, tabla) {
  return {
    async get() {
      const modo = modoRef.modo;
      if (modo === "pgrst205") {
        throw errorHttp(404, {
          code: "PGRST205",
          message: `Could not find the table 'public.${tabla}' in the schema cache`,
        });
      }
      if (modo === "42P01") {
        throw errorHttp(404, {
          code: "42P01",
          message: `relation "public.${tabla}" does not exist`,
        });
      }
      if (modo === "red") {
        const err = new Error("socket hang up");
        err.code = "ECONNRESET";
        throw err;
      }
      if (modo === "timeout") {
        const err = new Error("timeout of 8000ms exceeded");
        err.code = "ECONNABORTED";
        throw err;
      }
      if (modo === "nombre") {
        throw errorHttp(500, { message: tabla });
      }
      return { data: [{ id: "global" }] };
    },
    async patch() {
      return { data: [{ id: "global", locked_by: "test" }] };
    },
    async post() {
      return { data: [{ id: "global" }] };
    },
  };
}

async function testEjecucionNoListaSinLock(familia) {
  const esV2 = familia === "v2";
  const tabla = esV2 ? "seguimiento_v2_worker_lock" : "seguimiento_worker_lock";
  const executePath = path.resolve(
    __dirname,
    esV2
      ? "../services/seguimientoV2/seguimientoV2Worker.js"
      : "../services/seguimiento/executeSeguimiento.js"
  );
  const repoPath = resolveFrom(
    executePath,
    esV2 ? "./seguimientoV2Repository" : "./seguimientoRepository"
  );
  const axiosPath = require.resolve("axios");
  const modoRef = { modo: "pgrst205" };
  const prevUrl = process.env.SUPABASE_URL;
  const prevKey = process.env.SUPABASE_SECRET_KEY;
  process.env.SUPABASE_URL = "http://127.0.0.1:9";
  process.env.SUPABASE_SECRET_KEY = "test-key-fase1";

  clearRequireCache(`${path.sep}seguimientoWorkerLock.js`);
  clearRequireCache(`${path.sep}seguimientoV2WorkerLock.js`);
  clearRequireCache(`${path.sep}executeSeguimiento.js`);
  clearRequireCache(`${path.sep}seguimientoV2Worker.js`);
  clearRequireCache(`${path.sep}seguimientoRepository.js`);
  clearRequireCache(`${path.sep}seguimientoV2Repository.js`);

  let listados = 0;
  try {
    await withMockedRequires(
      {
        [axiosPath]: axiosSegunModo(modoRef, tabla),
        [repoPath]: {
          obtenerPendientesVencidos: async () => {
            listados += 1;
            return [];
          },
        },
      },
      async () => {
        const procesar = esV2
          ? require("../services/seguimientoV2/seguimientoV2Worker").procesarSeguimientosV2Vencidos
          : require("../services/seguimiento/executeSeguimiento").procesarSeguimientosVencidos;
        const verificar = esV2
          ? require("../services/seguimientoV2/seguimientoV2WorkerLock").verificarTablaLockDisponible
          : require("../services/seguimiento/seguimientoWorkerLock").verificarTablaLockDisponible;
        const correr = () =>
          esV2 ? procesar({ fromWorker: true }) : procesar(null, { fromWorker: true });

        modoRef.modo = "pgrst205";
        const arranque = await verificar();
        assert.strictEqual(arranque.motivo, "schema_cache");
        const tickCache = await correr();
        assert.strictEqual(tickCache.lock, "skipped");
        assert.strictEqual(tickCache.motivo, "schema_cache");
        assert.strictEqual(listados, 0);

        modoRef.modo = "nombre";
        const tickNombre = await correr();
        assert.strictEqual(tickNombre.lock, "skipped");
        assert.strictEqual(tickNombre.motivo, "lock_verificacion_fallida");
        assert.strictEqual(listados, 0);

        modoRef.modo = "red";
        const tickRed = await correr();
        assert.strictEqual(tickRed.motivo, "lock_verificacion_fallida");
        assert.strictEqual(listados, 0);

        modoRef.modo = "timeout";
        const tickTimeout = await correr();
        assert.strictEqual(tickTimeout.motivo, "lock_verificacion_fallida");
        assert.strictEqual(listados, 0);

        modoRef.modo = "42P01";
        const tickAusente = await correr();
        assert.strictEqual(tickAusente.lock, "no_lock_db");
        assert.strictEqual(tickAusente.motivo, "lock_tabla_ausente");
        assert.strictEqual(listados, 0);

        modoRef.modo = "ok";
        const tickSano = await correr();
        assert.strictEqual(tickSano.lock, "acquired");
        assert.strictEqual(listados, 1);
      }
    );
  } finally {
    if (prevUrl === undefined) delete process.env.SUPABASE_URL;
    else process.env.SUPABASE_URL = prevUrl;
    if (prevKey === undefined) delete process.env.SUPABASE_SECRET_KEY;
    else process.env.SUPABASE_SECRET_KEY = prevKey;
    clearRequireCache(`${path.sep}seguimientoWorkerLock.js`);
    clearRequireCache(`${path.sep}seguimientoV2WorkerLock.js`);
    clearRequireCache(`${path.sep}executeSeguimiento.js`);
    clearRequireCache(`${path.sep}seguimientoV2Worker.js`);
  }

  ok(`${familia}: PGRST205, nombre, red, timeout y 42P01 no listan; al volver Supabase sí lista`);
}

async function testArranquePgrst205MantieneIntervalo(familia) {
  const esV2 = familia === "v2";
  const jobFile = path.resolve(
    __dirname,
    esV2 ? "../jobs/seguimientoV2Worker.js" : "../jobs/seguimientoWorker.js"
  );
  const executePath = resolveFrom(
    jobFile,
    esV2
      ? "../services/seguimientoV2/seguimientoV2Worker"
      : "../services/seguimiento/executeSeguimiento"
  );
  const lockModPath = resolveFrom(
    jobFile,
    esV2
      ? "../services/seguimientoV2/seguimientoV2WorkerLock"
      : "../services/seguimiento/seguimientoWorkerLock"
  );
  const flag = esV2 ? "__macbotSeguimientoV2WorkerIniciado" : "__macbotSeguimientoWorkerIniciado";
  const cacheJob = esV2
    ? `${path.sep}jobs${path.sep}seguimientoV2Worker.js`
    : `${path.sep}jobs${path.sep}seguimientoWorker.js`;

  clearRequireCache(cacheJob);
  delete global[flag];

  const realSetInterval = global.setInterval;
  const realClearInterval = global.clearInterval;
  const realNow = Date.now;
  let reloj = realNow();
  let tickFn = null;
  let intervalCleared = false;
  let procesados = 0;

  global.setInterval = (fn) => {
    tickFn = fn;
    return { __fakeInterval: true };
  };
  global.clearInterval = (id) => {
    if (id && id.__fakeInterval) intervalCleared = true;
  };
  Date.now = () => reloj;

  try {
    await withMockedRequires(
      {
        [lockModPath]: {
          verificarTablaLockDisponible: async () => ({ ok: false, motivo: "schema_cache" }),
          LOCK_TTL_MS: 28000,
        },
        [executePath]: esV2
          ? {
              procesarSeguimientosV2Vencidos: async () => {
                procesados += 1;
                return { procesados: 0, enviados: 0, lock: "acquired" };
              },
            }
          : {
              procesarSeguimientosVencidos: async () => {
                procesados += 1;
                return { procesados: 0, enviados: 0, lock: "acquired" };
              },
            },
      },
      async () => {
        const job = require(jobFile);
        const start = esV2 ? job.startSeguimientoV2Worker : job.startSeguimientoWorker;
        await start({ get: () => null });
        assert.ok(tickFn, "el arranque con PGRST205 registra el intervalo");
        await tickFn();
        assert.strictEqual(procesados, 0, "el backoff de arranque no procesa");
        reloj += 61000;
        await tickFn();
        assert.strictEqual(procesados, 1, "tras el backoff el tick vuelve a correr");
      }
    );
  } finally {
    global.setInterval = realSetInterval;
    global.clearInterval = realClearInterval;
    Date.now = realNow;
    delete global[flag];
  }

  assert.strictEqual(intervalCleared, false);
  ok(`${familia}: PGRST205 en el arranque no apaga el intervalo y se recupera`);
}

async function testIndependenciaWorkers() {
  const jobV1 = path.resolve(__dirname, "../jobs/seguimientoWorker.js");
  const jobV2 = path.resolve(__dirname, "../jobs/seguimientoV2Worker.js");
  const execV1 = resolveFrom(jobV1, "../services/seguimiento/executeSeguimiento");
  const execV2 = resolveFrom(jobV2, "../services/seguimientoV2/seguimientoV2Worker");
  const lockV1 = resolveFrom(jobV1, "../services/seguimiento/seguimientoWorkerLock");
  const lockV2 = resolveFrom(jobV2, "../services/seguimientoV2/seguimientoV2WorkerLock");

  clearRequireCache(`${path.sep}jobs${path.sep}seguimientoWorker.js`);
  clearRequireCache(`${path.sep}jobs${path.sep}seguimientoV2Worker.js`);
  delete global.__macbotSeguimientoWorkerIniciado;
  delete global.__macbotSeguimientoV2WorkerIniciado;

  const realSetInterval = global.setInterval;
  const realClearInterval = global.clearInterval;
  const ids = [];
  global.setInterval = (fn) => {
    const id = { __fakeInterval: true, fn, cleared: false };
    ids.push(id);
    return id;
  };
  global.clearInterval = (id) => {
    if (id) id.cleared = true;
  };

  let v1Calls = 0;
  let v2Calls = 0;
  try {
    await withMockedRequires(
      {
        [lockV1]: {
          verificarTablaLockDisponible: async () => ({ ok: false, motivo: "schema_cache" }),
          LOCK_TTL_MS: 28000,
        },
        [lockV2]: {
          verificarTablaLockDisponible: async () => ({ ok: true }),
          LOCK_TTL_MS: 28000,
        },
        [execV1]: {
          procesarSeguimientosVencidos: async () => {
            v1Calls += 1;
            return { procesados: 0, enviados: 0, lock: "no_lock_db", motivo: "lock_tabla_ausente" };
          },
        },
        [execV2]: {
          procesarSeguimientosV2Vencidos: async () => {
            v2Calls += 1;
            return { procesados: 1, enviados: 1, lock: "acquired" };
          },
        },
      },
      async () => {
        const legacy = require("../jobs/seguimientoWorker");
        const moderno = require("../jobs/seguimientoV2Worker");
        await legacy.startSeguimientoWorker({ get: () => null });
        await moderno.startSeguimientoV2Worker({ get: () => null });
        assert.strictEqual(ids.length, 2);
        await ids[1].fn();
        assert.strictEqual(v2Calls, 1);
        assert.strictEqual(v1Calls, 0);
        assert.strictEqual(ids[0].cleared, false);
        assert.strictEqual(ids[1].cleared, false);
      }
    );
  } finally {
    global.setInterval = realSetInterval;
    global.clearInterval = realClearInterval;
    delete global.__macbotSeguimientoWorkerIniciado;
    delete global.__macbotSeguimientoV2WorkerIniciado;
  }

  ok("V1 con caché de esquema no apaga ni bloquea el intervalo de V2");
}

async function main() {
  console.log("=== seguimientoWorkerLockRecovery ===\n");
  testClasificacionMotivos();
  testClasificadorPuro();
  await testV1ClasificacionLock();
  await testV1LockAdquiridoProcesa();
  await testV2ClasificacionLock();
  await testV2LockAdquiridoProcesa();
  await testJobV1IntervaloAnteLocks();
  await testJobV2IntervaloAnteLocks();
  await testProcesandoSeLiberaTrasTransient();
  await testEjecucionNoListaSinLock("v1");
  await testEjecucionNoListaSinLock("v2");
  await testArranquePgrst205MantieneIntervalo("v1");
  await testArranquePgrst205MantieneIntervalo("v2");
  await testIndependenciaWorkers();
  console.log(`\n✅ ${passed} aserciones OK`);
}

main().catch((err) => {
  console.error("❌ FAIL", err);
  process.exit(1);
});
