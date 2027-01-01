let adminToken = sessionStorage.getItem('vicaria3_admin_token') || '';
let allCourses = [];
let allInscriptions = [];
let allInscriptionsUnfiltered = [];
let allExpenses = [];
let activeAdminGroupId = null;
let pendingExpenseImageDataUrl = '';

const loginSection = document.getElementById('loginSection');
const dashboardSection = document.getElementById('dashboardSection');
const logoutBtn = document.getElementById('logoutBtn');
const loginForm = document.getElementById('loginForm');
const loginAlert = document.getElementById('loginAlert');

const filterSearch = document.getElementById('filterSearch');
const filterCourse = document.getElementById('filterCourse');
const filterStatus = document.getElementById('filterStatus');
const inscriptionsTbody = document.getElementById('inscriptionsTbody');
const adminGroupTabs = document.getElementById('adminGroupTabs');
const adminGroupDetail = document.getElementById('adminGroupDetail');

function formatFechaCorta(val) {
  if (!val) return '—';
  const s = String(val).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const [y, m, d] = s.split('-');
    return `${d}/${m}/${y}`;
  }
  if (/^\d{4}-\d{2}-\d{2}T/.test(s)) {
    const [y, m, d] = s.slice(0, 10).split('-');
    return `${d}/${m}/${y}`;
  }
  return s;
}

function escapeHtml(text) {
  const div = document.createElement('div');
  div.textContent = text == null ? '' : String(text);
  return div.innerHTML;
}

function showBoxAlert(el, msg, type = 'error') {
  el.textContent = msg;
  el.className = `alert alert-${type} show`;
}

function hideBoxAlert(el) {
  el.textContent = '';
  el.className = 'alert';
}

async function apiFetch(url, options = {}) {
  const headers = Object.assign({ 'Content-Type': 'application/json' }, options.headers || {});
  if (adminToken) headers['X-Admin-Token'] = adminToken;
  const res = await fetch(url, { ...options, headers });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) {
    handleLogout(false);
    throw new Error(data.error || 'Sesión expirada.');
  }
  if (!res.ok) {
    throw new Error(data.error || 'Error en la operación.');
  }
  return data;
}

function openModal(id) {
  document.getElementById(id).classList.add('open');
}

function closeModal(id) {
  document.getElementById(id).classList.remove('open');
}

document.querySelectorAll('[data-close-modal]').forEach((btn) => {
  btn.addEventListener('click', () => closeModal(btn.dataset.closeModal));
});

// Tabs
function switchTab(target) {
  document.querySelectorAll('.tab-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === target));
  ['inscriptions', 'courses', 'payments', 'expenses', 'import', 'settings'].forEach((name) => {
    document.getElementById(`tab-${name}`).classList.toggle('hidden', name !== target);
  });
}

document.querySelectorAll('.tab-btn').forEach((btn) => {
  btn.addEventListener('click', () => switchTab(btn.dataset.tab));
});

document.getElementById('goImportBtn').addEventListener('click', () => switchTab('import'));

// Login / Logout
loginForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  hideBoxAlert(loginAlert);
  const pin = document.getElementById('pinInput').value.trim();
  try {
    const res = await fetch('/api/admin/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'PIN incorrecto.');
    adminToken = data.token;
    sessionStorage.setItem('vicaria3_admin_token', adminToken);
    document.getElementById('pinInput').value = '';
    enterDashboard();
  } catch (err) {
    showBoxAlert(loginAlert, err.message, 'error');
  }
});

async function handleLogout(notifyServer = true) {
  if (notifyServer && adminToken) {
    fetch('/api/admin/logout', {
      method: 'POST',
      headers: { 'X-Admin-Token': adminToken }
    }).catch(() => {});
  }
  adminToken = '';
  sessionStorage.removeItem('vicaria3_admin_token');
  dashboardSection.classList.add('hidden');
  logoutBtn.classList.add('hidden');
  loginSection.classList.remove('hidden');
}

logoutBtn.addEventListener('click', () => handleLogout(true));

let liveRefreshInterval = null;

async function enterDashboard() {
  loginSection.classList.add('hidden');
  dashboardSection.classList.remove('hidden');
  logoutBtn.classList.remove('hidden');
  const liveEl = document.getElementById('liveIndicator');
  if (liveEl) liveEl.classList.remove('hidden');
  await refreshAll(true);
  if (liveRefreshInterval) clearInterval(liveRefreshInterval);
  // Refrescar panel en tiempo real cada 30 segundos sin recargar la página
  liveRefreshInterval = setInterval(() => {
    const anyModalOpen = document.querySelector('.modal-backdrop.open');
    if (adminToken && !anyModalOpen && !document.hidden) {
      refreshAll(true);
    }
  }, 30000);
}

async function refreshAll(triggerLiveSync = false) {
  try {
    await loadStats(triggerLiveSync);
    await Promise.all([loadCourses(), loadInscriptions(), loadExpenses(), loadSyncConfig()]);
  } catch (err) {
    console.error(err);
  }
}

async function loadSyncConfig() {
  try {
    const { config } = await apiFetch('/api/admin/sync/config');
    if (config.url) document.getElementById('gsheetsUrlInput').value = config.url;
    if (config.defaultCourseId) document.getElementById('gsheetsDefaultCourse').value = config.defaultCourseId;
    document.getElementById('gsheetsAutoSync24h').checked = config.autoSync24h !== false;
    document.getElementById('gsheetsLastSync').textContent = config.lastSync
      ? `Última sincronización: ${config.lastSync}${config.lastSyncStatus ? ` · ${config.lastSyncStatus}` : ''}`
      : '';
    document.getElementById('gsheetsNextSync').textContent = config.autoSync24h && config.nextSync
      ? `Sincronización en tiempo real activa (cada 1 min) · Próxima: ${config.nextSync}`
      : (config.autoSync24h ? 'Sincronización en tiempo real activa (cada 1 min).' : 'Sincronización automática desactivada.');
  } catch {}
}

