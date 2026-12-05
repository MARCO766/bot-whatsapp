/**
 * México en el Lector de Pagos de OpenAI.
 * Sin país, la comparación anterior se conserva (Agente Rápido).
 * Ejecutar: node scripts/test-openai-payment-reader-mxn.js
 */

const {
  toNumber,
  esPaisMexico,
  compararMonedaFlexible,
  compararPagoOpenAI,
  construirPromptComprobanteVision,
  evaluarRutasPaymentReaderContraLectura,
  normalizarPaymentEsperado,
  PROMPT_COMPROBANTE_VISION_BASE,
} = require("../services/openaiPaymentReaderService");

const MEXICO = { mode: "specific", code: "MX", name: "México" };
const BOLIVIA = { mode: "specific", code: "BO", name: "Bolivia" };
const ARGENTINA = { mode: "specific", code: "AR", name: "Argentina" };
const CHILE = { mode: "specific", code: "CL", name: "Chile" };
const TODOS = { mode: "all", code: null, name: null };
const TODOS_MX = { mode: "all", code: "MX", name: "México" };
const NOMBRE = "Marco Antonio Arias Perez";

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

function pago(monto, moneda, lectura, pais, extra) {
  const esperado = normalizarPaymentEsperado({
    montoEsperado: monto,
    monedaEsperada: moneda,
    nombreEsperado: extra && extra.nombre ? extra.nombre : "",
    tolerancia: 0.01,
  });
  return compararPagoOpenAI(esperado, lectura, pais);
}

assert(esPaisMexico(MEXICO) === true, "MX es México");
assert(esPaisMexico({ mode: "specific", name: "México" }) === true, "nombre México");
assert(esPaisMexico({ mode: "specific", name: "Mexico" }) === true, "nombre Mexico");
assert(esPaisMexico(BOLIVIA) === false, "Bolivia no es México");
assert(esPaisMexico(ARGENTINA) === false, "Argentina no es México");
assert(esPaisMexico(CHILE) === false, "Chile no es México");
assert(esPaisMexico(TODOS) === false, "mode all no es México");
assert(esPaisMexico(TODOS_MX) === false, "mode all con code MX no es México");
assert(esPaisMexico(null) === false, "país ausente no es México");
assert(esPaisMexico("MX") === false, "string no activa México");

{
  const r = pago(29, "MXN", { monto: "$29.00", moneda: "$", nombre: NOMBRE }, MEXICO);
  assert(r.valido === true, "1: $29.00 contra MXN");
  assert(r.montoOk && r.monedaOk && r.nombreOk, "1: monto, moneda y nombre");
  assert(Math.abs(toNumber("$29.00") - 29) < 1e-9, "1: monto 29");
}

{
  const r = pago(29, "MXN", { monto: 29, moneda: "MXN", nombre: NOMBRE }, MEXICO);
  assert(r.valido === true, "2: $29 MXN contra MXN");
}

{
  const r = pago(29, "MXN", { monto: 29, moneda: "M.N.", nombre: NOMBRE }, MEXICO);
  assert(r.valido === true, "3: 29 M.N. contra MXN");
}

{
  const peso = pago(29, "MXN", { monto: 29, moneda: "Peso mexicano", nombre: NOMBRE }, MEXICO);
  assert(peso.valido === true, "4: Peso mexicano contra MXN");
  const pesos = pago(29, "MXN", { monto: 29, moneda: "Pesos mexicanos" }, MEXICO);
  assert(pesos.valido === true, "4b: Pesos mexicanos contra MXN");
  const nacional = pago(29, "MXN", { monto: 29, moneda: "Moneda nacional" }, MEXICO);
  assert(nacional.valido === true, "4c: Moneda nacional contra MXN");
}

{
  const us = pago(29, "MXN", { monto: "US$29.00", moneda: "US$", nombre: NOMBRE }, MEXICO);
  assert(us.valido === false, "5: US$29.00 no es MXN");
  assert(us.motivo === "moneda_no_coincide", "5: motivo moneda");
  assert(compararMonedaFlexible("MXN", "US$", MEXICO) === false, "5: US$ no se convierte");
}

{
  const usd = pago(29, "MXN", { monto: 29, moneda: "USD" }, MEXICO);
  assert(usd.valido === false && usd.motivo === "moneda_no_coincide", "6: USD contra MXN");
}

{
  const bs = pago(29, "MXN", { monto: 29, moneda: "Bs" }, MEXICO);
  assert(bs.valido === false && bs.motivo === "moneda_no_coincide", "7: Bs contra MXN");
  assert(compararMonedaFlexible("MXN", "BOB", MEXICO) === false, "7b: BOB no es MXN");
  assert(compararMonedaFlexible("MXN", "ARS", MEXICO) === false, "7c: ARS no es MXN");
  assert(compararMonedaFlexible("MXN", "EUR", MEXICO) === false, "7d: EUR no es MXN");
  assert(compararMonedaFlexible("USD", "$", MEXICO) === false, "en México $ no es USD");
}

{
  const r = pago(29, "BOB", { monto: "$29.00", moneda: "$" }, BOLIVIA);
  assert(r.valido === false && r.motivo === "moneda_no_coincide", "8: Bolivia $ no es BOB ni MXN");
  assert(compararMonedaFlexible("MXN", "$", BOLIVIA) === false, "8b: Bolivia no convierte $ a MXN");
  const bs = pago(12, "BOB", { monto: 12, moneda: "Bs" }, BOLIVIA);
  assert(bs.valido === true, "8c: Bolivia Bs sigue coincidiendo con BOB");
}

