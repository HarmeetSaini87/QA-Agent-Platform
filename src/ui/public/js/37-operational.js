// ══════════════════════════════════════════════════════════════════════════════
// Operational Reliability Dashboard (WP-O8 — Dashboard Shell)
//
// Presentation shell over the WP-O7 analytics APIs. It fetches and RENDERS; it
// does not aggregate, cache, poll or compute. Every number shown is produced
// server-side (Payload Authority + Derived Artifact Laws) — this file maps the
// response onto the DOM and manages loading / empty / error states, nothing more.
//
// Streams are GLOBAL, not project-scoped: these endpoints read data/operational/**
// which is keyed by locatorId across producers, not by project. So this tab is
// deliberately absent from PROJECT_SCOPED_TABS — it neither sends projectId nor
// waits for a project selection.
//
// NOT the same surface as the "Locator & Healing" panel: that one is per-project
// and reads healing-log.ndjson + Locator.healingStats. This reads the operational
// streams. The Healing sub-view below is labelled accordingly so the two never
// get mistaken for one another.
// ══════════════════════════════════════════════════════════════════════════════

const _OP_BASE = '/api/operational/analytics';
let _opActiveView = 'healing';   // healing | resolver | correlation

// Sub-view → endpoint. 'correlation' hits the locator-health endpoint but is named
// 'Locator Correlation' in the UI to avoid colliding with the live Locator & Healing tab.
const _OP_ENDPOINT = { healing: 'healing', resolver: 'resolver', correlation: 'locator-health' };

/** Tab-switch entry point + Refresh button target. Loads whichever sub-view is active. */
function operationalLoad() {
  if (_opActiveView === 'healing')     return _opLoadHealing();
  if (_opActiveView === 'resolver')    return _opLoadResolver();
  if (_opActiveView === 'correlation') return _opLoadCorrelation();
}

/** Sub-tab switch. Scoped to #panel-operational so it cannot clobber the global
 *  admin .sub-tab / .sub-panel handler (which queries the whole document). */
function operationalSubTab(view, btn) {
  const panel = document.getElementById('panel-operational');
  if (!panel) return;
  panel.querySelectorAll('.sub-tab').forEach(b => b.classList.remove('active'));
  if (btn) btn.classList.add('active');
  panel.querySelectorAll('.op-view').forEach(v => (v.style.display = 'none'));
  const active = document.getElementById(`op-view-${view}`);
  if (active) active.style.display = '';
  _opActiveView = view;
  operationalLoad();
}

// ── State helpers ───────────────────────────────────────────────────────────
// Each sub-view owns four elements: -loading, -error, -empty, -content. Exactly
// one is visible at a time. Splitting empty from error is the whole point of the
// WP-O7 `source` block: "no data" and "the read failed" must never look alike.

function _opShow(view, which) {
  ['loading', 'error', 'empty', 'content'].forEach(state => {
    const el = document.getElementById(`op-${view}-${state}`);
    if (el) el.style.display = state === which ? '' : 'none';
  });
}

async function _opFetch(view) {
  _opShow(view, 'loading');
  const res = await fetch(`${_OP_BASE}/${_OP_ENDPOINT[view]}`);
  if (res.status === 401) { window.location.href = '/login?reason=expired'; throw new Error('unauthorized'); }
  if (!res.ok) throw new Error(await res.text().catch(() => `HTTP ${res.status}`));
  return res.json();
}

function _opError(view, e) {
  const el = document.getElementById(`op-${view}-error`);
  if (el) el.textContent = 'Failed to load: ' + (e?.message || e);
  _opShow(view, 'error');
}

/** The diagnostics line under every view. Turns an empty screen into an
 *  explainable one: how many files were read, and what was refused on the way in. */
function _opSourceLine(source) {
  if (!source) return '';
  const bits = [
    `${source.filesRead} file${source.filesRead === 1 ? '' : 's'} read`,
    `${source.totalEventsIndexed} indexed`,
  ];
  if (source.malformedLines)    bits.push(`${source.malformedLines} malformed`);
  if (source.invalidRecords)    bits.push(`${source.invalidRecords} invalid`);
  if (source.duplicatesDropped) bits.push(`${source.duplicatesDropped} duplicate`);
  return bits.join(' · ');
}

/** Render a {key: count} map as a row of labelled badges. Shared by tier/decision/source. */
function _opBadges(map) {
  const keys = Object.keys(map || {});
  if (keys.length === 0) return '<span style="color:var(--text-muted)">—</span>';
  return keys.sort().map(k =>
    `<span class="badge op-badge">${escHtml(k)}: <strong>${map[k]}</strong></span>`
  ).join('');
}

function _opDate(ms) {
  return ms == null ? '—' : new Date(ms).toLocaleString();
}

