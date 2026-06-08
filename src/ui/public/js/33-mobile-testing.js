/* =========================================================
   33-mobile-testing.js — Mobile Testing tab
   ========================================================= */

// ---------- State ----------
const _mt = {
  testType:        'mobile-web',
  selectedDevices: [],
  allDevices:      [],
  providers:       [],
  selectedProvider: 'local',
  scriptPath:      null,
  uploadedApp:     null,
  uploadedScript:  null,
  generatedScript: null,
  activeCategory:  'all',
  lastRunIds:      [],
  matrixRunId:     null,
  pollInterval:    null,
};

// ---------- Tab lifecycle ----------
async function mtLoad() {
  await Promise.all([mtLoadDevices(), mtLoadProviders()]);
  mtRenderDeviceGrid();
  mtRenderProviders();
  mtRenderScriptPanel();
}
function mtOnTabActive()   { mtLoad(); }
function mtOnTabInactive() { if (_mt.pollInterval) { clearInterval(_mt.pollInterval); _mt.pollInterval = null; } }

// ---------- Device catalog ----------
async function mtLoadDevices() {
  try {
    const r = await fetch('/api/mobile/devices');
    _mt.allDevices = r.ok ? await r.json() : [];
  } catch { _mt.allDevices = []; }
}

function mtFilterCategory(cat) {
  _mt.activeCategory = cat;
  document.querySelectorAll('.mt-cat-btn').forEach(b => {
    b.classList.toggle('btn-primary', b.dataset.cat === cat);
    b.classList.toggle('btn-secondary', b.dataset.cat !== cat);
  });
  mtRenderDeviceGrid();
}

function mtFilterDevices() { mtRenderDeviceGrid(); }

function mtRenderDeviceGrid() {
  const grid = document.getElementById('mt-device-grid');
  if (!grid) return;
  const q = (document.getElementById('mt-device-search')?.value ?? '').toLowerCase();
  const filtered = _mt.allDevices.filter(d => {
    if (_mt.activeCategory !== 'all' && d.category !== _mt.activeCategory) return false;
    if (q && !d.name.toLowerCase().includes(q) && !d.os.toLowerCase().includes(q)) return false;
    return true;
  });

  const cards = filtered.map(d => {
    const selected = _mt.selectedDevices.includes(d.name);
    const icon = d.category === 'tablet' ? '📟' : '📱';
    const safeName = d.name.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
    return `<div class="mt-device-card${selected ? ' selected' : ''}"
         style="border:2px solid ${selected ? 'var(--accent)' : 'var(--border)'};border-radius:8px;padding:12px;cursor:pointer;text-align:center;background:${selected ? 'var(--accent-faint,#e8f0fe)' : 'var(--surface)'}"
         onclick="mtToggleDevice('${safeName}')">
      <div style="font-size:28px">${icon}</div>
      <div style="font-weight:600;font-size:13px;margin-top:4px">${d.name}</div>
      <div style="font-size:11px;color:var(--text-muted)">${d.os}</div>
      <div style="font-size:10px;color:var(--text-muted)">${d.viewport.width}×${d.viewport.height}</div>
      <div style="margin-top:8px">
        <span class="badge ${selected ? 'badge-success' : 'badge-secondary'}" style="font-size:11px">
          ${selected ? '✅ Selected' : 'Select'}
        </span>
      </div>
    </div>`;
  }).join('');

  const customCard = `<div style="border:2px dashed var(--border);border-radius:8px;padding:12px;cursor:pointer;text-align:center;color:var(--text-muted)" onclick="mtAddCustomDevice()">
    <div style="font-size:28px">＋</div>
    <div style="font-weight:600;font-size:13px;margin-top:4px">Custom Device</div>
    <div style="font-size:11px">Enter viewport manually</div>
  </div>`;

  grid.innerHTML = cards + customCard;
  mtRenderSelectedChips();
}

function mtToggleDevice(name) {
  const idx = _mt.selectedDevices.indexOf(name);
  if (idx >= 0) _mt.selectedDevices.splice(idx, 1);
  else _mt.selectedDevices.push(name);
  mtRenderDeviceGrid();
}

function mtRenderSelectedChips() {
  const el = document.getElementById('mt-selected-chips');
  if (!el) return;
  if (!_mt.selectedDevices.length) {
    el.innerHTML = '<span style="color:var(--text-muted);font-size:13px">No devices selected</span>';
    return;
  }
  el.innerHTML = _mt.selectedDevices.map(name => {
    const safe = name.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
    return `<span class="badge badge-primary" style="display:flex;align-items:center;gap:4px">
      📱 ${name}
      <span onclick="mtToggleDevice('${safe}');event.stopPropagation()" style="cursor:pointer;margin-left:4px">✕</span>
    </span>`;
  }).join('') + `<button class="btn btn-sm btn-ghost" onclick="mtClearDevices()">Clear All</button>`;
}

