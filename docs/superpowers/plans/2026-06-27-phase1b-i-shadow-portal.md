# Phase 1b-i — Shadow DOM Piercing + Portal Scoping: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Extend `buildUniversalAlternatives()` so that elements rendered inside shadow DOM roots and overlay portal containers (PrimeNG, Angular CDK, Material, Ant Design) produce verified, playback-safe locator alternatives instead of being discarded. Shadow-hosted elements get `shadow-css` candidates using Playwright's chained `.locator()` pattern. Portal-scoped elements get CSS candidates prefixed with the portal container selector to avoid false matches against trigger elements on the main page.

**Architecture:** Purely additive enrichment of Phase 1a — `bestSelector()`, `buildAlternatives()`, `scheduleUniversalEnrichment()`, and the self-healing engine are untouched. Three new helper functions (`bestStableHostSelector`, `countMatchesShadow`, plus the `PORTAL_CONTAINER_SELECTORS` constant) are added to the content script. `snapshotElement` gains two new fields. `tryCandidate` gains a `shadow-css` branch. `buildUniversalAlternatives` gains scoping helpers that wrap existing CSS candidate sites without changing their strategy logic. On the TypeScript side, a new `shadow-css` selectorType flows through `mapSelectorType` → `buildLocatorExpr` to produce the correct chained `.locator()` codegen.

**Tech Stack:** Vanilla JS (browser extension content script), TypeScript (server-side), Vitest (unit tests)

---

## Architecture Reference

### Locator format contracts — Phase 1b-i additions

| selectorType | locator format stored | codegen result |
|---|---|---|
| `shadow-css` | `hostSelector >>> innerSelector` (e.g. `my-widget >>> [data-testid="submit-btn"]`) | `page.locator("my-widget").locator("[data-testid=\"submit-btn\"]")` |

All Phase 1a contracts remain unchanged. The `shadow-css` type is the only addition.

### Files to change

| File | Change type |
|---|---|
| `recorder-extension/content_script.js` | Add 3 helpers + extend `snapshotElement` + extend `tryCandidate` + extend `buildUniversalAlternatives` |
| `src/utils/recorderParser.ts` | Add `'shadow-css': 'shadow-css'` to `mapSelectorType` map (~line 292) |
| `src/utils/codegenGenerator.ts` | Add `case 'shadow-css':` to `buildLocatorExpr` switch (between lines 105-106) |
| `src/utils/__tests__/rfNodeLocator.test.ts` | Add 2 new unit tests (TDD — write before implementation) |
| `docs/superpowers/tests/2026-06-27-phase1a-smoke-test.md` | Update SC-8, add SC-9 |

### Files confirmed NOT changed

- `src/healing/healingEngine.ts` — The healer probes `alternatives[]` entries at play-time using the `locator` string. A `shadow-css` alternative with `locator: "my-widget >>> [data-testid='btn']"` is replayed via `buildLocatorExpr`, which produces the chained `.locator()` chain. No healer changes needed.
- `src/utils/recorderParser.ts` — Only the `mapSelectorType` map object needs `'shadow-css': 'shadow-css'`. No other parser logic changes.
- `buildAlternatives()` — unchanged; delegates to `buildUniversalAlternatives` (Phase 1a).
- `scheduleUniversalEnrichment()` — unchanged; still mutates `stepRef.alternatives` in place.

---

## Task 1: Extend snapshotElement + add helpers in content_script.js

**Files:**
- Modify: `recorder-extension/content_script.js`

No unit tests for this task — the new snapshot fields are exercised in Task 2 when candidate generation actually uses them. Verification is via the Phase 1b-i smoke test (SC-8, SC-9).

### Step-by-step

- [ ] Add two `PORTAL_CONTAINER_SELECTORS` constants immediately before `isShadowHosted` (before line 563). Keep the list as an array and derive the `closest()` argument as a separate string — avoids a fragile `join/split` round-trip where a future grouped selector (e.g. `.a, .b`) would corrupt the split. Note: `.mat-option` (individual option element) is intentionally absent — scoping to a single option is too narrow; `.mat-option-list` (the panel) is the correct container:

