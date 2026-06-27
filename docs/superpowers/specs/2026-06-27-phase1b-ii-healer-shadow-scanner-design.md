# Phase 1b-ii: Healer Shadow DOM Scanner — Design Spec

**Date:** 2026-06-27
**Branch:** phase0-heal-safety
**Status:** Design (pre-implementation)
**Author:** Harmeet Saini / Antigravity

---

## 1. Problem Statement

### 1.1 Gap

`__qaDomScan` (the IIFE embedded in generated Playwright specs via `DOM_SCANNER_IIFE` in `src/utils/healingEngine.ts`) cannot find shadow-hosted interactive elements. When a failing step targets an element inside a web component (Ionic, Lit, PrimeNG web components, Angular Elements, etc.), `scoreCandidates` receives zero candidates from the page scan and always escalates to T3/T4 (AI re-identification), incurring latency and API cost on every heal cycle.

### 1.2 Root Cause

`document.querySelectorAll(selector)` does not cross shadow root boundaries. Elements attached via `host.shadowRoot` are invisible to the standard DOM query. The existing 500-node cap and the `DomCandidate` schema have no representation for shadow-hosted elements.

### 1.3 Consequence Chain

```
T2 probe (re-execute with alternatives)
  → no candidates from scanner
    → T3 AI call (slow, expensive, non-deterministic)
      → T4 fallback (potentially fails)
```

For pages with deterministic shadow DOM structure this entire cascade is avoidable. Shadow DOM piercing in the scanner short-circuits the chain at T2.

### 1.4 Scope

Phase 1b-ii is limited to **one file**: `src/utils/healingEngine.ts`. It extends the scanner to pierce one level of shadow DOM, maps shadow-hosted elements into the existing `DomCandidate` schema via one new optional field, and updates `pickBestSelector` to emit correct Playwright locator strings for shadow-hosted candidates.

**Prerequisites complete:**
- Phase 1a (universal capture) — complete on `phase0-heal-safety`
- Phase 1b-i (recorder-side shadow + portal locators) — complete on `phase0-heal-safety`

---

## 2. Architecture: Three Additive Changes in healingEngine.ts

All changes are confined to `src/utils/healingEngine.ts`. No other source files are touched in this phase.

### 2.1 DomCandidate Extension

Add one optional field to the `DomCandidate` interface (currently at line 42):

```typescript
shadowHostSelector?: string | null;  // NEW Phase 1b-ii
// When set: element is inside a shadow root. cssSelector is the inner-relative path.
// Full locator: `${shadowHostSelector} >>> ${cssSelector}` with selectorType 'shadow-css'
```

**Why `cssSelector` is already correct for shadow-hosted elements:**

`buildCss(el)` inside a shadow root walks `parentElement`, which stops at the shadow root boundary — the host element is not accessible via `parentElement` from inside the shadow. So `buildCss` naturally returns an inner-relative path (e.g., `button`, `input:nth-child(2)`) without needing modification. The `shadowHostSelector` field provides the outer anchor; `cssSelector` provides the inner path.

**No other fields change.** All existing `DomCandidate` fields (`tag`, `id`, `testId`, `ariaLabel`, `role`, `text`, `classes`, `placeholder`, `name`, `parentTag`, `parentId`, `parentClass`, `domDepth`, `siblingIndex`, `cssSelector`, `xpathSelector`, `interactionClasses`) retain their existing semantics.

### 2.2 DOM_SCANNER_IIFE Shadow Piercing Extension

The following block is appended to `__qaDomScan` AFTER the existing 500-node regular scan, before the final `return` statement.

#### 2.2.1 Host selector helper

```js
// ── Shadow DOM piercing (Phase 1b-ii — one level only) ──────────────────────
function bestHostSel(host) {
  var dt = host.getAttribute && host.getAttribute('data-testid');
  if (dt) return '[data-testid="' + dt.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"]';
  if (host.id && !isDynId(host.id)) return '#' + host.id;
  return null; // tagName alone is ambiguous — skip this host
}
```

`bestHostSel` returns null for hosts with only a dynamic or absent id and no `data-testid`. These hosts are skipped entirely. This is intentional: a host selector that is unstable or ambiguous would produce worse locators than falling back to T3. Multi-level and ambiguous hosts are deferred to Phase 1c.

#### 2.2.2 Shadow candidate collection

