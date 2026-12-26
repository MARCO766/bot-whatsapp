/**
 * Agrupación de anuncios por configuración actual de flujo.
 * No consulta red, .env ni Supabase.
 * Ejecutar: node --test tests/ventasAnunciosAgrupacion.test.js
 */
const assert = require("assert");
const test = require("node:test");
const { agruparOrigenesPorFlujo } = require("../services/ventasAnuncios/agruparFlujos");
const { computeVentasPorAnuncios } = require("../services/ventasAnuncios/resumen");

function origen(overrides = {}) {
  return {
    origenId: "120253712983970116",
    leadsUnicos: 1,
    entradas: 2,
    ventas: 1,
    ...overrides,
  };
}

function flujo(overrides = {}) {
  return {
    id: "flujo-resina",
    nombre: "RESINA LIBROS - copia",
    meta_ads: {
      ad_ids: ["120253712983970116", "120253712969200116", "120253712983960116"],
    },
    ...overrides,
  };
}

test("un flujo con varios anuncios agrupa esos IDs juntos", () => {
  const grupos = agruparOrigenesPorFlujo({
    origenes: [
      origen({ origenId: "120253712983970116" }),
      origen({ origenId: "120253712969200116", ventas: 0 }),
      origen({ origenId: "120253712983960116", leadsUnicos: 3, entradas: 4, ventas: 2 }),
    ],
    flujos: [flujo()],
  });
  assert.equal(grupos.length, 1);
  assert.equal(grupos[0].nombre, "RESINA LIBROS - copia");
  assert.equal(grupos[0].anunciosConfigurados, 3);
  assert.equal(grupos[0].origenes.length, 3);
});

test("varios flujos con anuncios diferentes quedan en grupos separados", () => {
  const grupos = agruparOrigenesPorFlujo({
    origenes: [
      origen({ origenId: "120211111111111111" }),
      origen({ origenId: "120222222222222222" }),
    ],
    flujos: [
      flujo({ id: "flujo-a", nombre: "Flujo A", meta_ads: { ad_ids: ["120211111111111111"] } }),
      flujo({ id: "flujo-b", nombre: "Flujo B", meta_ads: { ad_ids: ["120222222222222222"] } }),
    ],
  });
  assert.deepEqual(
    grupos.map((grupo) => grupo.flujoId),
    ["flujo-a", "flujo-b"]
  );
  assert.equal(grupos[0].origenes[0].origenId, "120211111111111111");
  assert.equal(grupos[1].origenes[0].origenId, "120222222222222222");
});

test("un anuncio repetido en dos flujos aparece una sola vez", () => {
  const grupos = agruparOrigenesPorFlujo({
    origenes: [origen({ origenId: "120211111111111111", leadsUnicos: 4, entradas: 5, ventas: 2 })],
    flujos: [
      flujo({ id: "flujo-a", nombre: "Flujo A", meta_ads: { ad_ids: ["120211111111111111"] } }),
      flujo({ id: "flujo-b", nombre: "Flujo B", meta_ads: { ad_ids: ["120211111111111111"] } }),
    ],
  });
  const varios = grupos.find((grupo) => grupo.tipo === "varios_flujos");
  const enFlujos = grupos
    .filter((grupo) => grupo.tipo === "flujo")
    .flatMap((grupo) => grupo.origenes);
  assert.equal(varios.origenes.length, 1);
  assert.equal(varios.origenes[0].ventas, 2);
  assert.equal(enFlujos.length, 0);
  assert.equal(grupos.some((grupo) => grupo.tipo === "flujo"), false);
});

test("un anuncio sin flujo configurado va a Sin flujo asignado", () => {
  const grupos = agruparOrigenesPorFlujo({
    origenes: [origen({ origenId: "120299999999999999" })],
    flujos: [flujo()],
  });
  const sinFlujo = grupos.find((grupo) => grupo.tipo === "sin_flujo");
  assert.equal(sinFlujo.nombre, "Sin flujo asignado");
  assert.equal(sinFlujo.origenes[0].origenId, "120299999999999999");
  assert.equal(grupos.some((grupo) => grupo.flujoId === "flujo-resina"), false);
});

test("un flujo sin anuncios no captura orígenes ajenos", () => {
  const grupos = agruparOrigenesPorFlujo({
    origenes: [origen({ origenId: "120299999999999999" })],
    flujos: [
      flujo({ id: "flujo-vacio", nombre: "Vacío", meta_ads: { ad_ids: [] } }),
      flujo(),
    ],
  });
  assert.equal(grupos.some((grupo) => grupo.flujoId === "flujo-vacio"), false);
  assert.equal(grupos.find((grupo) => grupo.tipo === "sin_flujo").origenes.length, 1);
});

