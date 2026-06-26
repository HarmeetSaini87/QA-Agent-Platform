# Phase 1a — Universal Capture Core: Design Specification

**Date:** 2026-06-25
**Author:** Harmeet Saini / Antigravity
**Status:** REVIEWED — v2 (2026-06-26)
**Scope:** `recorder-extension/content_script.js` — `buildAlternatives()` replacement only

---

## Section 1 — Problem Statement

### 1.1 Current State of `buildAlternatives()`

`buildAlternatives(el, primarySel)` (line 1061 of `content_script.js`) generates up to ~10 locator candidates as fallbacks for the self-healing engine. The function has the following critical gaps:

**Gap 1 — No uniqueness verification at record time.**
Every candidate is added via `tryAdd(sel, type, confidence)` without calling `countMatches()` to confirm the selector resolves to exactly one node on the live page. The function does call `countMatches` selectively (line 1111 for `label[for]`, line 1115 for `#id`, line 1117 for `name` attr), but this is inconsistent and does not set any metadata flag on the stored candidate. The healer receives candidates with unknown match counts.

**Gap 2 — Dead fallbacks corrupt the healing cascade.**
When a stored alternative matches 0 nodes (selector was valid at record time but the page differed, or the selector was composed incorrectly), the healer's T1→T4 cascade wastes time probing it. When an alternative matches 5+ nodes, the healer may click the wrong element. Neither situation is detectable without replaying — by which point the test has already failed or produced a false result.

**Gap 3 — Missing locator strategies.**
The following high-reliability strategies are absent or incomplete:

| Missing Strategy | Why It Matters |
|---|---|
| `data-cy`, `data-qa`, `data-automation` attrs | Test-authored attributes; highest reliability after `data-testid` |
| `aria-label` as a CSS attribute selector | Currently stored as XPath (`//*[@aria-label="..."]`); CSS form (`[aria-label="..."]`) is faster and supported by Playwright's `locator()` |
| `getByRole` + accessible name (Playwright-native) | Most resilient to markup refactors; not generated at all currently |
| `label[for=id]` → `getByLabel` | `label:${lbl}` exists (line 1105) but has no score-weighted uniqueness check |
| `aria-labelledby` resolution | Attribute exists on many complex widgets; never resolved |
| Text-content stable match (buttons/links ≤50 chars) | Only generated inside an `elRole` branch; not a standalone strategy |
| nth-child relational anchor | Only captured as raw XPath; no stable-parent-anchored CSS form |
| `placeholder` attribute | Exists (line 1114) but as a custom `placeholder:` prefix format, not CSS `[placeholder="..."]` |

### 1.2 Impact on Self-Healing

The self-healing engine (T1→T4 cascade) depends entirely on the quality of `alternatives[]` in `HealingProfile`. As of the current baseline:

- T1 (exact selector retry) and T2 (alternatives probe) both proceed blind — no match-count metadata
- T3/T4 (AI re-locator, DOM fingerprint) are invoked when T1/T2 fail, incurring significant latency
- Phase 1a's goal: eliminate most T3/T4 invocations by ensuring T2 alternatives are pre-verified and ordered by reliability

---

## Section 2 — Architecture Decision: Additive Enrichment

### 2.1 Core Principle

Phase 1a is **purely additive**. No existing function is modified. The primary locator path (`bestSelector()`, PrimeNG combobox bubbling, all framework-specific branches) is untouched. Risk of regression is zero on the primary path.

### 2.2 New Function

```
buildUniversalAlternatives(el, root)
```

This function replaces the **internals** of what is currently expressed in `buildAlternatives()`. The public signature of `buildAlternatives(el, primarySel)` is preserved to avoid changing any call site.

**Approach:** `buildAlternatives` is refactored to call `buildUniversalAlternatives` internally. All existing call sites (`buildStepMeta` at line 1127) continue to work without modification.

### 2.3 Hook Point

`buildStepMeta(el, primarySel)` at line 1123 is the single call site that aggregates healing data. It is called from:

- `flushPendingFill()` at line 1454 — for FILL events after typing stops
- `postStep()` spread at lines 1270, 1285, 1591, 1648, 1656, 1664, 1672, 1701, 1728, 1736, 1747, 1755, 1812, 1820, 1834, 1842, 1875, 1883, 1920, 2140, 2175, 2184, 2194, 2218, 2227, 2238, 2248, 2263, 2308, 2374, 2396, 2531, 2632, 2659, 2669 — for all other event types

