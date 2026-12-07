/**
 * CRM Clientes — leads, embudo, score, timeline (Supabase).
 * No modifica Bandeja/inbox; reutiliza tablas existentes.
 */
const axios = require("axios");
const { ejecutarFlujo } = require("./flowService");
const { registrarConversion } = require("./conversionService");
const { isSchemaMissingError, logSchemaFallback } = require("./supabaseSafe");
const { puedeCrearContacto } = require("../middlewares/planLimits");

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_KEY = process.env.SUPABASE_SECRET_KEY;

const EMBUDOS = [
  "nuevo",
  "conversando",
  "interesado",
  "caliente",
  "esperando_pago",
  "compro",
  "recompra",
  "perdido",
];

const KANBAN_COLUMNAS = [
  { id: "nuevo", label: "Nuevos" },
  { id: "conversando", label: "Conversando" },
  { id: "interesado", label: "Interesados" },
  { id: "esperando_pago", label: "Esperando pago" },
  { id: "compro", label: "Comprados" },
];

const FUENTES_VALIDAS = [
  "whatsapp",
  "meta_ads",
  "tiktok",
  "landing",
  "qr",
  "organico",
];

const CLIENTE_SELECT =
  "id,numero,nombre,estado,estado_embudo,score,notas,fuente,pais,archivado,creado_en,ultima_actividad,total_gastado,usuario_id";

const CLIENTE_SELECT_MIN =
  "id,numero,nombre,estado,creado_en,usuario_id";

/** Solo dígitos; vacío si no hay número válido. */
function normalizeNumero(raw) {
  if (raw == null || raw === undefined) return "";
  const s = String(raw).trim();
  if (!s || s === "undefined" || s === "null") return "";
  const digits = s.replace(/\D/g, "");
  return digits || s;
}

function isBadRequestError(err) {
  return err?.response?.status === 400 || isSchemaMissingError(err);
}

function headers(extra = {}) {
  return {
    apikey: SUPABASE_KEY,
    Authorization: `Bearer ${SUPABASE_KEY}`,
    ...extra,
  };
}

function log(msg, extra) {
  if (extra !== undefined) console.log(`[clientesService] ${msg}`, extra);
  else console.log(`[clientesService] ${msg}`);
}

function uidEnc(id) {
  return encodeURIComponent(id);
}

function inferPais(numero) {
  const n = String(numero || "").replace(/\D/g, "");
  const map = {
    "591": "Bolivia",
    "52": "México",
    "54": "Argentina",
    "57": "Colombia",
    "51": "Perú",
    "56": "Chile",
    "58": "Venezuela",
    "593": "Ecuador",
    "595": "Paraguay",
    "598": "Uruguay",
    "1": "USA/Canadá",
    "34": "España",
  };
  for (const [prefix, pais] of Object.entries(map)) {
    if (n.startsWith(prefix)) return pais;
  }
  return "";
}

function startOfTodayUtc() {
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  return d.toISOString();
}

async function supabaseGet(path, { schemaFallback = false } = {}) {
  try {
    const res = await axios.get(`${SUPABASE_URL}/rest/v1/${path}`, { headers: headers() });
    return res.data || [];
  } catch (err) {
    if (schemaFallback && isSchemaMissingError(err)) {
      logSchemaFallback(path.split("?")[0], err);
      return [];
    }
    throw err;
  }
}

async function getConversionesRows(usuarioId, extraQuery = "") {
  const q = `crm_conversiones?usuario_id=eq.${uidEnc(usuarioId)}${extraQuery}`;
  return supabaseGet(q, { schemaFallback: true });
}

/** GET con fallback: columnas/tablas opcionales → [] sin romper perfil. */
async function supabaseGetSafe(path, fallback = []) {
  try {
    return await supabaseGet(path, { schemaFallback: true });
  } catch (err) {
    if (isBadRequestError(err)) {
      log("supabaseGetSafe:", path.split("?")[0], err.response?.data?.message || err.message);
      return fallback;
    }
    throw err;
  }
}

/** Busca fila en clientes por columna `numero` (WhatsApp). */
async function fetchClienteRow(usuarioId, numero) {
  const n = normalizeNumero(numero);
  if (!n) return null;

  const base = `clientes?usuario_id=eq.${uidEnc(usuarioId)}&numero=eq.${encodeURIComponent(n)}`;

  try {
    const rows = await supabaseGet(`${base}&select=${CLIENTE_SELECT}`);
    if (rows[0]) return rows[0];
  } catch (err) {
    if (!isBadRequestError(err)) throw err;
    log("fetchClienteRow fallback select mínimo:", err.response?.data?.message || err.message);
  }

  const rowsMin = await supabaseGet(`${base}&select=${CLIENTE_SELECT_MIN}`);
  return rowsMin[0] || null;
}

async function supabasePost(table, body, prefer = "return=representation") {
  const res = await axios.post(`${SUPABASE_URL}/rest/v1/${table}`, body, {
    headers: headers({
      "Content-Type": "application/json",
      Prefer: prefer,
    }),
  });
  return Array.isArray(res.data) ? res.data[0] : res.data;
}

async function supabasePatch(path, body) {
  await axios.patch(`${SUPABASE_URL}/rest/v1/${path}`, body, {
    headers: headers({ "Content-Type": "application/json", Prefer: "return=minimal" }),
  });
}

async function supabaseDelete(path) {
  await axios.delete(`${SUPABASE_URL}/rest/v1/${path}`, { headers: headers() });
}

async function registrarHistorial(usuarioId, numero, tipo, titulo, detalle = "", metadata = {}) {
  try {
    await supabasePost("crm_historial_cliente", {
      usuario_id: usuarioId,
      cliente_numero: numero,
      tipo,
      titulo,
      detalle,
      metadata,
    });
  } catch (e) {
    log("historial (opcional):", e.response?.data || e.message);
  }
}

