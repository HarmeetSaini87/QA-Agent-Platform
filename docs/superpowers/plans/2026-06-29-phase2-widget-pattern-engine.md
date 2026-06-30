# Phase 2 — Widget Pattern Engine Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace per-widget `if/else` treadmill in `content_script.js` with a data-driven `WIDGET_RULES` registry + `resolveWidget()` engine, wire new keywords (TOGGLE, RICH TEXT, MULTISELECT, STAR RATING) through all 5 consumers, add N17 normalisation rule, and extend the healer with a separate `wScore` sort key.

**Architecture:** A `WIDGET_RULES` array in `content_script.js` is evaluated by `resolveWidget(el)` on every click/fill event; the first matching rule overrides keyword, target element, and locator hint before `postStep()` is called. New keywords flow through a shared `keywordActions.ts` consumed by both `codegenGenerator.ts` (code emission) and the `__execWithLoc` helper in debug specs (live execution). The healer gains a `widgetRule` field on `DomCandidate` and a separate `wScore` tiebreaker sort key that never contaminates the 0–100 normalised score band.

**Tech Stack:** TypeScript (Vitest tests), ES5-compatible browser JS (content_script.js), JSON (keywords.json)

---

## File Map

| File | Action | Responsibility |
|------|--------|----------------|
| `src/utils/keywordActions.ts` | **Create** | Single source of truth for TOGGLE / RICH TEXT / MULTISELECT / STAR RATING Playwright recipes (toCode + execute) |
| `src/data/types.ts` | **Modify** | Add `FrameworkHints` interface; add `widgetRule?` and `frameworkHints?` to `Locator` |
| `src/utils/recorderParser.ts` | **Modify** | Add `widgetRule?` and `frameworkHints?` to `RecorderEvent`; pass-through in `parseRecorderEvent()`; add N17 to `normalizeRecordedSteps()` |
| `src/utils/interactionType.ts` | **Modify** | Register TOGGLE / RICH TEXT / MULTISELECT / STAR RATING / SLIDER in `KEYWORD_REQUIRED` |
| `src/data/keywords.json` | **Modify** | Add 4 new keyword entries to the Interactions category |
| `src/utils/codegenGenerator.ts` | **Modify** | Import `KEYWORD_RECIPES`; add `case` branches for the 4 new keywords in `stepCode()` and `__execWithLoc` string block |
| `src/utils/healingEngine.ts` | **Modify** | Add `widgetRule?` to `DomCandidate`; add `wScore` to `ScoredCandidate`; update `scoreCandidate()` and `scoreCandidates()` |
| `recorder-extension/content_script.js` | **Modify** | Add `detectFramework()`, `WIDGET_RULES` (20 rules), `resolveWidget()`, integrate into `handleClick()` and fill handler; add `widgetRule`/`frameworkHints` to `postStep()` payload |
| `src/utils/__tests__/widgetRules.test.ts` | **Create** | Engine contract tests + per-rule detect/root unit tests |
| `src/utils/__tests__/interactionType.test.ts` | **Modify** | Tests for the 4 new keywords in `KEYWORD_REQUIRED` |
| `src/utils/__tests__/recorderParser.test.ts` | **Modify** | N17 tests (single CLICK, cluster, different locator); N2a regression |
| `src/utils/__tests__/selfHealing.test.ts` | **Modify** | W-score tiebreaker tests (2 cases) |

---

## Task 1: Create `src/utils/keywordActions.ts`

**Files:**
- Create: `src/utils/keywordActions.ts`
- Test: `src/utils/__tests__/keywordActions.test.ts` (new, inline below)

- [ ] **Step 1.1: Write the failing test**

Create `src/utils/__tests__/keywordActions.test.ts`:

```typescript
import { describe, it, expect, vi } from 'vitest';
import { KEYWORD_RECIPES } from '../keywordActions';

describe('KEYWORD_RECIPES', () => {
  it('TOGGLE toCode emits a click comment', () => {
    const code = KEYWORD_RECIPES['TOGGLE'].toCode('page.locator("#sw")', '');
    expect(code).toContain('.click()');
    expect(code).toContain('toggle');
  });

  it('RICH TEXT toCode emits click + ControlOrMeta+A + pressSequentially', () => {
    const code = KEYWORD_RECIPES['RICH TEXT'].toCode('loc', 'Hello world');
    expect(code).toContain("press('ControlOrMeta+A')");
    expect(code).toContain('pressSequentially');
    expect(code).toContain('"Hello world"');
  });

  it('MULTISELECT toCode emits getByLabel calls for each option', () => {
    const code = KEYWORD_RECIPES['MULTISELECT'].toCode('loc', 'Option A, Option B');
    expect(code).toContain('getByLabel("Option A")');
    expect(code).toContain('getByLabel("Option B")');
  });

  it('STAR RATING toCode emits singular + plural fallback', () => {
    const code = KEYWORD_RECIPES['STAR RATING'].toCode('loc', '3');
    expect(code).toContain('"3 star"');
    expect(code).toContain('"3 stars"');
  });

  it('STAR RATING toCode defaults to 1 for invalid value', () => {
    const code = KEYWORD_RECIPES['STAR RATING'].toCode('loc', 'abc');
    expect(code).toContain('"1 star"');
  });

  it('RICH TEXT execute calls click, press, pressSequentially on locator', async () => {
    const loc = { click: vi.fn(), press: vi.fn(), pressSequentially: vi.fn() } as any;
    await KEYWORD_RECIPES['RICH TEXT'].execute(loc, 'hello');
    expect(loc.click).toHaveBeenCalledOnce();
    expect(loc.press).toHaveBeenCalledWith('ControlOrMeta+A');
    expect(loc.pressSequentially).toHaveBeenCalledWith('hello');
  });

  it('TOGGLE execute calls click on locator', async () => {
    const loc = { click: vi.fn() } as any;
    await KEYWORD_RECIPES['TOGGLE'].execute(loc, '');
    expect(loc.click).toHaveBeenCalledOnce();
  });
});
```

- [ ] **Step 1.2: Run test to verify it fails**

```
cd E:\AI Agent\qa-agent-platform-dev
npx vitest run src/utils/__tests__/keywordActions.test.ts
```

Expected: FAIL with `Cannot find module '../keywordActions'`

- [ ] **Step 1.3: Create `src/utils/keywordActions.ts`**

```typescript
import type { Locator } from '@playwright/test';

export interface KeywordRecipe {
  toCode(loc: string, value: string): string;
  execute(locator: Locator, value: string): Promise<void>;
}

export const KEYWORD_RECIPES: Record<string, KeywordRecipe> = {

  TOGGLE: {
    toCode:  (loc)     => `await ${loc}.click(); // toggle`,
    execute: async (l) => { await l.click(); },
  },

  // RICH TEXT — correct Playwright API:
  // .selectAll() does not exist on Locator. Use keyboard shortcut to select all.
  // .type() is deprecated; use .pressSequentially() for character-by-character input
  // which most rich text editors require (they intercept keystrokes, not paste events).
  'RICH TEXT': {
    toCode: (loc, value) => [
      `await ${loc}.click();`,
      `await ${loc}.press('ControlOrMeta+A');`,
      `await ${loc}.pressSequentially(${JSON.stringify(value)});`,
    ].join('\n'),
    execute: async (l, value) => {
      await l.click();
      await l.press('ControlOrMeta+A');
      await l.pressSequentially(value || '');
    },
  },

  // MULTISELECT — use getByLabel to avoid CSS selector injection from user-supplied values.
  // A label containing quotes, brackets, or backslashes breaks '[aria-label="..."]' syntax.
  MULTISELECT: {
    toCode: (loc, value) =>
      (value || '').split(',').map((v: string) =>
        `await ${loc}.getByLabel(${JSON.stringify(v.trim())}).click();`
      ).join('\n'),
    execute: async (l, value) => {
      for (const opt of (value || '').split(',')) {
        await l.getByLabel(opt.trim()).click();
      }
    },
  },

  // STAR RATING — escape value via getByLabel to avoid selector injection.
  'STAR RATING': {
    toCode: (loc, value) => {
      const stars = Math.max(1, parseInt(value || '1', 10));
      return [
        `const _star = ${loc}.getByLabel(${JSON.stringify(`${stars} star`)});`,
        `if (await _star.count() > 0) { await _star.click(); }`,
        `else { await ${loc}.getByLabel(${JSON.stringify(`${stars} stars`)}).click(); }`,
      ].join('\n');
    },
    execute: async (l, value) => {
      const stars = Math.max(1, parseInt(value || '1', 10));
      const singular = l.getByLabel(`${stars} star`);
      if (await singular.count() > 0) { await singular.click(); }
      else { await l.getByLabel(`${stars} stars`).click(); }
    },
  },
};
```

- [ ] **Step 1.4: Run test to verify it passes**

```
npx vitest run src/utils/__tests__/keywordActions.test.ts
```

Expected: PASS (7/7)

- [ ] **Step 1.5: Commit**

```
git add src/utils/keywordActions.ts src/utils/__tests__/keywordActions.test.ts
git commit -m "feat(p2): add keywordActions.ts — shared TOGGLE/RICH TEXT/MULTISELECT/STAR RATING recipes"
```

---

## Task 2: Extend `src/data/types.ts` — FrameworkHints + Locator fields

**Files:**
- Modify: `src/data/types.ts`

- [ ] **Step 2.1: Write the failing test**

Add this block to `src/utils/__tests__/selfHealing.test.ts` (it will compile-fail until types.ts is updated):

```typescript
// Type-check: FrameworkHints and Locator extension (compile-only guard)
import type { FrameworkHints } from '../../data/types';
it('FrameworkHints has all 23 required boolean fields', () => {
  const h: FrameworkHints = {
    angular: false, react: false, vue: false,
    primeng: false, materialAngular: false, materialReact: false,
    antDesign: false, reactFlow: false,
    jquery: false, jqueryUi: false, knockout: false, extjs: false,
    salesforceLwc: false, salesforceAura: false, sapUi5: false,
    blazor: false, aspNetWebForms: false, telerik: false, syncfusion: false,
    nextJs: false, nuxtJs: false,
    unknown: false,
  };
  expect(typeof h.angular).toBe('boolean');
});
```

- [ ] **Step 2.2: Run to verify compile fails**

```
npx vitest run src/utils/__tests__/selfHealing.test.ts 2>&1 | head -30
```

Expected: Type error — `FrameworkHints` not exported from `../../data/types`

- [ ] **Step 2.3: Add `FrameworkHints` interface and extend `Locator` in `src/data/types.ts`**

After the existing `export interface Locator { ... }` block (around line 182), add:

```typescript
// ── Phase 2: Widget Pattern Engine metadata ────────────────────────────────
export interface FrameworkHints {
  angular:         boolean;
  react:           boolean;
  vue:             boolean;
  primeng:         boolean;
  materialAngular: boolean;
  materialReact:   boolean;
  antDesign:       boolean;
  reactFlow:       boolean;
  jquery:          boolean;
  jqueryUi:        boolean;
  knockout:        boolean;
  extjs:           boolean;
  salesforceLwc:   boolean;
  salesforceAura:  boolean;
  sapUi5:          boolean;
  blazor:          boolean;
  aspNetWebForms:  boolean;
  telerik:         boolean;
  syncfusion:      boolean;
  nextJs:          boolean;
  nuxtJs:          boolean;
  unknown:         boolean;
}
```

Inside `export interface Locator { ... }` (after the `updatedBy?` line), add:

```typescript
  // ── Phase 2: Widget Pattern Engine ────────────────────────────────────────
  widgetRule?:     string | null;
  frameworkHints?: FrameworkHints | null;
