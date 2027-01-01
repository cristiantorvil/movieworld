-- Dar influencias cuesta medio cupo cada una, pero nunca más de la mitad de los cupos ganados por películas.
-- Máximo = cupos por películas + influencias dadas - costo, así libres = cupos por películas - recibidas - costo.
do $do$ declare def text := pg_get_viewdef('public.director_stats'::regclass, true); nueva text;
  pelis text := 'LEAST(60, floor(COALESCE(p.points, 0::double precision) + 0.250001::double precision)::integer)';
begin
  nueva := replace(def, pelis || ' + ceil(COALESCE(s.n, 0::bigint)::numeric * 0.5)::integer AS max_relations',
    '(' || pelis || ' + COALESCE(s.n, 0::bigint) - LEAST(' || pelis || ' / 2, COALESCE(s.n, 0::bigint) / 2))::integer AS max_relations');
  if nueva = def then raise exception 'No encontré el cupo por influir'; end if;
  execute 'create or replace view public.director_stats with (security_invoker = true) as ' || nueva;
end $do$;
