// Pide a la base quién influyó a quién y lo convierte en los nodos y aristas que dibuja vis-network.
// El backend (supabase/functions/api/grafo.ts) decide quién aparece y de qué tamaño; acá va lo visual.
(function () {
const API = "https://jjhjnmkacdngppjgqqez.supabase.co/functions/v1/api?action=grafoPublico";
const IMAGES = "https://image.tmdb.org/t/p/w185/";
const COUNTRY_COLORS = {
  "USA": "#38bdf8",
  "UK": "#f43f5e",
  "France": "#c084fc",
  "Japan": "#fbbf24",
  "Chile": "#4ade80",
  "Italy": "#fb923c",
  "Germany": "#94a3b8",
  "Russia": "#818cf8",
  "Czechia": "#22d3ee",
  "Poland": "#f472b6",
  "Canada": "#e879f9",
  "Sweden": "#fde047",
  "Spain": "#f97316",
  "China": "#e11d48",
  "Argentina": "#67e8f9",
  "South Korea": "#ec4899",
  "Taiwan": "#fb7185",
  "India": "#d97706",
  "Iran": "#65a30d",
  "Denmark": "#fca5a5",
  "Norway": "#bfdbfe",
  "Finland": "#a5f3fc",
  "Netherlands": "#7dd3fc",
  "Belgium": "#fef08a",
  "Austria": "#f9a8d4",
  "Greece": "#fdba74",
  "Ireland": "#86efac",
  "Serbia": "#6366f1",
  "Brazil": "#a3e635",
  "Mexico": "#2dd4bf",
  "Uruguay": "#c7d2fe",
  "Cuba": "#fda4af",
  "South Africa": "#84cc16",
  "Senegal": "#fdcfe8",
  "Israel": "#60a5fa",
  "New Zealand": "#a1a1aa",
  "Australia": "#a78bfa",
  "Latvia": "#d1fae5"
};
const DEFAULT_COLOR = "#9ca3af";
const TYPE_STYLES = {
  "1-Narrative influence": {"color": "rgba(57,135,229,0.85)", "dashes": false, "width": 15},
  "2-Technical influence": {"color": "rgba(25,158,112,0.85)", "dashes": [26, 12], "width": 15},
  "3-Direct adaptation": {"color": "rgba(201,133,0,0.85)", "dashes": [40, 16], "width": 15},
  "3-General influence": {"color": "rgba(6,182,212,0.85)", "dashes": [8, 8], "width": 15},
  "4-Formative director": {"color": "rgba(144,133,233,0.85)", "dashes": [6, 14], "width": 15},
  "5-Specific reference": {"color": "rgba(0,131,0,0.85)", "dashes": false, "width": 15},
  "6-Favorite movie": {"color": "rgba(230,103,103,0.85)", "dashes": [12, 10], "width": 15},
  "7-Conscious rejection": {"color": "rgba(213,81,129,0.85)", "dashes": [16, 8, 4, 8], "width": 15},
  "8-Critical analysis": {"color": "rgba(217,89,38,0.85)", "dashes": [5, 14], "width": 15}
};
const DEFAULT_STYLE = {"color": "rgba(148,163,184,0.35)", "dashes": false, "width": 15};
const INVISIBLE = "rgba(0,0,0,0)";
const LENGTH = { dtm: 220, mtm: 400, dtd: 5400 };
const YEAR_STEP = 5;
const FONT = { color: "#e5e7eb" };

async function pedir(url, opts) {
  const res = await fetch(url, opts);
  const d = await res.json();
  if (!d.ok) throw new Error(d.error || "respuesta inválida");
  return d;
}

function armar(d) {
  const nodes = [], edges = [], clusters = {}, count = {};
  const people = d.directors.map(x => Object.assign({ type: "director", name: x.id }, x));
  const films = d.movies.map(x => Object.assign({ type: "movie" }, x));
  for (const x of people.concat(films).sort((a, b) => (a.year || 9999) - (b.year || 9999))) {
    const dir = x.type === "director";
    const country = x.country || "Unknown", color = COUNTRY_COLORS[country] || DEFAULT_COLOR;
    const size = x.image ? Math.max(dir ? 15 : 8, x.size) : x.size;
    const n = {
      id: x.id, label: x.name, size, base_size: size, node_type: x.type, year: x.year, font: FONT,
      mass: dir ? 4 : 1, country: dir ? country : null, genres: dir ? null : x.genres,
      color: { background: color, border: color },
      title: x.name + (x.year ? " (" + x.year + ")" : "") + (dir ? " — " + country : ""),
      shape: x.image ? (dir ? "circularImage" : "image") : dir ? "dot" : "square",
    };
    if (x.image) n.image = IMAGES + x.image.replace(/^\//, "");
    if (dir) { count[country] = (count[country] || 0) + 1; clusters[x.id] = { color, nodes: [x.id] }; }
    // Las películas van ancladas a su director, fuera de la física.
    else n.physics = false;
    nodes.push(n);
  }

  // Dos aristas entre el mismo par se dibujarían encimadas: se curvan a lados distintos.
  const pair = e => [e[0], e[1]].sort().join("\n"), total = {}, seen = {};
  d.edges.forEach(e => { total[pair(e)] = (total[pair(e)] || 0) + 1; });
  let id = 0;
  for (const e of d.edges) {
    const [from, to, label, type] = e, st = TYPE_STYLES[type] || DEFAULT_STYLE, k = pair(e);
    let smooth = false;
    if (total[k] > 1) {
      const i = seen[k] = (seen[k] === undefined ? -1 : seen[k]) + 1;
      smooth = { enabled: true, type: i % 2 ? "curvedCCW" : "curvedCW", roundness: 0.15 + 0.12 * Math.floor(i / 2) };
    }
    edges.push({
      id: "e" + id++, from, to, arrows: "to", length: LENGTH[label], width: st.width, base_width: st.width,
      dashes: st.dashes, base_dashes: st.dashes, color: st.color, base_color: st.color,
      base_physics: true, influence_type: type || null, smooth,
    });
    if (label === "dtm") {
      const c = clusters[from] || clusters[to], film = clusters[from] ? to : from;
      if (c && c.nodes.indexOf(film) === -1) c.nodes.push(film);
    }
  }

  // Nodos invisibles que atraen a cada país o género cuando se agrupa.
  const hubs = new Set();
  const hub = (kind, name, member) => {
    const key = "__" + kind + "_" + name + "__";
    if (!hubs.has(key)) {
      hubs.add(key);
      nodes.push({
        id: key, label: " ", font: { size: 0, color: INVISIBLE }, shape: "dot", size: 1, mass: 4,
        node_type: kind + "_hub", color: { background: INVISIBLE, border: INVISIBLE }, physics: false,
      });
    }
    edges.push({ id: "e" + id++, from: member, to: key, length: 120, width: 0, color: INVISIBLE, base_color: INVISIBLE, base_physics: true });
  };
  people.forEach(x => hub("country", x.country || "Unknown", x.id));
  films.forEach(x => (x.genres || "").split(",").map(g => g.trim()).filter(Boolean).forEach(g => hub("genre", g, x.id)));

  const years = people.map(x => x.year).filter(Boolean);
  return {
    nodes, edges, clusters, count, countryColors: COUNTRY_COLORS, typeStyles: TYPE_STYLES, defaultStyle: DEFAULT_STYLE,
    yearMin: Math.floor(Math.min(...years) / YEAR_STEP) * YEAR_STEP,
    yearMax: Math.ceil(Math.max(...years) / YEAR_STEP) * YEAR_STEP,
  };
}

function llenarPanel(g) {
  ["yearMin", "yearMax"].forEach(k => {
    const el = document.getElementById(k);
    el.min = g.yearMin; el.max = g.yearMax; el.value = g[k];
  });
  document.getElementById("yearRangeLabel").textContent = g.yearMin + "–" + g.yearMax;
  const box = document.getElementById("legendCountries");
  Object.entries(g.count).sort((a, b) => b[1] - a[1]).slice(0, 10).forEach(([name, n]) => {
    const row = document.createElement("div"), dot = document.createElement("span");
    dot.style.cssText = "display:inline-block;width:10px;height:10px;border-radius:50%;margin-right:6px;vertical-align:middle;background:" + (COUNTRY_COLORS[name] || DEFAULT_COLOR);
    row.append(dot, name + " (" + n + ")");
    box.append(row);
  });
}

window.cargarGrafo = async function () {
  let d;
  try {
    d = await pedir(API, { signal: AbortSignal.timeout(12000) });
  } catch (e) {
    console.warn("La base no respondió, se usa la copia guardada:", e);
    d = await pedir("datos.json");
    document.getElementById("graphHeader").insertAdjacentHTML("beforeend",
      '<div style="font-size:12px;color:#fbbf24;">Copia guardada: la base no respondió, puede faltar lo último.</div>');
  }
  const g = armar(d);
  llenarPanel(g);
  return g;
};
})();
