// Versión de Android de video.js: mismas funciones, pero comprime el motor de Android (Motor.kt) y no el navegador.
// Acá queda la elección del bitrate, que usa los mismos cálculos que la web
import { geo, plan, elegir, tramo, compatible, automatica, mb, fmt, MB, sonidoRoto } from "./calc.js";
import { CW, CH, OBJETIVO, dificultad, parecido, proximo, inicial, comun } from "./calidad.js";
import { borrarTmp, libre, directo } from "./store.js";
const { pedir, Archivo } = window.nativo;

let stopped = false;
export const cargarMotor = async () => {};
export const hayHevc = () => pedir("hevc");
// Opción que solo existe acá: en el navegador x264 es demasiado lento
export const propias = (await pedir("x264")) ? { compatx264: "Máxima compresión (H.264, más lento)" } : {};
// Calidad fija de x264: más bajo se ve mejor y pesa más. FFShare usa 23
const CRF = 25;
export const empezar = () => (stopped = false);
export const cancelado = () => stopped;
export function cancelar() {
  stopped = true;
  pedir("cancelar");
}
export const unread = e => e.name === "NotReadableError" || e.name === "NotFoundError";
export const reclaimed = () => false;
const TRABADO = /^ERROR_CODE_(DECODER_INIT_FAILED|DECODING_FAILED|DECODING_FORMAT_UNSUPPORTED|MUXING_TIMEOUT)$/;
const claro = texto => Object.assign(Error(texto), { claro: true });

export const datos = file => pedir("datos", { uri: file.uri });
// Recorre el video entero del lado de Android (Revision.kt). Devuelve lo mismo que en la web:
// "ok", "duda" (no se pudo terminar) o { t, why } si está dañado
export async function revisar(file, seguir) {
  const mirar = setInterval(() => seguir() || pedir("dejarRevision"), 500);
  try {
    return await pedir("revisar", { uri: file.uri });
  } catch (e) {
    return unread(e) ? "duda" : { t: 0, why: "" };
  } finally {
    clearInterval(mirar);
  }
}

// Igual que en la web: dibuja la vista previa con giro, espejo, encuadre y bandas
export function paint(c, g, img) {
  c.fillStyle = "#000";
  c.fillRect(0, 0, g.W, g.H);
  c.save();
  c.beginPath();
  c.rect((g.W - g.dw) / 2, (g.H - g.dh) / 2, g.dw, g.dh);
  c.clip();
  c.translate(g.W / 2 - g.ox * g.k, g.H / 2 - g.oy * g.k);
  if (g.mirror) c.scale(-1, 1);
  c.rotate((g.rot * Math.PI) / 180);
  img((-g.w * g.k) / 2, (-g.h * g.k) / 2, g.w * g.k, g.h * g.k);
  c.restore();
}

export function drop(v) {
  if (v.tmp) borrarTmp(v.tmp);
  v.tmp = null;
}

// Cuadros en gris que Android deja en un archivo, uno detrás de otro
async function grises(r) {
  const b = new Uint8Array(await (await fetch(new Archivo(r).url)).arrayBuffer()), n = r.w * r.h;
  borrarTmp(r.uri);
  return Object.assign(Array.from({ length: Math.floor(b.length / n) }, (_, i) => b.subarray(i * n, (i + 1) * n)), { ancho: r.w });
}
async function aJpeg(img) {
  const cv = new OffscreenCanvas(img.width, img.height);
  cv.getContext("2d").drawImage(img, 0, 0);
  const blob = await cv.convertToBlob({ type: "image/jpeg", quality: 0.95 });
  return new Promise((ok, no) => {
    const r = new FileReader();
    r.onload = () => ok(r.result.split(",")[1]);
    r.onerror = no;
    r.readAsDataURL(blob);
  });
}

