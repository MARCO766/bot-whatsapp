-- Bucket exclusivo para multimedia NUEVA del Flow Builder.
-- Ejecutar a mano en el SQL Editor de Supabase, en este orden.
--
-- No mueve, no borra y no reescribe archivos existentes.
-- No toca los buckets archivos, seguimiento-v2-media ni rm24h-media.
-- No modifica flujos_builder, flujos_builder_versiones ni mensajes.
--
-- Las carpetas imagenes, videos, audios y documentos aparecen solas
-- cuando el servidor sube el primer archivo de cada tipo.
--
-- Modelo de acceso:
--   * El bucket es público para que WhatsApp y el builder abran la URL
--     /storage/v1/object/public/flujos-media/... igual que hoy con archivos.
--   * Las subidas las hace solo el servidor, con service_role, y solo dentro
--     de {carpeta}/{id de la sesión}/.
--   * No se crean políticas INSERT, UPDATE ni DELETE para anon ni authenticated.
--     Sin esas políticas, la anon key no puede escribir ni borrar.
--   * Tampoco se crea una política SELECT de listado: la URL pública no la
--     necesita y una política de listado permitiría enumerar archivos ajenos.

-- 1) Crear el bucket. Si ya existe, solo garantiza que sea público y que el
--    tope no quede por debajo de 15 MB (el video del builder).
insert into storage.buckets (id, name, public, file_size_limit)
values ('flujos-media', 'flujos-media', true, 15728640)
on conflict (id) do update
set
  public = true,
  file_size_limit = greatest(
    coalesce(storage.buckets.file_size_limit, 0),
    excluded.file_size_limit
  );

-- 2) Confirmar. Debe devolver una fila: public = true, file_size_limit >= 15728640.
select id, name, public, file_size_limit
from storage.buckets
where id = 'flujos-media';

-- 3) Confirmar que este script no dejó políticas de cliente sobre el bucket.
--    El resultado esperado es cero filas.
select pol.polname, pol.polcmd
from pg_policy pol
join pg_class cls on cls.oid = pol.polrelid
join pg_namespace nsp on nsp.oid = cls.relnamespace
where nsp.nspname = 'storage'
  and cls.relname = 'objects'
  and pol.polname like 'flujos_media%';