async function loadStats(triggerLiveSync = false) {
  const { stats } = await apiFetch(`/api/admin/stats${triggerLiveSync ? '?live=1' : ''}`);
  const recaudado = Number(stats.monto_recaudado || 0);
  const gastos = Number(stats.total_gastos || 0);
  const saldoReal = Number(stats.saldo_real ?? (recaudado - gastos));
  const porCobrar = Number(stats.monto_pendiente || 0);

  document.getElementById('kpiTotal').textContent = stats.total;
  document.getElementById('kpiConfirmadas').textContent = stats.confirmadas;
  const sinCompletar = (stats.pendientes || 0) + (stats.parciales || 0) + (stats.por_verificar || 0);
  document.getElementById('kpiPendientes').textContent = sinCompletar;
  document.getElementById('kpiCursos').textContent = stats.cursos_activos;

  document.getElementById('kpiRecaudadoBig').textContent = `S/ ${recaudado.toFixed(2)}`;
  document.getElementById('kpiGastosBig').textContent = `S/ ${gastos.toFixed(2)}`;
  document.getElementById('kpiSaldoReal').textContent = `S/ ${saldoReal.toFixed(2)}`;
  document.getElementById('kpiSaldoReal').style.color = saldoReal < 0 ? 'var(--danger)' : 'var(--primary-dark)';

  const extraParts = [];
  if (stats.por_verificar) extraParts.push(`${stats.por_verificar} por verificar`);
  if (stats.parciales) extraParts.push(`${stats.parciales} parcial`);
  document.getElementById('kpiPorCobrar').textContent = `Por cobrar: S/ ${porCobrar.toFixed(2)}${extraParts.length ? ` (${extraParts.join(', ')})` : ''}`;

  document.getElementById('payBadgeRecaudado').textContent = `Recaudado real: S/ ${recaudado.toFixed(2)}`;
  document.getElementById('payBadgePendiente').textContent = `Por cobrar real: S/ ${porCobrar.toFixed(2)}`;

  document.getElementById('cajaIngresos').textContent = `S/ ${recaudado.toFixed(2)}`;
  document.getElementById('cajaGastos').textContent = `S/ ${gastos.toFixed(2)}`;
  document.getElementById('cajaSaldoReal').textContent = `S/ ${saldoReal.toFixed(2)}`;
  document.getElementById('cajaSaldoReal').style.color = saldoReal < 0 ? 'var(--danger)' : 'var(--primary-dark)';
}

async function loadCourses() {
  const { courses } = await apiFetch('/api/admin/courses');
  allCourses = courses || [];

  // Update course filter dropdown
  const prevFilter = filterCourse.value;
  filterCourse.innerHTML = '<option value="">Todos los cursos</option>';
  const editSelect = document.getElementById('editInscCourse');
  const manualSelect = document.getElementById('manualInscCourse');
  const importDefaultSelect = document.getElementById('importDefaultCourse');
  const gsheetsDefaultSelect = document.getElementById('gsheetsDefaultCourse');
  const prevGsheetsCourse = gsheetsDefaultSelect.value;
  editSelect.innerHTML = '';
  manualSelect.innerHTML = '<option value="">-- Selecciona un curso --</option>';
  importDefaultSelect.innerHTML = '<option value="">-- Ninguno (usar columna de curso del Excel) --</option>';
  gsheetsDefaultSelect.innerHTML = '<option value="">-- Ninguno (detectar columna de curso) --</option>';

  for (const c of allCourses) {
    const opt1 = document.createElement('option');
    opt1.value = c.id;
    opt1.textContent = c.nombre;
    filterCourse.appendChild(opt1);

    const opt2 = document.createElement('option');
    opt2.value = c.id;
    opt2.textContent = c.nombre;
    editSelect.appendChild(opt2);

    const opt3 = document.createElement('option');
    opt3.value = c.id;
    opt3.textContent = c.nombre;
    manualSelect.appendChild(opt3);

    const opt4 = document.createElement('option');
    opt4.value = c.id;
    opt4.textContent = c.nombre;
    importDefaultSelect.appendChild(opt4);

    const opt5 = document.createElement('option');
    opt5.value = c.id;
    opt5.textContent = c.nombre;
    gsheetsDefaultSelect.appendChild(opt5);
  }
  filterCourse.value = prevFilter;
  if (prevGsheetsCourse) gsheetsDefaultSelect.value = prevGsheetsCourse;

  renderCoursesTable();
}

function renderAdminGroupedSessions(sesiones) {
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

function selectAdminGroup(courseId) {
  activeAdminGroupId = String(courseId);
  document.querySelectorAll('#adminGroupTabs .group-tab').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.courseId === activeAdminGroupId);
  });
  renderAdminGroupDetail();
}

