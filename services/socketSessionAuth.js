/**
 * Autenticación Socket.IO con la sesión Express existente.
 * La identidad sale de req.session.usuario.id; el cliente no acredita usuarioId.
 */

const { room } = require("./realtimeService");

const SESSION_REVALIDATE_MS = 60 * 1000;
const socketsBySession = new Map();

let sessionStoreRef = null;
let revalidateTimer = null;
let revalidateInFlight = false;

function normalizeUserId(id) {
  if (id == null) return null;
  const value = String(id).trim();
  return value || null;
}

function getSessionUserId(session) {
  return normalizeUserId(session?.usuario?.id);
}

function wrapSessionMiddleware(sessionMiddleware) {
  return function socketSessionMiddleware(req, res, next) {
    sessionMiddleware(req, res, (err) => {
      if (err) return next(err);
      next();
    });
  };
}

function requireAuthenticatedEngineRequest(req, res, next) {
  const usuarioId = getSessionUserId(req.session);
  const sessionId = typeof req.sessionID === "string" ? req.sessionID.trim() : "";
  if (!usuarioId || !sessionId) {
    return next(new Error("unauthorized"));
  }
  next();
}

function authenticateSocketHandshake(socket, next) {
  const req = socket.request || {};
  const usuarioId = getSessionUserId(req.session);
  const sessionId = typeof req.sessionID === "string" ? req.sessionID.trim() : "";

  if (!usuarioId || !sessionId) {
    return next(new Error("unauthorized"));
  }

  socket.data.usuarioId = usuarioId;
  socket.data.sessionId = sessionId;
  next();
}

function registerSocket(socket) {
  const sessionId = socket?.data?.sessionId;
  if (!sessionId) return;
  if (!socketsBySession.has(sessionId)) {
    socketsBySession.set(sessionId, new Set());
  }
  socketsBySession.get(sessionId).add(socket);
}

function unregisterSocket(socket) {
  const sessionId = socket?.data?.sessionId;
  if (!sessionId) return;
  const sockets = socketsBySession.get(sessionId);
  if (!sockets) return;
  sockets.delete(socket);
  if (sockets.size === 0) socketsBySession.delete(sessionId);
}

function ensureOwnRoomOnly(socket) {
  const usuarioId = socket?.data?.usuarioId;
  if (!usuarioId) return false;

  const ownRoom = room(usuarioId);
  for (const joined of socket.rooms) {
    if (joined !== socket.id && joined !== ownRoom) {
      socket.leave(joined);
    }
  }
  socket.join(ownRoom);
  return true;
}

function handleJoinUser(socket, requestedUsuarioId) {
  const sessionUserId = socket?.data?.usuarioId;
  if (!sessionUserId) {
    socket.disconnect(true);
    return { ok: false, reason: "unauthenticated" };
  }

  ensureOwnRoomOnly(socket);

  const requested = normalizeUserId(requestedUsuarioId);
  if (requested && requested !== sessionUserId) {
    console.warn("[socket-auth] join-user rechazado: el identificador no coincide con la sesión");
    return { ok: false, reason: "mismatch" };
  }

  return { ok: true, reason: "own-room" };
}

function bindAuthenticatedConnection(socket) {
  registerSocket(socket);
  ensureOwnRoomOnly(socket);

  socket.on("join-user", (usuarioId) => {
    handleJoinUser(socket, usuarioId);
  });

  socket.on("disconnect", () => {
    unregisterSocket(socket);
    console.log("🔴 Cliente desconectado:", socket.id);
  });

  console.log("🟢 Cliente conectado al inbox:", socket.id);
}

function loadSessionFromStore(store, sessionId) {
  return new Promise((resolve, reject) => {
    if (!store || typeof store.get !== "function") {
      reject(new Error("session_store_unavailable"));
      return;
    }
    store.get(sessionId, (err, sess) => {
      if (err) reject(err);
      else resolve(sess || null);
    });
  });
}

async function revalidateSocketSession(socket, store = sessionStoreRef) {
  const sessionId = socket?.data?.sessionId;
  const usuarioId = socket?.data?.usuarioId;
  if (!sessionId || !usuarioId) {
    socket.disconnect(true);
    return { ok: false, reason: "missing_identity" };
  }

  let session;
  try {
    session = await loadSessionFromStore(store, sessionId);
  } catch (err) {
    console.warn("[socket-auth] no se pudo confirmar la sesión; se cierra el socket");
    socket.disconnect(true);
    return { ok: false, reason: "store_error" };
  }

  const currentUserId = getSessionUserId(session);
  if (!currentUserId || currentUserId !== usuarioId) {
    socket.disconnect(true);
    return { ok: false, reason: "session_invalid" };
  }

  return { ok: true };
}

