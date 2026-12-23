import assert from "node:assert/strict";
import test from "node:test";
import { buildMetricasCacheKey } from "../metricasQueryCache.js";
import {
  ATRIBUCION_PENDIENTE,
  AVISO_ORIGEN,
  CACHE_SECTION,
  CACHE_TTL_MS,
  cacheUsable,
  cacheVigente,
  paginarOrigenes,
  validarRespuestaVentasAnuncios,
} from "./vista.js";

const ORIGEN_PUBLICACION = "120363999888777";

function respuesta(overrides = {}) {
  return {
    ok: true,
    avisoOrigen: AVISO_ORIGEN,
    kpis: {
      leadsUnicos: 1,
      ventas: 2,
      ingresosPorMoneda: [{ moneda: "BOB", monto: 10, ventas: 2 }],
    },
    origenes: [
      {
        origenId: ORIGEN_PUBLICACION,
        leadsUnicos: 1,
        entradas: 2,
        ventas: null,
        atribucion: ATRIBUCION_PENDIENTE,
      },
    ],
    sinLinea: null,
    ...overrides,
  };
}

test("la vigencia de 15 minutos ya no decide una lectura nueva", async () => {
  const { CACHE_VISUAL_VENTAS_ANUNCIOS_DECIDE_LECTURA, decidirConsultaVentasAnuncios } =
    await import("../cargaManual.js");
  const now = 1_000_000;
  assert.equal(CACHE_VISUAL_VENTAS_ANUNCIOS_DECIDE_LECTURA, false);
  assert.equal(cacheVigente(now - CACHE_TTL_MS + 1, now), true);
  assert.equal(
    cacheUsable({ data: { ok: true }, error: null, stale: false, fetchedAt: now - 1000 }, now),
    true
  );
  assert.deepEqual(decidirConsultaVentasAnuncios({ abierto: true, motivo: "abrir" }), {
    consultar: true,
    forzar: true,
  });
  assert.deepEqual(decidirConsultaVentasAnuncios({ abierto: false, motivo: "actualizar" }), {
    consultar: false,
    forzar: false,
  });
});

test("la clave de caché separa la sección y no depende del flujo", () => {
  const base = {
    usuarioId: "u1",
    periodo: "hoy",
    desde: null,
    hasta: null,
    conexionWhatsappId: "linea-a",
    section: CACHE_SECTION,
  };
  const sinFlujo = buildMetricasCacheKey({ ...base, flujoId: null });
  const otroFlujo = buildMetricasCacheKey({ ...base, flujoId: null });
  const revenue = buildMetricasCacheKey({ ...base, flujoId: null, section: "revenue" });
  assert.equal(sinFlujo, otroFlujo);
  assert.notEqual(sinFlujo, revenue);
  assert.equal(JSON.parse(sinFlujo).section, "ventasAnuncios");
  assert.equal(JSON.parse(sinFlujo).flujoId, null);
});

test("la tabla pagina de a 20 y conserva el ID de origen", () => {
  const origenes = Array.from({ length: 21 }, (_, index) => ({
    origenId: `origen-${index + 1}`,
  }));
  const primera = paginarOrigenes(origenes, 1);
  const segunda = paginarOrigenes(origenes, 2);
  assert.equal(primera.rows.length, 20);
  assert.equal(segunda.rows.length, 1);
  assert.equal(segunda.rows[0].origenId, "origen-21");
  assert.equal(primera.totalPages, 2);
});

test("un source_id numérico se acepta como ID de origen y no como anuncio confirmado", () => {
  const data = validarRespuestaVentasAnuncios(respuesta());
  assert.equal(data.origenes[0].origenId, ORIGEN_PUBLICACION);
  assert.equal(data.origenes[0].ventas, null);
  assert.equal(data.avisoOrigen.includes("anuncio o una publicación"), true);
  assert.equal(JSON.stringify(data).includes("Anuncio confirmado"), false);
});

test("rechaza una respuesta que atribuye ventas antes de tiempo", () => {
  assert.throws(
    () =>
      validarRespuestaVentasAnuncios(
        respuesta({
          origenes: [
            {
              origenId: ORIGEN_PUBLICACION,
              leadsUnicos: 1,
              entradas: 1,
              ventas: 3,
              atribucion: ATRIBUCION_PENDIENTE,
            },
          ],
        })
      ),
    /atribuidas/
  );
});
