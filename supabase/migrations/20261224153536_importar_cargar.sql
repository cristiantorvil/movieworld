create function importar.t(c jsonb, i int) returns text language sql immutable as
$$ select nullif(nullif(btrim(c->>i), ''), '#N/A') $$;
create function importar.num(c jsonb, i int) returns numeric language sql immutable as
$$ select replace(importar.t(c, i), ',', '')::numeric $$;

-- Reemplaza TODO lo de las tablas por lo que hay en importar.filas. No usar una vez que la app guarde en Supabase.
create function importar.cargar() returns void language plpgsql set search_path = public, importar, pg_temp as $$
begin
  if (select c->>0 || c->>7 || (c->>28) || (c->>38) from filas where hoja='MOVIES' and n=1) is distinct from 'movieidelo_opsrw_ops'
  or (select c->>0 || (c->>16) from filas where hoja='DIRECTORS' and n=1) is distinct from 'directordetail'
  or (select c->>0 || (c->>11) from filas where hoja='RELATIONS' and n=1) is distinct from 'target_directorsource_movie_id'
  then raise exception 'Cambiaron las columnas de la Sheet'; end if;

  truncate elo_snapshot_entries, elo_snapshots, relations, movie_directors, directors, relation_types, movies restart identity;

  insert into movies select t(c,7), c->>0, num(c,1), t(c,2), t(c,3), t(c,4), num(c,5), num(c,6), t(c,8), t(c,26), t(c,16), t(c,17),
    num(c,18), t(c,19), t(c,25), t(c,20), t(c,21), t(c,24), num(c,22), num(c,23), t(c,27), t(c,29), t(c,30), num(c,31), t(c,32),
    num(c,9), num(c,10), num(c,11), num(c,12), t(c,28), coalesce(num(c,33),0)=1, num(c,34), num(c,35), num(c,36), num(c,37), t(c,38)
  from filas where hoja='MOVIES' and n>1 order by n;

  insert into directors (name, tmdb_id, portrait_path, language, country, movement, detail, detail_unavailable)
  select btrim(c->>0), num(c,11), t(c,12), t(c,13), t(c,14), t(c,15),
    case when lower(t(c,16)) <> 'n/a' then replace(c->>16, E'\r\n', E'\n') end, coalesce(lower(t(c,16)) = 'n/a', false)
  from filas where hoja='DIRECTORS' and n>1 order by n;

  -- Directores que están en alguna película pero no en DIRECTORS ("0" es un relleno de la Sheet).
  insert into directors (name, listed)
  select min(btrim(c->>1)), false from filas f where hoja='MOVIE_DIRECTORS' and n>1 and t(c,1) <> '0'
    and exists (select from movies m where m.id = t(f.c,0))
    and not exists (select from directors d where lower(d.name) = lower(btrim(f.c->>1)))
  group by lower(btrim(c->>1));

  insert into movie_directors
  select m.id, d.id, row_number() over (partition by m.id order by f.n)
  from filas f join movies m on m.id = t(f.c,0) join directors d on lower(d.name) = lower(btrim(f.c->>1))
  where hoja='MOVIE_DIRECTORS' and n>1;

  insert into relation_types select split_part(c->>0,'-',1)::int, btrim(c->>0), t(c,1) from filas where hoja='TYPES' and n>1;

  insert into relations (target_director_id, target_movie_id, target_movie, source_director_id, source_movie_id, source_movie, type_id, origin)
  select td.id, t(c,10), t(c,1), sd.id, t(c,11), t(c,3), split_part(t(c,4),'-',1)::int, 'sheet'
  from filas f left join directors td on lower(td.name)=lower(btrim(c->>0)) left join directors sd on lower(sd.name)=lower(btrim(c->>2))
  where hoja='RELATIONS' and n>1 order by n;

  insert into elo_snapshots (taken_at)
  select distinct to_timestamp(c->>0,'DD/MM/YYYY HH24:MI:SS')::timestamp from filas where hoja='HISTORY' and n>1 order by 1;
  insert into elo_snapshot_entries
  select s.id, num(c,3), t(c,2), case when m.id is null then c->>1 end, num(c,4)
  from filas f join elo_snapshots s on s.taken_at = to_timestamp(c->>0,'DD/MM/YYYY HH24:MI:SS')::timestamp
  left join movies m on m.id = t(f.c,2)
  where hoja='HISTORY' and n>1;
end $$;
