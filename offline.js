// Modo sin conexión, compartido por sw.js (portada) y elo/sw.js.
// Con internet siempre se usa la versión publicada; la guardada solo aparece
// si no hay red o si tarda más de 4 segundos. Los afiches y la API no se guardan.
function precache() {
  return caches.open(OFFLINE.name).then(function (c) {
    return Promise.all(OFFLINE.pages.map(function (p) {
      return c.add(new Request(p, { cache: "no-cache" })).catch(function () {});
    }));
  });
}

self.addEventListener("activate", function (event) {
  var family = OFFLINE.name.replace(/\d+$/, "");
  event.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) {
      return k.indexOf(family) === 0 && k !== OFFLINE.name;
    }).map(function (k) { return caches.delete(k); }));
  }));
});

self.addEventListener("fetch", function (event) {
  var req = event.request, url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== self.location.origin) return;
  if (url.pathname.indexOf("/grafo/") !== -1) return;
  if (req.mode !== "navigate" && !/\.(js|css|webmanifest)$/.test(url.pathname)) return;
  // Una sola copia por página, sin importar ?modo= o ?director=.
  var key = url.origin + url.pathname.replace(/\/$/, "/index.html");
  var saved = function () {
    return caches.open(OFFLINE.name).then(function (c) { return c.match(key); });
  };
  var network = fetch(req).then(function (res) {
    if (res.ok && res.type === "basic" && !res.redirected) {
      var copy = res.clone();
      event.waitUntil(caches.open(OFFLINE.name).then(function (c) { return c.put(key, copy); }).catch(function () {}));
    }
    return res;
  });
  var slow = new Promise(function (resolve) { setTimeout(resolve, 4000); }).then(saved);
  event.respondWith(
    Promise.race([network, slow.then(function (r) { return r || network; })])
      .catch(function () { return saved().then(function (r) { return r || Response.error(); }); })
  );
});