```

- [ ] **Step 2.4: Run test to verify it passes**

```
npx vitest run src/utils/__tests__/selfHealing.test.ts 2>&1 | tail -10
```

Expected: The FrameworkHints type test passes; existing tests remain green.

- [ ] **Step 2.5: Commit**

```
git add src/data/types.ts src/utils/__tests__/selfHealing.test.ts
git commit -m "feat(p2): add FrameworkHints interface and Locator.widgetRule/frameworkHints fields"
```

---

## Task 3: Register new keywords in `interactionType.ts` and `keywords.json`

**Files:**
- Modify: `src/utils/interactionType.ts`
- Modify: `src/data/keywords.json`
- Modify: `src/utils/__tests__/interactionType.test.ts`

- [ ] **Step 3.1: Write the failing tests**

Add to `src/utils/__tests__/interactionType.test.ts`:

```typescript
describe('Phase 2 new keywords in KEYWORD_REQUIRED', () => {
  it('TOGGLE requires checkable', () => {
    expect(requiredClasses('TOGGLE')).toEqual(['checkable']);
    expect(isCompatible('TOGGLE', ['checkable'])).toBe(true);
    expect(isCompatible('TOGGLE', ['clickable'])).toBe(false);
  });
  it('RICH TEXT requires fillable', () => {
    expect(requiredClasses('RICH TEXT')).toEqual(['fillable']);
    expect(isCompatible('RICH TEXT', ['fillable'])).toBe(true);
    expect(isCompatible('RICH TEXT', ['clickable'])).toBe(false);
  });
  it('MULTISELECT requires selectable', () => {
    expect(requiredClasses('MULTISELECT')).toEqual(['selectable']);
  });
  it('STAR RATING requires clickable', () => {
    expect(requiredClasses('STAR RATING')).toEqual(['clickable']);
  });
  it('SLIDER requires fillable', () => {
    expect(requiredClasses('SLIDER')).toEqual(['fillable']);
  });
});
```

- [ ] **Step 3.2: Run to verify failures**

```
npx vitest run src/utils/__tests__/interactionType.test.ts
```

Expected: 5 new tests fail — `requiredClasses('TOGGLE')` returns `null` etc.

- [ ] **Step 3.3: Add entries to `KEYWORD_REQUIRED` in `src/utils/interactionType.ts`**

In the `KEYWORD_REQUIRED` object (after the `'DATE PICKER'` line):

```typescript
  // Phase 2 widget keywords
  'TOGGLE':      ['checkable'],
  'RICH TEXT':   ['fillable'],
  'MULTISELECT': ['selectable'],
  'STAR RATING': ['clickable'],
  'SLIDER':      ['fillable'],   // Phase 3 stub — registered now so the gate exists
```

- [ ] **Step 3.4: Run to verify tests pass**

```
npx vitest run src/utils/__tests__/interactionType.test.ts
```

Expected: All tests pass (including pre-existing ones).

- [ ] **Step 3.5: Add new keyword entries to `src/data/keywords.json`**

Inside the `"Interactions"` category array, after the `"DATE PICKER"` entry, add:

```json
{ "key": "TOGGLE",      "label": "Toggle Switch",   "needsLocator": true,  "needsValue": false, "valueHint": "",
  "helpLabel": "Toggles a switch or checkbox on or off",
  "tooltip": { "what": "Clicks a toggle switch or ARIA switch to change its state.",
               "example": "Locator: [aria-label='Dark mode']",
               "tip": "Use after recording to verify the toggle state changed." }},
{ "key": "RICH TEXT",   "label": "Type Rich Text",  "needsLocator": true,  "needsValue": true,  "valueHint": "Text to type in editor",
  "helpLabel": "Types content into a rich text editor (Quill, TipTap, CKEditor, Froala)",
  "tooltip": { "what": "Clears and types into a rich text editor.",
               "example": "Value: Hello world",
               "tip": "Plain text only — HTML tags in the value are not interpreted." }},
{ "key": "MULTISELECT", "label": "Multi Select",    "needsLocator": true,  "needsValue": true,  "valueHint": "Option A, Option B",
  "helpLabel": "Selects one or more options from a multi-select widget",
  "tooltip": { "what": "Selects multiple options by label.",
               "example": "Value: Option A, Option B",
               "tip": "Separate option labels with commas." }},
{ "key": "STAR RATING", "label": "Set Star Rating", "needsLocator": true,  "needsValue": true,  "valueHint": "e.g. 3",
  "helpLabel": "Sets a star rating value (e.g. 3 for 3 stars)",
  "tooltip": { "what": "Clicks the Nth star in a rating widget.",
               "example": "Value: 3",
               "tip": "Value must be a number matching the star position." }}
```

- [ ] **Step 3.6: Verify JSON is valid**

```
node -e "require('./src/data/keywords.json'); console.log('OK')"
```

Expected: `OK`

- [ ] **Step 3.7: Commit**

```
git add src/utils/interactionType.ts src/data/keywords.json src/utils/__tests__/interactionType.test.ts
git commit -m "feat(p2): register TOGGLE/RICH TEXT/MULTISELECT/STAR RATING/SLIDER in interactionType and keywords.json"
```

---

## Task 4: Extend `src/utils/recorderParser.ts` — RecorderEvent fields + N17

**Files:**
- Modify: `src/utils/recorderParser.ts`
- Modify: `src/utils/__tests__/recorderParser.test.ts`

- [ ] **Step 4.1: Write the failing tests**

Add to `src/utils/__tests__/recorderParser.test.ts`:

```typescript
describe('N17 — CLICK cluster before RICH TEXT on same locator', () => {
  it('drops single CLICK immediately before RICH TEXT on same locator', () => {
    const steps = [
      makeStep({ keyword: 'CLICK',     locator: '#editor' }),
      makeStep({ keyword: 'RICH TEXT', locator: '#editor', value: 'Hello' }),
    ];
    const result = normalizeRecordedSteps(steps);
    expect(result).toHaveLength(1);
    expect(result[0].keyword).toBe('RICH TEXT');
  });

  it('drops CLICK cluster (two CLICKs) before RICH TEXT on same locator', () => {
    const steps = [
      makeStep({ keyword: 'CLICK',     locator: '#editor' }),
      makeStep({ keyword: 'CLICK',     locator: '#editor' }),
      makeStep({ keyword: 'RICH TEXT', locator: '#editor', value: 'Hello' }),
    ];
    const result = normalizeRecordedSteps(steps);
    expect(result).toHaveLength(1);
    expect(result[0].keyword).toBe('RICH TEXT');
  });

  it('does NOT drop CLICK on a different locator', () => {
    const steps = [
      makeStep({ keyword: 'CLICK',     locator: '#toolbar-btn' }),
      makeStep({ keyword: 'RICH TEXT', locator: '#editor', value: 'Hello' }),
    ];
    expect(normalizeRecordedSteps(steps)).toHaveLength(2);
  });
});

