import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  CACHE_VISUAL_VENTAS_ANUNCIOS_DECIDE_LECTURA,
  RECARGAR_METRICAS_POR_CAMBIO_DE_FILTROS,
  RECARGAR_METRICAS_POR_CAMBIO_DE_LINEA_O_FLUJO,
  RECARGAR_METRICAS_POR_CAMBIO_DE_PERIODO,
  RECARGAR_METRICAS_POR_SOCKET,
  crearSesionActualizacionManual,
  decidirConsultaVentasAnuncios,
  filtrosPendientesDeConsulta,
  paramsPeriodoConFiltrosAplicados,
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

test("4. cambiar periodo genera una consulta", async () => {
  const { control, llamadas } = sesion();
  await control.abrirMetricas();
  await control.seleccionarFiltros({ periodo: "7d" });
  assert.equal(RECARGAR_METRICAS_POR_CAMBIO_DE_PERIODO, true);
  assert.equal(RECARGAR_METRICAS_POR_CAMBIO_DE_FILTROS, false);
  assert.equal(llamadas.nucleo.length, 2);
  assert.equal(llamadas.nucleo[1].periodo, "7d");
  assert.equal(control.snapshot().filtrosPendientes, false);
});

test("5. cambiar línea no genera consultas", async () => {
  const { control, llamadas } = sesion();
  await control.abrirMetricas();
  await control.seleccionarFiltros({ periodo: "hoy", conexion_whatsapp_id: "linea-b" });
  assert.equal(RECARGAR_METRICAS_POR_CAMBIO_DE_LINEA_O_FLUJO, false);
  assert.equal(llamadas.nucleo.length, 1);
  assert.equal(control.snapshot().datosNucleo.params.periodo, "hoy");
  assert.equal(control.snapshot().filtrosPendientes, true);
});

