# Phase 1b-ii: Healer Shadow DOM Scanner

**Date:** 2026-06-28
**Branch:** `phase0-heal-safety`
**Prerequisite:** Phase 1a and Phase 1b-i complete

---

## Goal

Extend `src/utils/healingEngine.ts` so that `__qaDomScan` (the `DOM_SCANNER_IIFE` injected into the browser) pierces one level of shadow roots when collecting `DomCandidate` objects. Heal candidates from inside shadow DOM are annotated with a `shadowHostSelector` field; `pickBestSelector` uses that field to produce `shadow-css` (`hostSel >>> innerSel`) locators — or defers to Playwright-native locators (testId, role, ariaLabel) that already pierce shadow automatically.

---

## Architecture

```
healingEngine.ts
├── DomCandidate (interface)            ← add shadowHostSelector?: string | null
├── pickBestSelector(c)                 ← shadow-aware branching → 'shadow-css' type
└── DOM_SCANNER_IIFE (string)
    ├── regular scan  (≤500 nodes from document.querySelectorAll)
    └── shadow scan   (≤50 shadow hosts × ≤20 inner nodes = ≤200 shadow candidates)
        ├── hasShadow fast-exit guard (skip shadow loop when no shadow roots present)
        ├── bestHostSel(host) → data-testid | #id | null
        └── concat(shadowMapped) onto regular results
```

Shadow candidates flow through the existing `scoreCandidates` → `pickBestSelector` path unchanged. Only the `pickBestSelector` output differs when `shadowHostSelector` is set.

---

## Tech Stack

- **TypeScript** — `src/utils/healingEngine.ts`
- **Vitest** — `src/utils/__tests__/selfHealing.test.ts`
- **Browser JS** — inlined string in `DOM_SCANNER_IIFE` (no bundler; must be self-contained ES5-compatible)

---

## Tasks

---

### Task 1 — Add `shadowHostSelector` to `DomCandidate` + update `pickBestSelector` (TDD)

**Files touched:**
- `src/utils/healingEngine.ts` (lines 42–62 and 170–183)
- `src/utils/__tests__/selfHealing.test.ts`

---

#### Step 1 — Write failing tests for `pickBestSelector` shadow behaviour

- [ ] Open `src/utils/__tests__/selfHealing.test.ts`.
- [ ] Confirm imports at the top. If `DomCandidate` is not imported, add it:
  ```typescript
  import { scoreCandidates, DomCandidate } from '../healingEngine';
  ```
- [ ] Append the following `describe` block **at the end** of the file (after all existing tests):

  ```typescript
  describe('pickBestSelector — Phase 1b-ii shadow-hosted candidates', () => {
    const baseProfile = {
      tag: 'button', keyword: 'CLICK', testId: null, ariaLabel: null,
      role: null, text: null, classes: [], placeholder: null, name: null,
      parentTag: null, parentId: null, parentClass: null, domDepth: 3, siblingIndex: 0,
    };

    function makeCandidate(overrides: Partial<DomCandidate>): DomCandidate {
      return {
        tag: 'button', id: null, testId: null, ariaLabel: null, role: null,
        text: null, classes: [], placeholder: null, name: null,
        parentTag: null, parentId: null, parentClass: null,
        domDepth: 3, siblingIndex: 0,
        cssSelector: 'button',
        interactionClasses: ['clickable'],
        ...overrides,
      };
    }

    it('SC-8: testId on shadow candidate returns testid type (Playwright pierces shadow)', () => {
      const candidate = makeCandidate({ testId: 'my-button', shadowHostSelector: '#my-host' });
      const results = scoreCandidates(baseProfile, [candidate]);
      expect(results[0].bestType).toBe('testid');
      expect(results[0].bestSelector).toBe('my-button');
    });

    it('SC-6: #id fallback on shadow candidate returns shadow-css type', () => {
      const candidate = makeCandidate({ id: 'submit-btn', shadowHostSelector: '#my-form', cssSelector: '#submit-btn' });
      const results = scoreCandidates(baseProfile, [candidate]);
      expect(results[0].bestType).toBe('shadow-css');
      expect(results[0].bestSelector).toBe('#my-form >>> #submit-btn');
    });

    it('SC-7: cssSelector last-resort on shadow candidate returns shadow-css type', () => {
      const candidate = makeCandidate({ shadowHostSelector: '[data-testid="panel"]', cssSelector: 'button:nth-child(1)' });
      const results = scoreCandidates(baseProfile, [candidate]);
      expect(results[0].bestType).toBe('shadow-css');
      expect(results[0].bestSelector).toBe('[data-testid="panel"] >>> button:nth-child(1)');
    });

    it('SC-9: xpathSelector is skipped for shadow candidate, falls to shadow-css cssSelector', () => {
      const candidate = makeCandidate({
        shadowHostSelector: '#host',
        cssSelector: 'button',
        xpathSelector: '//button[1]',
      });
      const results = scoreCandidates(baseProfile, [candidate]);
      expect(results[0].bestType).toBe('shadow-css');
      expect(results[0].bestSelector).toBe('#host >>> button');
    });

    it('non-shadow candidate with id still returns css type', () => {
      const candidate = makeCandidate({ id: 'submit-btn', cssSelector: '#submit-btn' });
      const results = scoreCandidates(baseProfile, [candidate]);
      expect(results[0].bestType).toBe('css');
      expect(results[0].bestSelector).toBe('#submit-btn');
    });

    it('cssSelector guard: empty cssSelector on shadow candidate uses tag fallback', () => {
      const candidate = makeCandidate({ shadowHostSelector: '#host', cssSelector: '', tag: 'button' });
      const results = scoreCandidates(baseProfile, [candidate]);
      expect(results[0].bestSelector).toBe('#host >>> button');
    });
  });
  ```

  > **Why `scoreCandidates` not `pickBestSelector` directly?**
  > `pickBestSelector` is a private (unexported) function. `scoreCandidates` is the public surface that internally calls `scoreCandidate` → `pickBestSelector`. The `result[0].bestSelector` and `result[0].bestType` fields reflect the output of `pickBestSelector` directly.

