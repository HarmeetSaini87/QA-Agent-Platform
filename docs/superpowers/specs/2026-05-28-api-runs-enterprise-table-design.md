# API Runs — Enterprise Table UI/UX Design

**Date:** 2026-05-28  
**Status:** Approved  
**Approach:** Option C — Hybrid (fetch 200 runs, client-side pagination + filtering)

---

## 1. Goal

Replace the current minimal API Runs list (bare table, no search, no pagination, hard-coded 50-run cap) with an enterprise-grade table experience consistent with the Test Scripts, Test Suites, and API Collections pages.

---

## 2. Column Layout

| # | Column | Source Field | Notes |
|---|--------|-------------|-------|
| 1 | **Sr.** | index + page offset | Serial number, 1-based |
| 2 | **Collection Name** | `run.collectionName` | Falls back to `run.collectionId` if null |
| 3 | **Environment** | `run.environment` or header env | Show `—` if not set |
| 4 | **Started** | `run.startedAt` | Relative time ("2h ago"); full ISO on hover (title attr) |
| 5 | **Duration** | computed from `startedAt`/`completedAt` or sum of step `durationMs` | e.g. `4.2s`, `1m 12s` |
| 6 | **Steps** | `passed / total` from `stepResults[]` | e.g. `12 / 15` |
| 7 | **Pass Rate** | `(passed / total) * 100` | Thin progress bar + `%` label; green ≥80%, amber 50–79%, red <50% |
| 8 | **Status** | `run.status` | Colored badge: passed=green, failed=red, error=orange, running=blue (pulsing) |
| 9 | **Actions** | — | Single **View** button (opens existing run detail modal) |

Status is intentionally last — users read context (collection, environment, timing) before the verdict.

---

## 3. Toolbar

```
[ Search by collection name… ]  [ Status ▼ ]  [ Date Range ▼ ]          [ Rows per page: 10 ▼ ]
```

- **Search input** (`#api-runs-search`) — filters `collectionName` case-insensitively; resets to page 0 on input
- **Status dropdown** (`#api-runs-filter-status`) — options: All / Passed / Failed / Error / Running
- **Date range dropdown** (`#api-runs-filter-date`) — options: All / Today / Last 7 days / Last 30 days
- All filters are AND-combined
- Any filter change resets `_apiRunsPage = 0`

---

## 4. Pagination

Follows the exact API Collections pattern (`_apiColRenderPagination`):

- State variables: `_apiRunsPage = 0`, `_apiRunsPageSize = 10`
- Rendered into a dynamically-created `<tfoot>` row spanning all 9 columns
- Controls: `← Prev` / `Page X / Y (A–B of N)` / `Next →`
- Rows-per-page options: `10, 25, 50, 100, 200`
- Changing page size resets to page 0

---

## 5. Table Structure & Scrolling

```html
<div class="lt-wrap">
  <div class="lt-body-wrap">
    <table class="data-table lt-fixed">
      <thead>…</thead>
      <tbody id="api-runs-tbody"></tbody>
      <tfoot>…pagination injected here…</tfoot>
    </table>
  </div>
</div>
```

- `.lt-wrap` + `.lt-body-wrap` — vertical scroll with fixed-height body (same as Scripts/Suites)
- `.lt-fixed` — enables horizontal scroll when viewport is narrow
- `<thead>` rows remain sticky (CSS already handles this via `.data-table thead th`)
- Pass Rate column: fixed width `100px` to prevent layout bloat

---

## 6. Backend Change

**File:** `src/ui/routes/api-testing.routes.ts`

Two changes to the `GET /api/api-runs` route:

1. **Raise cap:** `runs.slice(0, 50)` → `runs.slice(0, 200)`
2. **Enrich each run** with `collectionName` and `environmentName` before returning:

```typescript
// After runs.sort(...)
const enriched = runs.slice(0, 200).map(r => {
  const col = findById<ApiCollection>(API_COLLECTIONS, r.collectionId);
  const env = col ? findById<ApiEnvironment>(API_ENVS, col.environmentId) : null;
  return {
    ...r,
    collectionName: col?.name ?? r.collectionId,
    environmentName: env?.name ?? '—',
  };
});
res.json(enriched);
```

All filtering, sorting, and pagination happen client-side.

---

## 7. Frontend Changes

### HTML (`src/ui/public/index.html`)

Replace the current `panel-api-runs` content:

