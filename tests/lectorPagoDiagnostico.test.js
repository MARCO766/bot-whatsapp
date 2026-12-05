/**
 * Diagnóstico seguro del Lector de Pagos V1.
 * Ejecutar: node tests/lectorPagoDiagnostico.test.js
 */
const assert = require("assert");
const {
  prepararLecturaLector,
  compararPago,
  evidenciaMonedaSegura,
  construirDiagnosticoLectorPago,
  emitirDiagnosticoLectorPagoUnaVez,
} = require("../services/lectorPagoService");

const MEXICO = { mode: "specific", code: "MX", name: "México" };
const BOLIVIA = { mode: "specific", code: "BO", name: "Bolivia" };
const NOMBRE = "Ana Lopez Garcia";
const TELEFONO = "5215512345678";
const CUENTA = "123456789012345678";
const MONTO_TEXTO = "$29.00";

function estadoBase(extra) {
  return {
    flujo_id: "flujo-mx-1",
    nodo_id: "nodo-pago-1",
    monto_esperado: 29,
    moneda_esperada: "MXN",
    nombre_esperado: "",
    tolerancia: 0.01,
    cliente_numero: TELEFONO,
    ...extra,
  };
}

function eventoDe(parsed, pais, estadoExtra) {
  const evidencia = evidenciaMonedaSegura(parsed);
  const lectura = prepararLecturaLector(parsed, pais);
  lectura.evidenciaDiagnostico = evidencia;
  const estado = estadoBase(estadoExtra);
  const comparacion = compararPago(estado, lectura, pais);
  const confianzaOk = lectura.monto > 0 && Boolean(lectura.moneda) && lectura.moneda !== "null";
  return {
    evidencia,
    lectura,
    comparacion,
    evento: construirDiagnosticoLectorPago({
      estado,
      pais,
      lectura,
      evidencia,
      confianzaOk,
      comparacion,
    }),
  };
}

function assertSinDatosSensibles(evento) {
  const serial = JSON.stringify(evento);
  assert.ok(!serial.includes(NOMBRE));
  assert.ok(!serial.includes(TELEFONO));
  assert.ok(!serial.includes(CUENTA));
  assert.ok(!serial.includes(MONTO_TEXTO));
  assert.ok(!serial.includes("monto_texto"));
  assert.ok(!serial.includes("cliente_numero"));
  assert.ok(!serial.includes("imagen"));
  assert.deepStrictEqual(Object.keys(evento), [
    "flujoId",
    "nodoId",
    "esMexico",
    "promptMexico",
    "montoTextoPresente",
    "tieneSimboloDolar",
    "tieneOtraMoneda",
    "montoNormalizado",
    "monedaNormalizada",
    "montoEsperado",
    "monedaEsperada",
    "nombreEsperadoPresente",
    "confianzaOk",
    "montoOk",
    "monedaOk",
    "nombreOk",
    "valido",
    "motivo",
  ]);
}

{
  const parsed = {
    monto: 29,
    moneda: "",
    monto_texto: MONTO_TEXTO,
    nombre: NOMBRE,
    cuenta: CUENTA,
  };
  const { evidencia, evento, comparacion } = eventoDe(parsed, MEXICO);
  assert.strictEqual(evidencia.montoTextoPresente, true);
  assert.strictEqual(evidencia.tieneSimboloDolar, true);
  assert.strictEqual(evidencia.tieneOtraMoneda, false);
  assert.ok(!JSON.stringify(evidencia).includes(MONTO_TEXTO));
  assert.deepStrictEqual(Object.keys(evidencia), [
    "montoTextoPresente",
    "tieneSimboloDolar",
    "tieneOtraMoneda",
  ]);
  assert.strictEqual(evento.esMexico, true);
  assert.strictEqual(evento.promptMexico, true);
  assert.strictEqual(evento.montoNormalizado, 29);
  assert.strictEqual(evento.monedaNormalizada, "mxn");
  assert.strictEqual(evento.montoEsperado, 29);
  assert.strictEqual(evento.monedaEsperada, "mxn");
  assert.strictEqual(evento.valido, true);
  assert.strictEqual(evento.motivo, null);
  assert.strictEqual(evento.confianzaOk, true);
  assert.strictEqual(comparacion.valido, true);
  assertSinDatosSensibles(evento);
}

{
  const { evento } = eventoDe(
    { monto: 29, moneda: null, nombre: NOMBRE },
    MEXICO
  );
  assert.strictEqual(evento.montoTextoPresente, false);
  assert.strictEqual(evento.tieneSimboloDolar, false);
  assert.strictEqual(evento.monedaNormalizada, "");
  assert.strictEqual(evento.confianzaOk, false);
  assert.strictEqual(evento.valido, false);
  assert.strictEqual(evento.motivo, "moneda_ausente");
  assertSinDatosSensibles(evento);
}

{
  const { evento } = eventoDe(
    { monto: null, moneda: "", monto_texto: MONTO_TEXTO },
    MEXICO
  );
  assert.strictEqual(evento.tieneSimboloDolar, true);
  assert.strictEqual(evento.monedaNormalizada, "mxn");
  assert.strictEqual(evento.montoNormalizado, 0);
  assert.strictEqual(evento.motivo, "monto_no_positivo");
  assertSinDatosSensibles(evento);
}