---

#### Step 2 — Run tests — confirm FAIL

- [ ] Run:
  ```bash
  npx vitest run src/utils/__tests__/selfHealing.test.ts --reporter=verbose 2>&1 | tail -30
  ```
- [ ] Expected: TypeScript compile error — `shadowHostSelector` does not exist on type `DomCandidate`. None of the 6 new tests pass yet.

---

#### Step 3 — Add `shadowHostSelector` to `DomCandidate` interface

- [ ] Open `src/utils/healingEngine.ts`.
- [ ] Locate the `DomCandidate` interface (starts at line 42). Find the last field before the closing `}` — it should be `interactionClasses?: string[];` (approximately line 61).
- [ ] Insert after `interactionClasses`:
  ```typescript
    // Phase 1b-ii: shadow-hosted candidate. When set, cssSelector is the inner-relative path.
    // Full locator: `${shadowHostSelector} >>> ${cssSelector}` with selectorType 'shadow-css'
    shadowHostSelector?: string | null;
  ```

---

#### Step 4 — Replace `pickBestSelector` with shadow-aware version

- [ ] Locate `function pickBestSelector` (line 170). Replace the **entire function body** (lines 170–183) with:

  ```typescript
  function pickBestSelector(c: DomCandidate): { bestSelector: string; bestType: string } {
    const sh = c.shadowHostSelector ?? null;

    // Playwright-native locators pierce shadow roots automatically — no CSS wrapping needed
    if (c.testId)    return { bestSelector: c.testId,    bestType: 'testid' };
    if (c.ariaLabel) {
      const role = c.role || c.tag || 'generic';
      return { bestSelector: `${role}:${c.ariaLabel}`, bestType: 'role' };
    }
    if (c.role && c.text) return { bestSelector: `${c.role}:${c.text}`, bestType: 'role' };
    if (c.placeholder)    return { bestSelector: c.placeholder, bestType: 'placeholder' };

    // CSS / XPath locators do NOT pierce shadow DOM — wrap when shadow-hosted
    if (c.id && c.id.length > 1) {
      const inner = `#${c.id}`;
      return sh
        ? { bestSelector: `${sh} >>> ${inner}`, bestType: 'shadow-css' }
        : { bestSelector: inner,                bestType: 'css' };
    }
    if (c.name) {
      const inner = `${c.tag}[name="${c.name}"]`;
      return sh
        ? { bestSelector: `${sh} >>> ${inner}`, bestType: 'shadow-css' }
        : { bestSelector: inner,                bestType: 'name' };
    }
    // XPath cannot pierce shadow DOM — skip when shadow-hosted, fall to cssSelector
    if (c.xpathSelector && !sh) return { bestSelector: c.xpathSelector, bestType: 'xpath' };
    // cssSelector last resort — guard against empty/null
    const innerCss = c.cssSelector || c.tag || 'unknown';
    return sh
      ? { bestSelector: `${sh} >>> ${innerCss}`, bestType: 'shadow-css' }
      : { bestSelector: innerCss,                bestType: 'css' };
  }
  ```

---

#### Step 5 — Run tests — confirm PASS

- [ ] Run:
  ```bash
  npx vitest run src/utils/__tests__/selfHealing.test.ts --reporter=verbose 2>&1 | tail -30
  ```
- [ ] Expected: All 6 new shadow-candidate tests pass. Existing tests including `SH-705` pass unchanged.

---

#### Step 6 — Full suite regression check

- [ ] Run:
  ```bash
  npx vitest run 2>&1 | tail -10
  ```
- [ ] Expected: Same pass/fail counts as before this task (only new tests were added; no existing tests broken).

---

#### Step 7 — Commit

- [ ] Run:
  ```bash
  git add src/utils/healingEngine.ts src/utils/__tests__/selfHealing.test.ts
  git commit -m "feat(healer): add shadowHostSelector to DomCandidate; shadow-aware pickBestSelector"
  ```

---

### Task 2 — Extend `DOM_SCANNER_IIFE` with shadow piercing block

**Files touched:**
- `src/utils/healingEngine.ts` (the `DOM_SCANNER_IIFE` string, lines 243–315)
- `src/utils/__tests__/selfHealing.test.ts`

---

#### Step 1 — Write failing SC-2 string-check tests

- [ ] Append a new `describe` block to `selfHealing.test.ts` (after the Task 1 block):

  ```typescript
  describe('DOM_SCANNER_IIFE — Phase 1b-ii shadow piercing', () => {
    it('SC-2: contains bestHostSel helper', () => {
      expect(DOM_SCANNER_IIFE).toContain('bestHostSel');
    });
    it('SC-2: contains shadowCandidates array', () => {
      expect(DOM_SCANNER_IIFE).toContain('shadowCandidates');
    });
    it('SC-2: contains break outer label', () => {
      expect(DOM_SCANNER_IIFE).toContain('break outer');
    });
    it('SC-2: contains shadowHostSelector field', () => {
      expect(DOM_SCANNER_IIFE).toContain('shadowHostSelector');
    });
    it('SC-2: contains hasShadow early-exit guard', () => {
      expect(DOM_SCANNER_IIFE).toContain('hasShadow');
    });
    it('SC-5: still contains the original 500-node regular scan line', () => {
      expect(DOM_SCANNER_IIFE).toContain('querySelectorAll(INTERACTIVE)).slice(0, 500)');
    });
  });
  ```

  > `DOM_SCANNER_IIFE` is already exported (`export const DOM_SCANNER_IIFE`). Confirm the import at the top of the test file includes it.

---

#### Step 2 — Run tests — confirm FAIL

- [ ] Run:
  ```bash
  npx vitest run src/utils/__tests__/selfHealing.test.ts --reporter=verbose 2>&1 | grep -A2 "DOM_SCANNER"
  ```
- [ ] Expected: 5 failures (`bestHostSel`, `shadowCandidates`, `break outer`, `shadowHostSelector`, `hasShadow` not found). The SC-5 check for `querySelectorAll(INTERACTIVE)).slice(0, 500)` may already pass since that line exists.

---

#### Step 3 — Extend `DOM_SCANNER_IIFE`

- [ ] Open `src/utils/healingEngine.ts`. Locate the `DOM_SCANNER_IIFE` string (line 243). Find the existing `return nodes.map(el => {` block near line 289 and its closing `});` near line 314.

  > **String escaping rule:** `DOM_SCANNER_IIFE` is a TypeScript backtick template literal. Any backslash in the embedded JavaScript must be doubled at the TypeScript level. The existing IIFE already uses this convention — e.g., `\\\\d+` in the TS source produces `\\d+` in the browser. Match that pattern exactly.

- [ ] Replace the final `return nodes.map(...)` statement and the closing `}` of the IIFE function with the extended version below. The replacement starts at `return nodes.map(el => {` and ends at the existing `};` that closes the IIFE function body (before the closing `` ` `` of the template literal).

  ```typescript
    // ── Shadow DOM piercing (Phase 1b-ii — one level only) ──────────────────
    function bestHostSel(host) {
      var dt = host.getAttribute && host.getAttribute('data-testid');
      if (dt) return '[data-testid="' + dt.replace(/\\\\/g, '\\\\\\\\').replace(/"/g, '\\\\"') + '"]';
      if (host.id && !isDynId(host.id)) return '#' + host.id;
      return null;
    }

    var allEls = document.querySelectorAll('*');
    var hasShadow = false;
    for (var i = 0; i < allEls.length; i++) {
      if (allEls[i].shadowRoot) { hasShadow = true; break; }
    }

    var shadowCandidates = [];
    if (hasShadow) {
      var hosts = Array.from(allEls).filter(function(el) {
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
    }

    var shadowMapped = shadowCandidates.map(function(item) {
      var el = item.el;
      var parent = el.parentElement;
      var siblings = parent ? Array.from(parent.children) : [];
      var parentCls = parent && typeof parent.className === 'string'
        ? parent.className.split(/\\s+/).filter(function(c) { return c && c.length >= 2 && c.length <= 40; })[0] || null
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
        cssSelector:        buildCss(el),
        xpathSelector:      null,
        shadowHostSelector: item.shadowHostSelector,
        interactionClasses: clsOf(el),
      };
    });

    return nodes.map(function(el) {
      var parent = el.parentElement;
      var siblings = parent ? Array.from(parent.children) : [];
      var parentCls = parent && typeof parent.className === 'string'
        ? parent.className.split(/\\s+/).filter(function(c) { return c && c.length >= 2 && c.length <= 40; })[0] || null
        : null;
      return {
        tag:          el.tagName.toLowerCase(),
        id:           (el.id && !isDynId(el.id)) ? el.id : null,
        testId:       el.getAttribute('data-testid') || null,
        ariaLabel:    el.getAttribute('aria-label') || null,
        role:         el.getAttribute('role') || null,
        text:         getText(el),
        classes:      filterClasses(el),
        placeholder:  el.getAttribute('placeholder') || null,
        name:         el.getAttribute('name') || null,
        parentTag:    parent ? parent.tagName.toLowerCase() : null,
        parentId:     (parent && parent.id && !isDynId(parent.id)) ? parent.id : null,
        parentClass:  parentCls,
        domDepth:     getDepth(el),
        siblingIndex: siblings.indexOf(el),
        cssSelector:  buildCss(el),
        interactionClasses: clsOf(el),
      };
    }).concat(shadowMapped);
  }
  ```

  > **Node cap summary:** ≤500 regular + ≤200 shadow = ≤700 candidates total per heal cycle. The `hasShadow` guard means pages with no shadow DOM incur zero overhead beyond the single `querySelectorAll('*')` pass (which is already done internally). If that scan is too expensive on huge DOMs, a future optimisation can scope it to known host tag names.