function computeScoreFromSignals({
  conversiones = [],
  mensajes = [],
  etiquetas = [],
  ultimaActividad,
}) {
  let pts = 0;
  if (conversiones.length > 0) pts += 45;
  if (conversiones.length > 1) pts += 15;

  const entrantes = mensajes.filter((m) => m.direccion === "entrante");
  const salientes = mensajes.filter((m) => m.direccion === "saliente");
  if (entrantes.length > 0) pts += 12;
  if (mensajes.length >= 8) pts += 8;

  const textos = mensajes.map((m) => String(m.contenido || "").toLowerCase());
  if (textos.some((t) => /precio|costo|cuánto|cuanto|valor/.test(t))) pts += 18;
  if (textos.some((t) => /qr|yape|transfer/.test(t))) pts += 14;

  const tagNames = etiquetas.map((e) => String(e.etiqueta || e).toLowerCase());
  if (tagNames.some((t) => /comprador|pagó|pago|premium|caliente/.test(t))) pts += 20;
  if (tagNames.some((t) => /frío|frio|perdido/.test(t))) pts -= 10;

  if (ultimaActividad) {
    const h = (Date.now() - new Date(ultimaActividad).getTime()) / 3600000;
    if (h > 72) pts -= 15;
    else if (h < 24 && entrantes.length > 0) pts += 8;
  }

  if (salientes.length > 0 && entrantes.length === 0) pts -= 8;

  if (pts >= 50) return "caliente";
  if (pts >= 22) return "medio";
  return "frio";
}

function scoreEmoji(score) {
  if (score === "caliente") return "🔥";
  if (score === "medio") return "🟡";
  return "❄️";
}

function embudoLabel(e) {
  const labels = {
    nuevo: "Nuevo",
    conversando: "Conversando",
    interesado: "Interesado",
    caliente: "Caliente",
    esperando_pago: "Esperando pago",
    compro: "Compró",
    recompra: "Recompra",
    perdido: "Perdido",
  };
  return labels[e] || e;
}

async function fetchConversionesMap(usuarioId) {
  const rows = await getConversionesRows(
    usuarioId,
    "&select=cliente_numero,valor,creado_en&order=creado_en.desc"
  );
  const map = {};
  rows.forEach((r) => {
    const n = r.cliente_numero;
    if (!map[n]) map[n] = { count: 0, total: 0, last: null };
    map[n].count += 1;
    map[n].total += parseFloat(r.valor) || 0;
    if (!map[n].last) map[n].last = r.creado_en;
  });
  return map;
}

async function fetchEtiquetasMap(usuarioId) {
  const [asignaciones, catalogo] = await Promise.all([
    supabaseGet(
      `clientes_etiquetas?usuario_id=eq.${uidEnc(usuarioId)}&select=cliente_numero,etiqueta`
    ),
    supabaseGet(`etiquetas?usuario_id=eq.${uidEnc(usuarioId)}&select=nombre,color`),
  ]);
  const colores = {};
  catalogo.forEach((e) => {
    colores[e.nombre] = e.color || "#22c55e";
  });
  const map = {};
  asignaciones.forEach((a) => {
    if (!map[a.cliente_numero]) map[a.cliente_numero] = [];
    map[a.cliente_numero].push({
      nombre: a.etiqueta,
      color: colores[a.etiqueta] || "#22c55e",
    });
  });
  return map;
}

async function fetchConversacionesMap(usuarioId) {
  const rows = await supabaseGet(
    `conversaciones?usuario_id=eq.${uidEnc(usuarioId)}&select=cliente_numero,ultimo_mensaje_en,unread_count`
  );
  const map = {};
  rows.forEach((c) => {
    map[c.cliente_numero] = c;
  });
  return map;
}

async function fetchMensajesStats(usuarioId, numeros) {
  if (!numeros.length) return {};
  const sample = numeros.slice(0, 200);
  const orFilter = sample.map((n) => `cliente_numero.eq.${n}`).join(",");
  let rows = [];
  try {
    rows = await supabaseGet(
      `mensajes?usuario_id=eq.${uidEnc(usuarioId)}&or=(${orFilter})&select=cliente_numero,direccion,contenido,creado_en&order=creado_en.desc&limit=5000`
    );
  } catch {
    rows = [];
  }
  const map = {};
  rows.forEach((m) => {
    const n = m.cliente_numero;
    if (!map[n]) map[n] = [];
    if (map[n].length < 30) map[n].push(m);
  });
  return map;
}

function enrichCliente(row, ctx) {
  const conv = ctx.conversaciones[row.numero];
  const convData = ctx.conversiones[row.numero] || { count: 0, total: 0 };
  const tags = ctx.etiquetas[row.numero] || [];
  const msgs = ctx.mensajes[row.numero] || [];
  const ultima =
    row.ultima_actividad ||
    conv?.ultimo_mensaje_en ||
    row.creado_en;

  const totalGastado =
    parseFloat(row.total_gastado) > 0
      ? parseFloat(row.total_gastado)
      : convData.total;

  const score =
    row.score && ["caliente", "medio", "frio"].includes(row.score)
      ? row.score
      : computeScoreFromSignals({
          conversiones: Array(convData.count).fill({}),
          mensajes: msgs,
          etiquetas: tags,
          ultimaActividad: ultima,
        });

  const sinResponder =
    (conv?.unread_count || 0) > 0 ||
    (msgs.length > 0 &&
      msgs[0]?.direccion === "entrante" &&
      Date.now() - new Date(msgs[0].creado_en).getTime() < 7 * 86400000);

  return {
    id: row.id,
    numero: row.numero,
    nombre: row.nombre || row.numero,
    pais: row.pais || inferPais(row.numero),
    estado: row.estado,
    bloqueado: row.estado === "bloqueado",
    archivado: !!row.archivado,
    estadoEmbudo: row.estado_embudo || "nuevo",
    estadoEmbudoLabel: embudoLabel(row.estado_embudo || "nuevo"),
    score,
    scoreEmoji: scoreEmoji(score),
    notas: row.notas || "",
    fuente: row.fuente || "whatsapp",
    creadoEn: row.creado_en,
    ultimaActividad: ultima,
    etiquetas: tags,
    compras: convData.count,
    totalGastado,
    sinResponder,
    noLeidos: conv?.unread_count || 0,
  };
}

