/**
 * Registro de ventas atribuidas al último anuncio válido anterior.
 *
 * PENDIENTE DE MIGRACIÓN:
 * supabase/migrations/create_macbot_venta_atribuciones.sql
 * Si esa tabla ya existe con el esquema anterior:
 * supabase/migrations/alter_macbot_venta_atribuciones_solo_atribuidas.sql
 * No ejecutar desde el agente. Hasta aplicarla, el INSERT de atribución fallará
 * y la conversión ya registrada no se revierte.
 *
 * Solo inserta cuando hay source_type = ad, ctwa_ad_id válido y evento_en
 * anterior a la conversión. Si no hay anuncio válido, no escribe nada.
 * No atribuye ventas históricas en lote.
 * Si ya existe atribución, solo la actualiza cuando aparece un anuncio válido
 * más reciente anterior a la venta. Nunca atribuye un anuncio posterior.
 * El teléfono solo sirve para buscar el lead; no es la identidad de la venta.
 * Un reintento seguro relee la conversión por id y vuelve a atribuir; no crea
 * otra conversión.
 *
 * PENDIENTE DE GRANT:
 * supabase/migrations/grant_macbot_venta_atribuciones_update.sql
 * Sin UPDATE, el INSERT sigue siendo idempotente y la venta no se revierte,
 * pero una atribución ya guardada no podrá subir al anuncio más reciente.
 */
const axios = require("axios");
const { errorMessage } = require("../supabaseSafe");
const {
  seleccionarUltimoAnuncio,
  armarAtribucion,
} = require("./seleccion");

const TABLE = "macbot_venta_atribuciones";
const LEADS = "macbot_ctwa_leads";
const CONVERSIONES = "crm_conversiones";
const SELECT_CONVERSION =
  "id,usuario_id,flujo_id,nodo_id,cliente_numero,conexion_whatsapp_id,valor,moneda,origen,metadata,creado_en";
const LIMITE_REINTENTO_CONVERSIONES = 20;
const TAMANO_PAGINA_REINTENTO = 20;
const SELECT_ATRIBUCION =
  "id,conversion_id,estado,ctwa_ad_id,motivo,evento_en,lead_id";

function texto(valor) {
  if (valor == null) return "";
  return String(valor).trim();
}

function headers(key, extra = {}) {
  return {
    apikey: key,
    Authorization: `Bearer ${key}`,
    ...extra,
  };
}

function logAtribucion(mensaje, extra) {
  if (extra !== undefined) console.log(`[VENTA_ATRIBUCION] ${mensaje}`, extra);
  else console.log(`[VENTA_ATRIBUCION] ${mensaje}`);
}

function logAtribucionError(mensaje, extra) {
  if (extra !== undefined) console.error(`[VENTA_ATRIBUCION] ${mensaje}`, extra);
  else console.error(`[VENTA_ATRIBUCION] ${mensaje}`);
}

function supabaseConfig(deps = {}) {
  const url = deps.supabaseUrl || process.env.SUPABASE_URL;
  const key = deps.supabaseKey || process.env.SUPABASE_SECRET_KEY;
  if (!url || !key) {
    const err = new Error("Supabase no está configurado");
    err.code = "VENTA_ATRIBUCION_CONFIG";
    throw err;
  }
  return { url: String(url).replace(/\/$/, ""), key };
}

function conexionFilter(conexionWhatsappId) {
  const conexion = texto(conexionWhatsappId);
  if (!conexion) return "&conexion_whatsapp_id=is.null";
  return `&conexion_whatsapp_id=eq.${encodeURIComponent(conexion)}`;
}

function tieneConexionWhatsapp(conversion) {
  return Boolean(
    conversion &&
      Object.prototype.hasOwnProperty.call(conversion, "conexion_whatsapp_id")
  );
}

function conversionCompleta(conversion) {
  return Boolean(
    texto(conversion?.id) &&
      texto(conversion?.usuario_id) &&
      texto(conversion?.cliente_numero) &&
      tieneConexionWhatsapp(conversion) &&
      texto(conversion?.creado_en)
  );
}

function camposFaltantes(conversion) {
  const faltan = [];
  if (!texto(conversion?.id)) faltan.push("id");
  if (!texto(conversion?.usuario_id)) faltan.push("usuario_id");
  if (!texto(conversion?.cliente_numero)) faltan.push("cliente_numero");
  if (!tieneConexionWhatsapp(conversion)) faltan.push("conexion_whatsapp_id");
  if (!texto(conversion?.creado_en)) faltan.push("creado_en");
  return faltan;
}