```html
<div class="panel" id="panel-api-runs">
  <div class="card">
    <div class="card-title">
      API Runs
      <div style="margin-left:auto;display:flex;gap:8px;flex-wrap:wrap;align-items:center">
        <input id="api-runs-search" class="filter-input" style="width:200px"
          placeholder="Search collection…" oninput="_apiRunsPage=0;_apiRunsRenderList()" />
        <select id="api-runs-filter-status" class="fm-input" style="font-size:12px"
          onchange="_apiRunsPage=0;_apiRunsRenderList()">
          <option value="">All Statuses</option>
          <option value="passed">Passed</option>
          <option value="failed">Failed</option>
          <option value="error">Error</option>
          <option value="running">Running</option>
        </select>
        <select id="api-runs-filter-date" class="fm-input" style="font-size:12px"
          onchange="_apiRunsPage=0;_apiRunsRenderList()">
          <option value="">All Dates</option>
          <option value="today">Today</option>
          <option value="7d">Last 7 Days</option>
          <option value="30d">Last 30 Days</option>
        </select>
      </div>
    </div>
    <div id="api-runs-list-alert"></div>
    <div class="lt-wrap">
      <div class="lt-body-wrap">
        <table class="data-table lt-fixed">
          <thead>
            <tr>
              <th style="width:42px;text-align:center">Sr.</th>
              <th>Collection Name</th>
              <th>Environment</th>
              <th>Started</th>
              <th>Duration</th>
              <th style="text-align:center">Steps</th>
              <th style="width:110px">Pass Rate</th>
              <th style="text-align:center">Status</th>
              <th style="width:80px"></th>
            </tr>
          </thead>
          <tbody id="api-runs-tbody"></tbody>
        </table>
      </div>
    </div>
  </div>
</div>
```

### JavaScript (`src/ui/public/js/25-api-runs.js`)

New state variables:
```javascript
let _apiRunsPage = 0;
let _apiRunsPageSize = 10;
```

New/updated functions:

**`_apiRunsRenderList()`** — replaces current render logic:
1. Read filter values from `#api-runs-search`, `#api-runs-filter-status`, `#api-runs-filter-date`
2. Filter `_apiRunsList` array (AND-combined)
3. Paginate: slice filtered array by `_apiRunsPage * _apiRunsPageSize`
4. Render rows with all 9 columns
5. Call `_apiRunsRenderPagination(totalPages, filtered.length)`

**`_apiRunsRenderPagination(totalPages, total)`** — mirrors `_apiColRenderPagination`:
- Injects/updates `<tfoot>` with rows-per-page select + Prev/Next controls

**`_apiRunsPageGo(delta)`** — increments `_apiRunsPage`, calls `_apiRunsRenderList()`

**`_apiRunsSetPageSize(n)`** — sets `_apiRunsPageSize`, resets page to 0, re-renders

**Pass Rate cell rendering:**
```javascript
function _apiRunsPassRateCell(passed, total) {
  if (!total) return '<td>—</td>';
  const pct = Math.round((passed / total) * 100);
  const color = pct >= 80 ? '#22c55e' : pct >= 50 ? '#f59e0b' : '#ef4444';
  return `<td style="width:110px">
    <div style="display:flex;align-items:center;gap:6px">
      <div style="flex:1;height:6px;background:var(--border);border-radius:3px;overflow:hidden">
        <div style="width:${pct}%;height:100%;background:${color};border-radius:3px"></div>
      </div>
      <span style="font-size:11px;color:var(--text-muted);min-width:32px;text-align:right">${pct}%</span>
    </div>
  </td>`;
}
```

**Date filter logic:**
```javascript
function _apiRunsDateMatches(run, filter) {
  if (!filter) return true;
  const started = new Date(run.startedAt);
  const now = new Date();
  if (filter === 'today') return started.toDateString() === now.toDateString();
  if (filter === '7d') return (now - started) <= 7 * 86400000;
  if (filter === '30d') return (now - started) <= 30 * 86400000;
  return true;
}
```

**Relative time helper** (if not already present):
```javascript
function _apiRunsRelTime(iso) {
  const diff = Date.now() - new Date(iso);
  if (diff < 60000) return 'just now';
  if (diff < 3600000) return Math.floor(diff / 60000) + 'm ago';
  if (diff < 86400000) return Math.floor(diff / 3600000) + 'h ago';
  return Math.floor(diff / 86400000) + 'd ago';
}
```

---

## 8. Empty & Loading States

- **No runs match filters:** Show inline message in `<tbody>` — `<tr><td colspan="9" style="text-align:center;padding:24px;color:var(--text-muted)">No runs match the current filters.</td></tr>`
- **Loading:** Existing `_apiRunsListAlert` div used for error/info; no spinner needed (load is fast)
- **Running run:** Status badge pulses (existing CSS animation re-used); polling continues every 2s, re-renders list row in place

---

## 9. What Does NOT Change

- Run detail modal (Steps, Graph, HAR, Timeline, Variable Trace tabs) — untouched
- Collection-scoped runs view (when opened from API Collections row) — same load function, same new table
- Flakiness hotspot badge logic — preserved on step rows inside the modal
- All existing `apiRunsLoad()`, `apiRunsViewDetail()`, polling logic — preserved; only `_apiRunsRenderList()` is replaced

---

## 10. Files to Change

| File | Change |
|------|--------|
| `src/ui/public/index.html` | Replace `panel-api-runs` inner HTML |
| `src/ui/public/js/25-api-runs.js` | Add state vars; replace `_apiRunsRenderList`; add pagination, pass rate, date filter helpers |
| `src/ui/routes/api-testing.routes.ts` | Change `slice(0, 50)` → `slice(0, 200)` |
| `src/ui/public/modules.js` | Rebuild (npm run build:js) |
| `dist/` | Full rebuild (tsc) |
