const zlib = require('node:zlib');

function normalizeText(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

function normalizePhone(value) {
  return String(value || '').replace(/\D+/g, '');
}

function decodeXmlEntities(str) {
  return String(str || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)));
}

function excelSerialToIsoDate(serial) {
  const num = Number(serial);
  if (!Number.isFinite(num) || num <= 0) return '';
  // Excel epoch: 1899-12-30 (accounting for Excel's 1900 leap year bug)
  const utcMs = Date.UTC(1899, 11, 30) + Math.floor(num) * 86400000;
  const d = new Date(utcMs);
  if (Number.isNaN(d.getTime())) return '';
  return d.toISOString().slice(0, 10);
}

function formatExcelDate(value) {
  if (value === null || value === undefined || value === '') return '';

  if (typeof value === 'number' && value > 1000 && value < 100000) {
    return excelSerialToIsoDate(value);
  }

  const str = String(value).trim();
  if (/^\d{4,5}(\.\d+)?$/.test(str)) {
    const n = Number(str);
    if (n > 1000 && n < 100000) return excelSerialToIsoDate(n);
  }

  // YYYY-MM-DD
  if (/^\d{4}-\d{1,2}-\d{1,2}/.test(str)) {
    const [y, m, d] = str.slice(0, 10).split('-');
    return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
  }
  // DD/MM/YYYY or DD-MM-YYYY
  const dmy = str.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})/);
  if (dmy) {
    let year = Number(dmy[3]);
    if (year < 100) year += year > 30 ? 1900 : 2000;
    return `${year}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}`;
  }

  return str;
}

// --- Minimal ZIP reader (Central Directory) for .xlsx ---
function readZipEntries(buffer) {
  const entries = new Map();
  // Locate End of Central Directory (EOCD) signature 0x06054b50
  let eocdOffset = -1;
  const minOffset = Math.max(0, buffer.length - 65557);
  for (let i = buffer.length - 22; i >= minOffset; i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error('El archivo .xlsx no es un archivo ZIP válido.');
  }

  const totalEntries = buffer.readUInt16LE(eocdOffset + 10);
  let cdOffset = buffer.readUInt32LE(eocdOffset + 16);

  for (let i = 0; i < totalEntries; i++) {
    if (buffer.readUInt32LE(cdOffset) !== 0x02014b50) break;
    const compressionMethod = buffer.readUInt16LE(cdOffset + 10);
    const compressedSize = buffer.readUInt32LE(cdOffset + 20);
    const fileNameLen = buffer.readUInt16LE(cdOffset + 28);
    const extraLen = buffer.readUInt16LE(cdOffset + 30);
    const commentLen = buffer.readUInt16LE(cdOffset + 32);
    const localHeaderOffset = buffer.readUInt32LE(cdOffset + 42);

    const name = buffer.toString('utf8', cdOffset + 46, cdOffset + 46 + fileNameLen);
    cdOffset += 46 + fileNameLen + extraLen + commentLen;

    if (name.endsWith('/')) continue;

    // Read local file header to find data start
    if (buffer.readUInt32LE(localHeaderOffset) !== 0x04034b50) continue;
    const localNameLen = buffer.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = buffer.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const compressedSlice = buffer.subarray(dataStart, dataStart + compressedSize);

    let fileData;
    if (compressionMethod === 0) {
      fileData = Buffer.from(compressedSlice);
    } else if (compressionMethod === 8) {
      fileData = zlib.inflateRawSync(compressedSlice);
    } else {
      continue;
    }
    entries.set(name, fileData);
  }

  return entries;
}

function colLettersToIndex(letters) {
  let idx = 0;
  for (let i = 0; i < letters.length; i++) {
    idx = idx * 26 + (letters.charCodeAt(i) - 64);
  }
  return idx - 1;
}

function parseSharedStrings(xml) {
  if (!xml) return [];
  const strings = [];
  const siRegex = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
  let match;
  while ((match = siRegex.exec(xml)) !== null) {
    const inner = match[1];
    let text = '';
    const tRegex = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
    let tMatch;
    while ((tMatch = tRegex.exec(inner)) !== null) {
      text += decodeXmlEntities(tMatch[1]);
    }
    strings.push(text);
  }
  return strings;
}

