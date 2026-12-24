do $do$ begin
  execute replace(pg_get_functiondef('importar.cargar()'::regprocedure),
    'c->>0 || c->>7 || (c->>28)', '(c->>0) || (c->>7) || (c->>28)');
end $do$;
