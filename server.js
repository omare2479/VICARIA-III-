const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { URL } = require('node:url');
const db = require('./db');
const importer = require('./importer');

const PORT = Number(process.env.PORT) || 3033;
const HOST = process.env.HOST || (process.env.PORT ? '0.0.0.0' : '127.0.0.1');
const PUBLIC_DIR = path.join(__dirname, 'public');
const SYNC_INTERVAL_MS = 60 * 1000; // Tiempo real: cada 1 minuto

const activeSessions = new Set();
let autoSyncTimeout = null;
let nextAutoSyncAt = null;
let lastSyncAttemptMs = 0;
let syncInFlight = null;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon'
};

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body)
  });
  res.end(body);
}

function readJsonBody(req, maxBytes = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > maxBytes) {
        reject(new Error('El archivo o solicitud es demasiado grande.'));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (!raw.trim()) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('JSON inválido.'));
      }
    });
    req.on('error', reject);
  });
}

function getToken(req, urlObj) {
  const headerToken = req.headers['x-admin-token'];
  if (headerToken && typeof headerToken === 'string') return headerToken.trim();
  const queryToken = urlObj.searchParams.get('token');
  if (queryToken) return queryToken.trim();
  return '';
}

function requireAdmin(req, res, urlObj) {
  const token = getToken(req, urlObj);
  if (!token || !activeSessions.has(token)) {
    sendJson(res, 401, { error: 'No autorizado. Inicia sesión como administrador.' });
    return false;
  }
  return true;
}

function csvEscape(value) {
  const str = value === null || value === undefined ? '' : String(value);
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function toGoogleSheetsCsvCandidates(rawUrl) {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) throw new Error('Ingresa el enlace de Google Sheets.');
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('El enlace ingresado no es una URL válida.');
  }

  if (trimmed.includes('output=csv') || trimmed.includes('format=csv') || trimmed.includes('tqx=out:csv')) {
    return [trimmed];
  }

  const sheetMatch = parsed.pathname.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
  if (sheetMatch) {
    const sheetId = sheetMatch[1];
    const gidMatch = trimmed.match(/[?&#]gid=(\d+)/);
    const gidParam = gidMatch ? `&gid=${gidMatch[1]}` : '';
    return [
      `https://docs.google.com/spreadsheets/d/${sheetId}/gviz/tq?tqx=out:csv${gidParam}`,
      `https://docs.google.com/spreadsheets/d/${sheetId}/export?format=csv${gidParam}`
    ];
  }

  if (parsed.pathname.includes('/forms/')) {
    throw new Error('Ese es el enlace del formulario de Google Forms. En la pestaña Respuestas haz clic en "Vincular con Hojas de cálculo" y pega aquí el enlace de la Hoja de cálculo (Google Sheets).');
  }

  return [trimmed];
}

async function runGoogleSheetsSync({ url, defaultCourseId, autoCreateCourses } = {}) {
  const rawUrl = String(url !== undefined ? url : await db.getSetting('gsheets_url', '')).trim();
  const candidates = toGoogleSheetsCsvCandidates(rawUrl);

  const effDefaultCourseId = defaultCourseId !== undefined
    ? String(defaultCourseId || '')
    : await db.getSetting('gsheets_default_course_id', '');
  const effAutoCreate = autoCreateCourses !== undefined
    ? Boolean(autoCreateCourses)
    : (await db.getSetting('gsheets_auto_create_courses', '1')) !== '0';

  await db.setSetting('gsheets_url', rawUrl);
  await db.setSetting('gsheets_default_course_id', effDefaultCourseId);
  await db.setSetting('gsheets_auto_create_courses', effAutoCreate ? '1' : '0');

  let text = '';
  let lastErr = '';
  for (const csvUrl of candidates) {
    try {
      const response = await fetch(csvUrl, {
        redirect: 'follow',
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; VicariaIII-Sync/1.0)',
          Accept: 'text/csv,text/plain,*/*'
        }
      });
      if (!response.ok) {
        lastErr = `HTTP ${response.status}`;
        continue;
      }
      const contentType = (response.headers.get('content-type') || '').toLowerCase();
      const bodyText = await response.text();
      if (contentType.includes('text/html') || /^\s*<!doctype html/i.test(bodyText) || /^\s*<html/i.test(bodyText)) {
        lastErr = 'La hoja requiere inicio de sesión (es privada)';
        continue;
      }
      text = bodyText;
      break;
    } catch (e) {
      lastErr = e.message;
    }
  }

  if (!text) {
    const errMsg = `No se pudo leer Google Sheets (${lastErr || 'sin acceso'}). En Google Sheets ve a Archivo → Compartir → Publicar en la web (CSV) o Compartir → Cualquier persona con el enlace (Lector).`;
    await db.setSetting('gsheets_last_sync_status', `Error: ${errMsg}`);
    throw new Error(errMsg);
  }

  const parsed = importer.parseSpreadsheetBuffer(Buffer.from(text, 'utf8'));
  const summary = await importer.importRowsToDatabase(db, parsed.rows, {
    mapping: parsed.suggestedMapping,
    defaultCourseId: effDefaultCourseId,
    autoCreateCourses: effAutoCreate,
    skipDuplicates: true
  });

  const now = new Date();
  const lastSync = now.toLocaleString('es-PE');
  await db.setSetting('gsheets_last_sync', lastSync);
  await db.setSetting('gsheets_last_sync_iso', now.toISOString());
  await db.setSetting(
    'gsheets_last_sync_status',
    `OK (${summary.imported} nuevo(s), ${summary.skippedDuplicates} ya registrado(s))`
  );

  return {
    summary,
    detectedMapping: parsed.suggestedMapping,
    headers: parsed.headers,
    lastSync
  };
}