No call sites need to change. The enriched `alternatives[]` array is transparently available downstream.

### 2.4 Enriched Candidate Schema

Each candidate stored in `HealingProfile.alternatives[]` is extended from the current shape:

**Current:**
```js
{ selector: string, selectorType: string, confidence: number }
```

**Phase 1a:**
```js
{
  locator:           string,   // the selector string (replaces "selector" key — backward-compat alias kept)
  selector:          string,   // alias for locator (backward compat)
  selectorType:      string,   // 'css' | 'role' | 'label' | 'text' | 'xpath'
  score:             number,   // 0-100, base score from strategy table
  uniqueAtRecordTime: boolean, // true if matchCount === 1 at record time
  matchCount:        number,   // actual querySelectorAll count at record time
}
```

Candidates are **sorted descending by effective score** (after uniqueness penalty) before storage. Top-N (default 10) are stored.

---

## Section 3 — Universal Candidate Generation Strategies

All strategies are listed in priority order (highest base score first). Each strategy is independent; all applicable strategies are evaluated for every element.

### Strategy 1 — Test-Authored Data Attributes
- **Attributes:** `data-testid`, `data-cy`, `data-qa`, `data-automation`
- **Base Score:** 95
- **selectorType:** `css`
- **JS extraction:**
  ```js
  const testAttrs = ['data-testid', 'data-cy', 'data-qa', 'data-automation'];
  for (const attr of testAttrs) {
    const val = el.getAttribute(attr);
    if (val && val.trim()) {
      candidates.push({ locator: `[${attr}="${val.trim()}"]`, selectorType: 'css', score: 95 });
    }
  }
  ```
- **Rationale:** Explicitly authored for testing. Stable across refactors. Highest confidence after primary.

### Strategy 2 — `aria-label` CSS Attribute Selector
- **Base Score:** 88
- **selectorType:** `css`
- **JS extraction:**
  ```js
  const al = el.getAttribute('aria-label');
  if (al && al.trim()) {
    candidates.push({ locator: `[aria-label="${al.trim()}"]`, selectorType: 'css', score: 88 });
  }
  ```
- **Rationale:** CSS attribute selector is natively supported by Playwright `locator()`. Faster than the XPath form currently generated.

### Strategy 3 — `getByRole` + Accessible Name
- **Base Score:** 85
- **selectorType:** `role`
- **JS extraction:**
  ```js
  const implicitRole = {
    button: 'button', a: 'link', select: 'combobox',
    input: el.getAttribute('type') === 'checkbox' ? 'checkbox'
         : el.getAttribute('type') === 'radio'    ? 'radio'
         : 'textbox',
    textarea: 'textbox', h1: 'heading', h2: 'heading',
    h3: 'heading', h4: 'heading', h5: 'heading', h6: 'heading',
    nav: 'navigation', main: 'main', footer: 'contentinfo',
  };
  const role = el.getAttribute('role') || implicitRole[tag] || null;
  if (role) {
    // Accessible name: prefer aria-label, then aria-labelledby resolution, then innerText
    const ariaLabel = el.getAttribute('aria-label');
    const labelledById = el.getAttribute('aria-labelledby');
    let accessibleName = null;
    if (ariaLabel && ariaLabel.trim()) {
      accessibleName = ariaLabel.trim();
    } else if (labelledById) {
      const labelEl = document.getElementById(labelledById);
      if (labelEl) accessibleName = (labelEl.innerText || labelEl.textContent || '').trim();
    } else {
      const text = (el.innerText || el.textContent || '').trim().replace(/\s+/g, ' ');
      if (text && text.length >= 2 && text.length <= 60) accessibleName = text;
    }
    if (accessibleName) {
      // Stored as JSON to avoid colon-delimiter ambiguity (accessible names can contain colons).
      // Codegen uses JSON.parse(locator) to reconstruct { role, name }.
      candidates.push({
        locator: JSON.stringify({ role, name: accessibleName }),
        selectorType: 'role',
        score: 85
      });
    }
  }
  ```
- **Rationale:** Playwright-native `getByRole` is the most resilient locator to HTML refactors. Role + name combination is almost always unique.
- **Accessible name matching for uniqueness check:** When verifying matchCount at record time, accessible name comparison uses **case-sensitive exact string equality after whitespace normalization** (`name.trim().replace(/\s+/g, ' ')`). This is an approximation — Playwright's actual `getByRole` uses the full Accessibility Tree, not DOM-visible text. Document this discrepancy in code comments.

