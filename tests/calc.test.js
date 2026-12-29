import test from "node:test";
import assert from "node:assert/strict";
import { MB, fmt, minuto, alturas, geo, isStd, tramo, fraccion, partes, plan, elegir, intact, nombreSalida, compatible } from "../calc.js";

const AJ = { rot: 0, mirror: false, frame: 0, pos: 50, pad: false };
const kbps = p => (p.rate + p.sound) / 1000;

test("sin cambios, la imagen queda igual", () => {
  const g = geo(AJ, 1920, 1080, 1080);
  assert.deepEqual([g.W, g.H, g.edited], [1920, 1080, false]);
});

test("achicar mantiene la proporción y medidas pares", () => {
  const g = geo(AJ, 1920, 1080, 720);
  assert.deepEqual([g.W, g.H], [1280, 720]);
  const raro = geo(AJ, 1079, 607, 361);
  assert.ok(raro.W % 2 === 0 && raro.H % 2 === 0);
});

test("nunca agranda", () => {
  assert.deepEqual([geo(AJ, 640, 360, 1080).W, geo(AJ, 640, 360, 1080).H], [640, 360]);
});

test("girar 90° cambia ancho por alto", () => {
  const g = geo({ ...AJ, rot: 90 }, 1920, 1080, 1080);
  assert.deepEqual([g.W, g.H, g.edited], [1080, 1920, true]);
});

test("encuadre cuadrado y vertical, con posición", () => {
  const c = geo({ ...AJ, frame: 1 }, 1920, 1080, 1080);
  assert.deepEqual([c.W, c.H, c.ox], [1080, 1080, 0]);
  assert.equal(geo({ ...AJ, frame: 1, pos: 0 }, 1920, 1080, 1080).ox, -420);
  const v = geo({ ...AJ, frame: 0.5625 }, 1920, 1080, 1080);
  assert.ok(Math.abs(v.W / v.H - 0.5625) < 0.01);
});

test("las bandas llevan a un tamaño estándar", () => {
  const g = geo({ ...AJ, pad: true }, 1440, 1080, 1080);
  assert.deepEqual([g.W, g.H, g.dw, g.dh], [1920, 1080, 1440, 1080]);
  const alto = geo({ ...AJ, pad: true }, 1080, 1440, 1080);
  assert.deepEqual([alto.W, alto.H], [1080, 1920]);
  assert.ok(isStd(1080, 1920) && !isStd(1440, 1080));
});

test("tamaños ofrecidos: el original y los más chicos", () => {
  assert.deepEqual(alturas(1080), [1080, 720, 480, 360, 240]);
  assert.deepEqual(alturas(540), [540, 480, 360, 240]);
});

test("tramo y fracción", () => {
  assert.deepEqual(tramo(10, 0, 60), { start: 10, end: 60, secs: 50 });
  assert.deepEqual(tramo(0, 99, 60), { start: 0, end: 60, secs: 60 });
  assert.equal(fraccion(10, 25, 60), 0.25);
  assert.equal(fraccion(0, 0, undefined), 1, "sin duración conocida cuenta todo");
  assert.equal(fraccion(50, 20, 60), 1, "un tramo inválido no da negativo");
});

test("dividir por segundos: sin huecos y la última más corta", () => {
  const { count, tramos } = partes({ a: 5, b: 155, dur: 200, bytes: 1, n: 60 });
  assert.equal(count, 3);
  assert.deepEqual(tramos, [[5, 65], [65, 125], [125, 155]]);
});

test("dividir por MB: partes iguales que cubren el tramo", () => {
  const { count, tramos } = partes({ a: 0, b: 100, dur: 100, bytes: 95 * MB, n: 20, porMB: true });
  assert.equal(count, 5);
  assert.equal(tramos[0][0], 0);
  assert.equal(tramos.at(-1)[1], 100);
});

test("dividir rechaza valores sin sentido", () => {
  assert.deepEqual(partes({ a: 0, b: 30, dur: 30, bytes: 1, n: 60 }), { count: 1, tramos: [] });
  assert.equal(partes({ a: 0, b: 3600, dur: 3600, bytes: 1, n: 1 }).tramos.length, 0);
  assert.equal(partes({ a: 0, b: 30, dur: 30, bytes: 1, n: 0 }).count, 0);
});