async function listClientesRaw(usuarioId, { archivado = false } = {}) {
  const arch = archivado ? "true" : "false";
  try {
    return await supabaseGet(
      `clientes?usuario_id=eq.${uidEnc(usuarioId)}&archivado=eq.${arch}&select=${CLIENTE_SELECT}&order=creado_en.desc`
    );
  } catch (e) {
    if (e.response?.status === 400) {
      return await supabaseGet(
        `clientes?usuario_id=eq.${uidEnc(usuarioId)}&select=id,numero,nombre,estado,creado_en,usuario_id&order=creado_en.desc`
      );
    }
    throw e;
  }
}

async function getDashboard(usuarioId) {
  const [clientes, conversiones] = await Promise.all([
    listClientesRaw(usuarioId),
    getConversionesRows(usuarioId, "&select=valor,cliente_numero,creado_en"),
  ]);

  const hoy = startOfTodayUtc();
  const compradores = new Set();
  let ingresos = 0;
  conversiones.forEach((c) => {
    ingresos += parseFloat(c.valor) || 0;
    compradores.add(c.cliente_numero);
  });

  const activos = clientes.filter(
    (c) => c.estado !== "bloqueado" && !c.archivado
  ).length;

  const nuevosHoy = clientes.filter(
    (c) => c.creado_en && c.creado_en >= hoy
  ).length;

  const convMap = await fetchConversacionesMap(usuarioId);
  let sinResponder = 0;
  let calientes = 0;

  clientes.forEach((c) => {
    const conv = convMap[c.numero];
    if ((conv?.unread_count || 0) > 0) sinResponder += 1;
    const emb = c.estado_embudo || "nuevo";
    if (emb === "caliente" || c.score === "caliente") calientes += 1;
  });

  const leads = clientes.filter((c) => !c.archivado).length;
  const tasaConversion =
    leads > 0 ? Math.round((compradores.size / leads) * 1000) / 10 : 0;

  return {
    ok: true,
    dashboard: {
      totalLeads: leads,
      leadsActivos: activos,
      compradores: compradores.size,
      ingresosTotales: Math.round(ingresos * 100) / 100,
      leadsCalientes: calientes,
      sinResponder,
      nuevosHoy,
      tasaConversion,
    },
  };
}

async function listClientes(usuarioId, query = {}) {
  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const limit = Math.min(100, Math.max(10, parseInt(query.limit, 10) || 25));
  const q = String(query.q || "").trim().toLowerCase();

  let clientes = await listClientesRaw(usuarioId, {
    archivado: query.archivado === "true",
  });

  const numeros = clientes.map((c) => c.numero);
  const [etiquetas, conversiones, conversaciones, mensajes] = await Promise.all([
    fetchEtiquetasMap(usuarioId),
    fetchConversionesMap(usuarioId),
    fetchConversacionesMap(usuarioId),
    fetchMensajesStats(usuarioId, numeros),
  ]);

  const ctx = { etiquetas, conversiones, conversaciones, mensajes };
  let items = clientes.map((r) => enrichCliente(r, ctx));

  if (q) {
    let matchNumeros = null;
    if (q.length >= 3) {
      try {
        const found = await supabaseGet(
          `mensajes?usuario_id=eq.${uidEnc(usuarioId)}&contenido=ilike.*${encodeURIComponent(q)}*&select=cliente_numero&limit=100`
        );
        matchNumeros = new Set(found.map((m) => m.cliente_numero));
      } catch {
        matchNumeros = null;
      }
    }
    items = items.filter((c) => {
      if (c.nombre.toLowerCase().includes(q)) return true;
      if (c.numero.includes(q)) return true;
      if (c.pais.toLowerCase().includes(q)) return true;
      if (c.etiquetas.some((t) => t.nombre.toLowerCase().includes(q))) return true;
      if (matchNumeros && matchNumeros.has(c.numero)) return true;
      return false;
    });
  }

  if (query.etiqueta) {
    const et = query.etiqueta.toLowerCase();
    items = items.filter((c) =>
      c.etiquetas.some((t) => t.nombre.toLowerCase() === et)
    );
  }
  if (query.pais) {
    items = items.filter(
      (c) => c.pais.toLowerCase() === query.pais.toLowerCase()
    );
  }
  if (query.estado_embudo) {
    items = items.filter((c) => c.estadoEmbudo === query.estado_embudo);
  }
  if (query.score) {
    items = items.filter((c) => c.score === query.score);
  }
  if (query.fuente) {
    items = items.filter((c) => c.fuente === query.fuente);
  }
  if (query.comprador === "true") {
    items = items.filter((c) => c.compras > 0);
  }
  if (query.comprador === "false") {
    items = items.filter((c) => c.compras === 0);
  }
  if (query.ingreso_min) {
    const min = parseFloat(query.ingreso_min);
    items = items.filter((c) => c.totalGastado >= min);
  }
  if (query.ingreso_max) {
    const max = parseFloat(query.ingreso_max);
    items = items.filter((c) => c.totalGastado <= max);
  }
  if (query.sin_responder === "true") {
    items = items.filter((c) => c.sinResponder);
  }
  if (query.fecha_desde) {
    items = items.filter(
      (c) => c.creadoEn && c.creadoEn >= query.fecha_desde
    );
  }
  if (query.fecha_hasta) {
    items = items.filter(
      (c) => c.creadoEn && c.creadoEn <= `${query.fecha_hasta}T23:59:59Z`
    );
  }
  if (query.actividad_desde) {
    items = items.filter(
      (c) => c.ultimaActividad && c.ultimaActividad >= query.actividad_desde
    );
  }

  const total = items.length;
  const offset = (page - 1) * limit;
  const pageItems = items.slice(offset, offset + limit);

  return {
    ok: true,
    clientes: pageItems,
    pagination: { page, limit, total, pages: Math.ceil(total / limit) || 1 },
    kanbanColumnas: KANBAN_COLUMNAS,
  };
}

async function getKanban(usuarioId) {
  const { clientes } = await listClientes(usuarioId, { limit: 500, page: 1 });
  const columnas = {};
  KANBAN_COLUMNAS.forEach((col) => {
    columnas[col.id] = [];
  });
  clientes.forEach((c) => {
    const key = KANBAN_COLUMNAS.some((k) => k.id === c.estadoEmbudo)
      ? c.estadoEmbudo
      : "nuevo";
    if (columnas[key]) columnas[key].push(c);
    else columnas.nuevo.push(c);
  });
  return { ok: true, columnas, kanbanColumnas: KANBAN_COLUMNAS };
}