function errorDiagnostico(code, mensaje, cause) {
  const err = new Error(mensaje);
  err.code = code;
  if (cause) err.cause = cause;
  return err;
}

function statusHttp(res) {
  const status = Number(res?.status);
  return Number.isFinite(status) ? status : null;
}

async function getJson(url, deps, key, operacion) {
  const get = typeof deps.get === "function" ? deps.get : (target, cfg) => axios.get(target, cfg);
  let res;
  try {
    res = await get(url, { headers: headers(key) });
  } catch (error) {
    const detail = errorMessage(error).slice(0, 240);
    const code =
      operacion === "leads" ? "VENTA_ATRIBUCION_LEADS" : "VENTA_ATRIBUCION_LECTURA";
    throw errorDiagnostico(code, `No se pudo consultar ${operacion}: ${detail}`, error);
  }

  const status = statusHttp(res);
  if (status != null && (status < 200 || status >= 300)) {
    const code =
      operacion === "leads" ? "VENTA_ATRIBUCION_LEADS" : "VENTA_ATRIBUCION_LECTURA";
    throw errorDiagnostico(
      code,
      `Consulta ${operacion} respondió HTTP ${status}`
    );
  }

  if (!Array.isArray(res?.data)) {
    const code =
      operacion === "leads" ? "VENTA_ATRIBUCION_LEADS" : "VENTA_ATRIBUCION_LECTURA";
    throw errorDiagnostico(
      code,
      `Consulta ${operacion} devolvió una respuesta inesperada`
    );
  }

  return res.data;
}

function leadPublicitarioParaReintento(lead) {
  if (!lead || typeof lead !== "object") return false;
  if (!Object.prototype.hasOwnProperty.call(lead, "conexion_whatsapp_id")) return false;
  return Boolean(
    texto(lead.usuario_id) &&
      texto(lead.cliente_numero) &&
      texto(lead.source_type) === "ad" &&
      texto(lead.ctwa_ad_id) &&
      texto(lead.evento_en)
  );
}

async function leerConversionPorId(conversionId, deps = {}) {
  const id = texto(conversionId);
  if (!id) return null;
  const { url, key } = supabaseConfig(deps);
  const query =
    `${url}/rest/v1/${CONVERSIONES}` +
    `?id=eq.${encodeURIComponent(id)}` +
    `&select=${SELECT_CONVERSION}&limit=1`;
  const rows = await getJson(query, deps, key, "conversion");
  return rows[0] || null;
}

async function leerFlujoDeConversion(conversionId, deps = {}) {
  const { url, key } = supabaseConfig(deps);
  const query =
    `${url}/rest/v1/${CONVERSIONES}` +
    `?id=eq.${encodeURIComponent(conversionId)}` +
    `&select=flujo_id&limit=1`;
  const rows = await getJson(query, deps, key, "conversion");
  return texto(rows[0]?.flujo_id) || null;
}

async function leerAtribucionPorConversion(conversionId, deps = {}) {
  const { url, key } = supabaseConfig(deps);
  const query =
    `${url}/rest/v1/${TABLE}` +
    `?conversion_id=eq.${encodeURIComponent(conversionId)}` +
    `&select=${SELECT_ATRIBUCION}&limit=1`;
  const rows = await getJson(query, deps, key, "atribucion");
  return rows[0] || null;
}

async function completarConversion(conversion, deps = {}) {
  const actual =
    conversion && typeof conversion === "object" ? { ...conversion } : {};
  if (conversionCompleta(actual)) return actual;

  const conversionId = texto(actual.id);
  if (!conversionId) return actual;

  const leida = await leerConversionPorId(conversionId, deps);
  if (!leida) return actual;
  return { ...actual, ...leida };
}

async function buscarUltimoAnuncio(conversion, deps = {}) {
  const { url, key } = supabaseConfig(deps);
  const creadoEn = texto(conversion.creado_en);
  if (!creadoEn) return null;

  const query =
    `${url}/rest/v1/${LEADS}` +
    `?usuario_id=eq.${encodeURIComponent(texto(conversion.usuario_id))}` +
    `&cliente_numero=eq.${encodeURIComponent(texto(conversion.cliente_numero))}` +
    conexionFilter(conversion.conexion_whatsapp_id) +
    `&source_type=eq.ad` +
    `&ctwa_ad_id=not.is.null` +
    `&evento_en=not.is.null` +
    `&evento_en=lt.${encodeURIComponent(creadoEn)}` +
    `&select=id,usuario_id,cliente_numero,conexion_whatsapp_id,message_id,ctwa_ad_id,source_type,evento_en` +
    `&order=evento_en.desc,id.desc` +
    `&limit=1`;

  const rows = await getJson(query, deps, key, "leads");
  return seleccionarUltimoAnuncio({ leads: rows, conversion });
}

