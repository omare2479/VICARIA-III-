if (process.env.SUPABASE_URL && (process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY)) {
  module.exports = require('./db-supabase');
  return;
}

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const DATA_DIR = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : path.join(__dirname, 'data');
const DB_PATH = path.join(DATA_DIR, 'vicaria3.db');

if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA foreign_keys = ON;');
db.exec('PRAGMA journal_mode = WAL;');

function hashPin(pin) {
  return crypto.createHash('sha256').update(`vicaria3-pin::${String(pin)}`).digest('hex');
}

function initDatabase() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS courses (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      nombre TEXT NOT NULL,
      grupo TEXT DEFAULT '',
      precio REAL DEFAULT 0,
      descripcion TEXT DEFAULT '',
      horario TEXT DEFAULT '',
      sesiones_json TEXT DEFAULT '[]',
      modalidad TEXT DEFAULT 'Presencial / Virtual',
      fecha_inicio TEXT DEFAULT '',
      sede TEXT DEFAULT 'Vicaría III',
      cupo_maximo INTEGER DEFAULT 100,
      activo INTEGER DEFAULT 1,
      creado_en TEXT DEFAULT (datetime('now', 'localtime'))
    );

    CREATE TABLE IF NOT EXISTS inscriptions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      folio TEXT UNIQUE NOT NULL,
      curso_id INTEGER NOT NULL,
      nombre_completo TEXT NOT NULL,
      telefono TEXT NOT NULL,
      correo TEXT DEFAULT '',
      fecha_nacimiento TEXT DEFAULT '',
      edad INTEGER,
      parroquia TEXT DEFAULT '',
      perfil TEXT DEFAULT '',
      comprobante_pago TEXT DEFAULT '',
      monto_pagado REAL DEFAULT 0,
      fecha_inscripcion TEXT DEFAULT '',
      fecha_pago TEXT DEFAULT '',
      observaciones TEXT DEFAULT '',
      origen TEXT DEFAULT 'Manual',
      estado TEXT DEFAULT 'Pendiente',
      creado_en TEXT DEFAULT (datetime('now', 'localtime')),
      FOREIGN KEY (curso_id) REFERENCES courses(id) ON DELETE RESTRICT
    );

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS expenses (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      concepto TEXT NOT NULL,
      monto REAL NOT NULL DEFAULT 0,
      fecha TEXT DEFAULT '',
      comprobante_url TEXT DEFAULT '',
      observaciones TEXT DEFAULT '',
      creado_en TEXT DEFAULT (datetime('now', 'localtime'))
    );
  `);

  // Ensure new columns exist on older databases
  const courseCols = db.prepare('PRAGMA table_info(courses)').all().map((c) => c.name);
  if (!courseCols.includes('grupo')) db.exec("ALTER TABLE courses ADD COLUMN grupo TEXT DEFAULT '';");
  if (!courseCols.includes('precio')) db.exec('ALTER TABLE courses ADD COLUMN precio REAL DEFAULT 0;');
  if (!courseCols.includes('sesiones_json')) db.exec("ALTER TABLE courses ADD COLUMN sesiones_json TEXT DEFAULT '[]';");

  const inscCols = db.prepare('PRAGMA table_info(inscriptions)').all().map((c) => c.name);
  if (!inscCols.includes('origen')) {
    db.exec("ALTER TABLE inscriptions ADD COLUMN origen TEXT DEFAULT 'Manual';");
  }
  if (!inscCols.includes('perfil')) {
    db.exec("ALTER TABLE inscriptions ADD COLUMN perfil TEXT DEFAULT '';");
  }
  if (!inscCols.includes('comprobante_pago')) {
    db.exec("ALTER TABLE inscriptions ADD COLUMN comprobante_pago TEXT DEFAULT '';");
  }
  if (!inscCols.includes('monto_pagado')) {
    db.exec('ALTER TABLE inscriptions ADD COLUMN monto_pagado REAL DEFAULT 0;');
    db.exec(`
      UPDATE inscriptions
      SET monto_pagado = COALESCE((SELECT c.precio FROM courses c WHERE c.id = inscriptions.curso_id), 0)
      WHERE estado = 'Confirmada' AND COALESCE(monto_pagado, 0) = 0;
    `);
  }
  if (!inscCols.includes('fecha_inscripcion')) {
    db.exec("ALTER TABLE inscriptions ADD COLUMN fecha_inscripcion TEXT DEFAULT '';");
  }
  if (!inscCols.includes('fecha_pago')) {
    db.exec("ALTER TABLE inscriptions ADD COLUMN fecha_pago TEXT DEFAULT '';");
  }

  const existingPin = db.prepare('SELECT value FROM settings WHERE key = ?').get('admin_pin_hash');
  if (!existingPin) {
    const initialPin = process.env.ADMIN_PIN ? String(process.env.ADMIN_PIN).trim() : '1234';
    db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run('admin_pin_hash', hashPin(initialPin));
  }

  const courseCount = db.prepare('SELECT COUNT(*) AS count FROM courses').get().count;
  if (courseCount === 0) {
    const insertCourse = db.prepare(`
      INSERT INTO courses (nombre, grupo, precio, descripcion, horario, sesiones_json, modalidad, fecha_inicio, sede, cupo_maximo, activo)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
    `);
    insertCourse.run(
      'Paquete Grupo 1: Nuevos Catequistas (S/ 30.00)',
      'Grupo 1',
      30,
      'Incluye los 4 cursos del Grupo 1 para nuevos catequistas (menos de 2 años).',
      '8:00 – 9:00 pm y 9:00 – 10:00 pm',
      JSON.stringify([
        { periodo: '04 al 15 ene', horario: '8:00 – 9:00 pm', curso: 'Introducción al Catecismo I / Profesión de Fe' },
        { periodo: '04 al 15 ene', horario: '9:00 – 10:00 pm', curso: 'Introducción a la Sagrada Escritura' },
        { periodo: '18 al 29 ene', horario: '8:00 – 9:00 pm', curso: 'Animación Bíblica de la Catequesis' },
        { periodo: '18 al 29 ene', horario: '9:00 – 10:00 pm', curso: 'Espiritualidad e Identidad del Catequista' }
      ]),
      'Presencial / Virtual',
      '04 al 29 de enero',
      'Vicaría III',
      100
    );
    insertCourse.run(
      'Paquete Grupo 2: Catequistas con 2 + años de experiencia (S/ 30.00)',
      'Grupo 2',
      30,
      'Incluye los 4 cursos del Grupo 2 para catequistas con 2 o más años de experiencia.',
      '8:00 – 9:00 pm y 9:00 – 10:00 pm',
      JSON.stringify([
        { periodo: '04 al 15 ene', horario: '8:00 – 9:00 pm', curso: 'Catecismo II: Sacramentos y Participación Litúrgica' },
        { periodo: '04 al 15 ene', horario: '9:00 – 10:00 pm', curso: 'Eclesiología y Evangelización' },
        { periodo: '18 al 29 ene', horario: '8:00 – 9:00 pm', curso: 'Catecismo IV: Vida espiritual como camino de santidad' },
        { periodo: '18 al 29 ene', horario: '9:00 – 10:00 pm', curso: 'Catecismo III: Moral Cristiana / Vida en Cristo' }
      ]),
      'Presencial / Virtual',
      '04 al 29 de enero',
      'Vicaría III',
      100
    );
    insertCourse.run(
      'Paquete Grupo 3: Agentes Pastorales (S/ 30.00)',
      'Grupo 3',
      30,
      'Incluye los 4 cursos del Grupo 3 para agentes pastorales.',
      '8:00 – 9:00 pm y 9:00 – 10:00 pm',
      JSON.stringify([
        { periodo: '04 al 15 ene', horario: '8:00 – 9:00 pm', curso: 'Libros del Antiguo Testamento' },
        { periodo: '04 al 15 ene', horario: '9:00 – 10:00 pm', curso: 'Cristología / Evangelios' },
        { periodo: '18 al 29 ene', horario: '8:00 – 9:00 pm', curso: 'Acompañamiento y discernimiento espiritual' },
        { periodo: '18 al 29 ene', horario: '9:00 – 10:00 pm', curso: 'Libros del Nuevo Testamento' }
      ]),
      'Presencial / Virtual',
      '04 al 29 de enero',
      'Vicaría III',
      100
    );
    insertCourse.run(
      'Elección de curso o taller individual (S/ 10.00)',
      'Individual',
      10,
      'Inscripción a cualquier curso o taller individual de la programación (S/ 10.00 cada uno).',
      '8:00 – 9:00 pm o 9:00 – 10:00 pm',
      JSON.stringify([
        { periodo: '04 al 29 ene', horario: '8:00 – 9:00 pm / 9:00 – 10:00 pm', curso: 'Curso o taller individual a elección (S/ 10.00 c/u)' }
      ]),
      'Presencial / Virtual',
      '04 al 29 de enero',
      'Vicaría III',
      100
    );
    insertCourse.run(
      'Charla Magistral – 29 de enero (Ingreso libre)',
      'Charla Magistral',
      0,
      'Charla Magistral de clausura (29 de enero). Ingreso libre, requiere registro.',
      '29 de enero',
      JSON.stringify([
        { periodo: '29 de enero', horario: 'Horario de clausura', curso: 'Charla Magistral (Ingreso libre)' }
      ]),
      'Presencial / Virtual',
      '29 de enero',
      'Vicaría III',
      200
    );
  }
}

initDatabase();

function verifyAdminPin(pin) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get('admin_pin_hash');
  if (!row) return false;
  return row.value === hashPin(pin);
}

function updateAdminPin(newPin) {
  db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run('admin_pin_hash', hashPin(newPin));
}

function getSetting(key, fallback = '') {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? row.value : fallback;
}

function setSetting(key, value) {
  db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(key, String(value ?? ''));
}

function hydrateCourse(row) {
  if (!row) return null;
  let sesiones = [];
  try {
    sesiones = JSON.parse(row.sesiones_json || '[]');
    if (!Array.isArray(sesiones)) sesiones = [];
  } catch {
    sesiones = [];
  }
  return {
    ...row,
    precio: Number(row.precio || 0),
    sesiones
  };
}

function listCourses({ onlyActive = false } = {}) {
  const where = onlyActive ? 'WHERE c.activo = 1' : '';
  const rows = db.prepare(`
    SELECT
      c.*,
      (
        SELECT COUNT(*)
        FROM inscriptions i
        WHERE i.curso_id = c.id AND i.estado != 'Cancelada'
      ) AS inscritos,
      (
        SELECT COUNT(*)
        FROM inscriptions i
        WHERE i.curso_id = c.id AND i.estado = 'Confirmada'
      ) AS pagados,
      (
        SELECT COUNT(*)
        FROM inscriptions i
        WHERE i.curso_id = c.id AND i.estado = 'Parcial'
      ) AS parciales,
      (
        SELECT COUNT(*)
        FROM inscriptions i
        WHERE i.curso_id = c.id AND i.estado = 'Pendiente'
      ) AS pendientes,
      (
        SELECT COALESCE(SUM(i.monto_pagado), 0)
        FROM inscriptions i
        WHERE i.curso_id = c.id AND i.estado != 'Cancelada'
      ) AS recaudado,
      (
        SELECT COALESCE(SUM(MAX(0, COALESCE(c.precio, 0) - COALESCE(i.monto_pagado, 0))), 0)
        FROM inscriptions i
        WHERE i.curso_id = c.id AND i.estado != 'Cancelada'
      ) AS por_cobrar
    FROM courses c
    ${where}
    ORDER BY c.activo DESC, c.id ASC
  `).all();
  return rows.map(hydrateCourse);
}

function getCourseById(id) {
  const row = db.prepare(`
    SELECT
      c.*,
      (
        SELECT COUNT(*)
        FROM inscriptions i
        WHERE i.curso_id = c.id AND i.estado != 'Cancelada'
      ) AS inscritos,
      (
        SELECT COUNT(*)
        FROM inscriptions i
        WHERE i.curso_id = c.id AND i.estado = 'Confirmada'
      ) AS pagados,
      (
        SELECT COUNT(*)
        FROM inscriptions i
        WHERE i.curso_id = c.id AND i.estado = 'Parcial'
      ) AS parciales,
      (
        SELECT COUNT(*)
        FROM inscriptions i
        WHERE i.curso_id = c.id AND i.estado = 'Pendiente'
      ) AS pendientes,
      (
        SELECT COALESCE(SUM(i.monto_pagado), 0)
        FROM inscriptions i
        WHERE i.curso_id = c.id AND i.estado != 'Cancelada'
      ) AS recaudado,
      (
        SELECT COALESCE(SUM(MAX(0, COALESCE(c.precio, 0) - COALESCE(i.monto_pagado, 0))), 0)
        FROM inscriptions i
        WHERE i.curso_id = c.id AND i.estado != 'Cancelada'
      ) AS por_cobrar
    FROM courses c
    WHERE c.id = ?
  `).get(id);
  return hydrateCourse(row);
}

function createCourse(data) {
  const sesionesJson = Array.isArray(data.sesiones)
    ? JSON.stringify(data.sesiones)
    : (typeof data.sesiones_json === 'string' ? data.sesiones_json : '[]');
  const stmt = db.prepare(`
    INSERT INTO courses (nombre, grupo, precio, descripcion, horario, sesiones_json, modalidad, fecha_inicio, sede, cupo_maximo, activo)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const result = stmt.run(
    data.nombre.trim(),
    (data.grupo || '').trim(),
    Number.isFinite(Number(data.precio)) ? Number(data.precio) : 0,
    (data.descripcion || '').trim(),
    (data.horario || '').trim(),
    sesionesJson,
    (data.modalidad || 'Presencial / Virtual').trim(),
    (data.fecha_inicio || '').trim(),
    (data.sede || 'Vicaría III').trim(),
    Number.isFinite(Number(data.cupo_maximo)) && Number(data.cupo_maximo) > 0 ? Number(data.cupo_maximo) : 100,
    data.activo === 0 || data.activo === false ? 0 : 1
  );
  return getCourseById(Number(result.lastInsertRowid));
}