function parseDateStyleIndices(stylesXml) {
  const dateStyleSet = new Set();
  if (!stylesXml) return dateStyleSet;

  const customDateFmtIds = new Set();
  const numFmtRegex = /<numFmt\b[^>]*numFmtId="(\d+)"[^>]*formatCode="([^"]*)"/g;
  let m;
  while ((m = numFmtRegex.exec(stylesXml)) !== null) {
    const id = Number(m[1]);
    const code = m[2].toLowerCase();
    if (/[dmy]/.test(code) && !code.includes('#') && !code.includes('0.00')) {
      customDateFmtIds.add(id);
    }
  }

  const cellXfsMatch = stylesXml.match(/<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/);
  if (cellXfsMatch) {
    const xfRegex = /<xf\b([^>]*)\/?>/g;
    let xfMatch;
    let idx = 0;
    while ((xfMatch = xfRegex.exec(cellXfsMatch[1])) !== null) {
      const attrs = xfMatch[1];
      const fmtMatch = attrs.match(/numFmtId="(\d+)"/);
      if (fmtMatch) {
        const fmtId = Number(fmtMatch[1]);
        if ((fmtId >= 14 && fmtId <= 22) || (fmtId >= 45 && fmtId <= 47) || customDateFmtIds.has(fmtId)) {
          dateStyleSet.add(idx);
        }
      }
      idx++;
    }
  }

  return dateStyleSet;
}

function parseWorkbookSheets(entries) {
  const wbXml = entries.get('xl/workbook.xml')?.toString('utf8') || '';
  const relsXml = entries.get('xl/_rels/workbook.xml.rels')?.toString('utf8') || '';

  const relMap = new Map();
  const relRegex = /<Relationship\b[^>]*Id="([^"]+)"[^>]*Target="([^"]+)"/g;
  let rm;
  while ((rm = relRegex.exec(relsXml)) !== null) {
    let target = rm[2].replace(/^\/+/, '');
    if (!target.startsWith('xl/')) target = `xl/${target}`;
    relMap.set(rm[1], target);
  }

  const sheets = [];
  const sheetRegex = /<sheet\b([^>]*)\/?>/g;
  let sm;
  let fallbackIndex = 1;
  while ((sm = sheetRegex.exec(wbXml)) !== null) {
    const attrs = sm[1];
    const nameMatch = attrs.match(/name="([^"]+)"/);
    const ridMatch = attrs.match(/r:id="([^"]+)"/);
    const name = nameMatch ? decodeXmlEntities(nameMatch[1]) : `Hoja${fallbackIndex}`;
    const target = (ridMatch && relMap.get(ridMatch[1])) || `xl/worksheets/sheet${fallbackIndex}.xml`;
    sheets.push({ name, target });
    fallbackIndex++;
  }

  return sheets;
}

function parseWorksheetXml(sheetXml, sharedStrings, dateStyleIndices) {
  const matrix = [];
  const rowRegex = /<row\b[^>]*>([\s\S]*?)<\/row>/g;
  let rowMatch;

  while ((rowMatch = rowRegex.exec(sheetXml)) !== null) {
    const rowContent = rowMatch[1];
    const cells = [];
    const cellRegex = /<c\b([^>]*)>([\s\S]*?)<\/c>|<c\b([^>]*)\/>/g;
    let cMatch;
    let autoCol = 0;

    while ((cMatch = cellRegex.exec(rowContent)) !== null) {
      const attrs = cMatch[1] || cMatch[3] || '';
      const inner = cMatch[2] || '';

      const refMatch = attrs.match(/r="([A-Z]+)\d+"/);
      const colIdx = refMatch ? colLettersToIndex(refMatch[1]) : autoCol;
      autoCol = colIdx + 1;

      const typeMatch = attrs.match(/t="([^"]+)"/);
      const type = typeMatch ? typeMatch[1] : '';
      const styleMatch = attrs.match(/s="(\d+)"/);
      const styleIdx = styleMatch ? Number(styleMatch[1]) : -1;

      let value = '';
      if (type === 's') {
        const vMatch = inner.match(/<v>([\s\S]*?)<\/v>/);
        const sIdx = vMatch ? Number(vMatch[1]) : -1;
        value = sharedStrings[sIdx] ?? '';
      } else if (type === 'inlineStr') {
        const tRegex = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
        let tm;
        while ((tm = tRegex.exec(inner)) !== null) {
          value += decodeXmlEntities(tm[1]);
        }
      } else if (type === 'str' || type === 'e') {
        const vMatch = inner.match(/<v>([\s\S]*?)<\/v>/);
        value = vMatch ? decodeXmlEntities(vMatch[1]) : '';
      } else if (type === 'b') {
        const vMatch = inner.match(/<v>([\s\S]*?)<\/v>/);
        value = vMatch && vMatch[1] === '1' ? 'Sí' : 'No';
      } else {
        const vMatch = inner.match(/<v>([\s\S]*?)<\/v>/);
        if (vMatch) {
          const rawVal = vMatch[1].trim();
          const numVal = Number(rawVal);
          if (dateStyleIndices.has(styleIdx) && Number.isFinite(numVal) && numVal > 1000) {
            value = excelSerialToIsoDate(numVal);
          } else {
            value = rawVal;
          }
        }
      }

      cells[colIdx] = value;
    }

    if (cells.some((v) => v !== undefined && String(v).trim() !== '')) {
      matrix.push(cells);
    }
  }

  return matrix;
}

