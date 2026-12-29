// Películas, duelos e historial. Responde el mismo JSON que respondía Apps Script.
// deno-lint-ignore-file no-explicit-any
import { sql, str, type Tx, write } from "./db.ts";
import * as tmdb from "./tmdb.ts";

const KEEP_OPS = 60;
// Una película agregada a mano, sin TMDB, necesita un id igual. Hacia afuera se ve como "sin id".
const LOCAL = "local-";

type Kind = "text" | "int" | "num" | "bool";
// Nombre que usan las páginas (el de la Sheet) -> columna y tipo en movies.
const COLS: Record<string, [string, Kind]> = {
  id: ["id", "text"], movie: ["title", "text"], year: ["year", "int"], director: ["director", "text"],
  genre: ["genre", "text"], letterboxd: ["letterboxd", "text"], rating: ["rating", "num"],
  diary_count: ["diary_count", "int"], poster_path: ["poster_path", "text"], backdrop_path: ["backdrop_path", "text"],
  country: ["country", "text"], original_language: ["original_language", "text"], runtime: ["runtime", "int"],
  overview: ["overview", "text"], tagline: ["tagline", "text"], collection: ["collection", "text"],
  production_companies: ["production_companies", "text"], cast: ["cast", "text"],
  vote_average: ["vote_average", "num"], vote_count: ["vote_count", "int"], imdb_id: ["imdb_id", "text"],
  type: ["type", "text"], elo_rating: ["elo_rating", "int"], elo_games: ["elo_games", "int"],
  elo_win: ["elo_win", "int"], elo_loss: ["elo_loss", "int"], rewatch: ["rewatch", "bool"],
  rw_elo: ["rw_elo", "int"], rw_games: ["rw_games", "int"], rw_win: ["rw_win", "int"], rw_loss: ["rw_loss", "int"],
};
// Campos del alta/arreglo de películas -> columna.
const ITEM_FIELDS: Record<string, string> = {
  year: "year", rating: "rating", plays: "diary_count", director: "director", genre: "genre", poster: "poster_path",
  country: "country", originalLanguage: "original_language", runtime: "runtime", overview: "overview",
  collection: "collection", productionCompanies: "production_companies", voteAverage: "vote_average",
  voteCount: "vote_count", cast: "cast", tagline: "tagline", backdrop: "backdrop_path", imdbId: "imdb_id",
};
const DUEL_COLS = ["elo_rating", "elo_games", "elo_win", "elo_loss", "elo_tie"];

function convert(col: string, v: unknown): any {
  const kind = COLS[col][1];
  if (kind === "bool") return v === true || !["", "0", "false", "no"].includes(str(v).toLowerCase());
  if (v === null || v === undefined || str(v) === "") return null;
  if (kind === "text") return str(v);
  const n = Number(str(v).replace(",", "."));
  if (!isFinite(n)) throw new Error(`"${v}" no es un número válido para ${col}.`);
  return kind === "int" ? Math.round(n) : n;
}

const outId = (id: string) => (/^\d+$/.test(id) ? Number(id) : id.startsWith(LOCAL) ? "" : id);
const blank = (v: unknown) => v ?? "";

// Busca por id; sin id, por título + año entre las agregadas a mano.
async function findMovie(tx: Tx, tmdbId: unknown, title: unknown, year: unknown): Promise<any> {
  const id = str(tmdbId);
  const rows = id
    ? await tx`select *, rating::float8 as rating from movies where id = ${id}`
    : await tx`select *, rating::float8 as rating from movies
        where id like ${LOCAL + "%"} and title = ${str(title)} and (${str(year)} = '' or year::text = ${str(year)})`;
  if (rows.length > 1) return { ambiguous: true };
  return rows[0] || null;
}
const notFound = (tmdbId: unknown, title: unknown) => `No se encontró tmdbId="${str(tmdbId)}" / title="${str(title)}" en la base.`;
const ambiguous = (title: unknown) => `Más de una película se llama "${str(title)}" y ninguna tiene tmdbId.`;

// ── Directores de cada película (mismas reglas que MovieDirectors.js) ──
const parts = (s: unknown) => str(s).split(/\s*(?:&|,|\s+y\s+|\s+and\s+)\s*/).filter(Boolean);

