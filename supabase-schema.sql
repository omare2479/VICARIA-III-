-- =====================================================================
-- Esquema de Base de Datos en Supabase (PostgreSQL)
-- Sistema de Inscripciones – Cursos de Vicaría III
-- Ejecuta este script una sola vez en: Supabase -> SQL Editor -> New query
-- =====================================================================

CREATE TABLE IF NOT EXISTS courses (
  id BIGSERIAL PRIMARY KEY,
  nombre TEXT NOT NULL,
  grupo TEXT DEFAULT '',
  precio NUMERIC(10, 2) DEFAULT 0,
  descripcion TEXT DEFAULT '',
  horario TEXT DEFAULT '',
  sesiones_json TEXT DEFAULT '[]',
  modalidad TEXT DEFAULT 'Presencial / Virtual',
  fecha_inicio TEXT DEFAULT '',
  sede TEXT DEFAULT 'Vicaría III',
  cupo_maximo INTEGER DEFAULT 100,
  activo INTEGER DEFAULT 1,
  creado_en TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS inscriptions (
  id BIGSERIAL PRIMARY KEY,
  folio TEXT UNIQUE NOT NULL,
  curso_id BIGINT NOT NULL REFERENCES courses(id) ON DELETE RESTRICT,
  nombre_completo TEXT NOT NULL,
  telefono TEXT NOT NULL,
  correo TEXT DEFAULT '',
  fecha_nacimiento TEXT DEFAULT '',
  edad INTEGER,
  parroquia TEXT DEFAULT '',
  perfil TEXT DEFAULT '',
  comprobante_pago TEXT DEFAULT '',
  monto_pagado NUMERIC(10, 2) DEFAULT 0,
  fecha_inscripcion TEXT DEFAULT '',
  fecha_pago TEXT DEFAULT '',
  observaciones TEXT DEFAULT '',
  origen TEXT DEFAULT 'Manual',
  estado TEXT DEFAULT 'Pendiente',
  creado_en TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS expenses (
  id BIGSERIAL PRIMARY KEY,
  concepto TEXT NOT NULL,
  monto NUMERIC(10, 2) NOT NULL DEFAULT 0,
  fecha TEXT DEFAULT '',
  comprobante_url TEXT DEFAULT '',
  observaciones TEXT DEFAULT '',
  creado_en TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_inscriptions_curso_id ON inscriptions(curso_id);
CREATE INDEX IF NOT EXISTS idx_inscriptions_estado ON inscriptions(estado);
CREATE INDEX IF NOT EXISTS idx_expenses_fecha ON expenses(fecha);

-- Seguridad RLS: bloquea acceso directo anónimo por Data API;
-- el servidor Node.js accede de forma segura usando SUPABASE_SERVICE_ROLE_KEY.
ALTER TABLE courses ENABLE ROW LEVEL SECURITY;
ALTER TABLE inscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE expenses ENABLE ROW LEVEL SECURITY;

-- PIN inicial por defecto: 1234 (SHA-256 de 'vicaria3-pin::1234')
INSERT INTO settings (key, value)
VALUES ('admin_pin_hash', 'e3d6bad3b424236e1639b0367bb58d98186a1eaee4dcf94a19056065fc10c77f')
ON CONFLICT (key) DO NOTHING;

-- Cursos iniciales de Vicaría III (solo si la tabla está vacía)
INSERT INTO courses (nombre, grupo, precio, descripcion, horario, sesiones_json, modalidad, fecha_inicio, sede, cupo_maximo, activo)
SELECT * FROM (VALUES
  (
    'Paquete Grupo 1: Nuevos Catequistas (S/ 30.00)',
    'Grupo 1',
    30.00,
    'Incluye los 4 cursos del Grupo 1 para nuevos catequistas (menos de 2 años).',
    '8:00 – 9:00 pm y 9:00 – 10:00 pm',
    '[{"periodo":"04 al 15 ene","horario":"8:00 – 9:00 pm","curso":"Introducción al Catecismo I / Profesión de Fe"},{"periodo":"04 al 15 ene","horario":"9:00 – 10:00 pm","curso":"Introducción a la Sagrada Escritura"},{"periodo":"18 al 29 ene","horario":"8:00 – 9:00 pm","curso":"Animación Bíblica de la Catequesis"},{"periodo":"18 al 29 ene","horario":"9:00 – 10:00 pm","curso":"Espiritualidad e Identidad del Catequista"}]',
    'Presencial / Virtual',
    '04 al 29 de enero',
    'Vicaría III',
    100,
    1
  ),
  (
    'Paquete Grupo 2: Catequistas con 2 + años de experiencia (S/ 30.00)',
    'Grupo 2',
    30.00,
    'Incluye los 4 cursos del Grupo 2 para catequistas con 2 o más años de experiencia.',
    '8:00 – 9:00 pm y 9:00 – 10:00 pm',
    '[{"periodo":"04 al 15 ene","horario":"8:00 – 9:00 pm","curso":"Catecismo II: Sacramentos y Participación Litúrgica"},{"periodo":"04 al 15 ene","horario":"9:00 – 10:00 pm","curso":"Eclesiología y Evangelización"},{"periodo":"18 al 29 ene","horario":"8:00 – 9:00 pm","curso":"Catecismo IV: Vida espiritual como camino de santidad"},{"periodo":"18 al 29 ene","horario":"9:00 – 10:00 pm","curso":"Catecismo III: Moral Cristiana / Vida en Cristo"}]',
    'Presencial / Virtual',
    '04 al 29 de enero',
    'Vicaría III',
    100,
    1
  ),
  (
    'Paquete Grupo 3: Agentes Pastorales (S/ 30.00)',
    'Grupo 3',
    30.00,
    'Incluye los 4 cursos del Grupo 3 para agentes pastorales.',
    '8:00 – 9:00 pm y 9:00 – 10:00 pm',
    '[{"periodo":"04 al 15 ene","horario":"8:00 – 9:00 pm","curso":"Libros del Antiguo Testamento"},{"periodo":"04 al 15 ene","horario":"9:00 – 10:00 pm","curso":"Cristología / Evangelios"},{"periodo":"18 al 29 ene","horario":"8:00 – 9:00 pm","curso":"Acompañamiento y discernimiento espiritual"},{"periodo":"18 al 29 ene","horario":"9:00 – 10:00 pm","curso":"Libros del Nuevo Testamento"}]',
    'Presencial / Virtual',
    '04 al 29 de enero',
    'Vicaría III',
    100,
    1
  ),
  (
    'Elección de curso o taller individual (S/ 10.00)',
    'Individual',
    10.00,
    'Inscripción a cualquier curso o taller individual de la programación (S/ 10.00 cada uno).',
    '8:00 – 9:00 pm o 9:00 – 10:00 pm',
    '[{"periodo":"04 al 29 ene","horario":"8:00 – 9:00 pm / 9:00 – 10:00 pm","curso":"Curso o taller individual a elección (S/ 10.00 c/u)"}]',
    'Presencial / Virtual',
    '04 al 29 de enero',
    'Vicaría III',
    100,
    1
  ),
  (
    'Charla Magistral – 29 de enero (Ingreso libre)',
    'Charla Magistral',
    0.00,
    'Charla Magistral de clausura (29 de enero). Ingreso libre, requiere registro.',
    '29 de enero',
    '[{"periodo":"29 de enero","horario":"Horario de clausura","curso":"Charla Magistral (Ingreso libre)"}]',
    'Presencial / Virtual',
    '29 de enero',
    'Vicaría III',
    200,
    1
  )
) AS seed(nombre, grupo, precio, descripcion, horario, sesiones_json, modalidad, fecha_inicio, sede, cupo_maximo, activo)
WHERE NOT EXISTS (SELECT 1 FROM courses);