{
  const r = pago(1490, "ARS", { monto: "$ 1.490", moneda: "$" }, ARGENTINA);
  assert(r.valido === true, "9: Argentina $ 1.490 contra ARS");
  assert(Math.abs(toNumber("$ 1.490") - 1490) < 1e-9, "9: 1.490 sigue siendo 1490");
  assert(compararMonedaFlexible("ARS", "$", ARGENTINA) === true, "9b: $ sigue siendo ARS");
  assert(compararMonedaFlexible("USD", "$", ARGENTINA) === true, "9c: $ sigue siendo USD fuera de México");
}

{
  assert(compararMonedaFlexible("MXN", "$", TODOS) === false, "10: todos los países");
  assert(compararMonedaFlexible("MXN", "$", TODOS_MX) === false, "10b: all + MX no normaliza");
  assert(compararMonedaFlexible("MXN", "$", null) === false, "10c: sin país $ no es MXN");
  assert(compararMonedaFlexible("MXN", "$") === false, "10d: Agente Rápido $ no es MXN");
  assert(compararMonedaFlexible("ARS", "$") === true, "10e: sin país $ sigue siendo ARS");
  assert(compararMonedaFlexible("USD", "$") === true, "10f: sin país $ sigue siendo USD");
  assert(compararMonedaFlexible("BOB", "$") === false, "10g: sin país $ no es BOB");
  assert(compararMonedaFlexible("MXN", "M.N.") === false, "10h: sin país M.N. no es MXN");
  assert(compararMonedaFlexible("MXN", "$", CHILE) === false, "10i: Chile no normaliza");
}

{
  const malo = pago(29, "MXN", { monto: 100, moneda: "$", nombre: NOMBRE }, MEXICO);
  assert(malo.valido === false && malo.motivo === "monto_no_coincide", "11: monto incorrecto");
  const cerca = pago(29, "MXN", { monto: 29.005, moneda: "MXN" }, MEXICO);
  assert(cerca.valido === true, "11b: tolerancia de monto se conserva");
}

{
  const malo = pago(
    29,
    "MXN",
    { monto: 29, moneda: "$", nombre: "Otra Persona" },
    MEXICO,
    { nombre: NOMBRE }
  );
  assert(malo.valido === false && malo.motivo === "nombre_no_coincide", "12: beneficiario incorrecto");
  const bueno = pago(
    29,
    "MXN",
    { monto: 29, moneda: "M.N.", nombre: NOMBRE },
    MEXICO,
    { nombre: NOMBRE }
  );
  assert(bueno.valido === true && bueno.nombreOk === true, "12b: beneficiario correcto");
}

{
  const promptMx = construirPromptComprobanteVision([], MEXICO);
  assert(promptMx.startsWith(PROMPT_COMPROBANTE_VISION_BASE), "prompt México conserva la base");
  assert(promptMx !== PROMPT_COMPROBANTE_VISION_BASE, "prompt México agrega bloque");
  assert(promptMx.includes("MONEDA EN MÉXICO"), "prompt México tiene el bloque");
  assert(promptMx.includes("US$"), "prompt México conserva US$");
  assert(promptMx.includes('Pesos argentinos / Mercado Pago Argentina'), "base argentina intacta dentro del prompt");
  assert(construirPromptComprobanteVision([], ARGENTINA) === PROMPT_COMPROBANTE_VISION_BASE, "prompt Argentina idéntico");
  assert(construirPromptComprobanteVision([], BOLIVIA) === PROMPT_COMPROBANTE_VISION_BASE, "prompt Bolivia idéntico");
  assert(construirPromptComprobanteVision([], TODOS) === PROMPT_COMPROBANTE_VISION_BASE, "prompt todos idéntico");
  assert(construirPromptComprobanteVision([], null) === PROMPT_COMPROBANTE_VISION_BASE, "prompt sin país idéntico");
  assert(construirPromptComprobanteVision() === PROMPT_COMPROBANTE_VISION_BASE, "prompt Agente Rápido idéntico");
  const conRef = construirPromptComprobanteVision([NOMBRE], ARGENTINA);
  assert(!conRef.includes("MONEDA EN MÉXICO"), "referencias de Argentina sin bloque mexicano");
  assert(conRef.startsWith(PROMPT_COMPROBANTE_VISION_BASE), "referencias conservan la base");
  const conRefMx = construirPromptComprobanteVision([NOMBRE], MEXICO);
  assert(conRefMx.startsWith(conRef), "México agrega el bloque después de las referencias");
  assert(conRefMx.includes("MONEDA EN MÉXICO"), "México con referencias incluye el bloque");
}

{
  const lectura = { monto: 29, moneda: "$", nombre: "" };
  const rutasMx = [{ id: "mx", nombre: "pago", payment: { montoEsperado: 29, monedaEsperada: "MXN" } }];
  assert(
    evaluarRutasPaymentReaderContraLectura(rutasMx, lectura) == null,
    "sin país ninguna ruta MXN acepta $"
  );
  assert(
    evaluarRutasPaymentReaderContraLectura(rutasMx, lectura, {}, MEXICO) != null,
    "con México la ruta MXN acepta $"
  );
  const rutasArs = [{ id: "ar", payment: { montoEsperado: 1490, monedaEsperada: "ARS" } }];
  assert(
    evaluarRutasPaymentReaderContraLectura(rutasArs, { monto: "$ 1.490", moneda: "$", nombre: "" }) != null,
    "sin país $ 1.490 sigue aceptando ARS"
  );
}

console.log("test-openai-payment-reader-mxn: todos los casos OK");
