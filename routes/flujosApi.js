/**
 * API JSON para pantalla Flujos (React CRM).
 * Métricas 100% desde Supabase — sin mocks.
 */
const express = require("express");
const router = express.Router();
const axios = require("axios");
const {
  resolveEstado,
  loadFlujosDashboardData,
  metricasVacias,
  computeHeaderStats,
} = require("../services/flujosMetricsService");
const { registrarConversion } = require("../services/conversionService");
const {
  listVersions,
  restoreVersion,
} = require("../services/flujosVersionService");
const {
  obtenerCarpetaUsuario,
  metaFromCarpeta,
  isSlugCarpeta,
} = require("../services/flujosCarpetasService");
const {
  normalizeCountryForRead,
  normalizeCountryForWrite,
  hasPersistedCountry,
} = require("../services/flowCountryMeta");
const {
  normalizeMetaAdsForRead,
  normalizeMetaAdsForWrite,
  hasPersistedMetaAds,
} = require("../services/flowMetaAdsMeta");
const rt = require("../services/realtimeService");
const {
  validarEscrituraPromptOpenAI,
  mensajeLimitePromptOpenAI,
  estadoHttpLimitePrompt,
} = require("../services/openaiPromptLimit");

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_KEY = process.env.SUPABASE_SECRET_KEY;

const FOLDERS = [
  "ventas_automaticas",
  "lanzamientos",
  "recuperacion",
  "atencion",
  "retargeting",
  "evergreen",
  "sin_carpeta",
];

const ESTADOS = ["activo", "pausado", "borrador", "error"];
const CONEXION_TODAS = "__todas__";

function log(msg, extra) {
  if (extra !== undefined) console.log(`[flujosApi] ${msg}`, extra);
  else console.log(`[flujosApi] ${msg}`);
}

const { protegerApi } = require("../middlewares/auth");
const {
  verificarLimiteNuevoFlujoSiempre,
} = require("../middlewares/planLimits");

function supabaseHeaders(extra = {}) {
  return {
    apikey: SUPABASE_KEY,
    Authorization: `Bearer ${SUPABASE_KEY}`,
    ...extra,
  };
}

function sameConexionId(a, b) {
  if (a == null || b == null) return false;
  return String(a).trim().toLowerCase() === String(b).trim().toLowerCase();
}

function leerConexionScope(req) {
  const raw =
    req.body?.conexion_whatsapp_id ??
    req.body?.conexionWhatsappId ??
    req.query?.conexion_whatsapp_id;
  if (raw == null || String(raw).trim() === "") {
    return { todas: true, id: null };
  }
  const id = String(raw).trim();
  if (id === CONEXION_TODAS) return { todas: true, id: null };
  return { todas: false, id };
}

function requiereConexionEscribir(scope) {
  if (!scope?.id) {
    return {
      error:
        "Selecciona una línea WhatsApp (no «Todas las líneas») para crear o duplicar flujos",
    };
  }
  return null;
}

async function fetchConexionesUsuario(usuarioId) {
  const res = await axios.get(
    `${SUPABASE_URL}/rest/v1/conexiones_whatsapp?usuario_id=eq.${usuarioId}&select=id,nombre,numero,phone_id,activo&order=creado_en.asc`,
    { headers: supabaseHeaders() }
  );
  return res.data || [];
}

async function validarConexionUsuario(usuarioId, conexionId) {
  const res = await axios.get(
    `${SUPABASE_URL}/rest/v1/conexiones_whatsapp?id=eq.${encodeURIComponent(conexionId)}&usuario_id=eq.${usuarioId}&select=id`,
    { headers: supabaseHeaders() }
  );
  return Boolean(res.data?.[0]);
}

/**
 * conexion_whatsapp_id es opcional.
 * Ausente o vacío conserva el comportamiento anterior (null).
 * Si viene informado, tiene que ser una conexión del usuario autenticado.
 * No se reemplaza por otra línea.
 */
async function resolverConexionConversionEntrante(usuarioId, body = {}) {
  const datos = body && typeof body === "object" ? body : {};
  const raw = datos.conexion_whatsapp_id ?? datos.conexionWhatsappId ?? null;
  if (raw == null || String(raw).trim() === "") {
    return { ok: true, conexionWhatsappId: null };
  }

  const id = String(raw).trim();
  const propia = await validarConexionUsuario(usuarioId, id);
  if (!propia) {
    return {
      ok: false,
      status: 403,
      error: "La conexión de WhatsApp no pertenece a este usuario",
    };
  }

  return { ok: true, conexionWhatsappId: id };
}

function etiquetaConexion(c) {
  const nombre = String(c?.nombre ?? "").trim();
  if (nombre) return nombre;
  const numero = String(c?.numero ?? "").trim();
  if (numero) return numero;
  const tail = String(c?.phone_id || "").slice(-4);
  return tail ? `Línea ${tail}` : "Línea";
}

function buildMapaConexiones(conexiones) {
  const map = {};
  (conexiones || []).forEach((c) => {
    if (c?.id != null) map[String(c.id)] = etiquetaConexion(c);
  });
  return map;
}

async function obtenerFlujoUsuario(usuarioId, flujoId) {
  const res = await axios.get(
    `${SUPABASE_URL}/rest/v1/flujos_builder?id=eq.${encodeURIComponent(flujoId)}&usuario_id=eq.${usuarioId}&select=id,conexion_whatsapp_id`,
    { headers: supabaseHeaders() }
  );
  return res.data?.[0] || null;
}

