const ESTADOS_SEGUIMIENTO_V2 = {
  PENDIENTE: "pendiente",
  PROCESANDO: "procesando",
  ENVIADO: "enviado",
  CANCELADO: "cancelado",
  RESPONDIDO: "respondido",
  FALLIDO: "fallido",
  OMITIDO_DUPLICADO: "omitido_duplicado",
};

/** Motivo terminal cuando la ventana WhatsApp 24h está vencida (estado: fallido). */
const MOTIVO_VENTANA_WHATSAPP_CERRADA = "ventana_whatsapp_cerrada";

const ESTADOS_ACTIVOS_V2 = [
  ESTADOS_SEGUIMIENTO_V2.PENDIENTE,
  ESTADOS_SEGUIMIENTO_V2.PROCESANDO,
];

/** Familia de las campañas del nodo Seguimiento CRM V2. */
const FAMILIA_SEGUIMIENTO_CRM_V2 = "seguimiento_crm_v2";

/** Familia de las campañas del nodo Remarketing. Comparte tabla y worker, no la deduplicación. */
const FAMILIA_REMARKETING = "remarketing";

module.exports = {
  ESTADOS_SEGUIMIENTO_V2,
  ESTADOS_ACTIVOS_V2,
  MOTIVO_VENTANA_WHATSAPP_CERRADA,
  FAMILIA_SEGUIMIENTO_CRM_V2,
  FAMILIA_REMARKETING,
};
