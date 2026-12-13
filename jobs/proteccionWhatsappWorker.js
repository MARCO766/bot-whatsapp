/**
 * Monitor periódico de calidad WhatsApp.
 * Desactivado salvo PROTECCION_WHATSAPP_ENABLED=true.
 * Un tick fallido no se propaga a Express ni a los workers de seguimiento.
 */
const { sincronizarConexion } = require("../services/proteccionWhatsapp/sincronizar");
const { consultarCalidadNumero } = require("../services/proteccionWhatsapp/consultaCalidad");
const repositorioDefault = require("../services/proteccionWhatsapp/repositorio");

const INTERVALO_DEFECTO_MS = 15 * 60 * 1000;

function workerHabilitado(env = process.env) {
  const valor = String(env.PROTECCION_WHATSAPP_ENABLED || "").trim().toLowerCase();
  return valor === "true" || valor === "1";
}

function intervaloMs(env = process.env, explicito) {
  const crudo = explicito != null ? explicito : env.PROTECCION_WHATSAPP_POLL_MS;
  const n = parseInt(crudo, 10);
  if (!Number.isFinite(n) || n < 60000) return INTERVALO_DEFECTO_MS;
  return n;
}

async function ejecutarCiclo(deps = {}) {
  const repo = deps.repo || repositorioDefault;
  const consultar = deps.consultar || consultarCalidadNumero;
  const conexiones = await repo.listarConexionesMonitor();
  const resumen = { lineas: 0, errores: 0 };

  for (const conexion of conexiones) {
    resumen.lineas += 1;
    try {
      await sincronizarConexion(conexion, { repo, consultar });
    } catch (error) {
      resumen.errores += 1;
      console.error("[PROTECCION_WHATSAPP] linea omitida", {
        conexion_whatsapp_id: conexion?.id || null,
        usuario_id: conexion?.usuario_id || null,
        mensaje: error?.message || "error",
      });
    }
  }

  return resumen;
}

async function startProteccionWhatsappWorker(opciones = {}) {
  const env = opciones.env || process.env;
  if (!workerHabilitado(env)) {
    console.log("[PROTECCION_WHATSAPP] worker desactivado");
    return { iniciado: false, motivo: "desactivado", detener() {} };
  }

  const ciclo = opciones.ejecutarCiclo || (() => ejecutarCiclo(opciones));
  const espera = intervaloMs(env, opciones.intervaloMs);
  let enCurso = false;
  let intervalId = null;

  const tick = () => {
    if (enCurso) {
      console.log("[PROTECCION_WHATSAPP] tick omitido (ciclo anterior en curso)");
      return;
    }
    enCurso = true;
    Promise.resolve()
      .then(() => ciclo())
      .catch((error) => {
        console.error("[PROTECCION_WHATSAPP] ciclo falló", error?.message || error);
      })
      .finally(() => {
        enCurso = false;
      });
  };

  intervalId = setInterval(tick, espera);
  if (typeof intervalId.unref === "function") intervalId.unref();

  console.log("[PROTECCION_WHATSAPP] worker activo", { intervalo_ms: espera });
  return {
    iniciado: true,
    motivo: "activo",
    intervaloMs: espera,
    detener() {
      if (intervalId) clearInterval(intervalId);
      intervalId = null;
    },
  };
}

module.exports = {
  INTERVALO_DEFECTO_MS,
  workerHabilitado,
  ejecutarCiclo,
  startProteccionWhatsappWorker,
};
