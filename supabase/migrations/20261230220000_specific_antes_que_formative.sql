-- Specific reference pasa a ser el tipo 4 y Formative director el 5.
-- Se intercambian los números; cada influencia conserva su tipo. Correrla dos veces no hace nada.
do $do$
declare spec int; form int; s int; f int;
begin
  if exists (select 1 from public.relation_types where name = '4-Specific reference') then return; end if;
  select count(*) filter (where type_id = 5), count(*) filter (where type_id = 4) into spec, form from public.relations;
  update public.relation_types set name = name || ' (tmp)' where id in (4, 5);
  insert into public.relation_types (id, name, description)
    select 104 + (5 - id), case id when 5 then '4-Specific reference' else '5-Formative director' end, description
    from public.relation_types where id in (4, 5);
  -- 104 = Specific, 105 = Formative, mientras dura el cambio
  update public.relations set type_id = case type_id when 5 then 104 else 105 end where type_id in (4, 5);
  update public.relation_types v set name = n.name || ' ', description = n.description
    from public.relation_types n where n.id = v.id + 100 and v.id in (4, 5);
  update public.relations set type_id = type_id - 100 where type_id in (104, 105);
  delete from public.relation_types where id in (104, 105);
  update public.relation_types set name = btrim(name) where id in (4, 5);
  select count(*) filter (where type_id = 4), count(*) filter (where type_id = 5) into s, f from public.relations;
  if s <> spec or f <> form then raise exception 'conteo % % / % %', s, spec, f, form; end if;
end $do$;
update public.guides set updated_at = now(), body = replace(body,
  'General > Formative director > Specific reference > Favorite movie.',
  'General > Specific reference > Formative director > Favorite movie.')
where id = 'influencias';