describe('N2a regression after widget engine', () => {
  it('still drops PrimeNG session-id clicks even after widget engine reroutes primary interaction', () => {
    const steps = [
      makeStep({ keyword: 'CLICK',      locator: '#pn_id_7_panel' }),
      makeStep({ keyword: 'DATE PICKER',locator: 'p-calendar[formcontrolname="dob"]', value: '01/01/2025' }),
    ];
    const result = normalizeRecordedSteps(steps);
    expect(result).toHaveLength(1);
    expect(result[0].keyword).toBe('DATE PICKER');
  });
});
```

- [ ] **Step 4.2: Run to verify failures**

```
npx vitest run src/utils/__tests__/recorderParser.test.ts 2>&1 | grep -E "FAIL|PASS|N17"
```

Expected: N17 tests fail (no rule exists yet); N2a test should already pass (N2a targets `#pn_id_7_panel`).

- [ ] **Step 4.3: Add `widgetRule?` and `frameworkHints?` to `RecorderEvent` interface in `recorderParser.ts`**

In `export interface RecorderEvent { ... }` (after the `enrichRfDrop?` line, around line 43):

```typescript
  // ── Phase 2: Widget Pattern Engine ──────────────────────────────────────────
  widgetRule?:     string | null;
  frameworkHints?: import('../data/types').FrameworkHints | null;
```

- [ ] **Step 4.4: Pass-through `widgetRule` and `frameworkHints` in `parseRecorderEvent()`**

In `parseRecorderEvent()`, inside the step spread (after the `rfAction` spread around line 436), the step is assembled as `ScriptStep`. The Locator is created/updated separately. We need to persist these to the Locator. 

In the `if (!noLocatorKeywords.has(keyword) && decoded.selector)` block, inside the `else` branch where `createLocator` is called (step 2 path around line 393–412), after `locatorCreated = created;` add:

```typescript
      // Phase 2: persist widget metadata to the locator repo entry
      if (event.widgetRule !== undefined || event.frameworkHints !== undefined) {
        const current = findById(LOCATORS, newLoc.id) as import('../data/types').Locator | undefined;
        if (current) {
          upsert(LOCATORS, {
            ...current,
            widgetRule:     event.widgetRule     ?? null,
            frameworkHints: event.frameworkHints ?? null,
            updatedAt:      new Date().toISOString(),
          });
        }
      }
```

Also in the `if (existing)` branch (around line 376–392), inside the `if (event.healingProfile && !existing.healingProfile)` upsert call, add `widgetRule` and `frameworkHints` to the upsert object:

```typescript
          widgetRule:     event.widgetRule     ?? existing.widgetRule     ?? null,
          frameworkHints: event.frameworkHints ?? existing.frameworkHints ?? null,
```

- [ ] **Step 4.5: Add N17 to `normalizeRecordedSteps()` in `recorderParser.ts`**

In `normalizeRecordedSteps()`, after the `N5b` block (around line 622) and before `N6`:

```typescript
  // N17 — CLICK cluster before RICH TEXT on same locator → drop all CLICKs
  // Walk backwards from each RICH TEXT step and drop all preceding CLICKs on the same locator.
  // Why after N5/N5b: N5 only targets CLICK→FILL/SELECT; RICH TEXT is neither.
  // Why before N9: N9 (dual-locator collapse) must see the already-cleaned array to avoid
  //   treating a dropped-CLICK locator as a valid dual-emit pair.
  const richTextLocators = new Set(
    out.filter(s => kw(s) === 'RICH TEXT').map(s => locKey(s))
  );
  if (richTextLocators.size > 0) {
    out = out.filter((step, i, arr) => {
      if (kw(step) !== 'CLICK') return true;
      const lk = locKey(step);
      if (!richTextLocators.has(lk)) return true;
      // Drop this CLICK only if a RICH TEXT on the same locator appears anywhere after position i
      return !arr.slice(i + 1).some(s =>
        kw(s) === 'RICH TEXT' && locKey(s) === lk
      );
    });
  }
```

- [ ] **Step 4.6: Run to verify tests pass**

```
npx vitest run src/utils/__tests__/recorderParser.test.ts
```

Expected: All tests pass including the 4 new ones.

- [ ] **Step 4.7: Commit**

```
git add src/utils/recorderParser.ts src/utils/__tests__/recorderParser.test.ts
git commit -m "feat(p2): add RecorderEvent.widgetRule/frameworkHints pass-through and N17 CLICK-before-RICH-TEXT rule"
```

---

## Task 5: Update `src/utils/codegenGenerator.ts` — delegate to `KEYWORD_RECIPES`

**Files:**
- Modify: `src/utils/codegenGenerator.ts`

Context: `codegenGenerator.ts` has two keyword dispatch paths that need the new cases:
1. `stepCode()` function (around line 554) — the main `switch (kw)` block that emits Playwright code for each step.
2. `__execWithLoc` string block (around line 2018–2090) — the inline healing fallback function pushed as string literals. This is also the execution path used by the debugger (which generates a debug spec via `generateDebugSpec` and runs it as a subprocess).

Both paths must add TOGGLE, RICH TEXT, MULTISELECT, STAR RATING.

- [ ] **Step 5.1: Write the failing test**

Add to `src/utils/__tests__/codegenGenerator.test.ts` (or create if it doesn't exist):

```typescript
import { describe, it, expect } from 'vitest';
// Import the internal stepCode function for unit testing, if exported.
// If not exported, test via generateSpec with a minimal script.
// Since stepCode is not directly exported, we test the keyword output via
// generating a tiny spec and checking the output string.
import { generateSpec } from '../codegenGenerator';

function makeScript(keyword: string, locator: string, value: string) {
  return {
    id: 'test', title: 'Test', projectId: 'p1', createdBy: 'u1',
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    steps: [{
      id: 's1', order: 1, keyword, locator, locatorType: 'css', value,
      description: '', screenshot: false, valueMode: 'static' as const, testData: [],
    }],
  };
}

describe('codegenGenerator — new keyword dispatch', () => {
  it('TOGGLE emits .click() with toggle comment', () => {
    const spec = generateSpec(makeScript('TOGGLE', '#sw', ''), [], null, {});
    expect(spec).toContain('.click()');
    expect(spec).toContain('toggle');
  });

  it('RICH TEXT emits press(ControlOrMeta+A) + pressSequentially', () => {
    const spec = generateSpec(makeScript('RICH TEXT', '#ed', 'Hello'), [], null, {});
    expect(spec).toContain("press('ControlOrMeta+A')");
    expect(spec).toContain('pressSequentially("Hello")');
  });

  it('MULTISELECT emits getByLabel clicks for each comma-separated option', () => {
    const spec = generateSpec(makeScript('MULTISELECT', '#ms', 'A, B'), [], null, {});
    expect(spec).toContain('getByLabel("A").click()');
    expect(spec).toContain('getByLabel("B").click()');
  });

  it('STAR RATING emits singular + plural getByLabel', () => {
    const spec = generateSpec(makeScript('STAR RATING', '#sr', '4'), [], null, {});
    expect(spec).toContain('"4 star"');
    expect(spec).toContain('"4 stars"');
  });
});
```

- [ ] **Step 5.2: Run to verify failures**

```
npx vitest run src/utils/__tests__/codegenGenerator.test.ts 2>&1 | grep -E "FAIL|PASS|keyword"
```

Expected: The 4 new tests fail — the switch falls through to `// ⚠ Unknown keyword`.

- [ ] **Step 5.3: Add import of KEYWORD_RECIPES at the top of `codegenGenerator.ts`**

After the existing imports (find the last `import` line, typically around line 10–15):

```typescript
import { KEYWORD_RECIPES } from './keywordActions';
```

- [ ] **Step 5.4: Add new cases to the `stepCode()` switch in `codegenGenerator.ts`**

In the main keyword `switch (kw)` block in `stepCode()` (the function around line 554), find the `case 'DATE PICKER':` block. After the DATE PICKER case (and before the default/fallthrough), add:

```typescript
    case 'TOGGLE':
    case 'RICH TEXT':
    case 'MULTISELECT':
    case 'STAR RATING': {
      const recipe = KEYWORD_RECIPES[kw];
      if (!recipe) return line(`// ⚠ Unknown keyword: ${kw}`);
      if (!locExpr) return line(`// ${kw}: missing locator`);
      return line(recipe.toCode(locExpr, step.value || ''));
    }
```

(Note: `locExpr` is the Playwright locator expression string already computed earlier in `stepCode()`. Check the exact variable name used in the DATE PICKER case — it should be the same `locExpr`.)

- [ ] **Step 5.5: Add new cases to `__execWithLoc` string block in `codegenGenerator.ts`**

In the `__execWithLoc` string block (around line 2018), after the `'SELECT'` case line, add these `.push()` calls before the closing of the switch:

```typescript
  lines.push(`    case 'TOGGLE': await loc.click(); break;`);
  lines.push(`    case 'RICH TEXT': await loc.click(); await loc.press('ControlOrMeta+A'); await loc.pressSequentially(value || ''); break;`);
  lines.push(`    case 'MULTISELECT': { for (const __ms_opt of (value || '').split(',')) { await loc.getByLabel(__ms_opt.trim()).click(); } break; }`);
  lines.push(`    case 'STAR RATING': { const __sr_n = Math.max(1, parseInt(value || '1', 10)); const __sr_s = loc.getByLabel(__sr_n + ' star'); if (await __sr_s.count() > 0) { await __sr_s.click(); } else { await loc.getByLabel(__sr_n + ' stars').click(); } break; }`);
