const C="rc-v1";
self.addEventListener("install",e=>e.waitUntil(caches.open(C).then(c=>c.addAll(["./","index.html","manifest.webmanifest","icon-192.png","icon-512.png"])).then(()=>skipWaiting())));
self.addEventListener("activate",e=>e.waitUntil(clients.claim()));
self.addEventListener("fetch",e=>{
  const u=new URL(e.request.url), lib=u.host==="cdn.jsdelivr.net";
  if(e.request.method!=="GET"||(!lib&&u.origin!==location.origin)) return;
  const net=()=>fetch(e.request).then(r=>{if(r.ok){const k=r.clone();caches.open(C).then(c=>c.put(e.request,k))}return r});
  e.respondWith(lib?caches.match(e.request).then(h=>h||net()):net().catch(()=>caches.match(e.request)));
});