async function revalidateSessionSockets(sessionId, sockets, store) {
  let session;
  try {
    session = await loadSessionFromStore(store, sessionId);
  } catch (err) {
    console.warn("[socket-auth] no se pudo confirmar la sesión; se cierra el socket");
    const results = [];
    for (const socket of sockets) {
      socket.disconnect(true);
      results.push({ ok: false, reason: "store_error" });
    }
    return results;
  }

  const currentUserId = getSessionUserId(session);
  const results = [];
  for (const socket of sockets) {
    const usuarioId = socket?.data?.usuarioId;
    if (!currentUserId || !usuarioId || currentUserId !== usuarioId) {
      socket.disconnect(true);
      results.push({ ok: false, reason: "session_invalid" });
    } else {
      results.push({ ok: true });
    }
  }
  return results;
}

async function revalidateAllSockets(store = sessionStoreRef) {
  if (revalidateInFlight) {
    return { skipped: true, results: [] };
  }

  revalidateInFlight = true;
  try {
    const snapshot = [];
    for (const [sessionId, set] of socketsBySession.entries()) {
      snapshot.push([sessionId, [...set]]);
    }

    const results = [];
    for (const [sessionId, sockets] of snapshot) {
      const sessionResults = await revalidateSessionSockets(sessionId, sockets, store);
      results.push(...sessionResults);
    }
    return results;
  } finally {
    revalidateInFlight = false;
  }
}

function disconnectSocketsForSession(sessionId) {
  const sid = typeof sessionId === "string" ? sessionId.trim() : "";
  if (!sid) return 0;

  const sockets = socketsBySession.get(sid);
  if (!sockets || sockets.size === 0) return 0;

  const toClose = [...sockets];
  for (const socket of toClose) {
    sockets.delete(socket);
    try {
      socket.disconnect(true);
    } catch (_) {
      unregisterSocket(socket);
    }
  }

  const remaining = socketsBySession.get(sid);
  if (remaining === sockets && remaining.size === 0) {
    socketsBySession.delete(sid);
  }
  return toClose.length;
}

function cerrarSocketsDeSesionHttp(req) {
  if (!req?.session?.usuario) return 0;
  return disconnectSocketsForSession(req.sessionID);
}

function startSessionRevalidation(store, intervalMs = SESSION_REVALIDATE_MS) {
  sessionStoreRef = store || null;
  if (revalidateTimer) {
    clearInterval(revalidateTimer);
    revalidateTimer = null;
  }
  if (!sessionStoreRef) return null;

  revalidateTimer = setInterval(() => {
    if (revalidateInFlight) return;
    revalidateAllSockets(sessionStoreRef).catch(() => {
      console.warn("[socket-auth] error revalidando sesiones de sockets");
    });
  }, intervalMs);
  if (typeof revalidateTimer.unref === "function") revalidateTimer.unref();
  return revalidateTimer;
}

function stopSessionRevalidation() {
  if (revalidateTimer) {
    clearInterval(revalidateTimer);
    revalidateTimer = null;
  }
}

function isSessionRevalidationActive() {
  return revalidateTimer != null;
}

function resetSocketRegistryForTests() {
  socketsBySession.clear();
  stopSessionRevalidation();
  sessionStoreRef = null;
  revalidateInFlight = false;
}

function getRegisteredSessionCount() {
  return socketsBySession.size;
}

function getRegisteredSocketCount(sessionId) {
  return socketsBySession.get(sessionId)?.size || 0;
}

function parseOrigin(value) {
  const raw = String(value || "").trim();
  if (!raw) return null;
  try {
    return new URL(raw).origin;
  } catch (_) {
    return null;
  }
}

function collectAllowedSocketOrigins(env = process.env) {
  const origins = new Set();
  const corsOrigin = String(env.CORS_ORIGIN || "");
  corsOrigin
    .split(",")
    .map((item) => parseOrigin(item))
    .filter(Boolean)
    .forEach((origin) => origins.add(origin));

  const appOrigin = parseOrigin(env.APP_URL);
  if (appOrigin) origins.add(appOrigin);

  return [...origins];
}

function firstHeaderValue(value) {
  const raw = Array.isArray(value) ? value[0] : value;
  return String(raw || "")
    .split(",")[0]
    .trim();
}

function isSafeHostHeader(host) {
  if (!host || host.length > 253) return false;
  if (/[/\s\\@]/.test(host)) return false;
  return /^(?:\[[0-9A-Fa-f:.]+\]|[A-Za-z0-9._-]+)(?::\d{1,5})?$/.test(host);
}