function renderAdminGroupDetail() {
  const c = allCourses.find((item) => String(item.id) === String(activeAdminGroupId)) || allCourses[0];
  if (!c) {
    adminGroupDetail.innerHTML = '<div class="empty-state">No hay cursos registrados.</div>';
    return;
  }

  const priceLabel = Number(c.precio) > 0 ? `S/ ${Number(c.precio).toFixed(2)}` : 'Ingreso libre';
  const recaudado = Number(c.recaudado ?? (Number(c.pagados || 0) * Number(c.precio || 0))).toFixed(2);
  const pendienteMonto = Number(c.por_cobrar ?? (Number(c.pendientes || 0) * Number(c.precio || 0))).toFixed(2);
  const groupInsc = allInscriptionsUnfiltered.filter((i) => String(i.curso_id) === String(c.id));

  const rowsHtml = groupInsc.length
    ? groupInsc.map((i) => {
        const phoneDigits = String(i.telefono || '').replace(/\D+/g, '');
        const pagadoNum = Number(i.monto_pagado || 0).toFixed(2);
        const saldoNum = Number(i.saldo_pendiente || 0).toFixed(2);
        const badge = i.estado === 'Confirmada'
          ? `<span class="badge badge-success">Pagado · S/ ${pagadoNum}</span>`
          : i.estado === 'Por verificar'
            ? `<span class="badge badge-danger">Revisar Yape · S/ 0.00</span>`
            : i.estado === 'Parcial'
              ? `<span class="badge badge-primary">Parcial · Pagó S/ ${pagadoNum} (Falta S/ ${saldoNum})</span>`
              : i.estado === 'Pendiente'
                ? `<span class="badge badge-warning">Pendiente · Falta S/ ${saldoNum}</span>`
                : '<span class="badge badge-danger">Cancelada</span>';
        const fechaInsc = formatFechaCorta(i.fecha_inscripcion || i.creado_en);
        const fechaPago = i.fecha_pago ? formatFechaCorta(i.fecha_pago) : '';
        return `
          <tr>
            <td>
              <strong>${escapeHtml(i.folio)}</strong>
              <div class="hint">Insc.: ${escapeHtml(fechaInsc)}</div>
            </td>
            <td><strong>${escapeHtml(i.nombre_completo)}</strong><div class="hint">${escapeHtml(i.parroquia || '')}</div></td>
            <td>
              ${escapeHtml(i.telefono)}
              ${phoneDigits.length >= 7 ? ` <a href="https://wa.me/51${escapeHtml(phoneDigits)}" target="_blank" rel="noopener" style="color:var(--success); font-weight:600; font-size:0.78rem; text-decoration:none;">[WhatsApp]</a>` : ''}
            </td>
            <td>
              ${badge} ${i.comprobante_pago ? `<a href="${escapeHtml(i.comprobante_pago)}" target="_blank" rel="noopener" style="margin-left:0.4rem; font-size:0.8rem; color:var(--primary); font-weight:600;">Ver Yape</a>` : ''}
              ${fechaPago ? `<div class="hint">Fecha pago: <strong>${escapeHtml(fechaPago)}</strong></div>` : ''}
            </td>
            <td class="no-print">
              <div class="actions-row" style="gap:0.35rem;">
                ${i.estado !== 'Confirmada' ? `<button type="button" class="btn btn-success btn-sm" onclick="quickChangeStatus(${i.id}, 'Confirmada')">Completar</button>` : ''}
                <button type="button" class="btn btn-secondary btn-sm" onclick="openEditInscription(${i.id})">Editar S/</button>
              </div>
            </td>
          </tr>
        `;
      }).join('')
    : '<tr><td colspan="5" class="empty-state">Aún no hay personas inscritas en este grupo.</td></tr>';

  adminGroupDetail.innerHTML = `
    <div class="detail-panel" style="margin-bottom:1rem;">
      <div style="display:flex; justify-content:space-between; align-items:flex-start; flex-wrap:wrap; gap:0.75rem;">
        <div>
          <div style="display:flex; gap:0.5rem; align-items:center; flex-wrap:wrap;">
            <strong style="font-size:1.05rem; color:var(--primary-dark);">${escapeHtml(c.nombre)}</strong>
            <span class="price-tag">${escapeHtml(priceLabel)}</span>
            <span class="badge ${c.activo ? 'badge-success' : 'badge-neutral'}">${c.activo ? 'Activo' : 'Inactivo'}</span>
          </div>
          <div class="hint" style="margin-top:0.3rem;">
            Inscritos: <strong>${c.inscritos}</strong> / ${c.cupo_maximo} ·
            <span style="color:var(--success); font-weight:600;">Recaudado: S/ ${recaudado}</span> ·
            <span style="color:var(--warning); font-weight:600;">Por cobrar: S/ ${pendienteMonto}</span>
            ${c.parciales ? ` · <span style="color:var(--primary); font-weight:600;">${c.parciales} pago parcial</span>` : ''}
          </div>
        </div>
        <div class="actions-row no-print" style="gap:0.4rem;">
          <button type="button" class="btn btn-secondary btn-sm" onclick="openEditCourse(${c.id})">Editar Curso</button>
          <button type="button" class="btn btn-danger btn-sm" onclick="removeCourse(${c.id})">Eliminar</button>
        </div>
      </div>
      ${renderAdminGroupedSessions(c.sesiones)}
    </div>

    <h3 style="font-size:0.96rem; color:var(--primary-dark); margin-bottom:0.55rem;">Inscritos en ${escapeHtml(c.grupo || c.nombre)} (${groupInsc.length})</h3>
    <div class="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Folio</th>
            <th>Participante / Parroquia</th>
            <th>Teléfono / WhatsApp</th>
            <th>Pago / Comprobante</th>
            <th class="no-print">Acción</th>
          </tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
      </table>
    </div>
  `;
}

function renderCoursesTable() {
  if (!allCourses.length) {
    adminGroupTabs.innerHTML = '';
    adminGroupDetail.innerHTML = '<div class="empty-state">No hay cursos registrados.</div>';
    return;
  }

  if (!activeAdminGroupId || !allCourses.some((c) => String(c.id) === String(activeAdminGroupId))) {
    activeAdminGroupId = String(allCourses[0].id);
  }

  adminGroupTabs.innerHTML = '';
  for (const c of allCourses) {
    const priceLabel = Number(c.precio) > 0 ? `S/ ${Number(c.precio).toFixed(2)}` : 'Libre';
    const tab = document.createElement('button');
    tab.type = 'button';
    tab.className = `group-tab ${String(c.id) === String(activeAdminGroupId) ? 'active' : ''}`;
    tab.dataset.courseId = c.id;
    tab.innerHTML = `
      <span class="group-tab-title">${escapeHtml(c.grupo || c.nombre.split(':')[0])}</span>
      <span class="group-tab-meta">
        <span>${escapeHtml(priceLabel)}</span>
        <span>${c.inscritos} insc. (${c.pagados || 0} pag.)</span>
      </span>
    `;
    tab.addEventListener('click', () => selectAdminGroup(c.id));
    adminGroupTabs.appendChild(tab);
  }

  renderAdminGroupDetail();
}

async function loadInscriptions() {
  const params = new URLSearchParams();
  if (filterSearch.value.trim()) params.set('search', filterSearch.value.trim());
  if (filterCourse.value) params.set('curso_id', filterCourse.value);
  if (filterStatus.value) params.set('estado', filterStatus.value);

  const { inscriptions } = await apiFetch(`/api/admin/inscriptions?${params.toString()}`);
  allInscriptions = inscriptions || [];
  renderInscriptionsTable();
  await loadPaymentsView();
}

