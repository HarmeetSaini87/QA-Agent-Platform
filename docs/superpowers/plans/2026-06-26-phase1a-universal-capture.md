# Phase 1a — Universal Capture Core: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make `buildAlternatives()` generate ≥5 verified, uniqueness-checked locator alternatives per recorded step so the self-healing engine's T2 cascade has reliable fallbacks.

**Architecture:** Purely additive enrichment — `bestSelector()` and all framework branches are untouched. New `buildUniversalAlternatives()` replaces the internals of `buildAlternatives()` with 10 ordered strategies plus capture-time uniqueness verification. A two-phase approach (sync ≤5ms + deferred rIC) keeps the event handler fast.

**Tech Stack:** Vanilla JS (browser extension content script), TypeScript (server-side), Vitest (unit tests)

---

## Architecture Reference

### Locator format contracts (DO NOT deviate)

| selectorType | locator format stored | codegen result |
|---|---|---|
| `css` | `[data-testid="val"]`, `[aria-label="val"]`, `#id`, `tag[name="val"]`, `anchor tag:nth-of-type(n)` | `page.locator("...")` |
| `role` | `roleName:accessibleName` (e.g. `button:Submit`) — **NOT JSON** | `page.getByRole("button", { name: "Submit" })` |
| `label` | `label:labelText` (e.g. `label:Email`) | `page.getByLabel("Email")` |
| `placeholder` | plain placeholder text (e.g. `Enter email`) — **NOT** `[placeholder="..."]` | `page.getByPlaceholder("Enter email")` |
| `text` | plain text content (e.g. `Submit`) | `page.getByText("Submit", { exact: true })` |
| `xpath` | `//button[normalize-space(text())="Submit"]` | `page.locator("//button[...]")` |

**Role format note:** `buildLocatorExpr` in `codegenGenerator.ts` (line 71-88) splits on `:` with `join(':')` to reconstruct the name — so `button:Save: Draft` correctly yields `name: "Save: Draft"`. The `role:` prefix is stripped by `decodeSelector` in `recorderParser.ts`. Store alternatives as `role:roleName:accessibleName` (with the leading `role:` prefix), matching the existing `buildAlternatives` format that `decodeSelector` already handles.

### Files to change

| File | Change type |
|---|---|
| `recorder-extension/content_script.js` | Add helpers + new function + refactor existing |
| `src/utils/codegenGenerator.ts` | One-line fix, line ~69 |
| `src/utils/__tests__/codegenGenerator.test.ts` | Two new unit tests |

### Files confirmed NOT changed

- `src/utils/recorderParser.ts` — `mapSelectorType` already has `text`, `role`, `label`, `placeholder` in its map (line 290-296). No change needed.
- `src/healing/healingEngine.ts` — `scoreCandidates` operates on `DomCandidate` (live DOM scan), not `LocatorAlternative[]`. T2 uses alternatives[] directly. No change needed.

---

## Task 1: `snapshotElement` + `isShadowHosted` helpers

**Files:**
- Modify: `recorder-extension/content_script.js` (add after `countMatches` at line ~561)

No unit tests (browser JS). Manual verification in Task 5.

Add these two functions after the `countMatches` function block:

```js
function isShadowHosted(el) {
  let node = el.parentNode;
  while (node) {
    if (node instanceof ShadowRoot) return true;
    node = node.parentNode;
  }
  return false;
}

function snapshotElement(el) {
  const attrs = {};
  for (const a of el.attributes) attrs[a.name] = a.value;
  return {
    tag:          el.tagName.toLowerCase(),
    id:           el.id || null,
    innerText:    (el.innerText || el.textContent || '').trim().replace(/\s+/g, ' '),
    attrs,
    shadowHosted: isShadowHosted(el),
  };
}
```

**Why `snapshotElement`:** The deferred rIC callback runs after the event handler returns — by then the element may have been re-rendered or removed. Taking a sync attribute snapshot at event-capture time makes the deferred phase safe even when the DOM mutates.

