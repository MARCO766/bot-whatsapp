import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { emparejarLineasWhatsapp } from "./emparejarLineasWhatsapp.js";

const CONEXIONES = [
  {
    id: "1",
    titulo: "NUMERO A",
    numero: "+591 60811813",
    estado: { key: "configurada", label: "API configurada" },
  },
  {
    id: "2",
    titulo: "NUMERO B TEST",
    numero: "+591 62821221",
    estado: { key: "configurada", label: "API configurada" },
  },
  {
    id: "3",
    titulo: "Sin API",
    numero: "+591 70000000",
    estado: { key: "sin-configurar", label: "API sin configurar" },
  },
];

test("empareja por id y no por teléfono ni por posición", () => {
  const filas = emparejarLineasWhatsapp(CONEXIONES, [
    {
      conexionWhatsappId: "2",
      nombre: "NUMERO B TEST",
      numero: "+591 60811813",
      qualityLabel: "YELLOW",
    },
    {
      conexionWhatsappId: "1",
      nombre: "NUMERO A",
      numero: "+591 99999999",
      qualityLabel: "GREEN",
    },
  ]);

  assert.equal(filas[0].conexion.titulo, "NUMERO A");
  assert.equal(filas[0].conexion.estado.label, "API configurada");
  assert.equal(filas[0].proteccion.qualityLabel, "GREEN");
  assert.equal(filas[1].conexion.titulo, "NUMERO B TEST");
  assert.equal(filas[1].proteccion.qualityLabel, "YELLOW");
  assert.equal(filas[1].proteccion.numero, "+591 60811813");
  assert.equal(filas[2].proteccion, null);
  assert.equal(filas[2].conexion.estado.label, "API sin configurar");
});

test("una conexión sin registro de protección conserva el estado de API y no inventa calidad", () => {
  const filas = emparejarLineasWhatsapp(
    [
      {
        id: "9",
        titulo: "Solo API",
        numero: "+591 1",
        estado: { key: "sin-configurar", label: "API sin configurar" },
      },
    ],
    [
      {
        conexionWhatsappId: "8",
        nombre: "Otra",
        numero: "+591 1",
        qualityLabel: "RED",
      },
    ]
  );

  assert.equal(filas.length, 2);
  assert.equal(filas[0].proteccion, null);
  assert.equal(filas[0].conexion.estado.label, "API sin configurar");
  assert.equal(filas[1].conexion, null);
  assert.equal(filas[1].proteccion.qualityLabel, "RED");
});

test("después de una consulta manual la fila unificada muestra la calidad nueva", () => {
  const conexiones = [CONEXIONES[0]];
  const antes = [
    {
      conexionWhatsappId: "1",
      qualityLabel: "GREEN",
      status: "CONNECTED",
      messagingLimitTier: "TIER_250",
      throughputLevel: "STANDARD",
    },
  ];
  const filaAntes = emparejarLineasWhatsapp(conexiones, antes)[0];
  assert.equal(filaAntes.proteccion.qualityLabel, "GREEN");

  const despues = antes.map((linea) =>
    linea.conexionWhatsappId === "1"
      ? { ...linea, qualityLabel: "RED", status: "FLAGGED" }
      : linea
  );
  const filaDespues = emparejarLineasWhatsapp(conexiones, despues)[0];

  assert.equal(filaDespues.conexion.id, "1");
  assert.equal(filaDespues.conexion.estado.label, "API configurada");
  assert.equal(filaDespues.proteccion.qualityLabel, "RED");
  assert.equal(filaDespues.proteccion.status, "FLAGGED");
  assert.equal(filaDespues.proteccion.messagingLimitTier, "TIER_250");
});

test("la consulta manual sigue escribiendo la calidad que pinta la fila", () => {
  const tarjeta = fs.readFileSync(new URL("./ProteccionWhatsappCard.jsx", import.meta.url), "utf8");
  assert.equal(tarjeta.includes("emparejarLineasWhatsapp(conexiones, lineas)"), true);
  assert.equal(tarjeta.includes("linea.qualityLabel"), true);
  assert.equal(tarjeta.includes("...resultado.linea"), true);
  assert.equal(tarjeta.includes("consultarLinea(linea.conexionWhatsappId)"), true);
  assert.equal(tarjeta.includes("fetchProteccionWhatsapp"), true);
  assert.equal(tarjeta.includes("consultarEstadoWhatsapp"), true);
});