async function maybeTriggerRealtimeSync() {
  const now = Date.now();
  if (syncInFlight || now - lastSyncAttemptMs < 30000) return;
  const enabled = (await db.getSetting('gsheets_auto_sync_24h', '1')) !== '0';
  const url = (await db.getSetting('gsheets_url', '')).trim();
  if (!enabled || !url) return;
  lastSyncAttemptMs = now;
  syncInFlight = runGoogleSheetsSync()
    .then((res) => {
      if (res.summary.imported > 0) {
        console.log(`[Tiempo Real] ${res.summary.imported} nuevo(s) inscrito(s) sincronizado(s) desde Google Forms.`);
      }
    })
    .catch((err) => {
      console.warn(`[Tiempo Real] Aviso sync: ${err.message}`);
    })
    .finally(() => {
      syncInFlight = null;
    });
  await syncInFlight;
}

async function scheduleAutoSync24h() {
  if (autoSyncTimeout) {
    clearTimeout(autoSyncTimeout);
    autoSyncTimeout = null;
  }
  nextAutoSyncAt = null;

  try {
    const enabled = (await db.getSetting('gsheets_auto_sync_24h', '1')) !== '0';
    const url = (await db.getSetting('gsheets_url', '')).trim();
    if (!enabled || !url) return;

    const delayMs = SYNC_INTERVAL_MS;
    nextAutoSyncAt = new Date(Date.now() + delayMs);

    autoSyncTimeout = setTimeout(async () => {
      try {
        await maybeTriggerRealtimeSync();
      } finally {
        scheduleAutoSync24h();
      }
    }, delayMs);
  } catch (err) {
    console.warn(`[Tiempo Real] No se pudo programar: ${err.message}`);
  }
}

function serveStatic(res, reqPath) {
  let cleanPath = reqPath === '/' ? '/index.html' : reqPath;
  if (cleanPath === '/admin') cleanPath = '/admin.html';

  const safePath = path.normalize(cleanPath).replace(/^(\.\.[/\\])+/, '');
  const fullPath = path.join(PUBLIC_DIR, safePath);

  if (!fullPath.startsWith(PUBLIC_DIR) || !fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Archivo no encontrado');
    return;
  }

  const ext = path.extname(fullPath).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  const content = fs.readFileSync(fullPath);
  res.writeHead(200, {
    'Content-Type': contentType,
    'Cache-Control': 'no-store'
  });
  res.end(content);
}

