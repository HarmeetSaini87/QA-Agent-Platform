// src/ui/public/js/34-d365.js
// D365 CRM Adapter — Demo Module

window.d365Load = async function () {
  const section = document.getElementById('section-d365');
  if (!section) return;
  section.innerHTML = `
    <div class="page-header">
      <h2>Microsoft Dynamics 365 CRM</h2>
      <p class="text-muted">Configure Azure AD auth and run DataVerse queries against your D365 org.</p>
    </div>

    <!-- Config Panel -->
    <div class="card mb-4">
      <div class="card-header"><strong>Connection Config</strong></div>
      <div class="card-body">
        <div class="row g-3">
          <div class="col-md-6">
            <label class="form-label">Tenant ID</label>
            <input id="d365-tenant-id" class="form-control" placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx" />
          </div>
          <div class="col-md-6">
            <label class="form-label">Client ID (App Registration)</label>
            <input id="d365-client-id" class="form-control" placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx" />
          </div>
          <div class="col-md-6">
            <label class="form-label">Client Secret</label>
            <input id="d365-client-secret" class="form-control" type="password" placeholder="Your app secret" />
          </div>
          <div class="col-md-4">
            <label class="form-label">Resource URL</label>
            <input id="d365-resource-url" class="form-control" placeholder="https://yourorg.crm.dynamics.com" />
          </div>
          <div class="col-md-2">
            <label class="form-label">API Version</label>
            <input id="d365-api-version" class="form-control" value="9.2" />
          </div>
        </div>
        <div class="mt-3 d-flex gap-2">
          <button class="btn btn-primary" onclick="d365SaveConfig()">Save Config</button>
          <button class="btn btn-outline-secondary" onclick="d365TestAuth()">Test Auth</button>
          <span id="d365-auth-status" class="align-self-center ms-2"></span>
        </div>
      </div>
    </div>

    <!-- DataVerse Query Panel -->
    <div class="card mb-4">
      <div class="card-header"><strong>DataVerse Query</strong></div>
      <div class="card-body">
        <div class="row g-3">
          <div class="col-md-3">
            <label class="form-label">Entity (plural name)</label>
            <input id="d365-entity" class="form-control" placeholder="accounts" />
          </div>
          <div class="col-md-4">
            <label class="form-label">$filter (OData)</label>
            <input id="d365-filter" class="form-control" placeholder="statecode eq 0" />
          </div>
          <div class="col-md-3">
            <label class="form-label">$select (comma-sep fields)</label>
            <input id="d365-select" class="form-control" placeholder="name,accountid" />
          </div>
          <div class="col-md-2">
            <label class="form-label">Top N</label>
            <input id="d365-top" class="form-control" type="number" value="10" min="1" max="100" />
          </div>
        </div>
        <div class="mt-3 d-flex gap-2">
          <button class="btn btn-success" onclick="d365RunQuery()">Run Query</button>
          <span id="d365-query-status" class="align-self-center ms-2 text-muted"></span>
        </div>
        <div id="d365-results" class="mt-3"></div>
      </div>
    </div>

    <!-- Update Record Panel -->
    <div class="card mb-4">
      <div class="card-header"><strong>Update Record</strong></div>
      <div class="card-body">
        <div class="row g-3">
          <div class="col-md-3">
            <label class="form-label">Entity (plural name)</label>
            <input id="d365-upd-entity" class="form-control" placeholder="leads" />
          </div>
          <div class="col-md-5">
            <label class="form-label">Record GUID</label>
            <input id="d365-upd-guid" class="form-control" placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx" />
          </div>
          <div class="col-md-4">
            <label class="form-label">Fields JSON</label>
            <input id="d365-upd-body" class="form-control" placeholder='{"statuscode": 2}' />
          </div>
        </div>
        <div class="mt-3 d-flex gap-2">
          <button class="btn btn-warning" onclick="d365UpdateRecord()">Update Record</button>
          <span id="d365-upd-status" class="align-self-center ms-2"></span>
        </div>
      </div>
    </div>

    <!-- Locator Hints Panel -->
    <div class="card">
      <div class="card-header"><strong>D365 Locator Hints</strong> <small class="text-muted">(for self-healing)</small></div>
      <div class="card-body">
        <p class="text-muted small">These stable selectors are used by the self-healing engine when recording D365 interactions. Import them into your Locator Repository before running tests.</p>
        <button class="btn btn-outline-primary btn-sm" onclick="d365LoadHints()">Load Hints</button>
        <div id="d365-hints" class="mt-3"></div>
      </div>
    </div>
  `;

  await d365LoadCurrentConfig();
};

// Central 401 guard — reloads page if session expired mid-demo
function d365Check401(res) {
  if (res.status === 401) { window.location.reload(); return true; }
  return false;
}

window.d365LoadCurrentConfig = async function () {
  try {
    const res = await fetch('/api/d365/config');
    if (d365Check401(res) || !res.ok) return;
    const cfg = await res.json();
    if (!cfg.configured) return;
    document.getElementById('d365-tenant-id').value = cfg.tenantId || '';
    document.getElementById('d365-client-id').value = cfg.clientId || '';
    document.getElementById('d365-resource-url').value = cfg.resourceUrl || '';
    document.getElementById('d365-api-version').value = cfg.apiVersion || '9.2';
  } catch (_) { /* silent */ }
};