export async function compress(v, s, { muestra = false, copias = 1, aviso = () => {}, empieza = () => {}, progreso = () => {} } = {}) {
  const sigue = () => {
    if (stopped) throw Error("cancelado");
  };
  const uri = v.file.uri;
  v.cause = null;
  v.pct = 0;
  v.est = "";
  v.el.querySelector(".hecho")?.remove();
  v.step = "lectura del original";
  const d = await pedir("datos", { uri }).catch(e => {
    throw unread(e) ? new DOMException("original", "NotFoundError") : e;
  });
  v.step = "compresión";
  const { dur, w, h } = d, { start, end, secs } = tramo(s.a, s.b, dur);
  if (secs <= 0) throw claro("El fin del recorte debe ser posterior al inicio.");
  const lado = Math.min(w, h), fps = Math.round(d.fps);
  const height = Math.min(s.res || Infinity, lado), outFps = height === lado ? fps : Math.min(fps, 30);
  const hevc = !compatible(s.opt) && (await hayHevc());
  const mute = s.mute || !d.audio, x264 = s.opt in propias;
  const p = plan({ bytes: v.file.size, dur, secs, height, fps: outFps, hevc, opt: s.opt, mute, max: s.max });
  const g = geo(s, w, h, height), edited = g.edited || !!s.cover || s.mute || secs < dur - 0.5;
  const base = (v.file.size * secs) / dur;
  const portada = s.cover ? await aJpeg(s.cover) : "";
  v.info = w + "×" + h + ", " + d.codec + ", " + fps + " fps, " + mb(v.file.size) + ", " + Math.round(dur) + " s";

  // Si un decodificador falla, se prueba una vez más: puede ser algo pasajero y no el video.
  // Para la imagen, el segundo intento usa el decodificador que no depende del chip de video
  let soft = false, sordo = false, parte = 0;
  async function conReintento(a, b, convertir) {
    try {
      return await convertir();
    } catch (e) {
      const sonido = e.name === "AUDIO";
      if (stopped || !(sonido || TRABADO.test(e.name))) throw e;
      if (sonido && sordo) throw sonidoRoto();
      if (!sonido && soft) throw /DECOD/.test(e.name) ? Object.assign(new DOMException(e.message, "EncodingError"), { at: a + parte * (b - a) }) : e;
      if (sonido) sordo = true;
      else soft = true;
    }
    parte = 0;
    aviso("El decodificador se trabó, reintentando desde el principio…");
    await new Promise(ok => setTimeout(ok, 3000));
    sigue();
    empieza();
    return conReintento(a, b, convertir);
  }

  async function convert(a, b, rate, full = false) {
    sigue();
    const r = await conReintento(a, b, () => pedir(
      "convertir",
      {
        soft, uri, start: a, end: b, hevc, mute, g, clean: s.clean,
        rate: Math.round(rate), sound: p.sound, crf: x264 ? CRF : 0,
        fps: fps > 31 && height < lado ? 30 : 0,
        portada: full ? portada : "",
        nombre: full ? v.file.name : "",
        directo: full && directo(),
      },
      full ? p => ((parte = p), progreso(p)) : undefined,
    ));
    sigue();
    if (r.mudo) {
      borrarTmp(r.uri);
      throw sonidoRoto();
    }
    return new Archivo(r);
  }

  // Mide qué tan difícil es cada momento del video
  async function explorar() {
    const n = Math.min(Math.max(Math.round((end - start) / 2), 4), 24);
    const ts = Array.from({ length: n }, (_, i) => start + ((i + 0.5) * (end - start)) / n);
    const f = await grises(await pedir("pares", { uri, ts, paso: 1 / outFps, w: CW, h: CH }));
    return ts.map((t, i) => ({ t, c: dificultad(f[2 * i + 1], f[2 * i]) }));
  }
  // Compara contra la misma escena comprimida casi sin pérdida: así las dos pasan por el mismo camino
  // y solo se mide lo que quita el bitrate
  async function comparar(ref, x) {
    const [a, b] = [await grises(await pedir("cuadros", { uri: ref.uri })), await grises(await pedir("cuadros", { uri: x.uri }))];
    const dbs = a.map((f, i) => parecido(f, b[i], a.ancho));
    return dbs.reduce((m, n) => m + n) / dbs.length;
  }
  async function medir() {
    aviso("Midiendo cuánto se puede comprimir…");
    const orden = (await explorar()).toSorted((a, b) => a.c - b.c);
    const elegidos = new Set((secs < 40 ? [0.5, 0.9] : [0.5, 0.9, 0.2, 0.7]).map(q => orden[Math.floor(q * orden.length)]));
    const rates = [], len = Math.min(3, secs);
    let k = 1, real = 1;
    for (const q of elegidos) {
      const a = Math.min(q.t, end - len), hechas = [], ref = await convert(a, a + len, Math.min(p.preset * 6, 50e6));
      let rate = k * inicial(q.c, p.preset);
      for (let i = 0; i < 2; i++) {
        const x = await convert(a, a + len, rate);
        real = (x.size * 8) / len / (rate + p.sound);
        hechas.push({ rate, db: await comparar(ref, x) });
        borrarTmp(x.uri);
        rate = proximo(hechas);
        if (Math.abs(hechas.at(-1).db - OBJETIVO) < 0.7) break;
      }
      borrarTmp(ref.uri);
      rates.push(rate);
      k = rate / inicial(q.c, p.preset);
    }
    const techo = Math.min(p.limit * 0.75, p.preset * 1.5 + p.sound) / real - p.sound;
    const rate = Math.max(Math.min(comun(rates), techo), p.preset * 0.08);
    return { rate, bps: (rate + p.sound) * real };
  }
  // x264 mantiene la calidad y el peso sale del video: acá solo se estima, con muestras de distintas partes.
  // Tiene un tope, para no pasar nunca del 85 % del original ni del peso máximo. Los 2 segundos de más son
  // los que x264 puede gastar por adelantado
  const topeX = Math.max(((p.limit * 0.97 - p.sound) * secs) / (secs + 2), p.preset * 0.08);
  async function estimar() {
    const n = secs > 30 ? Math.min(3 + Math.floor(secs / 300), 8) : 1, len = Math.min(3, secs);
    let bytes = 0;
    for (let i = 0; i < n; i++) {
      aviso("Calculando cuánto va a pesar…");
      const a = start + ((i + 0.5) * secs) / n - len / 2, x = await convert(a, a + len, topeX);
      borrarTmp(x.uri);
      bytes += x.size;
    }
    return { rate: topeX, bps: Math.min((bytes * 8) / (n * len), topeX + p.sound) };
  }
  // Si no se puede medir, sale como «Compatible»
  const auto = x264 ? !muestra && (await estimar()) :
    automatica(s.opt) &&
    (await medir().catch(e => {
      if (stopped || unread(e) || e.sonido) throw e;
      console.warn("sin medir: " + e.message);
      return null;
    }));

  if (muestra) {
    const len = Math.min(5, secs), mid = start + (secs - len) / 2;
    const x = await convert(mid, mid + len, auto ? auto.rate : x264 ? topeX : p.rate);
    return { blob: x, size: auto ? (auto.bps * secs) / 8 : (x.size * secs) / len, base, mid, len };
  }

  const test = Math.min(6, secs), from = start + (secs - test) / 2, pruebas = auto ? [auto] : [];
  for (let f = 1; !auto && pruebas.length < 4; ) {
    aviso("Prueba rápida en " + height + "p, unos segundos…");
    const x = await convert(from, from + test, p.rate * f);
    borrarTmp(x.uri);
    pruebas.push({ rate: p.rate * f, bps: (x.size * 8) / test });
    const { bps } = pruebas.at(-1);
    if (bps < p.limit) break;
    // Si el codificador se pasó de lo pedido, se le pide menos en la misma medida
    f *= Math.max(Math.min(0.5, (p.rate + p.sound) / bps), 0.1);
  }
  const pick = elegir(pruebas, { ...p, edited });
  if (!pick) {
    if (pruebas.at(-1).bps >= p.tope)
      throw claro("No entra en " + s.max + " MB: con la calidad más baja llegaría a unos " + mb((pruebas.at(-1).bps * secs) / 8) + ". Elige un tamaño de salida más chico, recorta el video o sube el peso máximo.");
    throw claro("La prueba muestra que este celular no logra reducirlo lo suficiente. Elige un tamaño de salida más chico.");
  }
  const peso = (pick.bps * secs) / 8, lugar = peso * (x264 ? 1.5 : 1.1) * (directo() ? 1 : copias) + 50e6, hay = await libre();
  v.est = "Peso estimado: " + mb(peso) + " en " + height + "p. ";
  if (hay < lugar)
    throw claro(
      "⚠️ No hay espacio suficiente. El video comprimido pesaría unos " + fmt(peso) + ". Hacen falta " + fmt(lugar) + " libres y hay " + fmt(hay) +
        ". Libera espacio y toca «Comprimir cola» para seguir. (Pedido " + Math.round((pick.rate + p.sound) / 1000) + " kbps, medido " + Math.round(pick.bps / 1000) + " kbps, " + Math.round(secs) + " s)",
    );
  aviso("Comprimiendo. " + v.est);
  empieza();
  const blob = await convert(start, end, pick.rate, true);
  v.tmp = blob.uri;
  blob.guardado = u => botones(v, u);
  return {
    blob,
    base,
    recortado: secs < dur - 0.5,
    codec: hevc ? "H.265" : "H.264",
    heavy: !edited && blob.size >= base,
    dims: g.edited ? " (" + g.W + "×" + g.H + ")" : "",
    size: height,
    orig: lado,
    pasado: s.max > 0 && blob.size > s.max * MB,
  };
}

// Cuando el video ya está guardado
function botones(v, uri) {
  const div = document.createElement("div");
  div.className = "row hecho";
  for (const [texto, metodo] of [["Compartir", "compartir"], ["Ver", "ver"]]) {
    const b = document.createElement("button");
    b.textContent = texto;
    b.onclick = () => pedir(metodo, { uri }).catch(e => pedir("cartel", { texto: "No se pudo abrir: " + e.message }));
    div.append(b);
  }
  v.el.append(div);
}
