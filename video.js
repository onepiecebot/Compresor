// Lectura, revisión y compresión de videos con Mediabunny (WebCodecs)
import { geo, intact, plan, elegir, tramo, compatible, automatica, mb, MB, sonidoRoto } from "./calc.js";
import { CW, CH, OBJETIVO, gris, dificultad, parecido, proximo, inicial, comun } from "./calidad.js";
import { freshTmp, nuevoTmp, borrarTmp, fits } from "./store.js";

let M, current = null, stopped = false, cortar = null;
export const cargarMotor = async () => (M = await import("./lib/mediabunny-1.25.0.min.js"));
export const hayHevc = () => M.canEncodeVideo("hevc").catch(() => false);

export const empezar = () => (stopped = false);
export const cancelado = () => stopped;
export function cancelar() {
  stopped = true;
  if (!current) return;
  // Al cancelar, execute() del motor no termina nunca: hay que cortar la espera desde acá.
  // Primero se le da un momento para que cierre el archivo temporal
  const fin = cortar;
  Promise.race([current.cancel().catch(() => {}), new Promise(ok => setTimeout(ok, 3000))]).then(() => fin?.(Error("cancelado")));
}

export const unread = e => e.name === "NotReadableError" || e.name === "NotFoundError" || /network error/i.test(e.message);
// Error que ya explica qué pasó y qué hacer: se muestra tal cual, sin datos técnicos
const claro = (texto, mas) => Object.assign(Error(texto), { claro: true }, mas);
export const reclaimed = e => /reclaim/i.test(e.message);

// Ajustes que el motor no ofrece: se cambian justo al configurar el codificador y el decodificador
let cbr = true; // bitrate constante: evita que Android suba el peso por su cuenta
let outFps = 30;
let soft = false; // decodificador por software, para un reintento
let mira = null; // recibe cada cuadro justo antes de codificarlo
if (window.VideoEncoder) {
  const { configure, encode } = VideoEncoder.prototype;
  VideoEncoder.prototype.configure = function (c) {
    return configure.call(this, { ...c, framerate: outFps, ...(cbr && { bitrateMode: "constant" }) });
  };
  VideoEncoder.prototype.encode = function (f, o) {
    mira?.(f);
    return encode.call(this, f, o);
  };
}
if (window.VideoDecoder) {
  const configure = VideoDecoder.prototype.configure;
  VideoDecoder.prototype.configure = function (c) {
    return configure.call(this, soft ? { ...c, hardwareAcceleration: "prefer-software" } : c);
  };
}

let audioRoto = false; // el decodificador de audio avisó un error
if (window.AudioDecoder)
  window.AudioDecoder = class extends AudioDecoder {
    constructor(i) {
      super({
        ...i,
        error: e => {
          audioRoto ||= !reclaimed(e);
          i.error(e);
        },
      });
    }
  };

const abrir = file => new M.Input({ source: new M.BlobSource(file), formats: M.ALL_FORMATS });
const cuadrosPorSegundo = async track => (await track.computePacketStats(120)).averagePacketRate || 30;

export async function datos(file) {
  const input = abrir(file), t = await input.getPrimaryVideoTrack();
  return { codec: t.codec, w: t.displayWidth, h: t.displayHeight, fps: await cuadrosPorSegundo(t), dur: await input.computeDuration() };
}

