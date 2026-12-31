// Los datos están en Supabase (proyecto movieworld) y se leen con el conector de la persona (capability mcp).
{
const $ = id => document.getElementById(id);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => "&#" + c.charCodeAt(0) + ";");
const plain = s => String(s ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
const low = s => String(s ?? "").trim().toLowerCase();
const FILTERS = ["fYear", "fCountry", "fState", "fText", "fSort"];
const PAGE = 60;
const HIERARCHY = ["Narrative influence", "Technical influence", "General influence", "Specific reference", "Formative director", "Favorite movie", "Conscious rejection", "Critical analysis"]; // las dos últimas ya no son tipos, pero siguen en encabezados antiguos
// Quién dice que hay influencia (columna support).
const SUPPORT = {declared: "🟢 Declarada", inferred: "🟡 Pareja elegida", critical: "🔴 Crítica"};
const badge = r => [SUPPORT[r.support], r.rejected && "↩️ Se alejó a propósito"].filter(Boolean).join(" · ");

let mcp = null, sample = null, guides = {};
let base = [], movies = [], types = [], has = {};
let dirs = new Map(), byName = new Map(), rels = [], relIn = new Map(), relOut = new Map();
let titles = new Map(), movieIds = new Map();
let cur = null, saved = "", limit = PAGE, cands = [], seq = 0, ctl = null, ready = false;
let drafts = {};
try { drafts = JSON.parse(localStorage.getItem("drafts") || "{}") } catch {}

// ── Supabase ──
const PROJECT = "jjhjnmkacdngppjgqqez";
const lit = v => v === null || v === undefined || v === "" ? "null" : "'" + String(v).replace(/\0/g, "").replace(/'/g, "''") + "'";
async function q(query) {
  const p = await mcp.callTool("Supabase", "execute_sql", {project_id: PROJECT, query}, {cache: false});
  let t = typeof p === "string" ? p : p?.result ?? p?.structuredContent?.result ?? p?.content?.map(c => c.text || "").join("") ?? "";
  if (t.startsWith("{")) try { t = JSON.parse(t).result ?? t } catch {}
  const m = String(t).match(/<untrusted-data-([\w-]+)>\s*([\[{][\s\S]*[\]}])\s*<\/untrusted-data-\1>/);
  if (!m) throw Object.assign(new Error(String(t).slice(0, 300) || "sin respuesta"), {code: "sql"});
  return JSON.parse(m[2]);
}
const DIRS = `select d.id, d.name, coalesce(d.country, '') as country, coalesce(d.movement, '') as movement, s.max_relations::int as max,
  coalesce(d.detail, '') <> '' as has, d.detail_unavailable as nd, coalesce(y.years, '{}') as years
  from directors d join director_stats s on s.id = d.id
  left join (select md.director_id, array_agg(distinct m.year order by m.year) as years from movie_directors md
    join movies m on m.id = md.movie_id where m.year > 1800 group by 1) y on y.director_id = d.id
  where d.listed`;
const RELS = `select r.id, t.name as target_director, coalesce(r.target_movie, '') as target_movie, coalesce(r.target_movie_id, '') as target_movie_id,
  s.name as source_director, coalesce(r.source_movie, '') as source_movie, coalesce(r.source_movie_id, '') as source_movie_id,
  coalesce(y.name, '') as type, r.support, r.rejected, r.origin, coalesce(r.evidence, '') as evidence, coalesce(r.url, '') as url
  from relations r join directors t on t.id = r.target_director_id join directors s on s.id = r.source_director_id
  left join relation_types y on y.id = r.type_id`;
// "n/a" en el consolidado: se buscó y no hay información (columna detail_unavailable).
const isNa = v => /^\s*n\/?a\s*$/i.test(v);
const toDir = d => { has[d.id] = d.has; return {...d, id: String(d.id)} };
async function loadRels() { rels = (await q(RELS)).map(r => ({...r, id: String(r.id)})); indexRels() }
async function loadDirs() { has = {}; base = (await q(DIRS)).map(toDir); index() }

// ── Datos ──
function index() {
  dirs = new Map(); byName = new Map();
  for (const d of base) if (!byName.has(low(d.name))) { dirs.set(d.id, d); byName.set(low(d.name), d) }
}
function indexRels() {
  relIn = new Map(); relOut = new Map();
  const push = (m, k, r) => m.has(k) ? m.get(k).push(r) : m.set(k, [r]);
  for (const r of rels) { push(relIn, low(r.target_director), r); push(relOut, low(r.source_director), r) }
}
const got = d => relIn.get(low(d.name)) || [];
const gave = d => relOut.get(low(d.name)) || [];
const room = d => d.max - got(d).length - gave(d).length;
const roomText = d => room(d) < 0 ? `${-room(d)} de más` : `${room(d)} libres`;
// Cuántas dio y cuántas recibió; va primero y destacada la que ordena la lista.
const counts = d => {
  const n = {out: `influyó ${gave(d).length}`, in: `recibió ${got(d).length}`}, k = $("fSort").value === "out" ? "out" : "in";
  return `<b>${n[k]}</b><br>${n[k === "out" ? "in" : "out"]}`;
};
const countries = d => d.country.split(",").map(c => c.trim()).filter(Boolean);

// ── Explorador ──
function pass(d, skipYear) {
  const year = +$("fYear").value, st = $("fState").value, t = plain($("fText").value);
  // El año de un director es el de su película más antigua en el catálogo.
  if (!skipYear && year && d.years[0] !== year) return false;
  if ($("fCountry").value && !countries(d).includes($("fCountry").value)) return false;
  if (st === "none" && got(d).length) return false;
  if (st === "ready" && (got(d).length || !has[d.id])) return false;
  if (st === "room" && room(d) <= 0) return false;
  if (st === "full" && room(d) > 0) return false;
  if (st === "over" && room(d) >= 0) return false;
  return !t || plain(d.name + " " + d.movement).includes(t);
}
// El gráfico parte por décadas; al tocar una se abre en sus diez años, y ahí se elige el año.
let dec = 0;
function drawBars() {
  const y0 = +$("fYear").value; if (y0 > 999) dec = Math.floor(y0 / 10) * 10;
  const by = new Map(), step = dec ? 1 : 10;
  for (const d of dirs.values()) if (d.years.length && pass(d, true)) {
      const y = Math.floor(d.years[0] / step) * step, b = by.get(y) || [0, 0]; b[0]++; if (got(d).length) b[1]++; by.set(y, b);
    }
  const all = firstYears();
  if (!all.length) return;
  const lo = dec || Math.floor(all[0] / 10) * 10, hi = dec ? dec + 9 : all.at(-1), bars = [];
  for (let y = lo; y <= hi; y += step) bars.push([y, ...by.get(y) || [0, 0]]);
  const max = Math.max(1, ...bars.map(b => b[1]));
  $("bars").innerHTML = bars.map(([y, n, g]) => `<button data-y="${y}" ${dec ? `aria-pressed="${y === y0}"` : ""} aria-label="${dec ? "Año" : "Década de"} ${y}: ${n} directores, ${g} con influencias"><span class="n">${n}</span><span class="b" style="height:${n ? Math.max(1.5, n / max * 78) : 0}%"><i style="height:${n ? g / n * 100 : 0}%"></i></span><span class="d"><span>${Math.floor(y / 100)}</span>${String(y).slice(2)}</span></button>`).join("");
  $("bars").classList.toggle("sel", !!dec && y0 >= dec && y0 <= dec + 9);
  $("bars").setAttribute("aria-label", dec ? `Directores por año, de ${dec} a ${dec + 9}` : "Directores por década");
  $("decs").hidden = !dec;
  $("keyT").textContent = dec ? "Toca un año para filtrar." : "Toca una década para ver sus años.";
}
const firstYears = () => [...new Set([...dirs.values()].filter(d => d.years.length).map(d => d.years[0]))].sort((a, b) => a - b);
// Pasa al año anterior o siguiente que tenga directores; sin año elegido parte por el más nuevo.
function stepYear(by) {
  const l = firstYears(), y = +$("fYear").value;
  $("fYear").value = (!y ? l.at(-1) : by < 0 ? l.findLast(x => x < y) : l.find(x => x > y)) ?? y; refilter();
}
function drawList() {
  const first = d => d.years[0] || 9999, waiting = new Map();
  for (const c of cands) if (!c.done && c.owner != null) waiting.set(+c.owner, (waiting.get(+c.owner) || 0) + 1);
  const cmp = {room: (a, b) => room(b) - room(a), over: (a, b) => room(a) - room(b), year: (a, b) => first(a) - first(b), in: (a, b) => got(b).length - got(a).length, out: (a, b) => gave(b).length - gave(a).length, name: () => 0}[$("fSort").value];
  const f = [...dirs.values()].filter(d => pass(d)).sort((a, b) => cmp(a, b) || a.name.localeCompare(b.name));
  $("count").textContent = f.length.toLocaleString("es-CL") + (f.length === 1 ? " director" : " directores");
  $("list").innerHTML = f.slice(0, limit).map(d => {
    const y = d.years, span = y.length ? y[0] === y.at(-1) ? y[0] : y[0] + "–" + y.at(-1) : "sin año";
    return `<button class="row" data-id="${esc(d.id)}" aria-current="${cur?.id === d.id}"><strong>${esc(d.name)}</strong><span class="mut">${esc([span, d.country, has[d.id] ? "con consolidado" : d.nd ? "sin información" : "", waiting.has(+d.id) ? `${waiting.get(+d.id)} por revisar` : ""].filter(Boolean).join(" · "))}</span><span class="r">${counts(d)}<br><span class="mut">${roomText(d)}</span></span></button>`;
  }).join("") + (f.length > limit ? `<button id="more" style="margin:10px 0">Ver más (${f.length - limit})</button>` : "") + (f.length ? "" : `<p class="mut" style="padding:16px 8px">Ningún director calza con estos filtros.</p>`);
}
function draw() {
  askLabel();
  if (!ready) return;
  const top = $("list").scrollTop;
  drawBars(); drawList(); drawHits(); $("list").scrollTop = top;
    $("sum").textContent = `${dirs.size.toLocaleString("es-CL")} directores, ${rels.length.toLocaleString("es-CL")} influencias cargadas.`;
  drawRels();
}

// ── Director abierto ──
function relRow(r, other) {
  if (ed && ed.edit === r.id) return `<div class="rel edit" data-ed>${edHtml()}</div>`;
  return `<div class="rel"><div><button class="link" data-open="${esc(other)}">${esc(other)}</button><p>${esc(r.source_movie || "sin película")} → ${esc(r.target_movie || "sin película")}</p><p class="type">${esc(r.type || "sin tipo")}</p><p>${badge(r)}</p>${r.evidence ? `<p class="mut">${esc(r.evidence)}</p>` : ""}${link(r.url)}</div><div class="two"><button data-edit="${esc(r.id)}">Editar</button><button data-del="${esc(r.id)}">Borrar</button></div></div>`;
}
const link = u => /^https:\/\//.test(u || "") ? `<p><a href="${esc(u)}" target="_blank" rel="noopener">${esc(u.slice(8).split("/")[0])}</a></p>` : "";
function drawRels() {
  if (!cur) return;
  const a = got(cur), b = gave(cur);
  $("inT").textContent = `Influencias recibidas (${a.length})`;
  $("inL").innerHTML = a.map(r => relRow(r, r.source_director)).join("") || `<p class="mut">Ninguna todavía.</p>`;
  $("outW").hidden = !b.length;
  $("outT").textContent = `Influyó a otros (${b.length})`;
  $("outL").innerHTML = b.map(r => relRow(r, r.target_director)).join("");
  $("dMeta").textContent = [cur.years.length ? "Primera película en tu catálogo: " + cur.years[0] : "", cur.country, cur.movement, room(cur) < 0 ? `${-room(cur)} sobre el máximo de ${cur.max}` : room(cur) + " cupos libres de " + cur.max].filter(Boolean).join(" · ");
}
const say = (t, c = "") => { $("msg").textContent = t; $("msg").className = "msg " + c };
function keepDraft() {
  if (!cur || $("text").disabled) return;
  if ($("text").value !== saved) drafts[cur.id] = $("text").value; else delete drafts[cur.id];
  try { localStorage.setItem("drafts", JSON.stringify(drafts)) } catch {}
}
async function loadMovies(d) {
  $("mvT").textContent = "Películas en tu catálogo"; $("mvL").innerHTML = `<li class="mut">Cargando…</li>`;
  try {
    const ms = await q(`select m.title, m.year, m.rating::float8 as rating from movies m join movie_directors md on md.movie_id = m.id where md.director_id = ${+d.id} order by m.year nulls last, m.title`);
    if (cur !== d) return;
    $("mvT").textContent = `Películas en tu catálogo (${ms.length})`;
    $("mvL").innerHTML = ms.map(m => `<li><span class="mut">${esc(m.year || "s/a")}</span><span>${esc(m.title)}</span><span class="${m.rating > 0 ? "type" : "mut"}">${m.rating == null ? "sin ver" : m.rating > 0 ? "★ " + m.rating.toLocaleString("es-CL") : "vista"}</span></li>`).join("") || `<li class="mut">Ninguna.</li>`;
  } catch (e) { if (cur === d) $("mvL").innerHTML = `<li class="err">No pude leer sus películas.</li>` }
}
async function open(d, scroll = true) {
  cur = d; saved = "";
  $("empty").hidden = true; $("dir").hidden = false;
  $("dName").textContent = d.name;
  $("cMsg").textContent = "";
  askLabel(); drawRels(); drawList(); drawCands(); loadMovies(d);
  $("text").disabled = true; $("text").value = "";
  if (!ctl) say("Leyendo el consolidado…");
  if (scroll) $("detail").scrollIntoView({behavior: matchMedia("(prefers-reduced-motion:reduce)").matches ? "auto" : "smooth"});
  try {
    const [row] = await q(`select coalesce(detail, '') as detail, detail_unavailable as nd from directors where id = ${+d.id}`);
    if (cur !== d) return;
    saved = String(row?.detail || (row?.nd ? "n/a" : ""));
    $("text").disabled = false;
    $("text").value = drafts[d.id] ?? saved;
    if (!ctl) say(d.id in drafts ? "Recuperé un borrador que no habías guardado." : "", "warn");
    tally();
  } catch (e) {
    if (cur === d) say("No pude leer el consolidado. Vuelve a elegir al director para reintentar.", "err");
  }
}
const why = e => e?.code === "sql" ? "la base no aceptó el cambio" : e?.code === "not_granted" ? "falta el permiso para usar Supabase" : "no hay conexión con la base";
async function saveText() {
  const d = cur, v = $("text").value;
  if ($("text").disabled) return false;
  if (v.length > 100000) { say("El consolidado supera los 100.000 caracteres. Acórtalo antes de guardar.", "err"); return false }
  $("save").disabled = $("toText").disabled = true;
  let ok = false;
  try {
    const na = isNa(v);
    const r = await q(`update directors set detail = ${na || !v.trim() ? "null" : `ordenar_consolidado(${lit(v)})`}, detail_unavailable = ${na} where id = ${+d.id} returning id, detail`);
    if (!r.length) throw {code: "sql"};
    has[d.id] = !na && !!v.trim(); d.nd = na; ok = true;
    const now = na ? v : r[0].detail || "";
    if ($("text").value === v && cur === d) { $("text").value = saved = now; keepDraft(); say(now === v ? "Consolidado guardado." : "Consolidado guardado. Ordené a los directores por cantidad de citas.", "ok") }
    else if (drafts[d.id] === v) { delete drafts[d.id]; try { localStorage.setItem("drafts", JSON.stringify(drafts)) } catch {} }
  } catch (e) { say("No se guardó: " + why(e) + ".", "err") }
  $("save").disabled = $("toText").disabled = false;
  return ok;
}
// Con el cuadro vacío y hallazgos a la vista, guardar significa guardar los hallazgos.
$("save").onclick = () => (!$("text").value.trim() || isNa($("text").value)) && findings().length ? saveFindings() : saveText();
async function remove(id) {
  const r = rels.find(r => r.id === id);
  if (!r) return;
  try {
    const [old] = await q(`delete from relations where id = ${+id} returning *`);
    if (old) toast(`Borrada: ${r.source_director} → ${r.target_director}`, () => restore(old));
    await loadRels(); draw();
  } catch (e) { say("No se pudo borrar: " + why(e) + ".", "err") }
}
async function restore(o) {
  const f = ["target_director_id", "target_movie_id", "target_movie", "source_director_id", "source_movie_id", "source_movie", "type_id", "support", "rejected", "evidence", "url", "origin", "created_at"];
  try {
    await q(`insert into relations (${f}) values (${f.map(k => lit(o[k]))}) on conflict do nothing returning id`);
    await loadRels(); draw();
  } catch (e) { say("No se pudo recuperar: " + why(e) + ".", "err") }
}
let tt;
function toast(text, undo) {
  clearTimeout(tt);
  $("toast").firstElementChild.textContent = text; $("toast").hidden = false;
  $("toast").lastElementChild.onclick = () => { $("toast").hidden = true; undo() };
  tt = setTimeout(() => $("toast").hidden = true, 9000);
}

// ── Revisión de candidatas ──
function normType(v) {
  const s = low(v); if (!s) return "";
  // Manda el nombre: la numeración cambió, y "5-Specific reference" no es el tipo 5 de hoy.
  const name = s.replace(/^\d+\s*[-.]?\s*/, "");
  return types.find(t => { const [n, ...l] = low(t.type).split("-"); return name ? l.join("-") === name : n === s.match(/^\d+/)?.[0] })?.type || "";
}
function resolve(name, dir, id) {
  if (id) { const m = movieIds.get(String(id)); if (m) return {state: "ok", id: m.id, list: [m]} }
  name = String(name || "").trim();
  if (!name) return {state: "empty", id: "", list: []};
  const m = name.match(/^(.*)\s+\((\d{4})\)$/);
  let l = titles.get(low(name)) || (m && titles.get(low(m[1]))) || [];
  const cut = f => { const x = l.filter(f); if (l.length > 1 && x.length) l = x };
  if (m) cut(x => x.year === +m[2]);
  if (dir) cut(x => low(x.director).includes(low(dir)));
  return {state: !l.length ? "missing" : l.length > 1 ? "many" : "ok", id: l[0]?.id ?? "", list: l};
}
const key = (r, t, s) => [low(r.target_director), t ? "id" + t : low(r.target_movie), low(r.source_director), s ? "id" + s : low(r.source_movie)].join("|");
function check(c) {
  if (c.done) return;
  const e = [], w = [], T = byName.get(low(c.target_director)), S = byName.get(low(c.source_director));
  if (!c.target_director.trim()) e.push("Falta quién recibe la influencia.");
  if (!c.source_director.trim()) e.push("Falta quién influye.");
  if (T && T === S) e.push("Un director no puede influirse a sí mismo.");
  if (T) c.target_director = T.name;
  if (S) c.source_director = S.name;
  if (!normType(c.type)) e.push("Falta el tipo.");
  c.t = resolve(c.target_movie, c.target_director, c.target_movie_id);
  c.s = resolve(c.source_movie, c.source_director, c.source_movie_id);
  c.add = [[c.target_director, T], [c.source_director, S]].filter(x => x[0].trim() && !x[1]).map(x => x[0].trim());
  for (const n of c.add) e.push(`${n} no está en tus directores.`);
  for (const [r, n] of [[c.t, c.target_movie], [c.s, c.source_movie]]) {
    if (r.state === "missing") w.push(`"${n}" no está en tu catálogo: al guardar se buscará para agregarla a tu watchlist.`);
    if (r.state === "many") w.push(`"${n}" se repite: elige cuál es.`);
  }
  const k = key(c, c.t.id, c.s.id), type = normType(c.type);
  const dup = got({name: c.target_director}).find(r => r.id !== c.edit && key(r, r.target_movie_id, r.source_movie_id) === k);
  if (dup) (dup.type === type ? e : w).push(dup.type === type ? "Ya está cargada." : `Ya existe con el tipo "${dup.type || "sin tipo"}".`);
  if (cands.some(o => o !== c && o.owner === c.owner && o.n < c.n && o.t && key(o, o.t.id, o.s.id) === k && normType(o.type) === type)) e.push("Está repetida en esta lista.");
  // La misma dupla de películas ya cargada con el otro codirector.
  const same = (r, t, s) => c.t.id && c.s.id && c.t.state === "ok" && c.s.state === "ok" && String(t) === String(c.t.id) && String(s) === String(c.s.id) && (low(r.target_director) !== low(c.target_director) || low(r.source_director) !== low(c.source_director));
  const twin = rels.find(r => r.id !== c.edit && same(r, r.target_movie_id, r.source_movie_id));
  if (twin) e.push(`Ya está cargada con el otro codirector: ${twin.source_director} → ${twin.target_director}.`);
  else if (cands.some(o => o !== c && !o.done && o.owner === c.owner && o.n < c.n && o.t && same(o, o.t.id, o.s.id))) e.push("Ya está en esta lista con el otro codirector.");
  if (c.credit) w.push(`Dupla (${c.credit}): elegí a ${c.source_director}. Puedes cambiarlo.`);
  if (c.origin === "web" && !c.sure) w.push("La fuente no aparece entre los resultados de la búsqueda: revísala.");
  for (const f of c.inferred) w.push(`"${c[f]}" la propuso Claude: la fuente no la declara.`);
  if (c.flag) w.push(`Duda: ${c.flag}`);
  c.e = e; c.w = w;
}
const pointsOf = i => (Array.isArray(i.points) ? i.points : i.evidence ? [{text: i.evidence, url: i.url}] : [])
  .map(p => ({text: String(p?.text || "").trim(), source: String(p?.source || "").trim(), url: String(p?.url || "").trim()})).filter(p => p.text || p.source);
// En las duplas la influencia va a uno solo: el que se está investigando o, entre quienes influyen, el que ya influye a más.
const splitDuo = n => String(n || "").split(/\s*(?:&|\/|,|\s(?:and|y|e)\s)\s*/).filter(Boolean);
function pickOne(name, d) {
  const l = splitDuo(name);
  if (l.length < 2 || byName.has(low(name))) return name;
  const known = l.map(n => byName.get(low(n))).filter(Boolean);
  if (d && known.includes(d)) return d.name;
  return known.sort((a, b) => gave(b).length - gave(a).length || room(b) - room(a))[0]?.name || l.find(n => n.includes(" ")) || l[0];
}
// Cada director tiene su propia lista: las de otros siguen guardadas y vuelven al abrirlos.
const mine = c => !!cur && (c.owner == null || +c.owner === +cur.id);
function addCands(items, origin, d) {
  for (const i of items) {
    const c = {n: ++seq, owner: d.id, origin, sure: !!i.sure, points: pointsOf(i), flag: String(i.flag || "").trim()};
    c.evidence = c.points.map(p => [p.text, p.source].filter(Boolean).join(" — ")).join("\n"); c.url = c.points.find(p => p.url)?.url || "";
    for (const f of ["target_director", "target_movie", "source_director", "source_movie"]) c[f] = String(i[f] || "").trim();
    c.target_director = pickOne(c.target_director || d.name, d);
    const one = pickOne(c.source_director); if (one !== c.source_director) { c.credit = c.source_director; c.source_director = one } c.type = normType(i.type);
    c.inferred = ["source_movie", "target_movie"].filter(f => c[f] && Array.isArray(i.inferred) && i.inferred.includes(f));
    c.support = SUPPORT[i.support] ? i.support : "declared"; if (c.inferred.length && c.support === "declared") c.support = "inferred";
    c.rejected = i.rejected === true;
    cands.push(c); check(c);
  }
  drawCands(); drawList();
}
// ── Editar una influencia ya guardada ──
let ed = null;
const ED = ["source_director", "target_director", "source_movie", "target_movie", "source_movie_id", "target_movie_id", "type", "support", "rejected", "evidence", "url"];
function startEdit(id) {
  const r = rels.find(r => r.id === id);
  if (!r) return;
  ed = {edit: id, n: "e", owner: cur.id, sure: true, points: [], flag: "", inferred: [], old: r, msg: ""};
  for (const f of ED) ed[f] = r[f];
  drawRels(); $("ce-source_director")?.focus();
}
const edChanged = () => ED.some(f => String(ed[f] ?? "").trim() !== String(ed.old[f] ?? "").trim());
function checkEd() {
  check(ed);
  for (const [r, n] of [[ed.t, ed.target_movie], [ed.s, ed.source_movie]]) if (r.state === "many") ed.e.push(`Elige cuál "${n}" es.`);
  if (ed.url.trim() && !/^https:\/\/\S+$/.test(ed.url.trim())) ed.e.push("El enlace debe partir con https://");
  const m = ed.evidence.match(/\[inferred: ([^\]]+)\]/);
  if (m && ![ed.source_movie, ed.target_movie].some(x => x && m[1].includes(x.replace(/\s+\(\d{4}\)$/, "")))) ed.w.push(`El resumen todavía dice "${m[0]}". Bórralo si ya no corresponde.`);
}
const pickHtml = (c, r, f) => r.state === "many" ? `<label>¿Cuál "${esc(c[f])}"?<select data-pick="${f}"><option value="">Elegir</option>${r.list.map(m => `<option value="${esc(m.id)}">${esc(`${m.title} (${m.year}), ${m.director}`)}</option>`).join("")}</select></label>` : "";
const formHtml = c => `<div class="g">${FIELDS.map(([f, l, d]) => `<label>${l}<input id="c${c.n}-${f}" data-f="${f}" list="${d}" value="${esc(c[f])}" autocomplete="off"></label>`).join("")}<label>Tipo<select id="c${c.n}-type" data-f="type"><option value="">Elegir tipo</option>${types.map(t => `<option ${t.type === c.type ? "selected" : ""}>${esc(t.type)}</option>`).join("")}</select></label><label>Respaldo<select id="c${c.n}-support" data-f="support">${Object.entries(SUPPORT).map(([k, l]) => `<option value="${k}" ${k === c.support ? "selected" : ""}>${l}</option>`).join("")}</select></label><label>Sentido<select id="c${c.n}-rejected" data-f="rejected"><option value="false">La siguió</option><option value="true" ${String(c.rejected) === "true" ? "selected" : ""}>Se alejó a propósito</option></select></label></div>`;
const addHtml = c => c.add.map(n => `<button data-add="${esc(n)}">Sumar a ${esc(n)} a tus directores</button>`).join(" ");
// Los avisos se redibujan solos: así no se pierde el toque en "Guardar cambios" justo después de escribir.
function edNotes() {
  checkEd();
  return `${pickHtml(ed, ed.s, "source_movie")}${pickHtml(ed, ed.t, "target_movie")}${ed.e.map(x => `<p class="err">${esc(x)}</p>`).join("")}${ed.w.map(x => `<p class="warn">${esc(x)}</p>`).join("")}${ed.msg ? `<p class="err">${esc(ed.msg)}</p>` : ""}${ed.add.length ? `<div class="acts">${addHtml(ed)}</div>` : ""}`;
}
function edHtml() {
  return `<div class="cand"><strong>Editar influencia</strong>${formHtml(ed)}
<label class="wide">Resumen y fuente<textarea id="ce-evidence" data-f="evidence" rows="5">${esc(ed.evidence)}</textarea></label>
<label class="wide">Enlace de la fuente<input id="ce-url" data-f="url" type="url" inputmode="url" placeholder="https://" value="${esc(ed.url)}" autocomplete="off"></label>
<div data-notes aria-live="polite">${edNotes()}</div>
<div class="acts"><button class="main" data-edsave ${ed.busy ? "disabled" : ""}>${ed.busy ? "Guardando…" : "Guardar cambios"}</button><button data-edcancel ${ed.busy ? "disabled" : ""}>Cancelar</button></div></div>`;
}
const redrawEd = () => { const el = document.querySelector("[data-ed] [data-notes]"); if (el && ed) el.innerHTML = edNotes() };
const REL = ["target_director_id", "target_movie_id", "target_movie", "source_director_id", "source_movie_id", "source_movie", "type_id", "support", "rejected", "evidence", "url"];
async function saveEd() {
  const c = ed;
  if (!c || c.busy) return;
  if (!edChanged()) { ed = null; return drawRels() }
  c.msg = ""; checkEd();
  if (c.e.length) return redrawEd();
  c.busy = true; drawRels();
  try {
    const [old] = await q(`select r.*, coalesce(t.name, '') as type from relations r left join relation_types t on t.id = r.type_id where r.id = ${+c.edit}`), was = c.old;
    if (!old) throw {msg: "Esa influencia ya no existe. Cancela y recarga la página."};
    // Si cambió en otra pestaña o dispositivo, no se pisa.
    if (["source_movie", "target_movie", "source_movie_id", "target_movie_id", "type", "support", "rejected", "evidence", "url"].some(f => String(old[f] ?? "") !== String(was[f] ?? ""))) throw {msg: "Esta influencia cambió desde que abriste la página. Recarga antes de editarla."};
    const now = [+byName.get(low(c.target_director)).id, c.t.id, titleOf(c.t, c.target_movie.trim()), +byName.get(low(c.source_director)).id, c.s.id, titleOf(c.s, c.source_movie.trim()), parseInt(normType(c.type)), c.support, String(c.rejected) === "true", c.evidence.trim(), c.url.trim()];
    const put = v => q(`update relations set ${REL.map((f, k) => `${f} = ${lit(v[k])}`).join(", ")} where id = ${+c.edit} returning id`);
    if (!(await put(now)).length) throw {msg: "Esa influencia ya no existe. Cancela y recarga la página."};
    if (ed === c) ed = null;
    toast(`Cambios guardados: ${c.source_director} → ${c.target_director}`, async () => {
      try { await put(REL.map(f => old[f])); await loadRels(); cands.forEach(check); draw(); drawCands() }
      catch (e) { say(`No se deshizo: ${why(e)}.`, "err") }
    });
    await loadRels().catch(() => say("El cambio se guardó, pero no pude actualizar la lista. Recarga la página.", "warn"));
  } catch (e) { c.msg = e?.msg || `No pude confirmar el cambio: ${why(e)}. Puedes reintentar.` }
  c.busy = false; cands.forEach(check); draw(); drawCands();
}
const FIELDS = [["source_director", "Influye", "dirs"], ["target_director", "Recibe", "dirs"], ["source_movie", "Película que influye", "movs"], ["target_movie", "Película donde se ve", "movs"]];
function candHtml(c) {
  const who = `${esc(c.source_director || "¿Quién?")} → ${esc(c.target_director || "¿A quién?")}`;
  const quote = `${c.evidence ? `<p class="quote">${esc(c.evidence)}</p>` : ""}${link(c.url)}`;
  if (c.done) return `<div class="h"><strong>${who}</strong><button data-undo ${c.busy ? "disabled" : ""}>Deshacer</button></div><p>${esc(c.source_movie || "sin película")} → ${esc(c.target_movie || "sin película")}</p><p class="type">${esc(c.type)}</p><p>${badge({...c, rejected: String(c.rejected) === "true"})}</p>${quote}<p class="ok">Influencia guardada.</p>${c.msg ? `<p class="err">${esc(c.msg)}</p>` : ""}`;
  return `<div class="h"><strong>${who}</strong><button data-rm>Quitar</button></div>
${quote}
${formHtml(c)}
${pickHtml(c, c.s, "source_movie")}${pickHtml(c, c.t, "target_movie")}
${c.e.map(x => `<p class="err">${esc(x)}</p>`).join("")}${c.w.map(x => `<p class="warn">${esc(x)}</p>`).join("")}${c.msg ? `<p class="err">${esc(c.msg)}</p>` : ""}
<div class="acts">${addHtml(c)}<button class="main" id="c${c.n}-save" data-save ${c.e.length || c.busy ? "disabled" : ""}>${c.busy ? "Guardando…" : "Guardar influencia"}</button></div>`;
}
function drawCands() {
  $("cands").hidden = !cands.some(mine) && !$("cMsg").textContent;
  $("cL").innerHTML = cands.filter(mine).map(c => `<div class="cand" data-n="${c.n}">${candHtml(c)}</div>`).join("");
  tally();
}
function redrawCand(c) {
  const el = $("cL").querySelector(`[data-n="${c.n}"]`), id = document.activeElement?.id;
  check(c);
  el.innerHTML = candHtml(c); if (id && el.querySelector("#" + CSS.escape(id))) $(id).focus();
  tally();
}
const findings = () => cur ? cands.filter(c => mine(c) && c.origin === "web" && !c.noted && c.points.length && low(c.target_director) === low(cur.name)) : [];
function tally() {
  const n = cands.filter(c => mine(c) && !c.done).length, f = findings().length;
  $("cT").textContent = `Por revisar (${n})`;
  $("drop").hidden = !cands.some(mine);
  $("toText").hidden = !f;
  $("toText").textContent = f === 1 ? "Guardar el hallazgo en el consolidado" : `Guardar los ${f} hallazgos en el consolidado`;
  // Una investigación cuesta: la lista sobrevive a una recarga.
  try { localStorage.setItem("cands", JSON.stringify({seq, cands: cands.map(({t, s, e, w, add, busy, msg, ...c}) => c)})) } catch {}
}
const candOf = el => el.closest("[data-ed]") ? ed : cands.find(c => c.n === +el.closest(".cand")?.dataset.n);
const onChange = e => {
  const c = candOf(e.target), t = e.target;
  if (!c) return;
  if (t.dataset.pick) c[t.dataset.pick + "_id"] = t.value;
  else {
    c[t.dataset.f] = t.value; c.inferred = c.inferred.filter(f => f !== t.dataset.f);
    if (t.dataset.f.startsWith("source")) delete c.source_movie_id;
    if (t.dataset.f === "source_director" && !splitDuo(c.credit).some(n => low(n) === low(t.value))) c.credit = "";
    if (t.dataset.f.startsWith("target")) delete c.target_movie_id;
  }
  // El foco pasa al control siguiente antes de redibujar.
  setTimeout(() => { if (c === ed) redrawEd(); else if (cands.includes(c)) redrawCand(c) });
};
const onFocus = e => {
  const c = candOf(e.target), f = e.target.dataset.f;
  if (!c || !/movie/.test(f || "")) return;
  const d = low(c[f.replace("movie", "director")]);
  $("movs").innerHTML = d ? movies.filter(m => low(m.director).includes(d)).map(m => `<option value="${esc(titled(m))}">`).join("") : "";
};
const titled = m => (titles.get(low(m.title)) || []).length > 1 && m.year ? `${m.title} (${m.year})` : m.title;
const onClick = async e => {
  const c = candOf(e.target), b = e.target.closest("button");
  if (!c || !b) return;
  if ("edsave" in b.dataset) return saveEd();
  if ("edcancel" in b.dataset) { ed = null; return drawRels() }
  if ("save" in b.dataset) return saveCand(c);
  if ("undo" in b.dataset) return undoCand(c);
  if ("rm" in b.dataset) { cands = cands.filter(x => x !== c); drawCands(); return drawList() }
  if (b.dataset.add) {
    b.disabled = true;
    const name = b.dataset.add;
    try {
      await q(`insert into directors (name) values (${lit(name)}) on conflict (lower(name)) do update set listed = true returning id`);
      await loadDirs(); dirList();
      cands.forEach(check); drawCands(); draw();
    } catch (x) { b.disabled = false; const t = "No se agregó: " + why(x) + "."; if (c === ed) { ed.msg = t; redrawEd() } else { $("cMsg").textContent = t; $("cMsg").className = "msg err" } }
  }
};
for (const id of ["cL", "inL", "outL"]) { $(id).addEventListener("change", onChange); $(id).addEventListener("focusin", onFocus); $(id).addEventListener("click", onClick) }
$("drop").onclick = () => { const old = cands.filter(mine); cands = cands.filter(c => !mine(c)); $("cMsg").textContent = ""; drawCands(); drawList(); toast("Lista cerrada", () => { cands = [...old, ...cands].sort((a, b) => a.n - b.n); drawCands(); drawList() }) };
$("manual").onclick = () => { addCands([{}], "manual", cur); $(`c${seq}-source_director`)?.focus() };
// Se guarda el título como está en el catálogo, sin el año que a veces agrega Claude.
const titleOf = (r, name) => r.state === "ok" ? r.list[0].title : name;
async function saveCand(c) {
  check(c);
  // Lo recién escrito se revisa antes de guardar; si algo falta, la ficha lo dice.
  if (c.busy || c.done || c.e.length) return redrawCand(c);
  c.busy = true; c.msg = ""; redrawCand(c);
  try {
    const row = [+byName.get(low(c.target_director)).id, lit(c.t.id), lit(titleOf(c.t, c.target_movie)), +byName.get(low(c.source_director)).id, lit(c.s.id), lit(titleOf(c.s, c.source_movie)), parseInt(normType(c.type)) || "null", lit(c.support), String(c.rejected) === "true", lit([c.evidence, c.inferred.length && `[inferred: ${c.inferred.map(f => c[f]).join(", ")}]`].filter(Boolean).join("\n")), lit(c.url), lit(c.origin)];
    const [n] = await q(`insert into relations (target_director_id, target_movie_id, target_movie, source_director_id, source_movie_id, source_movie, type_id, support, rejected, evidence, url, origin) values (${row}) on conflict do nothing returning id`);
    if (n) c.done = +n.id;
    await loadRels().catch(() => {});
    if (!n) c.msg = "Esa influencia ya estaba cargada.";
  } catch (e) { c.msg = `No pude confirmar el guardado: ${why(e)}. Si reintentas, no se duplica.` }
  c.busy = false; draw(); cands.includes(c) && drawCands();
}
async function undoCand(c) {
  if (c.busy) return;
  c.busy = true; c.msg = ""; redrawCand(c);
  try { await q(`delete from relations where id = ${+c.done} returning id`); c.done = 0; await loadRels().catch(() => {}) }
  catch (e) { c.msg = `No se deshizo: ${why(e)}.` }
  c.busy = false; cands.filter(o => !o.done).forEach(check); draw(); cands.includes(c) && drawCands();
}
// Formato de los consolidados: "N Director — Tipo(s)", y un punto por línea.
const HEAD = /^([\s#*_]*)(\d+)(\s*⚑?\s+(?:—\s+)?)(\S.*?)(\s+—\s*)(.*)$/;
const STOP = /^\s*(#|\[|---|={3}|(sources?|fuentes?|notas?|notes?|pendientes?|resumen|total)\b[^—]*:?\s*$)/i;
const TYPE = String.raw`(?:\d\s*-\s*)?(?:Narrative|Technical|General|Formative|Specific|Favou?rite|Conscious|Critical)(?:\s+(?:influence|reference|director|movie|rejection|analysis))?`;
const TYPES = new RegExp(`^(Tipo\\s+)?(${TYPE}(?:\\s*/\\s*${TYPE})*)`, "i");
const word = t => t.replace(/^\d\s*-\s*/, "").slice(0, 4).toLowerCase();
const rank = t => HIERARCHY.findIndex(h => word(h) === word(t));
// Un encabezado es de este director si trae su nombre completo, o solo el apellido cuando no hay otro con ese apellido.
function sameName(head, name) {
  const h = plain(head.replace(/\(.*?\)|⚑/g, " ")), n = plain(name), duo = splitDuo(n);
  if (duo.length > 1) { const p = splitDuo(h); return p.length === duo.length && duo.every(x => p.some(y => y.split(" ").at(-1) === x.split(" ").at(-1))) }
  return h === n || (h.length > 3 && n.endsWith(" " + h) && [...dirs.values()].filter(d => plain(d.name) === h || plain(d.name).endsWith(" " + h)).length === 1);
}
function addTypes(rest, news) {
  const m = rest.match(TYPES);
  if (!m) return /^\[TIPO PENDIENTE/i.test(rest) && news.length ? `${news.join("/")}/${rest}` : null;
  const sep = /\s\/\s/.test(m[2]) ? " / " : "/", l = m[2].split(/\s*\/\s*/), num = /^\d/.test(l[0]);
  for (const t of news) {
    if (l.some(o => word(o) === word(t))) continue;
    const at = l.findIndex(o => rank(o) > rank(t)), full = num ? types.find(x => word(x.type) === word(t))?.type || t : t;
    l.splice(at < 0 ? l.length : at, 0, full);
  }
  return (m[1] || "") + l.join(sep) + rest.slice(m[0].length);
}
// Devuelve el texto con los hallazgos dentro del bloque de cada director; quien no tenga bloque recibe uno nuevo. Nunca quita ni mueve líneas.
function merge(text, l) {
  const seen = plain(text), by = new Map(), fresh = [];
  for (const c of l) { const k = c.credit || c.source_director; by.set(k, [...by.get(k) || [], c]) }
  const lines = isNa(text) || !text.trim() ? [] : text.trimEnd().split("\n");
  const isHead = x => { const m = x.match(HEAD); return m && (TYPES.test(m[6]) || /^\[TIPO/i.test(m[6]) || /(influence|director|movie|reference|rejection|analysis)\b/i.test(m[6])) ? m : null };
  for (const [name, x] of by) {
    // Lo propuesto por Claude no se anota como declarado.
    const rows = [...new Set(x.flatMap(c => c.points.filter(p => !p.text || !seen.includes(plain(p.text))).map(p => `${!c.source_movie || c.inferred.includes("source_movie") ? "(general)" : c.source_movie} — ${[p.text, p.source || p.url].filter(Boolean).join(" — ")}${c.target_movie && !c.inferred.includes("target_movie") ? ` [${c.target_movie}]` : ""}${c.sure ? "" : " ⚑ unverified source"}`.replace(/\s*\n\s*/g, " "))))];
    if (!rows.length) continue;
    const has = new Set(x.map(c => c.type.replace(/^\d+-/, ""))), news = HIERARCHY.filter(h => has.has(h));
    let at = -1, head;
    for (let k = 0; k < lines.length && at < 0; k++) {
      const m = isHead(lines[k]);
      if (m && name && sameName(m[4], name)) { const t = addTypes(m[6], news); if (t !== null) { at = k; head = m[1] + (+m[2] + rows.length) + m[3] + m[4] + m[5] + t } }
    }
    if (at < 0) { fresh.push({n: rows.length, text: `${rows.length} ${name || "[DIRECTOR PENDIENTE ⚑]"} — ${news.join("/") || "[TIPO PENDIENTE ⚑]"}\n${rows.map(r => "- " + r).join("\n")}`}); continue }
    const cr = lines[at].endsWith("\r") ? "\r" : "";
    let end = at + 1, last = at, mark = null, bullet = false;
    for (; end < lines.length && !isHead(lines[end]) && !STOP.test(lines[end]); end++) {
      const b = lines[end].match(/^\s*[-•*–]\s+/);
      if (b) { mark = b[0]; last = end; bullet = true }
      else if (!lines[end].trim()) bullet = false;
      else if (bullet || mark === null) last = end;
    }
    lines[at] = head;
    lines.splice(last + 1, 0, ...rows.map(r => (mark ?? (last > at ? "" : "- ")) + r + cr));
  }
  if (!fresh.length) return lines.join("\n");
  const add = fresh.sort((a, b) => b.n - a.n).map(b => b.text).join("\n\n");
  // Los bloques nuevos van tras el último bloque, antes de las notas o fuentes finales.
  let k = lines.findLastIndex(isHead), end = lines.length;
  if (k >= 0) { const z = lines.findIndex((x, n) => n > k && /^\s*(-{3,}\s*$|={3}|(sources?|fuentes?|notes?|notas?)\b[^—]*:?\s*$)/i.test(x)); if (z > 0) end = z }
  return [lines.slice(0, end).join("\n").trimEnd(), add, lines.slice(end).join("\n")].filter(Boolean).join("\n\n");
}
async function append(d, l) {
  const note = (t, c) => { if (cur === d) { $("cMsg").textContent = t; $("cMsg").className = "msg " + c; $("cands").hidden = false } else if (c === "err") say(`${d.name}: ${t}`, c) };
  const show = (now, fix) => {
    const old = cur === d ? saved : null;
    if (drafts[d.id] !== undefined) drafts[d.id] = fix(drafts[d.id]);
    if (cur === d && !$("text").disabled) { const v = $("text").value; saved = now; $("text").value = v === old ? now : fix(v); keepDraft() }
    has[d.id] = !!now && !isNa(now); d.nd = isNa(now); drawList();
  };
  note("Guardando los hallazgos en el consolidado…", ""); $("save").disabled = $("toText").disabled = true;
  try {
    const [row] = await q(`select coalesce(detail, '') as detail, detail_unavailable as nd from directors where id = ${+d.id}`);
    let full = merge(row.detail, l);
    const news = full !== row.detail.trimEnd();
    if (news) {
      if (full.length > 100000) return note("El consolidado llegó a su máximo de 100.000 caracteres, así que no agregué los hallazgos.", "err");
      // Si alguien lo cambió entre la lectura y esto, no se guarda nada encima.
      const n = await q(`update directors set detail = ordenar_consolidado(${lit(full)}), detail_unavailable = false where id = ${+d.id} and coalesce(detail, '') = coalesce(${lit(row.detail)}, '') returning id, detail`);
      if (!n.length) return note("El consolidado cambió mientras guardaba. Los hallazgos siguen aquí: usa el botón para reintentar.", "err");
      full = n[0].detail;
      const drafted = new Map();
      show(full, v => { const r = merge(v, l); drafted.set(r, v); return r });
      toast(`Hallazgos agregados al consolidado de ${d.name}`, async () => {
        try {
          const u = await q(`update directors set detail = ${row.detail ? lit(row.detail) : "null"}, detail_unavailable = ${!!row.nd} where id = ${+d.id} and detail = ${lit(full)} returning id`);
          if (!u.length) return note("El consolidado cambió después, así que no lo toqué. Puedes borrar lo agregado a mano.", "warn");
          l.forEach(c => c.noted = false);
          show(row.detail || (row.nd ? "n/a" : ""), v => drafted.get(v) ?? v);
          note("Saqué los hallazgos del consolidado.", ""); tally();
        } catch (e) { note(`No se deshizo: ${why(e)}.`, "err") }
      });
    }
    l.forEach(c => c.noted = true);
    note(news ? `Hallazgos guardados en el consolidado de ${d.name}.` : "Todo lo encontrado ya estaba en el consolidado.", "ok");
  } catch (e) { note(`No pude guardar los hallazgos en el consolidado: ${why(e)}. Siguen aquí: usa el botón para reintentar.`, "err") }
  finally { $("save").disabled = $("toText").disabled = false; tally() }
}
const saveFindings = () => { const l = findings(); if (l.length) return append(cur, l) };
$("toText").onclick = saveFindings;

// ── Claude ──
// Los criterios están en la base (tablas relation_types y guides), los mismos que usa la web.
const listOf = (tag, l) => `<${tag}>\n${l.join("\n") || "(none)"}\n</${tag}>`;
const filmsOf = d => movies.filter(m => (", " + low(m.director) + ",").includes(", " + low(d.name) + ","));
const context = (d, web) => `<criteria>
${guides.influencias || ""}${web ? "\n\n" + (guides.investigar || "") : ""}
</criteria>
${listOf("types", types.map(t => `${t.type.replace(/^\d+-/, "")}: ${t.desc}`))}
${listOf("subject_filmography", filmsOf(d).map(m => `${m.title} (${m.year})`))}
${listOf("already_loaded", [...got(d), ...rels.filter(r => low(r.target_director) !== low(d.name) && filmsOf(d).some(m => String(m.id) === String(r.target_movie_id)))].map(r => `${r.source_director} | ${r.source_movie} | ${r.target_movie} | ${r.type.replace(/^\d+-/, "")}`))}
${listOf("already_proposed", cands.filter(c => c.owner === d.id && !c.done).map(c => `${c.source_director} | ${c.source_movie} | ${c.target_movie}`))}`;
const FORMAT = web => `Answer with a JSON array only, empty if there is nothing, ${web ? "strongest evidence first" : "in the order of the notes' blocks"}:
[{"target_director":"","target_movie":"","source_director":"","source_movie":"","type":"General influence","support":"declared","rejected":false,"inferred":[],"flag":"","points":[{"text":"","source":"Outlet year"${web ? `,"url":"https://..."` : ""}}]}]
- "source_*" is who influences; "target_*" is who receives the influence.
- "inferred": "target_movie" and/or "source_movie" when you proposed that film and the source does not declare it.
- "support": "declared", "inferred" or "critical", as defined in the criteria. Use "inferred" whenever "inferred" is not empty, unless only a critic says it.
- "flag": the doubt the user must settle, in Spanish, or "".
- "points": one per point as defined in the criteria, each a short quote or description in English.${web ? " The url must be the exact page you saw in your search results." : ""}
- Co-directed films: if the influencing film has two directors, write both in "source_director" as "A & B"; the page keeps one. In "target_director" give only the director asked about.
- Never give the director asked about as their own influence, and skip nods to their own earlier work.
- Skip pairs already loaded or already proposed, also those loaded on a co-director of the same film.`;
const extractPrompt = (d, text) => `Extract from the notes the film influences on ${d.name}, applying the criteria. Use only what the notes support, nothing you know from elsewhere, except the films you propose as inferred.
Return at most ${BATCH} influences that are not already loaded or proposed, following the notes' blocks: each block is one influencing director, headed "N Director — Type", and N is how much evidence there is.
- Go from the highest N to the lowest and return one influence per block, its best documented film, before a second one from any block. Skip a block only if all it supports is already loaded or proposed.
- Never skip or postpone a block because its quotes do not name a film by ${d.name}: propose the most fitting one from the filmography and mark "target_movie" as inferred. The same goes for quotes tied to a film that is not in the filmography.
- Within a block, prefer declared influences to posters, clips and passing mentions.
Give each influence 1 or 2 points, each under 25 words.

${FORMAT(false)}

${context(d)}
<notes>
${text}
</notes>`;
// Cuántas buscar: tres por cada película vista, con tope de 12 por tanda. Se puede cambiar, también con el cupo lleno.
const PER_FILM = 3, BATCH = 12;
const loadedOn = (d, m) => got(d).filter(r => String(r.target_movie_id) === String(m.id)).length;
// Primero las vistas con menos influencias cargadas: así cada tanda sigue donde quedó la anterior.
const seenOf = d => filmsOf(d).filter(m => m.seen).sort((a, b) => loadedOn(d, a) - loadedOn(d, b) || b.rating - a.rating);
let asked = "";
function askLabel() {
  if (!cur) return;
  const left = room(cur), seen = seenOf(cur).length, want = Math.max(1, seen) * PER_FILM;
  if (asked !== cur.id) { asked = cur.id; $("clue").value = ""; $("howMany").value = Math.min(BATCH, want) }
  depthLabel();
  $("research").textContent = left > 0 ? "Investigar en la web" : "Buscar influencias extra";
  $("left").textContent = `${seen ? `Tres por cada película vista (${seen})${want > BATCH ? `, en tandas de ${BATCH}` : ""}.` : "No has visto películas suyas: parte en tres."} ${left > 0 ? `Le ${left === 1 ? "falta 1" : `faltan ${left}`} para su máximo estimado.` : "Ya llegó a su máximo estimado, pero puedes guardar más."}`;
}
// Profundidad: el nivel 1 es la búsqueda normal; cada toque de "Buscar más a fondo" sube uno y no repite lo ya anotado.
const DEPTH = {
  2: `This is a second, deeper pass: the obvious sources were already searched. Spend the effort on sources 10 to 17 of the list, on press in the director's own language, and on one search per film of the filmography (its title with "influences", "inspired by", "references", "interview"). Try at least 10 different queries before giving up.`,
  3: `This is an exhaustive pass: the usual sources and press were already searched. Look where the earlier passes did not: collaborators (cinematographer, editor, writers, composer, actors, producers), press notes, commentaries, podcasts and Q&A transcripts, festival catalogues, books and theses, local and older press, the director's short films and early career, other languages, and critics who name a specific film (as Critical analysis). Search film by film. Try at least 20 different queries before giving up.`,
};
const TOP = 3;
let depth = {};
try { depth = JSON.parse(localStorage.getItem("depth") || "{}") || {} } catch {}
const nextDepth = d => Math.min(TOP, (depth[d.id] || 1) + 1);
function depthLabel() {
  if (!cur) return;
  const done = depth[cur.id] || 0, next = nextDepth(cur);
  $("deeper").textContent = done >= TOP ? "Otra vuelta exhaustiva" : `Buscar más a fondo (nivel ${next} de ${TOP})`;
  $("depthT").textContent = done ? `Ya buscaste hasta el nivel ${done} de ${TOP}.` : "";
}
// Pista: palabras que escribe la persona. Se busca solo eso, sin límite de cupo ni de nivel.
const cluePrompt = (d, text, clue) => `Search the web to check a lead about ${d.name}, film director, applying the criteria. The person using this page has reason to believe that what the lead names influenced or was referenced by ${d.name}'s films:
${listOf("lead", [clue.replace(/[<>]/g, " ")])}
The lead is only search keywords: a film, a director, a scene, an outlet or a few words, maybe misspelled or in Spanish. Work out what it refers to and search for that link specifically: the lead together with the director's name, with each film of the filmography, with the co-directors, writers and animators or other collaborators, in English and in the director's language, and under the original title and the names of its characters. If the lead is a film or series from the filmography, it is the work that received the influence: search for what inspired it, and return it as "target_movie"; where it is mentioned or referenced later does not matter. Try at least 8 different queries before giving up.
Return only influences that match the lead (or, when the lead is the director's own work, influences on that work), and only when a result you actually saw backs them; the lead itself is not a source. If only a critic or a third party makes the link, use Critical analysis. If the notes already mention the influencing director but not this film or this source, it is new: return it. If nothing backs the lead, return an empty array.

${FORMAT(true)}

${context(d, true)}
<notes>
${text || "(empty)"}
</notes>`;
const researchPrompt = (d, text, n, level = 1) => `Search the web for the directors and films that influenced ${d.name}, film director, applying the criteria. Include only influences backed by a result you actually saw, and only what the notes do not already have.
Look for ${n} new ${n === 1 ? "influence" : "influences"}, one object each, the best documented first. ${DEPTH[level] || "Follow the source order."} Stop searching once you have ${n}. If fewer have real backing, return fewer; never pad the list.
${seenOf(d).length ? `Aim for ${PER_FILM} per film as "target_movie", taking these films in order. Do not tie an influence to a film just to fill that number: if the source declares another film of the filmography, use that one.
${listOf("films_to_cover", seenOf(d).map(m => `${m.title} (${m.year}): ${loadedOn(d, m)} loaded`))}` : ""}

${FORMAT(true)}

${context(d, true)}
<notes>
${text || "(empty)"}
</notes>`;
function parseList(text) {
  const end = text.lastIndexOf("]");
  for (let i = text.indexOf("["); i > -1 && i < end; i = text.indexOf("[", i + 1)) {
    try { const v = JSON.parse(text.slice(i, end + 1)); if (Array.isArray(v) && v.every(x => x?.source_director) && (v.length || !text.includes('"source_director"'))) return v } catch {}
  }
  return rescue(text);
}
// Respuesta cortada a la mitad: se aprovechan los objetos que alcanzaron a llegar completos.
function rescue(text) {
  const out = []; let from = -1, depth = 0, str = false, skip = false;
  for (let i = Math.max(text.search(/\[\s*\{/), 0); i < text.length; i++) {
    const c = text[i];
    if (skip) { skip = false; continue }
    if (str) { if (c === "\\") skip = true; else if (c === '"') str = false; continue }
    if (c === '"') str = depth > 0;
    else if (c === "{") { if (!depth++) from = i }
    else if (c === "}" && depth && !--depth) try { const o = JSON.parse(text.slice(from, i + 1)); if (o.source_director) out.push(o) } catch {}
  }
  return out.length ? out : null;
}
const SAMPLE_ERR = {rate_limited: "Llegaste al límite de uso por ahora. Espera un rato y prueba de nuevo.", refused: "Claude no quiso responder esto.", session_expired: "Tu sesión venció. Vuelve a entrar a Claude.", prompt_too_large: "El consolidado es demasiado largo para una sola consulta."};
async function ask(web, level = 1, clue = "") {
  const d = cur, text = isNa($("text").value) ? "" : $("text").value.trim();
  if (!web && !text) return say("El consolidado está vacío. Escríbelo o investiga en la web primero.", "warn");
  ctl = new AbortController(); busy(true);
  const t0 = Date.now(), verb = clue ? `Claude está buscando "${clue}" en ` : web ? `Claude está investigando${level > 1 ? ` a fondo (nivel ${level})` : ""} a ` : "Claude está leyendo el consolidado de ";
  const tick = () => say(`${verb}${d.name}… ${Math.round((Date.now() - t0) / 1000)} s`);
  tick(); const timer = setInterval(tick, 1000);
  try {
    const r = await sample(clue ? cluePrompt(d, text, clue) : web ? researchPrompt(d, text, +$("howMany").value, level) : extractPrompt(d, text), {signal: ctl.signal, cache: false, ...web ? {webSearch: true} : {}, ...level >= TOP ? {modelTier: "complex"} : {}});
    clearInterval(timer);
    const list = parseList(r.text);
    if (web && list && !clue) { depth[d.id] = Math.max(level, depth[d.id] || 0); try { localStorage.setItem("depth", JSON.stringify(depth)) } catch {} depthLabel() }
    if (!list) say(r.truncated ? "La respuesta quedó cortada antes de la primera propuesta. Toca el botón de nuevo." : "La respuesta no vino en el formato esperado. Prueba de nuevo.", "err");
    else if (!list.length) {
      if (clue) say(`No encontré una fuente que una "${clue}" con ${d.name}. Prueba con otras palabras o el título original. Si tienes la fuente, usa "Agregar a mano".`);
      else if (web && !text && !got(d).length) await markNa(d);
      else say(`Sin influencias nuevas con respaldo para ${d.name}.${web && level < TOP ? " Puedes buscar más a fondo." : ""}`);
    }
    else {
      const urls = new Set((r.sources || []).map(s => norm(s.url)));
      if (web) for (const i of list) i.sure = pointsOf(i).every(p => urls.has(norm(p.url)));
      const from = seq; if (cur === d) $("cMsg").textContent = ""; addCands(list, web ? "web" : "claude", d);
      say(`${list.length} ${list.length === 1 ? "propuesta" : "propuestas"} para ${d.name}. ${cur === d ? "Guarda cada una con su botón." : "Elígelo en la lista para verlas."}${r.truncated ? " La respuesta llegó cortada, así que pueden faltar: toca de nuevo para las demás." : !web && list.length >= BATCH ? " Van de a 12: toca de nuevo para las siguientes." : ""}`, "ok");
      if (cur === d) $("cands").scrollIntoView({behavior: "smooth"});
      if (web) await append(d, cands.filter(c => c.n > from && c.points.length));
    }
  } catch (e) {
    if (e?.code === "cancelled") say("Consulta detenida.");
    else if (["not_granted", "sampling_disabled", "not_declared", "capability_disabled"].includes(e?.code)) { sample = null; say("Esta página no tiene permiso para usar Claude. Recárgala y acepta el permiso para activarlo.", "err") }
    else say(SAMPLE_ERR[e?.code] || "Claude no pudo responder. Prueba de nuevo.", "err");
  }
  clearInterval(timer); ctl = null; busy(false);
}
// Solo si el consolidado sigue vacío en la base y en pantalla: nunca reemplaza un texto.
async function markNa(d) {
  if (drafts[d.id]?.trim() && !isNa(drafts[d.id])) return say(`Sin influencias con respaldo para ${d.name}. No toqué tu borrador.`);
  try {
    const r = await q(`update directors set detail = null, detail_unavailable = true where id = ${+d.id} and coalesce(detail, '') = '' returning id`);
    if (!r.length) return say(`Sin influencias con respaldo para ${d.name}. Ya tenía consolidado, así que no lo toqué.`);
    d.nd = true; has[d.id] = false;
    if (cur === d) { saved = "n/a"; if (!$("text").value.trim()) $("text").value = "n/a"; keepDraft() }
    drawList();
    say(`Claude no encontró influencias con respaldo para ${d.name}. Guardé "n/a" (sin información) en su consolidado.${(depth[d.id] || 1) < TOP ? " Todavía puedes buscar más a fondo: si aparece algo, lo reemplaza." : ""}`, "ok");
  } catch (e) { say(`Sin influencias con respaldo para ${d.name}, pero no pude marcarlo sin información: ${why(e)}.`, "err") }
}
const norm = u => String(u || "").replace(/^https?:\/\/(www\.)?/, "").replace(/[?#].*$/, "").replace(/\/$/, "").toLowerCase();
function busy(b) { $("extract").disabled = $("research").disabled = $("deeper").disabled = $("clueGo").disabled = b || !sample; $("stop").hidden = !b }
$("extract").onclick = () => ask(false);
$("research").onclick = () => ask(true);
$("deeper").onclick = () => ask(true, nextDepth(cur));
$("clueF").onsubmit = e => {
  e.preventDefault();
  const c = $("clue").value.replace(/\s+/g, " ").trim();
  if (!c) return $("clue").focus();
  if (!$("clueGo").disabled) ask(true, 1, c);
};
$("stop").onclick = () => ctl?.abort();

// ── Eventos ──
const refilter = () => { limit = PAGE; $("list").scrollTop = 0; drawBars(); drawList() };
FILTERS.forEach(f => $(f).addEventListener("input", refilter));
$("bars").onclick = e => {
  const y = +e.target.closest("button")?.dataset.y; if (!y) return;
  if (dec) $("fYear").value = +$("fYear").value === y ? "" : y; else dec = y;
  refilter();
  $("bars").querySelector(`[data-y="${y}"]`)?.focus();
};
$("decs").onclick = () => { dec = 0; $("fYear").value = ""; refilter() };
$("yPrev").onclick = () => stepYear(-1);
$("yNext").onclick = () => stepYear(1);
$("clear").onclick = () => { dec = 0; FILTERS.forEach(f => $(f).tagName === "SELECT" ? $(f).selectedIndex = 0 : $(f).value = ""); refilter() };
// Buscador: mira a todos los directores, sin importar los filtros puestos.
function findDirs(text) {
  const w = plain(text).split(/\s+/).filter(Boolean);
  if (!w.length) return [];
  const rank = n => n === w.join(" ") ? 0 : n.split(/[\s-]+/).pop().startsWith(w[0]) ? 1 : n.startsWith(w[0]) ? 2 : (" " + n).includes(" " + w[0]) ? 3 : 4;
  return [...dirs.values()].map(d => ({d, n: plain(d.name)})).filter(x => w.every(t => x.n.includes(t)))
    .sort((a, b) => rank(a.n) - rank(b.n) || b.d.max - a.d.max || a.n.localeCompare(b.n)).map(x => x.d);
}
function drawHits() {
  const t = $("find").value.trim(), l = findDirs(t);
  $("hits").innerHTML = !t ? "" : !ready ? `<p class="mut" style="padding:12px">Cargando directores…</p>` : l.slice(0, 8).map(d =>
    `<button class="row" data-id="${esc(d.id)}"><strong>${esc(d.name)}</strong><span class="mut">${esc([d.years[0] || "sin año", has[d.id] ? "con consolidado" : d.nd ? "sin información" : "", `recibió ${got(d).length}`, `influyó ${gave(d).length}`].filter(Boolean).join(" · "))}</span></button>`).join("")
    + (l.length > 8 ? `<p class="mut" style="padding:10px 12px">Hay ${l.length - 8} más. Escribe algo más para acotar.</p>` : l.length ? "" : `<p class="mut" style="padding:12px">No hay ningún director con ese nombre en tu lista.</p>`);
}
function pickHit(id) {
  const d = dirs.get(id); if (!d) return;
  $("find").value = ""; drawHits(); $("find").blur(); open(d);
}
$("find").oninput = drawHits;
$("find").onkeydown = e => { if (e.key === "Enter") pickHit($("hits").querySelector(".row")?.dataset.id) };
$("hits").onclick = e => pickHit(e.target.closest(".row")?.dataset.id);
$("list").onclick = e => {
  if (e.target.id === "more") { limit += PAGE; const t = $("list").scrollTop; drawList(); return void ($("list").scrollTop = t) }
  const d = dirs.get(e.target.closest(".row")?.dataset.id); if (d) open(d);
};
$("dir").addEventListener("click", e => {
  const t = e.target;
  if (t.dataset.edit) startEdit(t.dataset.edit);
  if (t.dataset.del) remove(t.dataset.del);
  if (t.dataset.open) { const d = byName.get(low(t.dataset.open)); if (d) open(d) }
});
$("text").addEventListener("input", keepDraft);
function dirList() { $("dirs").innerHTML = [...dirs.values()].map(d => `<option value="${esc(d.name)}">`).join("") }

// ── Arranque ──
async function start(old) {
  busy(false);
  claude.use("sample").then(async s => {
    sample = s; busy(!!ctl);
    if (!s) { $("extract").hidden = true; return }
    const l = await s.limits().catch(() => null); $("research").hidden = $("deeper").hidden = $("many").hidden = !l?.webSearch;
  });
  mcp = await claude.use("mcp");
  if (!mcp) return void ($("sum").textContent = "Falta el permiso para usar Supabase. Recarga la página y acéptalo.");
  $("sum").textContent = "Leyendo Supabase…";
  try {
    let g;
    [, , movies, types, g] = await Promise.all([loadDirs(), loadRels(),
      q("select id, title, year, coalesce(director, '') as director, rating is not null as seen, coalesce(rating, 0)::float8 as rating from movies"),
      q(`select name as type, coalesce(description, '') as "desc" from relation_types order by id`),
      q("select id, body from guides")]);
    guides = Object.fromEntries(g.map(x => [x.id, x.body]));
  } catch (e) {
    return void ($("sum").textContent = "No pude leer Supabase: " + why(e) + ". Recarga la página para reintentar.");
  }
  for (const m of movies) { const k = low(m.title); titles.has(k) ? titles.get(k).push(m) : titles.set(k, [m]); movieIds.set(String(m.id), m) }
  ready = true;
  [...new Set([...dirs.values()].flatMap(countries))].sort().forEach(c => $("fCountry").add(new Option(c, c)));
  if (old?.f?.length === FILTERS.length) FILTERS.forEach((f, i) => $(f).value = old.f[i]);
  dirList(); draw();
  if (!old?.cands) try { old = {...old, ...JSON.parse(localStorage.getItem("cands") || "{}")} } catch {}
  if (old?.cands?.length) { cands = old.cands.map(c => ({inferred: [], flag: "", points: pointsOf(c), support: c.inferred?.length ? "inferred" : "declared", rejected: false, ...c})); seq = old.seq; for (const c of cands) c.owner ??= byName.get(low(c.target_director))?.id; for (const c of cands) if (c.done && !rels.some(r => +r.id === c.done)) c.done = 0; cands.forEach(c => { c.busy = false; check(c) }); drawCands(); drawList() }
  if (old?.cur && dirs.has(old.cur)) open(dirs.get(old.cur), false);
}
const hot = window.claude?.hot;
hot?.snapshot?.(() => { keepDraft(); return {f: FILTERS.map(f => $(f).value), cur: cur?.id, cands, seq} });
if (!window.claude) $("sum").textContent = "Abre esta página en Claude para ver la base.";
else if (hot?.ready) hot.ready(start); else start(hot?.data);
}