### Strategy 4 — `label[for]` Association → `getByLabel`
- **Base Score:** 82
- **selectorType:** `label`
- **JS extraction:**
  ```js
  // Applicable to input, select, textarea
  if (['input', 'select', 'textarea'].includes(tag)) {
    // Direct for= association
    if (el.id) {
      const labelEl = document.querySelector(`label[for="${el.id}"]`);
      if (labelEl) {
        const labelText = (labelEl.innerText || labelEl.textContent || '').trim();
        if (labelText) {
          candidates.push({ locator: `label:${labelText}`, selectorType: 'label', score: 82 });
        }
      }
    }
    // Implicit label wrapping (element is inside a <label>)
    const wrappingLabel = el.closest('label');
    if (!el.id && wrappingLabel) {
      const fullText = (wrappingLabel.innerText || wrappingLabel.textContent || '').trim();
      const stripTarget = (el.value || el.placeholder || '').trim();
      // Use replaceAll with string literal to avoid regex special-char issues in value/placeholder.
      // Guard against empty stripTarget (replaceAll('', ...) replaces between every char).
      const labelText = stripTarget
        ? fullText.split(stripTarget).join('').trim()
        : fullText;
      if (labelText) {
        candidates.push({ locator: `label:${labelText}`, selectorType: 'label', score: 78 });
      }
    }
  }
  ```
- **Rationale:** `getByLabel` is the canonical Playwright locator for form fields. Stable as long as label text is stable.

### Strategy 5 — `placeholder` Attribute
- **Base Score:** 75
- **selectorType:** `css`
- **JS extraction:**
  ```js
  const ph = el.getAttribute('placeholder');
  if (ph && ph.trim()) {
    candidates.push({ locator: `[placeholder="${ph.trim()}"]`, selectorType: 'css', score: 75 });
  }
  ```
- **Note:** Stored as CSS `[placeholder="..."]` not the current `placeholder:` prefix format, to be directly usable by Playwright's `locator()`.

### Strategy 6 — `name` Attribute (Form Inputs)
- **Base Score:** 70
- **selectorType:** `css`
- **JS extraction:**
  ```js
  const nm = el.getAttribute('name');
  if (nm && nm.trim()) {
    candidates.push({ locator: `${tag}[name="${nm.trim()}"]`, selectorType: 'css', score: 70 });
  }
  ```
- **Rationale:** `name` is stable on server-rendered forms. Score reduced if not unique (uniqueness check applies).

