/**
 * Lecturas paginadas de Ventas por anuncios.
 * Cursor (fecha, id), tope 10.000, 2 consultas simultáneas por proceso.
 */

const axios = require("axios");

const PAGE_SIZE = 1000;
const MAX_ROWS = 10000;
const MAX_PAGES = 10;
const REQUEST_TIMEOUT_MS = 8000;
const REPORT_TIMEOUT_MS = 45000;
const MAX_CONCURRENT_QUERIES = 2;
const MAX_CONCURRENT_REPORTS = 5;
const MAX_REQUESTS_PER_REPORT = 46;
const OVER_LIMIT_TTL_MS = 60000;

const estado = {
  activas: 0,
  cola: [],
  informesActivos: 0,
  informesEnVuelo: new Map(),
  excesoReciente: new Map(),
  maxActivasObservado: 0,
};

function httpError(message, status, code) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

function supabaseConfig(deps = {}) {
  const url = deps.supabaseUrl || process.env.SUPABASE_URL;
  const key = deps.supabaseKey || process.env.SUPABASE_SECRET_KEY;
  if (!url || !key) {
    throw httpError("Supabase no está configurado", 503, "VENTAS_ANUNCIOS_CONFIG");
  }
  return { url: String(url).replace(/\/$/, ""), key };
}

function headers(key) {
  return {
    apikey: key,
    Authorization: `Bearer ${key}`,
  };
}

function encodeFilter(value) {
  return encodeURIComponent(String(value));
}

function cursorFilter(campoFecha, cursor) {
  if (!cursor) return "";
  const fecha = encodeFilter(cursor.fecha);
  const id = encodeFilter(cursor.id);
  return `&or=(${campoFecha}.gt.${fecha},and(${campoFecha}.eq.${fecha},id.gt.${id}))`;
}

function conexionFilter(conexionWhatsappId) {
  if (!conexionWhatsappId) return "";
  return `&conexion_whatsapp_id=eq.${encodeFilter(conexionWhatsappId)}`;
}

function flujoFilter(flujoId) {
  if (!flujoId) return "";
  return `&flujo_id=eq.${encodeFilter(flujoId)}`;
}

function liberarTurno() {
  estado.activas = Math.max(0, estado.activas - 1);
  const siguiente = estado.cola.shift();
  if (siguiente) siguiente();
}

function adquirirTurno(signal) {
  if (signal?.aborted) {
    return Promise.reject(httpError("La lectura superó el tiempo límite", 503, "VENTAS_ANUNCIOS_TIMEOUT"));
  }
  if (estado.activas < MAX_CONCURRENT_QUERIES) {
    estado.activas += 1;
    estado.maxActivasObservado = Math.max(estado.maxActivasObservado, estado.activas);
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    let cerrado = false;
    const intentar = () => {
      if (cerrado) return;
      cerrado = true;
      if (signal?.aborted) {
        reject(httpError("La lectura superó el tiempo límite", 503, "VENTAS_ANUNCIOS_TIMEOUT"));
        return;
      }
      estado.activas += 1;
      estado.maxActivasObservado = Math.max(estado.maxActivasObservado, estado.activas);
      resolve();
    };
    estado.cola.push(intentar);
    if (signal) {
      const onAbort = () => {
        if (cerrado) return;
        cerrado = true;
        const idx = estado.cola.indexOf(intentar);
        if (idx >= 0) estado.cola.splice(idx, 1);
        reject(httpError("La lectura superó el tiempo límite", 503, "VENTAS_ANUNCIOS_TIMEOUT"));
      };
      signal.addEventListener("abort", onAbort, { once: true });
    }
  });
}

async function getJson(url, deps, report) {
  if (report.corte) {
    throw report.corte;
  }
  if (report.signal.aborted) {
    throw httpError("La lectura superó el tiempo límite", 503, "VENTAS_ANUNCIOS_TIMEOUT");
  }
  if (report.requests >= MAX_REQUESTS_PER_REPORT) {
    throw httpError("La lectura superó el presupuesto de consultas", 503, "VENTAS_ANUNCIOS_BUDGET");
  }
  report.requests += 1;
  await adquirirTurno(report.signal);
  if (report.corte) {
    liberarTurno();
    throw report.corte;
  }
  if (report.signal.aborted) {
    liberarTurno();
    throw httpError("La lectura superó el tiempo límite", 503, "VENTAS_ANUNCIOS_TIMEOUT");
  }
  const get = typeof deps.get === "function" ? deps.get : (target, cfg) => axios.get(target, cfg);
  try {
    const remaining = Math.max(1, report.deadline - Date.now());
    const timeout = Math.min(REQUEST_TIMEOUT_MS, remaining);
    const res = await get(url, {
      headers: headers(report.supabaseKey),
      timeout,
      signal: report.signal,
    });
    if (!Array.isArray(res?.data)) {
      throw httpError("Respuesta de lectura inválida", 503, "VENTAS_ANUNCIOS_READ");
    }
    return res.data;
  } catch (error) {
    if (error?.code === "VENTAS_ANUNCIOS_TIMEOUT" || error?.status) throw error;
    if (error?.code === "ERR_CANCELED" || error?.name === "CanceledError" || report.signal.aborted) {
      throw httpError("La lectura superó el tiempo límite", 503, "VENTAS_ANUNCIOS_TIMEOUT");
    }
    throw httpError("No se pudieron leer los datos de ventas por anuncios", 503, "VENTAS_ANUNCIOS_READ");
  } finally {
    liberarTurno();
  }
}

