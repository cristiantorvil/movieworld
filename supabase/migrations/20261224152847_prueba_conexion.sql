create table public.prueba_conexion (
  id bigint generated always as identity primary key,
  texto text not null,
  creado timestamptz not null default now()
);
alter table public.prueba_conexion enable row level security;
insert into public.prueba_conexion (texto) values ('Hola desde el chat, ñandú y 8½');
