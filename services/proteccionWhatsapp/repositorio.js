/**
 * Persistencia de Protección WhatsApp.
 * Lee credenciales de conexiones_whatsapp solo en el servidor.
 * No escribe tokens y no borra historial al desconectar una línea.
 */
const axios = require("axios");
const { withSchemaFallback } = require("../supabaseSafe");

const TABLA_ESTADO = "proteccion_whatsapp_estado";
const TABLA_ALERTAS = "proteccion_whatsapp_alertas";

const COLUMNAS_ESTADO = [
  "usuario_id",
  "conexion_whatsapp_id",
  "phone_id",
  "display_phone_number",
  "quality_rating",
  "status",
  "messaging_limit_tier",
  "throughput_level",
  "consulta_ok",
  "error_codigo",
  "error_detalle",
  "consultado_en",
  "actualizado_en",
];

const COLUMNAS_ALERTA = [
  "usuario_id",
  "conexion_whatsapp_id",
  "phone_id",
  "campo",
  "valor_anterior",
  "valor_nuevo",
  "creado_en",
];

const SELECT_CONEXION_PANEL = "id,usuario_id,nombre,numero,phone_id,activo";
const SELECT_CONEXION_PROPIA = "id,usuario_id,nombre,numero,phone_id,token,activo";
const ERROR_CONSULTA_EN_CURSO = "consulta_en_curso";
const VIGENCIA_RECLAMO_MS = 60 * 1000;

function textoPlano(valor) {
  return String(valor ?? "").trim();
}

function esConflictoUnico(error) {
  const status = Number(error?.response?.status);
  const code = String(error?.response?.data?.code || "");
  return status === 409 || code === "23505";
}

function reclamoSigueEnCurso(estado, ahoraIso) {
  if (textoPlano(estado?.error_codigo) !== ERROR_CONSULTA_EN_CURSO) return false;
  const marca = Date.parse(estado.actualizado_en);
  const ahora = Date.parse(ahoraIso);
  if (!Number.isFinite(marca) || !Number.isFinite(ahora)) return true;
  return ahora - marca < VIGENCIA_RECLAMO_MS;
}