```js
var shadowCandidates = [];
var hosts = Array.from(document.querySelectorAll('*')).filter(function(el) {
  return !!el.shadowRoot;
}).slice(0, 50);

outer: for (var h = 0; h < hosts.length; h++) {
  var host = hosts[h];
  var hostSel = bestHostSel(host);
  if (!hostSel) continue;
  var inner = Array.from(host.shadowRoot.querySelectorAll(INTERACTIVE));
  for (var k = 0; k < inner.length && k < 20; k++) {
    if (shadowCandidates.length >= 200) break outer;
    shadowCandidates.push({ el: inner[k], shadowHostSelector: hostSel });
  }
}
```

**Node budget:**
- Regular candidates: up to 500 (unchanged)
- Shadow candidates: up to 200 (50 hosts × 20 per host, hard ceiling via `break outer`)
- Total: up to 700

Budgets are independent — shadow-heavy pages do not crowd out regular candidates. Hosts are found in DOM order via `querySelectorAll('*')`. Earlier hosts consume their 20-element quota before later hosts are cut off by the 200 ceiling. This biases toward the first/most prominent web components on the page, which are the most likely healing targets.

#### 2.2.3 Shadow candidate mapping

```js
var shadowMapped = shadowCandidates.map(function(item) {
  var el = item.el;
  var parent = el.parentElement;
  var siblings = parent ? Array.from(parent.children) : [];
  var parentCls = parent && typeof parent.className === 'string'
    ? parent.className.split(/\s+/).filter(function(c) { return c && c.length >= 2 && c.length <= 40; })[0] || null
    : null;
  return {
    tag:                el.tagName.toLowerCase(),
    id:                 (el.id && !isDynId(el.id)) ? el.id : null,
    testId:             el.getAttribute('data-testid') || null,
    ariaLabel:          el.getAttribute('aria-label') || null,
    role:               el.getAttribute('role') || null,
    text:               getText(el),
    classes:            filterClasses(el),
    placeholder:        el.getAttribute('placeholder') || null,
    name:               el.getAttribute('name') || null,
    parentTag:          parent ? parent.tagName.toLowerCase() : null,
    parentId:           (parent && parent.id && !isDynId(parent.id)) ? parent.id : null,
    parentClass:        parentCls,
    domDepth:           getDepth(el),
    siblingIndex:       siblings.indexOf(el),
    cssSelector:        buildCss(el),   // inner-relative path within the shadow root
    shadowHostSelector: item.shadowHostSelector,
    interactionClasses: clsOf(el),
  };
});

return nodes.map(/* existing mapping */).concat(shadowMapped);
```

The field extraction is identical to the regular candidate mapping. The only addition is `shadowHostSelector`. All existing helper functions (`getText`, `filterClasses`, `getDepth`, `buildCss`, `clsOf`, `isDynId`) are reused without modification.

### 2.3 pickBestSelector Shadow-Awareness

Playwright's built-in locator types (`getByTestId`, `getByRole`, `getByPlaceholder`, `getByLabel`) **automatically pierce shadow roots** — no special wrapping is needed for these. CSS-based and XPath locators do **not** pierce shadow roots.

The updated `pickBestSelector` (currently at line 170) applies `shadow-css` wrapping only on the CSS/XPath fallback branches, leaving Playwright-native branches unchanged:

