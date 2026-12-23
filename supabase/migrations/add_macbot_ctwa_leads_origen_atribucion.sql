-- Conservación de origen CTWA para atribución futura de ventas.
-- Ejecutar en Supabase → SQL Editor SOLO tras revisión.
-- NO ejecutar desde el agente.
--
-- Esta migración:
--   - agrega columnas nullable a macbot_ctwa_leads
--   - NO actualiza ni borra filas históricas
--   - NO cambia el nodo Conversión, la API de Ventas por Anuncios ni el routing
--
-- Filas ya existentes quedan con source_type y evento_en en NULL.
-- No se infiere el tipo de origen ni se reescribe created_at.

alter table public.macbot_ctwa_leads
  add column if not exists source_type text null;

alter table public.macbot_ctwa_leads
  add column if not exists evento_en timestamptz null;

comment on column public.macbot_ctwa_leads.ctwa_ad_id is
  'referral.source_id normalizado (trim). Snapshot del origen; no decide routing. No implica por sí solo que sea un anuncio.';

comment on column public.macbot_ctwa_leads.source_type is
  'referral.source_type tal como llegó (p.ej. ad o post). NULL si Meta no lo envió o en filas anteriores a esta columna.';

comment on column public.macbot_ctwa_leads.evento_en is
  'Fecha original del mensaje WhatsApp (message.timestamp). Distinta de created_at, que es la hora de inserción.';

comment on column public.macbot_ctwa_leads.created_at is
  'Hora de inserción en el ledger. No sustituye a evento_en para ordenar el origen respecto de una compra.';

-- Lectura futura por cliente + línea, ordenada por la fecha original del evento.
-- conexion_whatsapp_id puede ser NULL; el índice igual sirve para el filtro por tenant y contacto.
create index if not exists macbot_ctwa_leads_cliente_evento_idx
  on public.macbot_ctwa_leads (usuario_id, cliente_numero, conexion_whatsapp_id, evento_en desc);
