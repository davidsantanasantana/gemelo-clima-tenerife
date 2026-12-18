/* Service worker del gemelo climático (solo en la versión publicada).
   - Interfaz: se sirve desde caché y se actualiza en segundo plano.
   - Datos (data/*.json): primero red; sin conexión, último dato guardado.
   - Teselas WMS (IGN/GRAFCAN) y MDT: caché limitada para abrir rápido y ver el mapa sin cobertura. */
const VERSION = "__VERSION__";
const C_APP = "app-" + VERSION, C_DATOS = "datos", C_TESELAS = "teselas-v2";
const MAX_TESELAS = 800;
const V = "?v=" + VERSION;
const APP = ["./", "index.html", "estilo.css" + V, "app.js" + V, "graficos.js" + V, "interp.js" + V, "config.js" + V, "manifest.webmanifest",
  "vendor/leaflet/leaflet.js", "vendor/leaflet/leaflet.css", "iconos/icono-192.png"];

self.addEventListener("install", e => {
  // cache:"reload" salta la caché HTTP del navegador: nunca se mezclan ficheros de versiones distintas
  e.waitUntil(caches.open(C_APP).then(c => c.addAll(APP.map(u => new Request(u, { cache: "reload" })))).then(() => self.skipWaiting()));
});
self.addEventListener("activate", e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => (k.startsWith("app-") && k !== C_APP) || k === "teselas").map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

async function recortar(nombre, max) {
  const c = await caches.open(nombre), ks = await c.keys();
  for (let i = 0; i < ks.length - max; i++) await c.delete(ks[i]);
}

self.addEventListener("fetch", e => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin === location.origin && url.pathname.includes("/data/")) {
    const clave = url.origin + url.pathname;                       // sin ?t=
    e.respondWith(fetch(req).then(r => {
      if (r.ok) { const cp = r.clone(); caches.open(C_DATOS).then(c => c.put(clave, cp)); }
      return r;
    }).catch(() => caches.match(clave)));
    return;
  }
  if (req.mode === "navigate") {
    // la página siempre de la red (trae las URL ?v= de la versión actual); sin conexión, la guardada
    e.respondWith(fetch(req, { cache: "no-cache" }).catch(() => caches.match("index.html", { ignoreSearch: true })));
    return;
  }
  if (url.origin === location.origin) {
    // ficheros versionados (?v=): coincidencia exacta, así nunca se sirve un app.js de otra versión
    e.respondWith(caches.match(req).then(hit => hit || fetch(req).then(r => {
      if (r.ok) { const cp = r.clone(); caches.open(C_APP).then(c => c.put(req, cp)); }
      return r;
    })));
    return;
  }
  if (/ign\.es|idee\.es|grafcan\.es|elevation-tiles-prod/.test(url.host + url.pathname)) {
    // primero la red; la copia guardada solo se usa sin conexión. Nunca se guardan respuestas opacas ni
    // errores: antes una tesela fallida quedaba guardada y se veía en gris para siempre.
    e.respondWith(caches.open(C_TESELAS).then(async c => {
      try {
        const r = await fetch(req);
        if (r.ok) { c.put(req, r.clone()); recortar(C_TESELAS, MAX_TESELAS); }
        return r;
      } catch (err) {
        const hit = await c.match(req);
        if (hit) return hit;
        throw err;
      }
    }));
  }
});
