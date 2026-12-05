/**
 * Moneda del Lector de Pagos: `$` sin código = MXN solo si el país es México.
 * Ejecutar: node tests/lectorPagoMonedaMexico.test.js
 */
const assert = require("assert");
const {
  prepararLecturaLector,
  compararPago,
  esPaisMexico,
  construirPromptLectorPago,
  PROMPT_LECTOR_PAGO_BASE,
} = require("../services/lectorPagoService");
const {
  compararMonedaFlexible,
} = require("../services/openaiPaymentReaderService");

const MEXICO = { mode: "specific", code: "MX", name: "México" };
const BOLIVIA = { mode: "specific", code: "BO", name: "Bolivia" };
const ARGENTINA = { mode: "specific", code: "AR", name: "Argentina" };
const CHILE = { mode: "specific", code: "CL", name: "Chile" };
const TODOS = { mode: "all", code: null, name: null };

function assertMonto(actual, esperado, msg) {
  assert.ok(Math.abs(actual - esperado) < 1e-9, `${msg} (got ${actual})`);
}

assert.strictEqual(esPaisMexico(MEXICO), true);
assert.strictEqual(esPaisMexico("México"), true);
assert.strictEqual(esPaisMexico("Mexico"), true);
assert.strictEqual(esPaisMexico("MX"), true);
assert.strictEqual(esPaisMexico(BOLIVIA), false);
assert.strictEqual(esPaisMexico(ARGENTINA), false);
assert.strictEqual(esPaisMexico(CHILE), false);
assert.strictEqual(esPaisMexico(TODOS), false);
assert.strictEqual(esPaisMexico(null), false);
assert.strictEqual(esPaisMexico("Bolivia"), false);

function pagoMexico(monto, moneda, extra) {
  return compararPago(
    {
      monto_esperado: monto,
      moneda_esperada: moneda,
      tolerancia: 0.01,
      nombre_esperado: extra && extra.nombreEsperado ? extra.nombreEsperado : "",
    },
    extra && extra.lectura,
    MEXICO
  );
}

{
  const mx = prepararLecturaLector({ monto: "$29.00", moneda: null, nombre: "Ana" }, MEXICO);
  assertMonto(mx.monto, 29, "MX $29.00 monto");
  assert.strictEqual(mx.moneda, "mxn");
  assert.strictEqual(mx.monedaInferida, true);
  const cmp = pagoMexico(29, "MXN", { lectura: mx });
  assert.strictEqual(cmp.valido, true, "MX $29.00 coincide con 29 MXN");
}

{
  const mx = prepararLecturaLector({ monto: "$29.000", moneda: "$" }, MEXICO);
  assertMonto(mx.monto, 29, "MX $29.000 monto");
  assert.strictEqual(pagoMexico(29, "MXN", { lectura: mx }).valido, true);
}

{
  const mx = prepararLecturaLector({ monto: "$1.500", moneda: null }, MEXICO);
  assertMonto(mx.monto, 1.5, "MX $1.500 es decimal");
  assert.strictEqual(pagoMexico(1.5, "MXN", { lectura: mx }).valido, true);
}

{
  const mx = prepararLecturaLector({ monto: "$1,500.00", moneda: null }, MEXICO);
  assertMonto(mx.monto, 1500, "MX $1,500.00 monto");
  assert.strictEqual(mx.moneda, "mxn");
  assert.strictEqual(pagoMexico(1500, "MXN", { lectura: mx }).valido, true);
}

{
  const mx = prepararLecturaLector({ monto: "$15,000.00", moneda: "$" }, MEXICO);
  assertMonto(mx.monto, 15000, "MX $15,000.00 monto");
  assert.strictEqual(pagoMexico(15000, "MXN", { lectura: mx }).valido, true);
}

{
  const mx = prepararLecturaLector({ monto: "$1,250.50", moneda: null }, MEXICO);
  assertMonto(mx.monto, 1250.5, "MX $1,250.50 monto");
  assert.strictEqual(pagoMexico(1250.5, "MXN", { lectura: mx }).valido, true);
}

{
  const mn = prepararLecturaLector({ monto: "29.00", moneda: "M.N." }, MEXICO);
  assert.strictEqual(mn.moneda, "mxn");
  assert.strictEqual(pagoMexico(29, "MXN", { lectura: mn }).valido, true, "M.N. contra MXN");
}

