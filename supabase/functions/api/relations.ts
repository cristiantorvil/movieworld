// Directores e influencias. "row" es el id de la relación o del director (antes era la fila de la Sheet).
// deno-lint-ignore-file no-explicit-any
import { sql, str, write } from "./db.ts";
import { directorId, dropUnused } from "./movies.ts";

const RELATIONS = `select r.id::int as row, t.name as target_director, coalesce(r.target_movie, '') as target_movie,
  s.name as source_director, coalesce(r.source_movie, '') as source_movie, coalesce(y.name, '') as type, r.support, r.rejected,
  coalesce(r.target_movie_id, '') as target_movie_id, coalesce(r.source_movie_id, '') as source_movie_id
  from relations r join directors t on t.id = r.target_director_id join directors s on s.id = r.source_director_id
  left join relation_types y on y.id = r.type_id`;

// Para la ficha de un director: además trae el resumen y el enlace (no van en el grafo).
const DETAILED = RELATIONS.replace("\n  from relations r", ",\n  coalesce(r.evidence, '') as evidence, coalesce(r.url, '') as url\n  from relations r");

export async function meta() {
  const types = await sql`select name as type, coalesce(description, '') as "desc" from relation_types order by id`;
  const directors = await sql`select name from directors where listed order by id`;
  const [guide] = await sql`select body from guides where id = 'influencias'`;
  return { ok: true, types, guide: guide?.body || "", directors: directors.map((d) => d.name) };
}

export async function directorsList() {
  const directors = await sql`
    select d.name, coalesce(d.country, '') as country, coalesce(d.movement, '') as movement,
      s.max_relations::int as max, s.relations_in::int as in, s.relations_out::int as out,
      coalesce(d.detail, '') <> '' as "hasDetail", coalesce(y.years, '{}') as years
    from directors d join director_stats s on s.id = d.id
    left join (select md.director_id, array_agg(distinct m.year order by m.year) as years
      from movie_directors md join movies m on m.id = md.movie_id where m.year > 1800 group by 1) y on y.director_id = d.id
    where d.listed order by d.id`;
  return { ok: true, directors };
}

export async function directorRelations(director: string) {
  const name = str(director);
  if (!name) return { ok: false, error: "falta director" };
  const [d] = await sql`select id::int as id, detail, movement, country, language from directors where listed and lower(name) = lower(${name})`;
  const rows = await sql.unsafe(`${DETAILED} where lower(t.name) = lower($1) or lower(s.name) = lower($1) order by r.id`, [name]);
  const movies = await sql`select m.id, m.title, m.year, m.rating::float8 as rating, m.poster_path
    from movies m join movie_directors md on md.movie_id = m.id join directors d on d.id = md.director_id
    where lower(d.name) = lower(${name}) order by m.year nulls last, m.title`;
  const low = name.toLowerCase();
  return {
    ok: true, movies, director: name, exists: !!d, row: d ? d.id : null, detail: d?.detail || "", movement: d?.movement || "",
    country: d?.country || "", language: d?.language || "",
    asTarget: rows.filter((r) => r.target_director.toLowerCase() === low),
    asSource: rows.filter((r) => r.source_director.toLowerCase() === low),
  };
}

// ── Revisión antes de guardar ──
function normType(types: any[], raw: unknown): string | null {
  const low = str(raw).toLowerCase();
  if (!low) return "";
  // Manda el nombre: la numeración cambió, y "5-Specific reference" no es el tipo 5 de hoy.
  const name = low.replace(/^\d+\s*[-.]?\s*/, "");
  const hit = types.find((t) => name ? t.name.toLowerCase().replace(/^\d+-/, "") === name : t.name.split("-")[0] === low.match(/^\d+/)?.[0]);
  return hit ? hit.name : null;
}

