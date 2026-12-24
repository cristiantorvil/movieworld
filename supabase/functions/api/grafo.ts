// Datos del grafo público (grafo/index.html): quién aparece, de qué tamaño y cómo se conecta.
// Es la única acción sin clave, así que devuelve solo lo que el grafo muestra: ni ratings ni consolidados.
// deno-lint-ignore-file no-explicit-any
import { sql, str } from "./db.ts";
import { graph } from "./relations.ts";

const MIN = 8, MAX = 120;

// Percentil 0..1 con empates promediados (rank(pct=True) de pandas).
function percentiles(values: number[]): Map<number, number> {
  const sorted = [...values].sort((a, b) => a - b);
  const out = new Map<number, number>();
  for (let i = 0; i < sorted.length;) {
    let j = i;
    while (j < sorted.length && sorted[j] === sorted[i]) j++;
    out.set(sorted[i], (i + 1 + j) / 2 / sorted.length);
    i = j;
  }
  return out;
}

const round = (n: number) => Math.round(n * 100) / 100;

async function build() {
  const g: any = await graph();
  const byId = new Map<string, any>(g.movies.map((m: any) => [m.id, m]));
  const byTitle = new Map<string, any[]>();
  for (const m of g.movies) {
    const k = m.movie.trim().toLowerCase();
    byTitle.set(k, [...(byTitle.get(k) || []), m]);
  }

  // Una película se identifica por "m:<id>"; si la influencia no trae id se busca por título.
  const movieKey = (id: unknown, rawName: unknown, director: string): string => {
    if (str(id) && byId.has(str(id))) return `m:${str(id)}`;
    let name = str(rawName);
    if (!name) return "";
    const m = name.match(/^(.*)\s+\((\d{4})\)$/);
    if (m) name = m[1];
    let c = byTitle.get(name.toLowerCase()) || [];
    if (m && c.length > 1) c = c.filter((x) => x.year === Number(m[2]));
    const own = c.filter((x) => str(x.director).toLowerCase().includes(director.toLowerCase()));
    if (c.length > 1 && own.length) c = own;
    return c.length ? `m:${c[0].id}` : `t:${name}`;
  };

  // Aristas: director → director, o director → película → película → director.
  const edges: any[] = [], dtm = new Map<string, any[]>(), loose = new Map<string, string>();
  const link = (from: string, to: string, type: string) => {
    const k = `${from}\n${to}`, prev = dtm.get(k);
    // Que un director hizo una película es un solo hecho aunque lo repitan varias influencias.
    if (!prev) dtm.set(k, [from, to, "dtm", type]);
    else if (type && (!prev[3] || type < prev[3])) prev[3] = type;
  };
  for (const r of g.relations) {
    const type = str(r.type);
    const s = movieKey(r.source_movie_id, r.source_movie, r.source_director);
    const t = movieKey(r.target_movie_id, r.target_movie, r.target_director);
    if (s.startsWith("t:")) loose.set(s, r.source_movie);
    if (t.startsWith("t:")) loose.set(t, r.target_movie);
    if (!s && !t) edges.push([r.source_director, r.target_director, "dtd", type]);
    if (s) link(r.source_director, s, type);
    if (s && t) edges.push([s, t, "mtm", type]);
    if (t) link(t, r.target_director, type);
  }

  // Una película codirigida cuelga de todos sus directores que están en el grafo.
  const shownDirs = g.directors.filter((d: any) => d.references > 0);
  const shownNames = new Set(shownDirs.map((d: any) => d.director));
  const shownMovies = new Set([...edges, ...dtm.values()].flatMap((e) => [e[0], e[1]]).filter((k) => k.startsWith("m:")));
  const credits = new Map<string, string[]>();
  for (const c of g.movie_directors) {
    const k = `m:${c.movie_id}`;
    if (!shownMovies.has(k)) continue;
    credits.set(k, [...(credits.get(k) || []), c.director]);
    if (shownNames.has(c.director) && !dtm.has(`${c.director}\n${k}`) && !dtm.has(`${k}\n${c.director}`)) {
      dtm.set(`${c.director}\n${k}`, [c.director, k, "dtm", ""]);
    }
  }

  // Tamaños: directores según la suma de sus ratings; películas según rating × veces vista.
  const dirPct = percentiles(shownDirs.map((d: any) => d.rating_sum).filter((x: any) => x !== null));
  const directors = shownDirs.map((d: any) => ({
    id: d.director, country: str(d.country), year: d.year, image: str(d.portrait_path),
    size: round(d.rating_sum === null ? MIN : dirPct.get(d.rating_sum)! * (MAX - MIN) + MIN),
  }));
  const movies = [...shownMovies].map((k) => ({ k, m: byId.get(k.slice(2)) }))
    .map(({ k, m }) => ({ k, m, score: (m.rating || 0) * (m.diary_count || 0), size: 0 }));
  const moviePct = percentiles(movies.map((x) => x.score));
  for (const x of movies) x.size = (Math.sqrt(moviePct.get(x.score)!) * (MAX - MIN) + MIN) / 2;
  // Las no vistas no deben leerse como las peores: toman el tamaño medio del rating más bajo.
  const rated = movies.filter((x) => x.m.rating > 0);
  if (rated.length) {
    const low = Math.min(...rated.map((x) => x.m.rating));
    const lows = rated.filter((x) => x.m.rating === low);
    const size = lows.reduce((a, x) => a + x.size, 0) / lows.length;
    for (const x of movies) if (!(x.m.rating > 0)) x.size = size;
  }
  const country = new Map<string, string>(g.directors.map((d: any) => [d.director, str(d.country)]));
  return {
    ok: true,
    directors,
    movies: [
      ...movies.map(({ k, m, size }) => {
        const own = credits.get(k) || [str(m.director)];
        return {
          id: k, name: m.movie, year: m.year, genres: str(m.genre), image: str(m.poster_path), size: round(size),
          country: country.get(own.find((d) => country.has(d)) ?? own[0]) || "",
        };
      }),
      ...[...loose].map(([id, name]) => ({ id, name, year: null, genres: "", image: "", size: 20, country: "" })),
    ],
    edges: [...edges, ...dtm.values()],
  };
}

// Se rearma como mucho una vez por minuto, aunque lo abra mucha gente.
let last: Promise<string> | null = null, at = 0;
export function publicGraph(): Promise<string> {
  if (!last || Date.now() - at > 60_000) {
    at = Date.now();
    last = build().then((g) => JSON.stringify(g)).catch((e) => { last = null; throw e; });
  }
  return last;
}