```

- [ ] **Step 5.6: Run to verify tests pass**

```
npx vitest run src/utils/__tests__/codegenGenerator.test.ts
```

Expected: All 4 new tests pass; existing tests unchanged.

- [ ] **Step 5.7: Run full test suite to catch any regressions**

```
npx vitest run
```

Expected: All tests pass.

- [ ] **Step 5.8: Commit**

```
git add src/utils/codegenGenerator.ts
git commit -m "feat(p2): wire TOGGLE/RICH TEXT/MULTISELECT/STAR RATING into codegenGenerator via KEYWORD_RECIPES"
```

---

## Task 6: Extend `src/utils/healingEngine.ts` — `widgetRule` + `wScore` tiebreaker

**Files:**
- Modify: `src/utils/healingEngine.ts`
- Modify: `src/utils/__tests__/selfHealing.test.ts`

Context: The current `ScoredCandidate` has `score: number` (0–100). Phase 2 adds `wScore: number` (0 or 1). `scoreCandidates()` sorts by `score desc` then `wScore desc`. `wScore` is NEVER added to `score` — adding it into the normalised band destroys tiebreaking at the ceiling (two candidates both at 100 after `Math.min(100, 100+5)=100` become indistinguishable).

- [ ] **Step 6.1: Write the failing tests**

Add to `src/utils/__tests__/selfHealing.test.ts`:

```typescript
describe('Phase 2 — wScore widget rule tiebreaker', () => {
  it('same-widgetRule candidate wins tiebreaker when normalised scores are equal', () => {
    // Both candidates have testId='cal' → same normalised score
    // The one matching the profile's widgetRule should rank first
    const profile = makeHealingProfile({
      testId: 'cal', widgetRule: 'primeng-calendar',
    });
    const withWidget    = makeCandidate({ testId: 'cal', widgetRule: 'primeng-calendar' });
    const withoutWidget = makeCandidate({ testId: 'cal', widgetRule: null });
    const [first] = scoreCandidates(profile, [withoutWidget, withWidget]);
    expect((first.candidate as any).widgetRule).toBe('primeng-calendar');
  });

  it('higher normalised score wins over widget rule match', () => {
    // widgetMatch has a weaker CSS locator → lower normalised score
    // betterFit has testId → higher normalised score but no widgetRule match
    const profile = makeHealingProfile({
      testId: 'cal', widgetRule: 'primeng-calendar',
    });
    const widgetMatch = makeCandidate({ cssSelector: 'div.cal', widgetRule: 'primeng-calendar' });
    const betterFit   = makeCandidate({ testId: 'cal',          widgetRule: null });
    const [first] = scoreCandidates(profile, [widgetMatch, betterFit]);
    expect((first.candidate as any).widgetRule).toBeNull();
  });

  it('scoreCandidate returns wScore=1 when widgetRule matches profile', () => {
    const profile = makeHealingProfile({ testId: 'x', widgetRule: 'aria-switch' });
    const c       = makeCandidate({ testId: 'x', widgetRule: 'aria-switch' });
    const result  = scoreCandidate(profile, c);
    expect((result as any).wScore).toBe(1);
  });

  it('scoreCandidate returns wScore=0 when no widgetRule match', () => {
    const profile = makeHealingProfile({ testId: 'x', widgetRule: 'aria-switch' });
    const c       = makeCandidate({ testId: 'x', widgetRule: null });
    const result  = scoreCandidate(profile, c);
    expect((result as any).wScore).toBe(0);
  });
});
```

Note: `makeHealingProfile` and `makeCandidate` are helpers already used in the existing selfHealing test file. Check the existing file for their signatures. If `makeHealingProfile` doesn't accept `widgetRule`, extend it to pass the field directly on the returned object.

- [ ] **Step 6.2: Run to verify failures**

```
npx vitest run src/utils/__tests__/selfHealing.test.ts 2>&1 | grep -E "wScore|FAIL|PASS"
```

Expected: 4 new tests fail — `wScore` property undefined on `ScoredCandidate`.

- [ ] **Step 6.3: Add `widgetRule?` to `DomCandidate` in `healingEngine.ts`**

In `export interface DomCandidate { ... }` (after the `shadowHostSelector?` line, around line 64):

```typescript
  // Phase 2: widget rule name from resolveWidget() — separate tiebreaker sort key in scoreCandidates
  widgetRule?: string | null;
```

- [ ] **Step 6.4: Add `wScore` to `ScoredCandidate` in `healingEngine.ts`**

In `export interface ScoredCandidate { ... }` (after the `score` line, around line 72):

```typescript
  wScore:       number;   // 1 if candidate.widgetRule matches profile.widgetRule, else 0
```

- [ ] **Step 6.5: Update `scoreCandidate()` to compute and return `wScore`**

The current `scoreCandidate()` ends with:

```typescript
  return { candidate, rawScore: raw, score, breakdown: bd, bestSelector, bestType };
```

Change it to:

```typescript
  const wScore = (
    (profile as any).widgetRule &&
    candidate.widgetRule === (profile as any).widgetRule
  ) ? 1 : 0;

  return { candidate, rawScore: raw, score, breakdown: bd, bestSelector, bestType, wScore };
```

Note: `HealingProfile` doesn't have `widgetRule` yet — casting to `any` for now is correct; the field will be populated from the recorder event when available. Alternatively, add `widgetRule?: string | null` to `HealingProfile` in `types.ts` if it doesn't already exist there. Check `HealingProfile` in `types.ts` first.

- [ ] **Step 6.6: Check `HealingProfile` in `src/data/types.ts` and add `widgetRule` if missing**

```typescript
grep -n "interface HealingProfile" src/data/types.ts
```

If `HealingProfile` does not already have `widgetRule?: string | null`, add it after the last field of `HealingProfile`:

```typescript
  widgetRule?: string | null;
```

- [ ] **Step 6.7: Update `scoreCandidates()` to sort by `score desc` then `wScore desc`**

Current sort in `scoreCandidates()`:

```typescript
    .sort((a, b) => b.score - a.score);
```

Change to:

```typescript
    .sort((a, b) =>
      b.score  !== a.score  ? b.score  - a.score  :  // primary: normalised score
      b.wScore !== a.wScore ? b.wScore - a.wScore :  // tiebreaker: widget rule match
      0
    );
```

- [ ] **Step 6.8: Run to verify tests pass**

```
npx vitest run src/utils/__tests__/selfHealing.test.ts
```

Expected: All tests pass (98+ passing including the 4 new wScore tests).

- [ ] **Step 6.9: Commit**

```
git add src/utils/healingEngine.ts src/utils/__tests__/selfHealing.test.ts src/data/types.ts
git commit -m "feat(p2): add DomCandidate.widgetRule and wScore separate tiebreaker sort key in healingEngine"
```

---

## Task 7: Add `detectFramework()`, `WIDGET_RULES`, `resolveWidget()` to `content_script.js`

**Files:**
- Modify: `recorder-extension/content_script.js`

This is the largest single change. It is browser JS (ES5-compatible — use `var`, `function`, no arrow functions except in WIDGET_RULES detect/root lambdas which are fine since they don't need ES5 compat in modern Chrome extensions).

- [ ] **Step 7.1: Add module-scoped `_frameworkHints` variable**

Near the top of the IIFE where module-scoped vars are declared (around the `let _active = false` block, line ~50), add:

```js
  var _frameworkHints = null;  // set by detectFramework() at startRecording
```

- [ ] **Step 7.2: Add `detectFramework()` function**

After the existing `attachToRoot(root)` function (around line 2729), add:

```js
  // ── Phase 2: Framework detector ──────────────────────────────────────────────
  // Runs once at startRecording. Used to tune widget rule strategy priority only.
  // Rules work correctly when _frameworkHints is all-false — this is a perf optimisation.
  // SPA caveat: detectAt='session-start'; hints may lag SPA navigation.
  function detectFramework() {
    var d = document;
    var w = window;
    var hints = {
      angular:         !!(w.ng || w.getAllAngularRootElements || d.querySelector('[ng-version]')),
      react:           !!(w.__REACT_DEVTOOLS_GLOBAL_HOOK__ || d.querySelector('[data-reactroot]')),
      vue:             !!(w.__vue_app__ || w.Vue),
      primeng:         !!d.querySelector('p-button,p-dropdown,p-calendar,p-table,p-inputtext'),
      materialAngular: !!d.querySelector('mat-select,mat-form-field,mat-datepicker,mat-slide-toggle'),
      materialReact:   !!d.querySelector('[class*="MuiButton"],[class*="MuiInput"]'),
      antDesign:       !!d.querySelector('[class*="ant-btn"],[class*="ant-input"],[class*="ant-picker"]'),
      reactFlow:       !!d.querySelector('.react-flow,[data-nodeid]'),
      jquery:          !!(w.jQuery || w.$),
      jqueryUi:        !!(w.jQuery && w.jQuery.ui),
      knockout:        !!(w.ko || w.knockout),
      extjs:           !!(w.Ext && w.Ext.define),
      salesforceLwc:   !!d.querySelector('lightning-button,lightning-input'),
      salesforceAura:  !!(w.$A),
      sapUi5:          !!(w.sap && w.sap.ui),
      blazor:          !!(w.Blazor || w._blazor),
      aspNetWebForms:  !!(d.getElementById('__VIEWSTATE') || d.querySelector('[id^="ctl00_"]')),
      telerik:         !!(w.Telerik || d.querySelector('[class*="RadGrid"],[class*="RadDatePicker"]')),
      syncfusion:      !!d.querySelector('[class*="e-grid"],[class*="e-input"]'),
      nextJs:          !!(w.__NEXT_DATA__),
      nuxtJs:          !!(w.__NUXT__),
      unknown:         false,
    };
    // unknown = true only when NO framework signal was detected at all
    hints.unknown = !Object.keys(hints).some(function(k) { return k !== 'unknown' && hints[k]; });
    return hints;
  }