// --- CSV parser ---
function parseCsvText(text) {
  const clean = text.replace(/^\uFEFF/, '');
  // Detect delimiter from first line
  const firstLine = clean.split(/\r?\n/)[0] || '';
  const commaCount = (firstLine.match(/,/g) || []).length;
  const semiCount = (firstLine.match(/;/g) || []).length;
  const tabCount = (firstLine.match(/\t/g) || []).length;
  let delimiter = ',';
  if (semiCount > commaCount && semiCount >= tabCount) delimiter = ';';
  else if (tabCount > commaCount && tabCount > semiCount) delimiter = '\t';

  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    const next = clean[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field);
      field = '';
    } else if (ch === '\r' && next === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      i++;
    } else if (ch === '\n' || ch === '\r') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  return rows.filter((r) => r.some((cell) => String(cell || '').trim() !== ''));
}

function matrixToObjects(matrix) {
  if (!matrix.length) return { headers: [], rows: [] };
  const rawHeaders = matrix[0].map((h, i) => {
    const label = String(h ?? '').trim();
    return label || `Columna ${i + 1}`;
  });

  // Deduplicate identical header names
  const seen = new Map();
  const headers = rawHeaders.map((h) => {
    const count = seen.get(h) || 0;
    seen.set(h, count + 1);
    return count === 0 ? h : `${h} (${count + 1})`;
  });

  const rows = [];
  for (let r = 1; r < matrix.length; r++) {
    const line = matrix[r];
    const obj = {};
    let hasAny = false;
    for (let c = 0; c < headers.length; c++) {
      const val = line[c] !== undefined ? String(line[c]).trim() : '';
      obj[headers[c]] = val;
      if (val !== '') hasAny = true;
    }
    if (hasAny) rows.push(obj);
  }

  return { headers, rows };
}

function detectColumnMapping(headers) {
  const mapping = {
    nombre_completo: '',
    apellidos: '',
    telefono: '',
    correo: '',
    fecha_nacimiento: '',
    edad: '',
    parroquia: '',
    curso: '',
    perfil: '',
    comprobante_pago: '',
    estado_pago: '',
    observaciones: ''
  };

  for (const h of headers) {
    const n = normalizeText(h);
    if (!n || n.includes('marca temporal') || n === 'timestamp') continue;

    if (!mapping.nombre_completo && (n.includes('nombres y apellidos') || n.includes('nombre completo') || n === 'nombre' || n.includes('nombres') || n.includes('participante') || n.includes('alumno'))) {
      mapping.nombre_completo = h;
      continue;
    }
    if (!mapping.apellidos && (n.includes('apellido') || n.includes('apellidos'))) {
      mapping.apellidos = h;
      continue;
    }
    if (!mapping.telefono && (n.includes('telefono') || n.includes('whatsapp') || n.includes('celular') || n.includes('movil') || n.includes('contacto') || n.includes('numero'))) {
      mapping.telefono = h;
      continue;
    }
    if (!mapping.correo && (n.includes('correo') || n.includes('email') || n.includes('e-mail') || n.includes('mail'))) {
      mapping.correo = h;
      continue;
    }
    if (!mapping.fecha_nacimiento && (n.includes('nacimiento') || n.includes('fecha nac') || n.includes('cumpleanos'))) {
      mapping.fecha_nacimiento = h;
      continue;
    }
    if (!mapping.edad && (n === 'edad' || n.includes('anos') || n.includes('edad'))) {
      mapping.edad = h;
      continue;
    }
    if (!mapping.parroquia && (n.includes('parroquia') || n.includes('capilla') || n.includes('comunidad') || n.includes('iglesia') || n.includes('templo'))) {
      mapping.parroquia = h;
      continue;
    }
    if (!mapping.curso && !n.includes('informacion') && (n.includes('paquete') || n.includes('curso') || n.includes('taller') || /\bformacion\b/.test(n) || n.includes('modulo') || n.includes('nivel'))) {
      mapping.curso = h;
      continue;
    }
    if (!mapping.perfil && (n.includes('opcion') || n.includes('perfil') || n.includes('ministerio') || n.includes('cargo'))) {
      mapping.perfil = h;
      continue;
    }
    if (!mapping.comprobante_pago && (n.includes('yape') || n.includes('comprobante') || n.includes('adjunta tu pago') || n.includes('voucher'))) {
      mapping.comprobante_pago = h;
      continue;
    }
    if (!mapping.estado_pago && (n.includes('estado') || n === 'columna 14' || n.includes('pago'))) {
      mapping.estado_pago = h;
      continue;
    }
    if (!mapping.observaciones && (n.includes('observacion') || n.includes('comentario') || n.includes('nota') || n.includes('direccion'))) {
      mapping.observaciones = h;
    }
  }

  return mapping;
}