async function insertarAtribucion(payload, deps = {}) {
  const { url, key } = supabaseConfig(deps);
  const post =
    typeof deps.post === "function"
      ? deps.post
      : (target, body, cfg) => axios.post(target, body, cfg);

  const insertUrl =
    `${url}/rest/v1/${TABLE}` +
    `?on_conflict=conversion_id`;

  try {
    const res = await post(insertUrl, payload, {
      headers: headers(key, {
        "Content-Type": "application/json",
        Prefer: "resolution=ignore-duplicates,return=representation",
      }),
    });
    const status = statusHttp(res);
    if (status != null && (status < 200 || status >= 300)) {
      throw errorDiagnostico(
        "VENTA_ATRIBUCION_INSERT",
        `Inserción de atribución respondió HTTP ${status}`
      );
    }
    const row = Array.isArray(res?.data) ? res.data[0] : res?.data;
    if (row?.id) return { registrada: true, duplicada: false, row };
    const existente = await leerAtribucionPorConversion(payload.conversion_id, deps);
    if (existente?.id) return { registrada: false, duplicada: true, row: existente };
    throw errorDiagnostico(
      "VENTA_ATRIBUCION_INSERT",
      "La inserción de atribución no devolvió fila ni encontró un duplicado"
    );
  } catch (error) {
    if (error?.code === "VENTA_ATRIBUCION_INSERT") throw error;
    const detail = errorMessage(error).slice(0, 240);
    throw errorDiagnostico(
      "VENTA_ATRIBUCION_INSERT",
      `No se pudo registrar la atribución: ${detail}`,
      error
    );
  }
}

function logResultadoAtribucion(resultado, conversion) {
  const conversionId = texto(conversion?.id) || null;
  if (resultado?.duplicada) {
    logAtribucion("atribución duplicada", { conversion_id: conversionId });
    return;
  }
  if (resultado?.omitida && resultado?.motivo === "conversion_incompleta") {
    logAtribucion("conversión incompleta", {
      conversion_id: conversionId,
      faltan: resultado.faltan || camposFaltantes(conversion),
    });
    return;
  }
  if (resultado?.omitida && resultado?.motivo === "sin_anuncio_valido") {
    logAtribucion("lead publicitario no encontrado", { conversion_id: conversionId });
    return;
  }
  if (resultado?.actualizada && resultado?.row?.id) {
    logAtribucion("atribución actualizada al anuncio más reciente", {
      conversion_id: conversionId,
      ctwa_ad_id: resultado.ctwa_ad_id || resultado.row.ctwa_ad_id || null,
    });
    return;
  }
  if (resultado?.ok && resultado?.row?.id) {
    logAtribucion("atribución exitosa", {
      conversion_id: conversionId,
      ctwa_ad_id: resultado.ctwa_ad_id || resultado.row.ctwa_ad_id || null,
    });
  }
}

function fechaMs(valor) {
  if (valor == null || valor === "") return null;
  const ms = new Date(valor).getTime();
  return Number.isFinite(ms) ? ms : null;
}

function leadEsMasRecienteQueAtribucion(lead, atribucion) {
  if (!lead || !atribucion) return false;
  const leadMs = fechaMs(lead.evento_en);
  const attrMs = fechaMs(atribucion.evento_en);
  if (leadMs == null || attrMs == null) return false;
  if (leadMs !== attrMs) return leadMs > attrMs;
  return texto(lead.id).localeCompare(texto(atribucion.lead_id)) > 0;
}