function filaCursor(row, campoFecha) {
  const id = row?.id == null ? "" : String(row.id).trim();
  const fecha = row?.[campoFecha] == null ? "" : String(row[campoFecha]).trim();
  if (!id || !fecha) {
    throw httpError("Una fila llegó sin identificador o fecha", 503, "VENTAS_ANUNCIOS_READ");
  }
  return { id, fecha };
}

async function leerPasada({
  tabla,
  select,
  campoFecha,
  usuarioId,
  desde,
  hasta,
  conexionWhatsappId,
  filtroExtra,
  deps,
  report,
  guardarFilas,
}) {
  const { url } = supabaseConfig(deps);
  const filas = [];
  const ids = new Set();
  let cursor = null;
  let paginas = 0;
  let primeraLlena = false;
  const extra = filtroExtra ? String(filtroExtra) : "";

  while (paginas < MAX_PAGES) {
    const query =
      `${url}/rest/v1/${tabla}` +
      `?select=${encodeFilter(select)}` +
      `&usuario_id=eq.${encodeFilter(usuarioId)}` +
      `&${campoFecha}=gte.${encodeFilter(desde)}` +
      `&${campoFecha}=lte.${encodeFilter(hasta)}` +
      extra +
      conexionFilter(conexionWhatsappId) +
      cursorFilter(campoFecha, cursor) +
      `&order=${campoFecha}.asc,id.asc` +
      `&limit=${PAGE_SIZE}`;
    const lote = await getJson(query, deps, report);
    paginas += 1;
    if (paginas === 1 && lote.length === PAGE_SIZE) primeraLlena = true;

    for (const row of lote) {
      const cursorFila = filaCursor(row, campoFecha);
      if (ids.has(cursorFila.id)) {
        throw httpError("Los datos cambiaron durante la lectura. Vuelve a intentarlo.", 503, "VENTAS_ANUNCIOS_CHANGED");
      }
      ids.add(cursorFila.id);
      if (guardarFilas) filas.push(row);
      else filas.push({ id: cursorFila.id, [campoFecha]: cursorFila.fecha });
      cursor = cursorFila;
      if (filas.length > MAX_ROWS) {
        throw httpError(
          "Hay más de 10.000 registros en el periodo. Acorta el rango e inténtalo de nuevo.",
          422,
          "VENTAS_ANUNCIOS_LIMIT"
        );
      }
    }

    if (lote.length < PAGE_SIZE) {
      const paginaVaciaTrasLlena = lote.length === 0 && paginas > 1;
      if (cursor && !paginaVaciaTrasLlena) {
        const haySiguiente = await comprobarSiguiente({
          url,
          tabla,
          campoFecha,
          usuarioId,
          desde,
          hasta,
          conexionWhatsappId,
          filtroExtra: extra,
          cursor,
          deps,
          report,
        });
        if (haySiguiente) {
          throw httpError(
            "Los datos cambiaron durante la lectura. Vuelve a intentarlo.",
            503,
            "VENTAS_ANUNCIOS_CHANGED"
          );
        }
      }
      return { filas, ids, primeraLlena };
    }
  }

  if (cursor) {
    const haySiguiente = await comprobarSiguiente({
      url,
      tabla,
      campoFecha,
      usuarioId,
      desde,
      hasta,
      conexionWhatsappId,
      filtroExtra: extra,
      cursor,
      deps,
      report,
    });
    if (haySiguiente) {
      throw httpError(
        "Hay más de 10.000 registros en el periodo. Acorta el rango e inténtalo de nuevo.",
        422,
        "VENTAS_ANUNCIOS_LIMIT"
      );
    }
  }

  return { filas, ids, primeraLlena };
}