function mtClearDevices() { _mt.selectedDevices = []; mtRenderDeviceGrid(); }

function mtAddCustomDevice() {
  const name = prompt('Device name (e.g. "My Test Phone"):');
  if (!name) return;
  const w = parseInt(prompt('Viewport width (px):') ?? '390', 10);
  const h = parseInt(prompt('Viewport height (px):') ?? '844', 10);
  if (isNaN(w) || isNaN(h)) return;
  _mt.allDevices.push({ name, os: 'Custom', category: 'custom', viewport: { width: w, height: h } });
  _mt.selectedDevices.push(name);
  mtRenderDeviceGrid();
}

// ---------- Test type switch ----------
function mtSwitchType(type) {
  _mt.testType = type;
  document.getElementById('mt-btn-web')?.classList.toggle('btn-primary', type === 'mobile-web');
  document.getElementById('mt-btn-web')?.classList.toggle('btn-secondary', type !== 'mobile-web');
  document.getElementById('mt-btn-app')?.classList.toggle('btn-primary', type === 'mobile-app');
  document.getElementById('mt-btn-app')?.classList.toggle('btn-secondary', type !== 'mobile-app');
  mtRenderScriptPanel();
}

function mtRenderScriptPanel() {
  const panel = document.getElementById('mt-script-panel');
  if (!panel) return;
  if (_mt.testType === 'mobile-web') {
    panel.innerHTML = `<p style="color:var(--text-muted);font-size:13px;margin-bottom:12px">Select an existing test suite to run on mobile devices, or upload a Playwright script.</p>
      <div id="mt-spec-list" style="max-height:200px;overflow-y:auto;border:1px solid var(--border);border-radius:6px;padding:8px">
        <div style="color:var(--text-muted);font-size:13px">Loading suites…</div>
      </div>`;
    mtLoadSpecs();
  } else {
    const appHtml = _mt.uploadedApp
      ? `<div>📦 <strong>${_mt.uploadedApp.originalName}</strong> (${_mt.uploadedApp.sizeMb} MB) ✅</div>`
      : `<div>Drop .apk / .ipa here or <label style="color:var(--accent);cursor:pointer">browse <input type="file" accept=".apk,.ipa" style="display:none" onchange="mtUploadApp(this.files[0])"></label></div>`;
    const scriptHtml = _mt.uploadedScript
      ? `<div>📄 <strong>${_mt.uploadedScript.name}</strong> ✅ <button class="btn btn-sm btn-ghost" onclick="_mt.uploadedScript=null;mtRenderScriptPanel()">✕</button></div>`
      : `<label style="color:var(--accent);cursor:pointer">📂 Upload Appium script (.js/.ts/.py) <input type="file" accept=".js,.ts,.py" style="display:none" onchange="mtUploadScript(this.files[0])"></label>`;
    panel.innerHTML = `<p style="color:var(--text-muted);font-size:13px;margin-bottom:12px">Upload your Android (.apk) or iOS (.ipa) app, then upload or generate an Appium test script.</p>
      <div style="border:2px dashed var(--border);border-radius:8px;padding:24px;text-align:center;margin-bottom:12px" ondrop="mtHandleAppDrop(event)" ondragover="event.preventDefault()">${appHtml}</div>
      <div style="border:1px solid var(--border);border-radius:6px;padding:12px">${scriptHtml}</div>`;
  }
}

async function mtLoadSpecs() {
  const list = document.getElementById('mt-spec-list');
  if (!list) return;
  try {
    const projectId = (typeof currentProjectId !== 'undefined' && currentProjectId) ? currentProjectId : '';
    const r = await fetch('/api/suites?projectId=' + encodeURIComponent(projectId));
    const suites = r.ok ? await r.json() : [];
    if (!suites.length) { list.innerHTML = '<div style="color:var(--text-muted);font-size:13px">No test suites found in this project.</div>'; return; }
    list.innerHTML = suites.map(s =>
      `<label style="display:flex;align-items:center;gap:8px;padding:6px;cursor:pointer;border-radius:4px">
        <input type="radio" name="mt-suite-select" value="${s.id}" onchange="_mt.scriptPath='${s.id}'">
        ${s.name}
      </label>`
    ).join('');
  } catch { list.innerHTML = '<div style="color:var(--text-muted)">Could not load suites.</div>'; }
}

function mtHandleAppDrop(event) { event.preventDefault(); const f = event.dataTransfer.files[0]; if (f) mtUploadApp(f); }

async function mtUploadApp(file) {
  if (!file) return;
  const fd = new FormData(); fd.append('app', file);
  const r = await fetch('/api/mobile/upload-app', { method: 'POST', body: fd });
  if (r.ok) { _mt.uploadedApp = await r.json(); mtRenderScriptPanel(); }
  else alert('App upload failed: ' + await r.text());
}

