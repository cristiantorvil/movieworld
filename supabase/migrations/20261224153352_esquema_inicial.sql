drop table public.prueba_conexion;

-- Catálogo. id = id de TMDB como texto (las series usan "tv…").
create table public.movies (
  id text primary key,
  title text not null,
  year int,
  director text,                -- texto original; la relación real está en movie_directors
  genre text,
  letterboxd text,
  rating numeric(2,1),          -- 0 = vista sin rating, null = sin ver
  diary_count int,
  poster_path text,
  backdrop_path text,
  country text,
  original_language text,
  runtime int,
  overview text,
  tagline text,
  collection text,
  production_companies text,
  "cast" text,
  vote_average numeric,
  vote_count int,
  imdb_id text,
  type text,
  show_id text,
  season_number int,
  season_directors text,
  elo_rating int,
  elo_games int,
  elo_win int,
  elo_loss int,
  elo_ops text,
  rewatch boolean not null default false,
  rw_elo int,
  rw_games int,
  rw_win int,
  rw_loss int,
  rw_ops text
);

create table public.directors (
  id bigint generated always as identity primary key,
  name text not null,
  tmdb_id bigint,
  portrait_path text,
  language text,
  country text,
  movement text,
  detail text,                              -- consolidado de influencias
  detail_unavailable boolean not null default false,  -- en la Sheet decía "n/a"
  listed boolean not null default true      -- false: aparece en una película pero no estaba en DIRECTORS
);
create unique index directors_name_key on public.directors (lower(name));

create table public.movie_directors (
  movie_id text not null references public.movies on update cascade on delete cascade,
  director_id bigint not null references public.directors on delete restrict,
  position int not null default 1,
  primary key (movie_id, director_id)
);
create index movie_directors_director_idx on public.movie_directors (director_id);

create table public.relation_types (
  id int primary key,
  name text not null unique,
  description text
);

-- target recibe la influencia; source influye. El título se guarda por si la película no está en el catálogo.
create table public.relations (
  id bigint generated always as identity primary key,
  target_director_id bigint not null references public.directors on delete restrict,
  target_movie_id text references public.movies on update cascade on delete set null,
  target_movie text,
  source_director_id bigint not null references public.directors on delete restrict,
  source_movie_id text references public.movies on update cascade on delete set null,
  source_movie text,
  type_id int references public.relation_types,
  evidence text,
  url text,
  origin text not null default 'manual',
  created_at timestamptz not null default now(),
  check (target_director_id <> source_director_id)
);
create unique index relations_sin_repetidas on public.relations (
  target_director_id, coalesce(target_movie_id, lower(target_movie), ''),
  source_director_id, coalesce(source_movie_id, lower(source_movie), ''), type_id
) nulls not distinct;
create index relations_source_idx on public.relations (source_director_id);
create index relations_target_movie_idx on public.relations (target_movie_id);
create index relations_source_movie_idx on public.relations (source_movie_id);
create index relations_type_idx on public.relations (type_id);

-- Historial del ranking: una foto y sus puestos. Sin FK a movies: puede haber películas ya borradas.
create table public.elo_snapshots (
  id bigint generated always as identity primary key,
  taken_at timestamp not null unique        -- hora de Chile, como en la Sheet
);
create table public.elo_snapshot_entries (
  snapshot_id bigint not null references public.elo_snapshots on delete cascade,
  rank int not null,
  movie_id text,
  title text,                               -- solo si no hay película con ese id en el catálogo
  elo int not null,
  primary key (snapshot_id, rank)
);
create index elo_snapshot_entries_movie_idx on public.elo_snapshot_entries (movie_id);

alter table public.movies enable row level security;
alter table public.directors enable row level security;
alter table public.movie_directors enable row level security;
alter table public.relation_types enable row level security;
alter table public.relations enable row level security;
alter table public.elo_snapshots enable row level security;
alter table public.elo_snapshot_entries enable row level security;

-- Reemplaza las fórmulas de DIRECTORS (ver _mdSetupFormulas_ y aplicarMaxRelations en MovieDirectors.js).
create view public.director_stats with (security_invoker = true) as
with pelis as (
  select md.director_id,
    count(*) filter (where m.rating > 0) as appearances,
    coalesce(sum(m.rating) filter (where m.rating > 0), 0) as rating_sum,
    coalesce(sum(m.diary_count), 0) as plays,
    min(m.year) as first_year,
    coalesce(sum(power(2.25::float8, (m.rating - 4)::float8) * (2 * case when m.diary_count > 0 then m.diary_count else 1 end - 1))
      filter (where m.rating > 0), 0) as points
  from public.movie_directors md join public.movies m on m.id = md.movie_id
  group by md.director_id
), entra as (select target_director_id as id, count(*) as n from public.relations group by 1),
sale as (select source_director_id as id, count(*) as n from public.relations group by 1),
base as (
  select d.id, d.name, d.listed,
    coalesce(p.appearances, 0) as appearances, coalesce(p.rating_sum, 0) as rating_sum,
    coalesce(p.plays, 0) as plays, p.first_year,
    coalesce(e.n, 0) as relations_in, coalesce(s.n, 0) as relations_out,
    least(60, floor(coalesce(p.points, 0) + 0.250001)::int + case when s.n > 0 then 2 else 0 end) as max_relations
  from public.directors d
  left join pelis p on p.director_id = d.id
  left join entra e on e.id = d.id
  left join sale s on s.id = d.id
)
select *, round(rating_sum / nullif(appearances, 0), 1) as rating_avg,
  relations_in + relations_out as relations_total,
  max_relations - relations_in - relations_out as free_slots
from base;

create view public.movie_stats with (security_invoker = true) as
select m.id,
  (select count(*) from public.relations r where r.target_movie_id = m.id) as relations_in,
  (select count(*) from public.relations r where r.source_movie_id = m.id) as relations_out
from public.movies m;

-- Importación desde la Sheet. Vive fuera del esquema público y se borra después del cambio definitivo.
create schema importar;
revoke all on schema importar from public, anon, authenticated;
create table importar.filas (hoja text not null, n int not null, c jsonb not null, primary key (hoja, n));
create table importar.llave (token text not null);
insert into importar.llave values (encode(extensions.gen_random_bytes(32), 'hex'));
alter table importar.filas enable row level security;
alter table importar.llave enable row level security;
create extension if not exists pg_net;