```typescript
function pickBestSelector(c: DomCandidate): { bestSelector: string; bestType: string } {
  const sh = c.shadowHostSelector ?? null;

  // Playwright-native locators pierce shadow roots automatically — no wrapping needed
  if (c.testId)    return { bestSelector: c.testId,    bestType: 'testid' };
  if (c.ariaLabel) {
    const role = c.role || c.tag || 'generic';
    return { bestSelector: `${role}:${c.ariaLabel}`, bestType: 'role' };
  }
  if (c.role && c.text) return { bestSelector: `${c.role}:${c.text}`, bestType: 'role' };
  if (c.placeholder)    return { bestSelector: c.placeholder, bestType: 'placeholder' };

  // CSS/XPath locators do NOT pierce shadow — wrap if shadow-hosted
  if (c.id && c.id.length > 1) {
    const inner = `#${c.id}`;
    return sh
      ? { bestSelector: `${sh} >>> ${inner}`, bestType: 'shadow-css' }
      : { bestSelector: inner, bestType: 'css' };
  }
  if (c.name) {
    const inner = `${c.tag}[name="${c.name}"]`;
    return sh
      ? { bestSelector: `${sh} >>> ${inner}`, bestType: 'shadow-css' }
      : { bestSelector: inner, bestType: 'name' };
  }
  // xpathSelector: XPath cannot pierce shadow — skip when shadow-hosted, fall to cssSelector
  if (c.xpathSelector && !sh) return { bestSelector: c.xpathSelector, bestType: 'xpath' };
  // cssSelector last resort
  return sh
    ? { bestSelector: `${sh} >>> ${c.cssSelector}`, bestType: 'shadow-css' }
    : { bestSelector: c.cssSelector, bestType: 'css' };
}
```

**Key decisions:**
- `testid`, `role`, `placeholder`, `ariaLabel` branches: no change — Playwright pierces shadow for these automatically.
- `#id` and `name` branches: wrap with `${sh} >>> ` when shadow-hosted, emit `shadow-css` type.
- `xpathSelector` branch: XPath cannot pierce shadow DOM at all. When `sh` is set, this branch is skipped entirely and falls through to the `cssSelector` last resort, which is wrapped correctly.
- `cssSelector` last resort: wrapped with `${sh} >>> ` when shadow-hosted.

---

## 3. What Phase 1b-ii Does NOT Change

| Component | Reason unchanged |
|---|---|
| `scoreCandidates` | Works on attribute fields (`testId`, `ariaLabel`, `role`, `text`, etc.) which are identical for shadow candidates as for regular candidates |
| `toLocatorAlternative` | Already uses `sc.bestType` and `sc.bestSelector` — correct once `pickBestSelector` emits shadow-css values |
| `ELEMENT_CLASSIFY_FN` / `clsOf` | Already works on element attributes — same for shadow-hosted elements |
| `buildHealingProfile` | Unchanged — profile is built from the recorded step, not from the scanner |
| `INTERACTIVE` selector string | Unchanged — reused inside shadow roots without modification |
| Multi-level nested shadow DOM | Deferred to Phase 1c. `bestHostSel` returns null for hosts without a stable `id`/`data-testid`, so nested hosts without a stable anchor are skipped rather than producing fragile locators |
| Same-origin iframes | Separate concern — the scanner already runs inside the frame's `evaluate` context when Playwright targets a frame |
| `recorder-extension/content_script.js` | Phase 1b-i complete — no recorder changes in this phase |
| `codegenGenerator.ts` | Embeds `DOM_SCANNER_IIFE` as-is — no change needed; the updated IIFE string is self-contained |
| `recorderParser.ts` | No change |
| `heal.routes.ts` | No change |
| `types.ts` | `shadow-css` selectorType already added to the union in Phase 1b-i |

---

## 4. Impact on Existing Tests

### 4.1 Existing Passing Test

`SH-705` (`selfHealing.test.ts` line 509): checks that `DOM_SCANNER_IIFE` is exported as a string constant and that it `contains('querySelectorAll')`. The updated IIFE still contains `querySelectorAll` (both in the regular scan and in the new host discovery query). This test passes without modification.

No other existing `selfHealing.test.ts` assertions inspect the full IIFE string content.

### 4.2 New Tests Required

See Section 5 (Success Criteria) — tests SC-2 through SC-9 are new.

---

## 5. Success Criteria

