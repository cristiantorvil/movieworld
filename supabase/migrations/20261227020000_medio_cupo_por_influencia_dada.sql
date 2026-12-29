-- Cada influencia que da un director suma medio cupo, hacia arriba (antes: +1 fijo si daba alguna).
-- El tope de 60 se aplica a los cupos por películas; lo que suma por influir va aparte.
do $do$ declare def text := pg_get_viewdef('public.director_stats'::regclass, true); nueva text; begin
  nueva := regexp_replace(def, '0\.250001::double precision\)::integer \+\s*CASE\s+WHEN s\.n > 0 THEN 1\s+ELSE 0\s+END\) AS max_relations',
    '0.250001::double precision)::integer) + ceil(coalesce(s.n, 0) * 0.5)::integer AS max_relations');
  if nueva = def then raise exception 'No encontré el cupo extra por influir'; end if;
  execute 'create or replace view public.director_stats with (security_invoker = true) as ' || nueva;
end $do$;
