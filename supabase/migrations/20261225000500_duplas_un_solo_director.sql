-- Películas codirigidas: la influencia se carga en un solo director.
update public.guides set updated_at = now(), body = replace(body,
  E'\n\nWHAT COUNTS',
  E'\n- Co-directed films: load the influence once, on only one of the co-directors, never repeated for each. On the receiving side choose the one who made the statement; if unclear, the one being researched. On the influencing side choose one of the two.\n\nWHAT COUNTS')
where id = 'influencias' and body not like '%Co-directed films: load%';
