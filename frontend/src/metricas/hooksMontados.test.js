import assert from "node:assert/strict";
import test, { after, before, beforeEach } from "node:test";
import {
  buscarBoton,
  buscarTodos,
  crearCargadorVite,
  instalarDomMinimo,
  respuestaJson,
  textoDe,
  urlDe,
} from "./montajePruebas.js";
import { createRequire } from "node:module";
import { describirFiltrosMetricas } from "./cargaManual.js";

const require = createRequire(import.meta.url);

function dateInputToDesdeIso(yyyyMmDd) {
  const [y, m, d] = String(yyyyMmDd).split("-").map(Number);
  return new Date(y, m - 1, d, 0, 0, 0, 0).toISOString();
}

function dateInputToHastaIso(yyyyMmDd) {
  const [y, m, d] = String(yyyyMmDd).split("-").map(Number);
  return new Date(y, m - 1, d, 23, 59, 59, 999).toISOString();
}

instalarDomMinimo();

const LINEA = { id: "linea-1", nombre: "Línea Uno", activo: true };
const FLUJO = { id: "flujo-9", nombre: "Campaña Nueve", conexion_whatsapp_id: LINEA.id };

let cargador;
let React;
let createRoot;
let act;
let Metricas;
let useMetricas;
let useMetaAdsStatus;
let useMetaAdsInsights;
let useMetaAdsCampaigns;
let VentasPorAnunciosSection;
let SocketProvider;
let resetMetricasQueryCacheForTests;

const red = {
  llamadas: [],
  resumenFalla: false,
  leads: 4,
  statusGate: null,
  statusConectado: true,
  insightsGate: null,
};

function contar(fragmento) {
  return red.llamadas.filter((url) => url.includes(fragmento)).length;
}

function urls(fragmento) {
  return red.llamadas.filter((url) => url.includes(fragmento));
}

async function esperar(predicado, mensaje, limite = 2500) {
  const inicio = Date.now();
  while (Date.now() - inicio < limite) {
    if (predicado()) return;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
  }
  throw new Error(mensaje);
}

function instalarFetch() {
  globalThis.fetch = async (input) => {
    const url = urlDe(input);
    red.llamadas.push(url);
    if (url.includes("/api/inbox/conexiones")) {
      return respuestaJson({ conexiones: [LINEA] });
    }
    if (url.includes("/api/metricas/flujos-lista")) {
      return respuestaJson({ flujos: [FLUJO] });
    }
    if (url.includes("/api/metricas/resumen")) {
      if (red.resumenFalla) return respuestaJson({ error: "fallo resumen" }, 500);
      return respuestaJson({
        kpis: { leads: red.leads, ventas: 1, ingresos: 10, moneda: "BOB" },
        salud: { score: 70, label: "Embudo saludable" },
      });
    }
    if (url.includes("/api/metricas/ventas-anuncios")) {
      return respuestaJson({
        ok: true,
        leidoEn: "2026-12-23T18:00:00.000Z",
        kpis: { leadsUnicos: 2, ventas: 1, ingresosPorMoneda: [] },
        origenes: [],
      });
    }
    if (url.includes("/api/meta-ads/status")) {
      if (red.statusGate) await red.statusGate;
      return respuestaJson({ ads: { conectado: red.statusConectado } });
    }
    if (url.includes("/api/meta-ads/campaigns")) {
      return respuestaJson({ campaigns: [{ id: "camp-1", name: "Campaña Meta" }] });
    }
    if (url.includes("/api/meta-ads/insights")) {
      if (red.insightsGate) await red.insightsGate;
      return respuestaJson({ cached: true, metrics: { spend: 1 } });
    }
    if (url.includes("/api/metricas/revenue-breakdown")) {
      return respuestaJson({ ok: true });
    }
    throw new Error(`fetch no simulado: ${url}`);
  };
}

async function montar(elemento) {
  const contenedor = document.createElement("div");
  document.body.appendChild(contenedor);
  const root = createRoot(contenedor);
  await act(async () => {
    root.render(elemento);
  });
  return {
    contenedor,
    async actualizar(siguiente) {
      await act(async () => {
        root.render(siguiente);
      });
    },
    async desmontar() {
      await act(async () => {
        root.unmount();
      });
      contenedor.parentNode?.removeChild(contenedor);
    },
  };
}

async function montarMetricas() {
  return montar(
    React.createElement(SocketProvider, null, React.createElement(Metricas))
  );
}

async function esperarMetricasListas(vista) {
  await esperar(
    () => Boolean(buscarBoton(vista.contenedor, "Actualizar")) && textoDe(vista.contenedor).includes("Última consulta exitosa"),
    "Métricas no terminó la consulta inicial"
  );
}