async function getCliente(usuarioId, numero) {
  const n = normalizeNumero(numero);
  if (!n) {
    const err = new Error("Número de cliente inválido");
    err.status = 400;
    throw err;
  }

  const row = await fetchClienteRow(usuarioId, n);
  if (!row) {
    const err = new Error(`Cliente no encontrado (${n})`);
    err.status = 404;
    throw err;
  }

  const numEnc = encodeURIComponent(n);
  const msgBase = `mensajes?usuario_id=eq.${uidEnc(usuarioId)}&cliente_numero=eq.${numEnc}`;

  const [etiquetas, conversiones, conversaciones, mensajes, historial, seguimientos] =
    await Promise.all([
      fetchEtiquetasMap(usuarioId).catch(() => ({})),
      fetchConversionesMap(usuarioId).catch(() => ({})),
      fetchConversacionesMap(usuarioId).catch(() => ({})),
      (async () => {
        try {
          return await supabaseGet(
            `${msgBase}&select=direccion,contenido,tipo,creado_en,imagen_url&order=creado_en.desc&limit=50`
          );
        } catch (err) {
          if (!isBadRequestError(err)) throw err;
          return supabaseGetSafe(
            `${msgBase}&select=direccion,contenido,creado_en&order=creado_en.desc&limit=50`
          );
        }
      })(),
      supabaseGetSafe(
        `crm_historial_cliente?usuario_id=eq.${uidEnc(usuarioId)}&cliente_numero=eq.${numEnc}&select=*&order=creado_en.desc&limit=30`
      ),
      supabaseGetSafe(
        `seguimientos_programados?usuario_id=eq.${uidEnc(usuarioId)}&cliente_numero=eq.${numEnc}&select=id,run_at,estado,mensaje_tipo,mensaje_payload,creado_en&order=run_at.desc&limit=20`
      ),
    ]);

  const ctx = {
    etiquetas,
    conversiones,
    conversaciones,
    mensajes: { [n]: mensajes },
  };
  const lead = enrichCliente(row, ctx);
  const convData = conversiones[n] || { count: 0, total: 0 };

  const entrantes = mensajes.filter((m) => m.direccion === "entrante").length;
  const salientes = mensajes.filter((m) => m.direccion === "saliente").length;
  const tasaRespuesta =
    salientes > 0 ? Math.round((entrantes / salientes) * 100) : 0;

  let tiempoRespuestaMin = null;
  const sorted = [...mensajes].sort(
    (a, b) => new Date(a.creado_en) - new Date(b.creado_en)
  );
  for (let i = 0; i < sorted.length - 1; i++) {
    if (
      sorted[i].direccion === "entrante" &&
      sorted[i + 1].direccion === "saliente"
    ) {
      const diff =
        (new Date(sorted[i + 1].creado_en) - new Date(sorted[i].creado_en)) /
        60000;
      if (diff >= 0 && diff < 10080) {
        tiempoRespuestaMin =
          tiempoRespuestaMin == null
            ? Math.round(diff)
            : Math.round((tiempoRespuestaMin + diff) / 2);
      }
    }
  }

  const pendientesSeg = seguimientos.filter((s) => s.estado === "pendiente");

  let conexionesCompra = conCatalogo([], false);
  try {
    conexionesCompra = await listarConexionesValidasDeCliente(usuarioId, n);
  } catch (err) {
    log(
      "conexiones de compra no disponibles:",
      err.response?.data || err.message
    );
    conexionesCompra = conCatalogo([], false);
  }
  const conexionCompraCompleta = conexionesCompra.catalogoCompleto !== false;

  return {
    ok: true,
    cliente: lead,
    conexionesCompra,
    conexionCompraCompleta,
    conexionCompraModo: conexionCompraCompleta
      ? modoConexionCompra(conexionesCompra)
      : "varias",
    metricas: {
      totalCompras: convData.count,
      ingresos: lead.totalGastado,
      conversaciones: conversaciones[n] ? 1 : 0,
      tiempoRespuestaMin,
      tasaRespuesta,
      seguimientosEnviados: seguimientos.filter((s) => s.estado === "enviado")
        .length,
      mensajesTotal: mensajes.length,
    },
    seguimientosPendientes: pendientesSeg,
    historial,
  };
}

