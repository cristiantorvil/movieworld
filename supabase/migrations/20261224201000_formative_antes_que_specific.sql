-- La precedencia queda igual que la numeración de la app: Formative director (4) antes que Specific reference (5).
update public.guides set updated_at = now(), body = replace(body,
  'General > Specific reference > Formative director > Favorite movie.',
  'General > Formative director > Specific reference > Favorite movie.')
where id = 'influencias';