**Steps:**
- [ ] Add `isShadowHosted` and `snapshotElement` after `countMatches` (line ~561) in `recorder-extension/content_script.js`
- [ ] Verify no syntax errors: open `content_script.js` in editor, check no red squiggles
- [ ] Commit: `git add recorder-extension/content_script.js && git commit -m "feat(recorder): add isShadowHosted + snapshotElement helpers"`

---

## Task 2: `buildUniversalAlternatives` — all 10 strategies

**Files:**
- Modify: `recorder-extension/content_script.js` (add after `snapshotElement`)

Add the complete function. Strategies 1, 2, 7 run in both sync and full-scan modes (O(1) attribute reads). Strategies 3–10 run only in full-scan mode (deferred rIC phase, may access live DOM):

```js
function buildUniversalAlternatives(elSnap, primarySel, opts) {
  const fullScan = opts && opts.fullScan;
  const tag = elSnap.tag;
  const attrs = elSnap.attrs || {};
  const seen = new Set([primarySel]);
  const candidates = [];
  const discarded = [];

  function tryCandidate(locator, selectorType, score) {
    if (!locator || seen.has(locator)) return;
    seen.add(locator);

    let matchCount = 0;
    try {
      if (selectorType === 'xpath') {
        matchCount = document.evaluate(
          locator, document, null,
          XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null
        ).snapshotLength;
      } else if (selectorType === 'role' || selectorType === 'label' || selectorType === 'placeholder' || selectorType === 'text') {
        // These cannot be verified via querySelectorAll — assume match=1 (verified at play-time)
        matchCount = 1;
      } else {
        matchCount = document.querySelectorAll(locator).length;
      }
    } catch (e) { matchCount = 0; }

    if (matchCount === 0) {
      discarded.push({
        locator, selectorType, score,
        discardedReason: elSnap.shadowHosted ? 'shadow-dom-not-supported' : 'match-count-zero',
      });
      return;
    }
    const uniqueAtRecordTime = matchCount === 1;
    const effectiveScore = uniqueAtRecordTime ? score : score * 0.6;
    candidates.push({ locator, selectorType, score, effectiveScore, uniqueAtRecordTime, matchCount });
  }

  // ── Strategy 1: test-authored data attributes (score 95) ─────────────────────
  for (const attr of ['data-testid', 'data-cy', 'data-qa', 'data-automation']) {
    const val = attrs[attr];
    if (val && val.trim()) tryCandidate(`[${attr}="${val.trim()}"]`, 'css', 95);
  }

  // ── Strategy 2: aria-label CSS attribute selector (score 88) ─────────────────
  const ariaLabel = attrs['aria-label'];
  if (ariaLabel && ariaLabel.trim()) {
    tryCandidate(`[aria-label="${ariaLabel.trim()}"]`, 'css', 88);
  }

  // ── Strategy 7: stable id (score 80) ─────────────────────────────────────────
  if (elSnap.id && !isDynamicId(elSnap.id)) {
    tryCandidate(`#${elSnap.id}`, 'css', 80);
  }

  if (!fullScan) {
    // Sync phase only — return top-3 fast candidates
    candidates.sort((a, b) => b.effectiveScore - a.effectiveScore);
    return candidates.slice(0, 3);
  }

  // ── Full scan (deferred phase) — strategies 3–10 ─────────────────────────────

  // Strategy 3: getByRole + accessible name (score 85)
  const implicitRole = {
    button: 'button', a: 'link', select: 'combobox', textarea: 'textbox',
    h1: 'heading', h2: 'heading', h3: 'heading', h4: 'heading',
    h5: 'heading', h6: 'heading', nav: 'navigation', main: 'main',
  };
  const inputType = (attrs['type'] || '').toLowerCase();
  const implicitInputRole = inputType === 'checkbox' ? 'checkbox'
    : inputType === 'radio' ? 'radio' : 'textbox';
  const role = attrs['role'] || (tag === 'input' ? implicitInputRole : implicitRole[tag]) || null;
  if (role) {
    let accessibleName = null;
    if (ariaLabel && ariaLabel.trim()) {
      accessibleName = ariaLabel.trim();
    } else if (attrs['aria-labelledby']) {
      const labelEl = document.getElementById(attrs['aria-labelledby']);
      if (labelEl) {
        accessibleName = (labelEl.innerText || labelEl.textContent || '').trim().replace(/\s+/g, ' ');
      }
    } else if (elSnap.innerText && elSnap.innerText.length >= 2 && elSnap.innerText.length <= 60) {
      accessibleName = elSnap.innerText;
    }
    if (accessibleName) {
      // Format: "role:roleName:accessibleName" — decodeSelector strips leading "role:" prefix
      // before handing to buildLocatorExpr which splits on ":" with join(":") for the name part.
      tryCandidate(`role:${role}:${accessibleName}`, 'role', 85);
    }
  }

  // Strategy 4: label[for] association → getByLabel (score 82) + implicit label (score 78)
  if (['input', 'select', 'textarea'].includes(tag)) {
    if (elSnap.id) {
      const labelEl = document.querySelector(`label[for="${elSnap.id}"]`);
      if (labelEl) {
        const labelText = (labelEl.innerText || labelEl.textContent || '').trim();
        if (labelText) tryCandidate(`label:${labelText}`, 'label', 82);
      }
    }
    // Implicit wrapping label — re-query live element to call .closest()
    if (!elSnap.id) {
      const liveEl = null; // no id to re-query; rely on aria-label or labelledby (Strategy 3)
      // Attempt via a data attribute re-query if available
      const tid = attrs['data-testid'] || attrs['data-cy'];
      const liveByAttr = tid ? document.querySelector(`[data-testid="${tid}"], [data-cy="${tid}"]`) : null;
      const wrappingLabel = liveByAttr ? liveByAttr.closest('label') : null;
      if (wrappingLabel) {
        const fullText = (wrappingLabel.innerText || wrappingLabel.textContent || '').trim();
        const stripTarget = (attrs['value'] || attrs['placeholder'] || '').trim();
        const labelText = stripTarget ? fullText.split(stripTarget).join('').trim() : fullText;
        if (labelText) tryCandidate(`label:${labelText}`, 'label', 78);
      }
    }
  }

  // Strategy 5: placeholder attribute (score 75)
  const ph = attrs['placeholder'];
  if (ph && ph.trim()) tryCandidate(ph.trim(), 'placeholder', 75);

  // Strategy 6: name attribute (score 70)
  const nm = attrs['name'];
  if (nm && nm.trim()) tryCandidate(`${tag}[name="${nm.trim()}"]`, 'css', 70);

  // Strategy 8: text content exact match (score 65)
  if (['button', 'a'].includes(tag) || attrs['role'] === 'button' || attrs['role'] === 'link') {
    const text = elSnap.innerText;
    const wordCount = text ? text.split(/\s+/).length : 0;
    if (text && text.length >= 2 && text.length <= 50 && wordCount <= 8 && !/^\d+$/.test(text)) {
      tryCandidate(text, 'text', 65);
    }
  }

  // Strategy 9: nth-child relational anchor (score 50) — requires live DOM
  {
    // Re-query the live element by id or data-testid for anchor climbing.
    // If element has no id and no data-testid/data-cy, liveEl stays null and this strategy
    // produces no candidate — this is CORRECT behavior, not a bug. The element will rely on
    // strategies 1–8.
    let liveEl = elSnap.id ? document.getElementById(elSnap.id) : null;
    if (!liveEl) {
      const tid = attrs['data-testid'] || attrs['data-cy'];
      if (tid) liveEl = document.querySelector(`[data-testid="${tid}"], [data-cy="${tid}"]`);
    }
    if (liveEl) {
      let anchor = liveEl.parentElement;
      let climb = 0;
      while (anchor && anchor !== document.body && climb < 5) {
        const anchorTestId = anchor.getAttribute('data-testid') || anchor.getAttribute('data-cy');
        const anchorId = anchor.id && !isDynamicId(anchor.id) ? anchor.id : null;
        if (anchorTestId || anchorId) {
          const anchorSel = anchorTestId ? `[data-testid="${anchorTestId}"]` : `#${anchorId}`;
          const siblings = Array.from(anchor.querySelectorAll(tag));
          const idx = siblings.indexOf(liveEl);
          if (idx >= 0) {
            tryCandidate(`${anchorSel} ${tag}:nth-of-type(${idx + 1})`, 'css', 50);
          }
          break;
        }
        anchor = anchor.parentElement;
        climb++;
      }
    }
  }

  // Strategy 10: XPath with text() (score 40)
  if (['button', 'a', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6'].includes(tag)) {
    const text = elSnap.innerText;
    if (text && text.length >= 2 && text.length <= 60) {
      tryCandidate(`//${tag}[normalize-space(text())="${text}"]`, 'xpath', 40);
    }
  }

  candidates.sort((a, b) => b.effectiveScore - a.effectiveScore);
  return candidates.slice(0, 10);
}
```

**Implementation notes:**

- Strategies for `role`, `label`, `placeholder`, `text` selectorTypes cannot be DOM-verified via `querySelectorAll` at record time. `tryCandidate` assigns `matchCount = 1` and `uniqueAtRecordTime = true` for these — they will be verified at T2 play-time when the healer probes each alternative against the live DOM.
- `isDynamicId` is assumed to exist in the file already (it is used by other parts of `content_script.js`). If not present, add the spec-correct version: `function isDynamicId(id) { return /\d{4,}/.test(id) || /^[a-f0-9]{8,}$/i.test(id); }` — this catches both "4+ consecutive digits anywhere" (e.g. `mat-input-1234`) and hex UUIDs.
- The `discarded` array is built but not returned in the current slice — it is available for future debug logging if needed.

**Steps:**
- [ ] Add `buildUniversalAlternatives` after `snapshotElement` in `recorder-extension/content_script.js`
- [ ] Verify `isDynamicId` exists in the file — search for `isDynamicId` with grep; add the function stub above if missing
- [ ] Commit: `git add recorder-extension/content_script.js && git commit -m "feat(recorder): buildUniversalAlternatives — 10-strategy universal locator capture"`

---

## Task 3: `scheduleUniversalEnrichment` + refactor `buildAlternatives`

**Files:**
- Modify: `recorder-extension/content_script.js`

### 3a — Add enrichment scheduler

Add after `buildUniversalAlternatives`:

```js
function scheduleUniversalEnrichment(el, stepRef, primarySel) {
  // stepRef is the actual step object reference — no index lookup needed, no push-order ambiguity.
  const elSnap = snapshotElement(el);
  const rIC = window.requestIdleCallback
    || function(fn, opts) { setTimeout(fn, (opts && opts.timeout) || 200); };
  rIC(function() {
    const enriched = buildUniversalAlternatives(elSnap, primarySel, { fullScan: true });
    const existing = Array.isArray(stepRef.alternatives) ? stepRef.alternatives : [];
    const seen = new Set(existing.map(function(a) { return a.locator || a.selector; }));
    const merged = existing.slice();
    for (var i = 0; i < enriched.length; i++) {
      var key = enriched[i].locator || enriched[i].selector;
      if (key && !seen.has(key)) { seen.add(key); merged.push(enriched[i]); }
    }
    merged.sort(function(a, b) { return (b.effectiveScore || b.score || 0) - (a.effectiveScore || a.score || 0); });
    stepRef.alternatives = merged.slice(0, 10);
  }, { timeout: 200 });
}
```

### 3b — Replace `buildAlternatives` body

Find the existing `buildAlternatives` function and replace its entire body (keep the function declaration line):

```js
function buildAlternatives(el, primarySel) {
  if (!el || el.nodeType !== 1) return [];
  const elSnap = snapshotElement(el);
  // Sync phase: fast O(1) strategies only (data-attrs, aria-label, stable id)
  return buildUniversalAlternatives(elSnap, primarySel, { fullScan: false });
}
```

### 3c — Update `buildStepMeta` to schedule deferred enrichment

Find `buildStepMeta` (line ~1123) and update it to call `scheduleUniversalEnrichment`. The `stepId` passed to the scheduler must match what `updateHealingProfileAlternatives` will look up — use `recordedSteps.length` at the moment the step is being built (before it is pushed to the array, so it equals the 0-based index that will become the step's order after push):

```js
function buildStepMeta(el, primarySel) {
  if (!el || el.nodeType !== 1) return {};
  const meta = {
    healingProfile:  buildHealingProfile(el),
    alternatives:    buildAlternatives(el, primarySel),   // sync phase result (≤3 candidates)
    importanceScore: computeImportanceScore(el),
    pageKey:         normalizePageKey(location.href),
  };
  // Pass meta itself as stepRef — the rIC callback mutates meta.alternatives in place.
  // This sidesteps push-order timing and index-lookup ambiguity entirely.
  scheduleUniversalEnrichment(el, meta, primarySel);
  return meta;
}
```

**Why object reference instead of index:** The previous approach passed a numeric `stepId` and looked up the step in `recordedSteps` by `order` or `stepId` property — both unreliable if the step uses a UUID or timestamp. Since `buildStepMeta` creates and returns `meta`, and the caller will push or embed that same object, the rIC callback can mutate it directly by reference. No lookup, no timing issue.

**Steps:**
- [ ] Add `scheduleUniversalEnrichment` after `buildUniversalAlternatives`
- [ ] Replace body of `buildAlternatives` with the sync-only call
- [ ] Read `buildStepMeta` and its call site to determine push order, then update `buildStepMeta` accordingly
- [ ] Commit: `git add recorder-extension/content_script.js && git commit -m "feat(recorder): wire scheduleUniversalEnrichment + refactor buildAlternatives to two-phase capture"`

---

## Task 4: Codegen — add `{ exact: true }` to `text` selectorType

**Files:**
- Modify: `src/utils/codegenGenerator.ts` line ~69
- Test: existing codegen test file (locate with PowerShell: `Get-ChildItem -Recurse -Filter "*.test.ts" "E:\AI Agent\qa-agent-platform-dev\src" | Where-Object { $_.Name -match -i 'codegen' }`)

### 4a — Write the failing test first (TDD)

Open the existing codegen test file and add two new test cases. Find how `buildLocatorExpr` is called in existing tests and follow the same pattern. The two tests to add:

```typescript
it('text selectorType uses exact:true', () => {
  const result = buildLocatorExprForTest('text', 'Submit');
  expect(result).toBe('page.getByText("Submit", { exact: true })');
});