```js
var PORTAL_CONTAINER_SELECTORS = [
  '.p-dropdown-panel',
  '.p-overlay-panel',
  '.p-connected-overlay',
  '.p-multiselect-panel',
  '.p-autocomplete-panel',
  '.p-tieredmenu',
  '.p-menu',
  '.p-contextmenu',
  '.cdk-overlay-container',
  '.cdk-overlay-pane',
  '.mat-autocomplete-panel',
  '.mat-select-panel',
  '.mat-menu-content',
  '.mat-option-list',
  '.ant-select-dropdown',
  '.ant-dropdown',
  '.ng-dropdown-panel',
];
var PORTAL_CONTAINER_SELECTOR_STR = PORTAL_CONTAINER_SELECTORS.join(', ');
```

- [ ] Add `bestStableHostSelector(host)` immediately after the closing `}` of `isShadowHosted` (after line 571). This function produces a short, stable CSS selector for the shadow host element. Returns `null` when only the tag name is available — a bare tag name like `div` would match every `<div>`'s shadow root via `countMatchesShadow`, generating a false uniqueness signal. The function lives outside `buildUniversalAlternatives` so it uses its own inline escaping (same logic as `cssAttrVal`, but `cssAttrVal` is a nested function inside `buildUniversalAlternatives` and is not in scope here):

```js
function bestStableHostSelector(host) {
  var dt = host.getAttribute && host.getAttribute('data-testid');
  if (dt) return '[data-testid="' + dt.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"]';
  if (host.id && !isDynamicId(host.id)) return '#' + host.id;
  return null; // tagName alone is ambiguous — caller treats null as "no stable host" → discard
}
```

**Why null instead of tagName:** `countMatchesShadow('div', innerSelector)` queries the shadow root of every `<div>` on the page. For common tags this almost certainly returns a non-zero count that incorrectly passes `tryCandidate`, storing a junk candidate with `uniqueAtRecordTime: false`. Returning `null` ensures the element follows the `shadow-dom-not-supported` discard path, which is the safe choice for Phase 1b-i. Custom element tags (e.g. `my-widget`) would be stable, but detecting whether a tag is a custom element is a separate complexity deferred to Phase 1c.

- [ ] Add `countMatchesShadow(hostSelector, innerSelector)` immediately after `bestStableHostSelector`. This is the shadow-piercing equivalent of `document.querySelectorAll(locator).length` — it counts how many elements matching `innerSelector` exist inside the shadow roots of all elements matching `hostSelector`:

```js
function countMatchesShadow(hostSelector, innerSelector) {
  try {
    var hosts = Array.from(document.querySelectorAll(hostSelector));
    var total = 0;
    for (var i = 0; i < hosts.length; i++) {
      if (hosts[i].shadowRoot) {
        total += hosts[i].shadowRoot.querySelectorAll(innerSelector).length;
      }
    }
    return total;
  } catch (e) { return 0; }
}
```

- [ ] Replace the existing `snapshotElement` function body (currently lines 574-584) with the extended version that captures `shadowHostSelector` and `portalContainer`. The indexed `for` loop over `el.attributes` is used throughout the file (var-style), so this is consistent with the surrounding codebase:

```js
function snapshotElement(el) {
  var attrs = {};
  for (var i = 0; i < el.attributes.length; i++) {
    attrs[el.attributes[i].name] = el.attributes[i].value;
  }
  var shadowHosted = isShadowHosted(el);
  var shadowHostSelector = null;
  if (shadowHosted) {
    var node = el.parentNode;
    while (node) {
      if (node instanceof ShadowRoot) { shadowHostSelector = bestStableHostSelector(node.host); break; }
      node = node.parentNode;
    }
  }
  var portalEl = el.closest && el.closest(PORTAL_CONTAINER_SELECTOR_STR);
  var portalContainer = null;
  if (portalEl) {
    for (var j = 0; j < PORTAL_CONTAINER_SELECTORS.length; j++) {
      try { if (portalEl.matches(PORTAL_CONTAINER_SELECTORS[j])) { portalContainer = PORTAL_CONTAINER_SELECTORS[j]; break; } } catch (e) {}
    }
  }
  return {
    tag:                el.tagName.toLowerCase(),
    id:                 el.id || null,
    innerText:          (el.innerText || el.textContent || '').trim().replace(/\s+/g, ' '),
    attrs:              attrs,
    shadowHosted:       shadowHosted,
    shadowHostSelector: shadowHostSelector,
    portalContainer:    portalContainer,
  };
}
```

