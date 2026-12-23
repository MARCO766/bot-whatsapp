import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  CACHE_VISUAL_VENTAS_ANUNCIOS_DECIDE_LECTURA,
  RECARGAR_METRICAS_POR_CAMBIO_DE_FILTROS,
  RECARGAR_METRICAS_POR_SOCKET,
  crearSesionActualizacionManual,
  decidirConsultaVentasAnuncios,
  filtrosPendientesDeConsulta,
} from "./cargaManual.js";
import {
  buildMetricasCacheKey,
  loadMetricasCached,
  readMetricasCache,
  resetMetricasQueryCacheForTests,
} from "./metricasQueryCache.js";

const root = dirname(fileURLToPath(import.meta.url));

function leer(rel) {
  return readFileSync(join(root, rel), "utf8");
}

function sesion(overrides = {}) {
  const llamadas = { nucleo: [], ventas: [] };
  const control = crearSesionActualizacionManual({
    consultarNucleo: async (params) => {
      llamadas.nucleo.push(params);
      if (overrides.fallarNucleo) throw new Error("fallo nucleo");
      return { kpis: { ventas: llamadas.nucleo.length }, params };
    },
    consultarVentas: async (params) => {
      llamadas.ventas.push(params);
      if (overrides.fallarVentas && llamadas.ventas.length > 1) {
        throw new Error("fallo ventas");
      }
      return {
        ok: true,
        leidoEn: overrides.leidoEn || `2026-12-23T15:0${llamadas.ventas.length}:00.000Z`,
        kpis: { ventas: llamadas.ventas.length },
        params,
      };
    },
  });
  return { control, llamadas };
}

test("1. abrir Métricas genera una carga inicial del núcleo", async () => {
  const { control, llamadas } = sesion();
  await control.abrirMetricas();
  assert.equal(llamadas.nucleo.length, 1);
  assert.equal(control.snapshot().datosNucleo.kpis.ventas, 1);
  assert.equal(llamadas.ventas.length, 0);
});

test("2. los eventos Socket.IO no generan consultas de Métricas", async () => {
  const { control, llamadas } = sesion();
  await control.abrirMetricas();
  control.eventoSocket("nuevo_mensaje");
  control.eventoSocket("cliente_actualizado");
  control.eventoSocket("conversion_registrada");
  control.eventoSocket("metrica_actualizada");
  assert.equal(RECARGAR_METRICAS_POR_SOCKET, false);
  assert.equal(llamadas.nucleo.length, 1);
  const hook = leer("./useMetricas.js");
  const revenue = leer("./useRevenueBreakdown.js");
  assert.equal(hook.includes("RT.NUEVO_MENSAJE"), false);
  assert.equal(hook.includes("RT.CLIENTE_ACTUALIZADO"), false);
  assert.equal(hook.includes("RT.CONVERSION_REGISTRADA"), false);
  assert.equal(hook.includes("RT.METRICA_ACTUALIZADA"), false);
  assert.equal(revenue.includes("useSocketEvent"), false);
});

test("3. esperar no genera consultas automáticas", async () => {
  const { control, llamadas } = sesion();
  await control.abrirMetricas();
  control.esperar();
  control.esperar();
  assert.equal(llamadas.nucleo.length, 1);
  assert.equal(llamadas.ventas.length, 0);
});

test("4. cambiar periodo no genera consultas", async () => {
  const { control, llamadas } = sesion();
  await control.abrirMetricas();
  control.seleccionarFiltros({ periodo: "7d" });
  assert.equal(RECARGAR_METRICAS_POR_CAMBIO_DE_FILTROS, false);
  assert.equal(llamadas.nucleo.length, 1);
  assert.equal(control.snapshot().filtrosPendientes, true);
});

test("5. cambiar línea no genera consultas", async () => {
  const { control, llamadas } = sesion();
  await control.abrirMetricas();
  control.seleccionarFiltros({ periodo: "hoy", conexion_whatsapp_id: "linea-b" });
  assert.equal(llamadas.nucleo.length, 1);
  assert.equal(control.snapshot().datosNucleo.params.periodo, "hoy");
});

test("6. pulsar Actualizar consulta con los filtros seleccionados", async () => {
  const { control, llamadas } = sesion();
  await control.abrirMetricas();
  control.seleccionarFiltros({ periodo: "30d", conexion_whatsapp_id: "linea-b" });
  await control.actualizar();
  assert.equal(llamadas.nucleo.length, 2);
  assert.deepEqual(llamadas.nucleo[1], { periodo: "30d", conexion_whatsapp_id: "linea-b" });
  assert.equal(control.snapshot().filtrosPendientes, false);
});

test("7. abrir Ventas por Anuncios genera una consulta nueva", async () => {
  const { control, llamadas } = sesion();
  await control.abrirMetricas();
  await control.abrirVentas();
  assert.equal(llamadas.ventas.length, 1);
  assert.equal(decidirConsultaVentasAnuncios({ abierto: true, motivo: "abrir" }).forzar, true);
});