before(async () => {
  cargador = await crearCargadorVite();
  React = require("react");
  ({ createRoot } = require("react-dom/client"));
  ({ act } = React);
  ({ default: Metricas } = await cargador.load("/src/Metricas.jsx"));
  ({ useMetricas } = await cargador.load("/src/metricas/useMetricas.js"));
  ({ useMetaAdsStatus } = await cargador.load("/src/metricas/useMetaAdsStatus.js"));
  ({ useMetaAdsInsights } = await cargador.load("/src/metricas/useMetaAdsInsights.js"));
  ({ useMetaAdsCampaigns } = await cargador.load("/src/metricas/useMetaAdsCampaigns.js"));
  ({ default: VentasPorAnunciosSection } = await cargador.load(
    "/src/metricas/ventasAnuncios/VentasPorAnunciosSection.jsx"
  ));
  ({ SocketProvider } = await cargador.load("/src/context/SocketProvider.jsx"));
  ({ resetMetricasQueryCacheForTests } = await cargador.load("/src/metricas/metricasQueryCache.js"));
});

after(async () => {
  await cargador?.close();
});

beforeEach(() => {
  red.llamadas = [];
  red.resumenFalla = false;
  red.leads = 4;
  red.statusGate = null;
  red.statusConectado = true;
  red.insightsGate = null;
  localStorage.clear();
  resetMetricasQueryCacheForTests?.();
  instalarFetch();
});

test("describir filtros incluye periodo, rango, línea y flujo", () => {
  const contexto = {
    etiquetaLinea: () => "Línea Uno",
    nombreFlujo: () => "Campaña Nueve",
  };
  assert.equal(
    describirFiltrosMetricas({ periodo: "hoy" }, contexto),
    "Hoy · Todas las líneas · Todos los flujos"
  );
  const desde = dateInputToDesdeIso("2026-12-01");
  const hasta = dateInputToHastaIso("2026-12-10");
  assert.equal(
    describirFiltrosMetricas(
      {
        periodo: "custom",
        desde,
        hasta,
        conexion_whatsapp_id: LINEA.id,
        flujo_id: FLUJO.id,
      },
      contexto
    ),
    "01/12/2026 → 10/12/2026 · Línea Uno · Campaña Nueve"
  );
});

test("cambiar rango personalizado no consulta y distingue filtros seleccionados", async () => {
  const vista = await montarMetricas();
  try {
    await esperarMetricasListas(vista);
    const resumenInicial = contar("/api/metricas/resumen");
    const abrir = buscarTodos(
      vista.contenedor,
      (node) => node.tagName === "BUTTON" && node.getAttribute("aria-label") === "Rango personalizado"
    )[0];
    await act(async () => {
      abrir.click();
    });
    const inputs = buscarTodos(vista.contenedor, (node) => node.tagName === "INPUT");
    assert.equal(inputs.length >= 2, true);
    await act(async () => {
      inputs[0].value = "2026-12-01";
      inputs[0].dispatchEvent({
        type: "input",
        target: inputs[0],
        bubbles: true,
        preventDefault() {},
        stopPropagation() {},
      });
      inputs[1].value = "2026-12-10";
      inputs[1].dispatchEvent({
        type: "input",
        target: inputs[1],
        bubbles: true,
        preventDefault() {},
        stopPropagation() {},
      });
    });
    await act(async () => {
      buscarBoton(vista.contenedor, "Aplicar").click();
    });
    await esperar(
      () => textoDe(vista.contenedor).includes("Rango seleccionado"),
      "No apareció el rango seleccionado"
    );
    const texto = textoDe(vista.contenedor);
    assert.equal(contar("/api/metricas/resumen"), resumenInicial);
    assert.equal(texto.includes("Filtros seleccionados:"), true);
    assert.equal(texto.includes("Última consulta exitosa: Hoy"), true);
    assert.equal(texto.includes("Los datos visibles pertenecen a la última consulta"), true);
    assert.equal(texto.includes("Datos del rango:"), false);
    assert.equal(texto.includes("Última consulta: Hoy"), true);
  } finally {
    await vista.desmontar();
  }
});