**Why `PORTAL_CONTAINER_SELECTOR_STR` for `closest()`:** `closest()` accepts a comma-separated selector string and walks up the DOM tree — standard and cross-browser. The separate `_STR` variable avoids re-joining on every event.

**Why iterate `PORTAL_CONTAINER_SELECTORS` array for `matches()`:** We need to know *which* individual selector matched so we can store it in `portalContainer`. Iterating the array directly (no split) is safe regardless of what future entries contain.

- [ ] Commit:

```bash
git add recorder-extension/content_script.js
git commit -m "feat(recorder): extend snapshotElement with shadowHostSelector + portalContainer; add helpers"
```

---

## Task 2: Extend tryCandidate + buildUniversalAlternatives (shadow-piercing + portal paths)

**Files:**
- Modify: `recorder-extension/content_script.js`

No automated tests for content script browser JS. SC-8 and SC-9 from the updated smoke test document (Task 4) are verified by manual test.

### Step-by-step

- [ ] Replace the `try { ... } catch` block inside `tryCandidate` (currently lines 605-620) with the extended version that handles `shadow-css`. The `shadow-css` branch parses the `hostSelector >>> innerSelector` format and delegates to `countMatchesShadow`:

```js
var matchCount = 0;
try {
  if (selectorType === 'shadow-css') {
    var sepIdx = locator.indexOf(' >>> ');
    if (sepIdx !== -1) {
      matchCount = countMatchesShadow(locator.slice(0, sepIdx), locator.slice(sepIdx + 5));
    }
    // sepIdx === -1 means malformed locator → matchCount stays 0 → discarded below
  } else if (selectorType === 'xpath') {
    matchCount = document.evaluate(
      locator, document, null,
      XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null
    ).snapshotLength;
  } else if (selectorType === 'role' || selectorType === 'label' ||
             selectorType === 'placeholder' || selectorType === 'text') {
    matchCount = 1;
  } else {
    matchCount = document.querySelectorAll(locator).length;
  }
} catch (e) { matchCount = 0; }
```

- [ ] Update the `discardedReason` value on the push-to-discarded line (currently: `elSnap.shadowHosted ? 'shadow-dom-not-supported' : 'match-count-zero'`). After Phase 1b-i, shadow-hosted elements that produce valid `shadow-css` candidates will pass `tryCandidate` — only those whose host is not reachable (e.g. the `tagName.toLowerCase()` fallback produces an ambiguous generic selector with zero shadow matches) will be discarded:

```js
discardedReason: (selectorType === 'shadow-css') ? 'shadow-host-not-reachable' : (elSnap.shadowHosted ? 'shadow-dom-not-supported' : 'match-count-zero'),
```

- [ ] Add the shadow/portal scoping helpers block at the top of `buildUniversalAlternatives`, immediately after the `discarded` array initialization (after line 593, before Strategy 1). Place these declarations **directly at function scope** — not inside any `if`, `while`, or block statement — to ensure deterministic hoisting in non-strict ES5 mode (the content script uses `var`):

> **cssAttrVal availability:** `cssAttrVal` is a nested function already defined at line 594 inside `buildUniversalAlternatives`. `scopedCssLocator` is also inside `buildUniversalAlternatives`, so it can call `cssAttrVal` freely. `bestStableHostSelector` (Task 1) is outside `buildUniversalAlternatives`, which is why it uses its own inline escaping.

```js
// ── Shadow DOM piercing path (Phase 1b-i) ─────────────────────────────────────
// When element is shadow-hosted, all CSS strategies produce shadow-css candidates
// using the shadow host selector as the outer scope.
var shadowHost = elSnap.shadowHostSelector || null;

// ── Portal scoping path (Phase 1b-i) ──────────────────────────────────────────
// When element is inside a known overlay container, prefix every CSS candidate
// with the portal container selector to avoid false matches against the trigger
// element on the main page.
var portalScope = elSnap.portalContainer || null;

// Helper: build the final locator string for a CSS-derived inner selector.
// If shadow-hosted: wrap as shadow-css "hostSelector >>> innerSelector".
// If portal-scoped: prefix with container selector.
// If neither: return innerSelector as-is (existing Phase 1a behaviour).
function scopedCssLocator(innerSelector) {
  if (shadowHost) return shadowHost + ' >>> ' + innerSelector;
  if (portalScope) return portalScope + ' ' + innerSelector;
  return innerSelector;
}
function scopedCssType() {
  return shadowHost ? 'shadow-css' : 'css';
}
```