test("6. pulsar Actualizar consulta con los filtros seleccionados", async () => {
  const { control, llamadas } = sesion();
  await control.abrirMetricas();
  await control.seleccionarFiltros({ periodo: "hoy", conexion_whatsapp_id: "linea-b" });
  await control.actualizar();
  assert.equal(llamadas.nucleo.length, 2);
  assert.deepEqual(llamadas.nucleo[1], { periodo: "hoy", conexion_whatsapp_id: "linea-b" });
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
  assert.equal(panel.includes("\"abrir\""), true);
  assert.equal(panel.includes("CACHE_VISUAL_VENTAS_ANUNCIOS_DECIDE_LECTURA"), true);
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

test("15. el periodo actualiza y la línea no mezcla hasta Actualizar", async () => {
  const { control } = sesion();
  await control.abrirMetricas();
  await control.seleccionarFiltros({ periodo: "ayer" });
  const trasPeriodo = control.snapshot();
  assert.equal(trasPeriodo.datosNucleo.params.periodo, "ayer");
  assert.equal(trasPeriodo.aplicados.periodo, "ayer");
  await control.seleccionarFiltros({ periodo: "ayer", conexion_whatsapp_id: "linea-z" });
  const pendiente = control.snapshot();
  assert.equal(pendiente.datosNucleo.params.periodo, "ayer");
  assert.equal(pendiente.aplicados.conexion_whatsapp_id, undefined);
  assert.equal(filtrosPendientesDeConsulta(pendiente.seleccionados, pendiente.aplicados), true);
  await control.actualizar();
  const actual = control.snapshot();
  assert.equal(actual.datosNucleo.params.conexion_whatsapp_id, "linea-z");
  assert.equal(actual.filtrosPendientes, false);
});

test("16. la opción 90 días no está en los periodos rápidos y el calendario admite más de 90 días", () => {
  const formato = readFileSync(join(root, "format.js"), "utf8");
  assert.equal(formato.includes('{ id: "90d"'), false);
  assert.equal(formato.includes('{ id: "hoy", label: "Hoy" }'), true);
  assert.equal(formato.includes('{ id: "ayer", label: "Ayer" }'), true);
  assert.equal(formato.includes('{ id: "7d", label: "7 días" }'), true);
  assert.equal(formato.includes('{ id: "30d", label: "30 días" }'), true);
  const inicio = Date.UTC(2026, 0, 1);
  const fin = Date.UTC(2026, 4, 1);
  const days = Math.floor((fin - inicio) / 86400000) + 1;
  assert.equal(days > 90, true);
  assert.equal(formato.includes("CUSTOM_RANGE_MAX_DAYS = 365"), true);
});

test("18. el periodo automático conserva la línea y el flujo ya aplicados", async () => {
  assert.deepEqual(
    paramsPeriodoConFiltrosAplicados(
      { periodo: "ayer", conexion_whatsapp_id: "linea-b", flujo_id: "flujo-z" },
      { periodo: "hoy", conexion_whatsapp_id: "linea-a", flujo_id: "flujo-9" }
    ),
    { periodo: "ayer", conexion_whatsapp_id: "linea-a", flujo_id: "flujo-9" }
  );
  assert.deepEqual(
    paramsPeriodoConFiltrosAplicados(
      { periodo: "ayer", conexion_whatsapp_id: "linea-b", flujo_id: "flujo-z" },
      null,
      { periodo: "hoy", conexion_whatsapp_id: "linea-inicial" }
    ),
    { periodo: "ayer", conexion_whatsapp_id: "linea-inicial" }
  );

  const { control, llamadas } = sesion();
  await control.abrirMetricas();
  await control.seleccionarFiltros({
    periodo: "hoy",
    conexion_whatsapp_id: "linea-a",
    flujo_id: "flujo-9",
  });
  await control.actualizar();
  assert.equal(llamadas.nucleo.length, 2);

  await control.seleccionarFiltros({
    periodo: "hoy",
    conexion_whatsapp_id: "linea-b",
    flujo_id: "flujo-9",
  });
  await control.seleccionarFiltros({
    periodo: "ayer",
    conexion_whatsapp_id: "linea-b",
    flujo_id: "flujo-9",
  });
  assert.equal(llamadas.nucleo.length, 3);
  assert.deepEqual(llamadas.nucleo[2], {
    periodo: "ayer",
    conexion_whatsapp_id: "linea-a",
    flujo_id: "flujo-9",
  });
  assert.equal(control.snapshot().filtrosPendientes, true);
  assert.equal(control.snapshot().aplicados.conexion_whatsapp_id, "linea-a");

  await control.seleccionarFiltros({
    periodo: "ayer",
    conexion_whatsapp_id: "linea-b",
    flujo_id: "flujo-z",
  });
  await control.seleccionarFiltros({
    periodo: "7d",
    conexion_whatsapp_id: "linea-b",
    flujo_id: "flujo-z",
  });
  assert.equal(llamadas.nucleo.length, 4);
  assert.deepEqual(llamadas.nucleo[3], {
    periodo: "7d",
    conexion_whatsapp_id: "linea-a",
    flujo_id: "flujo-9",
  });
  assert.equal(control.snapshot().seleccionados.conexion_whatsapp_id, "linea-b");
  assert.equal(control.snapshot().seleccionados.flujo_id, "flujo-z");
  assert.equal(control.snapshot().filtrosPendientes, true);

  await control.actualizar();
  assert.equal(llamadas.nucleo.length, 5);
  assert.deepEqual(llamadas.nucleo[4], {
    periodo: "7d",
    conexion_whatsapp_id: "linea-b",
    flujo_id: "flujo-z",
  });
  assert.equal(control.snapshot().filtrosPendientes, false);
});

test("20. sin consulta exitosa el periodo usa los filtros de la primera consulta", async () => {
  let fallar = true;
  const llamadas = [];
  const control = crearSesionActualizacionManual({
    consultarNucleo: async (params) => {
      llamadas.push(params);
      if (fallar) throw new Error("fallo inicial");
      return { params };
    },
    consultarVentas: async (params) => ({ ok: true, params }),
  });
  await control.abrirMetricas();
  assert.equal(control.snapshot().aplicados, null);
  assert.deepEqual(control.snapshot().consultaInicial, { periodo: "hoy" });
  fallar = false;
  await control.seleccionarFiltros({
    periodo: "hoy",
    conexion_whatsapp_id: "linea-b",
    flujo_id: "flujo-z",
  });
  await control.seleccionarFiltros({
    periodo: "ayer",
    conexion_whatsapp_id: "linea-b",
    flujo_id: "flujo-z",
  });
  assert.equal(llamadas.length, 2);
  assert.deepEqual(llamadas[1], { periodo: "ayer" });
  assert.equal(control.snapshot().aplicados.periodo, "ayer");
  assert.equal(control.snapshot().aplicados.conexion_whatsapp_id, undefined);
  await control.actualizar();
  assert.deepEqual(llamadas[2], {
    periodo: "ayer",
    conexion_whatsapp_id: "linea-b",
    flujo_id: "flujo-z",
  });
});

test("19. Ventas por Anuncios abierta usa los filtros aplicados al cambiar el periodo", async () => {
  const { control, llamadas } = sesion();
  await control.abrirMetricas();
  await control.seleccionarFiltros({
    periodo: "hoy",
    conexion_whatsapp_id: "linea-a",
  });
  await control.actualizar();
  await control.abrirVentas();
  assert.equal(llamadas.ventas.length, 1);
  assert.equal(llamadas.ventas[0].conexion_whatsapp_id, "linea-a");

  await control.seleccionarFiltros({
    periodo: "hoy",
    conexion_whatsapp_id: "linea-b",
  });
  await control.seleccionarFiltros({
    periodo: "30d",
    conexion_whatsapp_id: "linea-b",
  });
  assert.equal(llamadas.nucleo.length, 3);
  assert.equal(llamadas.ventas.length, 2);
  assert.deepEqual(llamadas.ventas[1], {
    periodo: "30d",
    conexion_whatsapp_id: "linea-a",
  });
  assert.equal(control.snapshot().filtrosPendientes, true);

  await control.actualizar();
  assert.equal(llamadas.ventas.length, 3);
  assert.deepEqual(llamadas.ventas[2], {
    periodo: "30d",
    conexion_whatsapp_id: "linea-b",
  });
});

test("21. fechas custom de Premium usan hora local y Métricas usa America/La_Paz", () => {
  const formato = readFileSync(join(root, "format.js"), "utf8");
  assert.equal(formato.includes("export function dateInputToDesdeIso(yyyyMmDd)"), true);
  assert.equal(formato.includes("return new Date(y, m - 1, d, 0, 0, 0, 0).toISOString();"), true);
  assert.equal(formato.includes("return new Date(y, m - 1, d, 23, 59, 59, 999).toISOString();"), true);
  assert.equal(formato.includes("params.desde = dateInputToDesdeIso(customRange.desde);"), true);
  assert.equal(formato.includes("params.desde = dateInputToDesdeIsoMetricas(customRange.desde);"), true);
  assert.equal(formato.includes("export function dateInputToDesdeIsoMetricas(yyyyMmDd)"), true);
  assert.equal(formato.includes('{ id: "90d"'), false);
});

test("17. no hay setInterval en la actualización de Métricas", () => {
  const fuentes = [
    leer("../Metricas.jsx"),
    leer("./useMetricas.js"),
    leer("./useRevenueBreakdown.js"),
    leer("./MetricasPeriodoSelector.jsx"),
    leer("./ventasAnuncios/VentasPorAnunciosPanel.jsx"),
    leer("./cargaManual.js"),
  ];
  for (const fuente of fuentes) {
    assert.equal(fuente.includes("setInterval"), false);
  }
});