async function linkDirectors(tx: Tx, movieId: string, credit: unknown) {
  const people = parts(credit);
  const lower = people.map((p) => p.toLowerCase());
  const owner: Record<string, string> = {};
  if (people.length > 1) {
    // Un dúo que ya es UNA ficha en directors ("Joel Coen & Ethan Coen") queda como una sola.
    for (const d of await tx`select name from directors where listed and name ~ '(&|,|\\sy\\s|\\sand\\s)'`) {
      const ps = parts(d.name).map((p) => p.toLowerCase());
      if (ps.length > 1 && ps.every((p) => lower.includes(p))) ps.forEach((p) => { owner[p] ??= d.name; });
    }
  }
  const names = [...new Set(people.map((p, i) => owner[lower[i]] || p))];
  const before = (await tx`delete from movie_directors where movie_id = ${movieId} returning director_id`).map((r) => r.director_id);
  let position = 0;
  for (const name of names) {
    const id = await directorId(tx, name);
    await tx`insert into movie_directors (movie_id, director_id, position) values (${movieId}, ${id}, ${++position}) on conflict do nothing`;
  }
  await dropUnused(tx, before);
}

export async function directorId(tx: Tx, name: string): Promise<string> {
  const [found] = await tx`select id from directors where lower(name) = lower(${name})`;
  if (found) return found.id;
  return (await tx`insert into directors (name, listed) values (${name}, false) returning id`)[0].id;
}

// Fichas automáticas (listed = false) que ya no usa nadie.
export async function dropUnused(tx: Tx, ids: string[]) {
  if (!ids.length) return;
  await tx`delete from directors d where d.id in ${tx(ids)} and not d.listed
    and not exists (select 1 from movie_directors where director_id = d.id)
    and not exists (select 1 from relations where target_director_id = d.id or source_director_id = d.id)`;
}

export async function insertMovie(tx: Tx, row: Record<string, unknown>) {
  await tx`insert into movies ${tx(row)}`;
  if (row.director) await linkDirectors(tx, String(row.id), row.director);
}

async function updateMovie(tx: Tx, current: any, set: Record<string, unknown>) {
  if (!Object.keys(set).length) return;
  if (set.id && set.id !== current.id && (await tx`select 1 from movies where id = ${set.id as string}`).length) {
    throw new Error(`Ya tienes otra película con el id ${set.id}.`);
  }
  await tx`update movies set ${tx(set)} where id = ${current.id}`;
  if ("director" in set && str(set.director) !== str(current.director)) {
    await linkDirectors(tx, String(set.id || current.id), set.director);
  }
}

// ── Lectura ──
// Influencias en que aparece cada película, recibidas o dadas.
const influences = sql`left join (select movie_id, count(*)::int as influences from (
    select source_movie_id as movie_id from relations union all select target_movie_id from relations) r
  where movie_id is not null group by movie_id) i on i.movie_id = movies.id`;

export async function pull() {
  const rows = await sql`select id, title, year, rating::float8 as rating, diary_count, elo_rating, elo_games, elo_win, elo_loss,
    rewatch, rw_elo, rw_games, rw_win, rw_loss, director, genre, poster_path, country, original_language, collection,
    backdrop_path, imdb_id, type, runtime, vote_average::float8 as vote_average, vote_count,
    coalesce(influences, 0) as influences from movies ${influences} order by id`;
  return { ok: true, movies: rows.map((r) => ({
    title: r.title, year: blank(r.year), rating: blank(r.rating), plays: blank(r.diary_count), tmdbId: outId(r.id),
    elo: blank(r.elo_rating), games: blank(r.elo_games), wins: blank(r.elo_win), losses: blank(r.elo_loss),
    rewatch: r.rewatch, rwElo: blank(r.rw_elo), rwGames: blank(r.rw_games), rwWins: blank(r.rw_win), rwLosses: blank(r.rw_loss),
    director: blank(r.director), genre: blank(r.genre), poster: blank(r.poster_path), country: blank(r.country),
    originalLanguage: blank(r.original_language), collection: blank(r.collection), backdrop: blank(r.backdrop_path),
    imdbId: blank(r.imdb_id), type: blank(r.type), runtime: blank(r.runtime), voteAverage: blank(r.vote_average),
    voteCount: blank(r.vote_count), influences: r.influences,
  })) };
}