async function loadPaymentsView() {
  const { inscriptions } = await apiFetch('/api/admin/inscriptions');
  allInscriptionsUnfiltered = inscriptions || [];
  renderAdminGroupDetail();
  const paid = allInscriptionsUnfiltered.filter((i) => i.estado === 'Confirmada');
  const pending = allInscriptionsUnfiltered.filter((i) => i.estado === 'Por verificar' || i.estado === 'Pendiente' || i.estado === 'Parcial');

  document.getElementById('paidCount').textContent = paid.length;
  document.getElementById('pendingCount').textContent = pending.length;

  const paidTbody = document.getElementById('paidTbody');
  const pendingTbody = document.getElementById('pendingTbody');

  paidTbody.innerHTML = paid.length
    ? paid.map((i) => {
        const monto = Number(i.monto_pagado || 0) > 0 ? `S/ ${Number(i.monto_pagado).toFixed(2)}` : 'Libre';
        const fPago = i.fecha_pago ? formatFechaCorta(i.fecha_pago) : formatFechaCorta(i.fecha_inscripcion || i.creado_en);
        const fInsc = formatFechaCorta(i.fecha_inscripcion || i.creado_en);
        return `
          <tr>
            <td>
              <strong>${escapeHtml(i.nombre_completo)}</strong>
              <div class="hint">${escapeHtml(i.parroquia || '')} · ${escapeHtml(i.telefono)}</div>
              <div class="hint">Inscrito: ${escapeHtml(fInsc)}</div>
            </td>
            <td>
              <div>${escapeHtml(i.curso_grupo || i.curso_nombre)}</div>
              <span class="badge badge-success">${escapeHtml(monto)}</span>
              <div class="hint">Pagó: <strong>${escapeHtml(fPago)}</strong></div>
            </td>
            <td>
              <div class="actions-row" style="gap:0.35rem;">
                ${i.comprobante_pago
                  ? `<a href="${escapeHtml(i.comprobante_pago)}" target="_blank" rel="noopener" class="btn btn-secondary btn-sm">Ver Yape</a>`
                  : '<span class="hint">Confirmado</span>'}
                <button type="button" class="btn btn-secondary btn-sm no-print" onclick="openEditInscription(${i.id})">Editar S/</button>
                <button type="button" class="btn btn-danger btn-sm no-print" onclick="rejectReceipt(${i.id})">Rechazar</button>
              </div>
            </td>
          </tr>
        `;
      }).join('')
    : '<tr><td colspan="3" class="empty-state">Aún no hay pagos completos.</td></tr>';

  pendingTbody.innerHTML = pending.length
    ? pending.map((i) => {
        const pagado = Number(i.monto_pagado || 0).toFixed(2);
        const saldo = Number(i.saldo_pendiente || 0).toFixed(2);
        const phoneDigits = String(i.telefono || '').replace(/\D+/g, '');
        const fInsc = formatFechaCorta(i.fecha_inscripcion || i.creado_en);
        const fPago = i.fecha_pago ? formatFechaCorta(i.fecha_pago) : '';
        const badgeHtml = i.estado === 'Por verificar'
          ? `<span class="badge badge-danger">Revisar foto Yape · Falta S/ ${saldo}</span>`
          : i.estado === 'Parcial'
            ? `<span class="badge badge-primary">Pagó S/ ${pagado} · Falta S/ ${saldo}</span>`
            : `<span class="badge badge-warning">Falta S/ ${saldo}</span>`;
        return `
          <tr>
            <td>
              <strong>${escapeHtml(i.nombre_completo)}</strong>
              <div class="hint">${escapeHtml(i.parroquia || '')} · ${escapeHtml(i.telefono)}</div>
              <div class="hint">Inscrito: <strong>${escapeHtml(fInsc)}</strong>${fPago ? ` · Adelanto: <strong>${escapeHtml(fPago)}</strong>` : ''}</div>
              ${i.comprobante_pago ? `<div class="hint"><a href="${escapeHtml(i.comprobante_pago)}" target="_blank" rel="noopener" style="color:var(--primary); font-weight:600;">Ver comprobante Yape</a></div>` : ''}
            </td>
            <td>
              <div>${escapeHtml(i.curso_grupo || i.curso_nombre)}</div>
              ${badgeHtml}
            </td>
            <td class="no-print">
              <div class="actions-row" style="gap:0.35rem;">
                <button type="button" class="btn btn-success btn-sm" onclick="quickChangeStatus(${i.id}, 'Confirmada')">Completar</button>
                <button type="button" class="btn btn-secondary btn-sm" onclick="openEditInscription(${i.id})">Editar S/</button>
                ${phoneDigits.length >= 7 ? `<a href="https://wa.me/51${escapeHtml(phoneDigits)}" target="_blank" rel="noopener" class="btn btn-secondary btn-sm">WhatsApp</a>` : ''}
              </div>
            </td>
          </tr>
        `;
      }).join('')
    : '<tr><td colspan="3" class="empty-state">No hay pagos pendientes.</td></tr>';
}

function renderInscriptionsTable() {
  if (!allInscriptions.length) {
    inscriptionsTbody.innerHTML = '<tr><td colspan="8" class="empty-state">No se encontraron inscripciones con los filtros actuales.</td></tr>';
    return;
  }

  inscriptionsTbody.innerHTML = allInscriptions
    .map((ins) => {
      const pagado = Number(ins.monto_pagado || 0).toFixed(2);
      const saldo = Number(ins.saldo_pendiente || 0).toFixed(2);
      const statusBadge = ins.estado === 'Confirmada'
        ? `<span class="badge badge-success">Pagado · S/ ${pagado}</span>`
        : ins.estado === 'Por verificar'
          ? `<span class="badge badge-danger">Revisar Yape · S/ 0.00</span>`
          : ins.estado === 'Parcial'
            ? `<span class="badge badge-primary">Parcial · Pagó S/ ${pagado} / Falta S/ ${saldo}</span>`
            : ins.estado === 'Pendiente'
              ? `<span class="badge badge-warning">Pendiente · Falta S/ ${saldo}</span>`
              : '<span class="badge badge-danger">Cancelada</span>';
      const fInsc = formatFechaCorta(ins.fecha_inscripcion || ins.creado_en);
      const fPago = ins.fecha_pago ? formatFechaCorta(ins.fecha_pago) : '';
      return `
      <tr>
        <td>
          <strong>${escapeHtml(ins.folio)}</strong>
          <div class="hint">Insc.: ${escapeHtml(fInsc)}</div>
          ${fPago ? `<div class="hint" style="color:var(--success); font-weight:600;">Pago: ${escapeHtml(fPago)}</div>` : ''}
        </td>
        <td>
          <strong>${escapeHtml(ins.nombre_completo)}</strong>
          ${ins.perfil ? `<div class="hint">${escapeHtml(ins.perfil)}</div>` : ''}
          ${ins.observaciones ? `<div class="hint">${escapeHtml(ins.observaciones)}</div>` : ''}
        </td>
        <td>
          <div>
            ${escapeHtml(ins.telefono)}
            ${ins.telefono && /\d{7,}/.test(ins.telefono) ? ` <a href="https://wa.me/51${escapeHtml(String(ins.telefono).replace(/\D+/g, ''))}" target="_blank" rel="noopener" style="font-size:0.78rem; color:var(--success); text-decoration:none; font-weight:600;">[WhatsApp]</a>` : ''}
          </div>
          ${ins.correo ? `<div class="hint">${escapeHtml(ins.correo)}</div>` : ''}
          ${ins.comprobante_pago ? `<div class="hint"><a href="${escapeHtml(ins.comprobante_pago)}" target="_blank" rel="noopener" style="color:var(--primary); font-weight:600;">Ver comprobante Yape</a></div>` : ''}
        </td>
        <td>${ins.edad ? `${ins.edad} años` : '—'}</td>
        <td>${escapeHtml(ins.parroquia || '—')}</td>
        <td>
          <strong>${escapeHtml(ins.curso_grupo || ins.curso_nombre)}</strong>
          <div class="hint">${escapeHtml(ins.curso_nombre)}</div>
        </td>
        <td>
          <div style="margin-bottom:0.3rem;">${statusBadge}</div>
          <select class="status-select" onchange="quickChangeStatus(${ins.id}, this.value)">
            <option value="Pendiente" ${ins.estado === 'Pendiente' ? 'selected' : ''}>Pendiente de pago</option>
            <option value="Por verificar" ${ins.estado === 'Por verificar' ? 'selected' : ''}>Por verificar (Yape)</option>
            <option value="Parcial" ${ins.estado === 'Parcial' ? 'selected' : ''}>Pago parcial</option>
            <option value="Confirmada" ${ins.estado === 'Confirmada' ? 'selected' : ''}>Pagado verificado</option>
            <option value="Cancelada" ${ins.estado === 'Cancelada' ? 'selected' : ''}>Cancelada</option>
          </select>
        </td>
        <td class="no-print">
          <div class="actions-row" style="gap:0.4rem;">
            <button type="button" class="btn btn-secondary btn-sm" onclick="openEditInscription(${ins.id})">Editar</button>
            <button type="button" class="btn btn-danger btn-sm" onclick="removeInscription(${ins.id})">Eliminar</button>
          </div>
        </td>
      </tr>
    `;
    })
    .join('');
}