async function actualizarAtribucionSiMasReciente(payload, deps = {}) {
  const { url, key } = supabaseConfig(deps);
  const patch =
    typeof deps.patch === "function"
      ? deps.patch
      : (target, body, cfg) => axios.patch(target, body, cfg);

  const leadId = texto(payload.lead_id);
  const eventoEn = texto(payload.evento_en);
  const filtroMasReciente = leadId
    ? `&or=(evento_en.lt.${encodeURIComponent(eventoEn)},and(evento_en.eq.${encodeURIComponent(eventoEn)},lead_id.lt.${encodeURIComponent(leadId)}))`
    : `&evento_en=lt.${encodeURIComponent(eventoEn)}`;

  const patchUrl =
    `${url}/rest/v1/${TABLE}` +
    `?conversion_id=eq.${encodeURIComponent(payload.conversion_id)}` +
    filtroMasReciente;

  try {
    const res = await patch(
      patchUrl,
      {
        ctwa_ad_id: payload.ctwa_ad_id,
        source_type: payload.source_type,
        evento_en: payload.evento_en,
        lead_id: payload.lead_id,
        lead_message_id: payload.lead_message_id,
        motivo: payload.motivo,
      },
      {
        headers: headers(key, {
          "Content-Type": "application/json",
          Prefer: "return=representation",
        }),
      }
    );
    const status = statusHttp(res);
    if (status != null && (status < 200 || status >= 300)) {
      throw errorDiagnostico(
        "VENTA_ATRIBUCION_UPDATE",
        `Actualización de atribución respondió HTTP ${status}`
      );
    }
    const row = Array.isArray(res?.data) ? res.data[0] : res?.data;
    if (row?.id) return { actualizada: true, row };
    const existente = await leerAtribucionPorConversion(payload.conversion_id, deps);
    return { actualizada: false, row: existente };
  } catch (error) {
    if (error?.code === "VENTA_ATRIBUCION_UPDATE") throw error;
    const detail = errorMessage(error).slice(0, 240);
    throw errorDiagnostico(
      "VENTA_ATRIBUCION_UPDATE",
      `No se pudo actualizar la atribución: ${detail}`,
      error
    );
  }
}

async function reconciliarAtribucionExistente(existente, payload, deps = {}) {
  if (!leadEsMasRecienteQueAtribucion(
    { id: payload.lead_id, evento_en: payload.evento_en },
    existente
  )) {
    return { ok: true, duplicada: true, actualizada: false, row: existente };
  }
  const actualizacion = await actualizarAtribucionSiMasReciente(payload, deps);
  return {
    ok: true,
    duplicada: !actualizacion.actualizada,
    actualizada: actualizacion.actualizada,
    row: actualizacion.row || existente,
    estado: payload.estado,
    ctwa_ad_id: (actualizacion.row || existente)?.ctwa_ad_id || payload.ctwa_ad_id,
  };
}

/**
 * Atribuye una conversión ya registrada cuando hay un anuncio válido.
 * Si falta creado_en u otro campo obligatorio, relee la conversión por id.
 * Si la atribución existe, la conserva salvo que haya un anuncio válido más reciente.
 * Si no hay anuncio válido, no inserta nada y deja intacta la conversión.
 */
async function atribuirVentaConversion(conversion, deps = {}) {
  const completa = await completarConversion(conversion, deps);
  if (!conversionCompleta(completa)) {
    const resultado = {
      ok: false,
      omitida: true,
      motivo: "conversion_incompleta",
      faltan: camposFaltantes(completa),
    };
    logResultadoAtribucion(resultado, completa);
    return resultado;
  }

  const conversionId = texto(completa.id);
  const lead = await buscarUltimoAnuncio(completa, deps);
  const existente = await leerAtribucionPorConversion(conversionId, deps);

  if (!lead) {
    if (existente?.id) {
      const resultado = { ok: true, duplicada: true, row: existente };
      logResultadoAtribucion(resultado, completa);
      return resultado;
    }
    const resultado = { ok: true, omitida: true, motivo: "sin_anuncio_valido" };
    logResultadoAtribucion(resultado, completa);
    return resultado;
  }

  const flujoId = texto(completa.flujo_id) || (await leerFlujoDeConversion(conversionId, deps));
  const payload = armarAtribucion({
    conversion: { ...completa, flujo_id: flujoId },
    lead,
  });
  if (!payload) {
    const resultado = { ok: true, omitida: true, motivo: "sin_anuncio_valido" };
    logResultadoAtribucion(resultado, completa);
    return resultado;
  }

  if (existente?.id) {
    const resultado = await reconciliarAtribucionExistente(existente, payload, deps);
    logResultadoAtribucion(resultado, completa);
    return resultado;
  }

  const insercion = await insertarAtribucion(payload, deps);
  if (insercion.duplicada && insercion.row?.id) {
    const resultado = await reconciliarAtribucionExistente(insercion.row, payload, deps);
    logResultadoAtribucion(resultado, completa);
    return resultado;
  }
  const resultado = {
    ok: true,
    duplicada: insercion.duplicada,
    row: insercion.row,
    estado: payload.estado,
    ctwa_ad_id: payload.ctwa_ad_id,
  };
  logResultadoAtribucion(resultado, completa);
  return resultado;
}

