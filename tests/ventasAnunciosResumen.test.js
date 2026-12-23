/**
 * Cálculo puro de Ventas por anuncios.
 * No consulta red, .env ni Supabase.
 * Ejecutar: node --test tests/ventasAnunciosResumen.test.js
 */
const assert = require("assert");
const test = require("node:test");
const {
  ATRIBUCION_PENDIENTE,
  canonicalMoneda,
  computeVentasPorAnuncios,
  normalizarTelefono,
} = require("../services/ventasAnuncios/resumen");

const LINE_A = "linea-a";
const LINE_B = "linea-b";

function lead(overrides = {}) {
  return {
    id: overrides.id || "lead-1",
    cliente_numero: "59170000001",
    conexion_whatsapp_id: LINE_A,
    ctwa_ad_id: "origen-1",
    created_at: "2026-11-02T12:00:00.000Z",
    ...overrides,
  };
}

function venta(overrides = {}) {
  return {
    id: overrides.id || "venta-1",
    valor: 100,
    moneda: "BOB",
    creado_en: "2026-11-02T13:00:00.000Z",
    conexion_whatsapp_id: LINE_A,
    ...overrides,
  };
}

test("el teléfono se normaliza a solo dígitos", () => {
  assert.equal(normalizarTelefono("+591 700-00001"), "59170000001");
});

test("varios mensajes del mismo origen cuentan una vez", () => {
  const resumen = computeVentasPorAnuncios({
    leads: [
      lead({ id: "1" }),
      lead({ id: "2", cliente_numero: "+591 70000001" }),
      lead({ id: "3" }),
    ],
    ventas: [],
  });
  assert.equal(resumen.leadsUnicos, 1);
  assert.equal(resumen.origenes[0].leadsUnicos, 1);
  assert.equal(resumen.origenes[0].entradas, 3);
});

test("la misma persona en dos orígenes cuenta una vez en cada uno y una en el total", () => {
  const resumen = computeVentasPorAnuncios({
    leads: [
      lead({ id: "1", ctwa_ad_id: "origen-1" }),
      lead({ id: "2", ctwa_ad_id: "origen-2" }),
    ],
    ventas: [],
  });
  assert.equal(resumen.leadsUnicos, 1);
  assert.equal(resumen.origenes.length, 2);
  assert.deepEqual(
    resumen.origenes.map((item) => item.leadsUnicos),
    [1, 1]
  );
});

test("el mismo teléfono en dos líneas cuenta como personas separadas", () => {
  const resumen = computeVentasPorAnuncios({
    leads: [
      lead({ id: "1", conexion_whatsapp_id: LINE_A }),
      lead({ id: "2", conexion_whatsapp_id: LINE_B }),
    ],
    ventas: [],
  });
  assert.equal(resumen.leadsUnicos, 2);
  assert.equal(resumen.origenes[0].leadsUnicos, 2);
});

test("los registros sin conexión quedan aparte y no se mezclan", () => {
  const resumen = computeVentasPorAnuncios({
    leads: [
      lead({ id: "1" }),
      lead({ id: "2", conexion_whatsapp_id: null, ctwa_ad_id: "origen-sin-linea" }),
    ],
    ventas: [
      venta({ id: "v1", valor: 50, moneda: "USD" }),
      venta({ id: "v2", valor: 80, moneda: "BOB", conexion_whatsapp_id: null }),
    ],
  });
  assert.equal(resumen.leadsUnicos, 1);
  assert.equal(resumen.ventas, 1);
  assert.deepEqual(resumen.ingresosPorMoneda, [{ moneda: "USD", monto: 50, ventas: 1 }]);
  assert.equal(resumen.origenes.some((item) => item.origenId === "origen-sin-linea"), false);
  assert.equal(resumen.sinLinea.leadsUnicos, 1);
  assert.equal(resumen.sinLinea.entradas, 1);
  assert.equal(resumen.sinLinea.ventas, 1);
  assert.deepEqual(resumen.sinLinea.ingresosPorMoneda, [{ moneda: "BOB", monto: 80, ventas: 1 }]);
});

test("una sola línea excluye los registros sin conexión", () => {
  const resumen = computeVentasPorAnuncios({
    conexionWhatsappId: LINE_A,
    leads: [
      lead({ id: "1" }),
      lead({ id: "2", conexion_whatsapp_id: null }),
      lead({ id: "3", conexion_whatsapp_id: LINE_B }),
    ],
    ventas: [
      venta({ id: "v1" }),
      venta({ id: "v2", conexion_whatsapp_id: null }),
    ],
  });
  assert.equal(resumen.leadsUnicos, 1);
  assert.equal(resumen.ventas, 1);
  assert.equal(resumen.sinLinea, null);
});

test("las monedas no se suman entre sí y BS queda como BOB", () => {
  assert.equal(canonicalMoneda("bs"), "BOB");
  const resumen = computeVentasPorAnuncios({
    leads: [],
    ventas: [
      venta({ id: "v1", valor: 10, moneda: "BS" }),
      venta({ id: "v2", valor: 5, moneda: "BOB" }),
      venta({ id: "v3", valor: 7, moneda: "USD" }),
    ],
  });
  assert.equal(resumen.ventas, 3);
  assert.deepEqual(resumen.ingresosPorMoneda, [
    { moneda: "BOB", monto: 15, ventas: 2 },
    { moneda: "USD", monto: 7, ventas: 1 },
  ]);
});

test("ningún origen recibe ventas y la atribución queda pendiente", () => {
  const resumen = computeVentasPorAnuncios({
    leads: [lead({ ctwa_ad_id: "120363post" })],
    ventas: [venta()],
  });
  assert.equal(resumen.origenes[0].origenId, "120363post");
  assert.equal(resumen.origenes[0].ventas, null);
  assert.equal(resumen.origenes[0].atribucion, ATRIBUCION_PENDIENTE);
  assert.equal(Object.hasOwn(resumen.origenes[0], "ingresos"), false);
  assert.equal(Object.hasOwn(resumen.origenes[0], "tasa"), false);
});

test("el resultado no incluye teléfonos", () => {
  const resumen = computeVentasPorAnuncios({
    leads: [lead({ cliente_numero: "59179998888" })],
    ventas: [venta()],
  });
  const texto = JSON.stringify(resumen);
  assert.equal(texto.includes("59179998888"), false);
  assert.equal(texto.includes("cliente_numero"), false);
});

test("un teléfono sin dígitos no suma lead único y sí suma entrada", () => {
  const resumen = computeVentasPorAnuncios({
    leads: [lead({ cliente_numero: "sin-numero" })],
    ventas: [],
  });
  assert.equal(resumen.leadsUnicos, 0);
  assert.equal(resumen.origenes[0].entradas, 1);
  assert.equal(resumen.origenes[0].leadsUnicos, 0);
});