---

#### Step 4 — Run SC-2 string tests — confirm PASS

- [ ] Run:
  ```bash
  npx vitest run src/utils/__tests__/selfHealing.test.ts --reporter=verbose 2>&1 | grep -A2 "DOM_SCANNER"
  ```
- [ ] Expected: All 6 SC-2/SC-5 string-check tests pass.

---

#### Step 5 — Full suite regression check

- [ ] Run:
  ```bash
  npx vitest run 2>&1 | tail -10
  ```
- [ ] Expected: 0 new failures vs. Task 1 baseline.

---

#### Step 6 — Commit

- [ ] Run:
  ```bash
  git add src/utils/healingEngine.ts src/utils/__tests__/selfHealing.test.ts
  git commit -m "feat(healer): extend DOM_SCANNER_IIFE with shadow DOM piercing (hasShadow fast-path, 200-node cap)"
  ```

---

### Task 3 — TypeScript compile check + smoke test doc update

**Files touched:**
- `src/utils/healingEngine.ts` (verify only — `npx tsc --noEmit`)
- `src/utils/__tests__/selfHealing.test.ts`
- `docs/superpowers/tests/2026-06-27-phase1a-smoke-test.md`

---

#### Step 1 — TypeScript compile check

- [ ] Run:
  ```bash
  npx tsc --noEmit 2>&1 | grep -i "healingEngine\|DomCandidate\|error" | head -20
  ```
