// Pantalla y cola de videos. Los cálculos están en calc.js, el guardado en store.js y el motor en video.js
import { mb, fmt, minuto, alturas, ALTURAS, isStd, geo, tramo, fraccion, partes, nombreSalida, porDefecto, compatible } from "./calc.js";
import { leer, guardar, iniciarTmp, copiarA } from "./store.js";
import * as motor from "./video.js";

const $ = id => document.getElementById(id);
const queue = [];
let listo = false; // el motor cargó
let hevc = false;
let folder = null, lock = null, installEvent;
let busy = false, checking = false, activo = null, unwait, hid = "";

const OPT = { liviano: "Más liviano", calidad: "Mejor calidad", compat: "Compatible (H.264)", compatmin: "Compatible automático (H.264)", ...motor.propias };
// Sin H.265 todo sale en H.264: las opciones compatibles no agregan nada
const calidades = () => Object.keys(OPT).filter(k => !compatible(k) || hevc || k in (motor.propias ?? {}));
const opciones = pares => pares.map(([k, t]) => `<option value="${k}">${t}</option>`).join("");

// ---------- Pantalla encendida ----------

async function awake() {
  if (!(busy || checking) || (lock && !lock.released)) return;
  try {
    const l = await navigator.wakeLock.request("screen");
    lock?.release();
    lock = l;
    if (!(busy || checking)) l.release();
    $("wl").textContent = "La pantalla queda encendida solo mientras revisa o comprime.";
  } catch {
    $("wl").textContent = "No pude mantener la pantalla encendida. Desactiva el ahorro de batería y toca la pantalla.";
  }
}
function soltar() {
  lock?.release();
  lock = null;
}
document.addEventListener("click", awake);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") awake();
  else if (busy) hid = " La pantalla se apagó o saliste de la app a las " + new Date().toLocaleTimeString() + ".";
});

// Pantalla negra mientras comprime, para gastar menos batería
let idle;
const dim = on => ($("dim").hidden = !on);
function rest() {
  clearTimeout(idle);
  if (busy) idle = setTimeout(dim, 30000, true);
}
["pointerdown", "keydown", "scroll"].forEach(n => addEventListener(n, rest, { passive: true }));
$("dim").onclick = () => {
  dim(false);
  rest();
};

// ---------- Avisos al terminar ----------

let ac;
function beep(ok) {
  if (!$("beep").checked || !ac) return;
  ac.resume();
  (ok ? [880, 1320] : [440, 300]).forEach((f, i) => {
    const o = ac.createOscillator(), g = ac.createGain(), t = ac.currentTime + i * 0.22;
    o.frequency.value = f;
    g.gain.value = 0.4;
    o.connect(g).connect(ac.destination);
    o.start(t);
    o.stop(t + 0.18);
  });
}
$("beep").checked = localStorage.getItem("beep") === "1";
$("beep").onchange = e => {
  localStorage.setItem("beep", e.target.checked ? "1" : "");
  ac ??= new AudioContext();
  beep(true);
};
async function notify(body) {
  if (!$("noti").checked || Notification.permission !== "granted") return;
  (await navigator.serviceWorker.ready).showNotification("Recorta y comprime", { body, icon: "icon-192.png" });
}
$("noti").checked = localStorage.getItem("noti") === "1";
$("noti").onchange = async e => {
  if (e.target.checked && (await Notification.requestPermission()) !== "granted") e.target.checked = false;
  localStorage.setItem("noti", e.target.checked ? "1" : "");
};

// ---------- Estado de la lista ----------

const pendiente = v => !v.done && !v.bad;
const frac = v => fraccion(+v.q(".a").value, +v.q(".b").value, v.dur);

// Peor caso: cada video pesa como el original más un 10 %; con carpeta, el más grande queda dos veces al copiarse
function total() {
  const p = queue.filter(pendiente).map(v => v.file.size * frac(v) * 1.1);
  const n = p.reduce((a, b) => a + b, 0) + (folder && p.length ? Math.max(...p) : 0);
  $("total").textContent = !p.length
    ? ""
    : "Lo que falta comprimir puede llegar a ocupar " + fmt(n) + ". Compáralo con el espacio libre de tu celular." +
      (folder ? "" : " Sin carpeta, cada video que guardes ocupa el doble hasta que lo quites de la lista.");
}
function refresh() {
  total();
  $("go").disabled = busy || !listo || !queue.some(pendiente);
  $("stop").hidden = !busy;
  $("all").hidden = busy || queue.filter(v => v.blob).length < 2;
  remember();
}
function reset(v) {
  if (!v.done || busy) return;
  v.done = false;
  v.blob = null;
  motor.drop(v);
  v.q(".save").hidden = true;
  v.q(".st").textContent = "Cambiaste los ajustes: vuelve a comprimir.";
  refresh();
}
function label() {
  total();
  $("dirn").textContent = folder ? "Los videos se guardan en la carpeta «" + folder.name + "»." : "Sin carpeta elegida: cada video se descarga solo al terminar.";
}

// Lo que se eligió para un video, en el formato que usan calc.js y video.js
const ajustes = v => ({
  a: +v.q(".a").value || 0,
  b: +v.q(".b").value || 0,
  res: +v.q(".res").value || 0,
  max: +v.q(".max").value || 0,
  opt: v.q(".opt").value,
  mute: v.q(".mute").checked,
  rot: v.rot,
  mirror: v.q(".mir").checked,
  frame: +v.q(".frame").value,
  pos: +v.q(".pos").value,
  pad: v.q(".pad").checked,
  cover: v.cover,
  clean: $("clean").checked,
});

