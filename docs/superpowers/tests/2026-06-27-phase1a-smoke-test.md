# Phase 1a — Universal Capture Core: Smoke Test Guide

**Feature:** Universal locator capture with 10-strategy `buildUniversalAlternatives`
**Branch:** `phase0-heal-safety`
**Status:** PENDING — to be executed before Phase 1a is promoted to main

---

## Pre-conditions
- Extension reloaded in Chrome after latest `content_script.js` changes
- QA platform dev server running at `http://localhost:3003`
- At least one form-based page accessible for recording

## Test Steps

### Step 1 — Reload Extension
1. Open `chrome://extensions`
2. Find the TestForge/QA Recorder extension → click **Reload**
   (No build step needed — `content_script.js` is loaded directly)

### Step 2 — Record a Test Sequence
1. Open `http://localhost:3003`
2. Start recording via the extension popup
3. Navigate to any form page (login page recommended)
4. Click a text input and type something → triggers FILL event
5. Click a button → triggers CLICK event
6. Stop recording

### Step 3 — Inspect Captured Alternatives
Open the Scripts view at `http://localhost:3003`, open the recorded script, and inspect any step's JSON payload. Look for the `alternatives` array.

Expected shape of each entry:
```json
{
  "locator": "[data-testid=\"submit-btn\"]",
  "selector": "[data-testid=\"submit-btn\"]",
  "selectorType": "css",
  "score": 95,
  "effectiveScore": 95,
  "uniqueAtRecordTime": true,
  "matchCount": 1
}
```

---

## Success Criteria

| ID | Check | Expected |
|----|-------|----------|
| SC-1 | `alternatives[]` count for a form input | ≥3 entries |
| SC-2 | Any entry with `matchCount === 0` | None (discard rule must eliminate these) |
| SC-3 | Role alternative format | `role:button:Submit` — NOT JSON `{"role":"button","name":"Submit"}` |
| SC-4 | Placeholder alternative locator | Plain text (e.g. `Enter email`) — NOT `[placeholder="Enter email"]` |
| SC-5 | Text strategy fires only on correct elements | Only on `button` / `a` / `role=button` / `role=link` — NOT on generic divs or inputs |
| SC-6 | Generated script syntax | Open generated `.spec.ts` — no red squiggles, no syntax errors |
| SC-7 | `getByText` in generated script | Includes `{ exact: true }` option |
| SC-8 | Shadow DOM elements (if any on test page) | Produce ≥1 `shadow-css` candidate in `alternatives[]` with `selectorType: 'shadow-css'` and `locator` matching `hostSelector >>> innerSelector` pattern. Elements with no stable shadow host selector (no `data-testid`, no stable `id`) are discarded with `discardedReason: 'shadow-host-not-reachable'`. |
| SC-9 | PrimeNG dropdown option (if accessible) | Alternatives contain portal-scoped CSS candidates: `locator` starts with the matched portal container selector (e.g. `.p-dropdown-panel [aria-label="..."]`). At least one candidate has `uniqueAtRecordTime: true`. |

---

## Notes
- Shadow DOM elements: Phase 1b-i adds `shadow-css` candidate generation for shadow-hosted elements with a stable host selector (`data-testid` or stable `id` on the host). Elements with only a bare tag name as host are still discarded (no reliable unique scope). SC-8 covers this.
- Portal-hosted elements (PrimeNG, Angular CDK, Material overlays): Phase 1b-i prefixes CSS candidates with the portal container selector (e.g. `.p-dropdown-panel`) to avoid false matches against trigger elements on the main page. SC-9 covers this.
- Deferred rIC enrichment is **not active** in Phase 1a (wired up for Phase 2 when a server-side patch endpoint exists). All 10 strategies run synchronously at record time.
- The `scheduleUniversalEnrichment` function exists in `content_script.js` but has no call site — reserved for Phase 2.