async function comprobarSiguiente({
  url,
  tabla,
  campoFecha,
  usuarioId,
  desde,
  hasta,
  conexionWhatsappId,
  filtroExtra,
  cursor,
  deps,
  report,
}) {
  const filtro = filtroExtra ? String(filtroExtra) : "";
  const checkUrl =
    `${url}/rest/v1/${tabla}` +
    `?select=${encodeFilter(`id,${campoFecha}`)}` +
    `&usuario_id=eq.${encodeFilter(usuarioId)}` +
    `&${campoFecha}=gte.${encodeFilter(desde)}` +
    `&${campoFecha}=lte.${encodeFilter(hasta)}` +
    filtro +
    conexionFilter(conexionWhatsappId) +
    cursorFilter(campoFecha, cursor) +
    `&order=${campoFecha}.asc,id.asc` +
    `&limit=1`;
  const siguientes = await getJson(checkUrl, deps, report);
  return siguientes.length > 0;
}

function mismasFilas(primera, segunda) {
  if (primera.length !== segunda.length) return false;
  for (let i = 0; i < primera.length; i += 1) {
    if (String(primera[i].id) !== String(segunda[i].id)) return false;
  }
  return true;
}

async function leerTabla(opts) {
  try {
    const primera = await leerPasada({ ...opts, guardarFilas: true });
    if (!primera.primeraLlena) return primera.filas;
    const segunda = await leerPasada({
      ...opts,
      select: `id,${opts.campoFecha}`,
      guardarFilas: false,
    });
    if (!mismasFilas(primera.filas, segunda.filas)) {
      throw httpError("Los datos cambiaron durante la lectura. Vuelve a intentarlo.", 503, "VENTAS_ANUNCIOS_CHANGED");
    }
    return primera.filas;
  } catch (error) {
    opts.report.corte = error;
    throw error;
  }
}

async function validarLinea({ usuarioId, conexionWhatsappId, deps, report }) {
  if (!conexionWhatsappId) return;
  const { url } = supabaseConfig(deps);
  const query =
    `${url}/rest/v1/conexiones_whatsapp` +
    `?select=id` +
    `&id=eq.${encodeFilter(conexionWhatsappId)}` +
    `&usuario_id=eq.${encodeFilter(usuarioId)}` +
    `&limit=1`;
  const rows = await getJson(query, deps, report);
  if (!rows[0]?.id) {
    throw httpError("La línea seleccionada no está disponible", 404, "VENTAS_ANUNCIOS_LINEA");
  }
}

function cursorFlujos(cursor) {
  if (!cursor) return "";
  return `&id=gt.${encodeFilter(cursor)}`;
}

async function leerConfiguracionFlujos({ usuarioId, conexionWhatsappId, deps, report }) {
  const { url } = supabaseConfig(deps);
  const filas = [];
  const ids = new Set();
  let cursor = null;
  let paginas = 0;

  while (paginas < MAX_PAGES) {
    const query =
      `${url}/rest/v1/flujos_builder` +
      `?select=${encodeFilter("id,nombre,conexion_whatsapp_id,meta_ads:data->macbot_meta->meta_ads")}` +
      `&usuario_id=eq.${encodeFilter(usuarioId)}` +
      conexionFilter(conexionWhatsappId) +
      cursorFlujos(cursor) +
      `&order=id.asc` +
      `&limit=${PAGE_SIZE}`;
    const lote = await getJson(query, deps, report);
    paginas += 1;
    for (const row of lote) {
      const id = String(row?.id || "").trim();
      if (!id) {
        throw httpError("Una fila de flujo llegó sin identificador", 503, "VENTAS_ANUNCIOS_READ");
      }
      if (ids.has(id)) {
        throw httpError("Los datos cambiaron durante la lectura. Vuelve a intentarlo.", 503, "VENTAS_ANUNCIOS_CHANGED");
      }
      ids.add(id);
      filas.push(row);
      cursor = id;
    }
    if (lote.length < PAGE_SIZE) return filas;
  }

  const siguientes = await getJson(
    `${url}/rest/v1/flujos_builder` +
      `?select=${encodeFilter("id")}` +
      `&usuario_id=eq.${encodeFilter(usuarioId)}` +
      conexionFilter(conexionWhatsappId) +
      cursorFlujos(cursor) +
      `&order=id.asc` +
      `&limit=1`,
    deps,
    report
  );
  if (siguientes.length) {
    throw httpError(
      "No se pudo cargar la agrupación de flujos",
      503,
      "VENTAS_ANUNCIOS_FLUJOS_LIMIT"
    );
  }
  return filas;
}

function claveInforme({ usuarioId, periodo, desde, hasta, conexionWhatsappId, flujoId }) {
  return JSON.stringify([
    usuarioId,
    periodo || null,
    desde,
    hasta,
    conexionWhatsappId || null,
    flujoId || null,
  ]);
}