```

- [ ] **Step 7.3: Add `WIDGET_RULES` array**

After `detectFramework()`, add the full WIDGET_RULES array:

```js
  // ── Phase 2: Widget Pattern Rules ────────────────────────────────────────────
  // Ordered most-specific first. The first matching rule wins.
  // Adding a new widget family = adding one rule object here. No engine change needed.
  var WIDGET_RULES = [
    // ── Date Pickers ───────────────────────────────────────────────────────────
    { name: 'primeng-calendar',
      detect: function(el) { return !!el.closest('p-calendar'); },
      root:   function(el) { return el.closest('p-calendar'); },
      keyword: 'DATE PICKER', interactionClass: 'clickable',
      noIdLocator: false, locatorHint: 'formcontrolname' },

    { name: 'material-datepicker',
      detect: function(el) { return !!el.closest('mat-datepicker-toggle,mat-datepicker,.mat-datepicker-content'); },
      root:   function(el) { return el.closest('mat-form-field') || el.closest('mat-datepicker-toggle'); },
      keyword: 'DATE PICKER', interactionClass: 'clickable',
      noIdLocator: false, locatorHint: 'aria-label' },

    { name: 'jquery-ui-datepicker',
      detect: function(el) { return el.classList.contains('hasDatepicker') || !!el.closest('.ui-datepicker'); },
      root:   function(el) { return el.closest('.hasDatepicker') || el; },
      keyword: 'DATE PICKER', interactionClass: 'clickable',
      noIdLocator: false, locatorHint: 'testid' },

    { name: 'flatpickr',
      detect: function(el) { return !!el.closest('.flatpickr-calendar') || el.classList.contains('flatpickr-input'); },
      root:   function(el) { return el.closest('[data-input]') || document.querySelector('.flatpickr-input') || el; },
      keyword: 'DATE PICKER', interactionClass: 'clickable',
      noIdLocator: false, locatorHint: 'testid' },

    { name: 'bootstrap-datepicker',
      detect: function(el) { return !!el.closest('.datepicker') || !!el.closest('[data-provide="datepicker"]'); },
      root:   function(el) { return el.closest('[data-provide="datepicker"]') || el; },
      keyword: 'DATE PICKER', interactionClass: 'clickable',
      noIdLocator: false, locatorHint: 'testid' },

    { name: 'kendo-datepicker',
      detect: function(el) { return !!el.closest('[data-role="datepicker"]') || !!el.closest('.k-datepicker'); },
      root:   function(el) { return el.closest('[data-role="datepicker"]') || el.closest('.k-datepicker'); },
      keyword: 'DATE PICKER', interactionClass: 'clickable',
      noIdLocator: false, locatorHint: 'testid' },

    { name: 'ant-datepicker',
      detect: function(el) { return !!el.closest('.ant-picker') || !!el.closest('.ant-picker-dropdown'); },
      root:   function(el) { return el.closest('.ant-picker'); },
      keyword: 'DATE PICKER', interactionClass: 'clickable',
      noIdLocator: false, locatorHint: 'aria-label' },

    { name: 'native-date-input',
      detect: function(el) { return el.matches && el.matches('input[type="date"],input[type="datetime-local"],input[type="month"],input[type="week"],input[type="time"]'); },
      root:   function(el) { return el; },
      keyword: 'DATE PICKER', interactionClass: 'fillable',
      noIdLocator: false, locatorHint: 'universal' },

    // ── Toggles ────────────────────────────────────────────────────────────────
    { name: 'primeng-inputswitch',
      detect: function(el) { return !!el.closest('p-inputswitch'); },
      root:   function(el) { return el.closest('p-inputswitch'); },
      keyword: 'TOGGLE', interactionClass: 'checkable',
      noIdLocator: false, locatorHint: 'formcontrolname' },

    { name: 'material-slide-toggle',
      detect: function(el) { return !!el.closest('mat-slide-toggle'); },
      root:   function(el) { return el.closest('mat-slide-toggle'); },
      keyword: 'TOGGLE', interactionClass: 'checkable',
      noIdLocator: false, locatorHint: 'aria-label' },

    { name: 'aria-switch',
      detect: function(el) { return el.getAttribute('role') === 'switch' || !!el.closest('[role="switch"]'); },
      root:   function(el) { return el.closest('[role="switch"]') || el; },
      keyword: 'TOGGLE', interactionClass: 'checkable',
      noIdLocator: false, locatorHint: 'aria-label' },

    // ── Rich Text Editors ──────────────────────────────────────────────────────
    { name: 'quill-editor',
      detect: function(el) { return !!el.closest('.ql-editor'); },
      root:   function(el) { return el.closest('.ql-container') || el.closest('.ql-editor'); },
      keyword: 'RICH TEXT', interactionClass: 'fillable',
      noIdLocator: false, locatorHint: 'testid' },

    { name: 'tiptap-prosemirror',
      detect: function(el) { return el.classList.contains('ProseMirror') || !!el.closest('.ProseMirror'); },
      root:   function(el) { return el.closest('[data-testid]') || el.closest('.ProseMirror'); },
      keyword: 'RICH TEXT', interactionClass: 'fillable',
      noIdLocator: false, locatorHint: 'testid' },

    { name: 'ckeditor',
      detect: function(el) { return !!el.closest('.ck-editor__editable'); },
      root:   function(el) { return el.closest('.ck-editor') || el; },
      keyword: 'RICH TEXT', interactionClass: 'fillable',
      noIdLocator: false, locatorHint: 'aria-label' },

    { name: 'froala',
      detect: function(el) { return !!el.closest('.fr-element'); },
      root:   function(el) { return el.closest('.fr-wrapper') || el; },
      keyword: 'RICH TEXT', interactionClass: 'fillable',
      noIdLocator: false, locatorHint: 'testid' },

    // contenteditable-richtext: heuristic — multi-child contenteditable or one with block elements.
    // Single-paragraph contenteditable (children.length===1, no <br>/<p>/<ul>) is NOT claimed
    // and falls through to plain fill behaviour. Boundary pinned by widgetRules.test.ts fixtures.
    { name: 'contenteditable-richtext',
      detect: function(el) {
        var t = el.closest('[contenteditable="true"]');
        return !!t && (t.children.length > 1 || !!t.querySelector('p,br,h1,h2,ul,ol'));
      },
      root: function(el) { return el.closest('[contenteditable="true"]'); },
      keyword: 'RICH TEXT', interactionClass: 'fillable',
      noIdLocator: false, locatorHint: 'aria-label' },

    // ── Legacy .NET — ID suppression only ─────────────────────────────────────
    // keyword:null and interactionClass:null = no keyword/gate override; only suppress bad ID strategy
    { name: 'aspnet-webforms',
      detect: function(el) { return /^ctl\d{2}_/.test(el.id || ''); },
      root:   function(el) { return el; },
      keyword: null, interactionClass: null,
      noIdLocator: true, locatorHint: 'universal' },

    { name: 'extjs-component',
      detect: function(el) { return /^ext-gen\d+$|^x-auto-\d+$/.test(el.id || '') || !!el.closest('[id^="ext-gen"]'); },
      root:   function(el) { return el.closest('[data-ref],[data-componentid]') || el; },
      keyword: null, interactionClass: null,
      noIdLocator: true, locatorHint: 'testid' },

    { name: 'gwt-component',
      detect: function(el) { return /^gwt-uid-\d+$/.test(el.id || '') || el.classList.contains('gwt-Button'); },
      root:   function(el) { return el; },
      keyword: null, interactionClass: null,
      noIdLocator: true, locatorHint: 'universal' },

    // ── Phase 3+ stubs (detect always returns false; activated by replacing with real logic) ───
    { name: 'slider-range',       detect: function() { return false; }, root: function(el) { return el; }, keyword: 'SLIDER',      interactionClass: 'fillable',   noIdLocator: false, locatorHint: 'aria-label' },
    { name: 'autocomplete-panel', detect: function() { return false; }, root: function(el) { return el; }, keyword: 'FILL',        interactionClass: 'fillable',   noIdLocator: false, locatorHint: 'aria-label' },
    { name: 'multiselect-chips',  detect: function() { return false; }, root: function(el) { return el; }, keyword: 'MULTISELECT', interactionClass: 'selectable', noIdLocator: false, locatorHint: 'aria-label' },
    { name: 'star-rating',        detect: function() { return false; }, root: function(el) { return el; }, keyword: 'STAR RATING', interactionClass: 'clickable',  noIdLocator: false, locatorHint: 'aria-label' },
  ];