// ---------- Ajustes para todos ----------

const glob = { res: 0, opt: "liviano", max: "", mute: localStorage.getItem("mute") === "1" };
try {
  Object.assign(glob, JSON.parse(localStorage.getItem("glob")));
} catch {}

function setRes(v, x) {
  v.want = x;
  const sel = v.q(".res");
  // La primera opción es el tamaño original
  sel.value = x;
  if (sel.selectedIndex < 0) sel.selectedIndex = 0;
}
function setOpt(v, k) {
  v.q(".opt").value = k;
  if (!v.q(".opt").value) v.q(".opt").value = "liviano";
}
const setMax = (v, x) => (v.q(".max").value = x ? Math.min(x, (v.file.size / 1048576).toFixed(1)) : "");
const APLICAR = {
  res: v => setRes(v, glob.res),
  opt: v => setOpt(v, glob.opt),
  max: v => setMax(v, +glob.max),
  mute: v => (v.q(".mute").checked = glob.mute),
};
function mostrarGlob() {
  $("gres").innerHTML = opciones([[0, "Original"], ...ALTURAS.map(x => [x, x + "p"])]);
  $("gopt").innerHTML = opciones(calidades().map(k => [k, OPT[k]]));
  if (!calidades().includes(glob.opt)) glob.opt = "liviano";
  $("gres").value = glob.res;
  $("gopt").value = glob.opt;
  $("gmax").value = glob.max;
  $("gmute").checked = glob.mute;
  resumirGlob();
}
const resumirGlob = () =>
  ($("gsum").textContent =
    ": " + [glob.res ? glob.res + "p" : "tamaño original", OPT[glob.opt].toLowerCase().replace("h.264", "H.264"), glob.max && "hasta " + glob.max + " MB", glob.mute && "sin sonido"].filter(Boolean).join(", "));
function cambiarGlob(k, x) {
  glob[k] = x;
  localStorage.setItem("glob", JSON.stringify(glob));
  resumirGlob();
  queue.filter(v => pendiente(v) && v !== activo).forEach(APLICAR[k]);
  remember();
}
$("gres").onchange = e => cambiarGlob("res", +e.target.value);
$("gopt").onchange = e => cambiarGlob("opt", e.target.value);
$("gmax").onchange = e => cambiarGlob("max", +e.target.value > 0 ? e.target.value : (e.target.value = ""));
$("gmute").onchange = e => cambiarGlob("mute", e.target.checked);

// ---------- Cola guardada: si Android cierra la app, se puede recuperar ----------

let duena = false; // una sola pestaña maneja la cola guardada
let sobrantes = []; // lo que quedó de la vez anterior y todavía no se recuperó ni descartó
let anotar;
const CAMPOS = [".a", ".b", ".max", ".name", ".opt", ".frame", ".pos"], MARCAS = [".mir", ".pad", ".mute"];

// Se guarda la referencia al archivo, no el video
const resumen = v => ({
  nombre: v.file.name,
  handle: v.file.handle || null,
  campos: CAMPOS.map(k => v.q(k).value),
  marcas: MARCAS.map(k => v.q(k).checked),
  want: v.want,
  rot: v.rot,
  portada: v.portada || null,
  foto: !!v.foto,
  skip: !!(v.skip || v.sano),
});
function restaurar(v, d) {
  CAMPOS.forEach((k, i) => (v.q(k).value = d.campos[i]));
  MARCAS.forEach((k, i) => (v.q(k).checked = d.marcas[i]));
  setOpt(v, v.q(".opt").value);
  setRes(v, d.want);
  v.rot = d.rot;
  v.skip = d.skip;
  if (d.portada) ponerPortada(v, d.portada, d.foto);
}
function remember() {
  clearTimeout(anotar);
  if (duena) anotar = setTimeout(() => guardar("queue", [...sobrantes, ...queue.filter(pendiente).map(resumen)]).catch(() => {}), 200);
}
function ofrecer(extra = "") {
  const con = sobrantes.filter(d => d.handle).length, sin = sobrantes.filter(d => !d.handle).map(d => "• " + d.nombre);
  $("resume").hidden = !sobrantes.length && !extra;
  $("resumey").hidden = !con;
  $("resumen").textContent = con ? "Descartar" : "Entendido";
  $("resumet").textContent = [
    con && (con === 1 ? "Quedó 1 video sin comprimir de la última vez." : "Quedaron " + con + " videos sin comprimir de la última vez.") + " Se recuperan con sus ajustes; el que estaba a medias empieza de nuevo.",
    sin.length && "Estos también quedaron sin comprimir, pero hay que volver a elegirlos:\n" + sin.join("\n"),
    extra,
  ]
    .filter(Boolean)
    .join("\n");
}
$("resumey").onclick = async () => {
  $("resumey").disabled = $("resumen").disabled = true;
  const quedan = [], perdidos = [];
  for (const d of sobrantes) {
    if (!d.handle) {
      quedan.push(d);
      continue;
    }
    try {
      const modo = { mode: "read" };
      if ((await d.handle.queryPermission(modo)) !== "granted" && (await d.handle.requestPermission(modo)) !== "granted") throw Error("sin permiso");
      const f = await d.handle.getFile();
      f.handle = d.handle;
      add(f, d);
    } catch (e) {
      (e.name === "NotFoundError" ? perdidos : quedan).push(d);
    }
  }
  sobrantes = quedan;
  $("resumey").disabled = $("resumen").disabled = false;
  ofrecer(
    [
      quedan.some(d => d.handle) && "Falta el permiso para leer algunos: toca «Recuperar lista» otra vez.",
      perdidos.length && "No encontré estos archivos, puede que se hayan movido o borrado:\n" + perdidos.map(d => "• " + d.nombre).join("\n"),
    ]
      .filter(Boolean)
      .join("\n"),
  );
  remember();
};
$("resumen").onclick = () => {
  sobrantes = [];
  ofrecer();
  remember();
};