function motivoErrorAtribucion(error) {
  if (error?.code === "VENTA_ATRIBUCION_LEADS") return "error al consultar leads";
  if (error?.code === "VENTA_ATRIBUCION_INSERT") return "error al insertar atribución";
  if (error?.code === "VENTA_ATRIBUCION_UPDATE") return "error al actualizar atribución";
  if (error?.code === "VENTA_ATRIBUCION_LECTURA") return "error al consultar atribución";
  if (error?.code === "VENTA_ATRIBUCION_CONFIG") return "error de configuración";
  return "la conversión quedó registrada y la atribución no se pudo guardar";
}

async function atribuirVentaConversionSinRomper(conversion, deps = {}) {
  try {
    return await atribuirVentaConversion(conversion, deps);
  } catch (error) {
    const conversionId = texto(conversion?.id) || null;
    if (conversionId && deps.reintentoAtribucion !== true) {
      try {
        return await atribuirVentaConversion(conversion, {
          ...deps,
          reintentoAtribucion: true,
        });
      } catch (retryError) {
        logAtribucionError(motivoErrorAtribucion(retryError), {
          conversion_id: conversionId,
          code: retryError?.code || "VENTA_ATRIBUCION",
          detalle: retryError?.message || String(retryError),
        });
        return {
          ok: false,
          error: true,
          motivo: retryError?.code || "VENTA_ATRIBUCION",
        };
      }
    }
    logAtribucionError(motivoErrorAtribucion(error), {
      conversion_id: conversionId,
      code: error?.code || "VENTA_ATRIBUCION",
      detalle: error?.message || String(error),
    });
    return { ok: false, error: true, motivo: error?.code || "VENTA_ATRIBUCION" };
  }
}

/**
 * Reintento seguro: relee la conversión existente y vuelve a atribuir.
 * No inserta crm_conversiones ni crea una venta nueva.
 */
async function reintentarAtribucionPorConversionId(conversionId, deps = {}) {
  const id = texto(conversionId);
  if (!id) {
    const resultado = {
      ok: false,
      omitida: true,
      motivo: "conversion_incompleta",
      faltan: ["id"],
    };
    logResultadoAtribucion(resultado, { id: null });
    return resultado;
  }

  try {
    const conversion = await leerConversionPorId(id, deps);
    if (!conversion) {
      const resultado = {
        ok: false,
        omitida: true,
        motivo: "conversion_incompleta",
        faltan: ["id"],
      };
      logResultadoAtribucion(resultado, { id });
      return resultado;
    }
    return await atribuirVentaConversionSinRomper(conversion, deps);
  } catch (error) {
    logAtribucionError(motivoErrorAtribucion(error), {
      conversion_id: id,
      code: error?.code || "VENTA_ATRIBUCION",
      detalle: error?.message || String(error),
    });
    return { ok: false, error: true, motivo: error?.code || "VENTA_ATRIBUCION" };
  }
}

function cursorConversiones(row) {
  const creadoEn = texto(row?.creado_en);
  const id = texto(row?.id);
  if (!creadoEn || !id) return null;
  return { creado_en: creadoEn, id };
}

function filtroCursorConversiones(cursor) {
  if (!cursor?.creado_en || !cursor?.id) return "";
  const creadoEn = encodeURIComponent(cursor.creado_en);
  const id = encodeURIComponent(cursor.id);
  return `&or=(creado_en.gt.${creadoEn},and(creado_en.eq.${creadoEn},id.gt.${id}))`;
}

async function leerPaginaConversionesPosteriores(lead, cursor, deps = {}) {
  const { url, key } = supabaseConfig(deps);
  const query =
    `${url}/rest/v1/${CONVERSIONES}` +
    `?usuario_id=eq.${encodeURIComponent(texto(lead.usuario_id))}` +
    `&cliente_numero=eq.${encodeURIComponent(texto(lead.cliente_numero))}` +
    conexionFilter(lead.conexion_whatsapp_id) +
    `&origen=eq.flujo` +
    `&creado_en=gt.${encodeURIComponent(texto(lead.evento_en))}` +
    filtroCursorConversiones(cursor) +
    `&select=id,usuario_id,cliente_numero,conexion_whatsapp_id,creado_en,origen` +
    `&order=creado_en.asc,id.asc` +
    `&limit=${TAMANO_PAGINA_REINTENTO}`;
  return getJson(query, deps, key, "conversion");
}