```

- [ ] **Step 7.4: Add `resolveWidget()` function**

After the `WIDGET_RULES` array, add:

```js
  // ── Phase 2: Widget engine ────────────────────────────────────────────────────
  // Accepts optional second arg `rules` for testability (defaults to WIDGET_RULES).
  // try/catch per rule: a buggy rule never crashes the recorder.
  function resolveWidget(el, rules) {
    if (!el) return { matched: false };
    var ruleSet = rules || WIDGET_RULES;
    for (var i = 0; i < ruleSet.length; i++) {
      var rule = ruleSet[i];
      try {
        if (rule.detect(el)) {
          var target = (rule.root && rule.root(el)) || el;
          return {
            matched:          true,
            name:             rule.name,
            keyword:          rule.keyword,
            target:           target,
            interactionClass: rule.interactionClass,
            noIdLocator:      !!rule.noIdLocator,
            locatorHint:      rule.locatorHint || 'universal',
          };
        }
      } catch (_e) { /* bad rule — skip silently, never break recording */ }
    }
    return { matched: false };
  }
```

- [ ] **Step 7.5: Call `detectFramework()` at both recording start-points**

In the `chrome.storage.local.get` callback (around line 201–226), before `attachListeners()`:

```js
      _frameworkHints = detectFramework();
      _frameworkHints.detectedAt = 'session-start';
      attachListeners();
```

In the `chrome.runtime.onMessage` handler for `RECORDER_INIT` (around line 263), before `attachListeners()`:

```js
      _frameworkHints = detectFramework();
      _frameworkHints.detectedAt = 'session-start';
      attachListeners();
```

- [ ] **Step 7.6: Integrate `resolveWidget()` into `handleClick()`**

In `handleClick()`, find the final CLICK `postStep()` block (around line 1966–1977):

```js
    if (!shouldEmit('CLICK', loc.sel, '')) return;
    recordEmit('CLICK', loc.sel, '');
    postStep({
      eventType:    'CLICK',
      selector:     loc.sel,
      selectorType: loc.type,
      value:        '',
      smartName:    smartName(el),
      tagName:      el.tagName.toLowerCase(),
      url:          location.href,
      ...buildStepMeta(el, loc.sel),
    }, _srcDoc);
```

Replace with:

```js
    // Phase 2: check widget rules before emitting
    var _widget = resolveWidget(el);
    if (_widget.matched) {
      // Widget matched — use the semantic root as the target element
      var _wTarget = _widget.target || el;
      var _wLoc    = bestSelector(_wTarget);
      var _wKw     = _widget.keyword || 'CLICK';
      if (!shouldEmit(_wKw, _wLoc.sel, '')) return;
      recordEmit(_wKw, _wLoc.sel, '');
      postStep({
        eventType:    _wKw,
        selector:     _wLoc.sel,
        selectorType: _wLoc.type,
        value:        '',
        smartName:    smartName(_wTarget),
        tagName:      (_wTarget.tagName || 'div').toLowerCase(),
        url:          location.href,
        widgetRule:   _widget.name,
        frameworkHints: _frameworkHints,
        ...buildStepMeta(_wTarget, _wLoc.sel),
      }, _srcDoc);
    } else {
      if (!shouldEmit('CLICK', loc.sel, '')) return;
      recordEmit('CLICK', loc.sel, '');
      postStep({
        eventType:    'CLICK',
        selector:     loc.sel,
        selectorType: loc.type,
        value:        '',
        smartName:    smartName(el),
        tagName:      el.tagName.toLowerCase(),
        url:          location.href,
        frameworkHints: _frameworkHints,
        ...buildStepMeta(el, loc.sel),
      }, _srcDoc);
    }
```

- [ ] **Step 7.7: Add `frameworkHints` to fill/change handler `postStep()` calls**

Find the `handleBlur` / fill handler where FILL steps are posted (search for `eventType: 'FILL'` in content_script.js). For each `postStep({ eventType: 'FILL', ... })` call that does NOT already include `frameworkHints`, add:

```js
        frameworkHints: _frameworkHints,
```

There is also a fill handler for contenteditable-richtext detection. Find `handleBlur` or `_pendingFill` and the `flushPendingFill` function. In the FILL postStep there, add the same `frameworkHints: _frameworkHints` field.

(Note: widgetRule for FILL steps via rich text editors will be handled by N17 dropping the CLICK and keeping the RICH TEXT keyword emitted from the fill path — OR alternatively, we can call `resolveWidget()` in the fill path too. For Phase 2, adding `frameworkHints` to fill steps is sufficient; RICH TEXT keyword detection comes from the widget engine's CLICK path redirecting to a FILL-with-keyword pattern. If fill handlers need widgetRule, that's a Phase 3 addition.)

- [ ] **Step 7.8: Load content_script.js in browser and do a smoke test (manual)**

Open the extension in a Chrome tab. Navigate to any page with a `[role="switch"]` toggle. Start recording. Click the toggle. Check the platform UI — the step should show `TOGGLE` keyword.

Navigate to a page with a PrimeNG `<p-calendar>`. Click a calendar day. Check the platform — step should show `DATE PICKER` and locator should target `<p-calendar>`.

- [ ] **Step 7.9: Commit**

```
git add recorder-extension/content_script.js
git commit -m "feat(p2): add detectFramework + WIDGET_RULES + resolveWidget to content_script.js; wire into handleClick"
```

---

## Task 8: Create `src/utils/__tests__/widgetRules.test.ts`

**Files:**
- Create: `src/utils/__tests__/widgetRules.test.ts`

Note: `content_script.js` is not a Node module — `WIDGET_RULES` and `resolveWidget` cannot be directly `import`ed. The tests must either:
a) Extract the pure logic into a separate `.ts` file imported by both content_script.js (via script tag or bundle) and tests, OR
b) Use a minimal test-only re-declaration of the rules and engine.

**Chosen approach for Phase 2: option (b) — copy the rule array and engine into the test file.** This avoids restructuring content_script.js (which is a single-file extension). The spec explicitly notes `resolveWidget` accepts a second `rules` arg for testability.

- [ ] **Step 8.1: Write the test file**

Create `src/utils/__tests__/widgetRules.test.ts`:

```typescript
/**
 * widgetRules.test.ts — Phase 2 Widget Pattern Engine unit tests.
 *
 * content_script.js is not a Node module, so we re-declare the minimal
 * engine and rule shapes here. resolveWidget() accepts an optional second
 * arg `rules` for exactly this purpose.
 */
import { describe, it, expect, beforeEach } from 'vitest';

// ── Minimal type defs ────────────────────────────────────────────────────────
interface WidgetRule {
  name: string;
  detect: (el: Element) => boolean;
  root: (el: Element) => Element | null;
  keyword: string | null;
  interactionClass: string | null;
  noIdLocator: boolean;
  locatorHint: string;
}

interface WidgetMatch {
  matched: true;
  name: string;
  keyword: string | null;
  target: Element;
  interactionClass: string | null;
  noIdLocator: boolean;
  locatorHint: string;
}

type WidgetResult = WidgetMatch | { matched: false };

// ── Engine (mirrors content_script.js resolveWidget) ─────────────────────────
function resolveWidget(el: Element | null, rules: WidgetRule[]): WidgetResult {
  if (!el) return { matched: false };
  for (const rule of rules) {
    try {
      if (rule.detect(el)) {
        const target = (rule.root && rule.root(el)) || el;
        return {
          matched:          true,
          name:             rule.name,
          keyword:          rule.keyword,
          target:           target!,
          interactionClass: rule.interactionClass,
          noIdLocator:      !!rule.noIdLocator,
          locatorHint:      rule.locatorHint || 'universal',
        };
      }
    } catch (_e) { /* skip bad rule */ }
  }
  return { matched: false };
}

