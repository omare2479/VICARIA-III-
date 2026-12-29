let coursesCache = [];
let activeCourseId = null;

const groupTabsEl = document.getElementById('groupTabs');
const selectedGroupDetailEl = document.getElementById('selectedGroupDetail');
const courseSelectEl = document.getElementById('curso_id');
const formEl = document.getElementById('inscriptionForm');
const alertEl = document.getElementById('formAlert');
const submitBtn = document.getElementById('submitBtn');
const birthInput = document.getElementById('fecha_nacimiento');
const ageInput = document.getElementById('edad');
const registrationView = document.getElementById('registrationView');
const receiptView = document.getElementById('receiptView');
const receiptFolioEl = document.getElementById('receiptFolio');
const receiptDetailsEl = document.getElementById('receiptDetails');
const newRegistrationBtn = document.getElementById('newRegistrationBtn');

function escapeHtml(text) {
  const div = document.createElement('div');
  div.textContent = text == null ? '' : String(text);
  return div.innerHTML;
}

function showAlert(msg) {
  alertEl.textContent = msg;
  alertEl.classList.add('show');
}

function hideAlert() {
  alertEl.textContent = '';
  alertEl.classList.remove('show');
}

function calcAge(dateStr) {
  if (!dateStr) return '';
  const d = new Date(`${dateStr}T00:00:00`);
  if (Number.isNaN(d.getTime())) return '';
  const today = new Date();
  let age = today.getFullYear() - d.getFullYear();
  const m = today.getMonth() - d.getMonth();
  if (m < 0 || (m === 0 && today.getDate() < d.getDate())) age--;
  return age >= 0 && age <= 120 ? String(age) : '';
}

birthInput.addEventListener('change', () => {
  const calculated = calcAge(birthInput.value);
  if (calculated) ageInput.value = calculated;
});

function renderGroupedSessions(sesiones) {
  if (!Array.isArray(sesiones) || sesiones.length === 0) return '';
  const groups = new Map();
  for (const s of sesiones) {
    const key = s.periodo || 'Programación';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(s);
  }
  const entries = Array.from(groups.entries());
  const gridClass = entries.length >= 2 ? 'period-grid-2' : 'session-list';
  return `<div class="${gridClass}">
    ${entries.map(([periodo, items]) => `
      <div class="session-period-group" style="background:#fff;">
        <div class="session-period-title">${escapeHtml(periodo)}</div>
        ${items.map((item) => `
          <div class="session-item-line">
            <span class="session-time">${escapeHtml(item.horario || '')}</span>
            <span class="session-name">${escapeHtml(item.curso || '')}</span>
          </div>
        `).join('')}
      </div>
    `).join('')}
  </div>`;
}

function renderSelectedGroupDetail() {
  const c = coursesCache.find((item) => String(item.id) === String(activeCourseId)) || coursesCache[0];
  if (!c) {
    selectedGroupDetailEl.innerHTML = '<div class="empty-state">No hay cursos disponibles en este momento.</div>';
    return;
  }

  const remaining = Math.max(0, c.cupo_maximo - c.inscritos);
  const isFull = remaining === 0;
  const badgeClass = isFull ? 'badge-danger' : remaining <= 5 ? 'badge-warning' : 'badge-success';
  const badgeText = isFull ? 'Cupo lleno' : `${remaining} lugares disponibles`;
  const priceLabel = Number(c.precio) > 0 ? `S/ ${Number(c.precio).toFixed(2)}` : 'Ingreso libre';

  selectedGroupDetailEl.innerHTML = `
    <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:0.6rem; flex-wrap:wrap; margin-bottom:0.5rem;">
      <div>
        <span class="badge badge-primary" style="margin-bottom:0.35rem;">${escapeHtml(c.grupo || 'Curso')}</span>
        <h3 style="font-size:1.08rem; color:var(--primary-dark); line-height:1.25;">${escapeHtml(c.nombre)}</h3>
      </div>
      <div style="display:flex; gap:0.4rem; align-items:center; flex-wrap:wrap;">
        <span class="price-tag">${escapeHtml(priceLabel)}</span>
        <span class="badge ${badgeClass}">${badgeText}</span>
      </div>
    </div>
    ${c.descripcion ? `<p class="course-desc" style="margin-bottom:0.6rem;">${escapeHtml(c.descripcion)}</p>` : ''}
    ${renderGroupedSessions(c.sesiones)}
    <div class="course-meta" style="margin-top:0.75rem;">
      <span><strong>Fechas:</strong> ${escapeHtml(c.fecha_inicio || '04 al 29 de enero')}</span>
      <span><strong>Modalidad:</strong> ${escapeHtml(c.modalidad || 'Presencial / Virtual')}</span>
      <span><strong>Sede:</strong> ${escapeHtml(c.sede || 'Vicaría III')}</span>
    </div>
  `;
}

function selectGroup(courseId) {
  activeCourseId = String(courseId);
  courseSelectEl.value = activeCourseId;
  document.querySelectorAll('.group-tab').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.courseId === activeCourseId);
  });
  renderSelectedGroupDetail();
}