async function getTimeline(usuarioId, numero, { limit = 40, offset = 0 } = {}) {
  const n = normalizeNumero(numero);
  if (!n) {
    return { ok: true, timeline: [], limit: 40, offset: 0 };
  }

  const take = Math.min(80, Math.max(10, limit));
  const skip = Math.max(0, offset);
  const numEnc = encodeURIComponent(n);
  const msgBase = `mensajes?usuario_id=eq.${uidEnc(usuarioId)}&cliente_numero=eq.${numEnc}`;

  let mensajes = [];
  try {
    mensajes = await supabaseGet(
      `${msgBase}&select=id,direccion,tipo,contenido,imagen_url,creado_en,flujo_id&order=creado_en.desc&limit=${take}&offset=${skip}`
    );
  } catch (err) {
    if (isBadRequestError(err)) {
      mensajes = await supabaseGetSafe(
        `${msgBase}&select=id,direccion,tipo,contenido,imagen_url,creado_en&order=creado_en.desc&limit=${take}&offset=${skip}`
      );
    } else {
      throw err;
    }
  }

  const [conversiones, historial, seguimientos] = await Promise.all([
    getConversionesRows(
      usuarioId,
      `&cliente_numero=eq.${numEnc}&select=id,valor,moneda,origen,creado_en&order=creado_en.desc&limit=20`
    ),
    supabaseGetSafe(
      `crm_historial_cliente?usuario_id=eq.${uidEnc(usuarioId)}&cliente_numero=eq.${numEnc}&select=*&order=creado_en.desc&limit=30`
    ),
    supabaseGetSafe(
      `seguimientos_programados?usuario_id=eq.${uidEnc(usuarioId)}&cliente_numero=eq.${numEnc}&select=id,run_at,estado,mensaje_payload,creado_en,enviado_en&order=creado_en.desc&limit=20`
    ),
  ]);

  const events = [];

  mensajes.forEach((m) => {
    let kind = "mensaje";
    const t = (m.tipo || "").toLowerCase();
    if (t.includes("audio")) kind = "audio";
    else if (t.includes("imagen") || m.imagen_url) kind = "imagen";
    else if (t.includes("pdf") || t.includes("document")) kind = "pdf";

    events.push({
      id: `msg-${m.id || m.creado_en}`,
      tipo: kind,
      titulo:
        m.direccion === "entrante"
          ? "Mensaje recibido"
          : m.direccion === "saliente"
            ? "Mensaje enviado"
            : "Sistema",
      detalle: m.contenido || m.tipo,
      fecha: m.creado_en,
      meta: { direccion: m.direccion, imagen_url: m.imagen_url },
    });
  });

  conversiones.forEach((c) => {
    events.push({
      id: `conv-${c.id}`,
      tipo: "conversion",
      titulo: "Compra / conversión",
      detalle: `${c.valor} ${c.moneda || "USD"} (${c.origen})`,
      fecha: c.creado_en,
    });
  });

  historial.forEach((h) => {
    events.push({
      id: `hist-${h.id}`,
      tipo: h.tipo,
      titulo: h.titulo,
      detalle: h.detalle,
      fecha: h.creado_en,
    });
  });

  seguimientos.forEach((s) => {
    const nota =
      s.mensaje_payload?.nota ||
      s.mensaje_payload?.titulo ||
      "Seguimiento programado";
    events.push({
      id: `seg-${s.id}`,
      tipo: "seguimiento",
      titulo: `Seguimiento (${s.estado})`,
      detalle: nota,
      fecha: s.enviado_en || s.run_at || s.creado_en,
    });
  });

  events.sort((a, b) => new Date(b.fecha) - new Date(a.fecha));

  return { ok: true, timeline: events, limit: take, offset: skip };
}

async function createCliente(usuarioId, body) {
  const numero = String(body.numero || "").replace(/\D/g, "");
  const nombre = String(body.nombre || "").trim() || numero;
  if (!numero) {
    const err = new Error("Número obligatorio");
    err.status = 400;
    throw err;
  }

  const existente = await fetchClienteRow(usuarioId, numero);
  if (!existente) {
    const check = await puedeCrearContacto(usuarioId, numero);
    if (!check.ok) {
      const err = new Error(
        check.error ||
          (check.code === "PLAN_INACTIVE"
            ? "Tu plan no está activo. No puedes crear nuevos contactos."
            : "Límite de contactos alcanzado")
      );
      err.status = 403;
      err.code = check.code || "PLAN_LIMIT_CONTACTOS";
      err.limite = check.limite;
      err.usados = check.usados;
      throw err;
    }
  }

  const payload = {
    numero,
    usuario_id: usuarioId,
    nombre,
    estado: "nuevo",
    estado_embudo: body.estado_embudo || "nuevo",
    score: "frio",
    notas: body.notas || "",
    fuente: FUENTES_VALIDAS.includes(body.fuente) ? body.fuente : "whatsapp",
    pais: body.pais || inferPais(numero),
    archivado: false,
    ultima_actividad: new Date().toISOString(),
  };

  const row = await supabasePost("clientes?on_conflict=numero", payload, "resolution=merge-duplicates,return=representation");
  await registrarHistorial(usuarioId, numero, "lead_creado", "Lead creado en CRM", nombre);

  return { ok: true, cliente: row };
}

async function updateCliente(usuarioId, numero, patch) {
  const allowed = {};
  if (patch.nombre !== undefined) allowed.nombre = String(patch.nombre).trim();
  if (patch.notas !== undefined) allowed.notas = String(patch.notas);
  if (patch.pais !== undefined) allowed.pais = String(patch.pais);
  if (patch.fuente !== undefined && FUENTES_VALIDAS.includes(patch.fuente)) {
    allowed.fuente = patch.fuente;
  }
  if (patch.score !== undefined && ["caliente", "medio", "frio"].includes(patch.score)) {
    allowed.score = patch.score;
  }
  if (patch.archivado !== undefined) allowed.archivado = !!patch.archivado;

  if (Object.keys(allowed).length === 0) {
    return getCliente(usuarioId, numero);
  }

  allowed.ultima_actividad = new Date().toISOString();
  await supabasePatch(
    `clientes?numero=eq.${encodeURIComponent(numero)}&usuario_id=eq.${uidEnc(usuarioId)}`,
    allowed
  );
  return getCliente(usuarioId, numero);
}

async function patchEmbudo(usuarioId, numero, estado_embudo) {
  if (!EMBUDOS.includes(estado_embudo)) {
    const err = new Error("Estado de embudo inválido");
    err.status = 400;
    throw err;
  }
  await supabasePatch(
    `clientes?numero=eq.${encodeURIComponent(numero)}&usuario_id=eq.${uidEnc(usuarioId)}`,
    {
      estado_embudo,
      ultima_actividad: new Date().toISOString(),
    }
  );
  await registrarHistorial(
    usuarioId,
    numero,
    "embudo",
    `Estado: ${embudoLabel(estado_embudo)}`,
    estado_embudo
  );
  return getCliente(usuarioId, numero);
}

async function recalcScores(usuarioId, numeros) {
  const updates = [];
  for (const numero of numeros.slice(0, 50)) {
    const msgs = await supabaseGet(
      `mensajes?usuario_id=eq.${uidEnc(usuarioId)}&cliente_numero=eq.${encodeURIComponent(numero)}&select=direccion,contenido&limit=30`
    );
    const conv = await getConversionesRows(
      usuarioId,
      `&cliente_numero=eq.${encodeURIComponent(numero)}&select=id&limit=5`
    );
    const tags = await supabaseGet(
      `clientes_etiquetas?usuario_id=eq.${uidEnc(usuarioId)}&cliente_numero=eq.${encodeURIComponent(numero)}&select=etiqueta`
    );
    const score = computeScoreFromSignals({
      conversiones: conv,
      mensajes: msgs,
      etiquetas: tags,
    });
    updates.push({ numero, score });
  }
  await Promise.all(
    updates.map((u) =>
      supabasePatch(
        `clientes?numero=eq.${encodeURIComponent(u.numero)}&usuario_id=eq.${uidEnc(usuarioId)}`,
        { score: u.score }
      ).catch(() => null)
    )
  );
}

