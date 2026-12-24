-- La Sheet en uso suma 1 cupo a quien influye a otros (aplicarMaxRelations en el repo decía 2).
do $do$ declare def text := pg_get_viewdef('public.director_stats'::regclass); nueva text; begin
  nueva := replace(def, 'THEN 2', 'THEN 1');
  if nueva = def then raise exception 'No encontré el cupo extra'; end if;
  execute 'create or replace view public.director_stats with (security_invoker = true) as ' || nueva;
end $do$;
