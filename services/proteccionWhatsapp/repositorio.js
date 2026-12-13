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

const SELECT_CONEXION = "id,usuario_id,nombre,numero,phone_id,token,activo";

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
      `${supabaseUrl}/rest/v1/conexiones_whatsapp?usuario_id=eq.${enc(usuarioId)}&select=${SELECT_CONEXION}&order=creado_en.desc`,
      { headers: headers() }
    );
    return Array.isArray(res.data) ? res.data : [];
  }

  async function listarConexionesMonitor() {
    if (!supabaseUrl || !supabaseKey) return [];
    const res = await http.get(
      `${supabaseUrl}/rest/v1/conexiones_whatsapp?select=${SELECT_CONEXION}&order=creado_en.asc`,
      { headers: headers() }
    );
    return Array.isArray(res.data) ? res.data : [];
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

  async function guardarEstado(fila) {
    const cuerpo = cuerpoEstado(fila);
    exigirIdentidad(cuerpo.usuario_id, cuerpo.conexion_whatsapp_id);
    if (!supabaseUrl || !supabaseKey) {
      const err = new Error("Supabase no configurado");
      err.status = 503;
      throw err;
    }

    const actual = await obtenerEstado(cuerpo.usuario_id, cuerpo.conexion_whatsapp_id);
    const filtro =
      `usuario_id=eq.${enc(cuerpo.usuario_id)}` +
      `&conexion_whatsapp_id=eq.${enc(cuerpo.conexion_whatsapp_id)}`;
    const opciones = {
      headers: headers({
        "Content-Type": "application/json",
        Prefer: "return=minimal",
      }),
    };

    if (actual) {
      await http.patch(`${supabaseUrl}/rest/v1/${TABLA_ESTADO}?${filtro}`, cuerpo, opciones);
    } else {
      await http.post(`${supabaseUrl}/rest/v1/${TABLA_ESTADO}`, cuerpo, opciones);
    }
    return cuerpo;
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
    listarConexionesMonitor,
    listarEstados,
    listarAlertas,
    obtenerEstado,
    guardarEstado,
    insertarAlerta,
  };
}

const repositorio = crearRepositorio();

module.exports = {
  crearRepositorio,
  COLUMNAS_ESTADO,
  COLUMNAS_ALERTA,
  listarConexionesUsuario: (...args) => repositorio.listarConexionesUsuario(...args),
  listarConexionesMonitor: (...args) => repositorio.listarConexionesMonitor(...args),
  listarEstados: (...args) => repositorio.listarEstados(...args),
  listarAlertas: (...args) => repositorio.listarAlertas(...args),
  obtenerEstado: (...args) => repositorio.obtenerEstado(...args),
  guardarEstado: (...args) => repositorio.guardarEstado(...args),
  insertarAlerta: (...args) => repositorio.insertarAlerta(...args),
};
