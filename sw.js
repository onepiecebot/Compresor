self.addEventListener("install",()=>self.skipWaiting());
self.addEventListener("activate",e=>e.waitUntil(self.clients.claim()));
// Siempre busca la versión nueva en la red
self.addEventListener("fetch",e=>{
  if(e.request.mode==="navigate") e.respondWith(fetch(e.request,{cache:"no-cache"}));
});