export async function pullTitles() {
  const rows = await sql`select id, title, year from movies`;
  return { ok: true, titles: rows.map((r) => ({ title: r.title, year: blank(r.year), id: String(outId(r.id)) })) };
}

export async function pullElo(opIds: string[]) {
  const rows = await sql`select id, title, year, rating::float8 as rating, diary_count, elo_rating, elo_games, elo_win, elo_loss,
    rewatch, rw_elo, rw_games, rw_win, rw_loss, coalesce(influences, 0) from movies ${influences}`.values();
  let applied: string[] = [];
  if (opIds.length) {
    const want = new Set(opIds);
    const seen = await sql`select concat_ws(',', elo_ops, rw_ops) as ops from movies where elo_ops <> '' or rw_ops <> ''`;
    applied = seen.flatMap((r) => String(r.ops).split(",")).filter((id) => want.has(id));
  }
  return {
    ok: true,
    cols: ["tmdbId", "title", "year", "rating", "plays", "elo", "games", "wins", "losses", "rewatch", "rwElo", "rwGames", "rwWins", "rwLosses", "influences"],
    rows: rows.map((r: any[]) => [outId(r[0]), ...r.slice(1).map(blank)]),
    applied,
  };
}

// 380 mil puestos: se manda compacto y por partes. Cada foto es { t, f: [id, puesto, elo, id, puesto, elo, …] }.
export function pullHistory(): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  const chunks = sql`
    select '{"t":' || (extract(epoch from s.taken_at at time zone 'America/Santiago') * 1000)::bigint || ',"f":[' ||
      string_agg(case when e.movie_id ~ '^[0-9]+$' then e.movie_id else to_json(e.movie_id)::text end
        || ',' || e.rank || ',' || e.elo, ',' order by e.rank) || ']}' as j
    from elo_snapshots s join elo_snapshot_entries e on e.snapshot_id = s.id
    where exists (select 1 from movies m where m.id = e.movie_id)
    group by s.id order by s.taken_at`.cursor(40);
  const it = chunks[Symbol.asyncIterator]();
  let first = true;
  return new ReadableStream({
    start(c) { c.enqueue(enc.encode('{"ok":true,"snapshots":[')); },
    async pull(c) {
      const { value, done } = await it.next();
      if (done) { c.enqueue(enc.encode("]}")); c.close(); return; }
      c.enqueue(enc.encode((first ? "" : ",") + value.map((r: any) => r.j).join(",")));
      first = false;
    },
    async cancel() { await it.return?.(); },
  });
}

// ── Escritura ──
async function applyFields(tx: Tx, it: any) {
  const title = it?.title;
  if (!Array.isArray(it?.changes) || !it.changes.length) return { ok: false, title, error: "No hay cambios para guardar." };
  if (!str(it.tmdbId) && !str(title)) return { ok: false, title, error: "Faltan tmdbId o title." };
  try {
    return await tx.savepoint(async (sp) => {
      const m = await findMovie(sp, it.tmdbId, title, it.year);
      if (!m) return { ok: false, title, error: notFound(it.tmdbId, title) };
      if (m.ambiguous) return { ok: false, title, error: ambiguous(title) };
      const hasRating = it.changes.some((c: any) => c.col === "rating");
      const set: Record<string, unknown> = {};
      const applied: any[] = [], failed: any[] = [];
      for (const c of it.changes) {
        // Reintento atrasado de un duelo de watchlist sobre una película que ya se vio.
        if (m.rating > 0 && !hasRating && DUEL_COLS.includes(c.col)) {
          failed.push({ col: c.col, error: `Ya vista (rating=${m.rating}): se ignora este campo de duelo de watchlist.` });
        } else if (!Object.hasOwn(COLS, c.col)) {
          failed.push({ col: c.col, error: `No existe la columna "${c.col}".` });
        } else {
          try {
            set[COLS[c.col][0]] = convert(c.col, c.value);
            applied.push({ col: c.col, value: c.value });
          } catch (e) {
            failed.push({ col: c.col, error: (e as Error).message });
          }
        }
      }
      await updateMovie(sp, m, set);
      return { ok: true, title, applied, failed };
    });
  } catch (e) {
    return { ok: false, title, error: String((e as Error).message || e) };
  }
}

export const setFields = (it: any) => write((tx) => applyFields(tx, it));