// ---------- Preparar un video recién agregado ----------

const NOREAD = "El celular no dejó leer el archivo. Quítalo de la lista y vuelve a elegirlo; si se repite, elígelo desde la app Archivos en vez de la Galería.";

async function check(v) {
  const st = v.q(".st");
  checking = true;
  awake();
  st.textContent = "Revisando que el video no esté dañado. Mientras tanto puedes elegir las opciones.";
  const r = await motor.revisar(v.src, () => queue.includes(v)).catch(() => "duda");
  checking = false;
  if (!busy) soltar();
  v.sano = r === "ok";
  v.bad = typeof r === "object";
  st.textContent = r === "ok" ? "" : r === "duda" ? "No pude terminar de revisarlo." : "⚠️ Video dañado" + (r.t ? " cerca del minuto " + minuto(r.t) : "") + r.why + ". No se va a comprimir. Quítalo y vuelve a agregarlo cuando esté arreglado.";
  if (v.bad) v.el.style.borderColor = "#e05a5a";
}
function sizes(v, w, h) {
  const p = Math.min(w, h);
  v.q(".res").innerHTML = opciones(alturas(p).map((x, i) => [x, x + "p" + (i ? "" : " (igual al original)")]));
  setRes(v, v.want);
  v.q(".padl").hidden = isStd(w, h);
  Object.assign(v, { w, h });
  v.q(".or").textContent = "Original: " + p + "p (" + w + "×" + h + ", " + v.codec + ")";
}
// Lo rápido: los datos y la vista previa, para poder elegir las opciones enseguida
async function prepare(v) {
  if (!queue.includes(v)) return;
  v.src = v.file;
  v.failed = null;
  try {
    const d = await motor.datos(v.src);
    Object.assign(v, { codec: d.codec, fps: d.fps, dur: d.dur });
    sizes(v, d.w, d.h);
    if (!v.skip && !v.revisado) v.q(".st").textContent = "En espera para revisarlo. Ya puedes elegir las opciones.";
  } catch (e) {
    v.failed = e;
    if (motor.unread(e)) v.q(".st").textContent = NOREAD + " Detalle: " + e.name + ": " + e.message;
  }
  if (v.url) URL.revokeObjectURL(v.url);
  v.url = URL.createObjectURL(v.src.slice(0, v.src.size, v.file.type));
  if (!busy) v.q("video").src = v.url;
  refresh();
}
// Lo lento: la revisión, que sigue de fondo mientras se eligen las opciones
async function review(v) {
  if (queue.includes(v) && !v.skip && !(v.failed && motor.unread(v.failed))) await check(v);
  v.revisado = true;
  refresh();
}
// Los datos van por una cola y las revisiones por otra: agregar varios videos no hace esperar las opciones del último.
// chain termina cuando está todo listo
let lectura = Promise.resolve();
let chain = Promise.resolve();

// ---------- Tarjeta de cada video ----------