async function mtUploadScript(file) {
  if (!file) return;
  _mt.uploadedScript = { name: file.name, content: await file.text() };
  mtRenderScriptPanel();
}

// ---------- Provider selector ----------
async function mtLoadProviders() {
  try {
    const r = await fetch('/api/mobile/providers/status');
    _mt.providers = r.ok ? await r.json() : [];
  } catch { _mt.providers = []; }
}

function mtRenderProviders() {
  const el = document.getElementById('mt-provider-list');
  if (!el) return;
  el.innerHTML = _mt.providers.map(p => {
    const freeBadge = p.id === 'local' ? '<span class="badge badge-success" style="margin-left:6px">Free</span>' : '';
    const cfgBadge = p.id !== 'local' && !p.isConfigured ? '<span class="badge badge-warning" style="margin-left:6px">Not configured</span>' : '';
    const connBadge = p.id !== 'local' && p.isConfigured ? '<span class="badge badge-success" style="margin-left:6px">Connected</span>' : '';
    const cfgBtn = p.id !== 'local' ? `<button class="btn btn-sm btn-ghost" onclick="switchTab('settings')">Configure →</button>` : '';
    return `<label style="display:flex;align-items:center;gap:12px;padding:10px;border:1px solid var(--border);border-radius:6px;cursor:pointer">
      <input type="radio" name="mt-provider" value="${p.id}" ${p.id === 'local' ? 'checked' : ''} onchange="_mt.selectedProvider='${p.id}'">
      <span style="flex:1"><strong>${p.name}</strong>${freeBadge}${cfgBadge}${connBadge}</span>
      ${cfgBtn}
    </label>`;
  }).join('');
}

// ---------- AI generator ----------
function mtShowAuthoring(type) {
  if (type === 'ai') document.getElementById('mt-ai-panel').style.display = 'flex';
}

async function mtGenerateTest() {
  const desc = document.getElementById('mt-ai-desc')?.value ?? '';
  if (!desc.trim()) { alert('Please describe what you want to test.'); return; }
  const appType = document.querySelector('input[name="mt-ai-type"]:checked')?.value ?? 'android';
  const btn = document.querySelector('#mt-ai-panel .btn-primary');
  if (btn) btn.textContent = '⏳ Generating…';
  try {
    const r = await fetch('/api/mobile/generate-test', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ description: desc, appType }) });
    const data = await r.json();
    if (!r.ok) throw new Error(data.error || 'Generation failed');
    _mt.generatedScript = data.script;
    const resultEl = document.getElementById('mt-ai-result');
    const codeEl = document.getElementById('mt-ai-code');
    if (resultEl) resultEl.style.display = 'block';
    if (codeEl) codeEl.textContent = data.script;
  } catch (e) { alert('Generation failed: ' + e.message); }
  finally { if (btn) btn.textContent = '✨ Generate Test Script'; }
}

function mtSaveGeneratedScript() {
  if (!_mt.generatedScript) return;
  const name = prompt('Script name:') ?? 'generated-mobile-test.js';
  _mt.uploadedScript = { name, content: _mt.generatedScript };
  document.getElementById('mt-ai-panel').style.display = 'none';
  mtRenderScriptPanel();
}

function mtRunGeneratedScript() {
  if (!_mt.generatedScript) return;
  _mt.uploadedScript = { name: 'ai-generated.js', content: _mt.generatedScript };
  document.getElementById('mt-ai-panel').style.display = 'none';
  mtRunTests();
}

// ---------- Run ----------
async function mtRunTests() {
  if (!_mt.selectedDevices.length) { alert('Please select at least one device.'); return; }
  if (_mt.testType === 'mobile-web' && !_mt.scriptPath) { alert('Please select a test suite.'); return; }
  if (_mt.testType === 'mobile-app' && !_mt.uploadedApp) { alert('Please upload an .apk or .ipa file.'); return; }

  const runMode = document.querySelector('input[name="mt-run-mode"]:checked')?.value ?? 'parallel';
  const btn = document.getElementById('mt-run-btn');
  if (btn) { btn.disabled = true; btn.textContent = '⏳ Starting…'; }

  try {
    const projectId = (typeof currentProjectId !== 'undefined' && currentProjectId) ? currentProjectId : '';
    const r = await fetch('/api/mobile/run', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deviceNames: _mt.selectedDevices, testType: _mt.testType, providerId: _mt.selectedProvider, scriptPath: _mt.scriptPath, appId: _mt.uploadedApp?.appId, runMode, projectId }),
    });
    const data = await r.json();
    if (!r.ok) throw new Error(data.error || 'Run failed');
    _mt.lastRunIds = data.runIds;
    _mt.matrixRunId = data.matrixRunId;
    mtShowResults();
    mtStartPolling();
  } catch (e) { alert('Failed to start run: ' + e.message); }
  finally { if (btn) { btn.disabled = false; btn.textContent = '▶ Run Mobile Tests'; } }
}

