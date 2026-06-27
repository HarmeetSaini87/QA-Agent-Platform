# Phase 1b-i: Shadow DOM Piercing & Portal-Scoped Locator Generation

**Date:** 2026-06-27
**Scope:** `recorder-extension/content_script.js` only (plus two one-line additions in `recorderParser.ts` and `codegenGenerator.ts`)
**Depends on:** Phase 1a (universal capture core) — complete
**Next phase:** Phase 1b-ii (healer DOM scanner shadow piercing)

---

## Section 1 — Problem Statement

Phase 1a delivered universal event capture and the `buildUniversalAlternatives` pipeline. Two structural gaps remain for shadow DOM and portal-hosted elements.

### Gap 1 — Shadow DOM candidates always discarded

`buildUniversalAlternatives` verifies every candidate by calling `document.querySelectorAll(locator)` to measure `matchCount`. The standard DOM API cannot pierce shadow boundaries. For any element where `elSnap.shadowHosted === true`, every candidate returns `matchCount = 0` and is tagged `discardedReason: 'shadow-dom-not-supported'`.

**Consequence:** `alternatives[]` is empty for all shadow-hosted elements. The healer has zero fallbacks and always escalates to T3/T4 (AI re-identification), incurring latency and cost on every heal cycle for shadow-DOM-heavy applications (web components, PrimeNG, Ionic, Lit, etc.).

### Gap 2 — Portal-hosted elements produce non-unique locators

Body-appended overlay containers (PrimeNG `.p-dropdown-panel`, Angular CDK `.cdk-overlay-container`, Material `.mat-option`, etc.) exist in the main `document`. `querySelectorAll` finds them — but the same attribute selector (e.g., `[aria-label="Option A"]`) frequently also matches the dropdown trigger button on the main page.

**Consequence:** `matchCount > 1`, `uniqueAtRecordTime: false`, 0.6 uniqueness-penalty applied to the candidate score. The stored alternatives are weak; the healer has low confidence and may select wrong elements during replay on pages where the trigger and the overlay option share labels.

---

## Section 2 — Architecture: Two Additive Extensions

Phase 1b-i adds two new capabilities to the existing Phase 1a foundation. Both are **additive** — `buildUniversalAlternatives` and `snapshotElement` are extended, nothing is replaced. The primary locator path (`bestSelector` and all framework branches) is untouched.

### 2.1 — snapshotElement extensions

Two new fields are added to the element snapshot, captured **synchronously** while the element is live (before potential detachment during SPA re-render):

```js
// Extended snapshotElement shape — Phase 1b-i additions
{
  tag,                  // existing
  id,                   // existing
  innerText,            // existing
  attrs,                // existing
  shadowHosted,         // existing (boolean)
  shadowHostSelector,   // NEW: null | string — stable CSS selector of outermost shadow host
  portalContainer,      // NEW: null | string — matched portal selector class, or null
}
```

**`shadowHostSelector` derivation:**

Walk `el.parentNode` upward until a `ShadowRoot` is encountered. The `ShadowRoot.host` property yields the shadow host element. Apply `bestStableHostSelector(host)`, which tries selectors in priority order:

1. `[data-testid="<value>"]` — from the host element's `data-testid` attribute, if present
2. `#<id>` — if the host's `id` is non-empty and `isDynamicId(id)` returns `false`
3. `host.tagName.toLowerCase()` — custom element tag names (e.g., `my-widget`, `user-card`) are by definition non-standard and serve as an adequate host scope

For **nested shadow DOM** (a shadow root inside another shadow root), use the **outermost** shadow host — the one directly under the regular document DOM tree. Multi-level nesting traversal is deferred to Phase 1c.

If no shadow host is found (element is not shadow-hosted), `shadowHostSelector` is `null`.

**`portalContainer` derivation:**

Call `el.closest(PORTAL_CONTAINER_SELECTORS)` synchronously. If a match is found, store the matched selector string (e.g., `'.p-dropdown-panel'`). If no match, store `null`.

The known-overlay allowlist (Option A, static):

```js
const PORTAL_CONTAINER_SELECTORS = [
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
  '.mat-option',
  '.ant-select-dropdown',
  '.ant-dropdown',
  '.ng-dropdown-panel',
].join(', ');
```

`portalContainer` stores the matched selector class string (e.g., `'.p-dropdown-panel'`), not an element reference. Element references cannot survive across asynchronous boundaries.