function preview(v) {
  const vid = v.q("video"), cv = v.q("canvas"), w = vid.videoWidth, h = vid.videoHeight;
  if (!w) return;
  const g = geo(ajustes(v), w, h, Math.min(w, h)), c = cv.getContext("2d");
  v.q(".padl").hidden = isStd(g.dw, g.dh);
  v.q(".posl").hidden = !+v.q(".frame").value;
  cv.hidden = !g.edited;
  cv.width = g.W;
  cv.height = g.H;
  motor.paint(c, g, (x, y, dw, dh) => c.drawImage(vid, x, y, dw, dh));
}
// En los títulos de las secciones, lo que ya está cambiado
function titulos(v) {
  const s = ajustes(v), t = tramo(s.a, s.b, v.dur || 0);
  v.q(".rsum").textContent = v.dur && t.secs > 0 && t.secs < v.dur - 0.5 ? ": " + minuto(t.start) + " a " + minuto(t.end) : "";
  const c = [s.rot && "girado", s.mirror && "espejo", s.frame && "encuadre", s.pad && "bandas", s.cover && "portada"].filter(Boolean);
  v.q(".msum").textContent = c.length ? ": " + c.join(", ") : "";
}
function photo(v) {
  const vid = v.q("video"), w = vid.videoWidth, h = vid.videoHeight;
  if (!w) return;
  const g = geo(ajustes(v), w, h, Math.min(w, h)), cv = document.createElement("canvas"), c = cv.getContext("2d");
  cv.width = g.W;
  cv.height = g.H;
  motor.paint(c, g, (x, y, dw, dh) => c.drawImage(vid, x, y, dw, dh));
  cv.toBlob(b => descargar(b, outName(v) + "-foto.jpg"), "image/jpeg", 0.92);
}
// La portada se guarda como imagen, para poder recuperarla con la cola.
// foto: es una imagen elegida aparte, no un momento del video
async function ponerPortada(v, blob, foto = false) {
  v.portada = blob;
  v.foto = foto;
  v.cover = blob && (await createImageBitmap(blob).catch(() => null));
  const tapa = v.q(".tapa");
  URL.revokeObjectURL(tapa.src);
  tapa.hidden = !v.cover;
  if (v.cover) tapa.src = URL.createObjectURL(blob);
  v.q(".portada").textContent = v.cover ? "Quitar portada" : "Usar este momento como portada";
  titulos(v);
  remember();
}
// Achica la foto elegida: las de la cámara son mucho más grandes que cualquier video
async function leerFoto(file) {
  const b = await createImageBitmap(file), k = Math.min(1, 2560 / Math.max(b.width, b.height));
  const cv = new OffscreenCanvas(Math.round(b.width * k), Math.round(b.height * k));
  cv.getContext("2d").drawImage(b, 0, 0, cv.width, cv.height);
  return cv.convertToBlob({ type: "image/jpeg", quality: 0.95 });
}
// El motor pone la portada antes de girar y encuadrar. Un momento del video tiene que girar con él,
// pero una foto va derecha y entera: se dibuja con los cambios al revés, para que queden compensados
function portadaFinal(v) {
  if (!v.foto || !v.cover || !v.w) return v.cover;
  const { w, h, cover } = v, g = geo(ajustes(v), w, h, Math.min(w, h));
  const m = new DOMMatrix().translate(g.W / 2 - g.ox * g.k, g.H / 2 - g.oy * g.k).scale(g.mirror ? -1 : 1, 1).rotate(g.rot).scale(g.k).translate(-w / 2, -h / 2);
  const cv = new OffscreenCanvas(w, h), c = cv.getContext("2d");
  c.fillRect(0, 0, w, h);
  c.setTransform(m.inverse());
  const k = Math.min(g.dw / cover.width, g.dh / cover.height), a = cover.width * k, b = cover.height * k;
  c.drawImage(cover, (g.W - a) / 2, (g.H - b) / 2, a, b);
  return cv;
}
async function cuadro(vid) {
  if (!vid.videoWidth) return null;
  const cv = new OffscreenCanvas(vid.videoWidth, vid.videoHeight);
  cv.getContext("2d").drawImage(vid, 0, 0);
  return cv.convertToBlob({ type: "image/jpeg", quality: 0.95 }).catch(() => null);
}

const TARJETA = `<strong></strong><video controls playsinline preload="metadata"></video>
  <div class="row"><label class="nm">Cambiar nombre <input type="text" class="name"></label><span>.mp4</span></div>
  <div class="row"><label>Tamaño de salida <select class="res"><option value="0">Original</option></select></label><span class="or"></span></div>
  <div class="row"><label>Calidad <select class="opt"></select></label><button class="cmp">Comparar calidades</button></div>
  <div class="cmpbox" hidden><video class="cv" playsinline muted loop controls></video><div class="row opts"></div><p class="eleg"></p><div class="row"><button class="este main">Usar en este video</button><button class="todos">Usar en todos</button></div></div>
  <div class="row"><label>Peso máximo (MB) <input type="number" class="max" min="1" step="any" placeholder="sin límite"></label><span class="om"></span></div>
  <div class="row"><label><input type="checkbox" class="mute"> Sin sonido</label></div>
  <details><summary>Recortar<span class="isum rsum"></span></summary>
  <div class="row"><button data-s="-1">−1 s</button><button data-f="-1">◀ Cuadro</button><button data-f="1">Cuadro ▶</button><button data-s="1">+1 s</button></div>
  <p class="t">Posición: 0.000 s</p>
  <div class="row"><button class="sa">Marcar inicio aquí</button><label>Inicio (s) <input type="number" class="a" min="0" step="any" value="0"></label></div>
  <div class="row"><button class="sb">Marcar fin aquí</button><label>Fin (s) <input type="number" class="b" min="0" step="any"></label></div>
  <div class="row"><button class="pv">Ver recorte</button></div></details>
  <details><summary>Imagen<span class="isum msum"></span></summary>
  <canvas hidden></canvas>
  <div class="row"><button class="girar">Girar ↻</button><label><input type="checkbox" class="mir"> Espejo</label></div>
  <div class="row"><label>Encuadre <select class="frame"><option value="0">Original</option><option value="0.5625">Vertical 9:16</option><option value="1">Cuadrado 1:1</option><option value="1.77778">Horizontal 16:9</option></select></label><label class="posl" hidden>Mover <input type="range" class="pos" min="0" max="100" value="50"></label></div>
  <div class="row"><label class="padl" hidden><input type="checkbox" class="pad"> Rellenar con bandas negras a tamaño estándar</label></div>
  <p>Para la portada o la foto, pausa el video en el momento que quieras.</p>
  <div class="row"><button class="portada">Usar este momento como portada</button><label class="subir">Elegir una foto como portada<input type="file" accept="image/*"></label><button class="foto">Guardar foto</button></div>
  <img class="tapa" alt="Portada elegida" hidden></details>
  <details><summary>Dividir en partes</summary>
  <div class="row"><label>Partes de <input type="number" class="plen" min="1" value="60"></label><select class="pby" aria-label="Unidad"><option value="s">segundos</option><option value="mb">MB</option></select><button class="dividir">Dividir</button></div></details>
  <div class="row"><button class="del">Quitar</button></div>
  <progress max="1" value="0" hidden></progress><p class="st"></p>
  <button class="callado" hidden>Comprimir sin sonido</button>
  <button class="save main" hidden>Guardar video</button>`;