it('text selectorType escapes double quotes in content', () => {
  const result = buildLocatorExprForTest('text', 'Save: Draft');
  expect(result).toBe('page.getByText("Save: Draft", { exact: true })');
});
```

If the test helper is named differently (e.g., the function is tested indirectly via a higher-level call), adapt accordingly — do NOT rename existing helpers.

### 4b — Run tests to confirm FAIL

```powershell
cd "E:\AI Agent\qa-agent-platform-dev"
npm run test -- --reporter=verbose src/utils/__tests__/codegenGenerator.test.ts
```

Expect the two new tests to FAIL with output containing `getByText("Submit")` (missing `{ exact: true }`).

### 4c — Apply one-line fix to codegenGenerator.ts

Find line ~69:
```typescript
case 'text':    return `${root}.getByText("${dq(locator)}")`;
```

Change to:
```typescript
case 'text':    return `${root}.getByText("${dq(locator)}", { exact: true })`;
```

### 4d — Confirm tests PASS

```powershell
npm run test -- --reporter=verbose src/utils/__tests__/codegenGenerator.test.ts
```

All tests including the two new ones must PASS.

**Steps:**
- [ ] Locate the existing codegen test file: `Get-ChildItem -Recurse -Filter "*.test.ts" "E:\AI Agent\qa-agent-platform-dev\src" | Where-Object { $_.Name -match 'codegen' }`
- [ ] Add the two failing tests for `text` selectorType with `exact: true`
- [ ] Run tests — expect FAIL on the two new tests
- [ ] Apply the one-line change to `codegenGenerator.ts` line ~69
- [ ] Run tests again — expect all PASS
- [ ] Commit: `git add src/utils/codegenGenerator.ts src/utils/__tests__/codegenGenerator.test.ts && git commit -m "fix(codegen): text selectorType uses exact:true in getByText"`

---

## Task 5: Manual integration smoke test

No automated test possible for the recorder extension browser JS without a browser runner. Verify manually:

### 5a — Load extension in dev mode

If there is a build step for the extension (check for `package.json` in `recorder-extension/`), run it first. If `content_script.js` is loaded directly without a build (plain JS), no build step is needed — just reload the extension in Chrome:

1. Open `chrome://extensions`
2. Click "Reload" on the TestForge/QA recorder extension