// Filters listeners
let searchTimer = null;
filterSearch.addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(loadInscriptions, 250);
});
filterCourse.addEventListener('change', loadInscriptions);
filterStatus.addEventListener('change', loadInscriptions);

// Quick status update
window.quickChangeStatus = async (id, estado) => {
  try {
    await apiFetch(`/api/admin/inscriptions/${id}`, {
      method: 'PUT',
      body: JSON.stringify({ estado })
    });
    await refreshAll();
  } catch (err) {
    alert(err.message);
    loadInscriptions();
  }
};

window.rejectReceipt = async (id) => {
  const ins = allInscriptionsUnfiltered.find((item) => item.id === id) || allInscriptions.find((item) => item.id === id);
  if (!confirm(`¿Rechazar el comprobante de "${ins ? ins.nombre_completo : id}" y marcarlo como Pendiente de pago (S/ 0.00)?`)) return;
  try {
    await apiFetch(`/api/admin/inscriptions/${id}`, {
      method: 'PUT',
      body: JSON.stringify({
        estado: 'Pendiente',
        monto_pagado: 0,
        observaciones: 'Comprobante rechazado: la foto adjunta no corresponde a un pago válido'
      })
    });
    await refreshAll();
  } catch (err) {
    alert(err.message);
  }
};

// Edit inscription
window.openEditInscription = (id) => {
  const ins = allInscriptions.find((item) => item.id === id) || allInscriptionsUnfiltered.find((item) => item.id === id);
  if (!ins) return;
  hideBoxAlert(document.getElementById('editInscAlert'));
  document.getElementById('editInscId').value = ins.id;
  document.getElementById('editInscCourse').value = ins.curso_id;
  document.getElementById('editInscName').value = ins.nombre_completo || '';
  document.getElementById('editInscPhone').value = ins.telefono || '';
  document.getElementById('editInscEmail').value = ins.correo || '';
  document.getElementById('editInscBirth').value = ins.fecha_nacimiento || '';
  document.getElementById('editInscAge').value = ins.edad ?? '';
  document.getElementById('editInscParish').value = ins.parroquia || '';
  document.getElementById('editInscStatus').value = ins.estado || 'Pendiente';
  document.getElementById('editInscMonto').value = ins.monto_pagado ?? 0;
  document.getElementById('editInscYape').value = ins.comprobante_pago || '';
  document.getElementById('editInscFechaPago').value = ins.fecha_pago || '';
  document.getElementById('editInscFechaInsc').value = ins.fecha_inscripcion || ins.creado_en || '';
  document.getElementById('editInscNotes').value = ins.observaciones || '';
  openModal('editInscModal');
};

document.getElementById('editInscForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const id = document.getElementById('editInscId').value;
  const alertBox = document.getElementById('editInscAlert');
  hideBoxAlert(alertBox);

  try {
    await apiFetch(`/api/admin/inscriptions/${id}`, {
      method: 'PUT',
      body: JSON.stringify({
        curso_id: Number(document.getElementById('editInscCourse').value),
        nombre_completo: document.getElementById('editInscName').value.trim(),
        telefono: document.getElementById('editInscPhone').value.trim(),
        correo: document.getElementById('editInscEmail').value.trim(),
        fecha_nacimiento: document.getElementById('editInscBirth').value,
        edad: document.getElementById('editInscAge').value.trim(),
        parroquia: document.getElementById('editInscParish').value.trim(),
        estado: document.getElementById('editInscStatus').value,
        monto_pagado: document.getElementById('editInscMonto').value.trim(),
        comprobante_pago: document.getElementById('editInscYape').value.trim(),
        fecha_pago: document.getElementById('editInscFechaPago').value.trim(),
        fecha_inscripcion: document.getElementById('editInscFechaInsc').value.trim(),
        observaciones: document.getElementById('editInscNotes').value.trim()
      })
    });
    closeModal('editInscModal');
    await refreshAll();
  } catch (err) {
    showBoxAlert(alertBox, err.message, 'error');
  }
});

window.removeInscription = async (id) => {
  const ins = allInscriptions.find((item) => item.id === id);
  if (!confirm(`¿Eliminar la inscripción de "${ins ? ins.nombre_completo : id}"? Esta acción no se puede deshacer.`)) return;
  try {
    await apiFetch(`/api/admin/inscriptions/${id}`, { method: 'DELETE' });
    await refreshAll();
  } catch (err) {
    alert(err.message);
  }
};

// Courses modal
document.getElementById('addCourseBtn').addEventListener('click', () => {
  hideBoxAlert(document.getElementById('courseModalAlert'));
  document.getElementById('courseModalTitle').textContent = 'Nuevo Curso';
  document.getElementById('courseForm').reset();
  document.getElementById('courseId').value = '';
  document.getElementById('courseCapacity').value = 40;
  document.getElementById('courseActive').value = '1';
  openModal('courseModal');
});

window.openEditCourse = (id) => {
  const c = allCourses.find((item) => item.id === id);
  if (!c) return;
  hideBoxAlert(document.getElementById('courseModalAlert'));
  document.getElementById('courseModalTitle').textContent = 'Editar Curso';
  document.getElementById('courseId').value = c.id;
  document.getElementById('courseName').value = c.nombre || '';
  document.getElementById('courseDesc').value = c.descripcion || '';
  document.getElementById('courseSchedule').value = c.horario || '';
  document.getElementById('courseModality').value = c.modalidad || 'Presencial';
  document.getElementById('courseStart').value = c.fecha_inicio || '';
  document.getElementById('courseLocation').value = c.sede || '';
  document.getElementById('courseCapacity').value = c.cupo_maximo || 100;
  document.getElementById('coursePrice').value = c.precio ?? 0;
  document.getElementById('courseActive').value = c.activo ? '1' : '0';
  openModal('courseModal');
};