async function addEtiqueta(usuarioId, numero, etiqueta) {
  await supabaseDelete(
    `clientes_etiquetas?cliente_numero=eq.${encodeURIComponent(numero)}&usuario_id=eq.${uidEnc(usuarioId)}`
  );
  await supabasePost("clientes_etiquetas", {
    cliente_numero: numero,
    usuario_id: usuarioId,
    etiqueta,
  });
  await registrarHistorial(usuarioId, numero, "etiqueta", `Etiqueta: ${etiqueta}`);
  return getCliente(usuarioId, numero);
}

async function removeEtiqueta(usuarioId, numero) {
  await supabaseDelete(
    `clientes_etiquetas?cliente_numero=eq.${encodeURIComponent(numero)}&usuario_id=eq.${uidEnc(usuarioId)}`
  );
  return getCliente(usuarioId, numero);
}

function textoConexion(valor) {
  if (valor == null) return "";
  return String(valor).trim();
}

function claveConexion(valor) {
  return textoConexion(valor).toLowerCase();
}

function etiquetaConexionCompra(conexion) {
  const nombre = textoConexion(conexion?.nombre);
  if (nombre) return nombre;
  const numero = textoConexion(conexion?.numero);
  if (numero) return numero;
  return "Línea";
}

function modoConexionCompra(conexiones) {
  const n = Array.isArray(conexiones) ? conexiones.length : 0;
  if (n === 1) return "unica";
  if (n > 1) return "varias";
  return "ninguna";
}

function pidioSinConexion(body) {
  const valor = body?.sin_conexion ?? body?.sinConexion;
  return valor === true || valor === "true" || valor === 1;
}

function errorCompra(message, status, code, extra = {}) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  Object.assign(err, extra);
  return err;
}

/**
 * Decisión pura. No elige la primera línea si hay varias.
 * Una conexión explícita solo vale si es la propia del usuario (conexionPropia).
 * No usa campañas de remarketing.
 */
const OPERACION_UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PAGINA_CONEXIONES_COMPRA = 1000;
const PAGINAS_MAX_CONEXIONES_COMPRA = 50;

function leerOperacionId(body) {
  const raw = body?.operacion_id ?? body?.operacionId ?? body?.idempotency_key ?? null;
  if (raw == null || String(raw).trim() === "") return null;
  const id = String(raw).trim().toLowerCase();
  if (!OPERACION_UUID.test(id)) {
    throw errorCompra("operacion_id inválido", 400, "OPERACION_INVALIDA");
  }
  return id;
}

/**
 * Una página llena no demuestra que el catálogo terminó.
 * Si la página viene completa y no aporta ids nuevos, la paginación no avanza:
 * el catálogo queda incompleto y no se puede asociar una línea sola.
 */
function evaluarPaginaCatalogoConexiones(vistos, filasPagina, tamano) {
  const pagina = Array.isArray(filasPagina) ? filasPagina : [];
  const filas = [];
  let nuevos = 0;
  for (const row of pagina) {
    const clave = claveConexion(row?.id);
    if (!clave || vistos.has(clave)) continue;
    vistos.add(clave);
    filas.push(row);
    nuevos += 1;
  }
  if (pagina.length < tamano) return { filas, estado: "completo" };
  if (nuevos === 0) return { filas, estado: "incompleto" };
  return { filas, estado: "continuar" };
}

function conCatalogo(lista, completo) {
  const out = Array.from(lista || []);
  Object.defineProperty(out, "catalogoCompleto", {
    value: completo === true,
    enumerable: false,
  });
  return out;
}

function decidirConexionCompra({
  conexionSolicitada = "",
  sinConexion = false,
  conexionesValidas = [],
  conexionPropia = null,
  catalogoCompleto = true,
} = {}) {
  const solicitada = textoConexion(conexionSolicitada);
  if (solicitada) {
    const propiaId = textoConexion(conexionPropia?.id);
    if (!propiaId || claveConexion(propiaId) !== claveConexion(solicitada)) {
      return {
        ok: false,
        status: 403,
        code: "CONEXION_AJENA",
        error: "La conexión de WhatsApp no pertenece a este usuario",
      };
    }
    return { ok: true, conexionWhatsappId: propiaId, modo: "explicita" };
  }

  if (sinConexion) {
    return { ok: true, conexionWhatsappId: null, modo: "sin_conexion" };
  }

  const validas = Array.isArray(conexionesValidas) ? conexionesValidas : [];
  const listaIncompleta = catalogoCompleto === false;
  if (listaIncompleta || validas.length > 1) {
    return {
      ok: false,
      status: 409,
      code: "CONEXION_COMPRA_REQUERIDA",
      error: listaIncompleta
        ? "No se pudo confirmar la lista completa de líneas de este cliente. Elige la línea de la compra o regístrala sin asociar ninguna. Si no la asocias, el remarketing de esas líneas puede continuar."
        : "Este cliente tiene varias líneas de WhatsApp. Selecciona en cuál se realizó la compra, o registra la compra sin asociar una línea. Si no la asocias, el remarketing de esas líneas puede continuar.",
      conexiones: validas,
    };
  }
  if (validas.length === 1) {
    return {
      ok: true,
      conexionWhatsappId: textoConexion(validas[0].id),
      modo: "unica",
    };
  }
  return { ok: true, conexionWhatsappId: null, modo: "ninguna" };
}