async function assertFlujoEnScope(usuarioId, flujoId, scope) {
  const flujo = await obtenerFlujoUsuario(usuarioId, flujoId);
  if (!flujo) return { ok: false, status: 404, error: "Flujo no encontrado" };
  if (scope?.id) {
    if (!flujo.conexion_whatsapp_id || !sameConexionId(flujo.conexion_whatsapp_id, scope.id)) {
      return { ok: false, status: 403, error: "Flujo no pertenece a esta línea" };
    }
  }
  return { ok: true, flujo };
}

function extractMeta(data) {
  const raw = data && typeof data === "object" ? data : {};
  const meta = raw.macbot_meta && typeof raw.macbot_meta === "object" ? raw.macbot_meta : {};
  const carpeta_id =
    typeof meta.carpeta_id === "string" && meta.carpeta_id.trim() ? meta.carpeta_id.trim() : null;
  return {
    estado: resolveEstado(data),
    carpeta: FOLDERS.includes(meta.carpeta) ? meta.carpeta : "sin_carpeta",
    carpeta_id,
    etiquetas: Array.isArray(meta.etiquetas) ? meta.etiquetas : [],
    campanas: Array.isArray(meta.campanas) ? meta.campanas : [],
    actualizado_en: meta.actualizado_en || null,
    ultima_ejecucion: meta.ultima_ejecucion || null,
    // Compat: sin country en meta → Todos los países (solo lectura API; no migra filas).
    country: normalizeCountryForRead(meta.country),
    // Compat: sin meta_ads → ad_ids vacío (solo lectura API; no migra filas).
    meta_ads: normalizeMetaAdsForRead(meta.meta_ads),
  };
}

const EXPORT_VERSION = 1;

function stripMetaTimestamps(meta) {
  const m = meta && typeof meta === "object" ? { ...meta } : {};
  delete m.actualizado_en;
  delete m.ultima_ejecucion;
  delete m.creado_en;
  return m;
}

function normalizeFlowDataBlock(raw) {
  const block = raw && typeof raw === "object" ? raw : {};
  const nodos = Array.isArray(block.nodos) ? block.nodos : [];
  const conexiones = Array.isArray(block.conexiones) ? block.conexiones : [];
  const macbot_meta = stripMetaTimestamps(block.macbot_meta);
  return { nodos, conexiones, macbot_meta };
}

function buildExportPayload(row) {
  const nombre = String(row?.nombre || "Flujo").trim() || "Flujo";
  return {
    version: EXPORT_VERSION,
    nombre,
    data: normalizeFlowDataBlock(row?.data),
    exported_at: new Date().toISOString(),
  };
}

function parseImportBody(body) {
  let payload = body?.payload ?? body?.flow ?? body;
  if (typeof payload === "string") {
    try {
      payload = JSON.parse(payload);
    } catch {
      return { error: "JSON inválido" };
    }
  }
  if (!payload || typeof payload !== "object") {
    return { error: "Payload vacío o inválido" };
  }
  return { payload };
}

function resolveImportSource(payload) {
  if (payload.version && payload.data && typeof payload.data === "object") {
    return {
      nombre: payload.nombre,
      data: payload.data,
    };
  }
  if (payload.data && typeof payload.data === "object") {
    return {
      nombre: payload.nombre,
      data: payload.data,
    };
  }
  if (Array.isArray(payload.nodos) || Array.isArray(payload.conexiones)) {
    return {
      nombre: payload.nombre,
      data: payload,
    };
  }
  return { error: "No se encontró data.nodos / data.conexiones en el archivo" };
}

function prepareImportedFlow(body) {
  const parsed = parseImportBody(body);
  if (parsed.error) return parsed;

  const source = resolveImportSource(parsed.payload);
  if (source.error) return source;

  const data = normalizeFlowDataBlock(source.data);
  if (!Array.isArray(data.nodos)) {
    return { error: "data.nodos debe ser un arreglo" };
  }
  if (!Array.isArray(data.conexiones)) {
    return { error: "data.conexiones debe ser un arreglo" };
  }

  const meta = stripMetaTimestamps(data.macbot_meta);
  meta.estado = "borrador";
  meta.actualizado_en = new Date().toISOString();
  meta.carpeta = FOLDERS.includes(meta.carpeta) ? meta.carpeta : "sin_carpeta";
  if (!Array.isArray(meta.etiquetas)) meta.etiquetas = [];
  if (!Array.isArray(meta.campanas)) meta.campanas = [];

  let nombre = String(source.nombre || parsed.payload.nombre || "").trim();
  if (!nombre) {
    nombre = `Importado ${new Date().toLocaleDateString("es-BO", {
      day: "2-digit",
      month: "short",
      year: "numeric",
    })}`;
  }
  if (nombre.length > 200) nombre = nombre.slice(0, 200);

  return {
    nombre,
    data: {
      nodos: data.nodos,
      conexiones: data.conexiones,
      macbot_meta: meta,
    },
  };
}

function scopeErrorMessage(acceso) {
  if (acceso.status === 403) {
    return "Este flujo pertenece a otra línea WhatsApp. Selecciona la línea correcta para continuar.";
  }
  return acceso.error;
}

function buildPreview(data) {
  const raw = data && typeof data === "object" ? data : {};
  const nodos = Array.isArray(raw.nodos) ? raw.nodos : [];
  const conexiones = Array.isArray(raw.conexiones) ? raw.conexiones : [];

  const previewNodes = nodos.slice(0, 24).map((n, i) => {
    const tipo =
      (n.className || "").includes("node-start") || n.id === "nodo_inicio"
        ? "inicio"
        : (n.className || "").includes("follow-node")
          ? "seguimiento"
          : (n.className || "").includes("conversion-node")
            ? "conversion"
            : (n.className || "").includes("wait")
              ? "espera"
              : (n.dataset && n.dataset.tipo) || "contenido";

    const left = parseInt(String(n.left || "0").replace("px", ""), 10) || i * 40;
    const top = parseInt(String(n.top || "0").replace("px", ""), 10) || i * 28;

    return {
      id: n.id || `n${i}`,
      tipo,
      x: Math.max(0, Math.min(left, 400)),
      y: Math.max(0, Math.min(top, 280)),
    };
  });

  return {
    nodos: previewNodes,
    conexiones: conexiones
      .slice(0, 40)
      .map((c) => ({ desde: c.desde, hasta: c.hasta }))
      .filter((c) => c.desde && c.hasta),
  };
}