// ── Rule definitions (mirrors WIDGET_RULES in content_script.js) ─────────────
// Keep in sync with content_script.js. Any rule change there must be reflected here.
const WIDGET_RULES: WidgetRule[] = [
  { name: 'primeng-calendar',
    detect: (el) => !!el.closest('p-calendar'),
    root:   (el) => el.closest('p-calendar'),
    keyword: 'DATE PICKER', interactionClass: 'clickable',
    noIdLocator: false, locatorHint: 'formcontrolname' },

  { name: 'material-datepicker',
    detect: (el) => !!el.closest('mat-datepicker-toggle,mat-datepicker,.mat-datepicker-content'),
    root:   (el) => el.closest('mat-form-field') || el.closest('mat-datepicker-toggle'),
    keyword: 'DATE PICKER', interactionClass: 'clickable',
    noIdLocator: false, locatorHint: 'aria-label' },

  { name: 'jquery-ui-datepicker',
    detect: (el) => el.classList.contains('hasDatepicker') || !!el.closest('.ui-datepicker'),
    root:   (el) => el.closest('.hasDatepicker') || el,
    keyword: 'DATE PICKER', interactionClass: 'clickable',
    noIdLocator: false, locatorHint: 'testid' },

  { name: 'flatpickr',
    detect: (el) => !!el.closest('.flatpickr-calendar') || el.classList.contains('flatpickr-input'),
    root:   (el) => el.closest('[data-input]') || document.querySelector('.flatpickr-input') || el,
    keyword: 'DATE PICKER', interactionClass: 'clickable',
    noIdLocator: false, locatorHint: 'testid' },

  { name: 'bootstrap-datepicker',
    detect: (el) => !!el.closest('.datepicker') || !!el.closest('[data-provide="datepicker"]'),
    root:   (el) => el.closest('[data-provide="datepicker"]') || el,
    keyword: 'DATE PICKER', interactionClass: 'clickable',
    noIdLocator: false, locatorHint: 'testid' },

  { name: 'kendo-datepicker',
    detect: (el) => !!el.closest('[data-role="datepicker"]') || !!el.closest('.k-datepicker'),
    root:   (el) => el.closest('[data-role="datepicker"]') || el.closest('.k-datepicker'),
    keyword: 'DATE PICKER', interactionClass: 'clickable',
    noIdLocator: false, locatorHint: 'testid' },

  { name: 'ant-datepicker',
    detect: (el) => !!el.closest('.ant-picker') || !!el.closest('.ant-picker-dropdown'),
    root:   (el) => el.closest('.ant-picker'),
    keyword: 'DATE PICKER', interactionClass: 'clickable',
    noIdLocator: false, locatorHint: 'aria-label' },

  { name: 'native-date-input',
    detect: (el) => !!(el as HTMLInputElement).matches?.('input[type="date"],input[type="datetime-local"],input[type="month"],input[type="week"],input[type="time"]'),
    root:   (el) => el,
    keyword: 'DATE PICKER', interactionClass: 'fillable',
    noIdLocator: false, locatorHint: 'universal' },

  { name: 'primeng-inputswitch',
    detect: (el) => !!el.closest('p-inputswitch'),
    root:   (el) => el.closest('p-inputswitch'),
    keyword: 'TOGGLE', interactionClass: 'checkable',
    noIdLocator: false, locatorHint: 'formcontrolname' },

  { name: 'material-slide-toggle',
    detect: (el) => !!el.closest('mat-slide-toggle'),
    root:   (el) => el.closest('mat-slide-toggle'),
    keyword: 'TOGGLE', interactionClass: 'checkable',
    noIdLocator: false, locatorHint: 'aria-label' },

  { name: 'aria-switch',
    detect: (el) => el.getAttribute('role') === 'switch' || !!el.closest('[role="switch"]'),
    root:   (el) => el.closest('[role="switch"]') || el,
    keyword: 'TOGGLE', interactionClass: 'checkable',
    noIdLocator: false, locatorHint: 'aria-label' },

  { name: 'quill-editor',
    detect: (el) => !!el.closest('.ql-editor'),
    root:   (el) => el.closest('.ql-container') || el.closest('.ql-editor'),
    keyword: 'RICH TEXT', interactionClass: 'fillable',
    noIdLocator: false, locatorHint: 'testid' },

  { name: 'tiptap-prosemirror',
    detect: (el) => el.classList.contains('ProseMirror') || !!el.closest('.ProseMirror'),
    root:   (el) => el.closest('[data-testid]') || el.closest('.ProseMirror'),
    keyword: 'RICH TEXT', interactionClass: 'fillable',
    noIdLocator: false, locatorHint: 'testid' },

  { name: 'ckeditor',
    detect: (el) => !!el.closest('.ck-editor__editable'),
    root:   (el) => el.closest('.ck-editor') || el,
    keyword: 'RICH TEXT', interactionClass: 'fillable',
    noIdLocator: false, locatorHint: 'aria-label' },

  { name: 'froala',
    detect: (el) => !!el.closest('.fr-element'),
    root:   (el) => el.closest('.fr-wrapper') || el,
    keyword: 'RICH TEXT', interactionClass: 'fillable',
    noIdLocator: false, locatorHint: 'testid' },

  { name: 'contenteditable-richtext',
    detect: (el) => {
      const t = el.closest('[contenteditable="true"]');
      return !!t && (t.children.length > 1 || !!t.querySelector('p,br,h1,h2,ul,ol'));
    },
    root: (el) => el.closest('[contenteditable="true"]'),
    keyword: 'RICH TEXT', interactionClass: 'fillable',
    noIdLocator: false, locatorHint: 'aria-label' },

  { name: 'aspnet-webforms',
    detect: (el) => /^ctl\d{2}_/.test((el as HTMLElement).id || ''),
    root:   (el) => el,
    keyword: null, interactionClass: null,
    noIdLocator: true, locatorHint: 'universal' },

  { name: 'extjs-component',
    detect: (el) => /^ext-gen\d+$|^x-auto-\d+$/.test((el as HTMLElement).id || '') || !!el.closest('[id^="ext-gen"]'),
    root:   (el) => el.closest('[data-ref],[data-componentid]') || el,
    keyword: null, interactionClass: null,
    noIdLocator: true, locatorHint: 'testid' },

  { name: 'gwt-component',
    detect: (el) => /^gwt-uid-\d+$/.test((el as HTMLElement).id || '') || el.classList.contains('gwt-Button'),
    root:   (el) => el,
    keyword: null, interactionClass: null,
    noIdLocator: true, locatorHint: 'universal' },

  { name: 'slider-range',       detect: () => false, root: (el) => el, keyword: 'SLIDER',      interactionClass: 'fillable',   noIdLocator: false, locatorHint: 'aria-label' },
  { name: 'autocomplete-panel', detect: () => false, root: (el) => el, keyword: 'FILL',        interactionClass: 'fillable',   noIdLocator: false, locatorHint: 'aria-label' },
  { name: 'multiselect-chips',  detect: () => false, root: (el) => el, keyword: 'MULTISELECT', interactionClass: 'selectable', noIdLocator: false, locatorHint: 'aria-label' },
  { name: 'star-rating',        detect: () => false, root: (el) => el, keyword: 'STAR RATING', interactionClass: 'clickable',  noIdLocator: false, locatorHint: 'aria-label' },
];

function findRule(name: string): WidgetRule {
  const r = WIDGET_RULES.find(r => r.name === name);
  if (!r) throw new Error(`Rule not found: ${name}`);
  return r;
}

// ── Engine contract tests ────────────────────────────────────────────────────

describe('resolveWidget() engine contracts', () => {
  it('returns matched:false for unrecognised element', () => {
    expect(resolveWidget(document.createElement('div'), WIDGET_RULES)).toEqual({ matched: false });
  });

  it('bad rule detect() throws — engine skips silently and returns matched:false', () => {
    const bad: WidgetRule[] = [{
      name: 'bad', detect: () => { throw new Error('boom'); }, root: (el) => el,
      keyword: 'CLICK', interactionClass: 'clickable', noIdLocator: false, locatorHint: 'universal',
    }];
    expect(() => resolveWidget(document.createElement('button'), bad)).not.toThrow();
    expect(resolveWidget(document.createElement('button'), bad)).toEqual({ matched: false });
  });

  it('returns matched:false for null input', () => {
    expect(resolveWidget(null, WIDGET_RULES)).toEqual({ matched: false });
  });

  it('rule.root returning null falls back to clicked element', () => {
    const r: WidgetRule[] = [{
      name: 'null-root', detect: () => true, root: () => null,
      keyword: 'CLICK', interactionClass: 'clickable', noIdLocator: false, locatorHint: 'universal',
    }];
    const el = document.createElement('button');
    const result = resolveWidget(el, r) as WidgetMatch;
    expect(result.target).toBe(el);
  });
});

// ── Phase 3+ stubs must never fire ──────────────────────────────────────────

describe('Phase 3+ stubs (detect: always false)', () => {
  const STUB_NAMES = ['slider-range', 'autocomplete-panel', 'multiselect-chips', 'star-rating'];
  STUB_NAMES.forEach(name => {
    it(`${name} stub never fires on a real element`, () => {
      const el = document.createElement('div');
      expect(findRule(name).detect(el)).toBe(false);
    });
  });
});

// ── Date picker rules ────────────────────────────────────────────────────────

describe('primeng-calendar rule', () => {
  it('detects day cell click inside p-calendar', () => {
    const host = document.createElement('p-calendar');
    const cell = document.createElement('td');
    host.appendChild(cell);
    document.body.appendChild(host);
    expect(findRule('primeng-calendar').detect(cell)).toBe(true);
    document.body.removeChild(host);
  });

  it('root() returns the p-calendar element', () => {
    const host = document.createElement('p-calendar');
    const cell = document.createElement('td');
    host.appendChild(cell);
    document.body.appendChild(host);
    expect(findRule('primeng-calendar').root(cell)).toBe(host);
    document.body.removeChild(host);
  });

  it('does not detect a plain button', () => {
    expect(findRule('primeng-calendar').detect(document.createElement('button'))).toBe(false);
  });

  it('resolveWidget emits DATE PICKER keyword for p-calendar inner click', () => {
    const host = document.createElement('p-calendar');
    const cell = document.createElement('td');
    host.appendChild(cell);
    document.body.appendChild(host);
    const result = resolveWidget(cell, WIDGET_RULES) as WidgetMatch;
    expect(result.matched).toBe(true);
    expect(result.keyword).toBe('DATE PICKER');
    expect(result.target).toBe(host);
    document.body.removeChild(host);
  });
});