function parseSpreadsheetBuffer(buffer, requestedSheet = '') {
  const isZip = buffer.length >= 4 && buffer[0] === 0x50 && buffer[1] === 0x4b && buffer[2] === 0x03 && buffer[3] === 0x04;

  let sheetNames = ['Hoja 1'];
  let sheetName = 'Hoja 1';
  let matrix = [];

  if (isZip) {
    const entries = readZipEntries(buffer);
    const sheets = parseWorkbookSheets(entries);
    if (sheets.length === 0) {
      throw new Error('El archivo Excel (.xlsx) no contiene hojas de cálculo.');
    }
    sheetNames = sheets.map((s) => s.name);
    const selected = sheets.find((s) => s.name === requestedSheet) || sheets[0];
    sheetName = selected.name;

    const sheetXml = entries.get(selected.target)?.toString('utf8');
    if (!sheetXml) {
      throw new Error(`No se pudo leer la hoja "${sheetName}" del archivo Excel.`);
    }
    const sharedStrings = parseSharedStrings(entries.get('xl/sharedStrings.xml')?.toString('utf8'));
    const dateStyles = parseDateStyleIndices(entries.get('xl/styles.xml')?.toString('utf8'));
    matrix = parseWorksheetXml(sheetXml, sharedStrings, dateStyles);
  } else {
    // Legacy binary .xls signature check (D0 CF 11 E0)
    if (buffer.length >= 4 && buffer[0] === 0xd0 && buffer[1] === 0xcf && buffer[2] === 0x11 && buffer[3] === 0xe0) {
      throw new Error('El formato antiguo .xls no es compatible. En Excel o Google Sheets guarda el archivo como .xlsx o .csv.');
    }
    const text = buffer.toString('utf8');
    matrix = parseCsvText(text);
  }

  const { headers, rows } = matrixToObjects(matrix);
  const suggestedMapping = detectColumnMapping(headers);

  return {
    sheetNames,
    sheetName,
    headers,
    totalRows: rows.length,
    suggestedMapping,
    rows
  };
}