export const setFieldsBatch = (items: any[]) => write(async (tx) => {
  const results = [];
  for (const it of items) results.push(await applyFields(tx, it));
  return { ok: true, results };
});

const SETS = {
  main: { elo: "elo_rating", games: "elo_games", win: "elo_win", loss: "elo_loss", ops: "elo_ops" },
  rw: { elo: "rw_elo", games: "rw_games", win: "rw_win", loss: "rw_loss", ops: "rw_ops" },
};

// Cada duelo llega como diferencia con un opId único: se suma una sola vez aunque se reintente.
export const eloOps = (ops: any[]) => write(async (tx) => {
  const results: any[] = [];
  const touched = new Map<string, any>();
  for (const op of ops) {
    const target = op?.target === "rw" ? "rw" : "main";
    const c = SETS[target];
    const m = await findMovie(tx, op.tmdbId, op.title, op.year);
    if (!m || m.ambiguous) { results.push({ opId: op.opId, status: "missing" }); continue; }
    const seen = str(m[c.ops]).split(",").filter(Boolean);
    const key = target + "|" + m.id;
    if (op.opId && seen.includes(op.opId)) {
      results.push({ opId: op.opId, status: "duplicate" });
      touched.set(key, { target, id: m.id });
      continue;
    }
    if ((typeof op.expectRated === "boolean" && (m.rating > 0) !== op.expectRated) || (target === "rw" && !m.rewatch)) {
      results.push({ opId: op.opId, status: "stale" });
      continue;
    }
    const dGames = Number(op.dGames) || 0, dWins = Number(op.dWins) || 0;
    if (op.opId) seen.push(op.opId);
    await tx`update movies set ${tx({
      [c.elo]: Math.round((m[c.elo] ?? (Number(op.baseElo) || 1200)) + (Number(op.dElo) || 0)),
      [c.games]: Math.max((m[c.games] || 0) + dGames, 0),
      [c.win]: Math.max((m[c.win] || 0) + dWins, 0),
      [c.loss]: Math.max((m[c.loss] || 0) + dGames - dWins, 0),
      [c.ops]: seen.slice(-KEEP_OPS).join(","),
    })} where id = ${m.id}`;
    touched.set(key, { target, id: m.id });
    results.push({ opId: op.opId, status: "applied" });
  }
  const rows = [];
  for (const { target, id } of touched.values()) {
    const c = SETS[target as "main" | "rw"];
    const [m] = await tx`select * from movies where id = ${id}`;
    rows.push({
      tmdbId: outId(m.id), title: m.title, year: blank(m.year), elo: blank(m[c.elo]), games: blank(m[c.games]),
      wins: blank(m[c.win]), losses: blank(m[c.loss]), ops: str(m[c.ops]).split(",").filter(Boolean),
      ...(target === "rw" ? { target: "rw" } : {}),
    });
  }
  return { ok: true, results, rows };
});

// Alta de películas (allowCreate) y guardado de elo como estado completo (versiones viejas de la cola).
export const saveItems = (items: any[], allowCreate: boolean) => write(async (tx) => {
  const updated: string[] = [], created: string[] = [], skipped: string[] = [], stale: string[] = [];
  for (const item of items) {
    const title = str(item?.title);
    if (!title) throw new Error("Hay una película sin título.");
    const elo = {
      elo_rating: convert("elo_rating", item.elo), elo_games: convert("elo_games", item.games),
      elo_win: convert("elo_win", item.wins), elo_loss: convert("elo_loss", item.losses),
    };
    const m = await findMovie(tx, item.tmdbId, title, item.year);
    if (m?.ambiguous) { skipped.push(title); continue; }
    if (!m) {
      if (!allowCreate) { skipped.push(title); continue; }
      const row: Record<string, unknown> = { id: str(item.tmdbId) || LOCAL + crypto.randomUUID(), title, ...elo };
      for (const [key, col] of Object.entries(ITEM_FIELDS)) if (item[key]) row[COLS[col][0]] = convert(col, item[key]);
      await insertMovie(tx, row);
      created.push(title);
      continue;
    }
    // Solo completa lo que está vacío.
    const set: Record<string, unknown> = {};
    for (const [key, col] of Object.entries(ITEM_FIELDS)) if (item[key] && !m[COLS[col][0]]) set[COLS[col][0]] = convert(col, item[key]);
    const isStale = typeof item.expectRated === "boolean" &&
      ((m.rating > 0) !== item.expectRated || (!item.allowDecrease && (Number(item.games) || 0) < (m.elo_games || 0)));
    if (isStale) stale.push(title);
    else { Object.assign(set, elo); updated.push(title); }
    await updateMovie(tx, m, set);
  }
  return { ok: true, updated, created, skipped, stale };
});

