// Copia una hoja (o un rango) de la Sheet a importar.filas, tal cual. Temporal: se borra tras la migración.
// No usa JWT: exige la llave aleatoria guardada en importar.llave, que solo se lee desde la base.
import postgres from "npm:postgres@3.4.5";

const SHEET = "19cpbDSusF5LmknZB-mmiWKk-oibUxwzYX-yZdw_rl4Q";
const GIDS: Record<string, number> = { MOVIES: 734211922, MOVIE_DIRECTORS: 390126358, RELATIONS: 195959194, DIRECTORS: 756156538, TYPES: 1173130862, HISTORY: 1444275233 };
const sql = postgres(Deno.env.get("SUPABASE_DB_URL")!, { prepare: false, max: 1 });

function parse(t: string): string[][] {
  const out: string[][] = [];
  let row: string[] = [], i = 0;
  while (i < t.length) {
    let v = "";
    if (t[i] === '"') {
      for (i++;;) {
        const q = t.indexOf('"', i);
        if (q < 0) throw new Error("CSV cortado");
        v += t.slice(i, q);
        if (t[q + 1] === '"') { v += '"'; i = q + 2 } else { i = q + 1; break }
      }
    } else {
      let e = i;
      while (e < t.length && t[e] !== "," && t[e] !== "\n" && t[e] !== "\r") e++;
      v = t.slice(i, e); i = e;
    }
    row.push(v);
    if (t[i] === ",") { i++; if (i === t.length) { row.push(""); out.push(row) } continue }
    if (t[i] === "\r") i++;
    i++; out.push(row); row = [];
  }
  return out;
}

Deno.serve(async (req) => {
  const [{ token }] = await sql`select token from importar.llave`;
  if (req.headers.get("x-llave") !== token) return new Response("no autorizado", { status: 401 });
  const { hoja, desde = 1, hasta } = await req.json();
  if (!(hoja in GIDS)) return new Response("hoja desconocida", { status: 400 });
  try {
    const range = hasta ? `&range=A${Number(desde)}:E${Number(hasta)}` : "";
    const r = await fetch(`https://docs.google.com/spreadsheets/d/${SHEET}/export?format=csv&gid=${GIDS[hoja]}${range}`);
    if (!r.ok || !(r.headers.get("content-type") || "").includes("csv")) throw new Error(`La Sheet respondió ${r.status}`);
    const rows = parse(await r.text());
    await sql.begin(async (tx) => {
      await tx`delete from importar.filas where hoja = ${hoja} and n >= ${Number(desde)} and n <= ${Number(hasta) || 2000000000}`;
      for (let i = 0; i < rows.length; i += 5000)
        await tx`insert into importar.filas (hoja, n, c) select ${hoja}, ${Number(desde) + i}::int + (o - 1)::int, v from jsonb_array_elements(${JSON.stringify(rows.slice(i, i + 5000))}::text::jsonb) with ordinality x(v, o)`;
    });
    return Response.json({ hoja, desde, filas: rows.length });
  } catch (e) {
    return Response.json({ hoja, desde, error: String(e) }, { status: 500 });
  }
});
