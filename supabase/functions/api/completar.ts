// Al guardar una influencia con una película que no está en el catálogo, la agrega sin nota (watchlist)
// y la enlaza. La llama la base (trigger completar_influencia), con el id de la influencia.
// Solo agrega si en TMDB calzan el título Y el director; si no, la influencia queda sin enlazar.
// deno-lint-ignore-file no-explicit-any
import { sql, str, write } from "./db.ts";
import { insertMovie } from "./movies.ts";
import * as tmdb from "./tmdb.ts";

const plain = (v: unknown) => str(v).normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/ł/g, "l").replace(/ø/g, "o")
  .replace(/&/g, "and").replace(/[^\p{L}\p{N}]+/gu, "");
const directedBy = (credit: unknown, name: string) => str(credit).split(/\s*,\s*/).some((p) => plain(p) === plain(name));

function split(raw: string) {
  const m = raw.match(/^(.*)\s+\((\d{4})\)$/);
  return { title: m ? m[1] : raw, year: m ? Number(m[2]) : 0 };
}

async function inCatalog(name: string, director: string): Promise<string> {
  const { title, year } = split(name);
  const rows = (await sql`select m.id, m.title, m.year from movies m join movie_directors md on md.movie_id = m.id
    join directors d on d.id = md.director_id where lower(d.name) = lower(${director})`)
    .filter((r) => plain(r.title) === plain(title) && (!year || Math.abs(r.year - year) < 2));
  return rows.length === 1 ? rows[0].id : "";
}

async function fromTmdb(name: string, director: string): Promise<string> {
  const { title, year } = split(name);
  const hits = [];
  for (const r of await tmdb.searchMovies(title)) {
    if (plain(r.title) !== plain(title) && plain(r.original_title) !== plain(title)) continue;
    const d = await tmdb.details(String(r.id));
    if (directedBy(d.director, director) && (!year || Math.abs(Number(d.year) - year) < 2)) hits.push({ id: String(r.id), d });
  }
  if (hits.length !== 1) return "";
  const { id, d } = hits[0];
  await write(async (tx) => {
    if ((await tx`select 1 from movies where id = ${id}`).length) return;
    await insertMovie(tx, {
      id, title: d.title, year: Number(d.year) || null, director: d.director || null, genre: d.genre || null,
      poster_path: d.poster || null, backdrop_path: d.backdrop || null, country: d.country || null,
      original_language: d.originalLanguage || null, runtime: d.runtime || null, overview: d.overview || null,
      tagline: d.tagline || null, collection: d.collection || null, production_companies: d.productionCompanies || null,
      cast: d.cast || null, vote_average: d.voteAverage || null, vote_count: d.voteCount || null, imdb_id: d.imdbId || null,
      // Mismo criterio que computeWatchlistElo en shared-engine.js.
      elo_rating: d.voteAverage && d.voteCount ? Math.round(1200 + (d.voteAverage / 2 - 2.5) * 100) : 1200,
      elo_games: 0, elo_win: 0, elo_loss: 0,
    });
  });
  return id;
}

// Con `relation` puede agregar películas; sin él solo enlaza las que ya están en el catálogo.
export async function completar(relation: unknown) {
  const id = Number(relation) || 0;
  const rows = await sql`select r.id::int as id, r.target_movie, r.target_movie_id, t.name as td, r.source_movie, r.source_movie_id, s.name as sd
    from relations r join directors t on t.id = r.target_director_id join directors s on s.id = r.source_director_id
    where (${id} = 0 or r.id = ${id})
      and ((r.target_movie_id is null and r.target_movie <> '') or (r.source_movie_id is null and r.source_movie <> ''))
    order by r.id desc limit 40`;
  const out: any[] = [];
  for (const r of rows) {
    for (const side of ["target", "source"]) {
      const name = str(r[side + "_movie"]), director = side === "target" ? r.td : r.sd;
      if (!name || r[side + "_movie_id"]) continue;
      try {
        let movie = await inCatalog(name, director), added = false;
        if (!movie && id) { movie = await fromTmdb(name, director); added = !!movie; }
        if (movie) {
          // El título queda como está en el catálogo. No pisa la influencia si cambió entremedio.
          await sql`update relations r set ${sql(side + "_movie_id")} = m.id, ${sql(side + "_movie")} = m.title
            from movies m where m.id = ${movie} and r.id = ${r.id}
              and r.${sql(side + "_movie_id")} is null and r.${sql(side + "_movie")} = ${name}`;
        }
        out.push({ relation: r.id, movie: name, id: movie, added });
      } catch (e) {
        out.push({ relation: r.id, movie: name, error: String((e as Error).message || e) });
      }
    }
  }
  return { ok: true, results: out };
}