function updateCourse(id, data) {
  const existing = getCourseById(id);
  if (!existing) return null;

  const sesionesJson = Array.isArray(data.sesiones)
    ? JSON.stringify(data.sesiones)
    : (data.sesiones_json !== undefined ? String(data.sesiones_json) : existing.sesiones_json || '[]');

  db.prepare(`
    UPDATE courses
    SET nombre = ?,
        grupo = ?,
        precio = ?,
        descripcion = ?,
        horario = ?,
        sesiones_json = ?,
        modalidad = ?,
        fecha_inicio = ?,
        sede = ?,
        cupo_maximo = ?,
        activo = ?
    WHERE id = ?
  `).run(
    data.nombre !== undefined ? String(data.nombre).trim() : existing.nombre,
    data.grupo !== undefined ? String(data.grupo).trim() : (existing.grupo || ''),
    data.precio !== undefined && Number.isFinite(Number(data.precio)) ? Number(data.precio) : Number(existing.precio || 0),
    data.descripcion !== undefined ? String(data.descripcion).trim() : existing.descripcion,
    data.horario !== undefined ? String(data.horario).trim() : existing.horario,
    sesionesJson,
    data.modalidad !== undefined ? String(data.modalidad).trim() : existing.modalidad,
    data.fecha_inicio !== undefined ? String(data.fecha_inicio).trim() : existing.fecha_inicio,
    data.sede !== undefined ? String(data.sede).trim() : existing.sede,
    data.cupo_maximo !== undefined && Number(data.cupo_maximo) > 0 ? Number(data.cupo_maximo) : existing.cupo_maximo,
    data.activo !== undefined ? (data.activo ? 1 : 0) : existing.activo,
    id
  );
  return getCourseById(id);
}