// Revisión rápida: recorre los datos sin reproducir todo y prueba solo los cuadros clave.
// Devuelve "ok", "duda" (no se pudo terminar) o { t, why } si el video está dañado
export async function revisar(file, seguir) {
  let t = 0, why = "", bad = null;
  try {
    const input = abrir(file);
    const video = await input.getPrimaryVideoTrack(), audio = await input.getPrimaryAudioTrack();
    if (!video) throw Error("sin video");
    if (audio) {
      let end = null;
      for await (const p of new M.EncodedPacketSink(audio).packets()) {
        if (end !== null && p.timestamp - end > 2) {
          t = end;
          why = " (el sonido se corta)";
          throw Error("corte");
        }
        end = p.timestamp + p.duration;
      }
    }
    if (await video.canDecode()) {
      const cfg = await video.getDecoderConfig(), x = cfg.description;
      const d = x && new Uint8Array(x.buffer || x, x.byteOffset || 0, x.byteLength);
      const n = !d ? 0 : video.codec === "avc" ? (d[4] & 3) + 1 : video.codec === "hevc" ? (d[21] & 3) + 1 : 0;
      const dec = new VideoDecoder({ output: f => f.close(), error: e => (bad = e) });
      dec.configure(cfg);
      for await (const p of new M.EncodedPacketSink(video).packets()) {
        if (!seguir()) break;
        t = p.timestamp;
        if (n && !intact(p.data, n)) throw Error("datos dañados");
        if (p.type !== "key") continue;
        if (bad) throw bad;
        dec.decode(p.toEncodedVideoChunk());
        if (dec.decodeQueueSize > 3)
          await new Promise(ok => {
            dec.ondequeue = ok;
            setTimeout(ok, 200);
          });
      }
      await dec.flush();
      dec.close();
      if (bad) throw bad;
    }
    return "ok";
  } catch (e) {
    if (unread(e) || reclaimed(e) || e.name === "QuotaExceededError" || document.hidden) return "duda";
    return { t, why };
  }
}

// Dibuja un cuadro con el giro, espejo, encuadre y bandas que calculó geo()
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

// ---------- Calidad automática ----------

let chico, grande;
const lienzo = (w, h) => new OffscreenCanvas(w, h).getContext("2d", { willReadFrequently: false });
function achicar(dibujar) {
  chico ??= lienzo(CW, CH);
  dibujar(chico);
  return gris(chico.getImageData(0, 0, CW, CH).data);
}
function entero(w, h, dibujar) {
  if (grande?.canvas.width !== w || grande.canvas.height !== h) grande = lienzo(w, h);
  dibujar(grande);
  return gris(grande.getImageData(0, 0, w, h).data);
}

// Guarda dos cuadros enteros de una prueba, tal como entran al codificador
function testigo(len) {
  const fotos = [], en = [len * 0.5, len * 0.9];
  const mira = f => {
    const t = f.timestamp / 1e6, w = f.displayWidth, h = f.displayHeight;
    if (fotos.length < en.length && t >= en[fotos.length]) fotos.push({ t, w, h, g: entero(w, h, x => x.drawImage(f, 0, 0, w, h)) });
  };
  return { fotos, mira };
}

// Qué tan parecido quedó lo comprimido a lo que entró al codificador
async function comparar(blob, fotos) {
  const sink = new M.VideoSampleSink(await abrir(blob).getPrimaryVideoTrack()), dbs = [];
  for (const { t, w, h, g } of fotos) {
    const s = await sink.getSample(t + 0.002);
    if (s && Math.abs(s.timestamp - t) < 0.01) dbs.push(parecido(g, entero(w, h, x => s.draw(x, 0, 0, w, h)), w));
    s?.close();
  }
  if (!dbs.length) throw Error("no se pudo medir la calidad");
  return dbs.reduce((a, b) => a + b) / dbs.length;
}

// Dificultad en momentos repartidos por el tramo. Si hay un cuadro clave cerca se usa ese, que se lee sin decodificar lo anterior
async function explorar(track, g, start, end) {
  const n = Math.min(Math.max(Math.round((end - start) / 2), 4), 40), paso = 1 / outFps + 0.001;
  const claves = new M.EncodedPacketSink(track), momentos = [];
  for (let i = 0; i < n; i++) {
    const t = start + ((i + 0.5) * (end - start)) / n, k = await claves.getKeyPacket(t);
    momentos.push(k && k.timestamp >= start && t - k.timestamp < 1.1 ? k.timestamp : t);
  }
  const ts = [...new Set(momentos)].flatMap(t => [t + 0.001, t + paso]), puntos = [];
  let ant = null, antT = 0, i = 0;
  for await (const s of new M.VideoSampleSink(track).samplesAtTimestamps(ts)) {
    if (stopped) {
      s?.close();
      break;
    }
    const x = s && achicar(c => {
      c.save();
      c.scale(CW / g.W, CH / g.H);
      paint(c, g, (a, b, dw, dh) => s.draw(c, a, b, dw, dh));
      c.restore();
    });
    if (i++ % 2) ant && x && s.timestamp > antT && puntos.push({ t: antT, c: dificultad(x, ant) });
    else [ant, antT] = [x, s?.timestamp];
    s?.close();
  }
  if (!puntos.length) throw Error("no se pudo medir el video");
  return puntos;
}

