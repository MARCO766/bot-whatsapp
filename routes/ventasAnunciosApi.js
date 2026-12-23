/**
 * API de Ventas por anuncios — Fase 1.
 * Solo lectura. No atribuye ventas a un origen.
 */

const express = require("express");
const router = express.Router();
const { protegerApi } = require("../middlewares/auth");
const { computeVentasAnuncios } = require("../services/ventasAnuncios/ventasAnunciosService");

router.get("/api/metricas/ventas-anuncios", protegerApi, async (req, res) => {
  try {
    const data = await computeVentasAnuncios(req.session.usuario.id, {
      periodo: req.query.periodo,
      desde: req.query.desde,
      hasta: req.query.hasta,
      flujo_id: req.query.flujo_id || req.query.flujoId || null,
      conexion_whatsapp_id: req.query.conexion_whatsapp_id || null,
    });
    res.json(data);
  } catch (error) {
    const status = Number(error?.status) || 500;
    const message =
      status === 500
        ? "No se pudieron cargar las ventas por anuncios"
        : error.message;
    if (status >= 500) {
      console.log("[ventasAnunciosApi]", error?.code || "", error?.message || error);
    }
    res.status(status).json({ ok: false, error: message });
  }
});

module.exports = router;