### 2.2 — buildUniversalAlternatives: shadow-piercing path

**Trigger condition:** `elSnap.shadowHosted === true` AND `elSnap.shadowHostSelector !== null`

**Current behaviour (Phase 1a):** Candidates are built as plain CSS selectors (e.g., `[aria-label="Submit"]`) and verified via `document.querySelectorAll`. Returns 0. Candidate discarded.

**Phase 1b-i behaviour:** For each inner attribute-derived selector that would have been generated (data-testid, aria-label, id, role+text, etc.), build a `shadow-css` candidate instead:

```js
// Shadow-piercing candidate construction
{
  locator:      `${elSnap.shadowHostSelector} >>> ${innerSelector}`,
  selectorType: 'shadow-css',
  matchCount:   countMatchesShadow(elSnap.shadowHostSelector, innerSelector),  // real count
  uniqueAtRecordTime: matchCount === 1,
}
```

The separator ` >>> ` (space-triple-chevron-space) is unambiguous — it cannot appear in valid CSS selectors or attribute values.

### 2.3 — buildUniversalAlternatives: portal-scoped path

**Trigger condition:** `elSnap.portalContainer !== null`

**Current behaviour (Phase 1a):** CSS candidates are built as bare attribute selectors (e.g., `[aria-label="Option A"]`). `querySelectorAll` finds both the overlay option AND the trigger button on the main page → `matchCount > 1` → `uniqueAtRecordTime: false`.

**Phase 1b-i behaviour:** Prepend the portal container selector to every CSS candidate:

```js
// Portal-scoped candidate construction
locator = `${elSnap.portalContainer} ${innerSelector}`;
// e.g.: '.p-dropdown-panel [aria-label="Option A"]'
```

Standard `document.querySelectorAll` is used for verification — portal elements ARE in the main document, so no special traversal is needed. The scoped selector naturally excludes the trigger button from the match count.

---

## Section 3 — Shadow-Piercing Uniqueness Verification

Standard `document.querySelectorAll` cannot verify shadow-hosted candidates. The following helper is added to `content_script.js`:

```js
/**
 * Count elements matching innerSelector within all shadow roots
 * attached to elements matching hostSelector.
 * Phase 1b-i: handles one level of shadow nesting only.
 * Multi-level nesting deferred to Phase 1c.
 *
 * @param {string} hostSelector - CSS selector for the shadow host element(s)
 * @param {string} innerSelector - CSS selector to evaluate inside each shadow root
 * @returns {number} total match count across all matching shadow roots
 */
function countMatchesShadow(hostSelector, innerSelector) {
  try {
    const hosts = Array.from(document.querySelectorAll(hostSelector));
    let total = 0;
    for (const host of hosts) {
      if (host.shadowRoot) {
        total += host.shadowRoot.querySelectorAll(innerSelector).length;
      }
    }
    return total;
  } catch {
    return 0;
  }
}
```

This function is called inside the existing `tryCandidate` helper when `selectorType === 'shadow-css'`:

```js
// Inside tryCandidate — shadow-css branch
if (selectorType === 'shadow-css') {
  const sepIdx = locator.indexOf(' >>> ');
  if (sepIdx !== -1) {
    const hostSel  = locator.slice(0, sepIdx);
    const innerSel = locator.slice(sepIdx + 5);
    matchCount = countMatchesShadow(hostSel, innerSel);
  } else {
    matchCount = 0; // malformed — discard
  }
} else {
  // existing querySelectorAll path
  matchCount = document.querySelectorAll(locator).length;
}
```

Shadow candidates now receive **real uniqueness verification** rather than the previous hardcoded-zero (discarded) result.

**Nested shadow DOM limitation:** If the shadow host itself lives inside another shadow root, `document.querySelectorAll(hostSelector)` will return an empty array and `countMatchesShadow` will return 0. The candidate will be discarded with `discardedReason: 'shadow-host-not-reachable'`. This is correct and safe behaviour. Full multi-level piercing is deferred to Phase 1c.

---

## Section 4 — New selectorType: `shadow-css`

### Locator format stored

```
hostSelector >>> innerSelector
```

**Examples:**
- `my-widget >>> [data-testid="submit-btn"]`
- `user-card >>> button[aria-label="Edit"]`
- `app-search-box >>> input[type="search"]`

The separator ` >>> ` (space, three right-angle-brackets, space) is chosen for unambiguity: it cannot appear in valid CSS selectors or attribute values, and it mirrors Playwright's own shadow-piercing combinator syntax, reducing cognitive overhead for spec authors reading stored locators.