- [ ] Update every CSS candidate construction site in `buildUniversalAlternatives` to call `scopedCssLocator` + `scopedCssType`. Non-CSS strategies (role, label, placeholder, text) are NOT wrapped — they stay as-is because Playwright's `getByRole`, `getByLabel`, etc. APIs do not support shadow-piercing via a host prefix. Only CSS-derived candidates are scoped.

  **Strategy 1 — data-testid (and other data-* attrs):**
  ```js
  // Before:
  tryCandidate('[' + attr + '="' + cssAttrVal(val.trim()) + '"]', 'css', 95);
  // After:
  tryCandidate(scopedCssLocator('[' + attr + '="' + cssAttrVal(val.trim()) + '"]'), scopedCssType(), 95);
  ```

  **Strategy 2 — aria-label CSS:**
  ```js
  // Before:
  tryCandidate('[aria-label="' + cssAttrVal(ariaLabel) + '"]', 'css', 88);
  // After:
  tryCandidate(scopedCssLocator('[aria-label="' + cssAttrVal(ariaLabel) + '"]'), scopedCssType(), 88);
  ```

  **Strategy 5 — stable id (#id):**
  ```js
  // Before:
  tryCandidate('#' + elSnap.id, 'css', 80);
  // After:
  tryCandidate(scopedCssLocator('#' + elSnap.id), scopedCssType(), 80);
  ```

  **Strategy 6 — placeholder CSS:**
  ```js
  // Before:
  tryCandidate('[placeholder="' + cssAttrVal(ph) + '"]', 'css', 75);
  // After:
  tryCandidate(scopedCssLocator('[placeholder="' + cssAttrVal(ph) + '"]'), scopedCssType(), 75);
  ```

  **Strategy 7 — name attribute:**
  ```js
  // Before:
  tryCandidate('[name="' + cssAttrVal(nm) + '"]', 'css', 70);
  // After:
  tryCandidate(scopedCssLocator('[name="' + cssAttrVal(nm) + '"]'), scopedCssType(), 70);
  ```

  **Strategy 9 — nth-of-type anchor:**
  ```js
  // Before:
  tryCandidate(tag + ':nth-of-type(' + idx + ')', 'css', 50);
  // After:
  tryCandidate(scopedCssLocator(tag + ':nth-of-type(' + idx + ')'), scopedCssType(), 50);
  ```

  > **Shadow DOM limitation in Strategy 9:** Strategy 9 re-queries the live element via `document.getElementById(elSnap.id)` and `document.querySelector(...)` to find a positional anchor. These standard DOM APIs do not pierce shadow roots. For shadow-hosted elements, the live element re-query returns `null`, so Strategy 9 produces no candidate — `tryCandidate` is never called for that element. This is correct and expected behaviour for Phase 1b-i. Do NOT attempt to fix this by querying the shadow root directly: the correct shadow root to query is not known at this point in the code without information from `snapshotElement`. Shadow-aware positional anchoring is deferred to Phase 1c.

  **Strategy 10 — XPath:** Already handled by the `selectorType === 'xpath'` branch. No change needed — XPath cannot be shadow-pierced via a host prefix.

  **Strategies 3 (role), 4 (label/for), 8 (text):** Use non-CSS selectorTypes. NOT wrapped. Stay as-is.

- [ ] Commit:

```bash
git add recorder-extension/content_script.js
git commit -m "feat(recorder): shadow-piercing + portal-scoped candidate paths in buildUniversalAlternatives"
```

---

## Task 3: Add shadow-css to recorderParser.ts + codegen (TDD)

**Files:**
- Modify: `src/utils/__tests__/rfNodeLocator.test.ts` (add 2 tests — write FIRST)
- Modify: `src/utils/codegenGenerator.ts` (add `case 'shadow-css':`)
- Modify: `src/utils/recorderParser.ts` (add `'shadow-css': 'shadow-css'` to map)

### 3a — Write failing tests first

- [ ] Open `src/utils/__tests__/rfNodeLocator.test.ts` and add three new `it` blocks at the end of the existing test suite.

> **dq escaping contract** (verify before running): `dq` is `s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')`. A `"` in the input becomes `\"` in the output (a literal backslash followed by a quote). In a TypeScript single-quoted string literal, a literal backslash is written as `\\`, so `\"` is written as `\\"`. The expected value below is correct for this `dq` implementation. The third test below pins this contract explicitly.

```typescript
it('shadow-css locatorType emits chained locator form', () => {
  // dq('[data-testid="submit-btn"]') → '[data-testid=\"submit-btn\"]' (backslash + quote)
  // In TS single-quoted string: \" is written as \\"
  const result = buildLocatorExpr('shadow-css', 'my-widget >>> [data-testid="submit-btn"]');
  expect(result).toBe('page.locator("my-widget").locator("[data-testid=\\"submit-btn\\"]")');
});

it('shadow-css with malformed locator (no >>>) falls back to plain css', () => {
  const result = buildLocatorExpr('shadow-css', 'my-widget-broken');
  expect(result).toBe('page.locator("my-widget-broken")');
});

it('dq helper escapes double-quotes as backslash-quote (contract for shadow-css tests)', () => {
  // This test pins the escaping contract that the shadow-css tests above depend on.
  // dq is defined inside buildLocatorExpr — test it via a known output.
  const result = buildLocatorExpr('css', '[data-testid="btn"]');
  expect(result).toBe('page.locator("[data-testid=\\"btn\\"]")');
});
```

### 3b — Run tests to confirm FAIL

- [ ] Run the test file to verify both new tests fail before the implementation:

```bash
npx vitest run src/utils/__tests__/rfNodeLocator.test.ts
```

Expected output: 2 failing tests. The current `buildLocatorExpr` has no `shadow-css` case, so it falls to `default:` which produces `page.locator("my-widget >>> [data-testid=\"submit-btn\"]")` — the locator is not split into a chained form.

### 3c — Add case 'shadow-css' to codegenGenerator.ts

- [ ] Open `src/utils/codegenGenerator.ts`. Find `case 'last':` at line 105 and insert the new case between it and `default:` at line 106:

```typescript
case 'shadow-css': {
  const sepIdx = locator.indexOf(' >>> ');
  if (sepIdx === -1) {
    return `${root}.locator("${dq(locator)}")`;
  }
  const host  = locator.slice(0, sepIdx);
  const inner = locator.slice(sepIdx + 5);
  return `${root}.locator("${dq(host)}").locator("${dq(inner)}")`;
}
```

**Why chained `.locator()`:** Playwright's shadow-piercing syntax uses `.locator("host").locator("inner")` rather than the `>>>` CSS combinator (which is not a standard Playwright API). The `>>>` separator is an internal storage format only — it never reaches the generated spec file.

### 3d — Add 'shadow-css' to mapSelectorType in recorderParser.ts

- [ ] Open `src/utils/recorderParser.ts`. Locate the `mapSelectorType` function at line 290 and find the map object. After the `'last': 'last',` entry (the last entry before the closing `}`), add:

```typescript
'shadow-css': 'shadow-css',
```

The fallback is `map[raw] ?? 'css'` — without this entry, a `shadow-css` selectorType arriving from the recorder would be silently coerced to `css`, generating a plain `.locator("hostSelector >>> innerSelector")` that Playwright cannot execute correctly.

- [ ] Check `src/types/` for the `selectorType` union type. If it is a string union (e.g. `'css' | 'xpath' | ... | 'last'`), add `| 'shadow-css'` to it. If it is typed as `string`, no change is needed. Search:

```bash
grep -r "selectorType" src/types/ --include="*.ts" -l
```

### 3e — Run tests to confirm PASS

- [ ] Run the test file again — both new tests must now pass:

```bash
npx vitest run src/utils/__tests__/rfNodeLocator.test.ts
```

Expected: all tests pass including the 2 new ones.

- [ ] Run the full test suite to verify no regressions:

```bash
npx vitest run
```

Expected: 0 failures.

### 3f — Commit

- [ ] Commit all three changed files together:

```bash
git add src/utils/__tests__/rfNodeLocator.test.ts src/utils/codegenGenerator.ts src/utils/recorderParser.ts
git commit -m "feat: add shadow-css selectorType to mapSelectorType and buildLocatorExpr codegen"
```

---

## Task 4: Update smoke test document + self-review

**Files:**
- Modify: `docs/superpowers/tests/2026-06-27-phase1a-smoke-test.md`

### Step-by-step

- [ ] Update SC-8 in the success criteria table. The current text says shadow DOM elements are discarded with `discardedReason: 'shadow-dom-not-supported'`. After Phase 1b-i, shadow-hosted elements with a stable host selector produce `shadow-css` candidates and must NOT be discarded. Replace the SC-8 row:

```markdown
| SC-8 | Shadow DOM elements (if any on test page) | Produce ≥1 `shadow-css` candidate in `alternatives[]` with `selectorType: 'shadow-css'` and `locator` matching `hostSelector >>> innerSelector` pattern. Elements with no stable host selector are discarded with `discardedReason: 'shadow-host-not-reachable'`. |
```

- [ ] Add SC-9 immediately after SC-8 for portal container scoping:

```markdown
| SC-9 | PrimeNG dropdown option (if accessible) | Alternatives contain portal-scoped CSS candidates: `locator` starts with `.p-dropdown-panel `. At least one candidate has `uniqueAtRecordTime: true`. |
```

- [ ] Update the Notes section. Remove the line that says *"Shadow DOM elements are out of scope for Phase 1a"* and add a note that shadow DOM piercing is now handled by Phase 1b-i. The existing note about deferred rIC and `scheduleUniversalEnrichment` remains unchanged.

- [ ] Commit:

```bash
git add docs/superpowers/tests/2026-06-27-phase1a-smoke-test.md
git commit -m "docs: update smoke test SC-8 + add SC-9 for Phase 1b-i shadow/portal coverage"
```

---

## Rollback plan

All changes are additive. To roll back:

1. `content_script.js`: Remove `PORTAL_CONTAINER_SELECTORS` + `PORTAL_CONTAINER_SELECTOR_STR`, `bestStableHostSelector`, `countMatchesShadow`. Revert `snapshotElement` to Phase 1a version (remove `shadowHostSelector` and `portalContainer` fields). **Also revert `buildUniversalAlternatives`** to remove `elSnap.shadowHostSelector` and `elSnap.portalContainer` references — if `snapshotElement` is reverted but `buildUniversalAlternatives` still reads those fields, it will read `undefined` silently (no throw, but `shadowHost` and `portalScope` will be falsy — harmless in practice, but misleading). Revert `tryCandidate` match-count block (remove `shadow-css` branch and revert `discardedReason`). Remove `scopedCssLocator`/`scopedCssType` helpers and revert all six candidate construction sites back to `'css'` type with plain inner selector.
2. `codegenGenerator.ts`: Remove `case 'shadow-css':` block.
3. `recorderParser.ts`: Remove `'shadow-css': 'shadow-css'` entry.
4. Test file: Remove the 2 new `it` blocks.
5. Smoke test doc: Revert SC-8, remove SC-9.

No schema migrations, no database changes, no API contract changes. No server-side behavioral change — `buildLocatorExpr` is only called during code generation, not during self-healing execution.

---

## Success criteria summary

| ID | Check | Verified in |
|---|---|---|
| SC-1 | Shadow-hosted element with stable host produces ≥1 `shadow-css` candidate | Task 2 (manual smoke) |
| SC-2 | `shadow-css` candidate locator format is `hostSelector >>> innerSelector` | Task 2 (manual smoke) |
| SC-3 | Portal-scoped element candidates have `locator` prefixed with the matched portal container selector (e.g. `.p-dropdown-panel [aria-label="..."]`) | Task 2 (manual smoke) |
| SC-4 | Elements with no stable shadow host selector are discarded with `shadow-host-not-reachable` | Task 2 (manual smoke) |
| SC-5 | `buildLocatorExpr('shadow-css', 'my-widget >>> [data-testid="btn"]')` → chained `.locator()` form | Task 3e (unit test) |
| SC-6 | Malformed `shadow-css` locator (no `>>>`) falls back to plain `page.locator(...)` | Task 3e (unit test) |
| SC-7 | `mapSelectorType('shadow-css')` returns `'shadow-css'` (not coerced to `'css'`) | Task 3e (full suite run) |
| SC-8 | No regression in existing Phase 1a unit tests | Task 3e (full suite run) |
| SC-9 | Generated spec for a shadow-hosted element uses chained `.locator().locator()` syntax — no `>>>` in output | Task 3e (unit test SC-5) |
