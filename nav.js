// Barra inferior de las páginas de edición, pensada para el celu.
(function () {
  var here = location.pathname.split("/").pop();
  var css = document.createElement("style");
  css.textContent = "#mwnav{position:fixed;inset:auto 0 0;z-index:40;display:flex;justify-content:center;background:#181a21;border-top:1px solid #2a2d38;padding-bottom:env(safe-area-inset-bottom)}" +
    "#mwnav a{flex:1;max-width:130px;min-height:56px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;color:#a3a6b1;text-decoration:none;font-size:12px}" +
    "#mwnav a span{font-size:19px;line-height:1}#mwnav a[aria-current]{color:#F2C14E;font-weight:700}" +
    "body{padding-bottom:calc(96px + env(safe-area-inset-bottom))!important}.sticky-save{bottom:calc(64px + env(safe-area-inset-bottom))!important}";
  document.head.appendChild(css);
  var nav = document.createElement("nav");
  nav.id = "mwnav";
  nav.setAttribute("aria-label", "Secciones");
  nav.innerHTML = [["../index.html", "🎬", "Inicio"], ["index.html", "🏆", "Elo"], ["add.html", "➕", "Agregar"], ["edit.html", "✏️", "Editar"], ["relations.html", "🕸️", "Influencias"]]
    .map(function (x) { return '<a href="' + x[0] + '"' + (x[0] === here ? ' aria-current="page"' : "") + "><span>" + x[1] + "</span>" + x[2] + "</a>"; }).join("");
  document.body.appendChild(nav);
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(function () {});
})();