test("cambiar flujo no consulta y queda identificado como seleccionado", async () => {
  const vista = await montarMetricas();
  try {
    await esperarMetricasListas(vista);
    await act(async () => {
      buscarBoton(vista.contenedor, "Línea Uno").click();
    });
    const resumenTrasLinea = contar("/api/metricas/resumen");
    await act(async () => {
      buscarBoton(vista.contenedor, "Todos los flujos").click();
    });
    await act(async () => {
      buscarBoton(vista.contenedor, "Campaña Nueve").click();
    });
    await esperar(
      () => textoDe(vista.contenedor).includes("Campaña Nueve"),
      "El flujo seleccionado no se mostró"
    );
    const texto = textoDe(vista.contenedor);
    assert.equal(contar("/api/metricas/resumen"), resumenTrasLinea);
    assert.equal(texto.includes("Filtros seleccionados:") && texto.includes("Campaña Nueve"), true);
    assert.equal(texto.includes("Última consulta exitosa: Hoy · Todas las líneas · Todos los flujos"), true);
    assert.equal(texto.includes("Los datos visibles pertenecen a la última consulta"), true);
  } finally {
    await vista.desmontar();
  }
});

test("Actualizar exitoso aplica los filtros seleccionados y conserva datos si falla", async () => {
  const vista = await montarMetricas();
  try {
    await esperarMetricasListas(vista);
    await act(async () => {
      buscarBoton(vista.contenedor, "30d").click();
    });
    assert.equal(textoDe(vista.contenedor).includes("Leads") || textoDe(vista.contenedor).includes("4"), true);
    const leadsAntes = textoDe(vista.contenedor);
    assert.equal(leadsAntes.includes("4"), true);

    red.leads = 9;
    await act(async () => {
      buscarBoton(vista.contenedor, "Actualizar").click();
    });
    await esperar(
      () => textoDe(vista.contenedor).includes("Última consulta exitosa: 30 días"),
      "La consulta exitosa no actualizó los filtros aplicados"
    );
    assert.equal(textoDe(vista.contenedor).includes("Los datos visibles pertenecen a la última consulta"), false);
    assert.equal(urls("/api/metricas/resumen").at(-1).includes("periodo=30d"), true);
    assert.equal(textoDe(vista.contenedor).includes("9"), true);

    await act(async () => {
      buscarBoton(vista.contenedor, "Ayer").click();
    });
    red.resumenFalla = true;
    await act(async () => {
      buscarBoton(vista.contenedor, "Actualizar").click();
    });
    await esperar(
      () => textoDe(vista.contenedor).includes("No se pudieron cargar los indicadores") || textoDe(vista.contenedor).includes("fallo resumen"),
      "No apareció el error de actualización"
    );
    const texto = textoDe(vista.contenedor);
    assert.equal(texto.includes("9"), true);
    assert.equal(texto.includes("Última consulta exitosa: 30 días"), true);
    assert.equal(texto.includes("Filtros seleccionados: Ayer"), true);
    assert.equal(texto.includes("Los datos visibles pertenecen a la última consulta"), true);
  } finally {
    await vista.desmontar();
  }
});

test("useMetricas no consulta al cambiar filtros y Actualizar usa los actuales", async () => {
  const estado = { actual: null };
  function Harness({ periodo, flujoId, conexion, customRange = null }) {
    estado.actual = useMetricas(
      periodo,
      flujoId,
      conexion,
      false,
      {
        embudoReal: true,
        heatmapHorario: true,
        metricasPorFlujo: true,
      },
      customRange
    );
    return React.createElement("div", null, estado.actual.consultaAplicada ? "listo" : "cargando");
  }

  const vista = await montar(
    React.createElement(
      SocketProvider,
      null,
      React.createElement(Harness, { periodo: "hoy", flujoId: "", conexion: LINEA.id })
    )
  );
  try {
    await esperar(() => estado.actual?.consultaAplicada?.periodo === "hoy", "carga inicial de useMetricas");
    const iniciales = contar("/api/metricas/resumen");
    await vista.actualizar(
      React.createElement(
        SocketProvider,
        null,
        React.createElement(Harness, {
          periodo: "custom",
          flujoId: FLUJO.id,
          conexion: LINEA.id,
          customRange: { desde: "2026-12-01", hasta: "2026-12-10" },
        })
      )
    );
    assert.equal(contar("/api/metricas/resumen"), iniciales);
    assert.equal(estado.actual.filtrosPendientes, true);
    assert.equal(estado.actual.consultaAplicada.periodo, "hoy");
    assert.equal(estado.actual.paramsSeleccionados.periodo, "custom");

    await vista.actualizar(
      React.createElement(
        SocketProvider,
        null,
        React.createElement(Harness, {
          periodo: "ayer",
          flujoId: FLUJO.id,
          conexion: LINEA.id,
        })
      )
    );
    assert.equal(contar("/api/metricas/resumen"), iniciales);
    assert.equal(estado.actual.filtrosPendientes, true);
    assert.equal(estado.actual.consultaAplicada.periodo, "hoy");
    assert.equal(estado.actual.paramsSeleccionados.flujo_id, FLUJO.id);

    await act(async () => {
      await estado.actual.reload();
    });
    await esperar(() => estado.actual.consultaAplicada?.periodo === "ayer", "reload no aplicó ayer");
    assert.equal(contar("/api/metricas/resumen"), iniciales + 1);
    assert.equal(urls("/api/metricas/resumen").at(-1).includes(`flujo_id=${FLUJO.id}`), true);
    assert.equal(estado.actual.filtrosPendientes, false);
  } finally {
    await vista.desmontar();
  }
});

