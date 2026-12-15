/**
 * Lectura de Protección WhatsApp para el Panel.
 * El usuario sale de la sesión. La respuesta no incluye tokens.
 */
const express = require("express");
const router = express.Router();
const { protegerApi } = require("../middlewares/auth");
const {
  obtenerVistaProteccion,
  consultarLineaManual,
} = require("../services/proteccionWhatsapp/sincronizar");

router.get("/api/proteccion-whatsapp", protegerApi, async (req, res) => {
  const usuarioId = req.session?.usuario?.id;
  if (!usuarioId) {
    return res.status(401).json({ ok: false, error: "No autenticado" });
  }

  try {
    const vista = await obtenerVistaProteccion(usuarioId);
    return res.json(vista);
  } catch (error) {
    console.log("[proteccionWhatsapp] GET", error.message);
    return res.status(500).json({
      ok: false,
      error: "No se pudo cargar Protección WhatsApp.",
    });
  }
});

router.post("/api/proteccion-whatsapp/consultar", protegerApi, async (req, res) => {
  const usuarioId = req.session?.usuario?.id;
  if (!usuarioId) {
    return res.status(401).json({ ok: false, error: "No autenticado" });
  }

  const conexionId = String(req.body?.conexionWhatsappId || "").trim();
  if (!conexionId) {
    return res.status(400).json({ ok: false, error: "Indica la conexión que quieres consultar." });
  }

  try {
    const resultado = await consultarLineaManual(usuarioId, conexionId);
    return res.json(resultado);
  } catch (error) {
    const status = Number(error.status) || 500;
    if (status === 404) {
      return res.status(404).json({ ok: false, error: "No encontramos esa conexión." });
    }
    if (status === 400) {
      return res.status(400).json({ ok: false, error: "Indica la conexión que quieres consultar." });
    }
    console.log("[proteccionWhatsapp] POST", error.message);
    return res.status(500).json({
      ok: false,
      error: "No se pudo consultar el estado de WhatsApp.",
    });
  }
});

module.exports = router;