async function importRowsToDatabase(db, rows, options) {
  const {
    mapping = {},
    defaultCourseId = '',
    autoCreateCourses = true,
    skipDuplicates = true
  } = options || {};

  const summary = {
    totalRows: rows.length,
    imported: 0,
    skippedDuplicates: 0,
    createdCourses: [],
    errors: []
  };

  const existingCourses = await db.listCourses({ onlyActive: false });
  const courseMap = new Map();
  for (const c of existingCourses) {
    courseMap.set(normalizeText(c.nombre), c);
  }

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const rowNumber = i + 2;

    try {
      let firstName = mapping.nombre_completo ? String(row[mapping.nombre_completo] ?? '').trim() : '';
      if (!firstName && row['Escuela']) {
        firstName = String(row['Escuela']).trim();
      }
      const lastName = mapping.apellidos ? String(row[mapping.apellidos] ?? '').trim() : '';
      const nombreCompleto = [firstName, lastName].filter(Boolean).join(' ').trim();

      const telefono = mapping.telefono ? String(row[mapping.telefono] ?? '').trim() : '';
      const correo = mapping.correo ? String(row[mapping.correo] ?? '').trim() : '';
      const fechaNacimiento = mapping.fecha_nacimiento ? formatExcelDate(row[mapping.fecha_nacimiento]) : '';
      const edadRaw = mapping.edad ? String(row[mapping.edad] ?? '').trim() : '';
      const edadMatch = edadRaw.match(/\d+/);
      const edad = edadMatch ? edadMatch[0] : '';
      const parroquia = mapping.parroquia ? String(row[mapping.parroquia] ?? '').trim() : '';
      const perfil = mapping.perfil ? String(row[mapping.perfil] ?? '').trim() : '';
      const comprobantePago = mapping.comprobante_pago ? String(row[mapping.comprobante_pago] ?? '').trim() : '';
      const fechaInscripcion = String(row['Marca temporal'] || row['Timestamp'] || '').trim();
      // Nunca confirmar pagos automáticamente solo por adjuntar una foto:
      // si trae enlace de comprobante, entra como "Por verificar" con monto_pagado = 0 hasta revisión manual.
      const estado = comprobantePago.startsWith('http') ? 'Por verificar' : 'Pendiente';
      const observaciones = mapping.observaciones ? String(row[mapping.observaciones] ?? '').trim() : '';

      if (!nombreCompleto && !telefono && !correo) {
        continue;
      }

      if (!nombreCompleto) {
        summary.errors.push(`Fila ${rowNumber}: Falta el nombre completo.`);
        continue;
      }

      if (!telefono && !correo) {
        summary.errors.push(`Fila ${rowNumber} (${nombreCompleto}): Falta teléfono o correo.`);
        continue;
      }

      let targetCourseId = null;
      let courseNameRaw = mapping.curso ? String(row[mapping.curso] ?? '').trim() : '';

      // Smart matching for Vicaría III paquetes (short prefix match or perfil fallback)
      if (!courseNameRaw && perfil) {
        const pNorm = normalizeText(perfil);
        if (pNorm.includes('nuevo')) courseNameRaw = 'Paquete Grupo 1';
        else if (pNorm.includes('mayor de 2') || pNorm.includes('2 +') || pNorm.includes('2+')) courseNameRaw = 'Paquete Grupo 2';
        else if (pNorm.includes('agente')) courseNameRaw = 'Paquete Grupo 3';
      }

      if (courseNameRaw) {
        // Strip long schedule description after em-dash so it matches our clean course title
        const shortName = courseNameRaw.split('—')[0].trim();
        const key = normalizeText(shortName);
        let found = courseMap.get(key);
        if (!found) {
          for (const [k, c] of courseMap.entries()) {
            if (k.includes(key) || key.includes(k)) {
              found = c;
              break;
            }
          }
        }
        if (!found && autoCreateCourses) {
          found = await db.createCourse({
            nombre: shortName,
            descripcion: courseNameRaw.includes('—') ? courseNameRaw.split('—').slice(1).join('—').trim() : 'Curso creado automáticamente desde importación de Google Forms.',
            modalidad: 'Presencial / Virtual',
            sede: 'Vicaría III',
            cupo_maximo: 100,
            activo: 1
          });
          courseMap.set(key, found);
          summary.createdCourses.push(found.nombre);
        }
        if (found) {
          targetCourseId = found.id;
        }
      }

      if (!targetCourseId && defaultCourseId) {
        targetCourseId = Number(defaultCourseId);
      }

      if (!targetCourseId) {
        summary.errors.push(`Fila ${rowNumber} (${nombreCompleto}): No se pudo asignar un curso.`);
        continue;
      }

      if (skipDuplicates && (await db.hasDuplicateInscription(nombreCompleto, telefono, targetCourseId))) {
        summary.skippedDuplicates++;
        continue;
      }

      await db.createInscription(
        {
          curso_id: targetCourseId,
          nombre_completo: nombreCompleto,
          telefono: telefono || 'Sin teléfono',
          correo,
          fecha_nacimiento: fechaNacimiento,
          edad,
          parroquia,
          perfil,
          comprobante_pago: comprobantePago,
          monto_pagado: 0,
          fecha_inscripcion: fechaInscripcion,
          fecha_pago: '',
          observaciones,
          estado,
          origen: 'Google Forms / Excel'
        },
        { ignoreCapacity: true }
      );

      summary.imported++;
    } catch (err) {
      summary.errors.push(`Fila ${rowNumber}: ${err.message}`);
    }
  }

  return summary;
}

module.exports = {
  normalizeText,
  normalizePhone,
  parseSpreadsheetBuffer,
  importRowsToDatabase
};