describe('native-date-input rule', () => {
  it('detects input[type="date"]', () => {
    const el = document.createElement('input');
    el.setAttribute('type', 'date');
    expect(findRule('native-date-input').detect(el)).toBe(true);
  });
  it('does not detect input[type="text"]', () => {
    const el = document.createElement('input');
    el.setAttribute('type', 'text');
    expect(findRule('native-date-input').detect(el)).toBe(false);
  });
});

// ── Toggle rules ─────────────────────────────────────────────────────────────

describe('aria-switch rule', () => {
  it('detects element with role=switch directly', () => {
    const el = document.createElement('div');
    el.setAttribute('role', 'switch');
    expect(findRule('aria-switch').detect(el)).toBe(true);
  });

  it('detects child element inside [role=switch]', () => {
    const host = document.createElement('div');
    host.setAttribute('role', 'switch');
    const span = document.createElement('span');
    host.appendChild(span);
    document.body.appendChild(host);
    expect(findRule('aria-switch').detect(span)).toBe(true);
    document.body.removeChild(host);
  });

  it('does not detect a plain div', () => {
    expect(findRule('aria-switch').detect(document.createElement('div'))).toBe(false);
  });

  it('resolveWidget returns TOGGLE keyword for [role=switch]', () => {
    const el = document.createElement('div');
    el.setAttribute('role', 'switch');
    const result = resolveWidget(el, WIDGET_RULES) as WidgetMatch;
    expect(result.matched).toBe(true);
    expect(result.keyword).toBe('TOGGLE');
  });
});

// ── Rich text rules ──────────────────────────────────────────────────────────

describe('quill-editor rule', () => {
  it('detects click inside .ql-editor', () => {
    const container = document.createElement('div');
    container.className = 'ql-editor';
    const span = document.createElement('span');
    container.appendChild(span);
    document.body.appendChild(container);
    expect(findRule('quill-editor').detect(span)).toBe(true);
    document.body.removeChild(container);
  });

  it('resolveWidget returns RICH TEXT keyword for Quill editor', () => {
    const container = document.createElement('div');
    container.className = 'ql-editor';
    const span = document.createElement('span');
    container.appendChild(span);
    document.body.appendChild(container);
    const result = resolveWidget(span, WIDGET_RULES) as WidgetMatch;
    expect(result.matched).toBe(true);
    expect(result.keyword).toBe('RICH TEXT');
    document.body.removeChild(container);
  });
});

// ── contenteditable boundary (pinned) ───────────────────────────────────────

describe('contenteditable-richtext boundary', () => {
  it('multi-paragraph contenteditable IS claimed as RICH TEXT', () => {
    const host = document.createElement('div');
    host.setAttribute('contenteditable', 'true');
    host.appendChild(document.createElement('p'));
    host.appendChild(document.createElement('p'));
    document.body.appendChild(host);
    // child span to test via `el.closest`
    const span = document.createElement('span');
    host.appendChild(span);
    expect(findRule('contenteditable-richtext').detect(span)).toBe(true);
    document.body.removeChild(host);
  });

  it('single-paragraph contenteditable is NOT claimed (treated as plain input)', () => {
    // Exactly one <p> child, no <br>/<h*>/<ul>/<ol>
    const host = document.createElement('div');
    host.setAttribute('contenteditable', 'true');
    const only = document.createElement('p');
    host.appendChild(only);
    document.body.appendChild(host);
    expect(findRule('contenteditable-richtext').detect(only)).toBe(false);
    document.body.removeChild(host);
  });

  it('contenteditable with <br> child IS claimed as RICH TEXT', () => {
    const host = document.createElement('div');
    host.setAttribute('contenteditable', 'true');
    host.innerHTML = 'Line 1<br>Line 2';
    document.body.appendChild(host);
    expect(findRule('contenteditable-richtext').detect(host)).toBe(true);
    document.body.removeChild(host);
  });
});

// ── Legacy .NET — ID suppression ────────────────────────────────────────────

describe('aspnet-webforms rule', () => {
  it('sets noIdLocator:true for ctl00_ prefixed IDs', () => {
    const el = document.createElement('input');
    (el as HTMLElement & { id: string }).id = 'ctl00_ContentPlaceHolder1_txtEmail';
    const result = resolveWidget(el, WIDGET_RULES) as WidgetMatch;
    expect(result.matched).toBe(true);
    expect(result.noIdLocator).toBe(true);
    expect(result.keyword).toBeNull(); // keyword override suppressed
  });

  it('does NOT fire for a clean id like "emailInput"', () => {
    const el = document.createElement('input');
    (el as HTMLElement & { id: string }).id = 'emailInput';
    const result = resolveWidget(el, WIDGET_RULES);
    // A plain ID should not match aspnet-webforms — it may match no rule at all
    if (result.matched) {
      expect(result.name).not.toBe('aspnet-webforms');
    }
  });
});

describe('extjs-component rule', () => {
  it('sets noIdLocator:true for ext-gen IDs', () => {
    const el = document.createElement('div');
    (el as HTMLElement & { id: string }).id = 'ext-gen42';
    const result = resolveWidget(el, WIDGET_RULES) as WidgetMatch;
    expect(result.matched).toBe(true);
    expect(result.noIdLocator).toBe(true);
  });
});
```

- [ ] **Step 8.2: Run the tests**

```
npx vitest run src/utils/__tests__/widgetRules.test.ts
```

Expected: All tests pass (vitest uses jsdom environment which provides `document.createElement`, `closest()`, `classList`).

- [ ] **Step 8.3: Verify full test suite is still green**

```
npx vitest run
```

Expected: All tests pass.

- [ ] **Step 8.4: Commit**

```
git add src/utils/__tests__/widgetRules.test.ts
git commit -m "test(p2): add widgetRules.test.ts — engine contracts, per-rule detect/root, contenteditable boundary, legacy .NET"
```

---

## Task 9: Self-Review and Final Verification

- [ ] **Step 9.1: Run the complete test suite one final time**

```
npx vitest run 2>&1 | tail -20
```

Expected: All tests pass. Note the count — should be at least 98 (existing) + new tests from Tasks 1, 3, 4, 5, 6, 8.

- [ ] **Step 9.2: TypeScript compile check**

```
npx tsc --noEmit
```

Expected: 0 errors. Fix any type errors before proceeding.

- [ ] **Step 9.3: Verify success criteria from spec**

Check each criterion manually:

| ID | Criterion | How to verify |
|----|-----------|---------------|
| SC-W1 | `resolveWidget()` returns `matched:false` for unknown elements | widgetRules.test.ts engine contract test |
| SC-W2 | Bad `detect()` rule never crashes recorder | widgetRules.test.ts bad-rule test |
| SC-W3 | PrimeNG calendar click → DATE PICKER, locator on p-calendar | widgetRules.test.ts primeng-calendar test |
| SC-W4 | [role=switch] click → TOGGLE keyword | widgetRules.test.ts aria-switch test |
| SC-W5 | Quill fill → RICH TEXT, locator on .ql-container | widgetRules.test.ts quill-editor test |
| SC-W6 | ASP.NET WebForms → noIdLocator:true, ctl00_ absent | widgetRules.test.ts aspnet-webforms test |
| SC-W7 | TOGGLE/RICH TEXT in interactionType.ts gate | interactionType.test.ts new tests |
| SC-W9 | N17 drops CLICK before RICH TEXT | recorderParser.test.ts N17 tests |
| SC-W10 | N2a still drops PrimeNG session-id noise | recorderParser.test.ts N2a regression test |
| SC-W11 | Same-widgetRule healer candidate wins tiebreaker | selfHealing.test.ts wScore tests |
| SC-W13 | Phase 3+ stubs never fire | widgetRules.test.ts stub tests |

- [ ] **Step 9.4: Final commit**

```
git add -u
git commit -m "test(p2): final verification — all Phase 2 success criteria covered"
```

---

## Spec Coverage Self-Review

| Spec section | Plan task |
|---|---|
| Section 1 — `resolveWidget()` engine + rule schema | Task 7 (implementation), Task 8 (tests) |
| Section 2 — `detectFramework()` | Task 7 |
| Section 3 — Full `WIDGET_RULES` registry (20 rules) | Task 7 |
| Section 4 — `src/utils/keywordActions.ts` | Task 1 |
| Section 4 — `src/data/types.ts` `FrameworkHints` + `Locator` fields | Task 2 |
| Section 4 — `src/utils/recorderParser.ts` pass-through | Task 4 |
| Section 4 — `src/utils/interactionType.ts` new keywords | Task 3 |
| Section 4 — `src/data/keywords.json` new entries | Task 3 |
| Section 4 — `src/utils/codegenGenerator.ts` delegation | Task 5 |
| Section 4 — `src/utils/healingEngine.ts` widgetRule + wScore | Task 6 |
| Section 5 — N17 rule + 3 test fixtures | Task 4 |
| Section 5 — N2a regression verification | Task 4 |
| Section 6 — `widgetRules.test.ts` | Task 8 |
| Section 6 — `interactionType.test.ts` extensions | Task 3 |
| Section 6 — `recorderParser.test.ts` N17 + N2a | Task 4 |
| Section 6 — `selfHealing.test.ts` wScore tests | Task 6 |
| Section 7 — All 13 success criteria | Task 9 (verification step) |

No gaps identified.