### Strategy 7 — Stable `id` Attribute
- **Base Score:** 80
- **selectorType:** `css`
- **Dynamic ID heuristic:** An id is considered dynamic if it contains a run of 4+ consecutive digits (e.g., `input-1748302912`, `mat-input-3`).
- **JS extraction:**
  ```js
  function isDynamicId(id) {
    return /\d{4,}/.test(id) || /^[a-f0-9]{8,}$/i.test(id);
  }
  if (el.id && !isDynamicId(el.id)) {
    candidates.push({ locator: `#${el.id}`, selectorType: 'css', score: 80 });
  }
  ```
- **Note:** `isDynamicId` already exists in content_script.js — reuse it. Score raised to 80 (behind label[for]=82) because `isDynamicId` already excludes dynamic ids; the remaining stable ids are deterministic, singular, and fast. Non-unique penalty (×0.6) → effective 48.

### Strategy 8 — Text Content Exact Match
- **Base Score:** 65
- **selectorType:** `text`
- **Applicable elements:** `button`, `a`, `[role="button"]`, `[role="link"]`
- **JS extraction:**
  ```js
  if (['button', 'a'].includes(tag) || elRole === 'button' || elRole === 'link') {
    const text = (el.innerText || el.textContent || '').trim().replace(/\s+/g, ' ');
    const wordCount = text.split(/\s+/).length;
    // Exclude: purely numeric, empty, >50 chars, >8 words (avoids rich-text CMS paragraph buttons)
    if (text && text.length >= 2 && text.length <= 50 && wordCount <= 8 && !/^\d+$/.test(text)) {
      candidates.push({ locator: `text:${text}`, selectorType: 'text', score: 65 });
    }
  }
  ```
- **Rationale:** Text-stable buttons (e.g., "Submit", "Save Changes") are reliably identified by content. Excluded for inputs/labels to avoid false matches. The 50-char + 8-word dual gate excludes rich-text paragraph content that happens to be inside a `<button>` (common in CMS editors).

### Strategy 9 — nth-child Relational Anchor
- **Base Score:** 50
- **selectorType:** `css`
- **JS extraction:**
  ```js
  // Find nearest stable ancestor: one with a data-attr or non-dynamic id
  let anchor = el.parentElement;
  let climb = 0;
  while (anchor && anchor !== document.body && climb < 5) {
    const anchorTestId = anchor.getAttribute('data-testid') || anchor.getAttribute('data-cy');
    const anchorId = anchor.id && !isDynamicId(anchor.id) ? anchor.id : null;
    if (anchorTestId || anchorId) {
      const anchorSel = anchorTestId
        ? `[data-testid="${anchorTestId}"]`
        : `#${anchorId}`;
      // nth-of-type within anchor
      const siblings = Array.from(anchor.querySelectorAll(tag));
      const idx = siblings.indexOf(el);
      if (idx >= 0) {
        candidates.push({
          locator: `${anchorSel} ${tag}:nth-of-type(${idx + 1})`,
          selectorType: 'css',
          score: 50
        });
      }
      break;
    }
    anchor = anchor.parentElement;
    climb++;
  }
  ```
- **Rationale:** Positional selectors are fragile but provide a last-resort fallback when no semantic attributes exist. Anchoring to a stable parent raises reliability above raw nth-child.

### Strategy 10 — XPath with text()
- **Base Score:** 40
- **selectorType:** `xpath`
- **JS extraction:**
  ```js
  // Only for button/link/heading where text is the primary identifier
  if (['button', 'a', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6'].includes(tag)) {
    const text = (el.innerText || el.textContent || '').trim().replace(/\s+/g, ' ');
    if (text && text.length >= 2 && text.length <= 60) {
      candidates.push({
        locator: `//${tag}[normalize-space(text())="${text}"]`,
        selectorType: 'xpath',
        score: 40
      });
    }
  }
  ```
- **Rationale:** XPath is a last resort. Kept for maximum coverage in absence of better options.

---

## Section 4 — Capture-Time Uniqueness Verification

### 4.1 Existing Infrastructure

`countMatches(selector, root)` (line 559 of `content_script.js`) is already implemented:

```js
function countMatches(selector, root) {
  try { return (root || document).querySelectorAll(selector).length; } catch { return 0; }
}
```

This function is reused without modification.

### 4.2 Per-Type Verification Rules

| selectorType | Verification method |
|---|---|
| `css` | `countMatches(locator, document)` directly |
| `xpath` | `document.evaluate(locator, document, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null).snapshotLength` — wrapped in try/catch |
| `role` | Approximate: find elements matching `[role="<role>"]` or implicit-role tag, then filter by accessible name text match. Not a true Playwright simulation but sufficient for a record-time estimate. |
| `label` | Count `label` elements whose text matches + verify the associated input exists: `document.querySelectorAll('label')` filtered by text content. |
| `text` | Count elements whose `innerText`/`textContent` matches the target text within the relevant tag scope. |

### 4.3 Shadow DOM Limitation (Out of Scope for Phase 1a)

`document.querySelectorAll` and `document.getElementById` do **not** pierce shadow roots. Elements hosted inside a shadow root will return `matchCount === 0` for CSS/XPath strategies, triggering the discard rule even though the element exists.

**Phase 1a handling:** When a candidate is discarded due to `matchCount === 0`, record the reason:

```js
// Instead of silently discarding:
discardedCandidates.push({
  locator,
  selectorType,
  score,
  discardedReason: 'match-count-zero',
  // If the target element is known to be shadow-hosted, set:
  // discardedReason: 'shadow-dom-not-supported'
});
```

Shadow DOM piercing (using TreeWalker + shadowRoot traversal) is deferred to **Phase 1b**. The `discardedReason` field preserves these candidates for Phase 1b recovery rather than losing them silently.

**Shadow DOM detection heuristic (record-time only):**
```js
function isShadowHosted(el) {
  let node = el.parentNode;
  while (node) {
    if (node instanceof ShadowRoot) return true;
    node = node.parentNode || (node.host ? null : null);
  }
  return false;
}
```
If `isShadowHosted(el)` is true, tag all discarded candidates with `discardedReason: 'shadow-dom-not-supported'`.

### 4.4 Candidate Lifecycle Rules

```
matchCount = countMatches(locator, document)

if matchCount === 0:
  → DISCARD candidate (store in discardedCandidates with discardedReason)
  → If isShadowHosted(el): discardedReason = 'shadow-dom-not-supported'
  → Else: discardedReason = 'match-count-zero'

if matchCount === 1:
  → uniqueAtRecordTime = true
  → effectiveScore = score  (no penalty)

if matchCount > 1:
  → uniqueAtRecordTime = false
  → effectiveScore = score * 0.6  (ambiguity penalty)
  → KEEP candidate (ambiguous is better than no fallback)
```

### 4.5 Storage

Candidates are sorted by `effectiveScore` descending. Top 10 are stored in `HealingProfile.alternatives[]`. The `score` field stores the **base score**; consumers can recompute `effectiveScore` using `uniqueAtRecordTime` and `matchCount`.

---

## Section 5 — Two-Phase Capture (Sync + Deferred)

### 5.1 Rationale

Running all 10 strategies plus uniqueness checks synchronously in the event handler adds latency to every recorded interaction. The DOM query cost of `countMatches` multiplied across 10 strategies on a large page can exceed 10ms. The two-phase approach keeps the critical path fast.

### 5.2 Sync Phase (≤5ms budget)

**Runs in:** `buildStepMeta()` → `buildAlternatives()` → `buildUniversalAlternatives()`, synchronously during `recordEmit` / `flushPendingFill`.

**Strategies included (fast, attribute-only, no DOM traversal):**
- Strategy 1: data-testid / data-cy / data-qa / data-automation
- Strategy 2: aria-label CSS attr
- Strategy 7: stable id

**Output:** `primarySel` + top-3 pre-scored sync candidates written immediately to the step payload sent via `postStep`.

### 5.3 Deferred Phase (~50ms budget)

**Runs in:** `requestIdleCallback` with `{ timeout: 200 }` fallback (for browsers/environments where rIC is unavailable, a `setTimeout(fn, 200)` is used).

**Strategies included:** All remaining strategies (3–6, 8–10) plus uniqueness checks for all candidates including those from the sync phase.

**Element reference safety:** SPA frameworks (React, Angular, Vue) can repaint synchronously after an event, detaching the recorded DOM node before the rIC callback fires. `el.getAttribute(...)` on a detached node still works, but `aria-labelledby` resolution via `document.getElementById` will return stale data.

**Fix — snapshot all attributes synchronously at record time:**
```js
function snapshotElement(el) {
  return {
    tag:         el.tagName.toLowerCase(),
    id:          el.id || null,
    innerText:   (el.innerText || el.textContent || '').trim().replace(/\s+/g, ' '),
    attrs:       Object.fromEntries([...el.attributes].map(a => [a.name, a.value])),
    shadowHosted: isShadowHosted(el),
  };
}

function scheduleUniversalEnrichment(el, primarySel, stepId) {
  const elSnap = snapshotElement(el);  // captured synchronously while el is live
  const rIC = window.requestIdleCallback || ((fn, opts) => setTimeout(fn, opts?.timeout ?? 200));
  rIC(() => {
    // elSnap is a plain object — no live DOM reference; safe after SPA re-render
    const enriched = buildUniversalAlternatives(elSnap, primarySel, { fullScan: true });
    updateHealingProfileAlternatives(stepId, enriched);
  }, { timeout: 200 });
}
```

### 5.4 Merge Strategy

Both phases write to the **same** `HealingProfile` entry keyed by `stepId`. The deferred phase:
1. Retrieves the existing alternatives array from storage
2. Merges new candidates (dedup by `locator` value using a Set)
3. Re-sorts by `effectiveScore` descending
4. Writes back top 10

The deferred phase **never replaces** the sync-phase candidates; it only enriches them.

---

## Section 6 — N-Rule Impact Analysis

### 6.1 N-Rules Overview

N-rules (N1–N16) in `recorderParser.ts` filter and normalize recorded steps. They operate on keyword (event type) and locator metadata. Phase 1a introduces new `selectorType` values that these rules may encounter for the first time.

### 6.2 New selectorType Values Introduced

Phase 1a introduces three new `selectorType` strings that do not currently exist in the parser grammar:

| New selectorType | Introduced by |
|---|---|
| `role` | Strategy 3 (getByRole + accessible name) |
| `label` | Strategy 4 (label association) |
| `text` | Strategy 8 (text content match) |

Previously, only `css`, `xpath`, `id`, `testId`, `name`, `placeholder`, `role` (partial) existed. The `role` type existed in `buildAlternatives` already (line 1099 — `role:${elRole}:${al.trim()}`), but was never formally declared in the parser grammar.

### 6.3 N-Rule-by-Rule Assessment

| N-Rule Range | Topic | Phase 1a Impact |
|---|---|---|
| N1–N8 | Keyword/event type normalization | None — no new event types |
| N9–N12 | Primary selectorType classification and routing | Low — alternatives are not the primary selector; N9–N12 only act on `step.selectorType` (primary), not `step.alternatives[].selectorType` |
| N13 | Dynamic id stripping (strips `id` selectorType if id looks auto-generated) | Must NOT apply to `role`, `label`, `text` types — add explicit guard |
| N14–N16 | Locator dedup and normalization | Review: if any rule iterates `alternatives[]`, add pass-through for new types |

### 6.4 Required Change in recorderParser.ts

Add an explicit pass-through allowlist guard for new selectorTypes in any N-rule that filters alternatives:

```typescript
const PASSTHROUGH_SELECTOR_TYPES: ReadonlySet<string> = Object.freeze(new Set(['role', 'label', 'text', 'css', 'xpath']));

// In the N13 dynamic-id stripping guard:
if (alt.selectorType === 'id' && isDynamicId(alt.locator)) {
  // strip
} else if (PASSTHROUGH_SELECTOR_TYPES.has(alt.selectorType)) {
  // keep — do not apply id-dynamic heuristic to non-id types
}
```

No existing N-rule is deleted. All changes are additive guards.

---

## Section 7 — Locator Grammar Impact

### 7.1 Five-Subsystem Alignment

The five subsystems that must agree on `selectorType` values:

```
Recorder → Repo → Codegen → Debugger → Healer
```

### 7.2 Per-Subsystem Impact

**Recorder (`content_script.js`)**
- `buildUniversalAlternatives` introduces `role`, `label`, `text` types in `alternatives[]`
- No change to primary step `selectorType` — primary path is untouched
- Change scope: additive new function only

**Locator Repo (`locatorRepo.ts` or equivalent)**
- Stores `selectorType` as a plain string — no enum constraint in current schema
- No schema migration needed; new string values are accepted as-is

**Codegen (`codegenGenerator.ts` — `buildLocator()` switch)**
- Must handle new selectorTypes when generating Playwright code from alternatives
- Required addition (3 new cases):

```typescript
function escapeStr(s: string): string {
  return s.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

case 'role': {
  // locator is JSON: { role: string, name: string } — avoids colon-delimiter ambiguity
  // (accessible names can contain colons, e.g. "Save: Draft")
  const { role: roleName, name: accessibleName } = JSON.parse(locator);
  return `page.getByRole('${escapeStr(roleName)}', { name: '${escapeStr(accessibleName)}' })`;
}
case 'label': {
  // locator format: "label:Email address"
  const labelText = locator.replace(/^label:/, '');
  return `page.getByLabel('${escapeStr(labelText)}')`;
}
case 'text': {
  // locator format: "text:Submit"
  const textContent = locator.replace(/^text:/, '');
  return `page.getByText('${escapeStr(textContent)}', { exact: true })`;
}
```

**Debugger (locator debugger UI)**
- Displays `alternatives[]` in read-only mode
- No code change needed; new selectorType strings are displayed as-is

**Healer (`selfHealingEngine.ts` — `scoreCandidates()`)**
- Must accept `role`, `label`, `text` types from `alternatives[]`
- `uniqueAtRecordTime` and `matchCount` fields are now available — healer should weight these:
  ```typescript
  // Boost for pre-verified unique candidates
  if (candidate.uniqueAtRecordTime) {
    candidateScore += 20;
  } else if (candidate.matchCount > 1) {
    candidateScore -= 15;
  }
  ```
- Impact: LOW — `scoreCandidates` already iterates typed candidates; adding new type handling is a switch case addition

### 7.3 Summary

| Subsystem | Change Required | Effort |
|---|---|---|
| content_script.js | New `buildUniversalAlternatives` function | Medium |
| recorderParser.ts | Additive guard for new selectorTypes in N13+ | Low |
| codegenGenerator.ts | 3 new switch cases in `buildLocator()` | Low |
| locatorRepo.ts | None | None |
| Debugger UI | None | None |
| selfHealingEngine.ts | Accept new types + use `uniqueAtRecordTime` | Low |

---

## Section 8 — What Phase 1a Does NOT Change

The following are explicitly out of scope and must not be touched:

| Component | Reason for Exclusion |
|---|---|
| `bestSelector()` | Primary locator selection logic; zero tolerance for regression |
| PrimeNG combobox bubbling logic | Framework-specific; high complexity; tested separately |
| `buildHealingProfile()` fingerprint fields | Phase 1a only adds to `alternatives[]`; no fingerprint field is removed or modified |
| N-rules 1–16 (existing behavior) | Only additive guards are added; no existing rule logic changes |
| Healing cascade T1→T4 | Phase 1a improves inputs to T2; cascade order and logic unchanged |
| `postStep()` / `shouldEmit()` / `flushPendingFill()` event gate logic | Emit pipeline is untouched; only the metadata attached to events is enriched |
| `buildStepMeta()` public signature | Call sites are unchanged; internal call to `buildAlternatives` produces richer output transparently |

---

## Section 9 — Success Criteria

Phase 1a is complete when all of the following are true:

### SC-1: Coverage
Every recorded step has **≥5 alternatives** in `HealingProfile.alternatives[]` for pages with standard HTML form elements. Steps on canvas-only or highly dynamic pages may have fewer; this is acceptable.

### SC-2: Uniqueness Rate
Targets depend on app type (test-attribute richness varies significantly by codebase):

| App Category | Definition | Uniqueness Target |
|---|---|---|
| Test-attribute-rich | ≥40% of elements have `data-testid`/`data-cy`/`data-qa` | **≥80%** of stored alternatives have `uniqueAtRecordTime: true` |
| Legacy DOM | <10% of elements have test attributes | **≥50%** of stored alternatives have `uniqueAtRecordTime: true` |

The target applies to **strategies 1–4 candidates only** (data-attrs, aria-label, role, label). nth-child and XPath fallbacks (strategies 9–10) are not counted in this metric — they are expected to produce non-unique results and are scored accordingly.

### SC-3: No Dead Alternatives
**0% of stored alternatives** have `matchCount === 0` (enforced by the discard rule in Section 4.3 — this is a hard invariant, not a target).

### SC-4: N-Rule Regression
**Zero failures** in existing N-rule unit tests in `recorderParser.test.ts`.

### SC-5: Healing Integration Regression
**Zero failures** in existing healing integration tests. T1/T2 pass rates must not decrease.

### SC-6: Performance
Deferred enrichment completes within **200ms** (enforced by `requestIdleCallback` timeout). Sync phase adds **≤5ms** to the event handler on pages with ≤2000 DOM nodes. On larger pages (5000+ nodes — common in data-heavy grids or CI-generated pages), the sync phase is restricted to attribute-only strategies (1, 2, 7) which are O(1) DOM reads; DOM-traversal strategies (3, 4, 8, 9) are deferred to the rIC callback regardless of page size.

### SC-7: Codegen Correctness
Playwright scripts generated from steps using `role`, `label`, or `text` selectorType alternatives are **syntactically valid** and executable without modification.

---

## Appendix A — File Change Map

| File | Change Type | Section |
|---|---|---|
| `recorder-extension/content_script.js` | New function `buildUniversalAlternatives` + refactor `buildAlternatives` internals | §2, §3, §4, §5 |
| `src/recorder/recorderParser.ts` | Additive guard in N13+ for new selectorTypes | §6 |
| `src/codegen/codegenGenerator.ts` | 3 new cases in `buildLocator()` switch | §7 |
| `src/healing/selfHealingEngine.ts` | Accept new types + use `uniqueAtRecordTime` in scoring | §7 |

## Appendix B — Candidate Score Reference Table

| Strategy | Base Score | After Non-Unique Penalty (×0.6) | selectorType |
|---|---|---|---|
| data-testid / data-cy / data-qa / data-automation | 95 | 57 | css |
| aria-label CSS attr | 88 | 52.8 | css |
| getByRole + accessible name | 85 | 51 | role |
| label[for] → getByLabel | 82 | 49.2 | label |
| placeholder attr | 75 | 45 | css |
| name attr | 70 | 42 | css |
| stable id | 80 | 48 | css |
| text content exact | 65 | 39 | text |
| nth-child relational anchor | 50 | 30 | css |
| XPath with text() | 40 | 24 | xpath |