- [ ] Expected: No errors in `healingEngine.ts`. `shadowHostSelector` is an optional field (`?`) so all existing call sites that produce `DomCandidate` without it remain valid — TypeScript will not flag them.
- [ ] If errors appear, fix before proceeding.

---

#### Step 2 — Add SC-1 compile-documentation test

- [ ] Append one more test to `selfHealing.test.ts` inside a `describe('Phase 1b-ii — compile safety')` block:

  ```typescript
  describe('Phase 1b-ii — compile safety', () => {
    it('SC-1: DomCandidate interface has shadowHostSelector field (TypeScript compile verifies)', () => {
      // TypeScript compile (npx tsc --noEmit) is the primary gate.
      // This runtime test documents the field is accessible and correctly typed.
      const candidate: DomCandidate = {
        tag: 'button', id: null, testId: null, ariaLabel: null, role: null,
        text: null, classes: [], placeholder: null, name: null,
        parentTag: null, parentId: null, parentClass: null,
        domDepth: 0, siblingIndex: 0, cssSelector: 'button',
        shadowHostSelector: '[data-testid="host"]',
      };
      expect(candidate.shadowHostSelector).toBe('[data-testid="host"]');
    });
  });
  ```

---

#### Step 3 — Run SC-1 test — confirm PASS