function resolveMovie(movies: any[], rawName: unknown, director: string, explicitId: unknown): any {
  if (str(explicitId)) {
    const hit = movies.find((m) => m.id === str(explicitId));
    return hit ? { state: "ok", id: hit.id, candidates: [hit] }
      : { state: "falta", id: "", candidates: [], error: `el id ${explicitId} no está en tus películas` };
  }
  const name = str(rawName);
  if (!name) return { state: "vacio", id: "", candidates: [] };
  const m = name.match(/^(.*)\s+\((\d{4})\)$/);
  const byTitle = (t: string) => movies.filter((x) => x.title.toLowerCase() === t.toLowerCase());
  let cands = byTitle(m ? m[1] : name);
  const narrow = (f: (x: any) => boolean) => {
    if (cands.length > 1) { const some = cands.filter(f); if (some.length) cands = some; }
  };
  if (m) narrow((x) => x.year === Number(m[2]));
  if (director) narrow((x) => x.director.toLowerCase().includes(director.toLowerCase()));
  if (!cands.length) return { state: "falta", id: "", candidates: [] };
  return { state: cands.length > 1 ? "ambiguo" : "ok", id: cands[0].id, candidates: cands };
}

// Quién lo dice. Si no viene, la base lo deduce (trigger respaldo_por_defecto).
const support = (v: unknown) => ["declared", "inferred", "critical"].includes(str(v)) ? str(v) : null;

const key = (o: any, tId: string, sId: string) => [
  str(o.target_director).toLowerCase(), tId ? "id:" + tId : str(o.target_movie).toLowerCase(),
  str(o.source_director).toLowerCase(), sId ? "id:" + sId : str(o.source_movie).toLowerCase(),
].join("|");

async function review(db: any, items: any[]) {
  const types = await db`select id, name from relation_types`;
  const dirs = new Map<string, string>((await db`select name from directors where listed`).map((d: any) => [d.name.toLowerCase(), d.name]));
  const movies = await db`select id, title, year, coalesce(director, '') as director from movies`;
  const existing = new Map<string, any[]>();
  for (const o of await db.unsafe(RELATIONS)) {
    const k = key(o, o.target_movie_id, o.source_movie_id);
    existing.set(k, [...(existing.get(k) || []), o]);
  }
  return items.map((raw, i) => {
    const it = raw || {};
    const td = str(it.target_director), sd = str(it.source_director);
    const r: any = { i, errors: [], warnings: [] };
    if (!td) r.errors.push("falta target_director");
    if (!sd) r.errors.push("falta source_director");
    if (td && td.toLowerCase() === sd.toLowerCase()) r.errors.push("el director se influye a sí mismo");
    r.type = normType(types, it.type);
    if (r.type === null) { r.errors.push(`tipo desconocido: "${it.type}"`); r.type = ""; }
    else if (!r.type) r.warnings.push("sin tipo");
    r.typeId = types.find((t: any) => t.name === r.type)?.id ?? null;
    for (const [side, d] of [["target", td], ["source", sd]]) {
      const known = dirs.get(d.toLowerCase());
      r[side + "Director"] = { name: known || d, exists: !!known };
      if (d && !known) r.warnings.push(`${d} no está en tus directores`);
      const res = r[side] = resolveMovie(movies, it[side + "_movie"], d, it[side + "_movie_id"]);
      if (res.error) r.errors.push(res.error);
      else if (res.state === "falta") r.warnings.push(`"${it[side + "_movie"]}" no está en tus películas: se buscará para agregarla a tu watchlist`);
      else if (res.state === "ambiguo") r.warnings.push(`"${it[side + "_movie"]}" está repetida: elige cuál`);
    }
    for (const dup of existing.get(key(it, r.target.id, r.source.id)) || []) {
      if (it.row && dup.row === Number(it.row)) continue; // es la misma que se está editando
      if (dup.type === r.type) { r.duplicateRow = dup.row; r.errors.push(`ya está cargada (n.º ${dup.row})`); }
      else r.warnings.push(`ya existe con tipo "${dup.type}" (n.º ${dup.row})`);
    }
    return r;
  });
}

export const check = async (items: any[]) => ({ ok: true, results: await review(sql, items) });

