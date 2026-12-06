/**
 * Límite de caracteres del prompt del nodo OpenAI.
 * FREE y MACBOT (incluye starter/pro): 5000.
 * AGENCY: sin límite.
 *
 * No reescribe nodos. Compara la longitud del prompt resuelto
 * contra la fila ya guardada en flujos_builder (id de flujo + id de nodo).
 */
const { inspeccionarPromptOpenAI } = require("./openaiAgentService");
const { leerPlanUsuarioConfiable } = require("./planesService");

const LIMITE_PROMPT_OPENAI = 5000;

function esNodoOpenAI(nodo) {
  if (!nodo || typeof nodo !== "object") return false;
  const tipo = String(nodo.tipo || nodo.type || "").trim();
  if (tipo === "openai_agent") return true;
  const className = String(nodo.className || "");
  if (className.includes("openai-agent-node")) return true;
  const html = String(nodo.html || "");
  return html.includes("openai-agent-data");
}

function idNodo(nodo) {
  return String(nodo?.id || "").trim();
}

function hayIdsDuplicados(nodos) {
  const vistos = new Set();
  for (const nodo of nodos) {
    const id = idNodo(nodo);
    if (!id) continue;
    if (vistos.has(id)) return true;
    vistos.add(id);
  }
  return false;
}

function extraerNodosGuardados(data) {
  if (data == null) return { ok: true, nodos: [] };
  let block = data;
  if (typeof block === "string") {
    try {
      block = JSON.parse(block);
    } catch (e) {
      return { ok: false, motivo: "data_ileible" };
    }
  }
  if (!block || typeof block !== "object" || Array.isArray(block)) {
    return { ok: false, motivo: "data_ileible" };
  }
  if (block.nodos == null) return { ok: true, nodos: [] };
  if (!Array.isArray(block.nodos)) return { ok: false, motivo: "nodos_invalidos" };
  return { ok: true, nodos: block.nodos };
}

function indexarPromptsGuardados(nodos) {
  if (hayIdsDuplicados(nodos)) {
    return { ok: false, motivo: "id_duplicado" };
  }
  const map = new Map();
  for (const nodo of nodos) {
    if (!esNodoOpenAI(nodo)) continue;
    const id = idNodo(nodo);
    if (!id) return { ok: false, motivo: "id_ausente" };
    const lectura = inspeccionarPromptOpenAI(nodo);
    if (!lectura.ok) {
      return { ok: false, motivo: lectura.motivo, nodoId: id };
    }
    map.set(id, lectura);
  }
  return { ok: true, map };
}

function rechazar(code, extra) {
  return { ok: false, code, limite: LIMITE_PROMPT_OPENAI, ...(extra || {}) };
}

/**
 * @param {{
 *   esAgency: boolean,
 *   modo: "actualizacion"|"creacion"|"importacion",
 *   nodosEntrantes: unknown,
 *   dataGuardada?: unknown
 * }} opts
 */
function validarLimitePromptOpenAI(opts) {
  const modo = opts?.modo;
  const nodosEntrantes = opts?.nodosEntrantes;

  if (!Array.isArray(nodosEntrantes)) {
    return rechazar("NODOS_INVALIDOS");
  }

  if (hayIdsDuplicados(nodosEntrantes)) {
    return rechazar("NODO_ID_AMBIGUO");
  }

  const esAgency = opts?.esAgency === true;

  let base = null;
  if (modo === "actualizacion") {
    const guardados = extraerNodosGuardados(opts?.dataGuardada);
    if (!guardados.ok) {
      return rechazar("ORIGINAL_NO_CONFIABLE", { motivo: guardados.motivo });
    }
    const index = indexarPromptsGuardados(guardados.nodos);
    if (!index.ok) {
      return rechazar("ORIGINAL_NO_CONFIABLE", {
        motivo: index.motivo,
        nodoId: index.nodoId || null,
      });
    }
    base = index.map;
  }

  for (const nodo of nodosEntrantes) {
    if (!esNodoOpenAI(nodo)) continue;
    const id = idNodo(nodo);
    const lectura = inspeccionarPromptOpenAI(nodo);
    if (!lectura.ok) {
      return rechazar("PROMPT_NO_CONFIABLE", { nodoId: id || null, motivo: lectura.motivo });
    }

    if (esAgency) continue;

    const anterior = id && base ? base.get(id) : null;
    if (!anterior) {
      if (lectura.longitud > LIMITE_PROMPT_OPENAI) {
        return rechazar("PROMPT_LIMITE", {
          nodoId: id || null,
          longitud: lectura.longitud,
          maximo: LIMITE_PROMPT_OPENAI,
        });
      }
      continue;
    }

    if (anterior.longitud > LIMITE_PROMPT_OPENAI) {
      if (lectura.longitud > anterior.longitud) {
        return rechazar("PROMPT_AUMENTO", {
          nodoId: id,
          longitud: lectura.longitud,
          anterior: anterior.longitud,
        });
      }
      continue;
    }

    if (lectura.longitud > LIMITE_PROMPT_OPENAI) {
      return rechazar("PROMPT_LIMITE", {
        nodoId: id,
        longitud: lectura.longitud,
        maximo: LIMITE_PROMPT_OPENAI,
      });
    }
  }

  return { ok: true, exento: esAgency };
}

function mensajeLimitePromptOpenAI(resultado, contexto) {
  const cierre = contexto === "importacion"
    ? "La importación no se realizó."
    : "El flujo no se guardó.";
  const nodo = resultado?.nodoId ? ` del nodo ${resultado.nodoId}` : "";

  switch (resultado?.code) {
    case "PLAN_NO_VERIFICADO":
      return contexto === "importacion"
        ? "No se pudo verificar el plan. La importación no se realizó."
        : "No se pudo verificar el plan. El flujo no se guardó.";
    case "PROMPT_AUMENTO":
      return `No se puede ampliar el prompt${nodo}. Puedes reducirlo o dejarlo igual. ${cierre}`;
    case "PROMPT_LIMITE":
      return `El prompt${nodo} supera el máximo de ${LIMITE_PROMPT_OPENAI} caracteres. ${cierre}`;
    case "PROMPT_NO_CONFIABLE":
      return `No se pudo leer el prompt${nodo}. ${cierre}`;
    case "ORIGINAL_NO_CONFIABLE":
      return `No se pudo verificar el prompt original guardado. ${cierre}`;
    case "NODO_ID_AMBIGUO":
      return `Hay nodos con el mismo identificador. ${cierre}`;
    case "NODOS_INVALIDOS":
      return `La lista de nodos no es válida. ${cierre}`;
    default:
      return `No se pudo validar el prompt del nodo OpenAI. ${cierre}`;
  }
}

function estadoHttpLimitePrompt(resultado) {
  if (resultado?.code === "PLAN_NO_VERIFICADO") return 503;
  return 400;
}

async function validarEscrituraPromptOpenAI({ usuarioId, modo, nodosEntrantes, dataGuardada }) {
  const plan = await leerPlanUsuarioConfiable(usuarioId);
  if (!plan.ok) {
    return { ok: false, code: "PLAN_NO_VERIFICADO", motivo: plan.motivo };
  }
  return validarLimitePromptOpenAI({
    esAgency: plan.esAgency,
    modo,
    nodosEntrantes,
    dataGuardada,
  });
}

module.exports = {
  LIMITE_PROMPT_OPENAI,
  validarLimitePromptOpenAI,
  validarEscrituraPromptOpenAI,
  mensajeLimitePromptOpenAI,
  estadoHttpLimitePrompt,
};
