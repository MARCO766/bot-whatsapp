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
let dateInputToDesdeIso;
let dateInputToHastaIso;
let dateInputToDesdeIsoMetricas;
let dateInputToHastaIsoMetricas;
let buildRevenueBreakdownParams;
let CALENDARIO_METRICAS_DEBOUNCE_MS;

const red = {
  llamadas: [],
  resumenFalla: false,
  leads: 4,
  statusGate: null,
  statusConectado: true,
  insightsGate: null,
  ventasFalla: false,
  ventasLeidoEn: "2026-12-23T18:00:00.000Z",
  resumenPorPeriodo: null,
};

function contar(fragmento) {
  return red.llamadas.filter((url) => url.includes(fragmento)).length;
}

function urls(fragmento) {
  return red.llamadas.filter((url) => url.includes(fragmento));
}

function urlDecodificada(url) {
  return decodeURIComponent(String(url || ""));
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
      const periodo = new URL(url, "http://metricas.prueba").searchParams.get("periodo");
      const leads = red.resumenPorPeriodo?.[periodo] ?? red.leads;
      return respuestaJson({
        kpis: { leads, ventas: 1, ingresos: 10, moneda: "BOB" },
        salud: { score: 70, label: "Embudo saludable" },
      });
    }
    if (url.includes("/api/metricas/ventas-anuncios")) {
      if (red.ventasFalla) return respuestaJson({ error: "fallo ventas" }, 500);
      return respuestaJson({
        ok: true,
        leidoEn: red.ventasLeidoEn,
        avisoOrigen: "Este panel cuenta solo leads de anuncios de Meta con ctwa_ad_id válido y las ventas atribuidas a esos anuncios.",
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
  ({
    dateInputToDesdeIso,
    dateInputToHastaIso,
    dateInputToDesdeIsoMetricas,
    dateInputToHastaIsoMetricas,
    buildRevenueBreakdownParams,
  } = await cargador.load("/src/metricas/format.js"));
  ({ CALENDARIO_METRICAS_DEBOUNCE_MS } = await cargador.load("/src/metricas/cargaManual.js"));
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
  red.ventasFalla = false;
  red.ventasLeidoEn = "2026-12-23T18:00:00.000Z";
  red.resumenPorPeriodo = null;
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
  const desde = dateInputToDesdeIsoMetricas("2026-12-01");
  const hasta = dateInputToHastaIsoMetricas("2026-12-10");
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

async function abrirCalendario(vista) {
  const abrir = buscarTodos(
    vista.contenedor,
    (node) => node.tagName === "BUTTON" && node.getAttribute("aria-label") === "Rango personalizado"
  )[0];
  await act(async () => {
    abrir.click();
  });
  return buscarTodos(vista.contenedor, (node) => node.tagName === "INPUT");
}

async function cambiarFecha(input, valor) {
  await act(async () => {
    input.value = valor;
    input.dispatchEvent({
      type: "input",
      target: input,
      bubbles: true,
      preventDefault() {},
      stopPropagation() {},
    });
    input.dispatchEvent({
      type: "change",
      target: input,
      bubbles: true,
      preventDefault() {},
      stopPropagation() {},
    });
  });
}

async function esperarCalendario() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, CALENDARIO_METRICAS_DEBOUNCE_MS + 40));
  });
}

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
      buscarBoton(vista.contenedor, "Línea Uno").click();
    });
    assert.equal(textoDe(vista.contenedor).includes("Leads") || textoDe(vista.contenedor).includes("4"), true);
    const leadsAntes = textoDe(vista.contenedor);
    assert.equal(leadsAntes.includes("4"), true);

    red.leads = 9;
    await act(async () => {
      buscarBoton(vista.contenedor, "Actualizar").click();
    });
    await esperar(
      () => textoDe(vista.contenedor).includes("Última consulta exitosa: Hoy · Línea Uno"),
      "La consulta exitosa no actualizó los filtros aplicados"
    );
    assert.equal(textoDe(vista.contenedor).includes("Los datos visibles pertenecen a la última consulta"), false);
    assert.equal(urls("/api/metricas/resumen").at(-1).includes("conexion_whatsapp_id=linea-1"), true);
    assert.equal(textoDe(vista.contenedor).includes("9"), true);

    await act(async () => {
      buscarBoton(vista.contenedor, "Ayer").click();
    });
    await esperar(
      () => urls("/api/metricas/resumen").at(-1).includes("periodo=ayer"),
      "Ayer no consultó"
    );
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
    assert.equal(texto.includes("Última consulta exitosa: Ayer · Línea Uno"), true);
    assert.equal(texto.includes("Filtros seleccionados: Ayer"), true);
  } finally {
    await vista.desmontar();
  }
});

test("useMetricas consulta al cambiar periodo y Actualizar usa los filtros actuales", async () => {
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
    await esperar(() => estado.actual.consultaAplicada?.periodo === "custom", "el rango no consultó");
    assert.equal(contar("/api/metricas/resumen"), iniciales + 1);
    assert.equal(estado.actual.consultaAplicada?.flujo_id, undefined);
    assert.equal(estado.actual.filtrosPendientes, true);
    assert.equal(urlDecodificada(urls("/api/metricas/resumen").at(-1)).includes("flujo_id="), false);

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
    await esperar(() => estado.actual.consultaAplicada?.periodo === "ayer", "ayer no consultó");
    assert.equal(contar("/api/metricas/resumen"), iniciales + 2);
    assert.equal(estado.actual.consultaAplicada?.flujo_id, undefined);
    assert.equal(estado.actual.filtrosPendientes, true);

    await vista.actualizar(
      React.createElement(
        SocketProvider,
        null,
        React.createElement(Harness, {
          periodo: "ayer",
          flujoId: "",
          conexion: "linea-2",
        })
      )
    );
    assert.equal(contar("/api/metricas/resumen"), iniciales + 2);
    assert.equal(estado.actual.filtrosPendientes, true);

    await act(async () => {
      await estado.actual.reload();
    });
    await esperar(
      () => estado.actual.consultaAplicada?.conexion_whatsapp_id === "linea-2",
      "reload no aplicó la línea"
    );
    assert.equal(contar("/api/metricas/resumen"), iniciales + 3);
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
      buscarBoton(vista.contenedor, "30 días").click();
    });
    await esperar(
      () => urls("/api/metricas/resumen").at(-1).includes("periodo=30d"),
      "30 días no consultó métricas"
    );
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

async function seleccionarPeriodoYEsperar(vista, etiqueta, periodoApi) {
  const antes = contar("/api/metricas/resumen");
  await act(async () => {
    buscarBoton(vista.contenedor, etiqueta).click();
  });
  await esperar(
    () =>
      contar("/api/metricas/resumen") === antes + 1 &&
      urls("/api/metricas/resumen").at(-1).includes(`periodo=${periodoApi}`) &&
      textoDe(vista.contenedor).includes("Última consulta exitosa:"),
    `${etiqueta} no generó una consulta`
  );
}

test("1. seleccionar Hoy genera una consulta", async () => {
  const vista = await montarMetricas();
  try {
    await esperarMetricasListas(vista);
    await seleccionarPeriodoYEsperar(vista, "Ayer", "ayer");
    await seleccionarPeriodoYEsperar(vista, "Hoy", "hoy");
    assert.equal(textoDe(vista.contenedor).includes("Última consulta exitosa: Hoy"), true);
  } finally {
    await vista.desmontar();
  }
});

test("2. seleccionar Ayer genera una consulta", async () => {
  const vista = await montarMetricas();
  try {
    await esperarMetricasListas(vista);
    await seleccionarPeriodoYEsperar(vista, "Ayer", "ayer");
    assert.equal(textoDe(vista.contenedor).includes("Última consulta exitosa: Ayer"), true);
  } finally {
    await vista.desmontar();
  }
});

test("3. seleccionar 7 días genera una consulta", async () => {
  const vista = await montarMetricas();
  try {
    await esperarMetricasListas(vista);
    await seleccionarPeriodoYEsperar(vista, "7 días", "7d");
    assert.equal(textoDe(vista.contenedor).includes("Última consulta exitosa: 7 días"), true);
  } finally {
    await vista.desmontar();
  }
});

