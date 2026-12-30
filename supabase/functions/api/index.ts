// Backend de MovieWorld: reemplaza al Apps Script de la Sheet con las mismas acciones y el mismo JSON.
// No usa JWT de Supabase: exige la clave de la app en el encabezado x-app-token (ver autorizado),
// salvo grafoPublico, y completarInfluencia y tmdbInterno (las llama la base con su propia clave).
// deno-lint-ignore-file no-explicit-any
import { sql, str } from "./db.ts";
import * as movies from "./movies.ts";
import { completar } from "./completar.ts";
import { publicGraph } from "./grafo.ts";
import * as relations from "./relations.ts";
import * as tmdb from "./tmdb.ts";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "x-app-token, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Max-Age": "86400",
};
const HEADERS = { ...CORS, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" };
const json = (o: unknown) => new Response(JSON.stringify(o), { headers: HEADERS });

// La primera vez, la clave se valida contra el Apps Script: así sirve la misma que ya está guardada en
// cada dispositivo. Queda su hash en app.acceso y Apps Script no se vuelve a consultar.
// Para cambiarla: update app.acceso set hash = extensions.crypt('clave nueva', extensions.gen_salt('bf', 10));
const OLD_BACKEND = "https://script.google.com/macros/s/AKfycbxj4NLejc7vBU17MyuJefuEA8YbjdP0czUNlGN6u96U_fYb1czZMkhUM2k_Y0gpBU0aQg/exec";
let known = "";

async function autorizado(token: string): Promise<boolean> {
  if (token.length < 6 || token.length > 200) return false;
  if (known && token === known) return true;
  const [row] = await sql`select hash = extensions.crypt(${token}, hash) as ok from app.acceso`;
  let ok = !!row?.ok;
  if (!row) {
    const r = await fetch(`${OLD_BACKEND}?action=tmdbSearch&query=&token=${encodeURIComponent(token)}`, { signal: AbortSignal.timeout(25000) });
    ok = (await r.json()).ok === true;
    if (ok) {
      await sql`insert into app.acceso (hash) values (extensions.crypt(${token}, extensions.gen_salt('bf', 10))) on conflict do nothing`;
    }
  }
  if (ok) known = token;
  else await new Promise((done) => setTimeout(done, 1000)); // frena los intentos a ciegas
  return ok;
}

async function get(p: any): Promise<unknown> {
  switch (p.action) {
    case "pull": return movies.pull();
    case "pullTitles": return movies.pullTitles();
    case "pullHistory": return movies.pullHistory();
    case "tmdbSearch": return { ok: true, results: await tmdb.search(str(p.query), str(p.kind)) };
    case "tmdbDetails": return { ok: true, ...(await tmdb.details(str(p.id))) };
    case "tmdbImages": return { ok: true, posters: str(p.id) ? await tmdb.posters(str(p.id)) : [] };
    case "fixTmdbMatch": return movies.fixTmdbMatch(p);
    case "setFields": return movies.setFields({ ...p, changes: JSON.parse(p.changes || "[]") });
    case "relationsMeta": return relations.meta();
    case "directorsList": return relations.directorsList();
    case "directorRelations": return relations.directorRelations(p.director);
    case "grafo": return relations.graph();
  }
  return { ok: false, error: `Acción desconocida: ${p.action || "(ninguna)"}` };
}

async function post(d: any, allowCreate: boolean): Promise<unknown> {
  const items = d.items || [];
  switch (d.type) {
    case undefined: return movies.saveItems(Array.isArray(d) ? d : [d], allowCreate);
    case "snapshot": return movies.snapshot(d);
    case "eloOps": return movies.eloOps(d.ops || []);
    case "pullElo": return movies.pullElo(d.opIds || []);
    case "setFieldsBatch": return movies.setFieldsBatch(items);
    case "deleteMovie": return movies.deleteMovie(d);
    case "tmdbMatchBatch": return { ok: true, results: await tmdb.matchBatch(items) };
    case "addShows": return movies.addShows(items);
    case "importSerializd": return { ok: true, done: true, offset: 0, total: 0, created: [], errors: [] }; // ya se importaron
    case "checkRelations": return relations.check(items);
    case "addRelations": return relations.add(items);
    case "updateRelation": return relations.update(d.item);
    case "deleteRelations": return relations.remove(items);
    case "setDirectorFields": return relations.setDirectorFields(items);
    case "addDirectors": return relations.addDirectors(items);
  }
  return { ok: false, error: `Tipo desconocido: ${d.type}` };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  try {
    const p = Object.fromEntries(new URL(req.url).searchParams);
    if (req.method === "GET" && p.action === "grafoPublico") {
      return new Response(await publicGraph(), { headers: { ...HEADERS, "Cache-Control": "public, max-age=60" } });
    }
    if (req.method === "POST" && (p.action === "completarInfluencia" || p.action === "tmdbInterno")) {
      const [ok] = await sql`select 1 from app.interno where clave = ${str(req.headers.get("x-interno"))}`;
      if (!ok) return json({ ok: false, error: "unauthorized" });
      const d = await req.json();
      return json(p.action === "tmdbInterno" ? { ok: true, results: await tmdb.byIds(d.ids || []) } : await completar(d.relation));
    }
    if (!(await autorizado(decodeURIComponent(str(req.headers.get("x-app-token")))))) {
      return json({ ok: false, error: "unauthorized", msg: "Clave de acceso inválida o ausente." });
    }
    const out = req.method === "POST" ? await post(await req.json(), p.allowCreate === "1") : await get(p);
    return out instanceof ReadableStream ? new Response(out, { headers: HEADERS }) : json(out);
  } catch (e) {
    console.error(e);
    return json({ ok: false, error: String((e as Error)?.message || e) });
  }
});
