/**
 * Identificador de conexión en la ruta de archivos entrantes.
 * Ejecutar: node tests/webhookMediaEntrante.test.js
 */
const assert = require("assert");
const {
  idConexionAlmacenEntrante,
  motivoSinRutaMediaEntrante,
  rutaMediaEntrante,
} = require("../services/webhookMediaEntrante");

const USUARIO = "11111111-1111-4111-8111-111111111111";
const CONEXION = "22222222-2222-4222-8222-222222222222";
const OTRA = "33333333-3333-4333-8333-333333333333";

let passed = 0;
function ok(name) {
  passed += 1;
  console.log("ok", name);
}

function testTomaSoloElIdDeLaConexionRecibida() {
  assert.strictEqual(
    idConexionAlmacenEntrante({ id: CONEXION, usuario_id: USUARIO, token: "secreto" }),
    CONEXION
  );
  assert.strictEqual(idConexionAlmacenEntrante({ id: 42 }), "42");
  assert.strictEqual(idConexionAlmacenEntrante(null), null);
  assert.strictEqual(idConexionAlmacenEntrante({}), null);
  assert.strictEqual(idConexionAlmacenEntrante({ id: "" }), null);
  assert.strictEqual(idConexionAlmacenEntrante({ id: "   " }), null);
  assert.strictEqual(idConexionAlmacenEntrante({ id: `${CONEXION}/otra` }), null);
  assert.strictEqual(idConexionAlmacenEntrante({ id: `..${CONEXION}` }), null);
  assert.strictEqual(idConexionAlmacenEntrante({ id: { id: OTRA } }), null);
  ok("el id sale de conexionWebhook.id y no se sustituye");
}

function testRutaIncluyeEsaConexion() {
  const ruta = rutaMediaEntrante(USUARIO, CONEXION, "171000-audio.ogg");
  assert.strictEqual(ruta, `whatsapp/${USUARIO}/${CONEXION}/171000-audio.ogg`);
  assert.ok(!ruta.includes(OTRA));
  assert.strictEqual(rutaMediaEntrante(USUARIO, null, "171000-imagen.jpg"), null);
  assert.strictEqual(rutaMediaEntrante(USUARIO, "", "171000-imagen.jpg"), null);
  assert.strictEqual(rutaMediaEntrante(null, CONEXION, "171000-doc.pdf"), null);
  assert.strictEqual(rutaMediaEntrante(USUARIO, CONEXION, "171000-doc.a/b.pdf"), null);
  assert.strictEqual(motivoSinRutaMediaEntrante(USUARIO, null, "171000-audio.ogg"), "conexion_whatsapp_id_ausente");
  assert.strictEqual(motivoSinRutaMediaEntrante(null, CONEXION, "171000-audio.ogg"), "usuario_id_ausente");
  assert.strictEqual(
    motivoSinRutaMediaEntrante(USUARIO, CONEXION, "../nota.ogg"),
    "nombre_archivo_invalido"
  );
  ok("sin id utilizable no hay ruta y no se inventa una carpeta");
}

function main() {
  testTomaSoloElIdDeLaConexionRecibida();
  testRutaIncluyeEsaConexion();
  console.log(`webhookMediaEntrante: ${passed} pruebas ok`);
}

main();