{
  const peso = prepararLecturaLector({ monto: "29.00", moneda: "Peso mexicano" }, MEXICO);
  assert.strictEqual(peso.moneda, "mxn");
  assert.strictEqual(
    pagoMexico(29, "MXN", { lectura: peso }).valido,
    true,
    "Peso mexicano contra MXN"
  );
}

{
  const mxn = prepararLecturaLector({ monto: "29.00", moneda: "MXN" }, MEXICO);
  assert.strictEqual(
    pagoMexico(29, "Peso mexicano", { lectura: mxn }).valido,
    true,
    "MXN contra Peso mexicano"
  );
  assert.strictEqual(
    pagoMexico(29, "Moneda nacional", { lectura: mxn }).valido,
    true,
    "MXN contra Moneda nacional"
  );
}

{
  const mx = prepararLecturaLector({ monto: 29, moneda: "$" }, MEXICO);
  assertMonto(mx.monto, 29, "MX monto 29 moneda $");
  assert.strictEqual(mx.moneda, "mxn");
}

{
  const mx = prepararLecturaLector(
    { monto: 29, moneda: "", monto_texto: "$29.00", nombre: "Ana" },
    MEXICO
  );
  assertMonto(mx.monto, 29, "MX monto_texto $29.00 conserva el monto");
  assert.strictEqual(mx.moneda, "mxn");
  assert.strictEqual(mx.monto_texto, "$29.00");
  assert.strictEqual(mx.monedaInferida, true);
  assert.strictEqual(pagoMexico(29, "MXN", { lectura: mx }).valido, true);
}

{
  const mxn = prepararLecturaLector(
    { monto: 29, moneda: "MXN", monto_texto: "$29.00" },
    MEXICO
  );
  assertMonto(mxn.monto, 29, "MX moneda MXN con monto numérico");
  assert.strictEqual(mxn.moneda, "mxn");
  assert.strictEqual(mxn.monto_texto, "$29.00");
  assert.strictEqual(pagoMexico(29, "MXN", { lectura: mxn }).valido, true);
}

{
  const mn = prepararLecturaLector({ monto: 29, moneda: "M.N." }, MEXICO);
  assertMonto(mn.monto, 29, "MX M.N. con monto numérico");
  assert.strictEqual(mn.moneda, "mxn");
  assert.strictEqual(pagoMexico(29, "MXN", { lectura: mn }).valido, true);
}

{
  const usd = prepararLecturaLector(
    { monto: 29, moneda: "USD", monto_texto: "$29.00" },
    MEXICO
  );
  assert.strictEqual(usd.moneda, "usd");
  assert.strictEqual(usd.monto_texto, "$29.00");
  assert.strictEqual(pagoMexico(29, "MXN", { lectura: usd }).valido, false, "USD no se vuelve MXN");
}

{
  const usTexto = prepararLecturaLector(
    { monto: 29, moneda: "", monto_texto: "US$29.00" },
    MEXICO
  );
  assert.notStrictEqual(usTexto.moneda, "mxn");
  assert.strictEqual(usTexto.moneda, "");
  assert.strictEqual(usTexto.monto_texto, "US$29.00");
  assert.strictEqual(pagoMexico(29, "MXN", { lectura: usTexto }).valido, false);
}

{
  const bs = prepararLecturaLector(
    { monto: 29, moneda: "Bs", monto_texto: "$29.00" },
    MEXICO
  );
  assert.strictEqual(bs.moneda, "bs");
  assert.notStrictEqual(bs.moneda, "mxn");
  assert.strictEqual(pagoMexico(29, "MXN", { lectura: bs }).valido, false, "Bs no se vuelve MXN");
}

{
  const vacio = prepararLecturaLector({ monto: 29, moneda: null, nombre: "Ana" }, MEXICO);
  assertMonto(vacio.monto, 29, "MX sin evidencia conserva el monto");
  assert.strictEqual(vacio.moneda, "");
  assert.strictEqual(vacio.monto_texto, "");
  assert.strictEqual(vacio.monedaInferida, undefined);
  assert.strictEqual(pagoMexico(29, "MXN", { lectura: vacio }).valido, false);
}