async function leerConexionesUsuario(usuarioId) {
  const filas = [];
  const vistos = new Set();
  let offset = 0;

  for (let pagina = 0; pagina < PAGINAS_MAX_CONEXIONES_COMPRA; pagina += 1) {
    const page = await supabaseGet(
      `conexiones_whatsapp?usuario_id=eq.${uidEnc(usuarioId)}` +
        `&select=id,nombre,numero,phone_id&order=id.asc` +
        `&limit=${PAGINA_CONEXIONES_COMPRA}&offset=${offset}`
    );
    const avance = evaluarPaginaCatalogoConexiones(
      vistos,
      page,
      PAGINA_CONEXIONES_COMPRA
    );
    filas.push(...avance.filas);
    if (avance.estado === "completo") return { filas, completo: true };
    if (avance.estado === "incompleto") return { filas, completo: false };
    offset += Array.isArray(page) ? page.length : 0;
    if (!page?.length) return { filas, completo: false };
  }

  return { filas, completo: false };
}

async function listarConexionesDelUsuario(usuarioId) {
  const catalogo = await leerConexionesUsuario(usuarioId);
  return catalogo.filas;
}

async function existeConversacionEnConexion(usuarioId, numero, conexionId) {
  const rows = await supabaseGet(
    `conversaciones?usuario_id=eq.${uidEnc(usuarioId)}` +
      `&cliente_numero=eq.${encodeURIComponent(numero)}` +
      `&conexion_whatsapp_id=eq.${encodeURIComponent(conexionId)}` +
      `&select=id&limit=1`
  );
  return Array.isArray(rows) && rows.length > 0;
}

async function obtenerConexionPropia(usuarioId, conexionId) {
  const id = textoConexion(conexionId);
  if (!usuarioId || !id) return null;

  const directas = await supabaseGet(
    `conexiones_whatsapp?id=eq.${encodeURIComponent(id)}&usuario_id=eq.${uidEnc(usuarioId)}&select=id,nombre,numero,phone_id&limit=1`
  );
  if (directas[0]) return directas[0];

  const propias = await listarConexionesDelUsuario(usuarioId);
  return (
    propias.find((row) => claveConexion(row?.id) === claveConexion(id)) || null
  );
}

/**
 * Conexiones del cliente según conversaciones existentes, solo si
 * además pertenecen al usuario. No consulta seguimientos ni remarketing.
 */
async function listarConexionesValidasDeCliente(usuarioId, numero) {
  const n = normalizeNumero(numero);
  if (!usuarioId || !n) return conCatalogo([], true);

  const catalogo = await leerConexionesUsuario(usuarioId);
  let completo = catalogo.completo;
  const validas = [];

  for (const row of catalogo.filas) {
    const id = textoConexion(row?.id);
    if (!id) continue;
    try {
      const existe = await existeConversacionEnConexion(usuarioId, n, id);
      if (!existe) continue;
      validas.push({
        id,
        nombre: textoConexion(row.nombre),
        numero: textoConexion(row.numero),
        etiqueta: etiquetaConexionCompra(row),
      });
    } catch (err) {
      completo = false;
      log(
        "no se pudo confirmar la conversación de una línea:",
        err.response?.data || err.message
      );
    }
  }

  validas.sort((a, b) => a.etiqueta.localeCompare(b.etiqueta, "es"));
  return conCatalogo(validas, completo);
}

async function resolverConexionParaCompraManual(usuarioId, numero, body = {}) {
  const datos = body && typeof body === "object" ? body : {};
  const solicitada = textoConexion(
    datos.conexion_whatsapp_id ?? datos.conexionWhatsappId
  );

  let conexionPropia = null;
  if (solicitada) {
    conexionPropia = await obtenerConexionPropia(usuarioId, solicitada);
  }

  const sinConexion = pidioSinConexion(datos);
  const conexionesValidas =
    solicitada || sinConexion
      ? conCatalogo([], true)
      : await listarConexionesValidasDeCliente(usuarioId, numero);

  const decision = decidirConexionCompra({
    conexionSolicitada: solicitada,
    sinConexion,
    conexionesValidas,
    conexionPropia,
    catalogoCompleto: conexionesValidas.catalogoCompleto !== false,
  });

  if (!decision.ok) {
    throw errorCompra(decision.error, decision.status, decision.code, {
      conexiones: decision.conexiones,
    });
  }

  return decision;
}

async function registrarCompraManual(usuarioId, numero, body = {}) {
  const n = normalizeNumero(numero);
  if (!n) {
    throw errorCompra("Número de cliente inválido", 400, "NUMERO_INVALIDO");
  }

  const datos = body && typeof body === "object" ? body : {};
  const operacionId = leerOperacionId(datos);
  const { conexionWhatsappId, modo } = await resolverConexionParaCompraManual(
    usuarioId,
    n,
    datos
  );

  log("compra manual", {
    numero: n,
    modo,
    conexion_whatsapp_id: conexionWhatsappId,
    operacion_id: operacionId,
  });

  const resultado = { repetida: false };
  const fila = await registrarConversion({
    usuarioId,
    clienteNumero: n,
    conexionWhatsappId,
    valor: datos.valor || 0,
    moneda: datos.moneda || "USD",
    origen: "manual",
    conversionId: operacionId,
    exigirRegistro: true,
    resultado,
  });
  if (!fila?.id) {
    throw errorCompra(
      "No se pudo registrar la conversión",
      502,
      "CONVERSION_NO_REGISTRADA"
    );
  }

  await supabasePatch(
    `clientes?numero=eq.${encodeURIComponent(n)}&usuario_id=eq.${uidEnc(usuarioId)}`,
    {
      estado_embudo: "compro",
      ultima_actividad: new Date().toISOString(),
    }
  );
  if (!resultado.repetida) {
    await registrarHistorial(
      usuarioId,
      n,
      "compra",
      "Compra registrada",
      String(datos.valor ?? "")
    );
  }
  const perfil = await getCliente(usuarioId, n);
  return {
    ...perfil,
    compra: {
      conexion_whatsapp_id: conexionWhatsappId,
      modo,
      sin_conexion: !conexionWhatsappId,
    },
  };
}

async function crearRecordatorio(usuarioId, numero, body) {
  const nota = String(body.nota || body.titulo || "Recordatorio").trim();
  const runAt = body.run_at || body.runAt;
  if (!runAt) {
    const err = new Error("Fecha run_at obligatoria");
    err.status = 400;
    throw err;
  }

  const campanaId = require("crypto").randomUUID();
  const row = await supabasePost("seguimientos_programados", {
    campana_id: campanaId,
    usuario_id: usuarioId,
    cliente_numero: numero,
    flujo_id: null,
    nodo_id: "crm_recordatorio",
    paso_index: 0,
    run_at: runAt,
    mensaje_tipo: "texto",
    mensaje_payload: { nota, titulo: nota, crm: true },
    solo_si_no_respondio: false,
    detener_si_responde: false,
    estado: "pendiente",
  });

  await registrarHistorial(usuarioId, numero, "recordatorio", nota, runAt);
  return { ok: true, recordatorio: row };
}

