/**
 * Lectura de Protección WhatsApp para el Panel.
 * El usuario sale de la sesión. La respuesta no incluye tokens.
 */
const express = require("express");
const router = express.Router();
const { protegerApi } = require("../middlewares/auth");
const { obtenerVistaProteccion } = require("../services/proteccionWhatsapp/sincronizar");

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

module.exports = router;