function mtShowResults() {
  const panel = document.getElementById('mt-results-panel');
  const title = document.getElementById('mt-results-title');
  if (panel) panel.style.display = 'block';
  if (title) title.textContent = 'Results — ' + _mt.selectedDevices.join(', ');
  mtRenderMatrix([]);
}

function mtRenderMatrix(runs) {
  const el = document.getElementById('mt-matrix-table');
  if (!el) return;
  if (!runs.length) { el.innerHTML = '<div style="color:var(--text-muted);padding:16px">⏳ Running… results will appear here.</div>'; return; }

  const deviceCols = _mt.selectedDevices;
  const runByDevice = {};
  runs.forEach(r => { runByDevice[r.device] = r; });
  const allTests = new Set();
  runs.forEach(r => (r.tests ?? []).forEach(t => allTests.add(t.name)));

  if (!allTests.size) {
    el.innerHTML = `<table style="width:100%;border-collapse:collapse">
      <thead><tr>
        <th style="text-align:left;padding:8px;border-bottom:1px solid var(--border)">Device</th>
        <th style="padding:8px;border-bottom:1px solid var(--border)">Status</th>
        <th style="padding:8px;border-bottom:1px solid var(--border)">Result</th>
        <th style="padding:8px;border-bottom:1px solid var(--border)">Action</th>
      </tr></thead>
      <tbody>${runs.map(r => `<tr>
        <td style="padding:8px;border-bottom:1px solid var(--border)">📱 ${r.device}</td>
        <td style="padding:8px;border-bottom:1px solid var(--border)">${r.status === 'running' ? '⏳ Running…' : r.status === 'done' ? '✅ Done' : '❌ Failed'}</td>
        <td style="padding:8px;border-bottom:1px solid var(--border)">${r.passed}/${r.total} passed</td>
        <td style="padding:8px;border-bottom:1px solid var(--border)"><a href="/execution-report?runId=${r.runId}" target="_blank" class="btn btn-sm btn-secondary">View Report</a></td>
      </tr>`).join('')}</tbody></table>`;
    return;
  }

  const headerCells = deviceCols.map(d => `<th style="padding:8px;border-bottom:1px solid var(--border)">📱 ${d}</th>`).join('');
  const testRows = [...allTests].map(testName =>
    `<tr><td style="padding:8px;border-bottom:1px solid var(--border);font-size:13px">${testName}</td>` +
    deviceCols.map(device => {
      const run = runByDevice[device];
      const t = run?.tests?.find(t => t.name === testName);
      if (!t) return `<td style="padding:8px;border-bottom:1px solid var(--border);text-align:center">—</td>`;
      const icon = t.status === 'pass' ? '✅' : t.status === 'fail' ? '❌' : '⏳';
      return `<td style="padding:8px;border-bottom:1px solid var(--border);text-align:center">${icon} ${t.durationMs ? (t.durationMs/1000).toFixed(1)+'s' : ''}</td>`;
    }).join('') + '</tr>'
  ).join('');

  const footerCells = deviceCols.map(device => {
    const run = runByDevice[device];
    if (!run) return '<td style="padding:8px;text-align:center">—</td>';
    const ok = run.status === 'done' && run.failed === 0;
    const link = run.runId ? `<br><a href="/execution-report?runId=${run.runId}" target="_blank" class="btn btn-sm btn-ghost" style="font-size:11px">View Report</a>` : '';
    return `<td style="padding:8px;text-align:center">${run.status === 'running' ? '⏳' : ok ? '✅ PASS' : '❌ FAIL'}${link}</td>`;
  }).join('');

  el.innerHTML = `<table style="width:100%;border-collapse:collapse">
    <thead><tr><th style="text-align:left;padding:8px;border-bottom:1px solid var(--border)">Test</th>${headerCells}</tr></thead>
    <tbody>${testRows}<tr style="font-weight:600;background:var(--surface-2)"><td style="padding:8px">RESULT</td>${footerCells}</tr></tbody>
  </table>`;
}

function mtStartPolling() {
  if (_mt.pollInterval) clearInterval(_mt.pollInterval);
  _mt.pollInterval = setInterval(async () => {
    if (!_mt.lastRunIds.length) return;
    try {
      const runs = (await Promise.all(_mt.lastRunIds.map(id => fetch('/api/mobile/run/' + id).then(r => r.ok ? r.json() : null)))).filter(Boolean);
      mtRenderMatrix(runs);
      if (runs.every(r => r.status !== 'running')) { clearInterval(_mt.pollInterval); _mt.pollInterval = null; }
    } catch { /* silent */ }
  }, 3000);
}
