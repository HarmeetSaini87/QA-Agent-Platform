// ── DB Connections — managed inside the Project modal (DB Connections tab) ───

let _dbcConns = [];
let _dbcEditingId = null;

// Resolve current project from the Project modal's editingProjectId global
function _dbcCurrentProjectId() {
  return (typeof editingProjectId !== 'undefined' && editingProjectId) ? editingProjectId : null;
}

async function dbcLoadForProject(projectId) {
  const list = document.getElementById('dbc-list');
  if (!list) return;
  if (!projectId) {
    list.innerHTML = '<div style="font-size:13px;color:var(--neutral-400);padding:12px 0">No project selected.</div>';
    return;
  }
  list.innerHTML = '<div style="font-size:12px;color:var(--neutral-400);padding:8px 0">Loading…</div>';
  try {
    const res = await fetch(`/api/db-connections?projectId=${encodeURIComponent(projectId)}`);
    _dbcConns = res.ok ? await res.json() : [];
  } catch { _dbcConns = []; }
  dbcRender();
}

function dbcRender() {
  const list = document.getElementById('dbc-list');
  if (!list) return;
  if (!_dbcConns.length) {
    list.innerHTML = '<div style="font-size:13px;color:var(--neutral-400);padding:12px 0">No DB connections yet. Click "+ Add Connection" to create one.</div>';
    return;
  }
  list.innerHTML = _dbcConns.map(c => `
    <div class="dbc-card" data-id="${escHtml(c.id)}">
      <div class="dbc-card-header">
        <span class="dbc-name">${escHtml(c.name)}</span>
        <span class="dbc-type-badge">${escHtml(c.type)}</span>
        <div class="dbc-card-actions">
          <button class="tbl-btn" onclick="dbcPing('${escHtml(c.id)}')">⚡ Test</button>
          <button class="tbl-btn" onclick="dbcOpenModal('${escHtml(c.id)}')">✎ Edit</button>
          <button class="tbl-btn tbl-btn-danger" onclick="dbcDelete('${escHtml(c.id)}')">✕ Delete</button>
        </div>
      </div>
      <div class="dbc-card-detail">${escHtml(c.host)}:${escHtml(String(c.port))} / ${escHtml(c.database)} — user: ${escHtml(c.username)}</div>
      <div class="dbc-card-flags">
        ${c.allowWrites ? '<span class="dbc-flag dbc-flag-write">Write enabled</span>' : '<span class="dbc-flag dbc-flag-ro">Read-only</span>'}
        ${c.hasPasswordSet ? '<span class="dbc-flag">Password set</span>' : '<span class="dbc-flag dbc-flag-warn">No password</span>'}
      </div>
    </div>`).join('');
}

function dbcOpenModal(id) {
  _dbcEditingId = id || null;
  modClearAlert('dbc-modal-alert');

  if (id) {
    const c = _dbcConns.find(x => x.id === id);
    if (!c) return;
    document.getElementById('dbc-modal-title').textContent = 'Edit DB Connection';
    document.getElementById('dbc-name').value        = c.name;
    document.getElementById('dbc-type').value        = c.type;
    document.getElementById('dbc-host').value        = c.host;
    document.getElementById('dbc-port').value        = c.port;
    document.getElementById('dbc-database').value    = c.database;
    document.getElementById('dbc-username').value    = c.username;
    document.getElementById('dbc-password').value    = '';
    document.getElementById('dbc-password').placeholder = c.hasPasswordSet ? '(set — leave blank to keep)' : 'Enter password';
    document.getElementById('dbc-allow-writes').checked = c.allowWrites || false;
  } else {
    document.getElementById('dbc-modal-title').textContent = 'New DB Connection';
    document.getElementById('dbc-name').value        = '';
    document.getElementById('dbc-type').value        = 'mysql';
    document.getElementById('dbc-host').value        = '';
    document.getElementById('dbc-port').value        = '3306';
    document.getElementById('dbc-database').value    = '';
    document.getElementById('dbc-username').value    = '';
    document.getElementById('dbc-password').value    = '';
    document.getElementById('dbc-password').placeholder = 'Enter password';
    document.getElementById('dbc-allow-writes').checked = false;
  }
  document.getElementById('dbc-modal').style.display = 'flex';
}

function dbcCloseModal() {
  document.getElementById('dbc-modal').style.display = 'none';
  _dbcEditingId = null;
}