test("Actualizar durante la carga conserva los datos anteriores", async () => {
  let liberar;
  const puerta = new Promise((resolve) => {
    liberar = resolve;
  });
  const fetchBase = globalThis.fetch;
  let resumenes = 0;
  globalThis.fetch = async (input, init) => {
    const url = urlDe(input);
    if (url.includes("/api/metricas/resumen")) {
      resumenes += 1;
      if (resumenes > 1) await puerta;
    }
    return fetchBase(input, init);
  };

  const estado = { actual: null };
  function Harness() {
    estado.actual = useMetricas("hoy", "", LINEA.id, false, {
      embudoReal: true,
      heatmapHorario: true,
      metricasPorFlujo: true,
    });
    return React.createElement("div", null, String(estado.actual.resumen?.kpis?.leads ?? ""));
  }
  const vista = await montar(React.createElement(SocketProvider, null, React.createElement(Harness)));
  try {
    await esperar(() => estado.actual?.resumen?.kpis?.leads === 4, "sin datos iniciales");
    red.leads = 11;
    let recarga;
    await act(async () => {
      recarga = estado.actual.reload();
    });
    await esperar(() => estado.actual.pending.resumen === true, "la recarga no quedó pendiente");
    assert.equal(estado.actual.resumen.kpis.leads, 4);
    liberar();
    await act(async () => {
      await recarga;
    });
    await esperar(() => estado.actual.resumen?.kpis?.leads === 11, "no llegaron los datos nuevos");
  } finally {
    await vista.desmontar();
  }
});

test("pulsar Actualizar dos veces no duplica la consulta en vuelo", async () => {
  let liberar;
  const puerta = new Promise((resolve) => {
    liberar = resolve;
  });
  const fetchBase = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = urlDe(input);
    if (url.includes("/api/metricas/resumen") && contar("/api/metricas/resumen") >= 1) {
      red.llamadas.push(url);
      await puerta;
      return respuestaJson({
        kpis: { leads: 4, ventas: 1, ingresos: 10, moneda: "BOB" },
        salud: { score: 70, label: "ok" },
      });
    }
    return fetchBase(input, init);
  };

  const estado = { actual: null };
  function Harness() {
    estado.actual = useMetricas("hoy", "", LINEA.id, false, {
      embudoReal: true,
      heatmapHorario: true,
      metricasPorFlujo: true,
    });
    return React.createElement("div", null, "hook");
  }
  const vista = await montar(React.createElement(SocketProvider, null, React.createElement(Harness)));
  try {
    await esperar(() => estado.actual?.consultaAplicada, "inicio");
    const antes = contar("/api/metricas/resumen");
    let primera;
    let segunda;
    await act(async () => {
      primera = estado.actual.reload();
      segunda = estado.actual.reload();
    });
    liberar();
    await act(async () => {
      await Promise.all([primera, segunda]);
    });
    assert.equal(contar("/api/metricas/resumen"), antes + 1);
  } finally {
    await vista.desmontar();
  }
});

test("Meta Ads termina de conectarse después de Actualizar y carga estado, campañas e insights una vez", async () => {
  let liberar;
  red.statusGate = new Promise((resolve) => {
    liberar = resolve;
  });
  const vista = await montarMetricas();
  try {
    await esperar(() => contar("/api/meta-ads/status") === 1, "no inició el estado Meta Ads");
    await esperarMetricasListas(vista);
    await act(async () => {
      buscarBoton(vista.contenedor, "Actualizar").click();
    });
    assert.equal(contar("/api/meta-ads/insights"), 0);
    assert.equal(contar("/api/meta-ads/campaigns"), 0);
    liberar();
    red.statusGate = null;
    await esperar(() => contar("/api/meta-ads/insights") === 1, "insights no cargó al conectar");
    await esperar(() => contar("/api/meta-ads/campaigns") === 1, "campañas no cargaron al conectar");
    assert.equal(contar("/api/meta-ads/status"), 1);
    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.equal(contar("/api/meta-ads/insights"), 1);
    assert.equal(contar("/api/meta-ads/campaigns"), 1);
    assert.equal(contar("/api/meta-ads/status"), 1);
  } finally {
    await vista.desmontar();
  }
});

