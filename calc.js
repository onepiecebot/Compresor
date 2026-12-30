// Cálculos puros: sin pantalla, sin archivos y sin motor de video, para poder probarlos (npm test)

export const MB = 1048576;
const GB = 1073741824;
export const mb = n => (n / MB).toFixed(1) + " MB";
export const fmt = n => (n >= GB ? (n / GB).toFixed(1) + " GB" : mb(n));
export const minuto = t => Math.floor(t / 60) + ":" + String(Math.floor(t % 60)).padStart(2, "0");

export const even = n => 2 * Math.round(n / 2);

// ---------- Tamaños e imagen ----------

const STD = [[426, 240], [640, 360], [854, 480], [1280, 720], [1920, 1080], [2560, 1440], [3840, 2160]];
export const isStd = (a, b) => STD.some(([l, s]) => Math.max(a, b) === l && Math.min(a, b) === s);

export const ALTURAS = [2160, 1440, 1080, 720, 480, 360, 240];
// Tamaños que se ofrecen para un video: el suyo y los estándar más chicos
export const alturas = lado => [lado, ...ALTURAS.filter(x => x < lado)];

// Resultado de giro, espejo, encuadre y bandas. size = lado corto pedido
export function geo({ rot = 0, mirror = false, frame = 0, pos = 50, pad = false }, w, h, size) {
  const [rw, rh] = rot % 180 ? [h, w] : [w, h];
  const cw = frame && rw / rh > frame ? rh * frame : rw;
  const ch = frame && rw / rh < frame ? rw / frame : rh;
  const p = pos / 100 - 0.5;
  const k = Math.min(1, size / Math.min(cw, ch));
  const dw = even(cw * k), dh = even(ch * k);
  let W = dw, H = dh;
  if (pad) {
    const f = STD.find(([l, s]) => s >= Math.min(dw, dh) && l >= Math.max(dw, dh));
    if (f) [W, H] = dw >= dh ? f : [f[1], f[0]];
  }
  const edited = !!(rot || mirror || frame || W !== dw || H !== dh);
  return { W, H, dw, dh, k, w, h, rot, mirror, ox: p * (rw - cw), oy: p * (rh - ch), edited };
}

// ---------- Tramos ----------

// Tramo elegido dentro del video. Sin fin (0) = hasta el final
export function tramo(a, b, dur) {
  const start = Math.max(a || 0, 0), end = Math.min(b || dur, dur);
  return { start, end, secs: end - start };
}

// Qué parte del video se usa, de 0 a 1. Mientras no se sepa la duración, todo
export function fraccion(a, b, dur) {
  if (!(dur > 0)) return 1;
  const { secs } = tramo(a, b, dur);
  return secs > 0 ? Math.min(secs / dur, 1) : 1;
}

// Divide el tramo [a, b] en partes de n segundos o de n MB
export function partes({ a, b, dur, bytes, n, porMB }) {
  if (!(dur > 0 && b > a && n > 0)) return { count: 0, tramos: [] };
  const count = Math.ceil(porMB ? (bytes * (b - a)) / dur / (n * MB) : (b - a) / n);
  if (count < 2 || count > 50) return { count, tramos: [] };
  const L = porMB ? (b - a) / count : n;
  return { count, tramos: Array.from({ length: count }, (_, i) => [a + i * L, Math.min(b, a + (i + 1) * L)]) };
}

// ---------- Bitrate ----------

const AUDIO = [128000, 96000, 64000, 48000, 32000];
const VIDEO_MIN = 40000;

// Las opciones compatibles salen en H.264: otras apps, como Telegram, las mandan sin recomprimir
export const compatible = opt => opt.startsWith("compat");
// La automática mide el video y reparte el bitrate por escena (ver calidad.js)
export const automatica = opt => opt === "compatmin";
// Parte del bitrate de imagen que usa cada opción liviana
const PARTE = { liviano: 0.7 };

// Reparte el peso entre imagen y sonido.
// bytes y dur: del original completo. secs: del tramo. max: peso máximo en MB (0 = sin límite)
// audios: bitrates que este celular sabe producir
export function plan({ bytes, dur, secs, height, fps, hevc, opt, mute, max = 0, audios = AUDIO }) {
  const source = (bytes * 8) / dur;
  // Tope que pidió la persona, con 5 % de margen
  const tope = max > 0 ? (max * MB * 8 * 0.95) / secs : Infinity;
  // Para que valga la pena, tiene que quedar al menos 15 % por debajo del original
  const limit = Math.min(source * 0.85, tope);
  // Objetivo según la imagen. Se usa el menor entre esto y el 64 % del original
  const preset = 4e6 * (height / 1080) ** 1.75 * Math.sqrt(Math.max(30, fps) / 30) * (hevc ? 0.65 : 1);
  const libre = limit * 0.75;
  let sound = 0;
  if (!mute) {
    const opciones = audios.filter(x => x <= (source < 800000 ? 96000 : 128000)).sort((x, y) => y - x);
    // El sonido baja hasta que la imagen se lleve por lo menos la mitad
    sound = opciones.find(x => libre - x >= x) ?? opciones.at(-1) ?? 96000;
  }
  const rate = Math.max(Math.min(preset, libre - sound) * (PARTE[opt] ?? 1), VIDEO_MIN);
  return { rate, sound, limit, tope, preset };
}

// Elige entre las pruebas ya hechas, de mayor a menor calidad. bps = lo que pesó de verdad cada una.
// Si se editó el video se acepta aunque no reduzca, pero nunca por encima del peso máximo. Como ninguna reduce, va la más chica:
// hay codificadores que se pasan varias veces del bitrate pedido
export function elegir(pruebas, { limit, tope, edited }) {
  return pruebas.find(p => p.bps < limit) ?? (edited ? pruebas.filter(p => p.bps < tope).sort((a, b) => a.bps - b.bps)[0] : undefined);
}

// ---------- Revisión y nombres ----------

// Cada cuadro H.264/H.265 es una serie de [largo][datos]: si está roto, las cuentas no cierran
export function intact(d, n) {
  let i = 0;
  while (i + n <= d.length) {
    let l = 0;
    for (let k = 0; k < n; k++) l = l * 256 + d[i + k];
    if (!l) break;
    if (i + n + l > d.length || d[i + n] & 128) return false;
    i += n + l;
  }
  return i > 0 && d.subarray(i).every(x => !x);
}

export const porDefecto = original => "compr-" + original.replace(/\.[^.]+$/, "");
// Nombre de archivo válido, sin la extensión
export const nombreSalida = (escrito, original) =>
  (escrito.trim() || porDefecto(original))
    .replace(/\.mp4$/i, "")
    .replace(/[\\/:*?"<>|]/g, "-")
    .replace(/^\.+/, "") || "compr-video";

// Error de un video cuyo sonido no se puede convertir. La app no lo comprime sola: pregunta si va sin sonido
export const sonidoRoto = () =>
  Object.assign(Error("⚠️ El sonido de este video está roto o en un formato que no se puede convertir, así que no se comprimió. Si igual lo quieres, toca «Comprimir sin sonido»."), { claro: true, sonido: true });