export const deleteMovie = (d: any) => write(async (tx) => {
  if (!str(d.tmdbId) && !str(d.title)) return { ok: false, error: "Falta tmdbId o title a borrar." };
  const m = await findMovie(tx, d.tmdbId, d.title, d.year);
  if (m?.ambiguous) return { ok: false, error: ambiguous(d.title) + " No se borra ninguna." };
  if (m) {
    const dirs = (await tx`select director_id from movie_directors where movie_id = ${m.id}`).map((r) => r.director_id);
    await tx`delete from movies where id = ${m.id}`;
    await dropUnused(tx, dirs);
  }
  return { ok: true, deleted: d.tmdbId || d.title }; // si no estaba, ya se cumplió lo pedido
});

export const snapshot = (d: any) => write(async (tx) => {
  const entries = (d.entries || []).filter((e: any) => e.title && Number(e.rank) > 0 && isFinite(Number(e.elo)));
  if (!entries.length) return { ok: true, snapshotRows: 0 };
  const at = new Date(d.timestamp).toISOString();
  // Reenviar una foto que ya está no la duplica.
  const [s] = await tx`insert into elo_snapshots (taken_at)
    values (date_trunc('second', ${at}::timestamptz at time zone 'America/Santiago')) on conflict do nothing returning id`;
  if (s) {
    const rows = entries.map((e: any) => ({ rank: Number(e.rank), id: str(e.tmdbId) || null, title: str(e.title), elo: Math.round(Number(e.elo)) }));
    await tx`insert into elo_snapshot_entries (snapshot_id, rank, movie_id, title, elo)
      select ${s.id}, x.rank, x.id, case when m.id is null then x.title end, x.elo
      from jsonb_to_recordset(${JSON.stringify(rows)}::text::jsonb) as x(rank int, id text, title text, elo int)
      left join movies m on m.id = x.id on conflict do nothing`;
  }
  return { ok: true, snapshotRows: entries.length };
});

export async function fixTmdbMatch(p: any) {
  const newId = str(p.newId);
  if ((!str(p.tmdbId) && !str(p.title)) || !newId) return { ok: false, error: "Faltan tmdbId/title o newId." };
  const d: any = await tmdb.details(newId);
  return write(async (tx) => {
    const m = await findMovie(tx, p.tmdbId, p.title, p.year);
    if (!m) return { ok: false, error: notFound(p.tmdbId, p.title) };
    if (m.ambiguous) return { ok: false, error: ambiguous(p.title) };
    const applied: Record<string, unknown> = { id: outId(newId) };
    const set: Record<string, unknown> = { id: newId };
    for (const [key, col] of Object.entries(ITEM_FIELDS)) {
      if (key === "rating" || key === "plays") continue;
      applied[col] = d[key];
      set[COLS[col][0]] = convert(col, d[key]);
    }
    if (d.title) set.title = d.title;
    await updateMovie(tx, m, set);
    return { ok: true, tmdbId: p.newId, oldTmdbId: p.tmdbId, title: m.title, newTitle: d.title, applied };
  });
}

export async function addShows(items: any[]) {
  const ids = [...new Set(items.map((it) => str(it.showId)).filter((id) => /^\d+$/.test(id)))];
  if (!ids.length) return { ok: true, created: [], errors: [] };
  const have = new Set((await sql`select id from movies where id in ${sql(ids.map((id) => "tv" + id))}`).map((r) => r.id));
  const found = await tmdb.shows(ids.filter((id) => !have.has("tv" + id)));
  const errors = found.filter((s) => s.error).map((s) => `${s.showId}: ${s.error}`);
  const created = await write(async (tx) => {
    const out: string[] = [];
    for (const { fields } of found) {
      if (!fields || (await tx`select 1 from movies where id = ${fields.id}`).length) continue;
      await insertMovie(tx, fields);
      out.push(fields.title);
    }
    return out;
  });
  return { ok: true, created, errors };
}
