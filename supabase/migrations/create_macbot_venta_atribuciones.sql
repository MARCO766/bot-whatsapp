-- Ventas atribuidas a anuncios CTWA de Meta.
-- Ejecutar en Supabase → SQL Editor SOLO tras revisión.
-- NO ejecutar desde el agente.
--
-- PENDIENTE: el runtime de Ventas por Anuncios depende de esta tabla.
-- Esta migración es para una instalación nueva:
--   - crea macbot_venta_atribuciones
--   - solo admite ventas con source_type = 'ad' y ctwa_ad_id válido
--   - NO atribuye ventas históricas
--   - NO modifica crm_conversiones ni macbot_ctwa_leads
--   - NO borra ni reescribe filas existentes
--
-- CREATE TABLE IF NOT EXISTS no altera una tabla ya creada.
-- Si esta tabla ya existe con el esquema anterior (estado sin_atribucion),
-- no reejecutar este archivo como si actualizara columnas o restricciones.
-- Usar el ALTER documentado en:
-- supabase/migrations/alter_macbot_venta_atribuciones_solo_atribuidas.sql
--
-- Cada conversión atribuida puede tener como máximo una venta.
-- Si llega un anuncio válido más reciente anterior a la venta, la fila se
-- actualiza de forma condicional. Nunca se atribuye un anuncio posterior.
-- La identidad de la venta es conversion_id, no el teléfono.

create table if not exists public.macbot_venta_atribuciones (
  id uuid primary key default gen_random_uuid(),
  conversion_id uuid not null,
  usuario_id uuid not null,
  cliente_numero text not null,
  conexion_whatsapp_id uuid null,
  ctwa_ad_id text not null,
  source_type text not null,
  evento_en timestamptz not null,
  lead_id uuid null,
  lead_message_id text null,
  estado text not null,
  motivo text not null,
  valor numeric not null default 0,
  moneda text not null default 'BOB',
  conversion_creado_en timestamptz not null,
  flujo_id uuid null,
  creado_en timestamptz not null default now(),

  constraint macbot_venta_atribuciones_conversion_unique unique (conversion_id),
  constraint macbot_venta_atribuciones_estado_valido check (
    estado = 'atribuida'
  ),
  constraint macbot_venta_atribuciones_cliente_nonempty check (
    char_length(trim(cliente_numero)) > 0
  ),
  constraint macbot_venta_atribuciones_ad_nonempty check (
    char_length(trim(ctwa_ad_id)) > 0
  ),
  constraint macbot_venta_atribuciones_source_ad check (
    source_type = 'ad'
  ),
  constraint macbot_venta_atribuciones_motivo_nonempty check (
    char_length(trim(motivo)) > 0
  ),
  constraint macbot_venta_atribuciones_moneda_nonempty check (
    char_length(trim(moneda)) > 0
  ),
  constraint macbot_venta_atribuciones_valor_nonneg check (
    valor >= 0
  )
);

comment on table public.macbot_venta_atribuciones is
  'Ventas asociadas a un lead de anuncio Meta con ctwa_ad_id válido. Una fila por conversion_id.';

comment on column public.macbot_venta_atribuciones.conversion_id is
  'crm_conversiones.id. Clave de idempotencia: una conversión atribuida, una venta.';

comment on column public.macbot_venta_atribuciones.evento_en is
  'evento_en del lead de anuncio atribuido. Debe ser anterior a la conversión.';

comment on column public.macbot_venta_atribuciones.estado is
  'Siempre atribuida. Esta tabla no guarda ventas sin anuncio válido.';

comment on column public.macbot_venta_atribuciones.motivo is
  'ultimo_anuncio_anterior.';

comment on column public.macbot_venta_atribuciones.conversion_creado_en is
  'creado_en de crm_conversiones. El panel filtra el periodo con esta fecha.';

comment on column public.macbot_venta_atribuciones.valor is
  'Importe copiado de la conversión atribuida, para ingresos del panel.';

comment on column public.macbot_venta_atribuciones.moneda is
  'Moneda copiada de la conversión atribuida. No se suma entre monedas distintas.';