test("8. cerrar el desplegable no genera consultas", async () => {
  const { control, llamadas } = sesion();
  await control.abrirMetricas();
  await control.abrirVentas();
  control.cerrarVentas();
  assert.equal(llamadas.ventas.length, 1);
  assert.equal(control.snapshot().ventasAbiertas, false);
});

test("9. Actualizar con el desplegable cerrado no consulta Ventas por Anuncios", async () => {
  const { control, llamadas } = sesion();
  await control.abrirMetricas();
  await control.actualizar();
  assert.equal(llamadas.nucleo.length, 2);
  assert.equal(llamadas.ventas.length, 0);
  const pantalla = readFileSync(join(root, "../Metricas.jsx"), "utf8");
  assert.equal(pantalla.includes("if (ventasAnunciosOpen) ventasAnunciosReloadRef.current?.();"), true);
});

test("10. Actualizar con el desplegable abierto actualiza ambos módulos", async () => {
  const { control, llamadas } = sesion();
  await control.abrirMetricas();
  await control.abrirVentas();
  await control.actualizar();
  assert.equal(llamadas.nucleo.length, 2);
  assert.equal(llamadas.ventas.length, 2);
});

test("11. la caché visual de 15 minutos no impide una lectura nueva", async () => {
  resetMetricasQueryCacheForTests();
  const key = buildMetricasCacheKey({
    usuarioId: "u1",
    periodo: "hoy",
    section: "ventasAnuncios",
  });
  let calls = 0;
  await loadMetricasCached(key, async () => {
    calls += 1;
    return { n: calls };
  });
  const aged = readMetricasCache(key);
  assert.ok(aged.fetchedAt < Date.now() + 1);
  await loadMetricasCached(
    key,
    async () => {
      calls += 1;
      return { n: calls };
    },
    { force: true }
  );
  assert.equal(CACHE_VISUAL_VENTAS_ANUNCIOS_DECIDE_LECTURA, false);
  assert.equal(calls, 2);
  const panel = leer("./ventasAnuncios/VentasPorAnunciosPanel.jsx");
  assert.equal(panel.includes("cacheUsable"), false);
  assert.equal(panel.includes("motivo: \"abrir\""), true);
});

test("12. los datos anteriores se conservan durante la carga y ante errores", async () => {
  const { control } = sesion({ fallarVentas: true });
  await control.abrirMetricas();
  await control.abrirVentas();
  const previos = control.snapshot().datosVentas;
  await control.actualizar();
  const despues = control.snapshot();
  assert.equal(despues.datosVentas, previos);
  assert.equal(despues.errorVentas, "fallo ventas");
  assert.equal(despues.datosNucleo.kpis.ventas, 2);
});

test("13. la hora de última lectura corresponde a la última consulta exitosa", async () => {
  const { control } = sesion({ fallarVentas: true, leidoEn: "2026-12-23T18:00:00.000Z" });
  await control.abrirMetricas();
  await control.abrirVentas();
  const hora = control.snapshot().leidoEnVentas;
  await control.actualizar();
  assert.equal(control.snapshot().leidoEnVentas, hora);
  assert.equal(hora, "2026-12-23T18:00:00.000Z");
});

test("14. no se duplican consultas por pulsaciones o cargas solapadas", async () => {
  let liberar;
  const puerta = new Promise((resolve) => {
    liberar = resolve;
  });
  let calls = 0;
  const control = crearSesionActualizacionManual({
    consultarNucleo: async () => {
      calls += 1;
      await puerta;
      return { ok: true };
    },
    consultarVentas: async () => ({ ok: true, leidoEn: "2026-12-23T18:00:00.000Z" }),
  });
  const primera = control.abrirMetricas();
  const segunda = control.actualizar();
  liberar();
  await Promise.all([primera, segunda]);
  assert.equal(calls, 1);
});

test("15. los filtros de periodo y línea no mezclan resultados anteriores con nuevos", async () => {
  const { control } = sesion();
  await control.abrirMetricas();
  const iniciales = control.snapshot().datosNucleo;
  control.seleccionarFiltros({ periodo: "ayer", conexion_whatsapp_id: "linea-z" });
  const pendiente = control.snapshot();
  assert.equal(pendiente.datosNucleo, iniciales);
  assert.equal(pendiente.aplicados.periodo, "hoy");
  assert.equal(filtrosPendientesDeConsulta(pendiente.seleccionados, pendiente.aplicados), true);
  await control.actualizar();
  const actual = control.snapshot();
  assert.equal(actual.datosNucleo.params.periodo, "ayer");
  assert.equal(actual.datosNucleo.params.conexion_whatsapp_id, "linea-z");
  assert.equal(actual.filtrosPendientes, false);
});