function canonicalHostPort(host) {
  const raw = String(host || "").trim().toLowerCase();
  if (!isSafeHostHeader(raw)) return null;
  return raw.replace(/:(80|443)$/, "");
}

function hostFromOrigin(origin) {
  try {
    return canonicalHostPort(new URL(origin).host);
  } catch (_) {
    return null;
  }
}

function readRequestHost(req) {
  const headerHost = firstHeaderValue(req?.headers?.host);
  return canonicalHostPort(headerHost);
}

function resolveRequestOrigin(req, env = process.env) {
  void env;
  if (!req?.headers) return null;

  const host = readRequestHost(req);
  if (!host) return null;

  const proto = req.socket?.encrypted || req.connection?.encrypted ? "https" : "http";
  try {
    return new URL(`${proto}://${host}`).origin;
  } catch (_) {
    return null;
  }
}

function isSameHostAsRequest(origin, req) {
  const requestHost = readRequestHost(req);
  const originHost = hostFromOrigin(origin);
  return Boolean(requestHost && originHost && requestHost === originHost);
}

function evaluateSocketOriginAccess(originHeader, req, env = process.env) {
  const rawOrigin = originHeader == null ? "" : String(originHeader).trim();
  if (!rawOrigin) {
    return { ok: true, reason: "no-origin" };
  }

  const origin = parseOrigin(rawOrigin);
  if (!origin || rawOrigin === "null") {
    return { ok: false, reason: "invalid-origin" };
  }

  const allowed = collectAllowedSocketOrigins(env);
  if (allowed.includes(origin)) {
    return { ok: true, reason: "allowlist" };
  }

  if (isSameHostAsRequest(origin, req)) {
    return { ok: true, reason: "same-origin" };
  }

  return { ok: false, reason: "origin-denied" };
}

function requireAllowedSocketOrigin(options = {}) {
  const env = options.env || process.env;
  return function socketOriginMiddleware(req, res, next) {
    const decision = evaluateSocketOriginAccess(req?.headers?.origin, req, env);
    if (!decision.ok) {
      return next(new Error("forbidden_origin"));
    }
    next();
  };
}

function createSocketAllowRequest(env = process.env) {
  return function allowSocketRequest(req, callback) {
    const decision = evaluateSocketOriginAccess(req?.headers?.origin, req, env);
    if (!decision.ok) {
      callback("forbidden_origin", false);
      return;
    }
    callback(null, true);
  };
}

function buildSocketCorsOptions(env = process.env) {
  const allowed = collectAllowedSocketOrigins(env);

  return {
    credentials: true,
    origin(origin, callback) {
      if (!origin) {
        callback(null, true);
        return;
      }
      const normalized = parseOrigin(origin);
      if (normalized && allowed.includes(normalized)) {
        callback(null, true);
        return;
      }
      callback(null, false);
    },
  };
}

function attachSocketSessionAuth(io, sessionMiddleware, options = {}) {
  const store = options.store || null;
  const env = options.env || process.env;
  sessionStoreRef = store;

  io.engine.use(requireAllowedSocketOrigin({ env }));
  io.engine.use(wrapSessionMiddleware(sessionMiddleware));
  io.engine.use(requireAuthenticatedEngineRequest);
  io.use(authenticateSocketHandshake);
  io.on("connection", bindAuthenticatedConnection);

  if (options.revalidate !== false) {
    startSessionRevalidation(store, options.intervalMs);
  }

  return io;
}

module.exports = {
  SESSION_REVALIDATE_MS,
  normalizeUserId,
  getSessionUserId,
  wrapSessionMiddleware,
  requireAuthenticatedEngineRequest,
  authenticateSocketHandshake,
  registerSocket,
  unregisterSocket,
  ensureOwnRoomOnly,
  handleJoinUser,
  bindAuthenticatedConnection,
  loadSessionFromStore,
  revalidateSocketSession,
  revalidateAllSockets,
  disconnectSocketsForSession,
  cerrarSocketsDeSesionHttp,
  startSessionRevalidation,
  stopSessionRevalidation,
  isSessionRevalidationActive,
  resetSocketRegistryForTests,
  getRegisteredSessionCount,
  getRegisteredSocketCount,
  collectAllowedSocketOrigins,
  resolveRequestOrigin,
  evaluateSocketOriginAccess,
  requireAllowedSocketOrigin,
  createSocketAllowRequest,
  buildSocketCorsOptions,
  attachSocketSessionAuth,
};
