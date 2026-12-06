/**
 * Regresión: paisFlujo viaja desde ejecutarFlujo (Agente Rápido)
 * hasta el OCR y la evaluación de rutas.
 *
 * El OCR se sustituye en este proceso, antes de cargar flowService.
 * La evaluación de rutas sigue siendo la de producción.
 * No llama a OpenAI ni a WhatsApp.
 *
 * Ejecutar: node scripts/test-ia-payment-reader-pais.js
 */

delete process.env.SUPABASE_URL;
delete process.env.SUPABASE_SECRET_KEY;
delete process.env.SUPABASE_SERVICE_ROLE_KEY;

const whatsapp = require("../services/whatsappService");
const enviados = [];
whatsapp.enviarTextoWhatsApp = async function (numero, texto) {
  enviados.push({ numero, texto });
  return { ok: true };
};

const reader = require("../services/openaiPaymentReaderService");
const ocrPaises = [];
const evalPaises = [];
let lecturaFija = null;
const evaluarOriginal = reader.evaluarRutasPaymentReaderContraLectura;

reader.extraerLecturaComprobanteOpenAI = async function (args) {
  ocrPaises.push(args.pais ?? null);
  return { ok: true, valido: true, motivo: null, lectura: lecturaFija };
};

reader.evaluarRutasPaymentReaderContraLectura = function (rutas, lectura, diag, pais) {
  evalPaises.push(pais ?? null);
  return evaluarOriginal(rutas, lectura, diag, pais);
};

const { ejecutarFlujo } = require("../services/flowService");
const {
  obtenerSesionIAPendiente,
  limpiarSesionIAPendiente,
} = require("../services/iaFlowSession");

const USUARIO = "usuario-local-pais";
const CONEXION = "wa-local-pais";
const FLUJO_ID = "flujo-local-pais";
const IMAGE = "https://example.test/comprobante.jpg";
const MSG_INVALIDO =
  "No pude validar el comprobante. Por favor envía una captura clara donde se vea el monto, moneda y nombre.";

const MEXICO = { mode: "specific", code: "MX", name: "México", prefix: "+52" };
const ARGENTINA = { mode: "specific", code: "AR", name: "Argentina", prefix: "+54" };
const BOLIVIA = { mode: "specific", code: "BO", name: "Bolivia", prefix: "+591" };

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

function flujo(pais, moneda, monto) {
  const data = {
    version: 3,
    caminos: [
      {
        id: "pago",
        nombre: "Pago",
        type: "payment_reader",
        enabled: true,
        payment: {
          montoEsperado: monto,
          monedaEsperada: moneda,
          modoMonto: "exacto",
        },
      },
    ],
    fallbackPaymentReader: {
      ilimitado: false,
      maximo: 3,
      alSuperarLimite: "nada",
      responderSiNoCoincide: true,
    },
  };
  const meta = {};
  if (pais) meta.country = pais;
  return {
    nodos: [
      { id: "nodo_inicio", type: "inicio", className: "node-start", html: "" },
      {
        id: "nodo_ia",
        type: "ia",
        className: "ia-node",
        html: '<textarea class="ia-data">' + JSON.stringify(data) + "</textarea>",
      },
    ],
    conexiones: [{ desde: "nodo_inicio", hasta: "nodo_ia" }],
    macbot_meta: meta,
  };
}

function media() {
  return {
    messageType: "image",
    imageUrl: IMAGE,
    mimeType: "image/jpeg",
    filename: "comprobante.jpg",
  };
}

function resetLlamadas() {
  ocrPaises.length = 0;
  evalPaises.length = 0;
  enviados.length = 0;
}

async function pausaInicial(grafico, numero) {
  resetLlamadas();
  await ejecutarFlujo(numero, grafico, USUARIO, FLUJO_ID, {
    conexionWhatsappId: CONEXION,
    ...media(),
  });
  const sesion = await obtenerSesionIAPendiente(USUARIO, CONEXION, numero);
  assert(ocrPaises.length === 0, "la primera visita no llama al OCR");
  assert(evalPaises.length === 0, "la primera visita no evalúa rutas");
  assert(enviados.length === 0, "la primera visita no envía fallback");
  assert(sesion && sesion.nodoId === "nodo_ia", "la pausa guarda el nodo IA");
  assert(sesion.flowContext.iaPausar === true, "la pausa deja iaPausar");
  assert(
    sesion.flowContext.iaPaymentReaderEsperando === true,
    "la pausa deja iaPaymentReaderEsperando"
  );
  assert(
    (sesion.flowContext.iaFallbackContadores?.paymentReader?.usados || 0) === 0,
    "la pausa no consume el fallback"
  );
  return sesion;
}

async function reanudar(grafico, numero, sesion, lectura) {
  resetLlamadas();
  lecturaFija = lectura;
  await ejecutarFlujo(numero, grafico, USUARIO, FLUJO_ID, {
    iaResume: true,
    nodoResumeId: sesion.nodoId,
    visitadosResume: new Set(sesion.visitados || []),
    flowContextResume: sesion.flowContext,
    mensajeResume: "",
    conexionWhatsappId: CONEXION,
    ...media(),
  });
  return obtenerSesionIAPendiente(USUARIO, CONEXION, numero);
}