test("4. seleccionar 30 días genera una consulta", async () => {
  const vista = await montarMetricas();
  try {
    await esperarMetricasListas(vista);
    await seleccionarPeriodoYEsperar(vista, "30 días", "30d");
    assert.equal(textoDe(vista.contenedor).includes("Última consulta exitosa: 30 días"), true);
  } finally {
    await vista.desmontar();
  }
});

test("5. la opción 90 días ya no aparece", async () => {
  const vista = await montarMetricas();
  try {
    await esperarMetricasListas(vista);
    assert.equal(buscarBoton(vista.contenedor, "90d"), null);
    assert.equal(buscarBoton(vista.contenedor, "90 días"), null);
    assert.equal(
      buscarTodos(vista.contenedor, (node) => node.tagName === "BUTTON" && textoDe(node).includes("90")).length,
      0
    );
  } finally {
    await vista.desmontar();
  }
});

test("6. el calendario permite rangos personalizados superiores a 90 días", async () => {
  const vista = await montarMetricas();
  try {
    await esperarMetricasListas(vista);
    const inputs = await abrirCalendario(vista);
    await cambiarFecha(inputs[0], "2026-01-01");
    await cambiarFecha(inputs[1], "2026-05-01");
    await esperarCalendario();
    await esperar(
      () => urls("/api/metricas/resumen").at(-1)?.includes("periodo=custom"),
      "el rango largo no consultó"
    );
    const ultima = urlDecodificada(urls("/api/metricas/resumen").at(-1));
    assert.equal(ultima.includes(dateInputToDesdeIsoMetricas("2026-01-01")), true);
    assert.equal(ultima.includes("2026-01-01T04:00:00.000Z"), true);
    assert.equal(ultima.includes("2026-05-02T03:59:59.999Z"), true);
    assert.equal(dateInputToHastaIsoMetricas("2026-05-01"), "2026-05-02T03:59:59.999Z");
  } finally {
    await vista.desmontar();
  }
});

test("7. seleccionar un día personalizado genera una consulta", async () => {
  const vista = await montarMetricas();
  try {
    await esperarMetricasListas(vista);
    const antes = contar("/api/metricas/resumen");
    const inputs = await abrirCalendario(vista);
    await cambiarFecha(inputs[0], "2026-12-05");
    await cambiarFecha(inputs[1], "2026-12-05");
    await esperarCalendario();
    await esperar(() => contar("/api/metricas/resumen") === antes + 1, "el día personalizado no consultó");
    const ultima = urlDecodificada(urls("/api/metricas/resumen").at(-1));
    assert.equal(ultima.includes("periodo=custom"), true);
    assert.equal(ultima.includes("2026-12-05T04:00:00.000Z"), true);
    assert.equal(ultima.includes("2026-12-06T03:59:59.999Z"), true);
  } finally {
    await vista.desmontar();
  }
});

test("8. completar un rango personalizado genera una consulta", async () => {
  const vista = await montarMetricas();
  try {
    await esperarMetricasListas(vista);
    const antes = contar("/api/metricas/resumen");
    const inputs = await abrirCalendario(vista);
    await cambiarFecha(inputs[0], "2026-12-01");
    await cambiarFecha(inputs[1], "2026-12-10");
    await esperarCalendario();
    await esperar(() => contar("/api/metricas/resumen") === antes + 1, "el rango completo no consultó");
    await esperar(
      () => textoDe(vista.contenedor).includes("Última consulta exitosa: 01/12/2026 → 10/12/2026"),
      "no aplicó el rango"
    );
    const ultima = urlDecodificada(urls("/api/metricas/resumen").at(-1));
    assert.equal(ultima.includes("2026-12-01T04:00:00.000Z"), true);
    assert.equal(ultima.includes("2026-12-11T03:59:59.999Z"), true);
  } finally {
    await vista.desmontar();
  }
});

test("9. una selección incompleta no genera consultas", async () => {
  const vista = await montarMetricas();
  try {
    await esperarMetricasListas(vista);
    const antes = contar("/api/metricas/resumen");
    const inputs = await abrirCalendario(vista);
    await cambiarFecha(inputs[1], "");
    await esperarCalendario();
    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.equal(contar("/api/metricas/resumen"), antes);
    assert.equal(textoDe(vista.contenedor).includes("Última consulta exitosa: Hoy"), true);
  } finally {
    await vista.desmontar();
  }
});

test("10. cambiar línea no genera consultas automáticas", async () => {
  const vista = await montarMetricas();
  try {
    await esperarMetricasListas(vista);
    const antes = contar("/api/metricas/resumen");
    await act(async () => {
      buscarBoton(vista.contenedor, "Línea Uno").click();
    });
    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.equal(contar("/api/metricas/resumen"), antes);
    assert.equal(textoDe(vista.contenedor).includes("Los datos visibles pertenecen a la última consulta"), true);
  } finally {
    await vista.desmontar();
  }
});

test("11. cambiar flujo no genera consultas automáticas", async () => {
  const vista = await montarMetricas();
  try {
    await esperarMetricasListas(vista);
    await act(async () => {
      buscarBoton(vista.contenedor, "Línea Uno").click();
    });
    const antes = contar("/api/metricas/resumen");
    await act(async () => {
      buscarBoton(vista.contenedor, "Todos los flujos").click();
    });
    await act(async () => {
      buscarBoton(vista.contenedor, "Campaña Nueve").click();
    });
    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.equal(contar("/api/metricas/resumen"), antes);
    assert.equal(textoDe(vista.contenedor).includes("Campaña Nueve"), true);
    assert.equal(textoDe(vista.contenedor).includes("Los datos visibles pertenecen a la última consulta"), true);
  } finally {
    await vista.desmontar();
  }
});

test("12. el botón Actualizar aplica los filtros seleccionados", async () => {
  const vista = await montarMetricas();
  try {
    await esperarMetricasListas(vista);
    await act(async () => {
      buscarBoton(vista.contenedor, "Línea Uno").click();
    });
    await act(async () => {
      buscarBoton(vista.contenedor, "Actualizar").click();
    });
    await esperar(
      () => textoDe(vista.contenedor).includes("Última consulta exitosa: Hoy · Línea Uno"),
      "Actualizar no aplicó la línea"
    );
    assert.equal(urls("/api/metricas/resumen").at(-1).includes("conexion_whatsapp_id=linea-1"), true);
  } finally {
    await vista.desmontar();
  }
});

test("13. Ventas por Anuncios se actualiza automáticamente cuando está abierta", async () => {
  const vista = await montarMetricas();
  try {
    await esperarMetricasListas(vista);
    await act(async () => {
      buscarBoton(vista.contenedor, "Ventas por anuncios").click();
    });
    await esperar(() => contar("/api/metricas/ventas-anuncios") === 1, "abrir no consultó ventas");
    await act(async () => {
      buscarBoton(vista.contenedor, "Ayer").click();
    });
    await esperar(() => contar("/api/metricas/ventas-anuncios") === 2, "ventas abierta no se actualizó");
    assert.equal(urls("/api/metricas/ventas-anuncios").at(-1).includes("periodo=ayer"), true);
  } finally {
    await vista.desmontar();
  }
});

test("14. Ventas por Anuncios no consulta cuando está cerrada", async () => {
  const vista = await montarMetricas();
  try {
    await esperarMetricasListas(vista);
    assert.equal(contar("/api/metricas/ventas-anuncios"), 0);
    await act(async () => {
      buscarBoton(vista.contenedor, "7 días").click();
    });
    await esperar(
      () => urls("/api/metricas/resumen").at(-1).includes("periodo=7d"),
      "7 días no consultó métricas"
    );
    assert.equal(contar("/api/metricas/ventas-anuncios"), 0);
  } finally {
    await vista.desmontar();
  }
});

