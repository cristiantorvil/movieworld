// Consultas a TMDB. La clave vive en los secretos de Supabase (TMDB_API_KEY).
// deno-lint-ignore-file no-explicit-any
const BASE = "https://api.themoviedb.org/3";

async function get(path: string, params: Record<string, string> = {}): Promise<any> {
  const key = (Deno.env.get("TMDB_API_KEY") || "").trim();
  if (!key) throw new Error("Falta configurar TMDB_API_KEY en los secretos de Supabase.");
  const q = new URLSearchParams({ language: "en-US", ...params, api_key: key });
  const r = await fetch(`${BASE}${path}?${q}`, { signal: AbortSignal.timeout(12000) });
  if (!r.ok) {
    await r.body?.cancel();
    throw new Error(r.status === 401 ? "TMDB rechazó la clave (TMDB_API_KEY)." : `TMDB respondió ${r.status}`);
  }
  return r.json();
}

const names = (list: any[] | undefined, max = 99) => (list || []).slice(0, max).map((x) => x.name).join(", ");
const yearOf = (date?: string) => (date ? date.substring(0, 4) : "");

export async function search(query: string, kind: string) {
  if (!query) return [];
  const tv = kind === "tv";
  const json = await get(`/search/${tv ? "tv" : "movie"}`, { query, include_adult: "false" });
  return (json.results || []).slice(0, 6).map((m: any) => ({
    tmdbId: m.id,
    title: tv ? m.name : m.title,
    year: yearOf(tv ? m.first_air_date : m.release_date),
    poster: m.poster_path || "",
  }));
}

export const searchMovies = async (query: string): Promise<any[]> =>
  ((await get("/search/movie", { query, include_adult: "false" })).results || []).slice(0, 10);

export async function details(id: string) {
  const d = await get(`/movie/${encodeURIComponent(id)}`, { append_to_response: "credits" });
  return {
    title: d.title || "",
    year: yearOf(d.release_date),
    director: names((d.credits?.crew || []).filter((c: any) => c.job === "Director")),
    genre: names(d.genres),
    poster: d.poster_path || "",
    country: names(d.production_countries),
    originalLanguage: d.original_language || "",
    runtime: d.runtime || "",
    overview: d.overview || "",
    collection: d.belongs_to_collection?.name || "",
    productionCompanies: names(d.production_companies, 3),
    voteAverage: d.vote_average || "",
    voteCount: d.vote_count || "",
    cast: names(d.credits?.cast, 5),
    tagline: d.tagline || "",
    backdrop: d.backdrop_path || "",
    imdbId: d.imdb_id || "",
  };
}

// Ficha de cada id del catálogo (las series son "tv…"). Solo lee: la usa la base para comparar sus datos.
export const byIds = (ids: unknown[]) => pooled(ids.slice(0, 40).map(String), 10, async (id) => {
  try {
    if (id.startsWith("tv")) {
      const [s] = await shows([id.slice(2)]);
      return "fields" in s ? s.fields : { id, error: s.error };
    }
    return { id, ...(await details(id)) };
  } catch (e) {
    return { id, error: String((e as Error).message || e) };
  }
});

export async function posters(id: string) {
  // Sin filtro de idioma: se ofrecen los afiches en todos los idiomas.
  const json = await get(`/movie/${encodeURIComponent(id)}/images`, { language: "" });
  return (json.posters || [])
    .sort((a: any, b: any) => (b.vote_average || 0) - (a.vote_average || 0))
    .slice(0, 40)
    .map((p: any) => ({
      path: p.file_path, language: p.iso_639_1 || "", voteAverage: p.vote_average || 0, width: p.width, height: p.height,
    }));
}

// Título + año -> película. Acepta un año de diferencia (estreno en festival vs. en salas).
async function matchOne(it: any) {
  const miss = { title: it.title, year: it.year || "", matched: false };
  try {
    const results = (await get("/search/movie", { query: it.title || "", include_adult: "false" })).results || [];
    if (!results.length) return miss;
    let best = results[0];
    const wanted = Number(it.year) || 0;
    if (wanted) {
      let bestDiff = 2;
      for (const r of results) {
        const y = Number(yearOf(r.release_date));
        const diff = Math.abs(y - wanted);
        if (y && diff < bestDiff) { best = r; bestDiff = diff; }
      }
    }
    const d = await details(String(best.id));
    return { ...d, title: d.title || it.title, year: d.year || it.year || "", matched: true, tmdbId: best.id };
  } catch (e) {
    if (String(e).includes("TMDB_API_KEY")) throw e;
    return miss;
  }
}

async function pooled<T, R>(items: T[], size: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i]); }
  }));
  return out;
}

export const matchBatch = (items: any[]) => pooled(items, 10, matchOne);

// Serie completa como fila de movies (id "tv…"): sin rating, va a la watchlist.
export function shows(ids: string[]) {
  return pooled(ids, 10, async (showId) => {
    try {
      const d = await get(`/tv/${showId}`);
      const epRuntime = d.episode_run_time?.[0] || d.last_episode_to_air?.runtime || 0;
      return { showId, fields: {
        id: "tv" + showId,
        title: d.name,
        year: Number(yearOf(d.first_air_date)) || null,
        director: names(d.created_by) || null,
        genre: names(d.genres) || null,
        rating: 0,
        diary_count: 0,
        poster_path: d.poster_path || null,
        country: names(d.production_countries) || null,
        original_language: d.original_language || null,
        runtime: epRuntime && d.number_of_episodes ? epRuntime * d.number_of_episodes : null,
        overview: d.overview || null,
        vote_average: d.vote_average || null,
        vote_count: d.vote_count || null,
        backdrop_path: d.backdrop_path || null,
        type: "series",
        show_id: String(showId),
        // Mismo criterio que computeWatchlistElo en shared-engine.js.
        elo_rating: d.vote_average && d.vote_count ? Math.round(1200 + (d.vote_average / 2 - 2.5) * 100) : 1200,
      } };
    } catch (e) {
      return { showId, error: String((e as Error).message || e) };
    }
  });
}