// d: ajustes de una cola recuperada o de una parte de otro video
function add(file, d) {
  const el = document.createElement("article");
  el.innerHTML = TARJETA;
  const q = s => el.querySelector(s), v = { file, el, q, fps: 30, rot: 0, want: 0 }, vid = q("video");
  q("strong").textContent = file.name;
  q(".name").value = porDefecto(file.name);
  q(".om").textContent = "Original: " + mb(file.size);
  q(".opt").innerHTML = opciones(calidades().map(k => [k, OPT[k]]));
  if (d) restaurar(v, d);
  else for (const k in APLICAR) APLICAR[k](v);

  const frame = () => Math.floor(vid.currentTime * v.fps + 0.01);
  const seek = t => {
    vid.pause();
    vid.currentTime = Math.min(Math.max(t, 0), vid.duration || 0);
  };
  const cambio = () => {
    reset(v);
    titulos(v);
    total();
    remember();
  };
  const edit = () => {
    if (vid.readyState < 2) vid.currentTime = vid.currentTime || 0.1;
    preview(v);
    cambio();
  };

  vid.onloadedmetadata = () => {
    if (isFinite(vid.duration) && !q(".b").value) q(".b").value = vid.duration.toFixed(3);
    titulos(v);
  };
  vid.addEventListener("timeupdate", () => (q(".t").textContent = "Posición: " + vid.currentTime.toFixed(3) + " s"));
  for (const n of ["seeked", "loadeddata", "timeupdate"]) vid.addEventListener(n, () => preview(v));

  el.querySelectorAll("[data-f]").forEach(b => (b.onclick = () => seek((frame() + Number(b.dataset.f) + 0.5) / v.fps)));
  el.querySelectorAll("[data-s]").forEach(b => (b.onclick = () => seek(vid.currentTime + Number(b.dataset.s))));
  q(".sa").onclick = () => {
    q(".a").value = (frame() / v.fps).toFixed(3);
    cambio();
  };
  q(".sb").onclick = () => {
    q(".b").value = Math.min((frame() + 1) / v.fps, vid.duration).toFixed(3);
    cambio();
  };
  q(".pv").onclick = () => {
    const end = +q(".b").value || vid.duration;
    vid.currentTime = +q(".a").value || 0;
    vid.ontimeupdate = () => {
      if (vid.currentTime < end) return;
      vid.pause();
      vid.ontimeupdate = null;
    };
    vid.play();
  };

  q(".a").oninput = q(".b").oninput = q(".max").oninput = q(".opt").onchange = q(".mute").onchange = cambio;
  q(".name").oninput = remember;
  q(".res").onchange = e => {
    v.want = e.target.selectedIndex ? +e.target.value : 0;
    cambio();
  };
  q(".max").onchange = e => {
    setMax(v, +e.target.value);
    remember();
  };
  q(".cmp").onclick = () => compare(v);
  // Elegir cierra la comparación y dice qué quedó
  const elegida = texto => {
    const pl = q(".cv");
    pl.pause();
    q(".cmpbox").hidden = true;
    q(".st").textContent = "Calidad elegida " + texto + ": " + OPT[q(".opt").value] + "." + (v.done ? "" : " Falta tocar «Comprimir cola».");
    q(".cmp").scrollIntoView({ block: "center" });
  };
  q(".este").onclick = () => elegida("para este video");
  q(".todos").onclick = () => {
    $("gopt").value = q(".opt").value;
    cambiarGlob("opt", q(".opt").value);
    elegida("para todos los videos");
  };

  q(".girar").onclick = () => {
    v.rot = (v.rot + 90) % 360;
    edit();
  };
  q(".mir").onchange = q(".frame").onchange = q(".pos").oninput = q(".pad").onchange = edit;
  q(".portada").onclick = async () => {
    await ponerPortada(v, v.cover ? null : await cuadro(vid));
    reset(v);
  };
  q(".subir input").onclick = e => (e.target.value = "");
  q(".subir input").onchange = async e => {
    const f = e.target.files[0];
    if (!f) return;
    try {
      await ponerPortada(v, await leerFoto(f), true);
      reset(v);
    } catch {
      q(".st").textContent = "No pude abrir esa foto. Prueba con otra, en JPG o PNG.";
    }
  };
  q(".foto").onclick = () => photo(v);
  q(".dividir").onclick = () => split(v);

  q(".del").onclick = () => {
    URL.revokeObjectURL(v.url);
    (v.clips || []).forEach(u => URL.revokeObjectURL(u));
    motor.drop(v);
    queue.splice(queue.indexOf(v), 1);
    el.remove();
    refresh();
  };
  q(".save").onclick = () => save(v);
  q(".callado").onclick = () => sinSonido(v);

  queue.push(v);
  $("list").append(el);
  const listoYa = (v.ready = lectura = lectura.then(() => prepare(v)).catch(() => {}));
  chain = chain.then(() => listoYa).then(() => review(v)).catch(() => {});
  refresh();
  return v;
}