| ID | Check | Verification method |
|---|---|---|
| SC-1 | `DomCandidate` interface has `shadowHostSelector?: string \| null` | TypeScript compile (`npx tsc --noEmit`) |
| SC-2 | `DOM_SCANNER_IIFE` string contains `bestHostSel`, `shadowCandidates`, `break outer` | Unit test: string `.includes()` checks |
| SC-3 | Shadow candidates are returned by the scanner when shadow hosts exist in the DOM | Unit test: mock DOM fixture with a shadow root containing interactive elements; assert returned array includes elements from inside the shadow |
| SC-4 | Shadow candidates have `shadowHostSelector` set and `cssSelector` as inner-relative path | Unit test: inspect candidate fields from the fixture in SC-3 |
| SC-5 | Regular 500-node scan is unaffected — budget is independent | Unit test: 500-node DOM with no shadow roots yields exactly 500 candidates (or the natural count if page has fewer than 500 interactive elements) |
| SC-6 | `pickBestSelector` returns `shadow-css` type for `#id` fallback when `shadowHostSelector` set | Unit test: candidate with `id: 'submit-btn'`, `shadowHostSelector: '#my-form'`, no testId/ariaLabel/role/placeholder → `{ bestType: 'shadow-css', bestSelector: '#my-form >>> #submit-btn' }` |
| SC-7 | `pickBestSelector` returns `shadow-css` type for `cssSelector` last-resort when `shadowHostSelector` set | Unit test: candidate with no id/name/testId/ariaLabel, `shadowHostSelector: '[data-testid="panel"]'`, `cssSelector: 'button:nth-child(1)'` → `{ bestType: 'shadow-css', bestSelector: '[data-testid="panel"] >>> button:nth-child(1)' }` |
| SC-8 | `pickBestSelector` returns `testid` type (NOT `shadow-css`) for shadow candidate with `testId` set | Unit test: shadow candidate with `testId: 'my-button'` → `{ bestType: 'testid', bestSelector: 'my-button' }` — Playwright pierces shadow for `getByTestId` |
| SC-9 | `pickBestSelector` skips `xpathSelector` for shadow-hosted candidate, falls to shadow-css cssSelector | Unit test: candidate with `xpathSelector: '//button[1]'`, `shadowHostSelector: '#host'`, `cssSelector: 'button'` → `{ bestType: 'shadow-css', bestSelector: '#host >>> button' }` (not xpath) |
| SC-10 | All existing `scoreCandidates` tests pass unchanged | `npx vitest run src/utils/__tests__/selfHealing.test.ts` |

---

## Appendix A — File Change Map

| File | Change type | Detail |
|---|---|---|
| `src/utils/healingEngine.ts` | Modify | Add `shadowHostSelector` to `DomCandidate` interface; extend `DOM_SCANNER_IIFE` string with shadow piercing block; update `pickBestSelector` for shadow-css wrapping |
| `src/utils/__tests__/selfHealing.test.ts` | Modify | Add new tests for SC-2 through SC-9 |

**NOT touched:**

| File | Reason |
|---|---|
| `src/utils/codegenGenerator.ts` | Embeds `DOM_SCANNER_IIFE` string unchanged |
| `src/utils/recorderParser.ts` | No dependency on scanner output format |
| `recorder-extension/content_script.js` | Phase 1b-i scope — complete |
| `src/routes/heal.routes.ts` | No change to heal API |
| `src/types.ts` | `shadow-css` already in selectorType union (Phase 1b-i) |

---

## Appendix B — Locator Strategy Reference

| Candidate attribute | Playwright locator type | Shadow piercing | Notes |
|---|---|---|---|
| `data-testid` | `getByTestId` → `testid` | Automatic | Best locator; no wrapping needed |
| `aria-label` + role | `getByRole` → `role` | Automatic | Playwright resolves ARIA tree across shadow |
| `role` + text | `getByRole` → `role` | Automatic | Same |
| `placeholder` | `getByPlaceholder` → `placeholder` | Automatic | Same |
| `#id` | CSS selector → `css` | Does NOT pierce | Wrap with `hostSel >>> #id` → `shadow-css` |
| `name` attribute | CSS selector → `name` | Does NOT pierce | Wrap with `hostSel >>> tag[name="..."]` → `shadow-css` |
| XPath | XPath → `xpath` | Cannot pierce | Skip entirely for shadow-hosted candidates |
| Generated CSS path | CSS selector → `css` | Does NOT pierce | Wrap with `hostSel >>> innerPath` → `shadow-css` |

The `>>>` combinator is Playwright's shadow-piercing CSS syntax. It causes `page.locator()` to cross one shadow boundary. For multi-level shadow nesting, multiple `>>>` steps would be needed — deferred to Phase 1c.

---

## Appendix C — Phase Sequence Context

```
Phase 1a  — Universal capture (complete)
Phase 1b-i — Recorder shadow + portal locators (complete, branch: phase0-heal-safety)
Phase 1b-ii — Healer shadow DOM scanner (THIS SPEC)
Phase 1c  — Multi-level shadow DOM + iframe pierce (future)
```

Phase 1b-ii closes the loop: Phase 1b-i ensures the recorder captures shadow-hosted steps with correct locators; Phase 1b-ii ensures the healer can re-scan shadow DOM when those locators break, rather than blindly escalating to T3/T4.