function excesoVigente(clave) {
  const row = estado.excesoReciente.get(clave);
  if (!row) return false;
  if (Date.now() > row.expiresAt) {
    estado.excesoReciente.delete(clave);
    return false;
  }
  return true;
}

async function leerInforme(params, deps = {}) {
  const usuarioId = String(params.usuarioId || "").trim();
  if (!usuarioId) {
    throw httpError("Usuario no válido", 401, "VENTAS_ANUNCIOS_AUTH");
  }
  const clave = claveInforme(params);
  if (excesoVigente(clave)) {
    throw httpError(
      "Hay más de 10.000 registros en el periodo. Acorta el rango e inténtalo de nuevo.",
      422,
      "VENTAS_ANUNCIOS_LIMIT"
    );
  }
  const enVuelo = estado.informesEnVuelo.get(clave);
  if (enVuelo) return enVuelo;

  if (estado.informesActivos >= MAX_CONCURRENT_REPORTS) {
    throw httpError("Hay otros informes en curso. Inténtalo de nuevo.", 429, "VENTAS_ANUNCIOS_BUSY");
  }

  const { key } = supabaseConfig(deps);
  const controller = new AbortController();
  const report = {
    requests: 0,
    deadline: Date.now() + REPORT_TIMEOUT_MS,
    signal: controller.signal,
    supabaseKey: key,
    corte: null,
  };
  const timer = setTimeout(() => controller.abort(), REPORT_TIMEOUT_MS);

  estado.informesActivos += 1;
  const trabajo = (async () => {
    try {
      const comun = {
        usuarioId,
        desde: params.desde,
        hasta: params.hasta,
        conexionWhatsappId: params.conexionWhatsappId || null,
        deps,
        report,
      };
      const lecturas = await Promise.allSettled([
        leerTabla({
          ...comun,
          tabla: "macbot_ctwa_leads",
          select: "id,cliente_numero,conexion_whatsapp_id,ctwa_ad_id,source_type,evento_en",
          campoFecha: "evento_en",
          filtroExtra: "&source_type=eq.ad&ctwa_ad_id=not.is.null",
        }),
        leerTabla({
          ...comun,
          tabla: "macbot_venta_atribuciones",
          select:
            "id,conversion_id,ctwa_ad_id,source_type,estado,valor,moneda,conversion_creado_en,conexion_whatsapp_id,flujo_id",
          campoFecha: "conversion_creado_en",
          filtroExtra:
            "&estado=eq.atribuida&source_type=eq.ad&ctwa_ad_id=not.is.null" +
            flujoFilter(params.flujoId),
        }),
        leerConfiguracionFlujos({
          usuarioId,
          conexionWhatsappId: params.conexionWhatsappId || null,
          deps,
          report,
        }),
      ]);
      const falloPrincipal = [lecturas[0], lecturas[1]].find((item) => item.status === "rejected");
      if (falloPrincipal) {
        report.corte = falloPrincipal.reason;
        throw falloPrincipal.reason;
      }
      const leads = lecturas[0].value;
      const ventas = lecturas[1].value;
      const agrupacionDisponible = lecturas[2].status === "fulfilled";
      const flujos = agrupacionDisponible ? lecturas[2].value : [];
      await validarLinea({
        usuarioId,
        conexionWhatsappId: params.conexionWhatsappId || null,
        deps,
        report,
      });
      return { leads, ventas, flujos, agrupacionDisponible, requests: report.requests };
    } catch (error) {
      report.corte = error;
      if (error?.code === "VENTAS_ANUNCIOS_LIMIT") {
        estado.excesoReciente.set(clave, { expiresAt: Date.now() + OVER_LIMIT_TTL_MS });
      }
      throw error;
    } finally {
      clearTimeout(timer);
      estado.informesActivos = Math.max(0, estado.informesActivos - 1);
      estado.informesEnVuelo.delete(clave);
    }
  })();

  estado.informesEnVuelo.set(clave, trabajo);
  return trabajo;
}

function resetEstadoParaTests() {
  estado.activas = 0;
  estado.cola = [];
  estado.informesActivos = 0;
  estado.informesEnVuelo = new Map();
  estado.excesoReciente = new Map();
  estado.maxActivasObservado = 0;
}

function maxActivasObservado() {
  return estado.maxActivasObservado;
}

module.exports = {
  PAGE_SIZE,
  MAX_ROWS,
  MAX_PAGES,
  REQUEST_TIMEOUT_MS,
  REPORT_TIMEOUT_MS,
  MAX_CONCURRENT_QUERIES,
  MAX_CONCURRENT_REPORTS,
  leerInforme,
  leerConfiguracionFlujos,
  resetEstadoParaTests,
  maxActivasObservado,
};