- [ ] Run:
  ```bash
  npx vitest run src/utils/__tests__/selfHealing.test.ts --reporter=verbose 2>&1 | grep "SC-1"
  ```
- [ ] Expected: `✓ SC-1: DomCandidate interface has shadowHostSelector field (TypeScript compile verifies)`

---

#### Step 4 — Update smoke test doc

- [ ] Open `docs/superpowers/tests/2026-06-27-phase1a-smoke-test.md`.
- [ ] Append after the last existing section:

  ```markdown
  ---

  ## Phase 1b-ii Integration Test Notes (Playwright context required)

  **SC-3 / SC-4** — Shadow candidate scanner verification. jsdom does not support `shadowRoot` attachment, so these criteria cannot be verified with Vitest alone. Verify via Playwright against a real shadow DOM page:

  1. Record a step targeting a web component (e.g., an Ionic `<ion-button>` or a custom element with an open shadow root).
  2. Generate a spec and run it with `--headed` (Windows Server requires headed mode) against a page that contains at least one shadow host.
  3. After a failed locator triggers a heal cycle, inspect the heal log (`/api/heal` response body) — the `candidates[]` array should contain entries with `shadowHostSelector` set to the host's `data-testid` or `#id`.
  4. Confirm the healed locator uses `page.locator("hostSel").locator("inner")` chained form (Playwright's recommended shadow-piercing API) — **not** the raw `>>>` CSS combinator — if the executor was updated to translate `shadow-css` type. If the executor is not yet updated, the `>>>` combinator form will be logged; that is acceptable for Phase 1b-ii since Playwright's `locator()` honours `>>>` in CSS mode.
  5. Re-run the spec — it should pass without manual locator edits.

  ### Shadow DOM caps (Phase 1b-ii)

  | Limit | Value | Reason |
  |-------|-------|--------|
  | Shadow hosts scanned | 50 | Prevents scan timeout on component-heavy pages |
  | Inner nodes per host | 20 | Keeps total shadow candidates bounded |
  | Total shadow candidates | 200 (`break outer`) | Combined cap; regular scan cap remains 500 |
  ```

---

#### Step 5 — Run final full suite

- [ ] Run:
  ```bash
  npx vitest run 2>&1 | tail -10
  ```
- [ ] Expected: All Task 1 + Task 2 + SC-1 tests pass; zero regressions.

---

#### Step 6 — Commit

- [ ] Run:
  ```bash
  git add src/utils/healingEngine.ts src/utils/__tests__/selfHealing.test.ts
  git add -f docs/superpowers/tests/2026-06-27-phase1a-smoke-test.md
  git commit -m "chore: Phase 1b-ii compile check + smoke test integration notes"
  ```

---

## Success Criteria Summary

| ID | Criterion | Verified by |
|----|-----------|-------------|
| SC-1 | `DomCandidate` compiles with `shadowHostSelector?: string \| null` | `npx tsc --noEmit` + SC-1 test |
| SC-2 | `DOM_SCANNER_IIFE` string contains shadow piercing block (`bestHostSel`, `shadowCandidates`, `hasShadow`, `shadowHostSelector`, `break outer`) | Vitest string-check tests |
| SC-3 | Shadow candidates appear in `candidates[]` array during a real heal cycle | Manual Playwright smoke test |
| SC-4 | Healed locator for shadow-hosted element uses `shadow-css` type or Playwright-native locator | Manual Playwright smoke test |
| SC-5 | Original 500-node regular scan is preserved and not replaced | Vitest SC-5 string-check |
| SC-6 | `#id` on shadow candidate → `shadow-css` type with `hostSel >>> #id` selector | Vitest unit test |
| SC-7 | `cssSelector` last-resort on shadow candidate → `shadow-css` type | Vitest unit test |
| SC-8 | `testId` on shadow candidate → `testid` type (no wrapping; Playwright pierces natively) | Vitest unit test |
| SC-9 | `xpathSelector` is skipped for shadow candidates; falls to `shadow-css` cssSelector | Vitest unit test |

---

## Commit the Plan File

```bash
git add -f docs/superpowers/plans/2026-06-28-phase1b-ii-healer-shadow-scanner.md
git commit -m "docs: Phase 1b-ii implementation plan (healer shadow DOM scanner)"
```
