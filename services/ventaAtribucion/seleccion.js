/**
 * Selección pura del último anuncio atribuible.
 * No consulta red. No usa created_at. No inventa fechas.
 * Sin anuncio válido no arma una fila insertable.
 */

const ESTADO_ATRIBUIDA = "atribuida";

function texto(valor) {
  if (valor == null) return "";
  return String(valor).trim();
}

function conexionDe(valor) {
  const s = texto(valor);
  return s || null;
}

function fechaMs(valor) {
  if (valor == null || valor === "") return null;
  const ms = new Date(valor).getTime();
  return Number.isFinite(ms) ? ms : null;
}

function mismaConexion(a, b) {
  return conexionDe(a) === conexionDe(b);
}

function leadEsAnuncioAtribuible(lead, conversion) {
  if (!lead || !conversion) return false;
  if (texto(lead.usuario_id) !== texto(conversion.usuario_id)) return false;
  if (texto(lead.cliente_numero) !== texto(conversion.cliente_numero)) return false;
  if (!mismaConexion(lead.conexion_whatsapp_id, conversion.conexion_whatsapp_id)) {
    return false;
  }
  if (texto(lead.source_type) !== "ad") return false;
  if (!texto(lead.ctwa_ad_id)) return false;
  const eventoMs = fechaMs(lead.evento_en);
  const compraMs = fechaMs(conversion.creado_en);
  if (eventoMs == null || compraMs == null) return false;
  return eventoMs < compraMs;
}

function compararLeadsDesc(a, b) {
  const fechaA = fechaMs(a.evento_en);
  const fechaB = fechaMs(b.evento_en);
  if (fechaA !== fechaB) return fechaB - fechaA;
  return texto(b.id).localeCompare(texto(a.id));
}

function seleccionarUltimoAnuncio({ leads = [], conversion } = {}) {
  const candidatos = (Array.isArray(leads) ? leads : []).filter((lead) =>
    leadEsAnuncioAtribuible(lead, conversion)
  );
  if (!candidatos.length) return null;
  candidatos.sort(compararLeadsDesc);
  return candidatos[0];
}

function armarAtribucion({ conversion, lead = null } = {}) {
  if (!conversion?.id || !leadEsAnuncioAtribuible(lead, conversion)) return null;
  const valor = Number(conversion.valor);
  return {
    conversion_id: conversion.id,
    usuario_id: conversion.usuario_id,
    cliente_numero: conversion.cliente_numero,
    conexion_whatsapp_id: conexionDe(conversion.conexion_whatsapp_id),
    ctwa_ad_id: texto(lead.ctwa_ad_id),
    source_type: "ad",
    evento_en: lead.evento_en,
    lead_id: lead.id || null,
    lead_message_id: texto(lead.message_id) || null,
    estado: ESTADO_ATRIBUIDA,
    motivo: "ultimo_anuncio_anterior",
    valor: Number.isFinite(valor) ? valor : 0,
    moneda: texto(conversion.moneda) || "BOB",
    conversion_creado_en: conversion.creado_en,
    flujo_id: texto(conversion.flujo_id) || null,
  };
}

module.exports = {
  ESTADO_ATRIBUIDA,
  leadEsAnuncioAtribuible,
  seleccionarUltimoAnuncio,
  armarAtribucion,
};