// Cada parte entra en la cola como un video más, con su propio tramo
function split(v) {
  if (busy) return;
  // Las partes no se vuelven a revisar, así que hay que saber si el video entero está sano
  if (!v.revisado) {
    v.q(".st").textContent = "Todavía se está revisando el video. Divídelo cuando termine.";
    return;
  }
  const s = ajustes(v), dur = v.dur || v.q("video").duration, n = +v.q(".plen").value, porMB = v.q(".pby").value === "mb";
  const r = partes({ a: s.a, b: s.b || dur, dur, bytes: v.file.size, n, porMB });
  if (!r.tramos.length) {
    if (r.count) v.q(".st").textContent = "Con ese valor salen " + r.count + " partes: elige otro.";
    return;
  }
  r.tramos.forEach(([a, b], i) => {
    const x = add(v.file, { ...resumen(v), skip: true });
    x.dur = v.dur;
    x.q(".a").value = a.toFixed(2);
    x.q(".b").value = b.toFixed(2);
    x.q(".name").value = outName(v) + "-parte" + (i + 1);
    x.q(".max").value = porMB ? n : "";
    titulos(x);
  });
  v.q(".del").click();
}

// ---------- Guardar ----------

const outName = v => nombreSalida(v.q(".name").value, v.file.name);
function descargar(blob, name) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}
const save = v => descargar(v.blob, outName(v) + ".mp4");

// ---------- Comparar calidades ----------

// 5 segundos del medio: el original y cada opción ya comprimida
async function compare(v) {
  if (busy) return;
  busy = true;
  motor.empezar();
  refresh();
  awake();
  const st = v.q(".st"), box = v.q(".cmpbox"), pl = v.q(".cv"), clips = {};
  v.q(".del").disabled = true;
  try {
    await chain;
    queue.forEach(x => x.q("video").pause());
    box.hidden = true;
    pl.removeAttribute("src");
    pl.load();
    (v.clips || []).forEach(u => URL.revokeObjectURL(u));
    v.clips = [];
    let mid, len, base;
    for (const k of calidades()) {
      st.textContent = "Preparando muestra: " + OPT[k] + "…";
      const x = await motor.compress(v, { ...ajustes(v), opt: k }, { muestra: true });
      ({ mid, len, base } = x);
      v.clips.push(URL.createObjectURL(x.blob));
      clips[k] = { url: v.clips.at(-1), off: 0, label: OPT[k] + " · ~" + mb(x.size) };
    }
    clips.original = { url: v.url, off: mid, label: "Original · " + mb(base) };
    let cur;
    const show = k => {
      const t = cur ? pl.currentTime - clips[cur].off : 0, play = !cur || !pl.paused;
      cur = k;
      pl.onloadedmetadata = () => {
        pl.currentTime = clips[k].off + Math.min(Math.max(t, 0), len - 0.1);
        if (play) pl.play().catch(() => {});
      };
      pl.src = clips[k].url;
      if (k !== "original" && k !== v.q(".opt").value) {
        setOpt(v, k);
        reset(v);
        remember();
      }
      box.querySelectorAll("[data-k]").forEach(b => b.classList.toggle("on", b.dataset.k === k));
      box.querySelector(".eleg").textContent = (k === "original" ? "Estás viendo el original. " : "") + "Calidad marcada: " + OPT[v.q(".opt").value] + ".";
    };
    pl.ontimeupdate = () => {
      if (pl.currentTime >= clips[cur].off + len) pl.currentTime = clips[cur].off;
    };
    box.querySelector(".opts").innerHTML = Object.keys(clips).map(k => `<button data-k="${k}">${clips[k].label}</button>`).join("");
    box.querySelectorAll("[data-k]").forEach(b => (b.onclick = () => show(b.dataset.k)));
    box.hidden = false;
    show(v.q(".opt").value);
    st.textContent = "Toca cada opción para verla. Cuando te guste una, toca «Usar en este video» o «Usar en todos».";
  } catch (e) {
    st.textContent = motor.cancelado() ? "Cancelado." : "No se pudo comparar. " + e.message;
    v.q(".callado").hidden = !e.sonido;
  }
  v.q(".del").disabled = false;
  busy = false;
  refresh();
  soltar();
}

// ---------- Comprimir la cola ----------