function searchableText(flow, activadores) {
  const parts = [flow.nombre, extractMeta(flow.data).carpeta, extractMeta(flow.data).estado];
  const nodos = flow.data?.nodos || [];
  nodos.forEach((n) => {
    if (n.html) parts.push(String(n.html).replace(/<[^>]+>/g, " "));
  });
  activadores
    .filter((a) => a.flujo_id === flow.id)
    .forEach((a) => {
      parts.push(a.nombre, a.frase, a.conexion);
    });
  return parts.join(" ").toLowerCase();
}

async function fetchFlujos(usuarioId, scope) {
  let url =
    `${SUPABASE_URL}/rest/v1/flujos_builder?select=id,nombre,creado_en,data,usuario_id,conexion_whatsapp_id` +
    `&usuario_id=eq.${usuarioId}`;
  if (scope?.id) {
    url += `&conexion_whatsapp_id=eq.${encodeURIComponent(scope.id)}`;
  }
  url += "&order=creado_en.desc";
  const res = await axios.get(url, { headers: supabaseHeaders() });
  return res.data || [];
}

function mapFlowRow(f, activadores, perFlow, mapaConexiones, scope) {
  const metaRaw = extractMeta(f.data);
  const connId = f.conexion_whatsapp_id || null;
  const acts = activadores.filter((a) => {
    if (a.flujo_id !== f.id) return false;
    if (scope?.id) {
      return a.conexion_whatsapp_id && sameConexionId(a.conexion_whatsapp_id, scope.id);
    }
    if (connId) {
      return !a.conexion_whatsapp_id || sameConexionId(a.conexion_whatsapp_id, connId);
    }
    return !a.conexion_whatsapp_id;
  });
  const metricas = { ...metricasVacias(), ...(perFlow[f.id] || {}) };

  if (metaRaw.ultima_ejecucion && !metricas.ultimaEjecucion) {
    metricas.ultimaEjecucion = metaRaw.ultima_ejecucion;
  }

  return {
    id: f.id,
    nombre: f.nombre,
    creado_en: f.creado_en,
    conexion_whatsapp_id: connId,
    conexion_nombre: connId ? mapaConexiones[String(connId)] || null : null,
    meta: {
      ...metaRaw,
      actualizado_en: metaRaw.actualizado_en || f.creado_en,
    },
    metricas,
    preview: buildPreview(f.data),
    activadores: acts.map((a) => ({
      id: a.id,
      nombre: a.nombre,
      frase: a.frase,
      conexion: a.conexion,
      activo: !!a.activo,
    })),
    nodosCount: (f.data?.nodos || []).length,
    conexionesCount: (f.data?.conexiones || []).length,
    searchText: searchableText(f, activadores),
  };
}