// ── Healing sub-view ────────────────────────────────────────────────────────
async function _opLoadHealing() {
  try {
    const { source, data } = await _opFetch('healing');
    if (!data || data.totalEvents === 0) {
      document.getElementById('op-healing-empty').innerHTML =
        `No healing telemetry in the operational streams yet.<div class="op-src">${_opSourceLine(source)}</div>`;
      return _opShow('healing', 'empty');
    }
    document.getElementById('op-healing-stats').innerHTML = `
      <div class="stat-card"><div class="stat-value">${data.totalEvents}</div><div class="stat-label">Heal Events</div></div>
      <div class="stat-card"><div class="stat-value">${data.distinctLocators}</div><div class="stat-label">Distinct Locators</div></div>
      <div class="stat-card"><div class="stat-value">${Object.keys(data.byTier || {}).length}</div><div class="stat-label">Tiers Seen</div></div>`;
    document.getElementById('op-healing-tiers').innerHTML = _opBadges(data.byTier);
    document.getElementById('op-healing-tbody').innerHTML = (data.topLocators || []).map(r => `
      <tr><td><code style="font-size:11px">${escHtml(r.locatorId)}</code></td>
      <td style="text-align:center"><strong>${r.events}</strong></td></tr>`).join('');
    document.getElementById('op-healing-span').textContent = `${_opDate(data.earliestMs)} → ${_opDate(data.latestMs)}`;
    document.getElementById('op-healing-src').textContent = _opSourceLine(source);
    _opShow('healing', 'content');
  } catch (e) { _opError('healing', e); }
}

// ── Resolver sub-view ───────────────────────────────────────────────────────
async function _opLoadResolver() {
  try {
    const { source, data } = await _opFetch('resolver');
    if (!data || data.totalEvents === 0) {
      document.getElementById('op-resolver-empty').innerHTML =
        `No resolver telemetry in the operational streams yet.<div class="op-src">${_opSourceLine(source)}</div>`;
      return _opShow('resolver', 'empty');
    }
    const kpi = data.producerKpi || {};
    document.getElementById('op-resolver-stats').innerHTML = `
      <div class="stat-card"><div class="stat-value">${data.totalEvents}</div><div class="stat-label">Resolutions</div></div>
      <div class="stat-card"><div class="stat-value">${data.distinctLocators}</div><div class="stat-label">Distinct Locators</div></div>
      <div class="stat-card"><div class="stat-value">${kpi.skipCount ?? '—'}</div><div class="stat-label">Skipped (no locatorId)</div></div>
      <div class="stat-card"><div class="stat-value">${kpi.skipRate != null ? Math.round(kpi.skipRate * 100) + '%' : '—'}</div><div class="stat-label">Skip Rate</div></div>`;
    // KPI counters are process-local, not stream facts — say so, per the API's processLocal flag.
    document.getElementById('op-resolver-kpi-note').style.display = kpi.processLocal ? '' : 'none';
    document.getElementById('op-resolver-decisions').innerHTML = _opBadges(data.byDecision);
    document.getElementById('op-resolver-sources').innerHTML  = _opBadges(data.byWinnerSource);
    document.getElementById('op-resolver-tbody').innerHTML = (data.topLocators || []).map(r => `
      <tr><td><code style="font-size:11px">${escHtml(r.locatorId)}</code></td>
      <td style="text-align:center"><strong>${r.events}</strong></td></tr>`).join('');
    document.getElementById('op-resolver-span').textContent = `${_opDate(data.earliestMs)} → ${_opDate(data.latestMs)}`;
    document.getElementById('op-resolver-src').textContent = _opSourceLine(source);
    _opShow('resolver', 'content');
  } catch (e) { _opError('resolver', e); }
}

// ── Locator Correlation sub-view ────────────────────────────────────────────
async function _opLoadCorrelation() {
  try {
    const { source, data } = await _opFetch('correlation');
    if (!data || !data.rows || data.rows.length === 0) {
      document.getElementById('op-correlation-empty').innerHTML =
        `No correlated locator events in the operational streams yet.<div class="op-src">${_opSourceLine(source)}</div>`;
      return _opShow('correlation', 'empty');
    }
    document.getElementById('op-correlation-stats').innerHTML = `
      <div class="stat-card"><div class="stat-value">${data.distinctLocators}</div><div class="stat-label">Distinct Locators</div></div>
      <div class="stat-card"><div class="stat-value">${data.multiProducerLocators}</div><div class="stat-label">Multi-Producer</div></div>`;
    document.getElementById('op-correlation-tbody').innerHTML = data.rows.map(r => {
      const bp = r.byProducer || {};
      return `<tr>
        <td><code style="font-size:11px">${escHtml(r.locatorId)}</code></td>
        <td style="text-align:center"><strong>${r.totalEvents}</strong></td>
        <td style="text-align:center">${bp.healing || 0}</td>
        <td style="text-align:center">${bp.resolver || 0}</td>
        <td style="text-align:center">${bp.widget || 0}</td>
        <td style="text-align:center">${(r.producers || []).length > 1 ? '<span class="badge badge-active">yes</span>' : '—'}</td>
        <td style="font-size:11px;color:var(--text-muted)">${_opDate(r.firstSeenMs)} → ${_opDate(r.lastSeenMs)}</td>
      </tr>`;
    }).join('');
    document.getElementById('op-correlation-src').textContent = _opSourceLine(source);
    _opShow('correlation', 'content');
  } catch (e) { _opError('correlation', e); }
}
