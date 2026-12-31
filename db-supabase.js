const crypto = require('node:crypto');

const SUPABASE_URL = (process.env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
const SUPABASE_KEY = (process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY || '').trim();

function hashPin(pin) {
  return crypto.createHash('sha256').update(`vicaria3-pin::${String(pin)}`).digest('hex');
}

function normalizeForCompare(str) {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function calculateAgeFromDate(dateStr) {
  if (!dateStr) return null;
  const parsed = new Date(`${dateStr}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) return null;
  const today = new Date();
  let age = today.getFullYear() - parsed.getFullYear();
  const m = today.getMonth() - parsed.getMonth();
  if (m < 0 || (m === 0 && today.getDate() < parsed.getDate())) age--;
  return age >= 0 && age <= 120 ? age : null;
}

async function sbRequest(endpoint, { method = 'GET', body = null, prefer = '' } = {}) {
  const headers = {
    apikey: SUPABASE_KEY,
    'Content-Type': 'application/json'
  };
  // Legacy JWT keys (eyJ...) require Authorization: Bearer; new sb_secret_/sb_publishable_ keys use apikey only
  if (SUPABASE_KEY.startsWith('eyJ')) {
    headers.Authorization = `Bearer ${SUPABASE_KEY}`;
  }
  if (prefer) headers.Prefer = prefer;

  const res = await fetch(`${SUPABASE_URL}/rest/v1/${endpoint}`, {
    method,
    headers,
    body: body !== null ? JSON.stringify(body) : undefined
  });

  const text = await res.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }
  if (!res.ok) {
    const msg = (data && (data.message || data.error_description || data.error)) || `Supabase HTTP ${res.status}`;
    throw new Error(msg);
  }
  return data;
}

function hydrateCourse(row, inscriptions = []) {
  if (!row) return null;
  let sesiones = [];
  try {
    sesiones = JSON.parse(row.sesiones_json || '[]');
    if (!Array.isArray(sesiones)) sesiones = [];
  } catch {
    sesiones = [];
  }
  const courseInsc = inscriptions.filter((i) => Number(i.curso_id) === Number(row.id));
  const activeInsc = courseInsc.filter((i) => i.estado !== 'Cancelada');
  const inscritos = activeInsc.length;
  const pagados = activeInsc.filter((i) => i.estado === 'Confirmada').length;
  const parciales = activeInsc.filter((i) => i.estado === 'Parcial').length;
  const pendientes = activeInsc.filter((i) => i.estado === 'Pendiente').length;
  const precio = Number(row.precio || 0);
  const recaudado = activeInsc.reduce((sum, i) => sum + Number(i.monto_pagado || 0), 0);
  const por_cobrar = activeInsc.reduce((sum, i) => sum + Math.max(0, precio - Number(i.monto_pagado || 0)), 0);

  return {
    ...row,
    id: Number(row.id),
    precio,
    cupo_maximo: Number(row.cupo_maximo || 100),
    activo: Number(row.activo ?? 1),
    sesiones,
    inscritos,
    pagados,
    parciales,
    pendientes,
    recaudado,
    por_cobrar
  };
}

async function getSetting(key, fallback = '') {
  const rows = await sbRequest(`settings?key=eq.${encodeURIComponent(key)}&select=value`);
  return rows && rows.length > 0 ? rows[0].value : fallback;
}

async function setSetting(key, value) {
  await sbRequest('settings?on_conflict=key', {
    method: 'POST',
    prefer: 'resolution=merge-duplicates',
    body: { key, value: String(value ?? '') }
  });
}

async function verifyAdminPin(pin) {
  let saved = await getSetting('admin_pin_hash', '');
  if (!saved) {
    const initialPin = process.env.ADMIN_PIN ? String(process.env.ADMIN_PIN).trim() : '1234';
    saved = hashPin(initialPin);
    await setSetting('admin_pin_hash', saved);
  }
  return saved === hashPin(pin);
}

async function updateAdminPin(newPin) {
  await setSetting('admin_pin_hash', hashPin(newPin));
}

async function listCourses({ onlyActive = false } = {}) {
  const filter = onlyActive ? 'activo=eq.1&' : '';
  const [courses, inscriptions] = await Promise.all([
    sbRequest(`courses?${filter}order=activo.desc,id.asc`),
    sbRequest('inscriptions?select=curso_id,estado,monto_pagado')
  ]);
  return (courses || []).map((c) => hydrateCourse(c, inscriptions || []));
}

async function getCourseById(id) {
  const [courses, inscriptions] = await Promise.all([
    sbRequest(`courses?id=eq.${Number(id)}`),
    sbRequest(`inscriptions?curso_id=eq.${Number(id)}&select=curso_id,estado,monto_pagado`)
  ]);
  if (!courses || !courses.length) return null;
  return hydrateCourse(courses[0], inscriptions || []);
}

async function createCourse(data) {
  const sesionesJson = Array.isArray(data.sesiones)
    ? JSON.stringify(data.sesiones)
    : (typeof data.sesiones_json === 'string' ? data.sesiones_json : '[]');
  const rows = await sbRequest('courses', {
    method: 'POST',
    prefer: 'return=representation',
    body: {
      nombre: data.nombre.trim(),
      grupo: (data.grupo || '').trim(),
      precio: Number.isFinite(Number(data.precio)) ? Number(data.precio) : 0,
      descripcion: (data.descripcion || '').trim(),
      horario: (data.horario || '').trim(),
      sesiones_json: sesionesJson,
      modalidad: (data.modalidad || 'Presencial / Virtual').trim(),
      fecha_inicio: (data.fecha_inicio || '').trim(),
      sede: (data.sede || 'Vicaría III').trim(),
      cupo_maximo: Number.isFinite(Number(data.cupo_maximo)) && Number(data.cupo_maximo) > 0 ? Number(data.cupo_maximo) : 100,
      activo: data.activo === 0 || data.activo === false ? 0 : 1
    }
  });
  return hydrateCourse(rows[0], []);
}

async function updateCourse(id, data) {
  const existing = await getCourseById(id);
  if (!existing) return null;

  const sesionesJson = Array.isArray(data.sesiones)
    ? JSON.stringify(data.sesiones)
    : (data.sesiones_json !== undefined ? String(data.sesiones_json) : existing.sesiones_json || '[]');

  await sbRequest(`courses?id=eq.${Number(id)}`, {
    method: 'PATCH',
    body: {
      nombre: data.nombre !== undefined ? String(data.nombre).trim() : existing.nombre,
      grupo: data.grupo !== undefined ? String(data.grupo).trim() : (existing.grupo || ''),
      precio: data.precio !== undefined && Number.isFinite(Number(data.precio)) ? Number(data.precio) : Number(existing.precio || 0),
      descripcion: data.descripcion !== undefined ? String(data.descripcion).trim() : existing.descripcion,
      horario: data.horario !== undefined ? String(data.horario).trim() : existing.horario,
      sesiones_json: sesionesJson,
      modalidad: data.modalidad !== undefined ? String(data.modalidad).trim() : existing.modalidad,
      fecha_inicio: data.fecha_inicio !== undefined ? String(data.fecha_inicio).trim() : existing.fecha_inicio,
      sede: data.sede !== undefined ? String(data.sede).trim() : existing.sede,
      cupo_maximo: data.cupo_maximo !== undefined && Number(data.cupo_maximo) > 0 ? Number(data.cupo_maximo) : existing.cupo_maximo,
      activo: data.activo !== undefined ? (data.activo ? 1 : 0) : existing.activo
    }
  });
  return getCourseById(id);
}

async function deleteCourse(id) {
  const linked = await sbRequest(`inscriptions?curso_id=eq.${Number(id)}&select=id`);
  if (linked && linked.length > 0) {
    return { deleted: false, reason: 'El curso tiene inscripciones registradas. Puedes desactivarlo en lugar de eliminarlo.' };
  }
  await sbRequest(`courses?id=eq.${Number(id)}`, { method: 'DELETE' });
  return { deleted: true };
}

async function generateFolio() {
  const year = new Date().getFullYear();
  const rows = await sbRequest('inscriptions?select=id&order=id.desc&limit=1');
  const nextNum = rows && rows.length ? Number(rows[0].id) + 1 : 1;
  return `V3-${year}-${String(nextNum).padStart(4, '0')}`;
}

async function hasDuplicateInscription(nombreCompleto, telefono, cursoId) {
  const rows = await sbRequest(`inscriptions?curso_id=eq.${Number(cursoId)}&estado=neq.Cancelada&select=nombre_completo,telefono`);
  const targetName = normalizeForCompare(nombreCompleto);
  const targetPhone = String(telefono || '').replace(/\D+/g, '');

  return (rows || []).some((r) => {
    const sameName = normalizeForCompare(r.nombre_completo) === targetName;
    const rowPhone = String(r.telefono || '').replace(/\D+/g, '');
    if (!sameName) return false;
    if (!targetPhone || !rowPhone) return true;
    return rowPhone === targetPhone;
  });
}

function attachCourseFields(ins, courseMap) {
  const c = courseMap.get(Number(ins.curso_id)) || {};
  const precio = Number(c.precio || 0);
  const montoPagado = Number(ins.monto_pagado || 0);
  const saldoPendiente = ins.estado === 'Cancelada' ? 0 : Math.max(0, precio - montoPagado);
  return {
    ...ins,
    id: Number(ins.id),
    curso_id: Number(ins.curso_id),
    monto_pagado: montoPagado,
    saldo_pendiente: saldoPendiente,
    curso_nombre: c.nombre || '',
    curso_grupo: c.grupo || '',
    curso_precio: precio,
    curso_horario: c.horario || '',
    curso_modalidad: c.modalidad || '',
    curso_sede: c.sede || ''
  };
}

async function getInscriptionById(id) {
  const [rows, courses] = await Promise.all([
    sbRequest(`inscriptions?id=eq.${Number(id)}`),
    sbRequest('courses')
  ]);
  if (!rows || !rows.length) return null;
  const courseMap = new Map((courses || []).map((c) => [Number(c.id), c]));
  return attachCourseFields(rows[0], courseMap);
}

async function createInscription(data, { ignoreCapacity = false } = {}) {
  const cursoId = Number(data.curso_id);
  const course = await getCourseById(cursoId);
  if (!course) throw new Error('El curso seleccionado no existe.');
  if (!ignoreCapacity) {
    if (!course.activo) throw new Error('El curso seleccionado no está disponible para inscripciones.');
    if (course.inscritos >= course.cupo_maximo) throw new Error('El curso seleccionado ya alcanzó su cupo máximo.');
  }

  let edad = null;
  if (data.edad !== undefined && data.edad !== null && String(data.edad).trim() !== '') {
    const numAge = Number(data.edad);
    if (Number.isFinite(numAge) && numAge >= 1 && numAge <= 120) edad = Math.floor(numAge);
  } else if (data.fecha_nacimiento) {
    edad = calculateAgeFromDate(data.fecha_nacimiento);
  }

  const folio = await generateFolio();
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

  const rows = await sbRequest('inscriptions', {
    method: 'POST',
    prefer: 'return=representation',
    body: {
      folio,
      curso_id: cursoId,
      nombre_completo: String(data.nombre_completo).trim(),
      telefono: String(data.telefono).trim(),
      correo: String(data.correo || '').trim(),
      fecha_nacimiento: String(data.fecha_nacimiento || '').trim(),
      edad,
      parroquia: String(data.parroquia || '').trim(),
      perfil: String(data.perfil || '').trim(),
      comprobante_pago: String(data.comprobante_pago || '').trim(),
      monto_pagado: montoPagado,
      fecha_inscripcion: fechaInscripcion,
      fecha_pago: fechaPago,
      observaciones: String(data.observaciones || '').trim(),
      origen,
      estado
    }
  });

  return getInscriptionById(Number(rows[0].id));
}

async function listInscriptions({ search = '', cursoId = '', estado = '' } = {}) {
  const params = ['order=id.desc'];
  if (cursoId && String(cursoId).trim() !== '') params.push(`curso_id=eq.${Number(cursoId)}`);
  if (estado && estado.trim() !== '') params.push(`estado=eq.${encodeURIComponent(estado.trim())}`);

  const [inscriptions, courses] = await Promise.all([
    sbRequest(`inscriptions?${params.join('&')}`),
    sbRequest('courses')
  ]);
  const courseMap = new Map((courses || []).map((c) => [Number(c.id), c]));
  let list = (inscriptions || []).map((ins) => attachCourseFields(ins, courseMap));

  if (search && search.trim()) {
    const q = normalizeForCompare(search);
    list = list.filter((i) =>
      normalizeForCompare(i.nombre_completo).includes(q) ||
      normalizeForCompare(i.folio).includes(q) ||
      normalizeForCompare(i.telefono).includes(q) ||
      normalizeForCompare(i.correo).includes(q) ||
      normalizeForCompare(i.parroquia).includes(q)
    );
  }
  return list;
}

async function updateInscription(id, data) {
  const existing = await getInscriptionById(id);
  if (!existing) return null;

  const allowedStates = ['Pendiente', 'Por verificar', 'Parcial', 'Confirmada', 'Cancelada'];
  const nextCourseId = data.curso_id !== undefined ? Number(data.curso_id) : existing.curso_id;
  const targetCourse = nextCourseId !== existing.curso_id ? await getCourseById(nextCourseId) : null;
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

  await sbRequest(`inscriptions?id=eq.${Number(id)}`, {
    method: 'PATCH',
    body: {
      curso_id: nextCourseId,
      nombre_completo: data.nombre_completo !== undefined ? String(data.nombre_completo).trim() : existing.nombre_completo,
      telefono: data.telefono !== undefined ? String(data.telefono).trim() : existing.telefono,
      correo: data.correo !== undefined ? String(data.correo).trim() : existing.correo,
      fecha_nacimiento: data.fecha_nacimiento !== undefined ? String(data.fecha_nacimiento).trim() : existing.fecha_nacimiento,
      edad: nextAge,
      parroquia: data.parroquia !== undefined ? String(data.parroquia).trim() : existing.parroquia,
      comprobante_pago: data.comprobante_pago !== undefined ? String(data.comprobante_pago).trim() : (existing.comprobante_pago || ''),
      monto_pagado: nextMonto,
      fecha_inscripcion: data.fecha_inscripcion !== undefined ? String(data.fecha_inscripcion).trim() : (existing.fecha_inscripcion || ''),
      fecha_pago: nextFechaPago,
      observaciones: data.observaciones !== undefined ? String(data.observaciones).trim() : existing.observaciones,
      estado: nextState
    }
  });
  return getInscriptionById(id);
}

async function deleteInscription(id) {
  await sbRequest(`inscriptions?id=eq.${Number(id)}`, { method: 'DELETE' });
  return true;
}

async function listExpenses() {
  const rows = await sbRequest('expenses?order=id.desc');
  return (rows || []).map((r) => ({
    ...r,
    id: Number(r.id),
    monto: Number(r.monto || 0)
  }));
}

async function createExpense(data) {
  const todayIso = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Lima' });
  const rows = await sbRequest('expenses', {
    method: 'POST',
    prefer: 'return=representation',
    body: {
      concepto: String(data.concepto || '').trim(),
      monto: Math.max(0, Number(data.monto || 0)),
      fecha: data.fecha && String(data.fecha).trim() ? String(data.fecha).trim() : todayIso,
      comprobante_url: String(data.comprobante_url || '').trim(),
      observaciones: String(data.observaciones || '').trim()
    }
  });
  return { ...rows[0], id: Number(rows[0].id), monto: Number(rows[0].monto || 0) };
}

async function updateExpense(id, data) {
  const existingRows = await sbRequest(`expenses?id=eq.${Number(id)}`);
  if (!existingRows || !existingRows.length) return null;
  const existing = existingRows[0];
  await sbRequest(`expenses?id=eq.${Number(id)}`, {
    method: 'PATCH',
    body: {
      concepto: data.concepto !== undefined ? String(data.concepto).trim() : existing.concepto,
      monto: data.monto !== undefined && Number.isFinite(Number(data.monto)) ? Math.max(0, Number(data.monto)) : Number(existing.monto || 0),
      fecha: data.fecha !== undefined ? String(data.fecha).trim() : existing.fecha,
      comprobante_url: data.comprobante_url !== undefined ? String(data.comprobante_url).trim() : (existing.comprobante_url || ''),
      observaciones: data.observaciones !== undefined ? String(data.observaciones).trim() : (existing.observaciones || '')
    }
  });
  const updated = await sbRequest(`expenses?id=eq.${Number(id)}`);
  return updated && updated.length ? { ...updated[0], id: Number(updated[0].id), monto: Number(updated[0].monto || 0) } : null;
}

async function deleteExpense(id) {
  await sbRequest(`expenses?id=eq.${Number(id)}`, { method: 'DELETE' });
  return true;
}

async function getStats() {
  const [inscriptions, courses, expenses] = await Promise.all([
    listInscriptions(),
    sbRequest('courses?select=id,activo'),
    sbRequest('expenses?select=monto').catch(() => [])
  ]);
  const active = inscriptions.filter((i) => i.estado !== 'Cancelada');
  const total = inscriptions.length;
  const confirmadas = inscriptions.filter((i) => i.estado === 'Confirmada').length;
  const por_verificar = inscriptions.filter((i) => i.estado === 'Por verificar').length;
  const parciales = inscriptions.filter((i) => i.estado === 'Parcial').length;
  const pendientes = inscriptions.filter((i) => i.estado === 'Pendiente').length;
  const canceladas = inscriptions.filter((i) => i.estado === 'Cancelada').length;
  const monto_recaudado = active.reduce((sum, i) => sum + Number(i.monto_pagado || 0), 0);
  const monto_pendiente = active.reduce((sum, i) => sum + Math.max(0, Number(i.curso_precio || 0) - Number(i.monto_pagado || 0)), 0);
  const total_gastos = (expenses || []).reduce((sum, e) => sum + Number(e.monto || 0), 0);
  const saldo_real = monto_recaudado - total_gastos;

  return {
    total,
    confirmadas,
    por_verificar,
    parciales,
    pendientes,
    canceladas,
    monto_recaudado,
    monto_pendiente,
    total_gastos,
    saldo_real,
    total_cursos: (courses || []).length,
    cursos_activos: (courses || []).filter((c) => Number(c.activo) === 1).length
  };
}

module.exports = {
  DB_MODE: 'supabase',
  DB_PATH: null,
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
