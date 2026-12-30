-- Lee fichas de TMDB a través de la función "api", que tiene la clave. Solo consulta: no cambia el catálogo.
-- Uso: select app.pedir_tmdb(array['379','tv1920']);  y a los segundos, con el número que devuelve:
--      select content::jsonb->'results' from net._http_response where id = <número>;
create function app.pedir_tmdb(ids text[]) returns bigint language sql security definer set search_path = '' as $$
  select net.http_post(
    url := 'https://jjhjnmkacdngppjgqqez.supabase.co/functions/v1/api?action=tmdbInterno',
    body := jsonb_build_object('ids', to_jsonb(ids)),
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-interno', (select clave from app.interno)),
    timeout_milliseconds := 60000);
$$;
revoke all on function app.pedir_tmdb(text[]) from public;