window.d365SaveConfig = async function () {
  const body = {
    tenantId: document.getElementById('d365-tenant-id').value.trim(),
    clientId: document.getElementById('d365-client-id').value.trim(),
    clientSecret: document.getElementById('d365-client-secret').value.trim(),
    resourceUrl: document.getElementById('d365-resource-url').value.trim(),
    apiVersion: document.getElementById('d365-api-version').value.trim() || '9.2',
  };
  if (!body.tenantId || !body.clientId || !body.clientSecret || !body.resourceUrl) {
    return alert('All fields except API Version are required.');
  }
  const res = await fetch('/api/d365/config', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (d365Check401(res)) return;
  const j = await res.json();
  if (j.ok) {
    document.getElementById('d365-client-secret').value = '';
    d365Status('d365-auth-status', '✓ Config saved', 'success');
  } else {
    d365Status('d365-auth-status', '✗ Save failed: ' + (j.error || 'unknown'), 'danger');
  }
};

window.d365TestAuth = async function () {
  d365Status('d365-auth-status', 'Testing...', 'secondary');
  const res = await fetch('/api/d365/test-auth', { method: 'POST' });
  if (d365Check401(res)) return;
  const j = await res.json();
  if (j.ok) {
    d365Status('d365-auth-status', '✓ Auth OK — token acquired', 'success');
  } else {
    d365Status('d365-auth-status', '✗ Auth failed: ' + (j.error || 'unknown'), 'danger');
  }
};

window.d365RunQuery = async function () {
  const entity = document.getElementById('d365-entity').value.trim();
  if (!entity) return alert('Entity name is required.');
  const payload = {
    entity,
    filter: document.getElementById('d365-filter').value.trim() || undefined,
    select: document.getElementById('d365-select').value.trim() || undefined,
    top: parseInt(document.getElementById('d365-top').value, 10) || 10,
  };
  d365Status('d365-query-status', 'Running...', 'secondary');
  document.getElementById('d365-results').innerHTML = '';
  const res = await fetch('/api/d365/dataverse/list', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (d365Check401(res)) return;
  const j = await res.json();
  if (!j.ok) {
    d365Status('d365-query-status', `✗ Failed (${j.status}): ${j.error}`, 'danger');
    return;
  }
  const records = j.data?.value || [];
  d365Status('d365-query-status', `✓ ${records.length} record(s) in ${j.durationMs}ms`, 'success');
  if (!records.length) {
    document.getElementById('d365-results').innerHTML = '<p class="text-muted">No records returned.</p>';
    return;
  }
  const cols = Object.keys(records[0]);
  const rows = records.map(r =>
    `<tr>${cols.map(c => `<td>${r[c] ?? ''}</td>`).join('')}</tr>`
  ).join('');
  document.getElementById('d365-results').innerHTML = `
    <div class="table-responsive">
      <table class="table table-sm table-bordered table-hover">
        <thead class="table-dark"><tr>${cols.map(c => `<th>${c}</th>`).join('')}</tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>`;
};

window.d365UpdateRecord = async function () {
  const entity = document.getElementById('d365-upd-entity').value.trim();
  const guid = document.getElementById('d365-upd-guid').value.trim();
  const bodyRaw = document.getElementById('d365-upd-body').value.trim();
  if (!entity || !guid || !bodyRaw) return alert('Entity, GUID, and Fields JSON are all required.');
  let body;
  try { body = JSON.parse(bodyRaw); } catch (_) { return alert('Fields JSON is not valid JSON.'); }
  d365Status('d365-upd-status', 'Updating...', 'secondary');
  const res = await fetch('/api/d365/dataverse/update', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ entity, guid, body }),
  });
  if (d365Check401(res)) return;
  const j = await res.json();
  if (j.ok) {
    d365Status('d365-upd-status', `✓ Updated (${j.durationMs}ms)`, 'success');
  } else {
    d365Status('d365-upd-status', `✗ Failed (${j.status}): ${j.error}`, 'danger');
  }
};

window.d365LoadHints = async function () {
  const res = await fetch('/api/d365/locator-hints');
  if (d365Check401(res)) return;
  const hints = await res.json();
  if (!hints.length) {
    document.getElementById('d365-hints').innerHTML = '<p class="text-muted">No hints found.</p>';
    return;
  }
  const rows = hints.map(h => `
    <tr>
      <td><strong>${h.name}</strong></td>
      <td><code>${h.primary}</code></td>
      <td class="text-muted small">${h.context || '—'}</td>
      <td class="text-muted small">${(h.fallbacks || []).length} fallback(s)</td>
    </tr>`).join('');
  document.getElementById('d365-hints').innerHTML = `
    <table class="table table-sm table-bordered">
      <thead class="table-secondary"><tr><th>Name</th><th>Primary Selector</th><th>Context</th><th>Fallbacks</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>`;
};

function d365Status(elId, msg, type) {
  const el = document.getElementById(elId);
  if (!el) return;
  el.innerHTML = `<span class="badge bg-${type}">${msg}</span>`;
}