{
  const { evento, comparacion } = eventoDe(
    { monto: 29, moneda: "USD", monto_texto: MONTO_TEXTO },
    MEXICO
  );
  assert.strictEqual(evento.tieneOtraMoneda, true);
  assert.strictEqual(evento.monedaNormalizada, "usd");
  assert.strictEqual(evento.monedaOk, false);
  assert.strictEqual(evento.motivo, "moneda");
  assert.strictEqual(comparacion.valido, false);
  assertSinDatosSensibles(evento);
}

{
  const { evento } = eventoDe(
    { monto: 29, moneda: "", monto_texto: "US$29.00" },
    MEXICO
  );
  assert.strictEqual(evento.tieneOtraMoneda, true);
  assert.strictEqual(evento.monedaNormalizada, "");
  assert.strictEqual(evento.motivo, "moneda_ausente");
  assert.ok(!JSON.stringify(evento).includes("US$"));
}

{
  const { evento } = eventoDe({ monto: 29, moneda: "Bs" }, MEXICO);
  assert.strictEqual(evento.monedaNormalizada, "bs");
  assert.strictEqual(evento.motivo, "moneda");
}

{
  const { evento } = eventoDe(
    { monto: 100, moneda: "MXN", monto_texto: MONTO_TEXTO },
    MEXICO
  );
  assert.strictEqual(evento.montoOk, false);
  assert.strictEqual(evento.monedaOk, true);
  assert.strictEqual(evento.motivo, "monto");
}

{
  const lectura = prepararLecturaLector(
    { monto: 29, moneda: "MXN", nombre: "Otra Persona" },
    MEXICO
  );
  const estado = estadoBase({ nombre_esperado: NOMBRE });
  const sinExtra = compararPago(estado, { ...lectura }, MEXICO);
  const conExtra = compararPago(
    estado,
    { ...lectura, evidenciaDiagnostico: evidenciaMonedaSegura({ monto: 29, moneda: "MXN" }) },
    MEXICO
  );
  assert.deepStrictEqual(sinExtra, conExtra);
  assert.strictEqual(conExtra.nombreOk, false);
  const evento = construirDiagnosticoLectorPago({
    estado,
    pais: MEXICO,
    lectura,
    evidencia: evidenciaMonedaSegura({ monto: 29, moneda: "MXN" }),
    confianzaOk: true,
    comparacion: conExtra,
  });
  assert.strictEqual(evento.motivo, "nombre");
  assert.strictEqual(evento.nombreEsperadoPresente, true);
  assert.strictEqual(evento.nombreOk, false);
  assertSinDatosSensibles(evento);
}

{
  const { evento } = eventoDe(
    { monto: 29, moneda: "", monto_texto: MONTO_TEXTO },
    BOLIVIA
  );
  assert.strictEqual(evento.esMexico, false);
  assert.strictEqual(evento.promptMexico, false);
  assert.strictEqual(evento.monedaNormalizada, "");
  assert.strictEqual(evento.motivo, "moneda_ausente");
}

{
  const evento = construirDiagnosticoLectorPago({
    estado: estadoBase(),
    pais: MEXICO,
    lectura: null,
    excepcion: true,
  });
  assert.strictEqual(evento.motivo, "excepcion");
  assert.strictEqual(evento.valido, false);
  assert.strictEqual(evento.confianzaOk, false);
  assert.strictEqual(evento.montoNormalizado, null);
  assert.strictEqual(evento.esMexico, true);
  assert.ok(!JSON.stringify(evento).includes("stack"));
  assert.ok(!JSON.stringify(evento).includes("OPENAI"));
  assertSinDatosSensibles(evento);
}

{
  const evento = construirDiagnosticoLectorPago({
    estado: estadoBase(),
    pais: MEXICO,
    lectura: { monto: 29, moneda: "mxn", monto_texto: MONTO_TEXTO, nombre: NOMBRE },
    confianzaOk: true,
    comparacion: { montoOk: true, monedaOk: true, nombreOk: true, valido: true },
  });
  const marca = { emitido: false };
  const lineas = [];
  const original = console.log;
  console.log = (...args) => lineas.push(args.join(" "));
  try {
    assert.strictEqual(emitirDiagnosticoLectorPagoUnaVez(evento, marca), true);
    assert.strictEqual(emitirDiagnosticoLectorPagoUnaVez(evento, marca), false);
  } finally {
    console.log = original;
  }
  assert.strictEqual(lineas.length, 1);
  assert.ok(lineas[0].startsWith("[LECTOR_PAGO_V1_DIAG] "));
  assertSinDatosSensibles(JSON.parse(lineas[0].slice("[LECTOR_PAGO_V1_DIAG] ".length)));
}

{
  const marca = { emitido: false };
  const original = console.log;
  console.log = () => {
    throw new Error("log roto " + NOMBRE + " " + MONTO_TEXTO);
  };
  try {
    assert.strictEqual(
      emitirDiagnosticoLectorPagoUnaVez(
        construirDiagnosticoLectorPago({
          estado: estadoBase(),
          pais: MEXICO,
          lectura: { monto: 29, moneda: "mxn" },
          confianzaOk: true,
          comparacion: { montoOk: true, monedaOk: true, nombreOk: true, valido: true },
        }),
        marca
      ),
      true
    );
  } finally {
    console.log = original;
  }
  assert.strictEqual(marca.emitido, true);
  assert.strictEqual(emitirDiagnosticoLectorPagoUnaVez({ motivo: "monto" }, marca), false);
}

console.log("lectorPagoDiagnostico: todos los casos OK");