{
  const antiguo = prepararLecturaLector({ monto: "$29.00", moneda: null }, MEXICO);
  assert.strictEqual(antiguo.monto_texto, "");
  assert.strictEqual(antiguo.moneda, "mxn");
  assertMonto(antiguo.monto, 29, "respuesta antigua sin monto_texto");
}

{
  const mx = prepararLecturaLector({ monto: "29.00", moneda: "MXN" }, MEXICO);
  assertMonto(mx.monto, 29, "MX 29.00 MXN monto");
  assert.strictEqual(mx.moneda, "mxn");
  assert.strictEqual(mx.monedaInferida, false);
  const cmp = compararPago(
    { monto_esperado: 29, moneda_esperada: "mxn", tolerancia: 0.01 },
    mx
  );
  assert.strictEqual(cmp.valido, true, "MX 29.00 MXN sigue válido");
}

{
  const us1 = prepararLecturaLector({ monto: "US$29.00", moneda: null }, MEXICO);
  assert.notStrictEqual(us1.moneda, "mxn");
  const us2 = prepararLecturaLector({ monto: 29, moneda: "US$" }, MEXICO);
  assert.notStrictEqual(us2.moneda, "mxn");
  const usd = prepararLecturaLector({ monto: "29.00", moneda: "USD" }, MEXICO);
  assert.strictEqual(usd.moneda, "usd");
  assertMonto(usd.monto, 29, "USD conserva el monto");
  assert.strictEqual(pagoMexico(29, "MXN", { lectura: usd }).valido, false, "USD contra MXN");
  const usMoneda = prepararLecturaLector({ monto: 29, moneda: "US$" }, MEXICO);
  assert.strictEqual(pagoMexico(29, "MXN", { lectura: usMoneda }).valido, false, "US$ contra MXN");
  const dolares = prepararLecturaLector(
    { monto: "29.00", moneda: "dólares estadounidenses" },
    MEXICO
  );
  assert.notStrictEqual(dolares.moneda, "mxn");
  assert.strictEqual(pagoMexico(29, "MXN", { lectura: dolares }).valido, false);
}

{
  const inferida = prepararLecturaLector({ monto: "$29.00", moneda: "$" }, MEXICO);
  const cmp = compararPago(
    { monto_esperado: 100, moneda_esperada: "mxn", tolerancia: 0.01 },
    inferida
  );
  assert.strictEqual(cmp.monedaOk, true, "la moneda inferida sí es MXN");
  assert.strictEqual(cmp.montoOk, false, "el monto esperado no coincide");
  assert.strictEqual(cmp.valido, false, "no se aprueba solo por $");
}

{
  const inferida = prepararLecturaLector(
    { monto: "$29.00", moneda: "$", nombre: "Otra Persona" },
    MEXICO
  );
  const cmp = compararPago(
    {
      monto_esperado: 29,
      moneda_esperada: "mxn",
      tolerancia: 0.01,
      nombre_esperado: "Marco Antonio Arias Perez",
    },
    inferida
  );
  assert.strictEqual(cmp.montoOk, true);
  assert.strictEqual(cmp.monedaOk, true);
  assert.strictEqual(cmp.nombreOk, false);
  assert.strictEqual(cmp.valido, false);
}

function igualLegacy(parsed, pais) {
  const a = prepararLecturaLector(parsed, pais);
  const b = prepararLecturaLector(parsed, null);
  assert.strictEqual(a.monedaInferida, undefined);
  assert.deepStrictEqual(
    { monto: a.monto, moneda: a.moneda, nombre: a.nombre },
    { monto: b.monto, moneda: b.moneda, nombre: b.nombre }
  );
}

for (const pais of [BOLIVIA, ARGENTINA, CHILE, TODOS, "Bolivia", null]) {
  igualLegacy({ monto: "$29.00", moneda: "$" }, pais);
  igualLegacy({ monto: "$29.000", moneda: "$" }, pais);
  igualLegacy({ monto: "$1.500", moneda: "$" }, pais);
  igualLegacy({ monto: "$1,500.00", moneda: null }, pais);
  igualLegacy({ monto: "$15,000.00", moneda: null }, pais);
  igualLegacy({ monto: "29.00", moneda: "MXN" }, pais);
  igualLegacy({ monto: "29.00", moneda: "Peso mexicano" }, pais);
  igualLegacy({ monto: "29.00", moneda: "M.N." }, pais);
  igualLegacy({ monto: 12, moneda: "Bs" }, pais);
  igualLegacy({ monto: "US$29.00", moneda: "USD" }, pais);
  igualLegacy({ monto: 29, moneda: "", monto_texto: "$29.00" }, pais);
  igualLegacy({ monto: 29, moneda: null }, pais);
}