async function buscarConversionesPosterioresSinAtribucion(lead, deps = {}) {
  const pendientes = [];
  let cursor = null;

  while (true) {
    const conversiones = await leerPaginaConversionesPosteriores(lead, cursor, deps);
    if (!conversiones.length) break;

    for (const conversion of conversiones) {
      const conversionId = texto(conversion?.id);
      if (!conversionId) continue;
      try {
        const existente = await leerAtribucionPorConversion(conversionId, deps);
        if (existente?.id) continue;
        pendientes.push(conversion);
        if (pendientes.length >= LIMITE_REINTENTO_CONVERSIONES) {
          return pendientes;
        }
      } catch (error) {
        logAtribucionError(motivoErrorAtribucion(error), {
          conversion_id: conversionId,
          code: error?.code || "VENTA_ATRIBUCION",
          detalle: error?.message || String(error),
        });
      }
    }

    const siguiente = cursorConversiones(conversiones[conversiones.length - 1]);
    if (!siguiente) break;
    if (cursor && siguiente.id === cursor.id && siguiente.creado_en === cursor.creado_en) break;
    cursor = siguiente;
    if (conversiones.length < TAMANO_PAGINA_REINTENTO) break;
  }

  return pendientes;
}

/**
 * Tras un lead publicitario nuevo, reintenta atribuciones pendientes.
 * No crea conversiones. No atribuye post, orgánico ni source_type NULL.
 */
async function reintentarAtribucionesTrasLeadNuevo(lead, deps = {}) {
  if (!leadPublicitarioParaReintento(lead)) {
    return { ok: true, omitida: true, motivo: "lead_no_reintentable", reintentos: 0 };
  }

  const resultados = [];
  let pendientesProcesadas = 0;
  let cursor = null;
  let errorBusqueda = null;

  try {
    while (true) {
      const conversiones = await leerPaginaConversionesPosteriores(lead, cursor, deps);
      if (!conversiones.length) break;

      for (const conversion of conversiones) {
        const conversionId = texto(conversion?.id);
        if (!conversionId) continue;

        try {
          const existente = await leerAtribucionPorConversion(conversionId, deps);
          if (!existente?.id && pendientesProcesadas >= LIMITE_REINTENTO_CONVERSIONES) {
            continue;
          }
          const resultado = await reintentarAtribucionPorConversionId(conversionId, deps);
          resultados.push({ conversion_id: conversionId, ...resultado });
          if (!existente?.id) pendientesProcesadas += 1;
        } catch (error) {
          logAtribucionError(motivoErrorAtribucion(error), {
            conversion_id: conversionId,
            code: error?.code || "VENTA_ATRIBUCION",
            detalle: error?.message || String(error),
          });
          resultados.push({
            conversion_id: conversionId,
            ok: false,
            error: true,
            motivo: error?.code || "VENTA_ATRIBUCION",
          });
        }
      }

      const siguiente = cursorConversiones(conversiones[conversiones.length - 1]);
      if (!siguiente) break;
      if (cursor && siguiente.id === cursor.id && siguiente.creado_en === cursor.creado_en) {
        break;
      }
      cursor = siguiente;
      if (conversiones.length < TAMANO_PAGINA_REINTENTO) break;
    }
  } catch (error) {
    errorBusqueda = error;
    logAtribucionError(motivoErrorAtribucion(error), {
      lead_id: lead?.id || null,
      code: error?.code || "VENTA_ATRIBUCION",
      detalle: error?.message || String(error),
    });
  }

  logAtribucion("reintento tras lead publicitario", {
    lead_id: lead.id || null,
    pendientes: pendientesProcesadas,
    reintentos: resultados.length,
  });

  if (errorBusqueda && resultados.length === 0) {
    return {
      ok: false,
      error: true,
      motivo: errorBusqueda?.code || "VENTA_ATRIBUCION",
      reintentos: 0,
      resultados,
    };
  }

  return {
    ok: !errorBusqueda,
    error: Boolean(errorBusqueda),
    omitida: false,
    conversiones: pendientesProcesadas,
    reintentos: resultados.length,
    resultados,
  };
}

module.exports = {
  atribuirVentaConversion,
  atribuirVentaConversionSinRomper,
  reintentarAtribucionPorConversionId,
  reintentarAtribucionesTrasLeadNuevo,
  buscarUltimoAnuncio,
  leerAtribucionPorConversion,
  leerConversionPorId,
};