function renderCourses() {
  courseSelectEl.innerHTML = '<option value="">-- Selecciona un grupo --</option>';

  if (!coursesCache.length) {
    groupTabsEl.innerHTML = '<div class="empty-state">No hay cursos abiertos en este momento.</div>';
    selectedGroupDetailEl.innerHTML = '';
    return;
  }

  if (!activeCourseId || !coursesCache.some((c) => String(c.id) === String(activeCourseId))) {
    activeCourseId = String(coursesCache[0].id);
  }

  groupTabsEl.innerHTML = '';
  for (const c of coursesCache) {
    const remaining = Math.max(0, c.cupo_maximo - c.inscritos);
    const isFull = remaining === 0;
    const priceLabel = Number(c.precio) > 0 ? `S/ ${Number(c.precio).toFixed(2)}` : 'Libre';

    // Select option
    const opt = document.createElement('option');
    opt.value = c.id;
    opt.textContent = isFull
      ? `${c.nombre} (Cupo lleno)`
      : `${c.nombre} (${remaining} lugares)`;
    opt.disabled = isFull;
    courseSelectEl.appendChild(opt);

    // Group tab button
    const tab = document.createElement('button');
    tab.type = 'button';
    tab.className = `group-tab ${String(c.id) === String(activeCourseId) ? 'active' : ''}`;
    tab.dataset.courseId = c.id;
    const shortTitle = c.grupo || c.nombre.split(':')[0];
    tab.innerHTML = `
      <span class="group-tab-title">${escapeHtml(shortTitle)}</span>
      <span class="group-tab-meta">
        <span>${escapeHtml(priceLabel)}</span>
        <span>${isFull ? 'Lleno' : `${remaining} cupos`}</span>
      </span>
    `;
    tab.addEventListener('click', () => selectGroup(c.id));
    groupTabsEl.appendChild(tab);
  }

  courseSelectEl.value = activeCourseId;
  renderSelectedGroupDetail();
}

courseSelectEl.addEventListener('change', () => {
  if (courseSelectEl.value) selectGroup(courseSelectEl.value);
});

async function loadCourses() {
  try {
    const res = await fetch('/api/courses');
    const data = await res.json();
    coursesCache = data.courses || [];
    renderCourses();
  } catch {
    groupTabsEl.innerHTML = '<div class="empty-state">Error al cargar los cursos. Verifica que el servidor esté activo.</div>';
  }
}

function showReceipt(ins) {
  receiptFolioEl.textContent = ins.folio;
  const fields = [
    ['Nombre completo', ins.nombre_completo],
    ['Curso', ins.curso_nombre],
    ['Teléfono / WhatsApp', ins.telefono],
    ['Correo electrónico', ins.correo || 'No proporcionado'],
    ['Edad / Fecha nac.', ins.edad ? `${ins.edad} años${ins.fecha_nacimiento ? ` (${ins.fecha_nacimiento})` : ''}` : (ins.fecha_nacimiento || 'No proporcionado')],
    ['Parroquia / Comunidad', ins.parroquia || 'No especificada'],
    ['Horario / Modalidad', `${ins.curso_horario || 'Por confirmar'} · ${ins.curso_modalidad || 'Presencial'}`],
    ['Fecha de registro', ins.creado_en || new Date().toLocaleString('es-MX')]
  ];

  receiptDetailsEl.innerHTML = fields
    .map(([label, val]) => `
      <div class="receipt-field">
        <span>${escapeHtml(label)}</span>
        <strong>${escapeHtml(val)}</strong>
      </div>
    `)
    .join('');

  registrationView.classList.add('hidden');
  receiptView.classList.remove('hidden');
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

formEl.addEventListener('submit', async (e) => {
  e.preventDefault();
  hideAlert();

  const payload = {
    curso_id: courseSelectEl.value,
    nombre_completo: document.getElementById('nombre_completo').value.trim(),
    telefono: document.getElementById('telefono').value.trim(),
    correo: document.getElementById('correo').value.trim(),
    fecha_nacimiento: birthInput.value,
    edad: ageInput.value.trim(),
    parroquia: document.getElementById('parroquia').value.trim(),
    observaciones: document.getElementById('observaciones').value.trim()
  };

  if (!payload.curso_id) return showAlert('Por favor selecciona un curso.');
  if (!payload.nombre_completo) return showAlert('Por favor escribe tu nombre completo.');
  if (!payload.telefono) return showAlert('Por favor escribe tu teléfono o WhatsApp.');

  submitBtn.disabled = true;
  submitBtn.textContent = 'Registrando...';

  try {
    const res = await fetch('/api/inscriptions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || 'No se pudo completar la inscripción.');
    }

    formEl.reset();
    showReceipt(data.inscription);
    await loadCourses();
  } catch (err) {
    showAlert(err.message);
  } finally {
    submitBtn.disabled = false;
    submitBtn.textContent = 'Registrar Inscripción';
  }
});

newRegistrationBtn.addEventListener('click', () => {
  receiptView.classList.add('hidden');
  registrationView.classList.remove('hidden');
  hideAlert();
  loadCourses();
});

loadCourses();
