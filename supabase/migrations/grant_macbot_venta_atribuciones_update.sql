-- GRANT pendiente: permitir UPDATE condicional en macbot_venta_atribuciones.
-- Ejecutar en Supabase → SQL Editor SOLO tras revisión.
-- NO ejecutar desde el agente.
--
-- El runtime sube una atribución existente al anuncio válido más reciente
-- anterior a la venta. El UPDATE filtra por conversion_id y solo aplica si
-- el lead nuevo es estrictamente más reciente que el ya guardado.
--
-- Esta migración:
--   - revoca cualquier UPDATE general de tabla concedido a service_role
--   - concede UPDATE solo sobre ctwa_ad_id, source_type, evento_en,
--     lead_id, lead_message_id y motivo
--   - conserva SELECT e INSERT de service_role
--   - NO concede permisos a anon, authenticated ni public
--   - NO crea conversiones
--   - NO borra atribuciones
--   - NO modifica crm_conversiones ni macbot_ctwa_leads
--   - NO reescribe filas por sí sola
--
-- REVOKE y GRANT se pueden repetir sin error.
-- Sin este GRANT, el INSERT sigue siendo idempotente y la venta no se revierte,
-- pero una atribución ya guardada no podrá subir al anuncio más reciente.

revoke update on public.macbot_venta_atribuciones from service_role;

grant update (
  ctwa_ad_id,
  source_type,
  evento_en,
  lead_id,
  lead_message_id,
  motivo
) on public.macbot_venta_atribuciones to service_role;
