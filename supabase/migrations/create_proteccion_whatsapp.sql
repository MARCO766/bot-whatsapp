-- Protección WhatsApp — tablas nuevas.
-- Ejecutar a mano en Supabase → SQL Editor. Una vez.
--
-- No altera tablas existentes.
-- No inserta, actualiza ni borra filas.
-- No guarda tokens.
-- No hay foreign key: desconectar una línea en conexiones_whatsapp
-- no borra ni modifica este historial, y tampoco bloquea ese DELETE.

create table if not exists public.proteccion_whatsapp_estado (
  id uuid primary key default gen_random_uuid(),
  usuario_id uuid not null,
  conexion_whatsapp_id uuid not null,
  phone_id text not null,
  display_phone_number text,
  quality_rating text,
  status text,
  messaging_limit_tier text,
  throughput_level text,
  consulta_ok boolean not null default false,
  error_codigo text,
  error_detalle text,
  consultado_en timestamptz,
  actualizado_en timestamptz not null default now()
);

comment on table public.proteccion_whatsapp_estado is
  'Última lectura de calidad por usuario y línea. Sin token. Sobrevive al desconectar el número.';

comment on column public.proteccion_whatsapp_estado.usuario_id is
  'Mismo tipo que conexiones_whatsapp.usuario_id y crm_usuarios.id: uuid.';

comment on column public.proteccion_whatsapp_estado.conexion_whatsapp_id is
  'Mismo tipo que conexiones_whatsapp.id: uuid. Sin FK para conservar la fila si la línea se borra.';

create unique index if not exists proteccion_whatsapp_estado_usuario_conexion_uidx
  on public.proteccion_whatsapp_estado (usuario_id, conexion_whatsapp_id);

create table if not exists public.proteccion_whatsapp_alertas (
  id uuid primary key default gen_random_uuid(),
  usuario_id uuid not null,
  conexion_whatsapp_id uuid not null,
  phone_id text not null,
  campo text not null,
  valor_anterior text,
  valor_nuevo text,
  creado_en timestamptz not null default now()
);

comment on table public.proteccion_whatsapp_alertas is
  'Historial de cambios de calidad por usuario y línea. Sin token. No se borra al desconectar.';

comment on column public.proteccion_whatsapp_alertas.usuario_id is
  'Tenant MacBot (uuid). El listado del Panel filtra por esta columna.';

comment on column public.proteccion_whatsapp_alertas.conexion_whatsapp_id is
  'Línea (uuid) a la que pertenece el cambio. Sin FK.';

create index if not exists proteccion_whatsapp_alertas_usuario_creado_idx
  on public.proteccion_whatsapp_alertas (usuario_id, creado_en desc);

alter table public.proteccion_whatsapp_estado enable row level security;
alter table public.proteccion_whatsapp_alertas enable row level security;

revoke all on table public.proteccion_whatsapp_estado from public;
revoke all on table public.proteccion_whatsapp_estado from anon;
revoke all on table public.proteccion_whatsapp_estado from authenticated;

revoke all on table public.proteccion_whatsapp_alertas from public;
revoke all on table public.proteccion_whatsapp_alertas from anon;
revoke all on table public.proteccion_whatsapp_alertas from authenticated;

drop policy if exists proteccion_whatsapp_estado_service_role_all
  on public.proteccion_whatsapp_estado;

create policy proteccion_whatsapp_estado_service_role_all
  on public.proteccion_whatsapp_estado
  for all
  to service_role
  using (true)
  with check (true);

drop policy if exists proteccion_whatsapp_alertas_service_role_all
  on public.proteccion_whatsapp_alertas;

create policy proteccion_whatsapp_alertas_service_role_all
  on public.proteccion_whatsapp_alertas
  for all
  to service_role
  using (true)
  with check (true);

grant select, insert, update on table public.proteccion_whatsapp_estado to service_role;
grant select, insert on table public.proteccion_whatsapp_alertas to service_role;
