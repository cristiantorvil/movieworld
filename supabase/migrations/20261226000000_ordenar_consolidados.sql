-- Ordena los bloques "N Director — Tipo" de un consolidado de mayor a menor N (cantidad de citas).
-- Los empates conservan su orden y ninguna línea se pierde: los bloques se mueven enteros, dentro de su sección.
create index if not exists movies_titulo_con_numero on public.movies (lower(title)) where title ~ '^\d';

create or replace function public.encabezado_n(linea text, suelto boolean default false) returns int
language sql stable set search_path = '' as $$
  select n from (select m, resto, case
    when m is null then null
    -- Títulos que parten con un número: "12 Angry Men", "71 Fragments of a Chronology of Chance".
    when resto ~ '^(or \d|Variations on|Fragments of|Years\M|Angry Men|Months,|Star Hotel|(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\w* \d{4})' then null
    when resto ~* ('\s([—–]-?\s*|-\s+)((tipos?|types?):?\s+)?(\d\s*-\s*)?' || tipo) and resto !~* ('\s—\s.*\s—\s+' || tipo) then m[1]::int
    when resto ~* ('^[^—]*\[[^\]]*\]\s+—\s+' || tipo) or resto ~* ('\s—\s+\d-' || tipo) then m[1]::int
    when resto ~ '\s—\s+\[(TYPE|TIPO) PEND' or resto ~ '\s—\s+\d(/\d)*\s*$' then m[1]::int
    when suelto and resto !~ '—' then m[1]::int
  end as n
  from (select regexp_match(linea, '^[\s#*_]*(\d{1,3})\s*⚑?\s+(?:—\s+)?([^\W\d].*)$') as m) a,
  lateral (select m[2] as resto, '(narrative|technical|general|formative|specific|favou?rite|conscious|critical|direct)(\s+(influence|reference|director|movie|rejection|analysis|adaptation|statement)|\s*(/|$))' as tipo) b) c
  where n is not null and not exists (select 1 from public.movies x where x.title ~ '^\d'
    and lower(x.title) = lower(m[1] || ' ' || trim(split_part(resto, ' — ', 1))))
$$;

create or replace function public.ordenar_consolidado(texto text) returns text
language plpgsql stable set search_path = '' as $$
declare
  lineas text[] := string_to_array(texto, E'\n');
  suelto boolean := texto ~ '^⚑⚑ (FORMATO NO RECONOCIDO|UNRECOGNIZED FORMAT)';
  salida text[] := '{}'; bloques text[] := '{}'; numeros int[] := '{}'; huecos text[] := '{}';
  linea text; n int; corte boolean; actual text[]; cola text[]; i int;
begin
  if texto is null or texto = '' then return texto; end if;
  foreach linea in array lineas || array[null::text] loop
    corte := linea is null or linea ~* '^\s*(---|===|#+\s|(sources?|fuentes?)\M[^—]*:?\s*$)';
    n := case when corte then null else public.encabezado_n(linea, suelto) end;
    if actual is not null and (corte or n is not null) then
      -- Las líneas en blanco del final quedan en su lugar, no viajan con el bloque.
      cola := '{}';
      while actual[cardinality(actual)] ~ '^\s*$' loop
        cola := actual[cardinality(actual)] || cola; actual := actual[1:cardinality(actual) - 1];
      end loop;
      bloques := bloques || array_to_string(actual, E'\n'); huecos := huecos || coalesce(E'\n' || nullif(array_to_string(cola, E'\n'), ''), case when cardinality(cola) > 0 then E'\n' else '' end);
      actual := null;
    end if;
    if corte and cardinality(bloques) > 0 then
      select salida || array_agg(o.b || h.h order by o.k) into salida
      from (select b, row_number() over (order by num desc, k) as k from unnest(bloques, numeros) with ordinality u(b, num, k)) o
      join unnest(huecos) with ordinality h(h, k) on h.k = o.k;
      bloques := '{}'; numeros := '{}'; huecos := '{}';
    end if;
    if n is not null then actual := array[linea]; numeros := numeros || n;
    elsif actual is not null then actual := actual || linea;
    elsif linea is not null then salida := salida || linea;
    end if;
  end loop;
  return array_to_string(salida, E'\n');
end $$;

revoke execute on function public.encabezado_n(text, boolean), public.ordenar_consolidado(text) from public, anon, authenticated;