document.getElementById('courseForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const id = document.getElementById('courseId').value;
  const alertBox = document.getElementById('courseModalAlert');
  hideBoxAlert(alertBox);

  const payload = {
    nombre: document.getElementById('courseName').value.trim(),
    descripcion: document.getElementById('courseDesc').value.trim(),
    horario: document.getElementById('courseSchedule').value.trim(),
    modalidad: document.getElementById('courseModality').value,
    fecha_inicio: document.getElementById('courseStart').value.trim(),
    sede: document.getElementById('courseLocation').value.trim(),
    cupo_maximo: Number(document.getElementById('courseCapacity').value),
    precio: Number(document.getElementById('coursePrice').value || 0),
    activo: document.getElementById('courseActive').value === '1' ? 1 : 0
  };

  try {
    if (id) {
      await apiFetch(`/api/admin/courses/${id}`, { method: 'PUT', body: JSON.stringify(payload) });
    } else {
      await apiFetch('/api/admin/courses', { method: 'POST', body: JSON.stringify(payload) });
    }
    closeModal('courseModal');
    await refreshAll();
  } catch (err) {
    showBoxAlert(alertBox, err.message, 'error');
  }
});

window.removeCourse = async (id) => {
  const c = allCourses.find((item) => item.id === id);
  if (!confirm(`¿Eliminar el curso "${c ? c.nombre : id}"?`)) return;
  try {
    await apiFetch(`/api/admin/courses/${id}`, { method: 'DELETE' });
    await refreshAll();
  } catch (err) {
    alert(err.message);
  }
};

// Export CSV & Backup DB
document.getElementById('exportCsvBtn').addEventListener('click', () => {
  const params = new URLSearchParams();
  params.set('token', adminToken);
  if (filterSearch.value.trim()) params.set('search', filterSearch.value.trim());
  if (filterCourse.value) params.set('curso_id', filterCourse.value);
  if (filterStatus.value) params.set('estado', filterStatus.value);
  window.location.href = `/api/admin/export/csv?${params.toString()}`;
});

document.getElementById('backupDbBtn').addEventListener('click', () => {
  window.location.href = `/api/admin/backup?token=${encodeURIComponent(adminToken)}`;
});

// Manual registration modal inside admin
document.getElementById('addManualInscBtn').addEventListener('click', () => {
  hideBoxAlert(document.getElementById('manualInscAlert'));
  document.getElementById('manualInscForm').reset();
  openModal('manualInscModal');
});

document.getElementById('manualInscForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const alertBox = document.getElementById('manualInscAlert');
  hideBoxAlert(alertBox);

  try {
    await apiFetch('/api/admin/inscriptions', {
      method: 'POST',
      body: JSON.stringify({
        curso_id: Number(document.getElementById('manualInscCourse').value),
        nombre_completo: document.getElementById('manualInscName').value.trim(),
        telefono: document.getElementById('manualInscPhone').value.trim(),
        correo: document.getElementById('manualInscEmail').value.trim(),
        fecha_nacimiento: document.getElementById('manualInscBirth').value,
        edad: document.getElementById('manualInscAge').value.trim(),
        parroquia: document.getElementById('manualInscParish').value.trim(),
        observaciones: document.getElementById('manualInscNotes').value.trim()
      })
    });
    closeModal('manualInscModal');
    await refreshAll();
  } catch (err) {
    showBoxAlert(alertBox, err.message, 'error');
  }
});

// Google Sheets direct sync + 24h auto-sync toggle
const syncGsheetsBtn = document.getElementById('syncGsheetsBtn');
const gsheetsAlert = document.getElementById('gsheetsAlert');
const gsheetsAutoSync24hEl = document.getElementById('gsheetsAutoSync24h');

gsheetsAutoSync24hEl.addEventListener('change', async () => {
  try {
    const res = await apiFetch('/api/admin/sync/config', {
      method: 'POST',
      body: JSON.stringify({
        url: document.getElementById('gsheetsUrlInput').value.trim(),
        defaultCourseId: document.getElementById('gsheetsDefaultCourse').value,
        autoSync24h: gsheetsAutoSync24hEl.checked
      })
    });
    document.getElementById('gsheetsNextSync').textContent = gsheetsAutoSync24hEl.checked && res.nextSync
      ? `Próxima actualización automática (cada 30 min): ${res.nextSync}`
      : 'Actualización automática cada 30 min desactivada.';
  } catch (err) {
    showBoxAlert(gsheetsAlert, err.message, 'error');
  }
});

syncGsheetsBtn.addEventListener('click', async () => {
  hideBoxAlert(gsheetsAlert);
  const url = document.getElementById('gsheetsUrlInput').value.trim();
  const defaultCourseId = document.getElementById('gsheetsDefaultCourse').value;
  if (!url) {
    return showBoxAlert(gsheetsAlert, 'Pega primero el enlace de Google Sheets.', 'error');
  }

  syncGsheetsBtn.disabled = true;
  syncGsheetsBtn.textContent = 'Sincronizando...';

  try {
    const data = await apiFetch('/api/admin/sync/gsheets', {
      method: 'POST',
      body: JSON.stringify({
        url,
        defaultCourseId,
        autoCreateCourses: true,
        autoSync24h: gsheetsAutoSync24hEl.checked
      })
    });

    const s = data.summary;
    const parts = [`Sincronización lista: ${s.imported} nuevo(s) inscrito(s) agregado(s).`];
    if (s.skippedDuplicates > 0) parts.push(`${s.skippedDuplicates} ya registrado(s) omitido(s).`);
    if (s.createdCourses && s.createdCourses.length > 0) parts.push(`Cursos creados: ${s.createdCourses.join(', ')}.`);
    if (s.errors && s.errors.length > 0) parts.push(`Avisos (${s.errors.length}): ${s.errors.slice(0, 3).join(' | ')}`);

    showBoxAlert(gsheetsAlert, parts.join(' '), s.errors && s.errors.length && s.imported === 0 ? 'error' : 'success');
    document.getElementById('gsheetsLastSync').textContent = `Última sincronización: ${data.lastSync}`;
    if (data.nextSync) {
      document.getElementById('gsheetsNextSync').textContent = `Próxima actualización automática (cada 30 min): ${data.nextSync}`;
    }
    await refreshAll();
  } catch (err) {
    showBoxAlert(gsheetsAlert, err.message, 'error');
  } finally {
    syncGsheetsBtn.disabled = false;
    syncGsheetsBtn.textContent = 'Guardar y Sincronizar ahora';
  }
});