const server = http.createServer(async (req, res) => {
  const urlObj = new URL(req.url, `http://${req.headers.host || `${HOST}:${PORT}`}`);
  const pathname = urlObj.pathname;
  const method = req.method.toUpperCase();

  try {
    // Health check
    if (method === 'GET' && pathname === '/api/health') {
      return sendJson(res, 200, { ok: true, service: 'inscripciones-vicaria-iii', db: db.DB_MODE || 'sqlite' });
    }

    // Public: list active courses
    if (method === 'GET' && pathname === '/api/courses') {
      const courses = await db.listCourses({ onlyActive: true });
      return sendJson(res, 200, { courses });
    }

    // Public: submit inscription
    if (method === 'POST' && pathname === '/api/inscriptions') {
      const body = await readJsonBody(req);
      if (!body.nombre_completo || !String(body.nombre_completo).trim()) {
        return sendJson(res, 400, { error: 'El nombre completo es obligatorio.' });
      }
      if (!body.telefono || !String(body.telefono).trim()) {
        return sendJson(res, 400, { error: 'El teléfono / WhatsApp es obligatorio.' });
      }
      if (!body.curso_id) {
        return sendJson(res, 400, { error: 'Debes seleccionar un curso.' });
      }

      const inscription = await db.createInscription(body);
      return sendJson(res, 201, { inscription });
    }

    // Admin login
    if (method === 'POST' && pathname === '/api/admin/login') {
      const body = await readJsonBody(req);
      const pin = String(body.pin || '').trim();
      if (!pin || !(await db.verifyAdminPin(pin))) {
        return sendJson(res, 401, { error: 'PIN incorrecto.' });
      }
      const token = crypto.randomBytes(24).toString('hex');
      activeSessions.add(token);
      return sendJson(res, 200, { token });
    }

    // Admin logout
    if (method === 'POST' && pathname === '/api/admin/logout') {
      const token = getToken(req, urlObj);
      if (token) activeSessions.delete(token);
      return sendJson(res, 200, { ok: true });
    }

    // Admin: stats + check session (triggers live Google Sheets sync if >30s old)
    if (method === 'GET' && pathname === '/api/admin/stats') {
      if (!requireAdmin(req, res, urlObj)) return;
      if (urlObj.searchParams.get('live') === '1') {
        await maybeTriggerRealtimeSync();
      }
      return sendJson(res, 200, { stats: await db.getStats() });
    }

    // Admin: list all courses
    if (method === 'GET' && pathname === '/api/admin/courses') {
      if (!requireAdmin(req, res, urlObj)) return;
      return sendJson(res, 200, { courses: await db.listCourses({ onlyActive: false }) });
    }

    // Admin: create course
    if (method === 'POST' && pathname === '/api/admin/courses') {
      if (!requireAdmin(req, res, urlObj)) return;
      const body = await readJsonBody(req);
      if (!body.nombre || !String(body.nombre).trim()) {
        return sendJson(res, 400, { error: 'El nombre del curso es obligatorio.' });
      }
      const course = await db.createCourse(body);
      return sendJson(res, 201, { course });
    }

    // Admin: update/delete course
    const courseMatch = pathname.match(/^\/api\/admin\/courses\/(\d+)$/);
    if (courseMatch) {
      if (!requireAdmin(req, res, urlObj)) return;
      const id = Number(courseMatch[1]);
      if (method === 'PUT') {
        const body = await readJsonBody(req);
        const updated = await db.updateCourse(id, body);
        if (!updated) return sendJson(res, 404, { error: 'Curso no encontrado.' });
        return sendJson(res, 200, { course: updated });
      }
      if (method === 'DELETE') {
        const result = await db.deleteCourse(id);
        if (!result.deleted) {
          return sendJson(res, 400, { error: result.reason || 'No se pudo eliminar el curso.' });
        }
        return sendJson(res, 200, { ok: true });
      }
    }

    // Admin: create manual inscription directly from panel
    if (method === 'POST' && pathname === '/api/admin/inscriptions') {
      if (!requireAdmin(req, res, urlObj)) return;
      const body = await readJsonBody(req);
      if (!body.nombre_completo || !String(body.nombre_completo).trim()) {
        return sendJson(res, 400, { error: 'El nombre completo es obligatorio.' });
      }
      if (!body.telefono || !String(body.telefono).trim()) {
        return sendJson(res, 400, { error: 'El teléfono / WhatsApp es obligatorio.' });
      }
      if (!body.curso_id) {
        return sendJson(res, 400, { error: 'Debes seleccionar un curso.' });
      }
      const inscription = await db.createInscription(
        { ...body, origen: 'Manual (Admin)' },
        { ignoreCapacity: true }
      );
      return sendJson(res, 201, { inscription });
    }

    // Admin: get Google Sheets sync config
    if (method === 'GET' && pathname === '/api/admin/sync/config') {
      if (!requireAdmin(req, res, urlObj)) return;
      return sendJson(res, 200, {
        config: {
          url: await db.getSetting('gsheets_url', ''),
          defaultCourseId: await db.getSetting('gsheets_default_course_id', ''),
          autoCreateCourses: (await db.getSetting('gsheets_auto_create_courses', '1')) !== '0',
          autoSync24h: (await db.getSetting('gsheets_auto_sync_24h', '1')) !== '0',
          lastSync: await db.getSetting('gsheets_last_sync', ''),
          lastSyncStatus: await db.getSetting('gsheets_last_sync_status', ''),
          nextSync: nextAutoSyncAt ? nextAutoSyncAt.toLocaleString('es-PE') : ''
        }
      });
    }

    // Admin: update auto-sync 24h preference
    if (method === 'POST' && pathname === '/api/admin/sync/config') {
      if (!requireAdmin(req, res, urlObj)) return;
      const body = await readJsonBody(req);
      if (body.url !== undefined) await db.setSetting('gsheets_url', String(body.url || '').trim());
      if (body.defaultCourseId !== undefined) await db.setSetting('gsheets_default_course_id', String(body.defaultCourseId || ''));
      if (body.autoSync24h !== undefined) await db.setSetting('gsheets_auto_sync_24h', body.autoSync24h ? '1' : '0');
      await scheduleAutoSync24h();
      return sendJson(res, 200, {
        ok: true,
        nextSync: nextAutoSyncAt ? nextAutoSyncAt.toLocaleString('es-PE') : ''
      });
    }

    // Admin: sync directly from Google Sheets URL (linked to Google Forms)
    if (method === 'POST' && pathname === '/api/admin/sync/gsheets') {
      if (!requireAdmin(req, res, urlObj)) return;
      const body = await readJsonBody(req);
      if (body.autoSync24h !== undefined) {
        await db.setSetting('gsheets_auto_sync_24h', body.autoSync24h ? '1' : '0');
      }
      const result = await runGoogleSheetsSync({
        url: body.url,
        defaultCourseId: body.defaultCourseId,
        autoCreateCourses: body.autoCreateCourses
      });
      await scheduleAutoSync24h();
      return sendJson(res, 200, {
        ...result,
        nextSync: nextAutoSyncAt ? nextAutoSyncAt.toLocaleString('es-PE') : ''
      });
    }

    // Admin: preview Google Forms Excel / CSV import
    if (method === 'POST' && pathname === '/api/admin/import/preview') {
      if (!requireAdmin(req, res, urlObj)) return;
      const body = await readJsonBody(req, 15 * 1024 * 1024);
      if (!body.contentBase64) {
        return sendJson(res, 400, { error: 'No se recibió el archivo.' });
      }
      const buffer = Buffer.from(body.contentBase64, 'base64');
      const parsed = importer.parseSpreadsheetBuffer(buffer, body.sheetName || '');
      return sendJson(res, 200, {
        sheetNames: parsed.sheetNames,
        sheetName: parsed.sheetName,
        headers: parsed.headers,
        totalRows: parsed.totalRows,
        suggestedMapping: parsed.suggestedMapping,
        previewRows: parsed.rows.slice(0, 6)
      });
    }

    // Admin: execute Google Forms Excel / CSV import
    if (method === 'POST' && pathname === '/api/admin/import/execute') {
      if (!requireAdmin(req, res, urlObj)) return;
      const body = await readJsonBody(req, 15 * 1024 * 1024);
      if (!body.contentBase64) {
        return sendJson(res, 400, { error: 'No se recibió el archivo.' });
      }
      const buffer = Buffer.from(body.contentBase64, 'base64');
      const parsed = importer.parseSpreadsheetBuffer(buffer, body.sheetName || '');
      const summary = await importer.importRowsToDatabase(db, parsed.rows, {
        mapping: body.mapping || parsed.suggestedMapping,
        defaultCourseId: body.defaultCourseId || '',
        autoCreateCourses: body.autoCreateCourses !== false,
        skipDuplicates: body.skipDuplicates !== false
      });
      return sendJson(res, 200, { summary });
    }

    // Admin: list inscriptions
    if (method === 'GET' && pathname === '/api/admin/inscriptions') {
      if (!requireAdmin(req, res, urlObj)) return;
      const inscriptions = await db.listInscriptions({
        search: urlObj.searchParams.get('search') || '',
        cursoId: urlObj.searchParams.get('curso_id') || '',
        estado: urlObj.searchParams.get('estado') || ''
      });
      return sendJson(res, 200, { inscriptions });
    }

    // Admin: update/delete inscription
    const inscMatch = pathname.match(/^\/api\/admin\/inscriptions\/(\d+)$/);
    if (inscMatch) {
      if (!requireAdmin(req, res, urlObj)) return;
      const id = Number(inscMatch[1]);
      if (method === 'PUT') {
        const body = await readJsonBody(req);
        const updated = await db.updateInscription(id, body);
        if (!updated) return sendJson(res, 404, { error: 'Inscripción no encontrada.' });
        return sendJson(res, 200, { inscription: updated });
      }
      if (method === 'DELETE') {
        const ok = await db.deleteInscription(id);
        if (!ok) return sendJson(res, 404, { error: 'Inscripción no encontrada.' });
        return sendJson(res, 200, { ok: true });
      }
    }

    // Admin: list / create expenses (Cuadro de Gastos)
    if (method === 'GET' && pathname === '/api/admin/expenses') {
      if (!requireAdmin(req, res, urlObj)) return;
      return sendJson(res, 200, { expenses: await db.listExpenses() });
    }

    if (method === 'POST' && pathname === '/api/admin/expenses') {
      if (!requireAdmin(req, res, urlObj)) return;
      const body = await readJsonBody(req, 6 * 1024 * 1024);
      if (!body.concepto || !String(body.concepto).trim()) {
        return sendJson(res, 400, { error: 'Describe en qué se realizó el gasto.' });
      }
      if (body.monto === undefined || !Number.isFinite(Number(body.monto)) || Number(body.monto) <= 0) {
        return sendJson(res, 400, { error: 'Ingresa un monto válido mayor a 0.' });
      }
      const expense = await db.createExpense(body);
      return sendJson(res, 201, { expense });
    }

    const expMatch = pathname.match(/^\/api\/admin\/expenses\/(\d+)$/);
    if (expMatch) {
      if (!requireAdmin(req, res, urlObj)) return;
      const id = Number(expMatch[1]);
      if (method === 'PUT') {
        const body = await readJsonBody(req, 6 * 1024 * 1024);
        const updated = await db.updateExpense(id, body);
        if (!updated) return sendJson(res, 404, { error: 'Gasto no encontrado.' });
        return sendJson(res, 200, { expense: updated });
      }
      if (method === 'DELETE') {
        const ok = await db.deleteExpense(id);
        if (!ok) return sendJson(res, 404, { error: 'Gasto no encontrado.' });
        return sendJson(res, 200, { ok: true });
      }
    }

    if (method === 'GET' && pathname === '/api/admin/expenses/csv') {
      if (!requireAdmin(req, res, urlObj)) return;
      const rows = await db.listExpenses();
      const headers = ['Fecha', 'Concepto / En qué se gastó', 'Monto (S/)', 'Observaciones', 'Tiene Comprobante'];
      const lines = [headers.map(csvEscape).join(',')];
      for (const r of rows) {
        lines.push([
          r.fecha || '',
          r.concepto,
          Number(r.monto || 0).toFixed(2),
          r.observaciones || '',
          r.comprobante_url ? 'Sí' : 'No'
        ].map(csvEscape).join(','));
      }
      const csvContent = '\uFEFF' + lines.join('\r\n');
      const dateTag = new Date().toISOString().slice(0, 10);
      res.writeHead(200, {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="gastos_vicaria_iii_${dateTag}.csv"`
      });
      res.end(csvContent);
      return;
    }

    // Admin: export CSV (UTF-8 BOM for Excel)
    if (method === 'GET' && pathname === '/api/admin/export/csv') {
      if (!requireAdmin(req, res, urlObj)) return;
      const rows = await db.listInscriptions({
        search: urlObj.searchParams.get('search') || '',
        cursoId: urlObj.searchParams.get('curso_id') || '',
        estado: urlObj.searchParams.get('estado') || ''
      });

      const headers = [
        'Folio',
        'Nombre Completo',
        'Teléfono / WhatsApp',
        'Correo',
        'Fecha de Nacimiento',
        'Edad',
        'Parroquia / Comunidad',
        'Perfil',
        'Curso',
        'Precio Curso (S/)',
        'Monto Pagado (S/)',
        'Saldo Pendiente (S/)',
        'Modalidad',
        'Comprobante Yape',
        'Origen',
        'Estado',
        'Fecha de Inscripción',
        'Fecha de Pago',
        'Observaciones'
      ];

      const lines = [headers.map(csvEscape).join(',')];
      for (const r of rows) {
        lines.push([
          r.folio,
          r.nombre_completo,
          r.telefono,
          r.correo,
          r.fecha_nacimiento,
          r.edad ?? '',
          r.parroquia,
          r.perfil || '',
          r.curso_nombre,
          Number(r.curso_precio || 0).toFixed(2),
          Number(r.monto_pagado || 0).toFixed(2),
          Number(r.saldo_pendiente || 0).toFixed(2),
          r.curso_modalidad,
          r.comprobante_pago || '',
          r.origen || 'Manual',
          r.estado,
          r.fecha_inscripcion || r.creado_en || '',
          r.fecha_pago || '',
          r.observaciones
        ].map(csvEscape).join(','));
      }

      const csvContent = '\uFEFF' + lines.join('\r\n');
      const dateTag = new Date().toISOString().slice(0, 10);
      res.writeHead(200, {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="inscripciones_vicaria_iii_${dateTag}.csv"`
      });
      res.end(csvContent);
      return;
    }

    // Admin: download DB backup (SQLite file locally, JSON backup in Supabase mode)
    if (method === 'GET' && pathname === '/api/admin/backup') {
      if (!requireAdmin(req, res, urlObj)) return;
      const dateTag = new Date().toISOString().slice(0, 10);
      if (db.DB_PATH && fs.existsSync(db.DB_PATH)) {
        const data = fs.readFileSync(db.DB_PATH);
        res.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Content-Disposition': `attachment; filename="respaldo_vicaria3_${dateTag}.db"`
        });
        res.end(data);
        return;
      }
      const [courses, inscriptions] = await Promise.all([
        db.listCourses({ onlyActive: false }),
        db.listInscriptions()
      ]);
      const payload = JSON.stringify({ exportedAt: new Date().toISOString(), courses, inscriptions }, null, 2);
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': `attachment; filename="respaldo_vicaria3_${dateTag}.json"`
      });
      res.end(payload);
      return;
    }

    // Admin: change PIN
    if (method === 'POST' && pathname === '/api/admin/pin') {
      if (!requireAdmin(req, res, urlObj)) return;
      const body = await readJsonBody(req);
      const currentPin = String(body.current_pin || '').trim();
      const newPin = String(body.new_pin || '').trim();
      if (!(await db.verifyAdminPin(currentPin))) {
        return sendJson(res, 400, { error: 'El PIN actual es incorrecto.' });
      }
      if (newPin.length < 4) {
        return sendJson(res, 400, { error: 'El nuevo PIN debe tener al menos 4 caracteres.' });
      }
      await db.updateAdminPin(newPin);
      return sendJson(res, 200, { ok: true });
    }

    // Static files
    if (method === 'GET') {
      serveStatic(res, pathname);
      return;
    }

    sendJson(res, 404, { error: 'Ruta no encontrada.' });
  } catch (err) {
    sendJson(res, 400, { error: err.message || 'Error interno del servidor.' });
  }
});

server.listen(PORT, HOST, async () => {
  console.log(`=========================================================`);
  console.log(`  Inscripciones Cursos - Vicaría III`);
  console.log(`  Formulario público : http://${HOST}:${PORT}`);
  console.log(`  Panel administrador: http://${HOST}:${PORT}/admin`);
  console.log(`  Base de datos      : ${db.DB_MODE === 'supabase' ? 'Supabase (Cloud PostgreSQL)' : db.DB_PATH}`);
  console.log(`=========================================================`);
  await scheduleAutoSync24h();
});
