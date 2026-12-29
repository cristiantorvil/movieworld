-- Las series cuentan igual que las películas: ya no piden visto bueno.
update public.guides
set body = replace(body, '- Raise a flag, do not decide: TV series, artists outside cinema,',
  E'- TV series count like films, both as influence and as influenced work; no flag needed.\n- Raise a flag, do not decide: artists outside cinema,')
where id = 'influencias';
