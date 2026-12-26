-- El puntaje de cada película se divide entre sus directores: 50% si son dos, 33% si son tres.
-- Sin mínimo: quien no junta un cupo queda en 0.
do $do$ declare def text := pg_get_viewdef('public.director_stats'::regclass, true); nueva text; begin
  nueva := regexp_replace(def, '(END\s*-\s*1\)::double precision)\)', '\1 / (select count(*) from public.movie_directors c where c.movie_id = m.id))');
  if nueva = def then raise exception 'No encontré el puntaje por película'; end if;
  execute 'create or replace view public.director_stats with (security_invoker = true) as ' || nueva;
end $do$;