function assertPais(esperado, etiqueta) {
  assert(ocrPaises.length === 1, etiqueta + ": el OCR se llama una vez");
  assert(evalPaises.length === 1, etiqueta + ": la evaluación se llama una vez");
  assert(ocrPaises[0] === evalPaises[0], etiqueta + ": OCR y evaluación reciben el mismo país");
  if (!esperado) {
    assert(ocrPaises[0] === null, etiqueta + ": el país llega null");
    return;
  }
  assert(ocrPaises[0] && ocrPaises[0].code === esperado.code, etiqueta + ": code " + esperado.code);
  assert(ocrPaises[0].mode === esperado.mode, etiqueta + ": mode se conserva");
  assert(ocrPaises[0] !== esperado, etiqueta + ": el país es la copia del flujo");
}

(async () => {
  {
    const numero = "5215550100001";
    limpiarSesionIAPendiente(USUARIO, CONEXION, numero);
    const grafico = flujo(MEXICO, "MXN", 29);
    const sesion = await pausaInicial(grafico, numero);
    const despues = await reanudar(grafico, numero, sesion, {
      monto: 29,
      moneda: "$",
      nombre: "",
    });
    assertPais(MEXICO, "México $");
    assert(despues == null, "México $ con monto correcto cierra la pausa");
    assert(enviados.length === 0, "México $ con monto correcto no envía fallback");
  }

  {
    const numero = "5215550100002";
    limpiarSesionIAPendiente(USUARIO, CONEXION, numero);
    const grafico = flujo(MEXICO, "MXN", 29);
    const sesion = await pausaInicial(grafico, numero);
    const despues = await reanudar(grafico, numero, sesion, {
      monto: 100,
      moneda: "$",
      nombre: "",
    });
    assertPais(MEXICO, "México monto");
    assert(despues && despues.flowContext.iaPausar === true, "monto incorrecto sigue en pausa");
    assert(
      despues.flowContext.iaPaymentReaderEsperando === true,
      "monto incorrecto sigue esperando comprobante"
    );
    assert(despues.flowContext.iaRouteId == null, "monto incorrecto no elige ruta");
    assert(enviados.length === 1 && enviados[0].texto === MSG_INVALIDO, "monto incorrecto envía el fallback");
    assert(
      despues.flowContext.iaFallbackContadores.paymentReader.usados === 1,
      "monto incorrecto cuenta un fallback"
    );
    assert(
      despues.flowContext.iaFallbackContadores.paymentReader.soporteEnviado === false,
      "monto incorrecto no salta a soporte"
    );
  }

  {
    const numero = "5491101000003";
    limpiarSesionIAPendiente(USUARIO, CONEXION, numero);
    const grafico = flujo(ARGENTINA, "ARS", 1490);
    const sesion = await pausaInicial(grafico, numero);
    const despues = await reanudar(grafico, numero, sesion, {
      monto: 1490,
      moneda: "$",
      nombre: "",
    });
    assertPais(ARGENTINA, "Argentina");
    assert(despues == null, "Argentina $ contra ARS cierra la pausa");
    assert(enviados.length === 0, "Argentina válida no envía fallback");
  }

  {
    const numero = "59171010004";
    limpiarSesionIAPendiente(USUARIO, CONEXION, numero);
    const grafico = flujo(BOLIVIA, "MXN", 29);
    const sesion = await pausaInicial(grafico, numero);
    const despues = await reanudar(grafico, numero, sesion, {
      monto: 29,
      moneda: "$",
      nombre: "",
    });
    assertPais(BOLIVIA, "Bolivia");
    assert(despues && despues.flowContext.iaPausar === true, "Bolivia no acepta $ como MXN");
    assert(enviados.length === 1 && enviados[0].texto === MSG_INVALIDO, "Bolivia envía el fallback");
    assert(
      despues.flowContext.iaFallbackContadores.paymentReader.usados === 1,
      "Bolivia cuenta el fallback"
    );
  }

  {
    const numero = "5215550100005";
    limpiarSesionIAPendiente(USUARIO, CONEXION, numero);
    const grafico = flujo(null, "MXN", 29);
    const sesion = await pausaInicial(grafico, numero);
    const despues = await reanudar(grafico, numero, sesion, {
      monto: 29,
      moneda: "$",
      nombre: "",
    });
    assertPais(null, "país ausente");
    assert(despues && despues.flowContext.iaPausar === true, "sin país $ no es MXN y la pausa sigue");
    assert(
      despues.flowContext.iaPaymentReaderEsperando === true,
      "sin país sigue esperando comprobante"
    );
    assert(enviados.length === 1 && enviados[0].texto === MSG_INVALIDO, "sin país envía el fallback");
  }

  console.log("test-ia-payment-reader-pais: todos los casos OK");
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
