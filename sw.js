// Guarda la app para usarla sin internet. Con conexión siempre se usa la última versión publicada.
const C = "rc-v2";
const MOTOR = "lib/mediabunny-1.25.0.min.js";
const APP = ["./", "index.html", "app.js", "calc.js", "calidad.js", "store.js", "video.js", MOTOR, "manifest.webmanifest", "icon-192.png", "icon-512.png"];

self.addEventListener("install", e =>
  e.waitUntil(
    caches
      .open(C)
      .then(c => c.addAll(APP.map(u => new Request(u, { cache: "reload" }))))
      .then(() => skipWaiting()),
  ),
);
self.addEventListener("activate", e =>
  e.waitUntil(
    caches
      .keys()
      .then(ks => Promise.all(ks.filter(k => k.startsWith("rc-") && k !== C).map(k => caches.delete(k))))
      .then(() => clients.claim()),
  ),
);

async function red(req) {
  // no-cache: revisa con el servidor, para no mezclar archivos de dos versiones
  const r = await fetch(req, { cache: "no-cache" });
  if (r.ok) (await caches.open(C)).put(req, r.clone());
  return r;
}

self.addEventListener("fetch", e => {
  const u = new URL(e.request.url);
  if (e.request.method !== "GET" || u.origin !== location.origin) return;
  e.respondWith(
    (async () => {
      const guardado = await caches.match(e.request);
      // El motor lleva la versión en el nombre: nunca cambia
      if (guardado && u.pathname.endsWith(MOTOR)) return guardado;
      if (!guardado) return red(e.request);
      // Con mala señal no se espera más de 4 segundos
      const nuevo = red(e.request).catch(() => guardado);
      return Promise.race([nuevo, new Promise(ok => setTimeout(ok, 4000, guardado))]);
    })(),
  );
});