comment on column public.macbot_venta_atribuciones.flujo_id is
  'crm_conversiones.flujo_id de la conversión atribuida. El panel filtra por este valor cuando Métricas selecciona un flujo.';

create index if not exists macbot_venta_atribuciones_usuario_conversion_idx
  on public.macbot_venta_atribuciones (usuario_id, conversion_creado_en desc);

create index if not exists macbot_venta_atribuciones_anuncio_idx
  on public.macbot_venta_atribuciones (usuario_id, ctwa_ad_id, conversion_creado_en desc);

create index if not exists macbot_venta_atribuciones_cliente_idx
  on public.macbot_venta_atribuciones (usuario_id, cliente_numero, conexion_whatsapp_id, conversion_creado_en desc);

create index if not exists macbot_venta_atribuciones_flujo_idx
  on public.macbot_venta_atribuciones (usuario_id, flujo_id, conversion_creado_en desc)
  where flujo_id is not null;

do $$
begin
  if exists (
    select 1 from information_schema.tables
    where table_schema = 'public' and table_name = 'crm_conversiones'
  ) then
    alter table public.macbot_venta_atribuciones
      drop constraint if exists macbot_venta_atribuciones_conversion_id_fkey;
    alter table public.macbot_venta_atribuciones
      add constraint macbot_venta_atribuciones_conversion_id_fkey
      foreign key (conversion_id) references public.crm_conversiones (id) on delete cascade;
  end if;
exception when others then
  raise notice 'Omitida FK conversion macbot_venta_atribuciones: %', sqlerrm;
end $$;

do $$
begin
  if exists (
    select 1 from information_schema.tables
    where table_schema = 'public' and table_name = 'crm_usuarios'
  ) then
    alter table public.macbot_venta_atribuciones
      drop constraint if exists macbot_venta_atribuciones_usuario_id_fkey;
    alter table public.macbot_venta_atribuciones
      add constraint macbot_venta_atribuciones_usuario_id_fkey
      foreign key (usuario_id) references public.crm_usuarios (id) on delete cascade;
  end if;
exception when others then
  raise notice 'Omitida FK usuario macbot_venta_atribuciones: %', sqlerrm;
end $$;

do $$
begin
  if exists (
    select 1 from information_schema.tables
    where table_schema = 'public' and table_name = 'conexiones_whatsapp'
  ) then
    alter table public.macbot_venta_atribuciones
      drop constraint if exists macbot_venta_atribuciones_conexion_whatsapp_id_fkey;
    alter table public.macbot_venta_atribuciones
      add constraint macbot_venta_atribuciones_conexion_whatsapp_id_fkey
      foreign key (conexion_whatsapp_id)
      references public.conexiones_whatsapp (id) on delete set null;
  end if;
exception when others then
  raise notice 'Omitida FK conexion macbot_venta_atribuciones: %', sqlerrm;
end $$;

do $$
begin
  if exists (
    select 1 from information_schema.tables
    where table_schema = 'public' and table_name = 'macbot_ctwa_leads'
  ) then
    alter table public.macbot_venta_atribuciones
      drop constraint if exists macbot_venta_atribuciones_lead_id_fkey;
    alter table public.macbot_venta_atribuciones
      add constraint macbot_venta_atribuciones_lead_id_fkey
      foreign key (lead_id) references public.macbot_ctwa_leads (id) on delete set null;
  end if;
exception when others then
  raise notice 'Omitida FK lead macbot_venta_atribuciones: %', sqlerrm;
end $$;

alter table public.macbot_venta_atribuciones enable row level security;

drop policy if exists macbot_venta_atribuciones_service_role_all
  on public.macbot_venta_atribuciones;

create policy macbot_venta_atribuciones_service_role_all
  on public.macbot_venta_atribuciones
  for all
  to service_role
  using (true)
  with check (true);

grant select, insert on public.macbot_venta_atribuciones to service_role;

grant update (
  ctwa_ad_id,
  source_type,
  evento_en,
  lead_id,
  lead_message_id,
  motivo
) on public.macbot_venta_atribuciones to service_role;