const VIDEO = { bytes: 750 * MB, dur: 600, secs: 600, height: 1080, fps: 30, hevc: false, opt: "calidad", mute: false };

test("sin peso máximo: apunta a la calidad de la resolución", () => {
  const p = plan(VIDEO);
  assert.equal(p.rate, 4e6);
  assert.equal(p.sound, 128000);
  assert.equal(p.tope, Infinity);
  assert.ok(plan({ ...VIDEO, opt: "liviano" }).rate < p.rate);
  assert.ok(plan({ ...VIDEO, hevc: true }).rate < p.rate);
});

test("compatible más liviano baja el peso mucho más que compatible, aunque el original ya sea liviano", () => {
  const corto = { ...VIDEO, bytes: 13.9 * MB, dur: 18, secs: 18 }, baja = opt => 1 - (kbps(plan({ ...corto, opt })) * 1000 * 18) / 8 / corto.bytes;
  assert.ok(baja("compat") > 0.35 && baja("compat") < 0.4);
  assert.ok(baja("compatmin") > 0.55);
  assert.ok(compatible("compat") && compatible("compatmin") && !compatible("liviano"));
});

test("con peso máximo, imagen y sonido juntos entran", () => {
  for (const max of [10, 16, 25, 100]) {
    const p = plan({ ...VIDEO, max });
    assert.ok((kbps(p) * 1000 * 600) / 8 < max * MB, max + " MB");
  }
});

test("con poco lugar baja el sonido, no solo la imagen", () => {
  assert.ok(plan({ ...VIDEO, max: 10 }).sound < 96000);
  assert.equal(plan({ ...VIDEO, max: 10, mute: true }).sound, 0);
});

test("solo usa bitrates de sonido que el celular acepta", () => {
  assert.equal(plan({ ...VIDEO, max: 10, audios: [128000, 96000] }).sound, 96000);
});

test("el peso máximo se calcula sobre el tramo, no sobre todo el video", () => {
  assert.ok(plan({ ...VIDEO, max: 10, secs: 60 }).tope > 9 * plan({ ...VIDEO, max: 10 }).tope);
});

test("elegir: la primera prueba que reduce", () => {
  const pr = [{ bps: 900 }, { bps: 500 }, { bps: 300 }];
  assert.equal(elegir(pr, { limit: 600, tope: Infinity }), pr[1]);
});

test("elegir: un video editado se acepta aunque no reduzca, pero nunca por encima del máximo", () => {
  const pr = [{ bps: 900 }, { bps: 500 }, { bps: 300 }];
  assert.equal(elegir(pr, { limit: 100, tope: Infinity, edited: true }), pr[0]);
  assert.equal(elegir(pr, { limit: 100, tope: 600, edited: true }), pr[1]);
  assert.equal(elegir(pr, { limit: 100, tope: 200, edited: true }), undefined);
  assert.equal(elegir(pr, { limit: 100, tope: Infinity, edited: false }), undefined);
});

test("intact detecta cuadros rotos", () => {
  assert.equal(intact(new Uint8Array([0, 0, 0, 2, 0x65, 1]), 4), true);
  assert.equal(intact(new Uint8Array([0, 0, 0, 9, 0x65, 1]), 4), false, "largo que se pasa");
  assert.equal(intact(new Uint8Array([0, 0, 0, 2, 0xff, 1]), 4), false, "bit prohibido");
  assert.equal(intact(new Uint8Array(8), 4), false, "vacío");
});

test("nombres y textos", () => {
  assert.equal(nombreSalida("  ", "viaje.a.mov"), "compr-viaje.a");
  assert.equal(nombreSalida("a/b:c.mp4", "x.mp4"), "a-b-c");
  assert.equal(nombreSalida("..", "x.mp4"), "compr-video");
  assert.equal(minuto(65.9), "1:05");
  assert.equal(fmt(2 * 1024 * MB), "2.0 GB");
});