function deleteCourse(id) {
  const linked = db.prepare('SELECT COUNT(*) AS count FROM inscriptions WHERE curso_id = ?').get(id).count;
  if (linked > 0) {
    return { deleted: false, reason: 'El curso tiene inscripciones registradas. Puedes desactivarlo en lugar de eliminarlo.' };
  }
  const info = db.prepare('DELETE FROM courses WHERE id = ?').run(id);
  return { deleted: info.changes > 0 };
}

function generateFolio() {
  const year = new Date().getFullYear();
  const row = db.prepare('SELECT MAX(id) AS maxId FROM inscriptions').get();
  const nextNum = (row && row.maxId ? Number(row.maxId) : 0) + 1;
  return `V3-${year}-${String(nextNum).padStart(4, '0')}`;
}

function calculateAgeFromDate(dateStr) {
  if (!dateStr) return null;
  const parsed = new Date(`${dateStr}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) return null;
  const today = new Date();
  let age = today.getFullYear() - parsed.getFullYear();
  const m = today.getMonth() - parsed.getMonth();
  if (m < 0 || (m === 0 && today.getDate() < parsed.getDate())) {
    age--;
  }
  return age >= 0 && age <= 120 ? age : null;
}

function normalizeForCompare(str) {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function hasDuplicateInscription(nombreCompleto, telefono, cursoId) {
  const rows = db.prepare(`
    SELECT nombre_completo, telefono
    FROM inscriptions
    WHERE curso_id = ? AND estado != 'Cancelada'
  `).all(Number(cursoId));

  const targetName = normalizeForCompare(nombreCompleto);
  const targetPhone = String(telefono || '').replace(/\D+/g, '');

  return rows.some((r) => {
    const sameName = normalizeForCompare(r.nombre_completo) === targetName;
    const rowPhone = String(r.telefono || '').replace(/\D+/g, '');
    if (!sameName) return false;
    if (!targetPhone || !rowPhone) return true;
    return rowPhone === targetPhone;
  });
}

function createInscription(data, { ignoreCapacity = false } = {}) {
  const cursoId = Number(data.curso_id);
  const course = getCourseById(cursoId);
  if (!course) {
    throw new Error('El curso seleccionado no existe.');
  }
  if (!ignoreCapacity) {
    if (!course.activo) {
      throw new Error('El curso seleccionado no está disponible para inscripciones.');
    }
    if (course.inscritos >= course.cupo_maximo) {
      throw new Error('El curso seleccionado ya alcanzó su cupo máximo.');
    }
  }

  let edad = null;
  if (data.edad !== undefined && data.edad !== null && String(data.edad).trim() !== '') {
    const numAge = Number(data.edad);
    if (Number.isFinite(numAge) && numAge >= 1 && numAge <= 120) {
      edad = Math.floor(numAge);
    }
  } else if (data.fecha_nacimiento) {
    edad = calculateAgeFromDate(data.fecha_nacimiento);
  }

  const folio = generateFolio();
  const origen = data.origen ? String(data.origen).trim() : 'Manual';
  const allowedStates = ['Pendiente', 'Por verificar', 'Parcial', 'Confirmada', 'Cancelada'];
  const estado = data.estado && allowedStates.includes(data.estado) ? data.estado : 'Pendiente';
  const montoPagado = data.monto_pagado !== undefined && Number.isFinite(Number(data.monto_pagado))
    ? Math.max(0, Number(data.monto_pagado))
    : (estado === 'Confirmada' ? Number(course.precio || 0) : 0);
  const nowStr = new Date().toLocaleString('es-PE', { timeZone: 'America/Lima', dateStyle: 'short', timeStyle: 'short' });
  const fechaInscripcion = data.fecha_inscripcion && String(data.fecha_inscripcion).trim()
    ? String(data.fecha_inscripcion).trim()
    : nowStr;
  const todayIso = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Lima' });
  const fechaPago = data.fecha_pago !== undefined && String(data.fecha_pago).trim() !== ''
    ? String(data.fecha_pago).trim()
    : (montoPagado > 0 ? todayIso : '');
  const result = db.prepare(`
    INSERT INTO inscriptions (
      folio, curso_id, nombre_completo, telefono, correo,
      fecha_nacimiento, edad, parroquia, perfil, comprobante_pago, monto_pagado, fecha_inscripcion, fecha_pago, observaciones, origen, estado
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    folio,
    cursoId,
    String(data.nombre_completo).trim(),
    String(data.telefono).trim(),
    String(data.correo || '').trim(),
    String(data.fecha_nacimiento || '').trim(),
    edad,
    String(data.parroquia || '').trim(),
    String(data.perfil || '').trim(),
    String(data.comprobante_pago || '').trim(),
    montoPagado,
    fechaInscripcion,
    fechaPago,
    String(data.observaciones || '').trim(),
    origen,
    estado
  );

  return getInscriptionById(Number(result.lastInsertRowid));
}

function hydrateInscription(row) {
  if (!row) return null;
  const precio = Number(row.curso_precio || 0);
  const montoPagado = Number(row.monto_pagado || 0);
  return {
    ...row,
    curso_precio: precio,
    monto_pagado: montoPagado,
    saldo_pendiente: row.estado === 'Cancelada' ? 0 : Math.max(0, precio - montoPagado)
  };
}

function getInscriptionById(id) {
  const row = db.prepare(`
    SELECT
      i.*,
      c.nombre AS curso_nombre,
      c.grupo AS curso_grupo,
      c.precio AS curso_precio,
      c.horario AS curso_horario,
      c.modalidad AS curso_modalidad,
      c.sede AS curso_sede
    FROM inscriptions i
    JOIN courses c ON c.id = i.curso_id
    WHERE i.id = ?
  `).get(id);
  return hydrateInscription(row);
}

function listInscriptions({ search = '', cursoId = '', estado = '' } = {}) {
  const conditions = [];
  const params = [];

  if (search && search.trim()) {
    const like = `%${search.trim()}%`;
    conditions.push(`(
      i.nombre_completo LIKE ? OR
      i.folio LIKE ? OR
      i.telefono LIKE ? OR
      i.correo LIKE ? OR
      i.parroquia LIKE ?
    )`);
    params.push(like, like, like, like, like);
  }

  if (cursoId && String(cursoId).trim() !== '') {
    conditions.push('i.curso_id = ?');
    params.push(Number(cursoId));
  }

  if (estado && estado.trim() !== '') {
    conditions.push('i.estado = ?');
    params.push(estado.trim());
  }

  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  return db.prepare(`
    SELECT
      i.*,
      c.nombre AS curso_nombre,
      c.grupo AS curso_grupo,
      c.precio AS curso_precio,
      c.horario AS curso_horario,
      c.modalidad AS curso_modalidad,
      c.sede AS curso_sede
    FROM inscriptions i
    JOIN courses c ON c.id = i.curso_id
    ${where}
    ORDER BY i.id DESC
  `).all(...params).map(hydrateInscription);
}

function updateInscription(id, data) {
  const existing = getInscriptionById(id);
  if (!existing) return null;

  const allowedStates = ['Pendiente', 'Por verificar', 'Parcial', 'Confirmada', 'Cancelada'];
  const nextCourseId = data.curso_id !== undefined ? Number(data.curso_id) : existing.curso_id;
  const targetCourse = nextCourseId !== existing.curso_id ? getCourseById(nextCourseId) : null;
  const coursePrice = targetCourse ? Number(targetCourse.precio || 0) : Number(existing.curso_precio || 0);

  let nextState = data.estado && allowedStates.includes(data.estado) ? data.estado : existing.estado;
  let nextMonto = Number(existing.monto_pagado || 0);

  if (data.monto_pagado !== undefined && String(data.monto_pagado).trim() !== '' && Number.isFinite(Number(data.monto_pagado))) {
    nextMonto = Math.max(0, Number(data.monto_pagado));
    if (nextState !== 'Cancelada') {
      if (coursePrice > 0 && nextMonto >= coursePrice) nextState = 'Confirmada';
      else if (nextMonto > 0 && nextMonto < coursePrice) nextState = 'Parcial';
      else if (nextMonto <= 0) nextState = 'Pendiente';
    }
  } else if (data.estado && data.estado !== existing.estado) {
    if (nextState === 'Confirmada') nextMonto = coursePrice;
    else if (nextState === 'Pendiente' || nextState === 'Por verificar' || nextState === 'Cancelada') nextMonto = 0;
  }

  const todayIso = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Lima' });
  let nextFechaPago = data.fecha_pago !== undefined ? String(data.fecha_pago).trim() : (existing.fecha_pago || '');
  if (data.fecha_pago === undefined) {
    if (nextMonto > 0 && !nextFechaPago) nextFechaPago = todayIso;
    if (nextMonto <= 0) nextFechaPago = '';
  }

  let nextAge = existing.edad;
  if (data.edad !== undefined) {
    nextAge = String(data.edad).trim() === '' ? null : Number(data.edad);
  } else if (data.fecha_nacimiento !== undefined && data.fecha_nacimiento !== existing.fecha_nacimiento) {
    nextAge = calculateAgeFromDate(data.fecha_nacimiento);
  }

  db.prepare(`
    UPDATE inscriptions
    SET curso_id = ?,
        nombre_completo = ?,
        telefono = ?,
        correo = ?,
        fecha_nacimiento = ?,
        edad = ?,
        parroquia = ?,
        comprobante_pago = ?,
        monto_pagado = ?,
        fecha_inscripcion = ?,
        fecha_pago = ?,
        observaciones = ?,
        estado = ?
    WHERE id = ?
  `).run(
    nextCourseId,
    data.nombre_completo !== undefined ? String(data.nombre_completo).trim() : existing.nombre_completo,
    data.telefono !== undefined ? String(data.telefono).trim() : existing.telefono,
    data.correo !== undefined ? String(data.correo).trim() : existing.correo,
    data.fecha_nacimiento !== undefined ? String(data.fecha_nacimiento).trim() : existing.fecha_nacimiento,
    nextAge,
    data.parroquia !== undefined ? String(data.parroquia).trim() : existing.parroquia,
    data.comprobante_pago !== undefined ? String(data.comprobante_pago).trim() : (existing.comprobante_pago || ''),
    nextMonto,
    data.fecha_inscripcion !== undefined ? String(data.fecha_inscripcion).trim() : (existing.fecha_inscripcion || ''),
    nextFechaPago,
    data.observaciones !== undefined ? String(data.observaciones).trim() : existing.observaciones,
    nextState,
    id
  );

  return getInscriptionById(id);
}

function deleteInscription(id) {
  const info = db.prepare('DELETE FROM inscriptions WHERE id = ?').run(id);
  return info.changes > 0;
}

function listExpenses() {
  return db.prepare('SELECT * FROM expenses ORDER BY id DESC').all().map((r) => ({
    ...r,
    monto: Number(r.monto || 0)
  }));
}

function createExpense(data) {
  const todayIso = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Lima' });
  const result = db.prepare(`
    INSERT INTO expenses (concepto, monto, fecha, comprobante_url, observaciones)
    VALUES (?, ?, ?, ?, ?)
  `).run(
    String(data.concepto || '').trim(),
    Math.max(0, Number(data.monto || 0)),
    data.fecha && String(data.fecha).trim() ? String(data.fecha).trim() : todayIso,
    String(data.comprobante_url || '').trim(),
    String(data.observaciones || '').trim()
  );
  const row = db.prepare('SELECT * FROM expenses WHERE id = ?').get(Number(result.lastInsertRowid));
  return { ...row, monto: Number(row.monto || 0) };
}

function updateExpense(id, data) {
  const existing = db.prepare('SELECT * FROM expenses WHERE id = ?').get(id);
  if (!existing) return null;
  db.prepare(`
    UPDATE expenses
    SET concepto = ?, monto = ?, fecha = ?, comprobante_url = ?, observaciones = ?
    WHERE id = ?
  `).run(
    data.concepto !== undefined ? String(data.concepto).trim() : existing.concepto,
    data.monto !== undefined && Number.isFinite(Number(data.monto)) ? Math.max(0, Number(data.monto)) : Number(existing.monto || 0),
    data.fecha !== undefined ? String(data.fecha).trim() : existing.fecha,
    data.comprobante_url !== undefined ? String(data.comprobante_url).trim() : (existing.comprobante_url || ''),
    data.observaciones !== undefined ? String(data.observaciones).trim() : (existing.observaciones || ''),
    id
  );
  const row = db.prepare('SELECT * FROM expenses WHERE id = ?').get(id);
  return { ...row, monto: Number(row.monto || 0) };
}

function deleteExpense(id) {
  const info = db.prepare('DELETE FROM expenses WHERE id = ?').run(id);
  return info.changes > 0;
}

function getStats() {
  const totals = db.prepare(`
    SELECT
      COUNT(*) AS total,
      SUM(CASE WHEN i.estado = 'Confirmada' THEN 1 ELSE 0 END) AS confirmadas,
      SUM(CASE WHEN i.estado = 'Por verificar' THEN 1 ELSE 0 END) AS por_verificar,
      SUM(CASE WHEN i.estado = 'Parcial' THEN 1 ELSE 0 END) AS parciales,
      SUM(CASE WHEN i.estado = 'Pendiente' THEN 1 ELSE 0 END) AS pendientes,
      SUM(CASE WHEN i.estado = 'Cancelada' THEN 1 ELSE 0 END) AS canceladas,
      SUM(CASE WHEN i.estado != 'Cancelada' THEN COALESCE(i.monto_pagado, 0) ELSE 0 END) AS monto_recaudado,
      SUM(CASE WHEN i.estado != 'Cancelada' THEN MAX(0, COALESCE(c.precio, 0) - COALESCE(i.monto_pagado, 0)) ELSE 0 END) AS monto_pendiente
    FROM inscriptions i
    JOIN courses c ON c.id = i.curso_id
  `).get();

  const expTotals = db.prepare('SELECT COALESCE(SUM(monto), 0) AS total_gastos FROM expenses').get();

  const courses = db.prepare(`
    SELECT
      COUNT(*) AS total_cursos,
      SUM(CASE WHEN activo = 1 THEN 1 ELSE 0 END) AS cursos_activos
    FROM courses
  `).get();

  const monto_recaudado = Number(totals.monto_recaudado || 0);
  const total_gastos = Number((expTotals && expTotals.total_gastos) || 0);

  return {
    total: totals.total || 0,
    confirmadas: totals.confirmadas || 0,
    por_verificar: totals.por_verificar || 0,
    parciales: totals.parciales || 0,
    pendientes: totals.pendientes || 0,
    canceladas: totals.canceladas || 0,
    monto_recaudado,
    monto_pendiente: Number(totals.monto_pendiente || 0),
    total_gastos,
    saldo_real: monto_recaudado - total_gastos,
    total_cursos: courses.total_cursos || 0,
    cursos_activos: courses.cursos_activos || 0
  };
}

module.exports = {
  DB_MODE: 'sqlite',
  DB_PATH,
  verifyAdminPin,
  updateAdminPin,
  getSetting,
  setSetting,
  listCourses,
  getCourseById,
  createCourse,
  updateCourse,
  deleteCourse,
  createInscription,
  hasDuplicateInscription,
  getInscriptionById,
  listInscriptions,
  updateInscription,
  deleteInscription,
  listExpenses,
  createExpense,
  updateExpense,
  deleteExpense,
  getStats
};