async function fetchActivadores(usuarioId, scope) {
  try {
    let url =
      `${SUPABASE_URL}/rest/v1/activadores?select=id,nombre,flujo_id,conexion,conexion_whatsapp_id,frase,activo,repetible,creado_en` +
      `&usuario_id=eq.${usuarioId}`;
    if (scope?.id) {
      url += `&conexion_whatsapp_id=eq.${encodeURIComponent(scope.id)}`;
    }
    const res = await axios.get(url, { headers: supabaseHeaders() });
    return res.data || [];
  } catch (e) {
    log("activadores error", e.message);
    return [];
  }
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Lista ligera para los chips de la bandeja: solo id y nombre.
 * No calcula métricas ni lee data, activadores, seguimientos o mensajes.
 */
router.get("/api/flujos/bandeja", protegerApi, async (req, res) => {
  const usuarioId = req.session.usuario.id;
  const raw = req.query?.conexion_whatsapp_id;
  const conexionId = raw == null ? "" : String(raw).trim();

  if (!conexionId || conexionId === CONEXION_TODAS) {
    return res.status(400).json({
      ok: false,
      error: "Selecciona una línea WhatsApp",
    });
  }
  if (!UUID_RE.test(conexionId)) {
    return res.status(400).json({ ok: false, error: "Línea WhatsApp no válida" });
  }

  try {
    const propia = await validarConexionUsuario(usuarioId, conexionId);
    if (!propia) {
      return res.status(400).json({ ok: false, error: "Línea WhatsApp no válida" });
    }

    const response = await axios.get(
      `${SUPABASE_URL}/rest/v1/flujos_builder?select=id,nombre` +
        `&usuario_id=eq.${encodeURIComponent(usuarioId)}` +
        `&conexion_whatsapp_id=eq.${encodeURIComponent(conexionId)}` +
        `&order=nombre.asc`,
      { headers: supabaseHeaders() }
    );

    const flows = (Array.isArray(response.data) ? response.data : []).map((row) => ({
      id: row?.id ?? null,
      nombre: row?.nombre == null ? "" : String(row.nombre),
    }));

    res.json({ ok: true, flows });
  } catch (error) {
    log("GET /api/flujos/bandeja ERROR", error.response?.data || error.message);
    res.status(500).json({ ok: false, error: "No se pudieron cargar los productos" });
  }
});

// GET /api/flujos/status
router.get("/api/flujos/status", (req, res) => {
  res.json({
    ok: true,
    authenticated: Boolean(req.session?.usuario),
    usuario_id: req.session?.usuario?.id || null,
    supabase: Boolean(SUPABASE_URL && SUPABASE_KEY),
    timestamp: new Date().toISOString(),
  });
});

// GET /api/flujos?conexion_whatsapp_id=<uuid>|__todas__
router.get("/api/flujos", protegerApi, async (req, res) => {
  const usuario = req.session.usuario;
  const scope = leerConexionScope(req);
  log(
    `GET /api/flujos usuario=${usuario.id} conexion=${scope.todas ? CONEXION_TODAS : scope.id}`
  );

  try {
    const [flujos, activadores, conexiones] = await Promise.all([
      fetchFlujos(usuario.id, scope),
      fetchActivadores(usuario.id, scope),
      fetchConexionesUsuario(usuario.id),
    ]);

    const mapaConexiones = buildMapaConexiones(conexiones);
    const conexionScope = scope.todas ? null : scope.id;
    const { perFlow } = await loadFlujosDashboardData(
      usuario.id,
      flujos,
      activadores,
      conexionScope
    );
    log(`flujos encontrados=${flujos.length} activadores=${activadores.length}`);

    const flows = flujos.map((f) => mapFlowRow(f, activadores, perFlow, mapaConexiones, scope));

    res.json({
      ok: true,
      flows,
      folders: FOLDERS,
      estados: ESTADOS,
      source: "supabase",
      conexion_whatsapp_id: scope.todas ? CONEXION_TODAS : scope.id,
    });
  } catch (error) {
    log("GET /api/flujos ERROR", error.response?.data || error.message);
    res.status(500).json({
      ok: false,
      error: "No se pudieron cargar los flujos",
      flows: [],
    });
  }
});

// GET /api/flujos/header-stats — KPIs superiores (header Flujos)
router.get("/api/flujos/header-stats", protegerApi, async (req, res) => {
  const usuario = req.session.usuario;
  const scope = leerConexionScope(req);
  log(
    `GET /api/flujos/header-stats usuario=${usuario.id} conexion=${scope.todas ? CONEXION_TODAS : scope.id}`
  );

  try {
    const flujos = await fetchFlujos(usuario.id, scope);
    const conexionScope = scope.todas ? null : scope.id;
    const data = await computeHeaderStats(usuario.id, flujos, conexionScope);
    res.json({ ok: true, ...data });
  } catch (error) {
    log("GET header-stats ERROR", error.response?.data || error.message);
    res.status(500).json({
      ok: false,
      error: "No se pudieron cargar estadísticas del header",
      leadsVivos: 0,
      conversaciones: 0,
      ventasCantidad: 0,
      ventasMonto: 0,
      flujosActivos: 0,
      tendenciaLeads: null,
      tendenciaConversaciones: null,
      tendenciaVentas: null,
    });
  }
});

// GET /api/flujos/stats
router.get("/api/flujos/stats", protegerApi, async (req, res) => {
  const usuario = req.session.usuario;
  const scope = leerConexionScope(req);
  log(
    `GET /api/flujos/stats usuario=${usuario.id} conexion=${scope.todas ? CONEXION_TODAS : scope.id}`
  );

  try {
    const [flujos, activadores] = await Promise.all([
      fetchFlujos(usuario.id, scope),
      fetchActivadores(usuario.id, scope),
    ]);

    const conexionScope = scope.todas ? null : scope.id;
    await loadFlujosDashboardData(usuario.id, flujos, activadores, conexionScope);
    const stats = await computeHeaderStats(usuario.id, flujos, conexionScope);
    res.json({ ok: true, stats });
  } catch (error) {
    log("GET stats ERROR", error.response?.data || error.message);
    res.status(500).json({
      ok: false,
      error: "No se pudieron calcular estadísticas",
      stats: null,
    });
  }
});

// PATCH /api/flujos/:id/meta
router.patch("/api/flujos/:id/meta", protegerApi, async (req, res) => {
  try {
    const { id } = req.params;
    const usuarioId = req.session.usuario.id;
    const patch = req.body || {};
    const scope = leerConexionScope(req);

    const acceso = await assertFlujoEnScope(usuarioId, id, scope);
    if (!acceso.ok) {
      return res.status(acceso.status).json({ ok: false, error: acceso.error });
    }

    const flujoRes = await axios.get(
      `${SUPABASE_URL}/rest/v1/flujos_builder?id=eq.${id}&usuario_id=eq.${usuarioId}&select=id,data`,
      { headers: supabaseHeaders() }
    );

    const flujo = flujoRes.data?.[0];
    if (!flujo) return res.status(404).json({ ok: false, error: "Flujo no encontrado" });

    const data =
      flujo.data && typeof flujo.data === "object"
        ? { ...flujo.data }
        : { nodos: [], conexiones: [] };
    const rawMeta =
      data.macbot_meta && typeof data.macbot_meta === "object" ? { ...data.macbot_meta } : {};
    const prev = extractMeta(data);
    // Conservar claves existentes (p.ej. plantilla) y no inyectar country en flujos legacy
    // salvo que el cliente lo envíe explícitamente.
    const nextMeta = {
      ...rawMeta,
      estado: prev.estado,
      carpeta: prev.carpeta,
      carpeta_id: prev.carpeta_id,
      etiquetas: prev.etiquetas,
      campanas: prev.campanas,
      ultima_ejecucion: prev.ultima_ejecucion,
      actualizado_en: new Date().toISOString(),
    };

    if (patch.estado && ESTADOS.includes(patch.estado)) nextMeta.estado = patch.estado;
    if (patch.carpeta_id !== undefined) {
      if (patch.carpeta_id === null || patch.carpeta_id === "") {
        Object.assign(nextMeta, metaFromCarpeta("sin_carpeta"));
      } else {
        const carpeta = await obtenerCarpetaUsuario(usuarioId, patch.carpeta_id);
        if (!carpeta) {
          return res.status(400).json({ ok: false, error: "Carpeta no válida" });
        }
        const lineaFlujo = acceso.flujo?.conexion_whatsapp_id;
        const lineaRef = scope?.id || lineaFlujo;
        if (lineaRef && !sameConexionId(carpeta.conexion_whatsapp_id, lineaRef)) {
          return res.status(403).json({ ok: false, error: "Carpeta no pertenece a esta línea" });
        }
        Object.assign(nextMeta, metaFromCarpeta(carpeta));
      }
    } else if (patch.carpeta && isSlugCarpeta(patch.carpeta)) {
      Object.assign(nextMeta, metaFromCarpeta(patch.carpeta));
    }
    if (Array.isArray(patch.etiquetas)) nextMeta.etiquetas = patch.etiquetas;
    if (Array.isArray(patch.campanas)) nextMeta.campanas = patch.campanas;

    if (patch.country !== undefined) {
      const countryWrite = normalizeCountryForWrite(patch.country);
      if (!countryWrite.ok) {
        return res.status(400).json({ ok: false, error: countryWrite.error });
      }
      nextMeta.country = countryWrite.value;
    } else if (hasPersistedCountry(rawMeta)) {
      nextMeta.country = normalizeCountryForRead(rawMeta.country);
    } else {
      delete nextMeta.country;
    }

    if (patch.meta_ads !== undefined) {
      const metaAdsWrite = normalizeMetaAdsForWrite(patch.meta_ads);
      if (!metaAdsWrite.ok) {
        return res.status(400).json({ ok: false, error: metaAdsWrite.error });
      }
      nextMeta.meta_ads = metaAdsWrite.value;
    } else if (hasPersistedMetaAds(rawMeta)) {
      nextMeta.meta_ads = normalizeMetaAdsForRead(rawMeta.meta_ads);
    } else {
      delete nextMeta.meta_ads;
    }

    data.macbot_meta = nextMeta;

    await axios.patch(
      `${SUPABASE_URL}/rest/v1/flujos_builder?id=eq.${id}&usuario_id=eq.${usuarioId}`,
      { data },
      {
        headers: supabaseHeaders({
          "Content-Type": "application/json",
          Prefer: "return=minimal",
        }),
      }
    );

    log(`meta actualizada flujo=${id} estado=${nextMeta.estado}`);
    rt.flujoGuardado(req, usuarioId, { id, accion: "meta", meta: nextMeta });
    res.json({
      ok: true,
      meta: {
        ...nextMeta,
        country: normalizeCountryForRead(nextMeta.country),
        meta_ads: normalizeMetaAdsForRead(nextMeta.meta_ads),
      },
    });
  } catch (error) {
    log("PATCH meta ERROR", error.response?.data || error.message);
    res.status(500).json({ ok: false, error: "No se pudo actualizar el flujo" });
  }
});

// PATCH /api/flujos/:id/nombre
router.patch("/api/flujos/:id/nombre", protegerApi, async (req, res) => {
  try {
    const { id } = req.params;
    const nombre = (req.body?.nombre || "").trim();
    const usuarioId = req.session.usuario.id;
    const scope = leerConexionScope(req);

    const acceso = await assertFlujoEnScope(usuarioId, id, scope);
    if (!acceso.ok) {
      return res.status(acceso.status).json({ ok: false, error: acceso.error });
    }

    if (!nombre) return res.status(400).json({ ok: false, error: "Nombre vacío" });

    await axios.patch(
      `${SUPABASE_URL}/rest/v1/flujos_builder?id=eq.${id}&usuario_id=eq.${usuarioId}`,
      { nombre },
      {
        headers: supabaseHeaders({
          "Content-Type": "application/json",
          Prefer: "return=minimal",
        }),
      }
    );

    rt.flujoGuardado(req, usuarioId, { id, nombre, accion: "renombrado" });
    res.json({ ok: true, nombre });
  } catch (error) {
    log("PATCH nombre ERROR", error.response?.data || error.message);
    res.status(500).json({ ok: false, error: "No se pudo renombrar" });
  }
});

// POST /api/flujos — crear flujo nuevo (INSERT en flujos_builder)
router.post("/api/flujos", protegerApi, verificarLimiteNuevoFlujoSiempre, async (req, res) => {
  try {
    const nombre = (req.body?.nombre || "").trim() || "Nuevo flujo";
    const meta = req.body?.meta || {};
    const usuarioId = req.session.usuario.id;
    const scope = leerConexionScope(req);
    const scopeErr = requiereConexionEscribir(scope);
    if (scopeErr) return res.status(400).json({ ok: false, error: scopeErr.error });

    if (!(await validarConexionUsuario(usuarioId, scope.id))) {
      return res.status(400).json({ ok: false, error: "Línea WhatsApp no válida" });
    }

    const countryWrite = normalizeCountryForWrite(meta.country);
    if (!countryWrite.ok) {
      return res.status(400).json({ ok: false, error: countryWrite.error });
    }

    const macbot_meta = {
      estado: "borrador",
      carpeta: FOLDERS.includes(meta.carpeta) ? meta.carpeta : "sin_carpeta",
      etiquetas: [],
      campanas: [],
      country: countryWrite.value,
      actualizado_en: new Date().toISOString(),
    };

    // meta_ads opcional: solo persistir si el cliente lo envía (vacío o con IDs).
    if (meta.meta_ads !== undefined) {
      const metaAdsWrite = normalizeMetaAdsForWrite(meta.meta_ads);
      if (!metaAdsWrite.ok) {
        return res.status(400).json({ ok: false, error: metaAdsWrite.error });
      }
      macbot_meta.meta_ads = metaAdsWrite.value;
    }

    const data = {
      nodos: [],
      conexiones: [],
      macbot_meta,
    };

    const created = await axios.post(
      `${SUPABASE_URL}/rest/v1/flujos_builder`,
      {
        nombre,
        usuario_id: usuarioId,
        data,
        conexion_whatsapp_id: scope.id,
      },
      {
        headers: supabaseHeaders({
          "Content-Type": "application/json",
          Prefer: "return=representation",
        }),
      }
    );

    const row = Array.isArray(created.data) ? created.data[0] : created.data;
    rt.flujoGuardado(req, usuarioId, { id: row?.id, nombre, accion: "creado", flow: row });
    res.json({ ok: true, flow: row });
  } catch (error) {
    log("POST flujo ERROR", error.response?.data || error.message);
    res.status(500).json({ ok: false, error: "No se pudo crear el flujo" });
  }
});

// GET /api/flujos/:id/versiones — historial de snapshots del diseño
router.get("/api/flujos/:id/versiones", protegerApi, async (req, res) => {
  try {
    const { id } = req.params;
    const usuarioId = req.session.usuario.id;
    const scope = leerConexionScope(req);

    const acceso = await assertFlujoEnScope(usuarioId, id, scope);
    if (!acceso.ok) {
      return res.status(acceso.status).json({
        ok: false,
        error: scopeErrorMessage(acceso),
        versiones: [],
      });
    }

    const versiones = await listVersions(usuarioId, id);
    res.json({ ok: true, versiones });
  } catch (error) {
    log("GET versiones ERROR", error.response?.data || error.message);
    res.status(500).json({ ok: false, error: "No se pudo cargar el historial", versiones: [] });
  }
});

// POST /api/flujos/:id/versiones/:versionId/restore
router.post("/api/flujos/:id/versiones/:versionId/restore", protegerApi, async (req, res) => {
  try {
    const { id, versionId } = req.params;
    const usuarioId = req.session.usuario.id;
    const scope = leerConexionScope(req);
    const scopeErr = requiereConexionEscribir(scope);
    if (scopeErr) {
      return res.status(400).json({ ok: false, error: scopeErr.error });
    }

    if (!(await validarConexionUsuario(usuarioId, scope.id))) {
      return res.status(400).json({ ok: false, error: "Línea WhatsApp no válida" });
    }

    const acceso = await assertFlujoEnScope(usuarioId, id, scope);
    if (!acceso.ok) {
      return res.status(acceso.status).json({ ok: false, error: scopeErrorMessage(acceso) });
    }

    const result = await restoreVersion(usuarioId, id, versionId);
    if (!result.ok) {
      return res.status(result.status || 500).json({ ok: false, error: result.error });
    }

    rt.flujoGuardado(req, usuarioId, {
      id,
      accion: "restaurado",
      version_id: versionId,
    });

    res.json({ ok: true, flow: result.flujo });
  } catch (error) {
    log("POST restore version ERROR", error.response?.data || error.message);
    res.status(500).json({ ok: false, error: "No se pudo restaurar la versión" });
  }
});

// GET /api/flujos/:id/export — JSON limpio para CRM (multi-línea)
router.get("/api/flujos/:id/export", protegerApi, async (req, res) => {
  try {
    const { id } = req.params;
    const usuarioId = req.session.usuario.id;
    const scope = leerConexionScope(req);

    const acceso = await assertFlujoEnScope(usuarioId, id, scope);
    if (!acceso.ok) {
      return res.status(acceso.status).json({ ok: false, error: scopeErrorMessage(acceso) });
    }

    const flujo = await axios.get(
      `${SUPABASE_URL}/rest/v1/flujos_builder?id=eq.${encodeURIComponent(id)}&usuario_id=eq.${usuarioId}&select=nombre,data`,
      { headers: supabaseHeaders() }
    );

    const row = flujo.data?.[0];
    if (!row) return res.status(404).json({ ok: false, error: "Flujo no encontrado" });

    res.json({ ok: true, ...buildExportPayload(row) });
  } catch (error) {
    log("GET export ERROR", error.response?.data || error.message);
    res.status(500).json({ ok: false, error: "No se pudo exportar el flujo" });
  }
});

// POST /api/flujos/import-json — importar archivo JSON exportado (nuevo flujo)
router.post("/api/flujos/import-json", protegerApi, verificarLimiteNuevoFlujoSiempre, async (req, res) => {
  try {
    const usuarioId = req.session.usuario.id;
    const scope = leerConexionScope(req);
    const scopeErr = requiereConexionEscribir(scope);
    if (scopeErr) return res.status(400).json({ ok: false, error: scopeErr.error });

    if (!(await validarConexionUsuario(usuarioId, scope.id))) {
      return res.status(400).json({ ok: false, error: "Línea WhatsApp no válida" });
    }

    const prepared = prepareImportedFlow(req.body);
    if (prepared.error) {
      return res.status(400).json({ ok: false, error: prepared.error });
    }

    const veredictoPrompt = await validarEscrituraPromptOpenAI({
      usuarioId,
      modo: "importacion",
      nodosEntrantes: prepared.data?.nodos,
    });
    if (!veredictoPrompt.ok) {
      return res.status(estadoHttpLimitePrompt(veredictoPrompt)).json({
        ok: false,
        error: mensajeLimitePromptOpenAI(veredictoPrompt, "importacion"),
        code: veredictoPrompt.code,
      });
    }

    const created = await axios.post(
      `${SUPABASE_URL}/rest/v1/flujos_builder`,
      {
        nombre: prepared.nombre,
        usuario_id: usuarioId,
        data: prepared.data,
        conexion_whatsapp_id: scope.id,
      },
      {
        headers: supabaseHeaders({
          "Content-Type": "application/json",
          Prefer: "return=representation",
        }),
      }
    );

    const row = Array.isArray(created.data) ? created.data[0] : created.data;
    rt.flujoGuardado(req, usuarioId, {
      id: row?.id,
      nombre: prepared.nombre,
      accion: "importado_json",
      flow: row,
    });
    res.json({ ok: true, flow: row });
  } catch (error) {
    log("import-json ERROR", error.message);
    res.status(500).json({ ok: false, error: "No se pudo importar el JSON" });
  }
});

// POST /api/flujos/import — plantilla predefinida (nuevo flujo)
router.post("/api/flujos/import", protegerApi, verificarLimiteNuevoFlujoSiempre, async (req, res) => {
  try {
    const templateId = req.body?.templateId;
    const templates = {
      venta_automatica: { nombre: "Venta automática", carpeta: "ventas_automaticas", etiquetas: ["ventas"] },
      lanzamiento_domingo: { nombre: "Lanzamiento domingo", carpeta: "lanzamientos", etiquetas: ["lanzamiento"] },
      recuperacion_carrito: { nombre: "Recuperación carrito", carpeta: "recuperacion", etiquetas: ["recuperacion"] },
      seguimiento_whatsapp: { nombre: "Seguimiento WhatsApp", carpeta: "evergreen", etiquetas: ["seguimiento"] },
      retargeting: { nombre: "Retargeting", carpeta: "retargeting", etiquetas: ["retargeting"] },
      atencion_cliente: { nombre: "Atención al cliente", carpeta: "atencion", etiquetas: ["soporte"] },
    };

    const tpl = templates[templateId];
    if (!tpl) return res.status(400).json({ ok: false, error: "Plantilla no válida" });

    const usuarioId = req.session.usuario.id;
    const scope = leerConexionScope(req);
    const scopeErr = requiereConexionEscribir(scope);
    if (scopeErr) return res.status(400).json({ ok: false, error: scopeErr.error });

    if (!(await validarConexionUsuario(usuarioId, scope.id))) {
      return res.status(400).json({ ok: false, error: "Línea WhatsApp no válida" });
    }

    const data = {
      nodos: [],
      conexiones: [],
      macbot_meta: {
        estado: "borrador",
        carpeta: tpl.carpeta,
        etiquetas: tpl.etiquetas,
        campanas: [],
        plantilla: templateId,
        actualizado_en: new Date().toISOString(),
      },
    };

    const created = await axios.post(
      `${SUPABASE_URL}/rest/v1/flujos_builder`,
      {
        nombre: tpl.nombre,
        usuario_id: usuarioId,
        data,
        conexion_whatsapp_id: scope.id,
      },
      {
        headers: supabaseHeaders({
          "Content-Type": "application/json",
          Prefer: "return=representation",
        }),
      }
    );

    const row = Array.isArray(created.data) ? created.data[0] : created.data;
    res.json({ ok: true, flow: row });
  } catch (error) {
    log("import ERROR", error.message);
    res.status(500).json({ ok: false, error: "No se pudo importar" });
  }
});

// POST /api/flujos/:id/duplicate
router.post("/api/flujos/:id/duplicate", protegerApi, verificarLimiteNuevoFlujoSiempre, async (req, res) => {
  try {
    const { id } = req.params;
    const usuarioId = req.session.usuario.id;
    const scope = leerConexionScope(req);
    const scopeErr = requiereConexionEscribir(scope);
    if (scopeErr) return res.status(400).json({ ok: false, error: scopeErr.error });

    if (!(await validarConexionUsuario(usuarioId, scope.id))) {
      return res.status(400).json({ ok: false, error: "Línea WhatsApp no válida" });
    }

    const acceso = await assertFlujoEnScope(usuarioId, id, scope);
    if (!acceso.ok) {
      return res.status(acceso.status).json({ ok: false, error: scopeErrorMessage(acceso) });
    }

    const flujo = await axios.get(
      `${SUPABASE_URL}/rest/v1/flujos_builder?id=eq.${id}&usuario_id=eq.${usuarioId}&select=*`,
      { headers: supabaseHeaders() }
    );

    const original = flujo.data?.[0];
    if (!original) return res.status(404).json({ ok: false, error: "No encontrado" });

    const created = await axios.post(
      `${SUPABASE_URL}/rest/v1/flujos_builder`,
      {
        nombre: `${original.nombre} - copia`,
        usuario_id: usuarioId,
        data: original.data,
        conexion_whatsapp_id: scope.id,
      },
      {
        headers: supabaseHeaders({
          "Content-Type": "application/json",
          Prefer: "return=representation",
        }),
      }
    );

    const row = Array.isArray(created.data) ? created.data[0] : created.data;
    rt.flujoGuardado(req, usuarioId, {
      id: row?.id,
      nombre: row?.nombre,
      accion: "duplicado",
      flow: row,
    });
    res.json({ ok: true, flow: row });
  } catch (error) {
    res.status(500).json({ ok: false, error: "Error duplicando" });
  }
});

// DELETE /api/flujos/:id
router.delete("/api/flujos/:id", protegerApi, async (req, res) => {
  try {
    const { id } = req.params;
    const usuarioId = req.session.usuario.id;
    const scope = leerConexionScope(req);

    const acceso = await assertFlujoEnScope(usuarioId, id, scope);
    if (!acceso.ok) {
      return res.status(acceso.status).json({ ok: false, error: acceso.error });
    }

    await axios.delete(
      `${SUPABASE_URL}/rest/v1/flujos_builder?id=eq.${id}&usuario_id=eq.${usuarioId}`,
      { headers: supabaseHeaders() }
    );

    res.json({ ok: true });
  } catch (error) {
    res.status(500).json({ ok: false, error: "Error eliminando" });
  }
});

// POST /api/flujos/conversiones — registro manual o webhook (Hotmart, Stripe, etc.)
router.post("/api/flujos/conversiones", protegerApi, async (req, res) => {
  try {
    const usuarioId = req.session.usuario.id;
    const body = req.body || {};
    const clienteNumero = (body.cliente_numero || body.clienteNumero || "").trim();

    if (!clienteNumero) {
      return res.status(400).json({ ok: false, error: "cliente_numero requerido" });
    }

    const conexionEntrante = await resolverConexionConversionEntrante(usuarioId, body);
    if (!conexionEntrante.ok) {
      return res.status(conexionEntrante.status).json({
        ok: false,
        error: conexionEntrante.error,
      });
    }

    let flujoId = body.flujo_id || body.flujoId || null;
    if (flujoId) {
      const owned = await axios.get(
        `${SUPABASE_URL}/rest/v1/flujos_builder?id=eq.${flujoId}&usuario_id=eq.${usuarioId}&select=id`,
        { headers: supabaseHeaders() }
      );
      if (!owned.data?.[0]) flujoId = null;
    }

    const row = await registrarConversion({
      usuarioId,
      flujoId,
      nodoId: body.nodo_id || body.nodoId || null,
      clienteNumero,
      conexionWhatsappId: conexionEntrante.conexionWhatsappId,
      valor: body.valor,
      moneda: body.moneda,
      origen: body.origen || "manual",
      metadata: body.metadata || {},
    });

    if (!row) {
      return res.status(500).json({
        ok: false,
        error: "No se pudo registrar (¿tabla crm_conversiones creada en Supabase?)",
      });
    }

    rt.conversionRegistrada(req, usuarioId, { conversion: row });
    res.json({ ok: true, conversion: row });
  } catch (error) {
    log("POST conversiones ERROR", error.message);
    res.status(500).json({ ok: false, error: "Error registrando conversión" });
  }
});

// GET /api/flujos/:id/timeline
router.get("/api/flujos/:id/timeline", protegerApi, async (req, res) => {
  try {
    const { id } = req.params;
    const usuarioId = req.session.usuario.id;
    const scope = leerConexionScope(req);

    const acceso = await assertFlujoEnScope(usuarioId, id, scope);
    if (!acceso.ok) {
      return res.status(acceso.status).json({ ok: false, error: acceso.error, events: [] });
    }

    const [resSeg, resConv] = await Promise.all([
      axios.get(
        `${SUPABASE_URL}/rest/v1/seguimientos_programados?flujo_id=eq.${id}&usuario_id=eq.${usuarioId}&order=creado_en.desc&limit=15&select=estado,nodo_id,cliente_numero,creado_en,actualizado_en,enviado_en,mensaje_tipo`,
        { headers: supabaseHeaders() }
      ),
      axios
        .get(
          `${SUPABASE_URL}/rest/v1/crm_conversiones?flujo_id=eq.${id}&usuario_id=eq.${usuarioId}&order=creado_en.desc&limit=10&select=valor,moneda,origen,cliente_numero,nodo_id,creado_en`,
          { headers: supabaseHeaders() }
        )
        .catch(() => ({ data: [] })),
    ]);

    const eventsSeg = (resSeg.data || []).map((row) => {
      let tipo = "nodo_ejecutado";
      let titulo = `Seguimiento: ${row.estado}`;

      if (row.estado === "enviado") {
        tipo = "seguimiento_enviado";
        titulo = "Seguimiento enviado";
      } else if (row.estado === "pendiente") {
        tipo = "seguimiento_programado";
        titulo = "Seguimiento programado";
      } else if (row.estado === "respondido") {
        tipo = "lead_respondio";
        titulo = "Lead respondió";
      } else if (row.estado === "cancelado") {
        tipo = "nodo_ejecutado";
        titulo = "Seguimiento cancelado";
      }

      return {
        tipo,
        titulo,
        detalle: row.cliente_numero
          ? `Cliente ${row.cliente_numero}${row.nodo_id ? ` · nodo ${row.nodo_id}` : ""}`
          : row.nodo_id || "",
        fecha: row.enviado_en || row.actualizado_en || row.creado_en,
      };
    });

    const eventsConv = (resConv.data || []).map((row) => {
      const valor = parseFloat(row.valor);
      const monto =
        Number.isFinite(valor) && valor > 0
          ? `${valor} ${row.moneda || "USD"}`
          : row.moneda || "";
      return {
        tipo: "conversion_registrada",
        titulo: "💰 Conversión registrada",
        detalle: [
          row.cliente_numero ? `Cliente ${row.cliente_numero}` : null,
          monto ? monto : null,
          row.origen && row.origen !== "flujo" ? `Origen: ${row.origen}` : null,
          row.nodo_id ? `Nodo ${row.nodo_id}` : null,
        ]
          .filter(Boolean)
          .join(" · "),
        fecha: row.creado_en,
      };
    });

    const events = [...eventsSeg, ...eventsConv]
      .sort((a, b) => new Date(b.fecha) - new Date(a.fecha))
      .slice(0, 20);

    res.json({ ok: true, events });
  } catch (error) {
    log("timeline ERROR", error.message);
    res.json({ ok: true, events: [] });
  }
});

module.exports = router;