test("15. las respuestas antiguas no sobrescriben las nuevas", async () => {
  const puertas = {};
  const fetchBase = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = urlDe(input);
    if (url.includes("/api/metricas/resumen")) {
      const periodo = new URL(url, "http://metricas.prueba").searchParams.get("periodo");
      if (periodo === "ayer" || periodo === "7d") {
        await new Promise((resolve) => {
          puertas[periodo] = resolve;
        });
      }
    }
    return fetchBase(input, init);
  };
  red.resumenPorPeriodo = { hoy: 4, ayer: 41, "7d": 43 };
  const vista = await montarMetricas();
  try {
    await esperarMetricasListas(vista);
    await act(async () => {
      buscarBoton(vista.contenedor, "Ayer").click();
    });
    await esperar(() => typeof puertas.ayer === "function", "ayer no quedó en vuelo");
    await act(async () => {
      buscarBoton(vista.contenedor, "7 días").click();
    });
    await esperar(() => typeof puertas["7d"] === "function", "7 días no quedó en vuelo");
    puertas.ayer();
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.equal(textoDe(vista.contenedor).includes("43"), false);
    assert.equal(textoDe(vista.contenedor).includes("41"), false);
    puertas["7d"]();
    await esperar(
      () => textoDe(vista.contenedor).includes("Última consulta exitosa: 7 días"),
      "no prevaleció 7 días"
    );
    assert.equal(textoDe(vista.contenedor).includes("43"), true);
    assert.equal(textoDe(vista.contenedor).includes("41"), false);
    assert.equal(textoDe(vista.contenedor).includes("Última consulta exitosa: Ayer"), false);
  } finally {
    await vista.desmontar();
  }
});

test("16. no existen consultas duplicadas innecesarias", async () => {
  const vista = await montarMetricas();
  try {
    await esperarMetricasListas(vista);
    const antes = contar("/api/metricas/resumen");
    await act(async () => {
      buscarBoton(vista.contenedor, "Hoy").click();
    });
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.equal(contar("/api/metricas/resumen"), antes);

    const inputs = await abrirCalendario(vista);
    await cambiarFecha(inputs[0], "2026-11-01");
    await cambiarFecha(inputs[1], "2026-11-03");
    await cambiarFecha(inputs[1], "2026-11-04");
    await esperarCalendario();
    await esperar(() => contar("/api/metricas/resumen") === antes + 1, "el calendario duplicó o no consultó");
    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.equal(contar("/api/metricas/resumen"), antes + 1);
    assert.equal(urlDecodificada(urls("/api/metricas/resumen").at(-1)).includes("2026-11-05T03:59:59.999Z"), true);
  } finally {
    await vista.desmontar();
  }
});

test("17. los errores conservan los datos anteriores", async () => {
  const vista = await montarMetricas();
  try {
    await esperarMetricasListas(vista);
    assert.equal(textoDe(vista.contenedor).includes("4"), true);
    red.resumenFalla = true;
    await act(async () => {
      buscarBoton(vista.contenedor, "Ayer").click();
    });
    await esperar(
      () => textoDe(vista.contenedor).includes("fallo resumen") || textoDe(vista.contenedor).includes("No se pudo actualizar"),
      "no apareció el error"
    );
    assert.equal(textoDe(vista.contenedor).includes("4"), true);
    assert.equal(textoDe(vista.contenedor).includes("Última consulta exitosa: Hoy"), true);
  } finally {
    await vista.desmontar();
  }
});

test("18. se conserva la hora de la última lectura exitosa", async () => {
  const vista = await montarMetricas();
  try {
    await esperarMetricasListas(vista);
    await act(async () => {
      buscarBoton(vista.contenedor, "Ventas por anuncios").click();
    });
    await esperar(
      () => textoDe(vista.contenedor).includes("Lectura completa:"),
      "no apareció la hora de lectura"
    );
    const hora = textoDe(vista.contenedor);
    red.ventasFalla = true;
    red.ventasLeidoEn = "2026-12-23T19:00:00.000Z";
    await act(async () => {
      buscarBoton(vista.contenedor, "Ayer").click();
    });
    await esperar(
      () => textoDe(vista.contenedor).includes("Se conservan los datos anteriores"),
      "ventas no conservó datos ante error"
    );
    const texto = textoDe(vista.contenedor);
    assert.equal(texto.includes("Última lectura completa:"), true);
    assert.equal(texto.includes("23/12/2026"), true);
    assert.equal(hora.includes("23/12/2026"), true);
  } finally {
    await vista.desmontar();
  }
});

test("19. no se reactivan las recargas por Socket.IO", async () => {
  const { readFileSync } = await import("node:fs");
  const { dirname, join } = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  const root = dirname(fileURLToPath(import.meta.url));
  const hook = readFileSync(join(root, "useMetricas.js"), "utf8");
  const revenue = readFileSync(join(root, "useRevenueBreakdown.js"), "utf8");
  const panel = readFileSync(join(root, "ventasAnuncios/VentasPorAnunciosPanel.jsx"), "utf8");
  assert.equal(hook.includes("RT.NUEVO_MENSAJE"), false);
  assert.equal(hook.includes("RT.METRICA_ACTUALIZADA"), false);
  assert.equal(revenue.includes("useSocketEvent"), false);
  assert.equal(panel.includes("useSocketEvent"), false);
  const vista = await montarMetricas();
  try {
    await esperarMetricasListas(vista);
    const antes = contar("/api/metricas/resumen");
    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.equal(contar("/api/metricas/resumen"), antes);
  } finally {
    await vista.desmontar();
  }
});