async function bloquearCliente(usuarioId, numero) {
  await supabasePatch(
    `clientes?numero=eq.${encodeURIComponent(numero)}&usuario_id=eq.${uidEnc(usuarioId)}`,
    { estado: "bloqueado" }
  );
  await supabasePost("mensajes", {
    cliente_numero: numero,
    usuario_id: usuarioId,
    direccion: "sistema",
    tipo: "texto",
    contenido: "🚫 Bloqueado desde CRM",
    imagen_url: null,
  });
  return { ok: true, bloqueado: true };
}

async function desbloquearCliente(usuarioId, numero) {
  await supabasePatch(
    `clientes?numero=eq.${encodeURIComponent(numero)}&usuario_id=eq.${uidEnc(usuarioId)}`,
    { estado: "nuevo" }
  );
  return { ok: true, bloqueado: false };
}

async function archivarCliente(usuarioId, numero, archivado) {
  await supabasePatch(
    `clientes?numero=eq.${encodeURIComponent(numero)}&usuario_id=eq.${uidEnc(usuarioId)}`,
    { archivado: !!archivado }
  );
  return { ok: true, archivado: !!archivado };
}

async function eliminarCliente(usuarioId, numero) {
  await supabaseDelete(
    `mensajes?cliente_numero=eq.${encodeURIComponent(numero)}&usuario_id=eq.${uidEnc(usuarioId)}`
  );
  await supabaseDelete(
    `clientes_etiquetas?cliente_numero=eq.${encodeURIComponent(numero)}&usuario_id=eq.${uidEnc(usuarioId)}`
  );
  await supabaseDelete(
    `conversaciones?cliente_numero=eq.${encodeURIComponent(numero)}&usuario_id=eq.${uidEnc(usuarioId)}`
  );
  try {
    await supabaseDelete(
      `crm_conversiones?cliente_numero=eq.${encodeURIComponent(numero)}&usuario_id=eq.${uidEnc(usuarioId)}`
    );
  } catch (err) {
    if (!isSchemaMissingError(err)) throw err;
  }
  await supabaseDelete(
    `seguimientos_programados?cliente_numero=eq.${encodeURIComponent(numero)}&usuario_id=eq.${uidEnc(usuarioId)}`
  ).catch(() => null);
  await supabaseDelete(
    `crm_historial_cliente?cliente_numero=eq.${encodeURIComponent(numero)}&usuario_id=eq.${uidEnc(usuarioId)}`
  ).catch(() => null);
  await supabaseDelete(
    `clientes?numero=eq.${encodeURIComponent(numero)}&usuario_id=eq.${uidEnc(usuarioId)}`
  );
  return { ok: true };
}

async function iniciarFlujo(usuarioId, numero, flujoId) {
  const flujos = await supabaseGet(
    `flujos_builder?id=eq.${encodeURIComponent(flujoId)}&usuario_id=eq.${uidEnc(usuarioId)}&select=id,nombre,data`
  );
  const flujo = flujos[0];
  if (!flujo?.data) {
    const err = new Error("Flujo no encontrado");
    err.status = 404;
    throw err;
  }
  await ejecutarFlujo(numero, flujo.data, usuarioId, flujo.id);
  await registrarHistorial(
    usuarioId,
    numero,
    "flujo",
    `Flujo iniciado: ${flujo.nombre || flujo.id}`,
    flujoId
  );
  return { ok: true, flujo: { id: flujo.id, nombre: flujo.nombre } };
}

async function cancelarSeguimientos(usuarioId, numero) {
  await supabasePatch(
    `seguimientos_programados?cliente_numero=eq.${encodeURIComponent(numero)}&usuario_id=eq.${uidEnc(usuarioId)}&estado=eq.pendiente`,
    { estado: "cancelado", cancelado_en: new Date().toISOString() }
  );
  return { ok: true };
}

async function listFlujos(usuarioId) {
  const flujos = await supabaseGet(
    `flujos_builder?usuario_id=eq.${uidEnc(usuarioId)}&select=id,nombre&order=nombre.asc`
  );
  const activadores = await supabaseGet(
    `activadores?usuario_id=eq.${uidEnc(usuarioId)}&select=id,nombre,flujo_id,frase,activo`
  );
  return { ok: true, flujos, activadores };
}

async function getMetaFilters(usuarioId) {
  const [etiquetas, clientes] = await Promise.all([
    supabaseGet(`etiquetas?usuario_id=eq.${uidEnc(usuarioId)}&select=nombre,color`),
    listClientesRaw(usuarioId),
  ]);
  const paises = [
    ...new Set(
      clientes.map((c) => c.pais || inferPais(c.numero)).filter(Boolean)
    ),
  ].sort();
  return {
    ok: true,
    etiquetas,
    paises,
    embudos: EMBUDOS.map((e) => ({ id: e, label: embudoLabel(e) })),
    fuentes: FUENTES_VALIDAS,
    scores: ["caliente", "medio", "frio"],
  };
}

module.exports = {
  getDashboard,
  listClientes,
  getKanban,
  getCliente,
  getTimeline,
  createCliente,
  updateCliente,
  patchEmbudo,
  addEtiqueta,
  removeEtiqueta,
  registrarCompraManual,
  resolverConexionParaCompraManual,
  listarConexionesValidasDeCliente,
  decidirConexionCompra,
  evaluarPaginaCatalogoConexiones,
  crearRecordatorio,
  bloquearCliente,
  desbloquearCliente,
  archivarCliente,
  eliminarCliente,
  iniciarFlujo,
  cancelarSeguimientos,
  listFlujos,
  getMetaFilters,
  recalcScores,
  normalizeNumero,
  EMBUDOS,
  KANBAN_COLUMNAS,
};
