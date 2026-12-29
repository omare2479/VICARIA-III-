# Sistema de Inscripciones – Cursos de Vicaría III

Sistema web de inscripciones para cursos de formación de la **Vicaría III** con soporte dual de base de datos:
- **En la nube (100% gratis):** **Supabase (PostgreSQL)** + **Render (plan gratuito)**
- **En local (Windows):** **SQLite** integrado (`data/vicaria3.db`) sin instalar dependencias.

## Funciones principales

1. **Registro Manual y por Google Forms:**
   - Formulario público por pestañas de grupos (`Grupo 1`, `Grupo 2`, `Grupo 3`, `Individual S/ 10`, `Charla Magistral`) con comprobante imprimible.
   - Importación directa desde Excel/CSV de Google Forms y **sincronización automática cada 24 horas** desde Google Sheets.
2. **Panel de Administración (`/admin`, PIN inicial `1234`):**
   - Vista dividida **Por Curso y Horario**, **Por Pago (S/ recaudado vs. por cobrar)** e **Inscripciones**.
   - Enlaces directos a **WhatsApp** y **comprobantes Yape**, exportación a CSV (Excel) y respaldos.

## Cómo ejecutar en local (Windows)

Haz doble clic en `iniciar_inscripciones_vicaria3.bat` y abre:
- Formulario público: `http://127.0.0.1:3033`
- Panel administrador: `http://127.0.0.1:3033/admin`

## Cómo publicar gratis en Internet (GitHub + Render + Supabase)

1. **Crear base de datos gratis en Supabase:**
   - Crea un proyecto en [supabase.com](https://supabase.com).
   - Ve a **SQL Editor → New query**, pega el contenido de `supabase-schema.sql` y haz clic en **Run**.
   - Copia en **Project Settings → API** tu `Project URL` (`SUPABASE_URL`) y tu `service_role` key (`SUPABASE_SERVICE_ROLE_KEY`).
2. **Desplegar el servidor gratis en Render:**
   - Entra a [render.com](https://render.com) → **New → Web Service** y conecta este repositorio de GitHub (`inscripciones-vicaria-iii`).
   - Render detectará el `Dockerfile` / `render.yaml` en el plan **Free**.
   - Agrega las variables de entorno:
     - `SUPABASE_URL`
     - `SUPABASE_SERVICE_ROLE_KEY`
     - `ADMIN_PIN` (ej. `1234` o el PIN que prefieras)
3. **¡Listo!** Render te dará una URL pública `https://...onrender.com` que guarda todas las inscripciones de forma permanente en Supabase.