// Excel / Google Forms importer
let importFileBase64 = '';
let importFileName = '';

const excelFileInput = document.getElementById('excelFileInput');
const importConfigSection = document.getElementById('importConfigSection');
const importAlert = document.getElementById('importAlert');
const importSheetSelect = document.getElementById('importSheetSelect');
const executeImportBtn = document.getElementById('executeImportBtn');

const MAP_FIELDS = [
  ['mapNombre', 'nombre_completo'],
  ['mapApellidos', 'apellidos'],
  ['mapTelefono', 'telefono'],
  ['mapCorreo', 'correo'],
  ['mapFechaNac', 'fecha_nacimiento'],
  ['mapEdad', 'edad'],
  ['mapParroquia', 'parroquia'],
  ['mapCurso', 'curso'],
  ['mapObservaciones', 'observaciones']
];

function fillMappingSelects(headers, suggested) {
  for (const [elId, fieldKey] of MAP_FIELDS) {
    const sel = document.getElementById(elId);
    sel.innerHTML = '<option value="">-- No usar --</option>';
    for (const h of headers) {
      const opt = document.createElement('option');
      opt.value = h;
      opt.textContent = h;
      sel.appendChild(opt);
    }
    if (suggested && suggested[fieldKey]) {
      sel.value = suggested[fieldKey];
    }
  }
}

function renderImportPreview(headers, previewRows) {
  const thead = document.getElementById('importPreviewHead');
  const tbody = document.getElementById('importPreviewBody');

  if (!headers.length) {
    thead.innerHTML = '';
    tbody.innerHTML = '<tr><td class="empty-state">No se detectaron columnas en esta hoja.</td></tr>';
    return;
  }

  thead.innerHTML = `<tr>${headers.map((h) => `<th>${escapeHtml(h)}</th>`).join('')}</tr>`;
  if (!previewRows.length) {
    tbody.innerHTML = `<tr><td colspan="${headers.length}" class="empty-state">La hoja no tiene filas de datos.</td></tr>`;
    return;
  }
  tbody.innerHTML = previewRows
    .map((row) => `<tr>${headers.map((h) => `<td>${escapeHtml(row[h] ?? '')}</td>`).join('')}</tr>`)
    .join('');
}

async function requestImportPreview(sheetName = '') {
  hideBoxAlert(importAlert);
  try {
    const data = await apiFetch('/api/admin/import/preview', {
      method: 'POST',
      body: JSON.stringify({
        filename: importFileName,
        contentBase64: importFileBase64,
        sheetName
      })
    });

    document.getElementById('importFileInfo').textContent = `Archivo: ${importFileName}`;
    document.getElementById('importRowsInfo').textContent = `${data.totalRows} fila(s) encontradas · ${data.headers.length} columna(s)`;

    importSheetSelect.innerHTML = '';
    for (const s of data.sheetNames) {
      const opt = document.createElement('option');
      opt.value = s;
      opt.textContent = s;
      importSheetSelect.appendChild(opt);
    }
    importSheetSelect.value = data.sheetName;

    fillMappingSelects(data.headers, data.suggestedMapping);
    renderImportPreview(data.headers, data.previewRows);
    importConfigSection.classList.remove('hidden');
  } catch (err) {
    showBoxAlert(importAlert, err.message, 'error');
    importConfigSection.classList.add('hidden');
  }
}

excelFileInput.addEventListener('change', () => {
  const file = excelFileInput.files && excelFileInput.files[0];
  if (!file) return;
  importFileName = file.name;
  const reader = new FileReader();
  reader.onload = () => {
    const result = String(reader.result || '');
    const commaIdx = result.indexOf(',');
    importFileBase64 = commaIdx >= 0 ? result.slice(commaIdx + 1) : result;
    requestImportPreview('');
  };
  reader.onerror = () => {
    showBoxAlert(importAlert, 'No se pudo leer el archivo seleccionado.', 'error');
  };
  reader.readAsDataURL(file);
});

importSheetSelect.addEventListener('change', () => {
  if (importFileBase64) requestImportPreview(importSheetSelect.value);
});

document.getElementById('resetImportBtn').addEventListener('click', () => {
  importFileBase64 = '';
  importFileName = '';
  excelFileInput.value = '';
  importConfigSection.classList.add('hidden');
  hideBoxAlert(importAlert);
});

executeImportBtn.addEventListener('click', async () => {
  hideBoxAlert(importAlert);
  const mapping = {};
  for (const [elId, fieldKey] of MAP_FIELDS) {
    mapping[fieldKey] = document.getElementById(elId).value;
  }

  if (!mapping.nombre_completo) {
    return showBoxAlert(importAlert, 'Selecciona la columna correspondiente al Nombre completo.', 'error');
  }

  const defaultCourseId = document.getElementById('importDefaultCourse').value;
  if (!mapping.curso && !defaultCourseId) {
    return showBoxAlert(importAlert, 'Selecciona una columna de Curso o elige un Curso por defecto.', 'error');
  }

  executeImportBtn.disabled = true;
  executeImportBtn.textContent = 'Importando...';

  try {
    const { summary } = await apiFetch('/api/admin/import/execute', {
      method: 'POST',
      body: JSON.stringify({
        contentBase64: importFileBase64,
        sheetName: importSheetSelect.value,
        mapping,
        defaultCourseId,
        autoCreateCourses: document.getElementById('importAutoCreateCourse').checked,
        skipDuplicates: document.getElementById('importSkipDuplicates').checked
      })
    });

    const parts = [
      `Importación completada: ${summary.imported} inscrito(s) agregado(s).`
    ];
    if (summary.skippedDuplicates > 0) {
      parts.push(`${summary.skippedDuplicates} duplicado(s) omitido(s).`);
    }
    if (summary.createdCourses && summary.createdCourses.length > 0) {
      parts.push(`Cursos creados: ${summary.createdCourses.join(', ')}.`);
    }
    if (summary.errors && summary.errors.length > 0) {
      parts.push(`Avisos (${summary.errors.length}): ${summary.errors.slice(0, 4).join(' | ')}`);
    }

    showBoxAlert(importAlert, parts.join(' '), summary.imported > 0 ? 'success' : 'error');
    await refreshAll();
  } catch (err) {
    showBoxAlert(importAlert, err.message, 'error');
  } finally {
    executeImportBtn.disabled = false;
    executeImportBtn.textContent = 'Importar Inscripciones';
  }
});

// --- Cuadro de Gastos y Caja ---
async function loadExpenses() {
  try {
    const { expenses } = await apiFetch('/api/admin/expenses');
    allExpenses = expenses || [];
    document.getElementById('kpiGastosCount').textContent = `${allExpenses.length} gasto(s) registrado(s)`;
    renderExpensesTable();
  } catch (err) {
    console.error(err);
  }
}

