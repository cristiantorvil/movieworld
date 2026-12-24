// Portada. El grafo necesita internet (carga librerías externas) y las páginas de elo/ tienen su propio service worker.
self.OFFLINE = { name: "mw-inicio-1", pages: ["index.html", "manifest.webmanifest"] };
importScripts("offline.js");
self.addEventListener("install", function (event) {
  self.skipWaiting();
  event.waitUntil(precache());
});