### Impact across the 5 locator subsystems

All five subsystems that participate in the locator grammar must agree on this new type. Changes required:

| Subsystem | File | Change Required | Detail |
|---|---|---|---|
| Recorder | `recorder-extension/content_script.js` | **New** — generates `shadow-css` candidates | Sections 2.2, 3 above |
| Locator Repo parser | `src/recorder/recorderParser.ts` | **Additive** — `mapSelectorType` + `PASSTHROUGH_SELECTOR_TYPES` | One line each; see Section 5 |
| Codegen | `src/utils/codegenGenerator.ts` | **Additive** — new `case 'shadow-css':` in `buildLocatorExpr` | See below |
| Step Debugger | `src/routes/debugger.routes.ts` | **None** — displays `selectorType` as a string label; read-only | No change required |
| Healer | `src/healing/healingEngine.ts` | **None** — `scoreCandidates` accepts string types; T2 probes alternatives[] using its own pierce logic | No change required in Phase 1b-i |

### Codegen case (codegenGenerator.ts)

Add after the existing selector type cases in `buildLocatorExpr()`:

```typescript
case 'shadow-css': {
  const sepIdx = locator.indexOf(' >>> ');
  if (sepIdx === -1) {
    // Malformed shadow-css locator — fall back to plain css locator
    return `${root}.locator("${dq(locator)}")`;
  }
  const host  = locator.slice(0, sepIdx);
  const inner = locator.slice(sepIdx + 5);
  return `${root}.locator("${dq(host)}").locator("${dq(inner)}")`;
}
```

This produces the Playwright chained-locator form: `page.locator("my-widget").locator("[data-testid=\"submit-btn\"]")`, which Playwright resolves by entering the shadow root of the first locator before evaluating the second.

### recorderParser.ts additions

```typescript
// In mapSelectorType lookup object — add:
'shadow-css': 'shadow-css',

// In PASSTHROUGH_SELECTOR_TYPES ReadonlySet — add:
'shadow-css',
```

The `PASSTHROUGH_SELECTOR_TYPES` guard was introduced in Phase 1a to prevent unknown selector types from being coerced to `'css'`. Without adding `'shadow-css'` here, `mapSelectorType('shadow-css')` would fall through to the default branch and return `'css'`, causing codegen to treat the full `host >>> inner` string as a plain CSS selector (broken output).

---

## Section 5 — N-Rule Impact Analysis

N-rules (N1–N16) in `recorderParser.ts` operate on primary step fields — `keyword`, `selectorType`, `locator` of the **primary** recorded step. Phase 1b-i only adds new candidates to `alternatives[]`; the primary step locator is generated by the existing `bestSelector()` path and is unchanged.

**Assessment per rule family:**

| Rule(s) | Operates on | Impact from Phase 1b-i |
|---|---|---|
| N1–N12 (attribute/selector normalization) | Primary `locator` and `selectorType` | None — primary path unchanged |
| N13 (step re-numbering) | Step array order | None |
| N14–N16 (subsequence collapses for PrimeNG combobox, aria-label dedup) | `keyword` + `selectorType` patterns on primary step | None — `shadow-css` type not targeted by any collapse rule |

**One additive guard change:**

The `PASSTHROUGH_SELECTOR_TYPES` ReadonlySet (Phase 1a) must include `'shadow-css'` to prevent the mapSelectorType fallback from coercing it to `'css'`. This is a one-line addition with no effect on existing N-rule logic.

**No existing N-rule logic changes.** One additive line only.

---

## Section 6 — What Phase 1b-i Does NOT Change

The following components are explicitly out of scope and must not be modified during Phase 1b-i implementation:

| Component | File(s) | Reason out of scope |
|---|---|---|
| `bestSelector()` and all framework detector branches | `content_script.js` | Primary locator path — untouched by design |
| `buildHealingProfile()` fingerprint fields | `content_script.js` | Additive only; `snapshotElement` gains fields but no existing field is removed or renamed |
| iframe handling | `content_script.js` | Same-origin iframes already work (content script injected, `document` is the iframe document); cross-origin iframes are inaccessible regardless. No change needed. |
| Healer DOM scanner | `src/healing/healingEngine.ts` | Phase 1b-ii covers shadow-piercing in the healer's own candidate scan |
| `scheduleUniversalEnrichment` | `content_script.js` | Remains dormant; Phase 2 activation |
| Multi-level nested shadow DOM | `content_script.js` | Deferred to Phase 1c; Phase 1b-i handles one shadow level only |
| Toast / notification selectors (`TOAST_SEL`) | `content_script.js` | Already covers Material, CDK, PrimeNG modals for event classification; no extension needed for locator generation |
| `injectIntoShadowRoot()` / `attachShadow` monkey-patch | `content_script.js` | Already correct — events from shadow-hosted elements are captured. The gap is in *locator generation*, not event capture. |