export function drop(v) {
  if (v.tmp) borrarTmp(v.tmp);
  v.tmp = null;
}

// Bitrates de sonido que este celular sabe producir en AAC. Sin AAC se usa otro códec y sirven todos
async function audiosPosibles(input) {
  const a = await input.getPrimaryAudioTrack();
  if (!a) return undefined;
  const propio = { numberOfChannels: a.numberOfChannels, sampleRate: a.sampleRate };
  for (const forma of [propio, {}]) {
    const ok = [];
    for (const bitrate of [128000, 96000, 64000, 48000, 32000]) if (await M.canEncodeAudio("aac", { ...forma, bitrate }).catch(() => false)) ok.push(bitrate);
    if (ok.length) return ok;
  }
  return undefined;
}

async function abrirOriginal(v) {
  // Referencia nueva al original justo antes de usarlo
  if (v.file.handle) v.src = await v.file.handle.getFile().catch(() => v.file);
  const sirve = f => f.slice(0, 16).arrayBuffer().then(() => true, () => false);
  if (!(await sirve(v.src))) v.src = v.file;
  if (!(await sirve(v.src))) throw new DOMException("original", "NotFoundError");
}

// Comprime un video de la cola.
// v: el trabajo. Acá se anotan src, tmp, step, info, pct y cause para poder explicar un error
// s: los ajustes elegidos (ver ajustes() en app.js)
// muestra: solo unos segundos, para comparar calidades
// copias: cuántas veces va a estar el resultado en el celular a la vez
export async function compress(v, s, { muestra = false, copias = 1, aviso = () => {}, empieza = () => {}, progreso = () => {} } = {}) {
  cbr = true;
  v.cause = null;
  v.pct = 0;
  v.est = "";
  v.step = "lectura del original";
  await abrirOriginal(v);
  if (v.bad) throw Error("el video está dañado");
  v.step = "preparar el temporal";
  await freshTmp();
  v.step = "compresión";

  const input = abrir(v.src), track = await input.getPrimaryVideoTrack();
  if (!track) throw Error("no se encontró video en el archivo");
  const dur = await input.computeDuration(), { start, end, secs } = tramo(s.a, s.b, dur);
  if (secs <= 0) throw claro("El fin del recorte debe ser posterior al inicio.");
  const w = track.displayWidth, h = track.displayHeight, lado = Math.min(w, h), fps = await cuadrosPorSegundo(track);
  // Nunca más grande que el original
  const height = Math.min(s.res || Infinity, lado);
  outFps = height === lado ? Math.round(fps) : Math.min(Math.round(fps), 30);
  const hevc = !compatible(s.opt) && (await M.canEncodeVideo("hevc", { width: w, height: h }).catch(() => false));
  const p = plan({ bytes: v.file.size, dur, secs, height, fps: outFps, hevc, opt: s.opt, mute: s.mute, max: s.max, audios: await audiosPosibles(input) });
  const g = geo(s, w, h, height), edited = g.edited || !!s.cover || s.mute || secs < dur - 0.5;
  // Lo que pesa en el original el tramo elegido
  const base = (v.file.size * secs) / dur;
  v.info = w + "×" + h + ", " + track.codec + ", " + Math.round(fps) + " fps, " + mb(v.file.size) + ", " + Math.round(dur) + " s";

  async function convert(trim, bitrate, full) {
    const video = {
      bitrate: Math.round(bitrate),
      codec: hevc ? "hevc" : "avc",
      forceTranscode: true,
      ...(fps > 31 && height < lado && { frameRate: 30 }),
    };
    let ran = false;
    const cover = full && s.cover;
    if (g.edited || cover) {
      let n = Math.round(outFps * 0.5);
      const cv = new OffscreenCanvas(g.W, g.H), c2 = cv.getContext("2d");
      Object.assign(video, {
        allowRotationMetadata: false,
        allowTransformationMetadata: false,
        processedWidth: g.W,
        processedHeight: g.H,
        process: x => {
          ran = true;
          const conPortada = cover && n-- > 0;
          paint(c2, g, (a, b, dw, dh) => (conPortada ? c2.drawImage(cover, a, b, dw, dh) : x.draw(c2, a, b, dw, dh)));
          return cv;
        },
      });
    } else {
      // En H.264, los verticales de celular se guardan ya girados: con la marca de rotación, Telegram los recomprime.
      // El motor solo gira los cuadros de verdad cuando hay un paso propio, aunque no cambie nada
      if (!hevc && track.rotation) video.process = x => x;
      if (lado > height) video[w > h ? "height" : "width"] = height;
    }

    const tmp = full ? await nuevoTmp() : null;
    let target;
    if (tmp) {
      v.tmp = tmp.name;
      const out = await tmp.handle.createWritable();
      // Se anota el primer error de escritura: el motor después lo tapa con otro
      const rec = q =>
        q.catch(x => {
          v.cause ??= x;
          throw x;
        });
      target = new M.StreamTarget(new WritableStream({ write: c => rec(out.write(c)), close: () => rec(out.close()), abort: x => out.abort(x) }), { chunked: true });
    } else target = new M.BufferTarget();

    const output = new M.Output({ format: new M.Mp4OutputFormat(tmp ? { fastStart: false } : {}), target });
    const c = await M.Conversion.init({ input, output, video, audio: s.mute ? { discard: true } : { bitrate: p.sound }, trim, ...(s.clean && { tags: {} }) });
    if (!c.isValid || c.discardedTracks.some(d => d.track.type === "video"))
      throw Error("este navegador no puede convertir ese formato (" + c.discardedTracks.map(d => d.reason).join() + ")");
    if (!s.mute && c.discardedTracks.some(d => d.track.type === "audio") && !c.utilizedTracks.some(t => t.type === "audio")) throw sonidoRoto();
    current = c;
    audioRoto = false;
    if (stopped) throw Error("cancelado");
    if (full) {
      c.onProgress = progreso;
      empieza();
    }
    await Promise.race([c.execute(), new Promise((_, no) => (cortar = no))]).catch(e => {
      if (stopped || !audioRoto) throw e;
      c.cancel().catch(() => {});
      throw sonidoRoto();
    });
    current = null;
    if (stopped) throw Error("cancelado");
    if ((g.edited || cover) && !ran) throw Error("el motor de video no pudo aplicar el giro o encuadre");
    return { blob: tmp ? await tmp.handle.getFile() : new Blob([target.buffer], { type: "video/mp4" }) };
  }
  // Algunos celulares no aceptan bitrate constante: se repite sin él
  async function prueba(trim, bitrate) {
    try {
      return await convert(trim, bitrate, false);
    } catch (e) {
      if (stopped || !cbr || e.sonido) throw e;
      cbr = false;
      return convert(trim, bitrate, false);
    }
  }

  // Calidad automática: comprime muestras de escenas de distinta dificultad, las compara con el original
  // y saca de ahí el bitrate que necesita el video
  async function medir() {
    aviso("Midiendo cuánto se puede comprimir…");
    const orden = (await explorar(track, g, start, end)).toSorted((a, b) => a.c - b.c);
    const elegidos = new Set((secs < 40 ? [0.5, 0.9] : [0.5, 0.9, 0.2, 0.7]).map(q => orden[Math.floor(q * orden.length)]));
    const rates = [], len = Math.min(3, secs);
    let k = 1, real = 1;
    for (const q of elegidos) {
      const a = Math.min(q.t, end - len), hechas = [];
      let rate = k * inicial(q.c, p.preset);
      for (let i = 0; i < 2; i++) {
        const w = testigo(len);
        mira = w.mira;
        const { blob } = await prueba({ start: a, end: a + len }, rate).finally(() => (mira = null));
        real = (blob.size * 8) / len / (rate + p.sound);
        hechas.push({ rate, db: await comparar(blob, w.fotos) });
        rate = proximo(hechas);
        if (Math.abs(hechas.at(-1).db - OBJETIVO) < 0.7) break;
      }
      rates.push(rate);
      // La siguiente escena arranca de lo aprendido con esta
      k = rate / inicial(q.c, p.preset);
    }
    // Nunca pesa más que «Compatible» con un original liviano, ni se dispara con uno pesado
    const techo = Math.min(p.limit * 0.75, p.preset * 1.5 + p.sound) / real - p.sound;
    const rate = Math.max(Math.min(comun(rates), techo), p.preset * 0.08);
    return { rate, bps: (rate + p.sound) * real };
  }
  // Si no se puede medir, sale como «Compatible»
  const auto =
    automatica(s.opt) &&
    (await medir().catch(e => {
      if (stopped || unread(e) || e.sonido) throw e;
      return null;
    }));

  if (muestra) {
    const len = Math.min(5, secs), mid = start + (secs - len) / 2;
    const out = await prueba({ start: mid, end: mid + len }, auto ? auto.rate : p.rate);
    return { blob: out.blob, size: auto ? (auto.bps * secs) / 8 : (out.blob.size * secs) / len, base, mid, len };
  }

  // Prueba de unos segundos para elegir ajustes que de verdad reduzcan.
  // Nunca se baja la resolución elegida: solo se ajusta el peso
  const test = Math.min(6, secs), from = start + (secs - test) / 2, pruebas = auto ? [auto] : [];
  for (const f of auto ? [] : [1, 0.5, 0.3]) {
    aviso("Prueba rápida en " + height + "p, unos segundos…");
    const out = await prueba({ start: from, end: from + test }, p.rate * f);
    pruebas.push({ ...out, rate: p.rate * f, bps: (out.blob.size * 8) / test });
    if (pruebas.at(-1).bps < p.limit) break;
  }
  const pick = elegir(pruebas, { ...p, edited });
  if (!pick) {
    const minimo = (pruebas.at(-1).bps * secs) / 8;
    if (pruebas.at(-1).bps >= p.tope)
      throw claro("No entra en " + s.max + " MB: con la calidad más baja llegaría a unos " + mb(minimo) + ". Elige un tamaño de salida más chico, recorta el video o sube el peso máximo.");
    throw claro("La prueba muestra que este celular no logra reducirlo lo suficiente. Elige un tamaño de salida más chico.");
  }
  let out = pick;
  // Un video muy corto ya quedó entero en la prueba, salvo la portada
  if (secs > test || s.cover || auto) {
    const peso = (pick.bps * secs) / 8;
    v.est = "Peso estimado: " + mb(peso) + " en " + height + "p. ";
    aviso("Comprobando el espacio libre…");
    const lugar = peso * 1.1 * copias;
    if (!(await fits(lugar, () => !stopped))) throw Object.assign(Error("espacio"), { name: "QuotaExceededError", lugar });
    if (stopped) throw Error("cancelado");
    aviso("Comprimiendo. " + v.est);
    try {
      out = await convert({ start, end }, pick.rate, true);
    } catch (e) {
      if (stopped || e.name !== "EncodingError") throw e;
      aviso("El decodificador se trabó, reintentando desde el principio…");
      current?.cancel()?.catch(() => {});
      drop(v);
      await new Promise(ok => setTimeout(ok, 3000));
      try {
        soft = (await VideoDecoder.isConfigSupported({ ...(await track.getDecoderConfig()), hardwareAcceleration: "prefer-software" })).supported;
      } catch {}
      try {
        out = await convert({ start, end }, pick.rate, true);
      } catch (x) {
        x.at = start + ((v.pct || 0) / 100) * secs;
        throw x;
      } finally {
        soft = false;
      }
    }
  }
  return {
    blob: out.blob,
    base,
    recortado: secs < dur - 0.5,
    codec: hevc ? "H.265" : "H.264",
    heavy: !edited && out.blob.size >= base,
    dims: g.edited ? " (" + g.W + "×" + g.H + ")" : "",
    size: height,
    orig: lado,
    pasado: s.max > 0 && out.blob.size > s.max * MB,
  };
}