{
  const peso = prepararLecturaLector({ monto: "29.00", moneda: "Peso mexicano" }, BOLIVIA);
  assert.strictEqual(peso.moneda, "peso mexicano");
  const igual = compararPago(
    { monto_esperado: 29, moneda_esperada: "Peso mexicano", tolerancia: 0.01 },
    peso,
    BOLIVIA
  );
  assert.strictEqual(igual.valido, true, "Bolivia conserva el texto de la moneda");
  const noCanon = compararPago(
    { monto_esperado: 29, moneda_esperada: "MXN", tolerancia: 0.01 },
    peso,
    BOLIVIA
  );
  assert.strictEqual(noCanon.valido, false, "Bolivia no equipara Peso mexicano con MXN");
}

{
  const bo = prepararLecturaLector({ monto: "$1,500.00", moneda: null }, BOLIVIA);
  assert.strictEqual(bo.monto, 0, "Bolivia conserva el parseo anterior de $1,500.00");
  assert.notStrictEqual(bo.moneda, "mxn");
  const bs = prepararLecturaLector({ monto: 12, moneda: "Bs" }, BOLIVIA);
  const cmp = compararPago(
    { monto_esperado: 12, moneda_esperada: "bs", tolerancia: 0.01 },
    bs
  );
  assert.strictEqual(cmp.valido, true, "Bolivia 12 Bs sigue válido");
  const dolar = prepararLecturaLector({ monto: "$29.00", moneda: "$" }, BOLIVIA);
  const rechazado = compararPago(
    { monto_esperado: 29, moneda_esperada: "bs", tolerancia: 0.01 },
    dolar
  );
  assert.strictEqual(rechazado.valido, false, "Bolivia no acepta $ como Bs");
  const conTexto = prepararLecturaLector(
    { monto: 29, moneda: "", monto_texto: "$29.00" },
    BOLIVIA
  );
  assert.strictEqual(conTexto.moneda, "");
  assert.strictEqual(conTexto.monto_texto, "$29.00");
  assert.notStrictEqual(conTexto.moneda, "mxn");
}

assert.strictEqual(construirPromptLectorPago(BOLIVIA), PROMPT_LECTOR_PAGO_BASE);
assert.strictEqual(construirPromptLectorPago(ARGENTINA), PROMPT_LECTOR_PAGO_BASE);
assert.strictEqual(construirPromptLectorPago(CHILE), PROMPT_LECTOR_PAGO_BASE);
assert.strictEqual(construirPromptLectorPago(TODOS), PROMPT_LECTOR_PAGO_BASE);
assert.strictEqual(construirPromptLectorPago(null), PROMPT_LECTOR_PAGO_BASE);
const promptMexico = construirPromptLectorPago(MEXICO);
assert.notStrictEqual(promptMexico, PROMPT_LECTOR_PAGO_BASE);
assert.ok(!promptMexico.includes(PROMPT_LECTOR_PAGO_BASE));
assert.ok(!promptMexico.includes('"moneda":"bs"'));
assert.ok(promptMexico.includes('"moneda":"MXN"'));
assert.ok(promptMexico.includes("monto_texto"));
assert.ok(promptMexico.includes("USD"));
assert.ok(promptMexico.includes("US$"));
assert.ok(promptMexico.includes("BOB"));
assert.ok(!construirPromptLectorPago(BOLIVIA).includes("monto_texto"));

assert.strictEqual(compararMonedaFlexible("MXN", "$"), false);
assert.strictEqual(compararMonedaFlexible("BOB", "$"), false);
assert.strictEqual(compararMonedaFlexible("ARS", "$"), true);
assert.strictEqual(compararMonedaFlexible("USD", "$"), true);

console.log("lectorPagoMonedaMexico: todos los casos OK");