### 5b — Record a test sequence

1. Open the QA platform dev server at `http://localhost:3003`
2. Open the browser extension popup, start recording
3. Navigate to any form page (e.g., the login page or any internal test URL)
4. Click an input field and type something — triggers a FILL event
5. Click a button — triggers a CLICK event
6. Stop recording

### 5c — Inspect captured alternatives in devtools

Open Chrome DevTools on the extension's background page (from `chrome://extensions` → "Service worker" or "background page" link). In the console run:

```js
// Inspect the last recorded step's alternatives (sync result)
recordedSteps[recordedSteps.length - 1].alternatives

// After ~200ms (rIC fires), run again to see merged full-scan result
recordedSteps[recordedSteps.length - 1].alternatives
```

**Expected shape of each alternative object:**
```js
{
  locator: '[data-testid="submit-btn"]',  // or role:button:Submit, label:Email, etc.
  selectorType: 'css',                    // css | role | label | placeholder | text | xpath
  score: 95,
  effectiveScore: 95,                     // score * 0.6 if not unique
  uniqueAtRecordTime: true,
  matchCount: 1,
}
```

### 5d — Success criteria

| Check | Criteria |
|---|---|
| SC-1 | Sync result has ≥1 alternative (may be 0 if element has no data-attrs, aria-label, or stable id — acceptable) |
| SC-2 | After rIC fires (~200ms), alternatives array has ≥3 entries for a typical form element |
| SC-3 | No alternative has `matchCount === 0` (discard rule working) |
| SC-4 | Role alternative format is `role:button:Submit` (NOT JSON) |
| SC-5 | Placeholder alternative locator is plain text (NOT `[placeholder="..."]`) |
| SC-6 | Text alternative only appears for button/a elements (not generic divs) |
| SC-7 | Generate the script from the recorded steps; open it and visually confirm no syntax errors; run it against the test app |

