import test from "node:test";
import assert from "node:assert/strict";
import { CW, CH, OBJETIVO, gris, dificultad, parecido, proximo, inicial, comun } from "../calidad.js";

// Ruido fijo, siempre el mismo
const ruido = semilla => () => (semilla = (semilla * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
const imagen = f => Uint8Array.from({ length: CW * CH }, (_, i) => f(i % CW, Math.floor(i / CW)));
const textura = (dx = 0) => imagen((x, y) => 128 + 60 * Math.sin((x + dx) / 5) * Math.cos(y / 7));

test("gris: blanco, negro y un color", () => {
  assert.deepEqual([...gris([255, 255, 255, 255, 0, 0, 0, 255, 0, 255, 0, 255])], [255, 0, 182]);
});

test("dificultad: quieto es cero, moverse cuesta poco y el ruido cuesta mucho", () => {
  const r = ruido(1), a = textura(), sucio = imagen(() => 255 * r());
  assert.equal(dificultad(a, a), 0);
  const movido = dificultad(textura(4), a);
  assert.ok(movido < 3, "sigue el movimiento: " + movido);
  assert.ok(dificultad(sucio, a) > 10 * movido);
});

test("parecido: baja cuanto más se ensucia la imagen", () => {
  const r = ruido(2), a = textura(), con = n => a.map(x => x + n * (r() - 0.5));
  assert.equal(parecido(a, a, CW), 60);
  const poco = parecido(a, con(8), CW), mucho = parecido(a, con(60), CW);
  assert.ok(poco > mucho + 5, poco + " contra " + mucho);
});

test("proximo: sube si falta calidad, baja si sobra y aprende de la segunda prueba", () => {
  assert.ok(proximo([{ rate: 2e6, db: OBJETIVO - 3 }]) > 3.9e6);
  assert.ok(proximo([{ rate: 2e6, db: OBJETIVO + 3 }]) < 1.1e6);
  // Mejoró 2 dB al duplicar: para los 2 que faltan hay que duplicar otra vez
  assert.equal(Math.round(proximo([{ rate: 1e6, db: OBJETIVO - 4 }, { rate: 2e6, db: OBJETIVO - 2 }])), 4e6);
  assert.ok(proximo([{ rate: 1e6, db: -50 }]) <= 3e6, "nunca salta más de 3 veces");
});

test("comun: el promedio de lo que piden las escenas, sin abandonar a la más difícil", () => {
  assert.equal(Math.round(comun([2e6, 2e6])), 2e6);
  assert.equal(Math.round(comun([1e6, 4e6])), 2e6);
  assert.equal(comun([1e6, 1e6, 12e6]), 6e6);
});

test("inicial: crece con la dificultad", () => assert.ok(inicial(4, 4e6) > inicial(1, 4e6)));
