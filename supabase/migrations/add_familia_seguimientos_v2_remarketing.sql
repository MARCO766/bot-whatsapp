-- Remarketing CRM — columna aditiva de familia en seguimientos_v2.
-- NO ejecutar desde la aplicación. Aplicar en Supabase solo cuando se autorice el despliegue.
--
-- No reescribe contenido, estados ni programación de campañas.
-- El DEFAULT constante asigna seguimiento_crm_v2 a las filas que ya existen,
-- así conservan la identidad de Seguimiento CRM V2 sin un UPDATE de datos.
-- En PostgreSQL 11+ ese DEFAULT constante no reescribe la tabla.

ALTER TABLE public.seguimientos_v2
  ADD COLUMN IF NOT EXISTS familia text NOT NULL DEFAULT 'seguimiento_crm_v2';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'seguimientos_v2_familia_check'
      AND conrelid = 'public.seguimientos_v2'::regclass
  ) THEN
    ALTER TABLE public.seguimientos_v2
      ADD CONSTRAINT seguimientos_v2_familia_check
      CHECK (familia IN ('seguimiento_crm_v2', 'remarketing'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS seguimientos_v2_familia_dedup_idx
  ON public.seguimientos_v2 (usuario_id, cliente_numero, conexion_whatsapp_id, flujo_id, nodo_id, familia)
  WHERE estado IN ('pendiente', 'procesando');

COMMENT ON COLUMN public.seguimientos_v2.familia IS
  'Familia de la campaña. seguimiento_crm_v2 = nodo Seguimiento CRM V2. remarketing = nodo Remarketing. La deduplicación filtra por esta columna. La cancelación por respuesta sigue el flag cancelar_si_responde de cada fila.';