---

## Section 7 — Success Criteria

| ID | Check | Target | Verification method |
|---|---|---|---|
| SC-1 | Shadow-hosted elements produce ≥1 `shadow-css` candidate in `alternatives[]` | 100% of shadow-hosted elements where `shadowHostSelector` is non-null | Manual test: record click on web component button; inspect stored step |
| SC-2 | `shadow-css` candidates carry a real `matchCount` (not zero, not hardcoded 1) | `countMatchesShadow` returns actual DOM count | Unit test: inject shadow root fixture, assert count |
| SC-3 | Portal-hosted elements produce scoped CSS candidates with `uniqueAtRecordTime: true` | Scoped candidate does NOT match trigger element on main page | Manual test: record PrimeNG dropdown option selection; check alternatives |
| SC-4 | Generated Playwright code for `shadow-css` locator is chained form | `page.locator("host").locator("inner")` | Codegen unit test: input `shadow-css` step, assert output string |
| SC-5 | No regression in existing Phase 1a unit tests | 0 test failures | `npm test` in `src/recorder/__tests__/` and `src/utils/__tests__/` |
| SC-6 | `mapSelectorType('shadow-css')` returns `'shadow-css'` (not `'css'` fallback) | Type preserved through parser | Unit test in `recorderParser.test.ts` |

---

## Appendix A — File Change Map

Complete list of files touched in Phase 1b-i. All changes are additive.

| File | Change Type | Description |
|---|---|---|
| `recorder-extension/content_script.js` | Extend | Add `PORTAL_CONTAINER_SELECTORS` constant; extend `snapshotElement` with `shadowHostSelector` + `portalContainer` fields; add `countMatchesShadow()` helper; add `bestStableHostSelector()` helper; extend `buildUniversalAlternatives` with shadow-piercing and portal-scoped candidate paths; extend `tryCandidate` with `shadow-css` branch |
| `src/utils/codegenGenerator.ts` | Extend | Add `case 'shadow-css':` block in `buildLocatorExpr()` switch |
| `src/recorder/recorderParser.ts` | Extend | Add `'shadow-css': 'shadow-css'` to `mapSelectorType` lookup; add `'shadow-css'` to `PASSTHROUGH_SELECTOR_TYPES` ReadonlySet |

**Files explicitly NOT touched:**

- `src/healing/healingEngine.ts`
- `src/routes/debugger.routes.ts`
- `src/types/locator.types.ts` (unless `shadow-css` needs to be added to a union type — check at implementation time)
- Any test files (tests are added, not modified)
- Any source files outside the three listed above

---

## Appendix B — Implementation Order

Recommended implementation sequence to allow incremental testing:

1. **`content_script.js`** — `PORTAL_CONTAINER_SELECTORS` + `snapshotElement` extensions (snapshot fields only, no alternative generation changes yet). Load extension, record any element, verify new fields appear in the stored snapshot.

2. **`content_script.js`** — `countMatchesShadow` + `bestStableHostSelector` helpers. Unit-testable in isolation via a fixture page with a web component.

3. **`content_script.js`** — Extend `buildUniversalAlternatives` with the shadow-piercing path. Verify shadow-hosted elements now produce `shadow-css` candidates.

4. **`content_script.js`** — Extend `buildUniversalAlternatives` with the portal-scoped path. Verify portal-hosted elements produce scoped candidates with `uniqueAtRecordTime: true`.

5. **`recorderParser.ts`** — Add `shadow-css` to `mapSelectorType` and `PASSTHROUGH_SELECTOR_TYPES`. Run existing parser unit tests.

6. **`codegenGenerator.ts`** — Add `case 'shadow-css':`. Run codegen unit tests.

7. **End-to-end validation** — Record a full session on a PrimeNG or Ionic app; generate a Playwright script; run it; confirm shadow-DOM and portal steps execute correctly.