test("Actualizar de Meta Ads usa el periodo seleccionado y no consulta al cambiarlo", async () => {
  const vista = await montarMetricas();
  try {
    await esperar(() => contar("/api/meta-ads/insights") === 1, "insights iniciales");
    const insightsInicial = urls("/api/meta-ads/insights")[0];
    assert.equal(insightsInicial.includes("periodo=7d"), true);
    await act(async () => {
      buscarBoton(vista.contenedor, "30d").click();
    });
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.equal(contar("/api/meta-ads/insights"), 1);
    await esperarMetricasListas(vista);
    await act(async () => {
      buscarBoton(vista.contenedor, "Actualizar").click();
    });
    await esperar(() => contar("/api/meta-ads/insights") === 2, "Actualizar no pidió insights");
    assert.equal(urls("/api/meta-ads/insights").at(-1).includes("periodo=30d"), true);
  } finally {
    await vista.desmontar();
  }
});

test("Ventas por Anuncios cerrada no consulta y abierta consulta una vez", async () => {
  const vista = await montarMetricas();
  try {
    await esperarMetricasListas(vista);
    assert.equal(contar("/api/metricas/ventas-anuncios"), 0);
    await act(async () => {
      buscarBoton(vista.contenedor, "Ventas por anuncios").click();
    });
    await esperar(() => contar("/api/metricas/ventas-anuncios") === 1, "abrir no consultó ventas");
    await act(async () => {
      buscarBoton(vista.contenedor, "Ventas por anuncios").click();
    });
    await act(async () => {
      buscarBoton(vista.contenedor, "Actualizar").click();
    });
    await esperar(() => contar("/api/metricas/resumen") >= 2, "Actualizar cerrado no recargó métricas");
    assert.equal(contar("/api/metricas/ventas-anuncios"), 1);

    await act(async () => {
      buscarBoton(vista.contenedor, "Ventas por anuncios").click();
    });
    await esperar(() => contar("/api/metricas/ventas-anuncios") === 2, "reabrir no consultó ventas");
    await esperarMetricasListas(vista);
    await act(async () => {
      buscarBoton(vista.contenedor, "Actualizar").click();
    });
    await esperar(() => contar("/api/metricas/ventas-anuncios") === 3, "Actualizar abierto no consultó ventas");
  } finally {
    await vista.desmontar();
  }
});

test("hooks Meta Ads montados esperan la conexión y no duplican la carga inicial", async () => {
  const estado = { status: null, insights: null, campaigns: null };
  function Harness({ conectado, periodo }) {
    estado.status = useMetaAdsStatus(LINEA.id, false);
    const adsConectado = Boolean(estado.status.status?.ads?.conectado) && conectado !== false;
    estado.insights = useMetaAdsInsights(periodo, LINEA.id, adsConectado && Boolean(estado.status.status?.ads?.conectado), false, "");
    estado.campaigns = useMetaAdsCampaigns(
      LINEA.id,
      Boolean(estado.status.status?.ads?.conectado),
      false
    );
    return React.createElement("div", null, estado.status.status ? "status" : "sin-status");
  }

  let liberar;
  red.statusGate = new Promise((resolve) => {
    liberar = resolve;
  });
  const vista = await montar(React.createElement(Harness, { conectado: true, periodo: "hoy" }));
  try {
    await esperar(() => contar("/api/meta-ads/status") === 1, "status inicial");
    await act(async () => {
      await estado.insights.reload();
      await estado.campaigns.reload();
    });
    assert.equal(contar("/api/meta-ads/insights"), 0);
    assert.equal(contar("/api/meta-ads/campaigns"), 0);
    liberar();
    red.statusGate = null;
    await esperar(() => contar("/api/meta-ads/insights") === 1, "insights tras conexión");
    await esperar(() => contar("/api/meta-ads/campaigns") === 1, "campañas tras conexión");
    await vista.actualizar(React.createElement(Harness, { conectado: true, periodo: "30d" }));
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(contar("/api/meta-ads/insights"), 1);
    await act(async () => {
      await estado.insights.reload();
    });
    assert.equal(urls("/api/meta-ads/insights").at(-1).includes("periodo=30d"), true);
    assert.equal(contar("/api/meta-ads/insights"), 2);
  } finally {
    await vista.desmontar();
  }
});
