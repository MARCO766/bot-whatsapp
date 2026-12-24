/**
 * Cálculo puro de Ventas por anuncios.
 * No consulta red, .env ni Supabase.
 * Ejecutar: node --test tests/ventasAnunciosResumen.test.js
 */
const assert = require("assert");
const test = require("node:test");
const {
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
    source_type: "ad",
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
    conversion_creado_en: "2026-11-02T13:00:00.000Z",
    conexion_whatsapp_id: LINE_A,
    ctwa_ad_id: "origen-1",
    source_type: "ad",
    estado: "atribuida",
    flujo_id: "flujo-a",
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

test("un origen de anuncio cuenta las ventas atribuidas a ese ctwa_ad_id", () => {
  const resumen = computeVentasPorAnuncios({
    leads: [lead({ ctwa_ad_id: "ad-origen-1" })],
    ventas: [venta({ ctwa_ad_id: "ad-origen-1" })],
  });
  assert.equal(resumen.origenes[0].origenId, "ad-origen-1");
  assert.equal(resumen.origenes[0].ventas, 1);
  assert.equal(resumen.ventas, 1);
  assert.equal(Object.hasOwn(resumen.origenes[0], "ingresos"), false);
  assert.equal(Object.hasOwn(resumen.origenes[0], "tasa"), false);
});

test("publicaciones, origen vacío y ventas no atribuidas no entran al panel", () => {
  const resumen = computeVentasPorAnuncios({
    leads: [
      lead({ id: "ad", ctwa_ad_id: "ad-origen-1" }),
      lead({ id: "post", source_type: "post", ctwa_ad_id: "120363post" }),
      lead({ id: "organico", source_type: null, ctwa_ad_id: "origen-organico" }),
      lead({ id: "sin-id", ctwa_ad_id: "" }),
    ],
    ventas: [
      venta({ id: "ok", ctwa_ad_id: "ad-origen-1" }),
      venta({ id: "manual", ctwa_ad_id: null, source_type: null, estado: null, valor: 99 }),
      venta({ id: "post-venta", source_type: "post", ctwa_ad_id: "120363post", valor: 50 }),
    ],
  });
  assert.equal(resumen.leadsUnicos, 1);
  assert.equal(resumen.entradas, 1);
  assert.equal(resumen.ventas, 1);
  assert.deepEqual(resumen.ingresosPorMoneda, [{ moneda: "BOB", monto: 100, ventas: 1 }]);
  assert.equal(resumen.origenes.length, 1);
  assert.equal(resumen.origenes[0].origenId, "ad-origen-1");
  assert.equal(resumen.origenes[0].ventas, 1);
});

test("el filtro de flujo deja solo las ventas atribuidas de ese flujo", () => {
  const ventas = [
    venta({ id: "a", flujo_id: "flujo-a", valor: 10 }),
    venta({ id: "b", flujo_id: "flujo-b", valor: 20 }),
  ];
  const soloA = computeVentasPorAnuncios({ leads: [lead()], ventas, flujoId: "flujo-a" });
  const soloB = computeVentasPorAnuncios({ leads: [lead()], ventas, flujoId: "flujo-b" });
  const todas = computeVentasPorAnuncios({ leads: [lead()], ventas });
  assert.equal(soloA.ventas, 1);
  assert.deepEqual(soloA.ingresosPorMoneda, [{ moneda: "BOB", monto: 10, ventas: 1 }]);
  assert.equal(soloB.ventas, 1);
  assert.deepEqual(soloB.ingresosPorMoneda, [{ moneda: "BOB", monto: 20, ventas: 1 }]);
  assert.equal(todas.ventas, 2);
  assert.equal(soloA.leadsUnicos, todas.leadsUnicos);
  assert.equal(soloB.leadsUnicos, todas.leadsUnicos);
  assert.equal(soloA.origenes[0].leadsUnicos, todas.origenes[0].leadsUnicos);
});

test("sin filtro de flujo una atribución con flujo_id nulo sí cuenta", () => {
  const resumen = computeVentasPorAnuncios({
    leads: [lead()],
    ventas: [venta({ id: "historica", flujo_id: null, valor: 15 })],
  });
  assert.equal(resumen.ventas, 1);
  assert.deepEqual(resumen.ingresosPorMoneda, [{ moneda: "BOB", monto: 15, ventas: 1 }]);
  assert.equal(resumen.origenes[0].ventas, 1);
});

test("con flujo seleccionado una atribución histórica sin flujo_id no entra", () => {
  const resumen = computeVentasPorAnuncios({
    leads: [lead()],
    ventas: [
      venta({ id: "flujo-a", flujo_id: "flujo-a", valor: 10 }),
      venta({ id: "historica", flujo_id: null, valor: 15 }),
    ],
    flujoId: "flujo-a",
  });
  assert.equal(resumen.ventas, 1);
  assert.deepEqual(resumen.ingresosPorMoneda, [{ moneda: "BOB", monto: 10, ventas: 1 }]);
  assert.equal(resumen.leadsUnicos, 1);
  assert.equal(resumen.origenes[0].ventas, 1);
});

test("una venta atribuida sin lead visible en el periodo sigue en la tabla y en los totales", () => {
  const resumen = computeVentasPorAnuncios({
    leads: [lead({ ctwa_ad_id: "ad-visible" })],
    ventas: [
      venta({ id: "con-lead", ctwa_ad_id: "ad-visible", valor: 10 }),
      venta({ id: "sin-lead", ctwa_ad_id: "ad-fuera-de-periodo", valor: 25, moneda: "USD" }),
    ],
  });
  const ventasTabla = resumen.origenes.reduce((suma, item) => suma + item.ventas, 0);
  const origenSinLead = resumen.origenes.find((item) => item.origenId === "ad-fuera-de-periodo");
  assert.equal(resumen.ventas, 2);
  assert.equal(ventasTabla, resumen.ventas);
  assert.equal(resumen.ventasFueraDeTabla, 0);
  assert.equal(origenSinLead.leadsUnicos, 0);
  assert.equal(origenSinLead.entradas, 0);
  assert.equal(origenSinLead.ventas, 1);
  assert.deepEqual(resumen.ingresosPorMoneda, [
    { moneda: "BOB", monto: 10, ventas: 1 },
    { moneda: "USD", monto: 25, ventas: 1 },
  ]);
});

test("source_type con espacios cuenta como anuncio y post no se confunde con ad", () => {
  const resumen = computeVentasPorAnuncios({
    leads: [
      lead({ id: "espacios", source_type: " ad ", ctwa_ad_id: "ad-espacios" }),
      lead({ id: "mayus", source_type: "Ad", ctwa_ad_id: "ad-mayus" }),
      lead({ id: "post", source_type: " post ", ctwa_ad_id: "120363post" }),
      lead({ id: "post-mayus", source_type: "POST", ctwa_ad_id: "120363post2" }),
    ],
    ventas: [
      venta({ id: "ok", source_type: " ad ", ctwa_ad_id: "ad-espacios", valor: 10 }),
      venta({ id: "mayus", source_type: "Ad", ctwa_ad_id: "ad-mayus", valor: 40 }),
      venta({ id: "post", source_type: "post", ctwa_ad_id: "120363post", valor: 50 }),
    ],
  });
  assert.equal(resumen.leadsUnicos, 1);
  assert.equal(resumen.ventas, 1);
  assert.equal(resumen.origenes.length, 1);
  assert.equal(resumen.origenes[0].origenId, "ad-espacios");
  assert.equal(resumen.origenes[0].ventas, 1);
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