test("20. no se introduce polling", async () => {
  const { readFileSync } = await import("node:fs");
  const { dirname, join } = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  const root = dirname(fileURLToPath(import.meta.url));
  for (const archivo of [
    "../Metricas.jsx",
    "useMetricas.js",
    "useRevenueBreakdown.js",
    "MetricasPeriodoSelector.jsx",
    "ventasAnuncios/VentasPorAnunciosPanel.jsx",
    "cargaManual.js",
  ]) {
    assert.equal(readFileSync(join(root, archivo), "utf8").includes("setInterval"), false);
  }
  const vista = await montarMetricas();
  try {
    await esperarMetricasListas(vista);
    const antes = contar("/api/metricas/resumen");
    await new Promise((resolve) => setTimeout(resolve, 350));
    assert.equal(contar("/api/metricas/resumen"), antes);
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

async function clicFuera() {
  await act(async () => {
    document.dispatchEvent({
      type: "mousedown",
      target: document.body,
      bubbles: true,
      defaultPrevented: false,
      preventDefault() {},
      stopPropagation() {},
    });
  });
}

async function pulsarEscape() {
  await act(async () => {
    document.dispatchEvent({
      type: "keydown",
      key: "Escape",
      target: document.body,
      bubbles: true,
      defaultPrevented: false,
      preventDefault() {},
      stopPropagation() {},
    });
  });
}

test("corrección 1. abrir el calendario no consulta", async () => {
  const vista = await montarMetricas();
  try {
    await esperarMetricasListas(vista);
    const antes = contar("/api/metricas/resumen");
    await abrirCalendario(vista);
    await esperarCalendario();
    assert.equal(contar("/api/metricas/resumen"), antes);
    assert.equal(textoDe(vista.contenedor).includes("Última consulta exitosa: Hoy"), true);
  } finally {
    await vista.desmontar();
  }
});

test("corrección 2. hacer clic fuera sin cambiar fechas no consulta", async () => {
  const vista = await montarMetricas();
  try {
    await esperarMetricasListas(vista);
    const antes = contar("/api/metricas/resumen");
    await abrirCalendario(vista);
    await clicFuera();
    await esperarCalendario();
    assert.equal(contar("/api/metricas/resumen"), antes);
    assert.equal(textoDe(vista.contenedor).includes("Última consulta exitosa: Hoy"), true);
    assert.equal(textoDe(vista.contenedor).includes("Rango personalizado"), false);
  } finally {
    await vista.desmontar();
  }
});

test("corrección 3. seleccionar explícitamente un día consulta", async () => {
  const vista = await montarMetricas();
  try {
    await esperarMetricasListas(vista);
    const antes = contar("/api/metricas/resumen");
    const inputs = await abrirCalendario(vista);
    await cambiarFecha(inputs[0], "2026-12-08");
    await cambiarFecha(inputs[1], "2026-12-08");
    await esperarCalendario();
    await esperar(() => contar("/api/metricas/resumen") === antes + 1, "el día explícito no consultó");
    const ultima = urlDecodificada(urls("/api/metricas/resumen").at(-1));
    assert.equal(ultima.includes("2026-12-08T04:00:00.000Z"), true);
    assert.equal(ultima.includes("2026-12-09T03:59:59.999Z"), true);
  } finally {
    await vista.desmontar();
  }
});

test("corrección 4. completar un rango consulta", async () => {
  const vista = await montarMetricas();
  try {
    await esperarMetricasListas(vista);
    const antes = contar("/api/metricas/resumen");
    const inputs = await abrirCalendario(vista);
    await cambiarFecha(inputs[0], "2026-11-10");
    await cambiarFecha(inputs[1], "2026-11-12");
    await esperarCalendario();
    await esperar(() => contar("/api/metricas/resumen") === antes + 1, "el rango completo no consultó");
    await esperar(
      () => textoDe(vista.contenedor).includes("Última consulta exitosa: 10/11/2026 → 12/11/2026"),
      "el rango no quedó aplicado"
    );
  } finally {
    await vista.desmontar();
  }
});

test("corrección 5. un rango incompleto no consulta", async () => {
  const vista = await montarMetricas();
  try {
    await esperarMetricasListas(vista);
    const antes = contar("/api/metricas/resumen");
    const inputs = await abrirCalendario(vista);
    await cambiarFecha(inputs[0], "2026-12-01");
    await cambiarFecha(inputs[1], "");
    await esperarCalendario();
    await clicFuera();
    assert.equal(contar("/api/metricas/resumen"), antes);
    assert.equal(textoDe(vista.contenedor).includes("Última consulta exitosa: Hoy"), true);
  } finally {
    await vista.desmontar();
  }
});

test("corrección 6. cancelar descarta los cambios", async () => {
  const vista = await montarMetricas();
  try {
    await esperarMetricasListas(vista);
    const antes = contar("/api/metricas/resumen");
    const inputs = await abrirCalendario(vista);
    await cambiarFecha(inputs[0], "2026-10-01");
    await cambiarFecha(inputs[1], "2026-10-05");
    await act(async () => {
      buscarBoton(vista.contenedor, "Cancelar").click();
    });
    await esperarCalendario();
    assert.equal(contar("/api/metricas/resumen"), antes);
    assert.equal(textoDe(vista.contenedor).includes("Última consulta exitosa: Hoy"), true);
  } finally {
    await vista.desmontar();
  }
});

test("corrección 7. Escape descarta los cambios", async () => {
  const vista = await montarMetricas();
  try {
    await esperarMetricasListas(vista);
    const antes = contar("/api/metricas/resumen");
    const inputs = await abrirCalendario(vista);
    await cambiarFecha(inputs[0], "2026-10-02");
    await cambiarFecha(inputs[1], "2026-10-06");
    await pulsarEscape();
    await esperarCalendario();
    assert.equal(contar("/api/metricas/resumen"), antes);
    assert.equal(textoDe(vista.contenedor).includes("Última consulta exitosa: Hoy"), true);
    assert.equal(textoDe(vista.contenedor).includes("Rango personalizado"), false);
  } finally {
    await vista.desmontar();
  }
});

test("corrección 8. no hay consultas duplicadas", async () => {
  const vista = await montarMetricas();
  try {
    await esperarMetricasListas(vista);
    const antes = contar("/api/metricas/resumen");
    const inputs = await abrirCalendario(vista);
    await cambiarFecha(inputs[0], "2026-09-01");
    await cambiarFecha(inputs[1], "2026-09-02");
    await cambiarFecha(inputs[1], "2026-09-03");
    await esperarCalendario();
    await esperar(() => contar("/api/metricas/resumen") === antes + 1, "la selección duplicó o no consultó");
    await act(async () => {
      buscarBoton(vista.contenedor, "Aplicar")?.click();
    });
    await esperarCalendario();
    assert.equal(contar("/api/metricas/resumen"), antes + 1);
  } finally {
    await vista.desmontar();
  }
});

test("corrección 9. Ingresos Premium conserva su comportamiento anterior", async () => {
  const vista = await montarMetricas();
  try {
    await esperarMetricasListas(vista);
    assert.equal(contar("/api/metricas/revenue-breakdown"), 0);
    await act(async () => {
      buscarBoton(vista.contenedor, "Ingresos Premium").click();
    });
    await esperar(() => contar("/api/metricas/revenue-breakdown") === 1, "abrir Premium no consultó");
    await act(async () => {
      buscarBoton(vista.contenedor, "Ayer").click();
    });
    await esperar(
      () => urls("/api/metricas/resumen").at(-1).includes("periodo=ayer"),
      "Ayer no consultó métricas"
    );
    await new Promise((resolve) => setTimeout(resolve, 220));
    assert.equal(contar("/api/metricas/revenue-breakdown"), 1);
    await act(async () => {
      buscarBoton(vista.contenedor, "Actualizar").click();
    });
    await esperar(() => contar("/api/metricas/revenue-breakdown") === 2, "Actualizar no consultó Premium");
    assert.equal(urls("/api/metricas/revenue-breakdown").at(-1).includes("periodo=ayer"), true);
  } finally {
    await vista.desmontar();
  }
});

test("corrección 10. Meta Ads conserva su actualización manual", async () => {
  const vista = await montarMetricas();
  try {
    await esperar(() => contar("/api/meta-ads/insights") === 1, "insights iniciales");
    await esperarMetricasListas(vista);
    await act(async () => {
      buscarBoton(vista.contenedor, "7 días").click();
    });
    await esperar(
      () => urls("/api/metricas/resumen").at(-1).includes("periodo=7d"),
      "7 días no consultó métricas"
    );
    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.equal(contar("/api/meta-ads/insights"), 1);
    await act(async () => {
      buscarBoton(vista.contenedor, "Actualizar").click();
    });
    await esperar(() => contar("/api/meta-ads/insights") === 2, "Actualizar no pidió insights");
    assert.equal(urls("/api/meta-ads/insights").at(-1).includes("periodo=7d"), true);
  } finally {
    await vista.desmontar();
  }
});

test("periodo 1. seleccionar otra línea y cambiar el periodo conserva la línea aplicada", async () => {
  const vista = await montarMetricas();
  try {
    await esperarMetricasListas(vista);
    await act(async () => {
      buscarBoton(vista.contenedor, "Línea Uno").click();
    });
    const antes = contar("/api/metricas/resumen");
    await act(async () => {
      buscarBoton(vista.contenedor, "Ayer").click();
    });
    await esperar(
      () =>
        contar("/api/metricas/resumen") === antes + 1 &&
        urls("/api/metricas/resumen").at(-1).includes("periodo=ayer"),
      "Ayer no consultó con la línea pendiente"
    );
    const ultima = urls("/api/metricas/resumen").at(-1);
    assert.equal(ultima.includes("conexion_whatsapp_id=linea-1"), false);
    const texto = textoDe(vista.contenedor);
    assert.equal(texto.includes("Última consulta exitosa: Ayer · Todas las líneas"), true);
    assert.equal(texto.includes("Filtros seleccionados: Ayer · Línea Uno"), true);
    assert.equal(texto.includes("Los datos visibles pertenecen a la última consulta"), true);
  } finally {
    await vista.desmontar();
  }
});

test("periodo 2. seleccionar otro flujo y cambiar el periodo conserva el flujo aplicado", async () => {
  const vista = await montarMetricas();
  try {
    await esperarMetricasListas(vista);
    await act(async () => {
      buscarBoton(vista.contenedor, "Línea Uno").click();
    });
    await act(async () => {
      buscarBoton(vista.contenedor, "Actualizar").click();
    });
    await esperar(
      () => textoDe(vista.contenedor).includes("Última consulta exitosa: Hoy · Línea Uno"),
      "no aplicó la línea"
    );
    await act(async () => {
      buscarBoton(vista.contenedor, "Todos los flujos").click();
    });
    await act(async () => {
      buscarBoton(vista.contenedor, "Campaña Nueve").click();
    });
    const antes = contar("/api/metricas/resumen");
    await act(async () => {
      buscarBoton(vista.contenedor, "7 días").click();
    });
    await esperar(
      () =>
        contar("/api/metricas/resumen") === antes + 1 &&
        urls("/api/metricas/resumen").at(-1).includes("periodo=7d"),
      "7 días no consultó con el flujo pendiente"
    );
    const ultima = urls("/api/metricas/resumen").at(-1);
    assert.equal(ultima.includes("conexion_whatsapp_id=linea-1"), true);
    assert.equal(ultima.includes("flujo_id=flujo-9"), false);
    const texto = textoDe(vista.contenedor);
    assert.equal(texto.includes("Última consulta exitosa: 7 días · Línea Uno · Todos los flujos"), true);
    assert.equal(texto.includes("Filtros seleccionados: 7 días · Línea Uno · Campaña Nueve"), true);
    assert.equal(texto.includes("Los datos visibles pertenecen a la última consulta"), true);
  } finally {
    await vista.desmontar();
  }
});

test("periodo 3. cambiar línea y flujo deja ambos pendientes al cambiar el periodo", async () => {
  const vista = await montarMetricas();
  try {
    await esperarMetricasListas(vista);
    await act(async () => {
      buscarBoton(vista.contenedor, "Línea Uno").click();
    });
    await act(async () => {
      buscarBoton(vista.contenedor, "Todos los flujos").click();
    });
    await act(async () => {
      buscarBoton(vista.contenedor, "Campaña Nueve").click();
    });
    const antes = contar("/api/metricas/resumen");
    await act(async () => {
      buscarBoton(vista.contenedor, "30 días").click();
    });
    await esperar(
      () =>
        contar("/api/metricas/resumen") === antes + 1 &&
        urls("/api/metricas/resumen").at(-1).includes("periodo=30d"),
      "30 días no consultó"
    );
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.equal(contar("/api/metricas/resumen"), antes + 1);
    const ultima = urls("/api/metricas/resumen").at(-1);
    assert.equal(ultima.includes("conexion_whatsapp_id=linea-1"), false);
    assert.equal(ultima.includes("flujo_id=flujo-9"), false);
    const texto = textoDe(vista.contenedor);
    assert.equal(texto.includes("Última consulta exitosa: 30 días · Todas las líneas · Todos los flujos"), true);
    assert.equal(texto.includes("Filtros seleccionados: 30 días · Línea Uno · Campaña Nueve"), true);
    assert.equal(texto.includes("Los datos visibles pertenecen a la última consulta"), true);
  } finally {
    await vista.desmontar();
  }
});

test("periodo 4. Actualizar aplica línea, flujo y periodo juntos", async () => {
  const vista = await montarMetricas();
  try {
    await esperarMetricasListas(vista);
    await act(async () => {
      buscarBoton(vista.contenedor, "Línea Uno").click();
    });
    await act(async () => {
      buscarBoton(vista.contenedor, "Todos los flujos").click();
    });
    await act(async () => {
      buscarBoton(vista.contenedor, "Campaña Nueve").click();
    });
    await act(async () => {
      buscarBoton(vista.contenedor, "Ayer").click();
    });
    await esperar(
      () => textoDe(vista.contenedor).includes("Última consulta exitosa: Ayer · Todas las líneas"),
      "Ayer no conservó los filtros aplicados"
    );
    await act(async () => {
      buscarBoton(vista.contenedor, "Actualizar").click();
    });
    await esperar(
      () => textoDe(vista.contenedor).includes("Última consulta exitosa: Ayer · Línea Uno · Campaña Nueve"),
      "Actualizar no aplicó línea y flujo"
    );
    const ultima = urls("/api/metricas/resumen").at(-1);
    assert.equal(ultima.includes("periodo=ayer"), true);
    assert.equal(ultima.includes("conexion_whatsapp_id=linea-1"), true);
    assert.equal(ultima.includes("flujo_id=flujo-9"), true);
    assert.equal(textoDe(vista.contenedor).includes("Los datos visibles pertenecen a la última consulta"), false);
  } finally {
    await vista.desmontar();
  }
});

test("periodo 5. Ventas por Anuncios respeta los filtros aplicados al cambiar el periodo", async () => {
  const vista = await montarMetricas();
  try {
    await esperarMetricasListas(vista);
    await act(async () => {
      buscarBoton(vista.contenedor, "Línea Uno").click();
    });
    await act(async () => {
      buscarBoton(vista.contenedor, "Actualizar").click();
    });
    await esperar(
      () => textoDe(vista.contenedor).includes("Última consulta exitosa: Hoy · Línea Uno"),
      "no aplicó la línea"
    );
    await act(async () => {
      buscarBoton(vista.contenedor, "Ventas por anuncios").click();
    });
    await esperar(() => contar("/api/metricas/ventas-anuncios") === 1, "abrir no consultó ventas");
    assert.equal(urls("/api/metricas/ventas-anuncios").at(-1).includes("conexion_whatsapp_id=linea-1"), true);

    await act(async () => {
      buscarBoton(vista.contenedor, "Todas las líneas").click();
    });
    await act(async () => {
      buscarBoton(vista.contenedor, "Ayer").click();
    });
    await esperar(() => contar("/api/metricas/ventas-anuncios") === 2, "ventas no se actualizó con el periodo");
    const ultima = urls("/api/metricas/ventas-anuncios").at(-1);
    assert.equal(ultima.includes("periodo=ayer"), true);
    assert.equal(ultima.includes("conexion_whatsapp_id=linea-1"), true);
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.equal(contar("/api/metricas/ventas-anuncios"), 2);
    assert.equal(urls("/api/metricas/resumen").at(-1).includes("conexion_whatsapp_id=linea-1"), true);

    await act(async () => {
      buscarBoton(vista.contenedor, "Actualizar").click();
    });
    await esperar(() => contar("/api/metricas/ventas-anuncios") === 3, "Actualizar no aplicó la línea en ventas");
    assert.equal(urls("/api/metricas/ventas-anuncios").at(-1).includes("conexion_whatsapp_id="), false);
    assert.equal(urls("/api/metricas/ventas-anuncios").at(-1).includes("periodo=ayer"), true);
  } finally {
    await vista.desmontar();
  }
});

test("Actualizar envía flujo_id a Ventas por Anuncios y muestra el aviso de leads", async () => {
  const vista = await montarMetricas();
  try {
    await esperarMetricasListas(vista);
    await act(async () => {
      buscarBoton(vista.contenedor, "Línea Uno").click();
    });
    await act(async () => {
      buscarBoton(vista.contenedor, "Actualizar").click();
    });
    await esperar(
      () => textoDe(vista.contenedor).includes("Última consulta exitosa: Hoy · Línea Uno"),
      "no aplicó la línea"
    );
    await act(async () => {
      buscarBoton(vista.contenedor, "Ventas por anuncios").click();
    });
    await esperar(() => contar("/api/metricas/ventas-anuncios") === 1, "abrir no consultó ventas");
    assert.equal(urls("/api/metricas/ventas-anuncios").at(-1).includes("flujo_id="), false);
    assert.equal(textoDe(vista.contenedor).includes("aún no están atribuidas"), false);

    await act(async () => {
      buscarBoton(vista.contenedor, "Todos los flujos").click();
    });
    await act(async () => {
      buscarBoton(vista.contenedor, "Campaña Nueve").click();
    });
    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.equal(contar("/api/metricas/ventas-anuncios"), 1);
    assert.equal(
      textoDe(vista.contenedor).includes("Las ventas atribuidas corresponden al flujo seleccionado"),
      true
    );
    assert.equal(
      textoDe(vista.contenedor).includes("Los leads publicitarios corresponden a toda la conexión WhatsApp"),
      true
    );

    await act(async () => {
      buscarBoton(vista.contenedor, "Actualizar").click();
    });
    await esperar(() => contar("/api/metricas/ventas-anuncios") === 2, "Actualizar no consultó ventas");
    const ultima = urlDecodificada(urls("/api/metricas/ventas-anuncios").at(-1));
    assert.equal(ultima.includes("flujo_id=flujo-9"), true);
    assert.equal(ultima.includes("conexion_whatsapp_id=linea-1"), true);
  } finally {
    await vista.desmontar();
  }
});

test("periodo 6. no hay consultas duplicadas ni respuestas antiguas al mezclar periodo y filtros", async () => {
  const puertas = {};
  let consultasAyer = 0;
  const fetchBase = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = urlDe(input);
    if (url.includes("/api/metricas/resumen")) {
      const periodo = new URL(url, "http://metricas.prueba").searchParams.get("periodo");
      if (periodo === "ayer") {
        consultasAyer += 1;
        red.llamadas.push(url);
        await new Promise((resolve) => {
          puertas.ayer = resolve;
        });
      }
    }
    return fetchBase(input, init);
  };
  red.resumenPorPeriodo = { hoy: 4, ayer: 41, "7d": 43 };
  const vista = await montarMetricas();
  try {
    await esperarMetricasListas(vista);
    await act(async () => {
      buscarBoton(vista.contenedor, "Línea Uno").click();
    });
    const antes = contar("/api/metricas/resumen");
    await act(async () => {
      buscarBoton(vista.contenedor, "Ayer").click();
    });
    await esperar(() => typeof puertas.ayer === "function", "ayer no quedó en vuelo");
    await act(async () => {
      buscarBoton(vista.contenedor, "Ayer").click();
    });
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.equal(consultasAyer, 1);
    assert.equal(contar("/api/metricas/resumen"), antes + 1);

    await act(async () => {
      buscarBoton(vista.contenedor, "7 días").click();
    });
    await esperar(
      () => urls("/api/metricas/resumen").some((url) => url.includes("periodo=7d")),
      "7 días no consultó"
    );
    puertas.ayer();
    await esperar(
      () => textoDe(vista.contenedor).includes("Última consulta exitosa: 7 días"),
      "no prevaleció 7 días"
    );
    const texto = textoDe(vista.contenedor);
    assert.equal(texto.includes("43"), true);
    assert.equal(texto.includes("41"), false);
    assert.equal(texto.includes("Última consulta exitosa: Ayer"), false);
    assert.equal(
      urls("/api/metricas/resumen").filter((url) => url.includes("periodo=7d")).at(-1).includes("conexion_whatsapp_id=linea-1"),
      false
    );
    assert.equal(consultasAyer, 1);
    assert.equal(contar("/api/metricas/resumen"), antes + 3);
  } finally {
    await vista.desmontar();
  }
});

async function esperarPrimeraConsultaEnVuelo(vista) {
  await esperar(
    () => contar("/api/metricas/resumen") >= 1 && Boolean(buscarBoton(vista.contenedor, "Línea Uno")),
    "la primera consulta no quedó en vuelo"
  );
}

function retrasarPrimerResumen() {
  let liberar;
  const puerta = new Promise((resolve) => {
    liberar = resolve;
  });
  const fetchBase = globalThis.fetch;
  let primera = true;
  globalThis.fetch = async (input, init) => {
    const url = urlDe(input);
    if (url.includes("/api/metricas/resumen") && primera) {
      primera = false;
      red.llamadas.push(url);
      await puerta;
      return respuestaJson({
        kpis: { leads: 4, ventas: 1, ingresos: 10, moneda: "BOB" },
        salud: { score: 70, label: "Embudo saludable" },
      });
    }
    return fetchBase(input, init);
  };
  return () => liberar();
}

async function seleccionarLineaPendiente(vista) {
  await act(async () => {
    buscarBoton(vista.contenedor, "Línea Uno").click();
  });
}

async function seleccionarFlujoPendiente(vista) {
  await act(async () => {
    buscarBoton(vista.contenedor, "Todos los flujos").click();
  });
  await act(async () => {
    buscarBoton(vista.contenedor, "Campaña Nueve").click();
  });
}

test("inicial 1. consulta en vuelo, otra línea y cambio de periodo conserva la línea inicial", async () => {
  const liberar = retrasarPrimerResumen();
  red.resumenPorPeriodo = { hoy: 4, ayer: 41 };
  const vista = await montarMetricas();
  try {
    await esperarPrimeraConsultaEnVuelo(vista);
    const inicial = urls("/api/metricas/resumen")[0];
    assert.equal(inicial.includes("periodo=hoy"), true);
    assert.equal(inicial.includes("conexion_whatsapp_id="), false);
    await seleccionarLineaPendiente(vista);
    await act(async () => {
      buscarBoton(vista.contenedor, "Ayer").click();
    });
    await esperar(
      () => urls("/api/metricas/resumen").some((url) => url.includes("periodo=ayer")),
      "Ayer no consultó durante la carga inicial"
    );
    const ayer = urls("/api/metricas/resumen").filter((url) => url.includes("periodo=ayer")).at(-1);
    assert.equal(ayer.includes("conexion_whatsapp_id=linea-1"), false);
    liberar();
    await esperar(
      () => textoDe(vista.contenedor).includes("Última consulta exitosa: Ayer · Todas las líneas"),
      "la respuesta inicial tardía pisó el periodo nuevo"
    );
    assert.equal(textoDe(vista.contenedor).includes("41"), true);
    assert.equal(textoDe(vista.contenedor).includes("Filtros seleccionados: Ayer · Línea Uno"), true);
    await act(async () => {
      buscarBoton(vista.contenedor, "Actualizar").click();
    });
    await esperar(
      () => textoDe(vista.contenedor).includes("Última consulta exitosa: Ayer · Línea Uno"),
      "Actualizar no aplicó la línea pendiente tras la carga en vuelo"
    );
    assert.equal(urls("/api/metricas/resumen").at(-1).includes("conexion_whatsapp_id=linea-1"), true);
  } finally {
    liberar();
    await vista.desmontar();
  }
});

test("inicial 2. primera consulta fallida, otra línea y cambio de periodo conserva la línea inicial", async () => {
  red.resumenFalla = true;
  const vista = await montarMetricas();
  try {
    await esperar(
      () => textoDe(vista.contenedor).includes("No se pudieron cargar los indicadores") || textoDe(vista.contenedor).includes("fallo resumen"),
      "no apareció el fallo inicial"
    );
    const inicial = urls("/api/metricas/resumen")[0];
    assert.equal(inicial.includes("conexion_whatsapp_id="), false);
    red.resumenFalla = false;
    await seleccionarLineaPendiente(vista);
    await act(async () => {
      buscarBoton(vista.contenedor, "Ayer").click();
    });
    await esperar(
      () => urls("/api/metricas/resumen").some((url) => url.includes("periodo=ayer")),
      "Ayer no consultó tras el fallo inicial"
    );
    const ayer = urls("/api/metricas/resumen").filter((url) => url.includes("periodo=ayer")).at(-1);
    assert.equal(ayer.includes("conexion_whatsapp_id=linea-1"), false);
    await esperar(
      () => textoDe(vista.contenedor).includes("Última consulta exitosa: Ayer · Todas las líneas"),
      "Ayer no quedó como consulta exitosa"
    );
    await act(async () => {
      buscarBoton(vista.contenedor, "Actualizar").click();
    });
    await esperar(
      () => textoDe(vista.contenedor).includes("Última consulta exitosa: Ayer · Línea Uno"),
      "Actualizar no aplicó la línea pendiente"
    );
    assert.equal(urls("/api/metricas/resumen").at(-1).includes("conexion_whatsapp_id=linea-1"), true);
  } finally {
    await vista.desmontar();
  }
});

test("inicial 3. consulta en vuelo, otro flujo y cambio de periodo conserva el flujo inicial", async () => {
  localStorage.setItem("macbot_metricas_conexion", LINEA.id);
  const liberar = retrasarPrimerResumen();
  const vista = await montarMetricas();
  try {
    await esperar(
      () => contar("/api/metricas/resumen") >= 1 && Boolean(buscarBoton(vista.contenedor, "Todos los flujos")),
      "la primera consulta con línea guardada no quedó en vuelo"
    );
    const inicial = urls("/api/metricas/resumen")[0];
    assert.equal(inicial.includes("conexion_whatsapp_id=linea-1"), true);
    assert.equal(inicial.includes("flujo_id="), false);
    await seleccionarFlujoPendiente(vista);
    await act(async () => {
      buscarBoton(vista.contenedor, "7 días").click();
    });
    await esperar(
      () => urls("/api/metricas/resumen").some((url) => url.includes("periodo=7d")),
      "7 días no consultó con el flujo pendiente"
    );
    const siete = urls("/api/metricas/resumen").filter((url) => url.includes("periodo=7d")).at(-1);
    assert.equal(siete.includes("conexion_whatsapp_id=linea-1"), true);
    assert.equal(siete.includes("flujo_id=flujo-9"), false);
    liberar();
    await esperar(
      () => textoDe(vista.contenedor).includes("Última consulta exitosa: 7 días · Línea Uno · Todos los flujos"),
      "el flujo pendiente se aplicó durante la carga inicial"
    );
    await act(async () => {
      buscarBoton(vista.contenedor, "Actualizar").click();
    });
    await esperar(
      () => textoDe(vista.contenedor).includes("Última consulta exitosa: 7 días · Línea Uno · Campaña Nueve"),
      "Actualizar no aplicó el flujo pendiente tras la carga en vuelo"
    );
  } finally {
    liberar();
    await vista.desmontar();
  }
});

test("inicial 4. primera consulta fallida, otro flujo y cambio de periodo conserva el flujo inicial", async () => {
  localStorage.setItem("macbot_metricas_conexion", LINEA.id);
  red.resumenFalla = true;
  const vista = await montarMetricas();
  try {
    await esperar(
      () => contar("/api/metricas/resumen") >= 1 && (textoDe(vista.contenedor).includes("fallo resumen") || textoDe(vista.contenedor).includes("No se pudieron cargar los indicadores")),
      "no apareció el fallo inicial con línea guardada"
    );
    red.resumenFalla = false;
    await esperar(() => Boolean(buscarBoton(vista.contenedor, "Todos los flujos")), "no apareció el selector de flujo");
    await seleccionarFlujoPendiente(vista);
    await act(async () => {
      buscarBoton(vista.contenedor, "7 días").click();
    });
    await esperar(
      () => urls("/api/metricas/resumen").some((url) => url.includes("periodo=7d")),
      "7 días no consultó tras el fallo inicial"
    );
    const siete = urls("/api/metricas/resumen").filter((url) => url.includes("periodo=7d")).at(-1);
    assert.equal(siete.includes("conexion_whatsapp_id=linea-1"), true);
    assert.equal(siete.includes("flujo_id=flujo-9"), false);
    await esperar(
      () => textoDe(vista.contenedor).includes("Última consulta exitosa: 7 días · Línea Uno · Todos los flujos"),
      "el flujo pendiente se aplicó tras el fallo inicial"
    );
    await act(async () => {
      buscarBoton(vista.contenedor, "Actualizar").click();
    });
    await esperar(
      () => textoDe(vista.contenedor).includes("Última consulta exitosa: 7 días · Línea Uno · Campaña Nueve"),
      "Actualizar no aplicó el flujo pendiente"
    );
  } finally {
    await vista.desmontar();
  }
});

test("inicial 5. consulta en vuelo, línea y flujo pendientes no se aplican al cambiar periodo", async () => {
  const liberar = retrasarPrimerResumen();
  const vista = await montarMetricas();
  try {
    await esperarPrimeraConsultaEnVuelo(vista);
    await seleccionarLineaPendiente(vista);
    await seleccionarFlujoPendiente(vista);
    await act(async () => {
      buscarBoton(vista.contenedor, "30 días").click();
    });
    await esperar(
      () => urls("/api/metricas/resumen").some((url) => url.includes("periodo=30d")),
      "30 días no consultó durante la carga inicial"
    );
    const treinta = urls("/api/metricas/resumen").filter((url) => url.includes("periodo=30d")).at(-1);
    assert.equal(treinta.includes("conexion_whatsapp_id=linea-1"), false);
    assert.equal(treinta.includes("flujo_id=flujo-9"), false);
    liberar();
    await esperar(
      () => textoDe(vista.contenedor).includes("Última consulta exitosa: 30 días · Todas las líneas · Todos los flujos"),
      "línea o flujo pendientes se aplicaron durante la carga inicial"
    );
    await act(async () => {
      buscarBoton(vista.contenedor, "Actualizar").click();
    });
    await esperar(
      () => textoDe(vista.contenedor).includes("Última consulta exitosa: 30 días · Línea Uno · Campaña Nueve"),
      "Actualizar no aplicó línea y flujo pendientes"
    );
  } finally {
    liberar();
    await vista.desmontar();
  }
});

test("inicial 6. primera consulta fallida, línea y flujo pendientes no se aplican al cambiar periodo", async () => {
  red.resumenFalla = true;
  const vista = await montarMetricas();
  try {
    await esperar(
      () => textoDe(vista.contenedor).includes("No se pudieron cargar los indicadores") || textoDe(vista.contenedor).includes("fallo resumen"),
      "no apareció el fallo inicial"
    );
    red.resumenFalla = false;
    await seleccionarLineaPendiente(vista);
    await seleccionarFlujoPendiente(vista);
    await act(async () => {
      buscarBoton(vista.contenedor, "30 días").click();
    });
    await esperar(
      () => urls("/api/metricas/resumen").some((url) => url.includes("periodo=30d")),
      "30 días no consultó tras el fallo inicial"
    );
    const treinta = urls("/api/metricas/resumen").filter((url) => url.includes("periodo=30d")).at(-1);
    assert.equal(treinta.includes("conexion_whatsapp_id=linea-1"), false);
    assert.equal(treinta.includes("flujo_id=flujo-9"), false);
    await esperar(
      () => textoDe(vista.contenedor).includes("Última consulta exitosa: 30 días · Todas las líneas · Todos los flujos"),
      "línea o flujo pendientes se aplicaron tras el fallo inicial"
    );
    await act(async () => {
      buscarBoton(vista.contenedor, "Actualizar").click();
    });
    await esperar(
      () => textoDe(vista.contenedor).includes("Última consulta exitosa: 30 días · Línea Uno · Campaña Nueve"),
      "Actualizar no aplicó línea y flujo tras el fallo inicial"
    );
  } finally {
    await vista.desmontar();
  }
});

test("inicial 7. tras la primera consulta exitosa el periodo usa la última consulta exitosa", async () => {
  const vista = await montarMetricas();
  try {
    await esperarMetricasListas(vista);
    await seleccionarLineaPendiente(vista);
    await act(async () => {
      buscarBoton(vista.contenedor, "Actualizar").click();
    });
    await esperar(
      () => textoDe(vista.contenedor).includes("Última consulta exitosa: Hoy · Línea Uno"),
      "no aplicó la línea"
    );
    await act(async () => {
      buscarBoton(vista.contenedor, "Todas las líneas").click();
    });
    await act(async () => {
      buscarBoton(vista.contenedor, "Ayer").click();
    });
    await esperar(
      () => textoDe(vista.contenedor).includes("Última consulta exitosa: Ayer · Línea Uno"),
      "Ayer no conservó la última línea exitosa"
    );
    assert.equal(urls("/api/metricas/resumen").at(-1).includes("conexion_whatsapp_id=linea-1"), true);
  } finally {
    await vista.desmontar();
  }
});

test("inicial 8. varias modificaciones de periodo no aplican filtros pendientes", async () => {
  const vista = await montarMetricas();
  try {
    await esperarMetricasListas(vista);
    await seleccionarLineaPendiente(vista);
    for (const [etiqueta, periodo] of [["Ayer", "ayer"], ["7 días", "7d"], ["30 días", "30d"], ["Hoy", "hoy"]]) {
      await act(async () => {
        buscarBoton(vista.contenedor, etiqueta).click();
      });
      await esperar(
        () => urls("/api/metricas/resumen").at(-1)?.includes(`periodo=${periodo}`),
        `${etiqueta} no consultó`
      );
      assert.equal(urls("/api/metricas/resumen").at(-1).includes("conexion_whatsapp_id=linea-1"), false);
    }
    assert.equal(textoDe(vista.contenedor).includes("Última consulta exitosa: Hoy · Todas las líneas"), true);
    assert.equal(textoDe(vista.contenedor).includes("Filtros seleccionados: Hoy · Línea Uno"), true);
  } finally {
    await vista.desmontar();
  }
});

test("inicial 9. una respuesta antigua de la primera carga no sobrescribe el periodo nuevo", async () => {
  const liberar = retrasarPrimerResumen();
  red.resumenPorPeriodo = { hoy: 4, ayer: 41, "7d": 43 };
  const vista = await montarMetricas();
  try {
    await esperarPrimeraConsultaEnVuelo(vista);
    await seleccionarLineaPendiente(vista);
    await act(async () => {
      buscarBoton(vista.contenedor, "Ayer").click();
    });
    await esperar(
      () => urls("/api/metricas/resumen").some((url) => url.includes("periodo=ayer")),
      "Ayer no consultó"
    );
    await act(async () => {
      buscarBoton(vista.contenedor, "7 días").click();
    });
    await esperar(
      () => textoDe(vista.contenedor).includes("Última consulta exitosa: 7 días"),
      "7 días no prevaleció"
    );
    liberar();
    await new Promise((resolve) => setTimeout(resolve, 60));
    const texto = textoDe(vista.contenedor);
    assert.equal(texto.includes("Última consulta exitosa: 7 días · Todas las líneas"), true);
    assert.equal(texto.includes("43"), true);
    assert.equal(texto.includes("41"), false);
    assert.equal(texto.includes("Última consulta exitosa: Hoy"), false);
    assert.equal(urls("/api/metricas/resumen").filter((url) => url.includes("periodo=7d")).at(-1).includes("conexion_whatsapp_id=linea-1"), false);
  } finally {
    liberar();
    await vista.desmontar();
  }
});

test("corrección 11. Ventas por Anuncios conserva su actualización automática abierta", async () => {
  const vista = await montarMetricas();
  try {
    await esperarMetricasListas(vista);
    assert.equal(contar("/api/metricas/ventas-anuncios"), 0);
    await act(async () => {
      buscarBoton(vista.contenedor, "30 días").click();
    });
    await esperar(
      () => urls("/api/metricas/resumen").at(-1).includes("periodo=30d"),
      "30 días no consultó métricas"
    );
    assert.equal(contar("/api/metricas/ventas-anuncios"), 0);
    await act(async () => {
      buscarBoton(vista.contenedor, "Ventas por anuncios").click();
    });
    await esperar(() => contar("/api/metricas/ventas-anuncios") === 1, "abrir ventas no consultó");
    await act(async () => {
      buscarBoton(vista.contenedor, "Ayer").click();
    });
    await esperar(() => contar("/api/metricas/ventas-anuncios") === 2, "ventas abierta no se actualizó");
    assert.equal(urls("/api/metricas/ventas-anuncios").at(-1).includes("periodo=ayer"), true);
  } finally {
    await vista.desmontar();
  }
});

test("aislamiento 1. seleccionar fechas actualiza Métricas y no cambia parámetros de Meta Ads", async () => {
  const vista = await montarMetricas();
  try {
    await esperar(() => contar("/api/meta-ads/insights") === 1, "insights iniciales");
    await esperarMetricasListas(vista);
    const insightsAntes = urls("/api/meta-ads/insights")[0];
    assert.equal(insightsAntes.includes("periodo=7d"), true);
    await act(async () => {
      buscarBoton(vista.contenedor, "30 días").click();
    });
    await esperar(
      () => urls("/api/metricas/resumen").at(-1).includes("periodo=30d"),
      "30 días no consultó métricas"
    );
    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.equal(contar("/api/meta-ads/insights"), 1);
    assert.equal(urls("/api/meta-ads/insights").at(-1), insightsAntes);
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

test("aislamiento 2. seleccionar fechas no cambia parámetros de Ingresos Premium", async () => {
  const vista = await montarMetricas();
  try {
    await esperarMetricasListas(vista);
    await act(async () => {
      buscarBoton(vista.contenedor, "Ingresos Premium").click();
    });
    await esperar(() => contar("/api/metricas/revenue-breakdown") === 1, "abrir Premium no consultó");
    const premiumAntes = urls("/api/metricas/revenue-breakdown")[0];
    assert.equal(premiumAntes.includes("periodo=hoy"), true);
    await act(async () => {
      buscarBoton(vista.contenedor, "Ayer").click();
    });
    await esperar(
      () => urls("/api/metricas/resumen").at(-1).includes("periodo=ayer"),
      "Ayer no consultó métricas"
    );
    await new Promise((resolve) => setTimeout(resolve, 220));
    assert.equal(contar("/api/metricas/revenue-breakdown"), 1);
    assert.equal(urls("/api/metricas/revenue-breakdown").at(-1), premiumAntes);
    await esperarMetricasListas(vista);
    await act(async () => {
      buscarBoton(vista.contenedor, "Actualizar").click();
    });
    await esperar(() => contar("/api/metricas/revenue-breakdown") === 2, "Actualizar no consultó Premium");
    assert.equal(urls("/api/metricas/revenue-breakdown").at(-1).includes("periodo=ayer"), true);
  } finally {
    await vista.desmontar();
  }
});

test("aislamiento 3. abrir Premium tras cambiar fechas usa el periodo manual anterior", async () => {
  const vista = await montarMetricas();
  try {
    await esperarMetricasListas(vista);
    await act(async () => {
      buscarBoton(vista.contenedor, "Ayer").click();
    });
    await esperar(
      () => urls("/api/metricas/resumen").at(-1).includes("periodo=ayer"),
      "Ayer no consultó métricas"
    );
    await act(async () => {
      buscarBoton(vista.contenedor, "Ingresos Premium").click();
    });
    await esperar(() => contar("/api/metricas/revenue-breakdown") === 1, "abrir Premium no consultó");
    assert.equal(urls("/api/metricas/revenue-breakdown").at(-1).includes("periodo=hoy"), true);
    assert.equal(urls("/api/metricas/revenue-breakdown").at(-1).includes("periodo=ayer"), false);
  } finally {
    await vista.desmontar();
  }
});

test("aislamiento 4. fechas personalizadas de Premium conservan la hora local del navegador", async () => {
  const vista = await montarMetricas();
  try {
    await esperarMetricasListas(vista);
    await act(async () => {
      buscarBoton(vista.contenedor, "Ingresos Premium").click();
    });
    await esperar(() => contar("/api/metricas/revenue-breakdown") === 1, "abrir Premium no consultó");
    const inputs = await abrirCalendario(vista);
    await cambiarFecha(inputs[0], "2026-12-01");
    await cambiarFecha(inputs[1], "2026-12-10");
    await esperarCalendario();
    await esperar(
      () => urls("/api/metricas/resumen").at(-1)?.includes("periodo=custom"),
      "el rango no consultó métricas"
    );
    const metricasCustom = urlDecodificada(urls("/api/metricas/resumen").at(-1));
    assert.equal(metricasCustom.includes(dateInputToDesdeIsoMetricas("2026-12-01")), true);
    assert.equal(contar("/api/metricas/revenue-breakdown"), 1);
    await esperarMetricasListas(vista);
    await act(async () => {
      buscarBoton(vista.contenedor, "Actualizar").click();
    });
    await esperar(() => contar("/api/metricas/revenue-breakdown") === 2, "Actualizar no consultó Premium");
    const premiumCustom = urlDecodificada(urls("/api/metricas/revenue-breakdown").at(-1));
    const esperado = buildRevenueBreakdownParams("custom", undefined, undefined, {
      desde: "2026-12-01",
      hasta: "2026-12-10",
    });
    assert.equal(premiumCustom.includes("periodo=custom"), true);
    assert.equal(premiumCustom.includes(dateInputToDesdeIso("2026-12-01")), true);
    assert.equal(premiumCustom.includes(dateInputToHastaIso("2026-12-10")), true);
    assert.equal(esperado.desde, dateInputToDesdeIso("2026-12-01"));
    assert.equal(esperado.hasta, dateInputToHastaIso("2026-12-10"));
    assert.equal(dateInputToDesdeIso("2026-12-01"), new Date(2026, 11, 1, 0, 0, 0, 0).toISOString());
    assert.equal(
      dateInputToHastaIso("2026-12-10"),
      new Date(2026, 11, 10, 23, 59, 59, 999).toISOString()
    );
  } finally {
    await vista.desmontar();
  }
});

test("aislamiento 5. seleccionar fechas actualiza Ventas por Anuncios si está abierto", async () => {
  const vista = await montarMetricas();
  try {
    await esperarMetricasListas(vista);
    await act(async () => {
      buscarBoton(vista.contenedor, "Ventas por anuncios").click();
    });
    await esperar(() => contar("/api/metricas/ventas-anuncios") === 1, "abrir no consultó ventas");
    const inputs = await abrirCalendario(vista);
    await cambiarFecha(inputs[0], "2026-11-02");
    await cambiarFecha(inputs[1], "2026-11-04");
    await esperarCalendario();
    await esperar(() => contar("/api/metricas/ventas-anuncios") === 2, "ventas abierta no se actualizó");
    const ultima = urlDecodificada(urls("/api/metricas/ventas-anuncios").at(-1));
    assert.equal(ultima.includes("periodo=custom"), true);
    assert.equal(ultima.includes(dateInputToDesdeIsoMetricas("2026-11-02")), true);
  } finally {
    await vista.desmontar();
  }
});
