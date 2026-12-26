-- Si una influencia queda con una película sin enlazar, la base llama a la función "api" para que la
-- agregue a la watchlist y la enlace. Borrar una película del catálogo no la vuelve a agregar.
create table app.interno (clave text primary key);
insert into app.interno values (encode(extensions.gen_random_bytes(32), 'hex'));
alter table app.interno enable row level security;
revoke all on app.interno from public;

create function app.completar_influencia() returns trigger language plpgsql security definer set search_path = '' as $$
declare rel bigint;
begin
  if tg_table_name = 'relations' then
    if tg_op = 'UPDATE' then
      if (new.target_movie, new.source_movie) is not distinct from (old.target_movie, old.source_movie) then return null; end if;
    end if;
    rel := new.id;
    if not ((new.target_movie_id is null and new.target_movie <> '') or (new.source_movie_id is null and new.source_movie <> '')) then
      return null;
    end if;
  elsif not exists (select 1 from public.relations where (target_movie_id is null and target_movie <> '') or (source_movie_id is null and source_movie <> '')) then
    return null; -- película nueva y nada por enlazar
  end if;
  perform net.http_post(
    url := 'https://jjhjnmkacdngppjgqqez.supabase.co/functions/v1/api?action=completarInfluencia',
    body := jsonb_build_object('relation', rel),
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-interno', (select clave from app.interno)),
    timeout_milliseconds := 60000);
  return null;
end $$;
revoke all on function app.completar_influencia() from public;

create trigger completar_influencia after insert or update of target_movie, source_movie on public.relations
  for each row execute function app.completar_influencia();
create trigger completar_influencia after insert on public.movies
  for each row execute function app.completar_influencia();