function dbcTypeChanged(sel) {
  const defaults = { mysql: 3306, postgresql: 5432, mssql: 1433, mongodb: 27017 };
  const portEl = document.getElementById('dbc-port');
  if (portEl && defaults[sel.value]) portEl.value = defaults[sel.value];
}

async function dbcSave() {
  modClearAlert('dbc-modal-alert');

  const projectId = _dbcCurrentProjectId();
  if (!projectId) {
    modAlert('dbc-modal-alert', 'error', 'No project selected — close this modal, open a project and try again.');
    return;
  }

  const name      = document.getElementById('dbc-name').value.trim();
  const type      = document.getElementById('dbc-type').value.trim();
  const host      = document.getElementById('dbc-host').value.trim();
  const portRaw   = document.getElementById('dbc-port').value.trim();
  const port      = parseInt(portRaw, 10);
  const database  = document.getElementById('dbc-database').value.trim();
  const username  = document.getElementById('dbc-username').value.trim();
  const password  = document.getElementById('dbc-password').value;
  const allowWrites = document.getElementById('dbc-allow-writes').checked;

  if (!name)     { modAlert('dbc-modal-alert', 'error', 'Name is required.'); return; }
  if (!type)     { modAlert('dbc-modal-alert', 'error', 'Engine is required.'); return; }
  if (!host)     { modAlert('dbc-modal-alert', 'error', 'Host is required.'); return; }
  if (!port || isNaN(port)) { modAlert('dbc-modal-alert', 'error', 'A valid port number is required.'); return; }
  if (!database) { modAlert('dbc-modal-alert', 'error', 'Database name is required.'); return; }
  if (!username) { modAlert('dbc-modal-alert', 'error', 'Username is required.'); return; }

  const saveBtn = document.querySelector('#dbc-modal .btn-primary');
  if (saveBtn) { saveBtn.disabled = true; saveBtn.textContent = 'Saving…'; }

  const body   = { projectId, name, type, host, port, database, username, password, allowWrites };
  const url    = _dbcEditingId ? `/api/db-connections/${_dbcEditingId}` : '/api/db-connections';
  const method = _dbcEditingId ? 'PUT' : 'POST';

  try {
    const res  = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      modAlert('dbc-modal-alert', 'error', data.error || `Server error (${res.status})`);
      return;
    }
    dbcCloseModal();
    // Reload list in background — panel stays open so user sees updated cards immediately
    dbcLoadForProject(projectId);
    _seDbConnsLoad(projectId);
  } catch (err) {
    modAlert('dbc-modal-alert', 'error', 'Network error — ' + (err?.message || 'save failed'));
  } finally {
    if (saveBtn) { saveBtn.disabled = false; saveBtn.textContent = 'Save Connection'; }
  }
}

async function dbcPing(id) {
  const card = document.querySelector(`.dbc-card[data-id="${id}"]`);
  const btn  = card?.querySelector('.tbl-btn');
  if (btn) { btn.disabled = true; btn.textContent = '⏳ Testing…'; }
  try {
    const res  = await fetch(`/api/db-connections/${encodeURIComponent(id)}/ping`, { method: 'POST' });
    const data = await res.json().catch(() => ({}));
    if (btn) {
      btn.disabled = false;
      btn.textContent = (res.ok && data.ok) ? '✅ Connected' : '❌ Failed';
      setTimeout(() => { btn.textContent = '⚡ Test'; }, 3500);
    }
    if (!res.ok || !data.ok) alert('Ping failed: ' + (data.error || 'Unknown error'));
  } catch (err) {
    if (btn) { btn.disabled = false; btn.textContent = '❌ Error'; setTimeout(() => { btn.textContent = '⚡ Test'; }, 3500); }
    alert('Network error: ' + (err?.message || err));
  }
}

async function dbcDelete(id) {
  const c = _dbcConns.find(x => x.id === id);
  if (!confirm(`Delete DB connection "${c?.name || id}"?\nThis cannot be undone.`)) return;
  const projectId = _dbcCurrentProjectId();
  try {
    const res = await fetch(`/api/db-connections/${encodeURIComponent(id)}`, { method: 'DELETE' });
    if (!res.ok) { alert('Delete failed'); return; }
    await dbcLoadForProject(projectId);
    if (projectId) await _seDbConnsLoad(projectId);
  } catch (err) { alert('Network error: ' + (err?.message || err)); }
}