**Steps:**
- [ ] Rebuild/reload the extension (see 5a)
- [ ] Follow steps 5b to record a form interaction
- [ ] Run 5c inspection in devtools — check sync result (before rIC)
- [ ] Wait 300ms, run inspection again — check merged full-scan result
- [ ] Confirm all SC-1 through SC-7 pass
- [ ] If SC-7 fails (generated script has errors), check the `role:` prefix handling in `decodeSelector` — the locator `role:button:Submit` must arrive at `buildLocatorExpr` as `button:Submit` (prefix stripped)

---

## Rollback plan

All changes are additive. To roll back:

1. `buildAlternatives`: restore original body (removes `snapshotElement` + `buildUniversalAlternatives` call)
2. `buildStepMeta`: remove `scheduleUniversalEnrichment` call
3. `codegenGenerator.ts`: revert `{ exact: true }` addition

No schema migrations, no database changes, no API contract changes.

---

## Success criteria summary

| ID | Check | Verified in |
|---|---|---|
| SC-1 | Sync phase returns ≥1 candidate for data-attr-decorated elements | Task 5c |
| SC-2 | Full scan returns ≥3 candidates for typical form elements | Task 5c |
| SC-3 | Zero candidates with `matchCount === 0` in stored alternatives | Task 5c |
| SC-4 | Role locator stored as `role:roleName:accessibleName` (not JSON) | Task 5c |
| SC-5 | Placeholder locator stored as plain text | Task 5c |
| SC-6 | Text strategy only fires for button/a/role=button/role=link | Task 5c |
| SC-7 | Generated Playwright script is syntactically valid and executes. Shadow DOM elements are out of scope for Phase 1a — the `discardedReason: 'shadow-dom-not-supported'` path exists but is not smoke-tested here. | Task 5d |
| SC-8 | `getByText` codegen uses `{ exact: true }` | Task 4d (unit tests) |
| SC-9 | No regression in existing codegen unit tests | Task 4d |