function renderExpensesTable() {
  const tbody = document.getElementById('expensesTbody');
  if (!allExpenses.length) {
    tbody.innerHTML = '<tr><td colspan="5" class="empty-state">Aún no hay gastos registrados.</td></tr>';
    return;
  }

  tbody.innerHTML = allExpenses
    .map((e) => {
      const hasPhoto = Boolean(e.comprobante_url);
      const photoHtml = hasPhoto
        ? (e.comprobante_url.startsWith('data:image/')
            ? `<button type="button" class="btn btn-secondary btn-sm" onclick="openExpensePhoto(${e.id})">Ver Boleta / Yape</button>`
            : `<a href="${escapeHtml(e.comprobante_url)}" target="_blank" rel="noopener" class="btn btn-secondary btn-sm">Ver Comprobante</a>`)
        : '<span class="hint">Sin foto</span>';

      return `
        <tr>
          <td><strong>${escapeHtml(formatFechaCorta(e.fecha || e.creado_en))}</strong></td>
          <td>
            <strong>${escapeHtml(e.concepto)}</strong>
            ${e.observaciones ? `<div class="hint">${escapeHtml(e.observaciones)}</div>` : ''}
          </td>
          <td><span class="badge badge-danger" style="font-size:0.86rem;">− S/ ${Number(e.monto || 0).toFixed(2)}</span></td>
          <td>${photoHtml}</td>
          <td class="no-print">
            <button type="button" class="btn btn-danger btn-sm" onclick="removeExpense(${e.id})">Eliminar</button>
          </td>
        </tr>
      `;
    })
    .join('');
}

window.openExpensePhoto = (id) => {
  const e = allExpenses.find((x) => x.id === id);
  if (!e || !e.comprobante_url) return;
  document.getElementById('imageViewerTitle').textContent = `Comprobante: ${e.concepto} (S/ ${Number(e.monto || 0).toFixed(2)})`;
  document.getElementById('imageViewerImg').src = e.comprobante_url;
  openModal('imageViewerModal');
};

window.removeExpense = async (id) => {
  const e = allExpenses.find((x) => x.id === id);
  if (!confirm(`¿Eliminar el gasto "${e ? e.concepto : id}" (S/ ${e ? Number(e.monto).toFixed(2) : ''})?`)) return;
  try {
    await apiFetch(`/api/admin/expenses/${id}`, { method: 'DELETE' });
    await refreshAll();
  } catch (err) {
    alert(err.message);
  }
};

function compressImageToDataUrl(file, maxWidth = 1100, quality = 0.78) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('No se pudo leer la imagen.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('El archivo seleccionado no es una imagen válida.'));
      img.onload = () => {
        let w = img.width;
        let h = img.height;
        if (w > maxWidth) {
          h = Math.round((h * maxWidth) / w);
          w = maxWidth;
        }
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, w, h);
        resolve(canvas.toDataURL('image/jpeg', quality));
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

const expFotoFile = document.getElementById('expFotoFile');
const expFotoStatus = document.getElementById('expFotoStatus');
const expFechaInput = document.getElementById('expFecha');
if (expFechaInput) {
  expFechaInput.value = new Date().toLocaleDateString('en-CA');
}

expFotoFile.addEventListener('change', async () => {
  const file = expFotoFile.files && expFotoFile.files[0];
  pendingExpenseImageDataUrl = '';
  if (!file) {
    expFotoStatus.textContent = 'Puedes subir captura de Yape o foto de boleta desde tu PC o celular.';
    return;
  }
  expFotoStatus.textContent = 'Optimizando imagen...';
  try {
    pendingExpenseImageDataUrl = await compressImageToDataUrl(file);
    const kb = Math.round((pendingExpenseImageDataUrl.length * 3) / 4 / 1024);
    expFotoStatus.textContent = `Imagen lista (${kb} KB): ${file.name}`;
  } catch (err) {
    expFotoStatus.textContent = err.message;
  }
});

document.getElementById('expenseForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const alertBox = document.getElementById('expenseAlert');
  const submitBtn = document.getElementById('expSubmitBtn');
  hideBoxAlert(alertBox);

  const concepto = document.getElementById('expConcepto').value.trim();
  const monto = Number(document.getElementById('expMonto').value);
  const fecha = document.getElementById('expFecha').value;
  const observaciones = document.getElementById('expNotas').value.trim();

  if (!concepto) return showBoxAlert(alertBox, 'Escribe en qué se gastó.', 'error');
  if (!Number.isFinite(monto) || monto <= 0) return showBoxAlert(alertBox, 'Ingresa un monto válido mayor a 0.', 'error');

  submitBtn.disabled = true;
  submitBtn.textContent = 'Guardando...';

  try {
    await apiFetch('/api/admin/expenses', {
      method: 'POST',
      body: JSON.stringify({
        concepto,
        monto,
        fecha,
        comprobante_url: pendingExpenseImageDataUrl,
        observaciones
      })
    });
    document.getElementById('expenseForm').reset();
    if (expFechaInput) expFechaInput.value = new Date().toLocaleDateString('en-CA');
    pendingExpenseImageDataUrl = '';
    expFotoStatus.textContent = 'Puedes subir captura de Yape o foto de boleta desde tu PC o celular.';
    showBoxAlert(alertBox, 'Gasto registrado y descontado del Saldo Real en Caja.', 'success');
    await refreshAll();
  } catch (err) {
    showBoxAlert(alertBox, err.message, 'error');
  } finally {
    submitBtn.disabled = false;
    submitBtn.textContent = 'Guardar Gasto';
  }
});

document.getElementById('exportExpensesCsvBtn').addEventListener('click', () => {
  window.location.href = `/api/admin/expenses/csv?token=${encodeURIComponent(adminToken)}`;
});

// Change PIN
document.getElementById('pinForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const alertBox = document.getElementById('pinAlert');
  hideBoxAlert(alertBox);

  try {
    await apiFetch('/api/admin/pin', {
      method: 'POST',
      body: JSON.stringify({
        current_pin: document.getElementById('currentPin').value.trim(),
        new_pin: document.getElementById('newPin').value.trim()
      })
    });
    document.getElementById('pinForm').reset();
    showBoxAlert(alertBox, 'PIN actualizado correctamente.', 'success');
  } catch (err) {
    showBoxAlert(alertBox, err.message, 'error');
  }
});

// Auto-check existing session
(async function init() {
  if (adminToken) {
    try {
      await apiFetch('/api/admin/stats');
      enterDashboard();
    } catch {
      handleLogout(false);
    }
  }
})();