export const add = (items: any[]) => write(async (tx) => {
  const results: any[] = [];
  let added = 0;
  for (const r of await review(tx, items)) {
    const it = items[r.i] || {};
    if (r.errors.length) { results.push({ i: r.i, ok: false, error: r.errors.join("; ") }); continue; }
    const target = await directorId(tx, r.targetDirector.name), source = await directorId(tx, r.sourceDirector.name);
    const [saved] = await tx`insert into relations
      (target_director_id, target_movie_id, target_movie, source_director_id, source_movie_id, source_movie, type_id, support, rejected, evidence, url, origin)
      values (${target}, ${r.target.id || null}, ${str(it.target_movie) || null}, ${source}, ${r.source.id || null},
        ${str(it.source_movie) || null}, ${r.typeId}, ${support(it.support)}, ${it.rejected === true}, ${str(it.evidence) || null}, ${str(it.url) || null}, 'web')
      on conflict do nothing returning id::int as id`;
    if (!saved) { results.push({ i: r.i, ok: false, error: "repetida en este lote" }); continue; }
    added++;
    results.push({ i: r.i, ok: true, row: saved.id, warnings: r.warnings });
  }
  return { ok: true, added, results };
});

// Edita una influencia guardada. "was" es como la vio la página: si cambió entremedio, no se pisa.
const SEEN = ["target_director", "source_director", "target_movie", "source_movie", "type", "support", "rejected", "evidence", "url"];
export const update = (it: any) => write(async (tx) => {
  const [cur] = await tx.unsafe(`${DETAILED} where r.id = $1`, [Number(it?.row) || 0]);
  if (!cur) return { ok: false, error: "esa influencia ya no existe" };
  if (SEEN.some((k) => it.was?.[k] !== undefined && str(cur[k]) !== str(it.was?.[k]))) return { ok: false, error: "la influencia cambió desde que abriste la página: recárgala" };
  const [r] = await review(tx, [it]);
  const errors = [...r.errors];
  if (!r.type && !errors.length) errors.push("falta el tipo");
  for (const side of ["target", "source"]) {
    if (r[side + "Director"].name && !r[side + "Director"].exists) errors.push(`${r[side + "Director"].name} no está en tus directores`);
    if (r[side].state === "ambiguo") errors.push(`"${it[side + "_movie"]}" está repetida: agrega el año, por ejemplo "${it[side + "_movie"]} (${r[side].candidates[0].year})"`);
  }
  if (str(it.url) && !/^https:\/\/\S+$/.test(str(it.url))) errors.push("el enlace debe partir con https://");
  if (errors.length) return { ok: false, error: errors.join("; ") };
  const title = (side: string) => r[side].state === "ok" ? r[side].candidates[0].title : str(it[side + "_movie"]) || null;
  const [same] = await tx`select id from relations where id <> ${cur.row} and target_movie_id = ${r.target.id || null}
    and source_movie_id = ${r.source.id || null} limit 1`;
  if (same && !(cur.target_movie_id === r.target.id && cur.source_movie_id === r.source.id)) {
    return { ok: false, error: `esas dos películas ya están unidas en otra influencia (n.º ${same.id})` };
  }
  await tx`update relations set target_director_id = ${await directorId(tx, r.targetDirector.name)}, target_movie_id = ${r.target.id || null},
    target_movie = ${title("target")}, source_director_id = ${await directorId(tx, r.sourceDirector.name)}, source_movie_id = ${r.source.id || null},
    source_movie = ${title("source")}, type_id = ${r.typeId}, support = ${support(it.support) || cur.support},
    rejected = ${it.rejected === undefined ? cur.rejected : it.rejected === true}, evidence = ${str(it.evidence) || null}, url = ${str(it.url) || null}
    where id = ${cur.row}`;
  return { ok: true, row: cur.row, warnings: r.warnings };
});

