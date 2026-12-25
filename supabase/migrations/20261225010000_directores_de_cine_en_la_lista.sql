-- Al conectar una película con su director, el director entra a la lista (listed).
-- Las series (id "tv…") no cuentan: sus creadores quedan fuera.
create function app.listar_director() returns trigger language plpgsql set search_path = '' as $$
begin
  if new.movie_id not like 'tv%' then
    update public.directors set listed = true where id = new.director_id and not listed;
  end if;
  return null;
end $$;

-- Si pierde su última película y su ficha está vacía, sale de la lista: así una película agregada por error no deja rastro.
create function app.deslistar_director() returns trigger language plpgsql set search_path = '' as $$
begin
  if old.movie_id not like 'tv%' then
    update public.directors d set listed = false
    where d.id = old.director_id and d.listed
      and coalesce(d.detail, d.country, d.movement, d.language, '') = '' and not d.detail_unavailable
      and not exists (select 1 from public.movie_directors where director_id = d.id)
      and not exists (select 1 from public.relations where d.id in (target_director_id, source_director_id));
  end if;
  return null;
end $$;

revoke all on function app.listar_director(), app.deslistar_director() from public;

create trigger listar_director after insert or update of director_id on public.movie_directors
  for each row execute function app.listar_director();
create trigger deslistar_director after delete on public.movie_directors
  for each row execute function app.deslistar_director();
