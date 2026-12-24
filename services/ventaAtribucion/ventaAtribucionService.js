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
 * No sobrescribe una atribución ya guardada.
 * El teléfono solo sirve para buscar el lead; no es la identidad de la venta.
 */
const axios = require("axios");
const { errorMessage } = require("../supabaseSafe");
const {
  seleccionarUltimoAnuncio,
  armarAtribucion,
} = require("./seleccion");

const TABLE = "macbot_venta_atribuciones";
const LEADS = "macbot_ctwa_leads";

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

async function getJson(url, deps, key) {
  const get = typeof deps.get === "function" ? deps.get : (target, cfg) => axios.get(target, cfg);
  const res = await get(url, { headers: headers(key) });
  return Array.isArray(res?.data) ? res.data : [];
}

async function leerFlujoDeConversion(conversionId, deps = {}) {
  const { url, key } = supabaseConfig(deps);
  const query =
    `${url}/rest/v1/crm_conversiones` +
    `?id=eq.${encodeURIComponent(conversionId)}` +
    `&select=flujo_id&limit=1`;
  const rows = await getJson(query, deps, key);
  return texto(rows[0]?.flujo_id) || null;
}

async function leerAtribucionPorConversion(conversionId, deps = {}) {
  const { url, key } = supabaseConfig(deps);
  const query =
    `${url}/rest/v1/${TABLE}` +
    `?conversion_id=eq.${encodeURIComponent(conversionId)}` +
    `&select=id,conversion_id,estado,ctwa_ad_id,motivo&limit=1`;
  const rows = await getJson(query, deps, key);
  return rows[0] || null;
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

  const rows = await getJson(query, deps, key);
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
    const row = Array.isArray(res?.data) ? res.data[0] : res?.data;
    if (row?.id) return { registrada: true, duplicada: false, row };
    const existente = await leerAtribucionPorConversion(payload.conversion_id, deps);
    return { registrada: false, duplicada: true, row: existente };
  } catch (error) {
    const detail = errorMessage(error).slice(0, 240);
    const err = new Error(`No se pudo registrar la atribución: ${detail}`);
    err.code = "VENTA_ATRIBUCION_INSERT";
    err.cause = error;
    throw err;
  }
}

/**
 * Atribuye una conversión ya registrada cuando hay un anuncio válido.
 * Si la atribución existe, la conserva.
 * Si no hay anuncio válido, no inserta nada y deja intacta la conversión.
 */
async function atribuirVentaConversion(conversion, deps = {}) {
  const conversionId = texto(conversion?.id);
  const usuarioId = texto(conversion?.usuario_id);
  const clienteNumero = texto(conversion?.cliente_numero);
  const creadoEn = texto(conversion?.creado_en);

  if (!conversionId || !usuarioId || !clienteNumero || !creadoEn) {
    return { ok: false, omitida: true, motivo: "conversion_incompleta" };
  }

  const existente = await leerAtribucionPorConversion(conversionId, deps);
  if (existente?.id) {
    return { ok: true, duplicada: true, row: existente };
  }

  const lead = await buscarUltimoAnuncio(conversion, deps);
  if (!lead) {
    return { ok: true, omitida: true, motivo: "sin_anuncio_valido" };
  }
  const flujoId = texto(conversion.flujo_id) || (await leerFlujoDeConversion(conversionId, deps));
  const payload = armarAtribucion({
    conversion: { ...conversion, flujo_id: flujoId },
    lead,
  });
  if (!payload) {
    return { ok: true, omitida: true, motivo: "sin_anuncio_valido" };
  }

  const resultado = await insertarAtribucion(payload, deps);
  return {
    ok: true,
    duplicada: resultado.duplicada,
    row: resultado.row,
    estado: payload.estado,
    ctwa_ad_id: payload.ctwa_ad_id,
  };
}

async function atribuirVentaConversionSinRomper(conversion, deps = {}) {
  try {
    return await atribuirVentaConversion(conversion, deps);
  } catch (error) {
    console.error(
      "[VENTA_ATRIBUCION] la conversión quedó registrada y la atribución no se pudo guardar",
      error?.code || "",
      error?.message || error
    );
    return { ok: false, error: true, motivo: error?.code || "VENTA_ATRIBUCION" };
  }
}

module.exports = {
  atribuirVentaConversion,
  atribuirVentaConversionSinRomper,
  buscarUltimoAnuncio,
  leerAtribucionPorConversion,
};
