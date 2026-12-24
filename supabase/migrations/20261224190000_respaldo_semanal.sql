-- Respaldo semanal dentro de la misma base: protege de borrados o cambios masivos por error.
create extension if not exists pg_cron;

create schema respaldo;
revoke all on schema respaldo from public;

create table respaldo.copias (
  dia date not null,
  tabla text not null,
  filas int not null,
  datos jsonb not null,
  primary key (dia, tabla)
);
alter table respaldo.copias enable row level security;

-- Las fotos del ranking no cambian: se guarda cada una una sola vez.
create table respaldo.historial (
  snapshot_id bigint primary key,
  taken_at timestamp not null,
  datos jsonb not null
);
alter table respaldo.historial enable row level security;

create function respaldo.guardar() returns void
language plpgsql set search_path = '' as $$
declare t text;
begin
  foreach t in array array['movies', 'directors', 'movie_directors', 'relations', 'relation_types'] loop
    execute format(
      'insert into respaldo.copias (dia, tabla, filas, datos)
       select current_date, %L, count(*), coalesce(jsonb_agg(jsonb_strip_nulls(to_jsonb(x))), ''[]'') from public.%I x
       on conflict (dia, tabla) do update set filas = excluded.filas, datos = excluded.datos', t, t);
  end loop;
  insert into respaldo.historial (snapshot_id, taken_at, datos)
  select s.id, s.taken_at, jsonb_agg(to_jsonb(e) - 'snapshot_id' order by e.rank)
  from public.elo_snapshots s join public.elo_snapshot_entries e on e.snapshot_id = s.id
  where not exists (select 1 from respaldo.historial h where h.snapshot_id = s.id)
  group by s.id, s.taken_at;
  -- Quedan las últimas 8 semanas.
  delete from respaldo.copias where dia not in (select distinct dia from respaldo.copias order by dia desc limit 8);
end $$;
revoke all on function respaldo.guardar() from public;

-- Domingos a las 08:17 UTC.
select cron.schedule('respaldo-semanal', '17 8 * * 0', 'select respaldo.guardar()');
-- Una visita cada dos días para que el plan gratis no pause el proyecto por falta de uso.
select cron.schedule('despierta', '23 9 */2 * *',
  $$select net.http_get('https://jjhjnmkacdngppjgqqez.supabase.co/functions/v1/api?action=ping')$$);
