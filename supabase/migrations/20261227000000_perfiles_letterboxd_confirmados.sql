-- Un perfil de Letterboxd solo cuenta si una fuente confirma que es del director.
update public.guides set updated_at = now(), body = replace(body,
  '- Check Letterboxd and the BFI ballot before any general search.',
  '- Check Letterboxd and the BFI ballot before any general search.
- A Letterboxd profile counts only if something confirms it belongs to the director: Letterboxd marks it as theirs, Letterboxd or the press links to it, or the director''s own site or social account does. A matching first name, nickname or username is not proof. If it is not confirmed, leave it out, and give the username and the proof in the source when you do use one.')
where id = 'investigar' and body not like '%A Letterboxd profile counts only if%';
