-- Si el director lista o elogia la película y el vínculo lo pone solo un crítico, es Favorite movie.
update public.guides set updated_at = now(), body = replace(body,
  '- "Direct adaptation" is deprecated',
  '- If the director lists or praises that film and only a critic links it to the work, it is Favorite movie, not Critical analysis. Critical analysis is for films the director says nothing about.
- "Direct adaptation" is deprecated')
where id = 'influencias' and body not like '%only a critic links it%';
update public.relation_types set description = description || ' Nor this: the director lists or praises that film (Favorite movie).'
where name like '%-Critical analysis' and description not like '%Nor this:%';