export const remove = (items: any[]) => write(async (tx) => {
  const results = [];
  for (const it of items) {
    const [cur] = await tx.unsafe(`${RELATIONS} where r.id = $1`, [Number(it.row) || 0]);
    if (!cur) { results.push({ row: it.row, ok: false, error: "esa influencia ya no existe" }); continue; }
    const changed = ["target_director", "source_director", "target_movie", "source_movie"]
      .filter((h) => it[h] !== undefined && str(cur[h]) !== str(it[h]));
    if (changed.length) { results.push({ row: it.row, ok: false, error: `la influencia cambió (${changed.join(", ")})` }); continue; }
    const [gone] = await tx`delete from relations where id = ${cur.row} returning target_director_id, source_director_id`;
    await dropUnused(tx, [gone.target_director_id, gone.source_director_id]);
    results.push({ row: it.row, ok: true });
  }
  return { ok: true, results };
});

// ── Fichas de directores ──
const FIELDS: Record<string, string> = {
  id: "tmdb_id", portrait_path: "portrait_path", language: "language", country: "country", movement: "movement", detail: "detail",
};

function fieldSet(changes: any, current: any, overwrite: boolean) {
  const set: Record<string, unknown> = {}, written: string[] = [], skipped: string[] = [];
  for (const [c, v] of Object.entries(changes || {})) {
    if (!Object.hasOwn(FIELDS, c)) { skipped.push(`${c} (columna no permitida)`); continue; }
    if (str(current?.[FIELDS[c]]) && !overwrite) { skipped.push(`${c} (ya tenía valor)`); continue; }
    if (c === "detail") {
      // "n/a" = ya se buscó y no hay información.
      set.detail_unavailable = /^n\/?a$/i.test(str(v));
      set.detail = set.detail_unavailable ? null : str(v) || null;
    } else set[FIELDS[c]] = str(v) || null;
    written.push(c);
  }
  return { set, written, skipped };
}

export const setDirectorFields = (items: any[]) => write(async (tx) => {
  const results = [];
  for (const it of items) {
    const name = str(it?.director);
    const [d] = await tx`select * from directors where listed and lower(name) = lower(${name})`;
    if (!d) { results.push({ director: name, ok: false, error: "no encontrado" }); continue; }
    const { set, written, skipped } = fieldSet(it.changes, d, !!it.overwrite);
    if (written.length) await tx`update directors set ${tx(set)} where id = ${d.id}`;
    // Los directores del consolidado quedan de más a menos citas.
    const [now] = written.includes("detail")
      ? await tx`update directors set detail = public.ordenar_consolidado(detail) where id = ${d.id} returning detail` : [];
    results.push({ director: name, ok: true, row: Number(d.id), written, skipped, detail: now?.detail });
  }
  return { ok: true, results };
});

export const addDirectors = (items: any[]) => write(async (tx) => {
  const results = [];
  for (const it of items) {
    const name = str(it?.director);
    if (!name) continue;
    const id = await directorId(tx, name);
    const [d] = await tx`select * from directors where id = ${id}`;
    if (d.listed) { results.push({ director: name, ok: false, error: "ya existe" }); continue; }
    const { set, written } = fieldSet(it.changes, null, true);
    await tx`update directors set ${tx({ ...set, listed: true })} where id = ${id}`;
    results.push({ director: name, ok: true, row: Number(id), written });
  }
  return { ok: true, results };
});

// Lo que necesita grafo/grafo.ipynb, con los nombres de columna que ya usa.
export async function graph() {
  const directors = await sql`select d.name as director, d.portrait_path, d.country, s.first_year as year,
    s.relations_total::int as "references", s.rating_sum::float8 as rating_sum
    from directors d join director_stats s on s.id = d.id
    where d.listed or s.relations_total > 0 order by d.id`;
  const movies = await sql`select m.id, m.title as movie, m.year, m.director, m.genre, m.poster_path, m.rating::float8 as rating,
    m.diary_count, (s.relations_in + s.relations_out)::int as "references" from movies m join movie_stats s on s.id = m.id order by m.id`;
  const relations = await sql.unsafe(`${RELATIONS} order by r.id`);
  const movie_directors = await sql`select md.movie_id, d.name as director from movie_directors md
    join directors d on d.id = md.director_id order by md.movie_id, md.position`;
  return { ok: true, directors, movies, relations, movie_directors };
}
