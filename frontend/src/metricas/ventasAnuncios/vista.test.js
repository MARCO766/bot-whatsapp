import assert from "node:assert/strict";
import test from "node:test";
import { buildMetricasCacheKey } from "../metricasQueryCache.js";
import {
  AVISO_AGRUPACION,
  AVISO_FLUJO,
  AVISO_ORIGEN,
  CACHE_SECTION,
  CACHE_TTL_MS,
  cacheUsable,
  cacheVigente,
  gruposDeRespuesta,
  paginarOrigenes,
  validarRespuestaVentasAnuncios,
} from "./vista.js";

const ORIGEN_ANUNCIO = "ad-120363999888777";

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
        origenId: ORIGEN_ANUNCIO,
        leadsUnicos: 1,
        entradas: 2,
        ventas: 2,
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

test("la clave de caché separa la sección y distingue el flujo", () => {
  const base = {
    usuarioId: "u1",
    periodo: "hoy",
    desde: null,
    hasta: null,
    conexionWhatsappId: "linea-a",
    section: CACHE_SECTION,
  };
  const sinFlujo = buildMetricasCacheKey({ ...base, flujoId: null });
  const flujoA = buildMetricasCacheKey({ ...base, flujoId: "flujo-a" });
  const flujoB = buildMetricasCacheKey({ ...base, flujoId: "flujo-b" });
  const revenue = buildMetricasCacheKey({ ...base, flujoId: null, section: "revenue" });
  assert.notEqual(sinFlujo, flujoA);
  assert.notEqual(flujoA, flujoB);
  assert.notEqual(sinFlujo, revenue);
  assert.equal(JSON.parse(flujoA).section, "ventasAnuncios");
  assert.equal(JSON.parse(flujoA).flujoId, "flujo-a");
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

test("un ctwa_ad_id de anuncio se acepta con sus ventas atribuidas", () => {
  const data = validarRespuestaVentasAnuncios(respuesta());
  assert.equal(data.origenes[0].origenId, ORIGEN_ANUNCIO);
  assert.equal(data.origenes[0].ventas, 2);
  assert.equal(data.avisoOrigen.includes("ctwa_ad_id válido"), true);
  assert.equal(JSON.stringify(data).includes("Pendiente de atribución"), false);
  assert.equal(JSON.stringify(data).includes("aún no están atribuidas"), false);
});

test("el aviso de flujo distingue ventas del flujo y leads de toda la conexión", () => {
  assert.equal(AVISO_FLUJO.includes("flujo seleccionado"), true);
  assert.equal(AVISO_FLUJO.includes("toda la conexión WhatsApp"), true);
  assert.equal(AVISO_FLUJO.includes("no guarda el flujo"), true);
});

test("acepta grupos de flujo y conserva las métricas de cada anuncio", () => {
  const data = validarRespuestaVentasAnuncios(
    respuesta({
      grupos: [
        {
          id: "flujo-resina",
          tipo: "flujo",
          flujoId: "flujo-resina",
          nombre: "RESINA LIBROS - copia",
          anunciosConfigurados: 3,
          origenes: [
            {
              origenId: ORIGEN_ANUNCIO,
              leadsUnicos: 1,
              entradas: 2,
              ventas: 2,
            },
          ],
        },
      ],
    })
  );
  assert.equal(data.grupos[0].nombre, "RESINA LIBROS - copia");
  assert.equal(data.grupos[0].origenes[0].ventas, 2);
  assert.equal(AVISO_AGRUPACION.includes("configuración actual"), true);
});

test("si la respuesta no trae grupos, todos los orígenes quedan sin flujo asignado", () => {
  const grupos = gruposDeRespuesta(respuesta());
  assert.equal(grupos.length, 1);
  assert.equal(grupos[0].nombre, "Sin flujo asignado");
  assert.equal(grupos[0].origenes[0].origenId, ORIGEN_ANUNCIO);
});

test("si falla la agrupación, se conservan los orígenes originales", () => {
  const grupos = gruposDeRespuesta(
    respuesta({
      agrupacionDisponible: false,
      grupos: [],
    })
  );
  assert.equal(grupos.length, 1);
  assert.equal(grupos[0].nombre, "Orígenes del periodo");
  assert.equal(grupos[0].origenes[0].origenId, ORIGEN_ANUNCIO);
  assert.equal(grupos[0].origenes[0].ventas, 2);
});

test("los grupos sin orígenes no se muestran", () => {
  const grupos = gruposDeRespuesta(
    respuesta({
      origenes: [],
      grupos: [
        {
          id: "flujo-resina",
          tipo: "flujo",
          flujoId: "flujo-resina",
          nombre: "RESINA LIBROS - copia",
          anunciosConfigurados: 3,
          origenes: [],
        },
      ],
    })
  );
  assert.equal(grupos.length, 0);
});

test("rechaza una respuesta que deja las ventas del origen sin contar", () => {
  assert.throws(
    () =>
      validarRespuestaVentasAnuncios(
        respuesta({
          origenes: [
            {
              origenId: ORIGEN_ANUNCIO,
              leadsUnicos: 1,
              entradas: 1,
              ventas: null,
            },
          ],
        })
      ),
    /no es válida/
  );
});