function crearRepositorio(deps = {}) {
  const http = deps.http || axios;
  const supabaseUrl = deps.supabaseUrl || process.env.SUPABASE_URL;
  const supabaseKey = deps.supabaseKey || process.env.SUPABASE_SECRET_KEY;

  function headers(extra = {}) {
    return {
      apikey: supabaseKey,
      Authorization: `Bearer ${supabaseKey}`,
      ...extra,
    };
  }

  function enc(valor) {
    return encodeURIComponent(String(valor));
  }

  function exigirIdentidad(usuarioId, conexionId) {
    if (!usuarioId || !conexionId) {
      const err = new Error("usuario_id y conexion_whatsapp_id son obligatorios");
      err.status = 400;
      throw err;
    }
  }

  function cuerpoEstado(fila) {
    const cuerpo = {};
    for (const columna of COLUMNAS_ESTADO) {
      if (fila?.[columna] !== undefined) cuerpo[columna] = fila[columna];
    }
    return cuerpo;
  }

  function cuerpoAlerta(fila) {
    const cuerpo = {};
    for (const columna of COLUMNAS_ALERTA) {
      if (fila?.[columna] !== undefined) cuerpo[columna] = fila[columna];
    }
    if (!cuerpo.creado_en) cuerpo.creado_en = new Date().toISOString();
    return cuerpo;
  }

  async function leerTabla(tabla, query, label) {
    if (!supabaseUrl || !supabaseKey) return [];
    return withSchemaFallback(
      async () => {
        const res = await http.get(`${supabaseUrl}/rest/v1/${tabla}?${query}`, {
          headers: headers(),
        });
        return Array.isArray(res.data) ? res.data : [];
      },
      { emptyArray: true, label }
    );
  }

  async function listarConexionesUsuario(usuarioId) {
    if (!usuarioId || !supabaseUrl || !supabaseKey) return [];
    const res = await http.get(
      `${supabaseUrl}/rest/v1/conexiones_whatsapp?usuario_id=eq.${enc(usuarioId)}&select=${SELECT_CONEXION_PANEL}&order=creado_en.desc`,
      { headers: headers() }
    );
    return Array.isArray(res.data) ? res.data : [];
  }

  async function obtenerConexionPropia(usuarioId, conexionId) {
    if (!usuarioId || !conexionId || !supabaseUrl || !supabaseKey) return null;
    const res = await http.get(
      `${supabaseUrl}/rest/v1/conexiones_whatsapp?id=eq.${enc(conexionId)}&usuario_id=eq.${enc(usuarioId)}&select=${SELECT_CONEXION_PROPIA}&limit=1`,
      { headers: headers() }
    );
    const fila = Array.isArray(res.data) ? res.data[0] : null;
    if (!fila) return null;
    if (String(fila.usuario_id) !== String(usuarioId)) return null;
    if (String(fila.id) !== String(conexionId)) return null;
    return fila;
  }

  async function listarEstados(usuarioId) {
    if (!usuarioId) return [];
    return leerTabla(
      TABLA_ESTADO,
      `usuario_id=eq.${enc(usuarioId)}&select=${COLUMNAS_ESTADO.join(",")}`,
      TABLA_ESTADO
    );
  }

  async function listarAlertas(usuarioId, limite = 20) {
    if (!usuarioId) return [];
    const tope = Math.min(Math.max(Number(limite) || 20, 1), 50);
    return leerTabla(
      TABLA_ALERTAS,
      `usuario_id=eq.${enc(usuarioId)}&select=id,${COLUMNAS_ALERTA.join(",")}&order=creado_en.desc&limit=${tope}`,
      TABLA_ALERTAS
    );
  }

  async function obtenerEstado(usuarioId, conexionId) {
    exigirIdentidad(usuarioId, conexionId);
    const filas = await leerTabla(
      TABLA_ESTADO,
      `usuario_id=eq.${enc(usuarioId)}&conexion_whatsapp_id=eq.${enc(conexionId)}&select=${COLUMNAS_ESTADO.join(",")}&limit=1`,
      TABLA_ESTADO
    );
    return filas[0] || null;
  }

  async function guardarEstado(fila, opcionesEstado = {}) {
    const cuerpo = cuerpoEstado(fila);
    exigirIdentidad(cuerpo.usuario_id, cuerpo.conexion_whatsapp_id);
    if (!supabaseUrl || !supabaseKey) {
      const err = new Error("Supabase no configurado");
      err.status = 503;
      throw err;
    }

    const traeVersion = Object.prototype.hasOwnProperty.call(opcionesEstado, "anterior");
    const actual = traeVersion
      ? opcionesEstado.anterior
      : await obtenerEstado(cuerpo.usuario_id, cuerpo.conexion_whatsapp_id);
    const filtro =
      `usuario_id=eq.${enc(cuerpo.usuario_id)}` +
      `&conexion_whatsapp_id=eq.${enc(cuerpo.conexion_whatsapp_id)}`;
    const opciones = {
      headers: headers({
        "Content-Type": "application/json",
        Prefer: "return=representation",
      }),
    };

    if (actual) {
      const version = textoPlano(actual.actualizado_en);
      if (!version) return { aplicado: false, cuerpo };
      const res = await http.patch(
        `${supabaseUrl}/rest/v1/${TABLA_ESTADO}?${filtro}&actualizado_en=eq.${enc(version)}`,
        cuerpo,
        opciones
      );
      const filas = Array.isArray(res?.data) ? res.data : [];
      return { aplicado: filas.length > 0, cuerpo };
    }

    try {
      await http.post(`${supabaseUrl}/rest/v1/${TABLA_ESTADO}`, cuerpo, opciones);
      return { aplicado: true, cuerpo };
    } catch (error) {
      if (esConflictoUnico(error)) return { aplicado: false, cuerpo };
      throw error;
    }
  }

  async function reclamarConsulta({ usuarioId, conexionId, phoneId, ahora } = {}) {
    exigirIdentidad(usuarioId, conexionId);
    if (!supabaseUrl || !supabaseKey) {
      const err = new Error("Supabase no configurado");
      err.status = 503;
      throw err;
    }

    const momento = textoPlano(ahora) || new Date().toISOString();
    const actual = await obtenerEstado(usuarioId, conexionId);
    if (actual && reclamoSigueEnCurso(actual, momento)) {
      return { reclamado: false, estado: actual, anterior: actual };
    }

    const filtro =
      `usuario_id=eq.${enc(usuarioId)}` +
      `&conexion_whatsapp_id=eq.${enc(conexionId)}`;
    const opciones = {
      headers: headers({
        "Content-Type": "application/json",
        Prefer: "return=representation",
      }),
    };

    if (actual) {
      const version = textoPlano(actual.actualizado_en);
      if (!version) return { reclamado: false, estado: actual, anterior: actual };
      const res = await http.patch(
        `${supabaseUrl}/rest/v1/${TABLA_ESTADO}?${filtro}&actualizado_en=eq.${enc(version)}`,
        {
          actualizado_en: momento,
          error_codigo: ERROR_CONSULTA_EN_CURSO,
          error_detalle: null,
        },
        opciones
      );
      const filas = Array.isArray(res?.data) ? res.data : [];
      if (!filas.length) {
        const vigente = await obtenerEstado(usuarioId, conexionId);
        return { reclamado: false, estado: vigente || actual, anterior: actual };
      }
      return { reclamado: true, anterior: actual, version: momento, estado: filas[0] };
    }

    try {
      const cuerpo = {
        usuario_id: usuarioId,
        conexion_whatsapp_id: conexionId,
        phone_id: textoPlano(phoneId),
        consulta_ok: false,
        error_codigo: ERROR_CONSULTA_EN_CURSO,
        error_detalle: null,
        consultado_en: null,
        actualizado_en: momento,
      };
      const res = await http.post(`${supabaseUrl}/rest/v1/${TABLA_ESTADO}`, cuerpo, opciones);
      const creada = Array.isArray(res?.data) ? res.data[0] : res?.data;
      return {
        reclamado: true,
        anterior: null,
        version: momento,
        estado: creada || cuerpo,
      };
    } catch (error) {
      if (!esConflictoUnico(error)) throw error;
      const vigente = await obtenerEstado(usuarioId, conexionId);
      return { reclamado: false, estado: vigente || null, anterior: null };
    }
  }

  async function insertarAlerta(fila) {
    const cuerpo = cuerpoAlerta(fila);
    exigirIdentidad(cuerpo.usuario_id, cuerpo.conexion_whatsapp_id);
    if (!supabaseUrl || !supabaseKey) {
      const err = new Error("Supabase no configurado");
      err.status = 503;
      throw err;
    }
    await http.post(`${supabaseUrl}/rest/v1/${TABLA_ALERTAS}`, cuerpo, {
      headers: headers({
        "Content-Type": "application/json",
        Prefer: "return=minimal",
      }),
    });
    return cuerpo;
  }

  return {
    listarConexionesUsuario,
    obtenerConexionPropia,
    listarEstados,
    listarAlertas,
    obtenerEstado,
    guardarEstado,
    reclamarConsulta,
    insertarAlerta,
  };
}

const repositorio = crearRepositorio();

module.exports = {
  crearRepositorio,
  COLUMNAS_ESTADO,
  COLUMNAS_ALERTA,
  ERROR_CONSULTA_EN_CURSO,
  listarConexionesUsuario: (...args) => repositorio.listarConexionesUsuario(...args),
  obtenerConexionPropia: (...args) => repositorio.obtenerConexionPropia(...args),
  listarEstados: (...args) => repositorio.listarEstados(...args),
  listarAlertas: (...args) => repositorio.listarAlertas(...args),
  obtenerEstado: (...args) => repositorio.obtenerEstado(...args),
  guardarEstado: (...args) => repositorio.guardarEstado(...args),
  reclamarConsulta: (...args) => repositorio.reclamarConsulta(...args),
  insertarAlerta: (...args) => repositorio.insertarAlerta(...args),
};