let t0 = 0, shown = 0, batch = [], turnos = [];
const clock = s => new Date(Date.now() + s * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
const anotarJob = v => localStorage.setItem("job", v.file.name + ", " + v.info + ", al " + v.pct + " %");

function progress(v, p) {
  const now = Date.now(), secs = (now - t0) / 1000, i = batch.indexOf(v);
  if (now - shown < 500 && p < 1) return;
  shown = now;
  v.q("progress").value = p;
  v.pct = Math.round(p * 100);
  anotarJob(v);
  let one = "Comprimiendo " + v.pct + " %. " + v.est, all = "Video " + (i + 1) + " de " + batch.length + ". ";
  if (p > 0.01 && secs > 5) {
    const left = (secs * (1 - p)) / p;
    const after = batch.slice(i + 1).filter(x => queue.includes(x)).reduce((t, x) => t + x.len, 0);
    one += "Termina cerca de las " + clock(left) + ".";
    all += "Toda la cola termina cerca de las " + clock(left + (after * secs) / (p * v.len)) + ".";
  } else one += "Calculando la hora de fin…";
  v.q(".st").textContent = one;
  $("msg").textContent = all;
  $("dimp").textContent = one + "\n" + all;
}

// Explica un error en palabras simples
function motivo(e, v, lleno) {
  if (e.claro) return e.message;
  if (e.message === "original") return "No pude abrir el video original: puede que se haya movido, renombrado o borrado. Quítalo de la lista y vuelve a elegirlo.";
  if (e.message === "espacio")
    return "⚠️ No hay espacio suficiente para este video: hacen falta unos " + fmt(e.lugar) + " libres. Libera espacio, o guarda los videos listos y quítalos de la lista, y toca «Comprimir cola» para seguir.";
  if (lleno) return "No se pudo escribir el video comprimido y se frenó la cola. Guarda los videos listos, cierra la app, ábrela y recupera la lista.";
  if (motor.unread(e)) return NOREAD;
  if (e.at != null && e.name === "EncodingError") return "El decodificador del celular se trabó dos veces, cerca del minuto " + minuto(e.at) + ". El video está dañado en esa parte y no se vuelve a procesar.";
  if (motor.reclaimed(e)) return "El celular detuvo el compresor por inactividad o segundo plano.";
  if (e.name === "QuotaExceededError") return "Falta espacio libre.";
  return "No se pudo comprimir.";
}

// El sonido no se pudo convertir y la persona eligió comprimir igual
function sinSonido(v) {
  v.q(".mute").checked = true;
  v.q(".callado").hidden = true;
  remember();
  // Si la cola está en marcha, va al final
  if (!busy) return $("go").click();
  if (turnos.includes(v)) {
    turnos.push(v);
    batch = [...batch.filter(x => x !== v), v];
    v.q(".st").textContent = "Se comprime sin sonido al final de la cola.";
  } else v.q(".st").textContent = "Marcado sin sonido. Falta tocar «Comprimir cola».";
}

async function terminar(v, r) {
  let note = "Original" + (r.recortado ? " (tramo elegido)" : "") + ": " + r.orig + "p, " + mb(r.base) + " → Salida: " + r.size + "p" + r.dims + " " + r.codec + ", " + mb(r.blob.size);
  if (r.blob.size < r.base) note += " (" + Math.round((1 - r.blob.size / r.base) * 100) + " % menos)";
  if (r.pasado) note += ". Aviso: quedó por encima del peso máximo. Elige un tamaño de salida más chico y vuelve a comprimir";
  if (r.heavy) note += ". No se redujo: conviene quedarte con el original";
  else {
    let ok = false;
    if (folder)
      try {
        v.q(".st").textContent = "Guardando en la carpeta…";
        note += ". Guardado como " + (await copiarA(folder, outName(v), v.blob));
        motor.drop(v);
        v.blob = null;
        ok = true;
      } catch {}
    // Sin carpeta o si falla, se descarga solo para que no quede sin guardar
    if (!ok) {
      save(v);
      note += ". Se descargó solo: mira en Descargas";
    }
  }
  v.q(".st").textContent = note;
  v.q(".save").hidden = !v.blob;
}

$("go").onclick = async () => {
  ac ??= new AudioContext();
  ac.resume();
  hid = "";
  let lleno = false, ahorro = 0, listos = 0;
  const fail = new Map();
  // Sin carpeta, se pide antes de empezar y queda recordada
  if (!folder && window.showDirectoryPicker) await $("dir").onclick();
  if (folder && (await folder.requestPermission({ mode: "readwrite" }).catch(() => "")) !== "granted") {
    folder = null;
    label();
  }
  busy = true;
  motor.empezar();
  refresh();
  awake();
  $("msg").textContent = "Terminando de revisar los videos…";
  await Promise.race([chain, new Promise(ok => (unwait = ok))]);
  $("msg").textContent = "";
  awake();
  rest();
  $("dimp").textContent = "Comprimiendo…";
  batch = queue.filter(pendiente);
  batch.forEach(v => (v.len = Math.max((v.dur || 0) * frac(v), 0.1)));
  // Se sueltan los reproductores: Android tiene pocos decodificadores
  queue.forEach(v => {
    const x = v.q("video");
    x.pause();
    x.removeAttribute("src");
    x.load();
  });
  turnos = [...queue];
  for (const v of turnos) {
    if (motor.cancelado()) break;
    if (!pendiente(v) || !queue.includes(v)) continue;
    const st = v.q(".st");
    activo = v;
    v.q("progress").hidden = false;
    v.q(".del").disabled = true;
    v.q(".callado").hidden = true;
    st.textContent = "Comprimiendo…";
    try {
      await v.ready;
      if (v.failed) await prepare(v);
      const r = await motor.compress(v, { ...ajustes(v), cover: portadaFinal(v) }, {
        copias: folder ? 2 : 1,
        aviso: t => (st.textContent = $("dimp").textContent = t),
        empieza: () => {
          t0 = Date.now();
          shown = 0;
          anotarJob(v);
        },
        progreso: p => progress(v, p),
      });
      v.blob = r.blob;
      await terminar(v, r);
      v.done = true;
      fail.delete(v);
      listos++;
      if (!r.heavy) ahorro += r.base - r.blob.size;
    } catch (x) {
      const e = v.cause || x, u = await navigator.storage.estimate();
      if (e.at != null && e.name === "EncodingError") v.bad = true;
      motor.drop(v);
      v.blob = null;
      lleno = !motor.reclaimed(e) && e.message !== "espacio" && (!!v.cause || /errored writable/i.test(e.message) || e.name === "QuotaExceededError");
      const why = motivo(e, v, lleno);
      if (motor.cancelado()) st.textContent = "Cancelado.";
      else {
        fail.set(v, "• " + v.file.name + ": " + why.split(". ")[0].replace(/\.$/, ""));
        v.q(".callado").hidden = !e.sonido;
        st.textContent =
          e.claro || e.message === "espacio" || e.message === "original"
            ? why
            : why + " Detalle: " + e.name + ": " + e.message + ". Paso: " + v.step + ". Al " + (v.pct || 0) + " %. Video: " + (v.info || mb(v.file.size)) +
              ". Almacenamiento de la app: " + mb(u.usage) + " de " + mb(u.quota) + hid;
      }
    }
    activo = null;
    localStorage.removeItem("job");
    v.q("progress").hidden = true;
    v.q(".del").disabled = false;
    total();
    remember();
    if (lleno) break;
  }
  busy = false;
  turnos = [];
  refresh();
  queue.forEach(v => {
    if (v.url) v.q("video").src = v.url;
  });
  clearTimeout(idle);
  dim(false);
  soltar();
  if (!motor.cancelado()) beep(!fail.size);
  const fin = lleno ? "Se frenó la cola: no se pudo escribir el archivo." : motor.cancelado() ? "Cola cancelada." : "Cola terminada a las " + clock(0) + ".";
  $("dimp").textContent = fin;
  const rotos = queue.filter(v => v.bad).length;
  $("msg").textContent =
    fin + "\n" + listos + " listos, ahorraste " + fmt(Math.max(ahorro, 0)) +
    (rotos ? "\n" + rotos + " dañados sin comprimir" : "") +
    (fail.size ? "\n" + fail.size + " fallaron:\n" + [...fail.values()].join("\n") : "");
  if (!motor.cancelado()) notify($("msg").textContent);
};
$("stop").onclick = () => {
  motor.cancelar();
  unwait?.();
};
$("all").onclick = () => queue.filter(v => v.blob).forEach(save);
$("clean").checked = localStorage.getItem("clean") === "1";
$("clean").onchange = e => {
  localStorage.setItem("clean", e.target.checked ? "1" : "");
  queue.forEach(reset);
};

// ---------- Elegir carpeta y videos ----------

$("dir").onclick = async () => {
  try {
    const base = await showDirectoryPicker({ mode: "readwrite", startIn: "videos" });
    folder = await base.getDirectoryHandle("Recorta y comprime", { create: true });
    label();
    await guardar("dir", folder);
  } catch (e) {
    if (e.name !== "AbortError") $("msg").textContent = "No se pudo usar esa carpeta. Prueba con otra, por ejemplo Películas.";
  }
};
// Abre Archivos: el selector de fotos entrega videos que a veces no se pueden leer
let plain = !window.showOpenFilePicker;
$("files").onclick = async e => {
  // Se vacía antes de elegir y no después: Android puede soltar el permiso de lectura
  e.target.value = "";
  if (plain) return;
  e.preventDefault();
  try {
    const types = [{ description: "Videos", accept: { "video/*": [".mp4", ".m4v", ".mov", ".mkv", ".webm", ".3gp"] } }];
    for (const h of await showOpenFilePicker({ multiple: true, startIn: "videos", types })) {
      const f = await h.getFile();
      f.handle = h;
      add(f);
    }
  } catch (x) {
    if (x.name === "AbortError") return;
    plain = true;
    $("msg").textContent = "No se pudo abrir Archivos. Toca «Elegir videos» otra vez.";
  }
};
$("files").onchange = e => {
  for (const f of e.target.files) add(f);
};
addEventListener("dragover", e => e.preventDefault());
addEventListener("drop", e => {
  e.preventDefault();
  if (!listo) return;
  for (const f of e.dataTransfer.files) if (f.type.startsWith("video/")) add(f);
});
addEventListener("beforeinstallprompt", e => {
  e.preventDefault();
  installEvent = e;
  $("inst").hidden = false;
});
$("inst").onclick = () => {
  installEvent.prompt();
  $("inst").hidden = true;
};

// ---------- Arranque ----------

navigator.serviceWorker?.register("sw.js").catch(() => {});
await iniciarTmp();
if (window.showDirectoryPicker) {
  $("dir").hidden = false;
  folder = (await leer("dir").catch(() => null)) || null;
}
label();
try {
  await motor.cargarMotor();
  hevc = await motor.hayHevc();
  listo = true;
  $("files").disabled = false;
  $("msg").textContent = "VideoEncoder" in window ? "Elige uno o varios videos." : "Este navegador no puede comprimir video. Prueba con Chrome actualizado.";
} catch {
  $("msg").textContent = "No se pudo cargar el motor de video. Conéctate a internet y recarga.";
}
mostrarGlob();
refresh();
const job = localStorage.getItem("job");
if (job) {
  $("msg").textContent = "La última compresión se interrumpió: " + job + ".";
  localStorage.removeItem("job");
}
if (listo)
  navigator.locks.request("rc-cola", async () => {
    sobrantes = (await leer("queue").catch(() => null)) || [];
    duena = true;
    ofrecer();
    remember();
    // Se retiene hasta cerrar la página
    await new Promise(() => {});
  });