test("la agrupación no duplica leads, entradas ni ventas", () => {
  const origenes = [
    origen({ origenId: "120211111111111111", leadsUnicos: 2, entradas: 3, ventas: 1 }),
    origen({ origenId: "120222222222222222", leadsUnicos: 1, entradas: 1, ventas: 4 }),
    origen({ origenId: "120233333333333333", leadsUnicos: 5, entradas: 6, ventas: 0 }),
  ];
  const grupos = agruparOrigenesPorFlujo({
    origenes,
    flujos: [
      flujo({ id: "flujo-a", nombre: "A", meta_ads: { ad_ids: ["120211111111111111"] } }),
      flujo({
        id: "flujo-b",
        nombre: "B",
        meta_ads: { ad_ids: ["120222222222222222", "120233333333333333"] },
      }),
    ],
  });
  const filas = grupos.flatMap((grupo) => grupo.origenes);
  assert.equal(filas.length, 3);
  assert.equal(
    filas.reduce((suma, item) => suma + item.leadsUnicos, 0),
    8
  );
  assert.equal(
    filas.reduce((suma, item) => suma + item.entradas, 0),
    10
  );
  assert.equal(
    filas.reduce((suma, item) => suma + item.ventas, 0),
    5
  );
});

test("el filtro de flujo deja solo el grupo pedido", () => {
  const grupos = agruparOrigenesPorFlujo({
    origenes: [
      origen({ origenId: "120211111111111111" }),
      origen({ origenId: "120222222222222222" }),
    ],
    flujos: [
      flujo({ id: "flujo-a", nombre: "Flujo A", meta_ads: { ad_ids: ["120211111111111111"] } }),
      flujo({ id: "flujo-b", nombre: "Flujo B", meta_ads: { ad_ids: ["120222222222222222"] } }),
    ],
    flujoId: "flujo-a",
  });
  assert.equal(grupos.length, 1);
  assert.equal(grupos[0].flujoId, "flujo-a");
  assert.equal(grupos[0].origenes[0].origenId, "120211111111111111");
});

test("al filtrar un flujo, un anuncio compartido aparece con su indicación", () => {
  const grupos = agruparOrigenesPorFlujo({
    origenes: [
      origen({ origenId: "120211111111111111", leadsUnicos: 4, entradas: 5, ventas: 2 }),
      origen({ origenId: "120222222222222222", leadsUnicos: 1, entradas: 1, ventas: 1 }),
    ],
    flujos: [
      flujo({
        id: "flujo-a",
        nombre: "Flujo A",
        meta_ads: { ad_ids: ["120211111111111111", "120222222222222222"] },
      }),
      flujo({ id: "flujo-b", nombre: "Flujo B", meta_ads: { ad_ids: ["120211111111111111"] } }),
    ],
    flujoId: "flujo-a",
  });
  assert.equal(grupos.length, 1);
  assert.equal(grupos[0].flujoId, "flujo-a");
  assert.equal(grupos[0].origenes.length, 2);
  const compartido = grupos[0].origenes.find((item) => item.origenId === "120211111111111111");
  const exclusivo = grupos[0].origenes.find((item) => item.origenId === "120222222222222222");
  assert.equal(compartido.compartidoConOtrosFlujos, true);
  assert.equal(compartido.leadsUnicos, 4);
  assert.equal(compartido.entradas, 5);
  assert.equal(compartido.ventas, 2);
  assert.equal(exclusivo.compartidoConOtrosFlujos, undefined);
  assert.equal(exclusivo.ventas, 1);
});

test("un periodo sin orígenes no arma acordeones de flujos configurados", () => {
  const grupos = agruparOrigenesPorFlujo({
    origenes: [],
    flujos: [
      flujo({ id: "flujo-a", nombre: "Flujo A", meta_ads: { ad_ids: ["120211111111111111"] } }),
      flujo({ id: "flujo-b", nombre: "Flujo B", meta_ads: { ad_ids: ["120222222222222222"] } }),
    ],
  });
  assert.deepEqual(grupos, []);
});

test("agrupar no cambia los KPIs del resumen original", () => {
  const resumen = computeVentasPorAnuncios({
    leads: [
      {
        id: "1",
        cliente_numero: "59170000001",
        conexion_whatsapp_id: "linea-a",
        ctwa_ad_id: "120211111111111111",
        source_type: "ad",
      },
    ],
    ventas: [
      {
        id: "v1",
        valor: 40,
        moneda: "BOB",
        conversion_creado_en: "2026-11-02T13:00:00.000Z",
        conexion_whatsapp_id: "linea-a",
        ctwa_ad_id: "120211111111111111",
        source_type: "ad",
        estado: "atribuida",
        flujo_id: "flujo-a",
      },
    ],
  });
  const grupos = agruparOrigenesPorFlujo({
    origenes: resumen.origenes,
    flujos: [flujo({ id: "flujo-a", nombre: "A", meta_ads: { ad_ids: ["120211111111111111"] } })],
  });
  assert.equal(resumen.leadsUnicos, 1);
  assert.equal(resumen.ventas, 1);
  assert.deepEqual(resumen.ingresosPorMoneda, [{ moneda: "BOB", monto: 40, ventas: 1 }]);
  assert.equal(grupos[0].origenes[0].ventas, resumen.origenes[0].ventas);
});
