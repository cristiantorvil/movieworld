-- Clave de acceso de MovieWorld (hash bcrypt). La usa la Edge Function `api`; nada de esto se ve desde la API pública.
create schema if not exists app;
revoke all on schema app from public, anon, authenticated;
create table app.acceso (
  unico boolean primary key default true check (unico),
  hash text not null,
  creado timestamptz not null default now()
);
alter table app.acceso enable row level security;
