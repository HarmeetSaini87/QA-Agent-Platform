# Phase 2 — Widget Pattern Engine Design Spec

**Created:** 2026-06-29
**Branch:** `phase0-heal-safety` (continues from Phase 1b-ii)
**Owner:** Harmeet Saini
**Status:** PENDING IMPLEMENTATION — do NOT implement until plan is written and approved
**Roadmap ref:** `docs/superpowers/specs/2026-06-25-recorder-maturation-roadmap.md` — WS-4

---

## Goal

Replace the per-widget `if/else` treadmill in `content_script.js` with a data-driven **Widget Pattern Engine** — a `WIDGET_RULES` registry evaluated by a single `resolveWidget()` function. When the user interacts with a composite widget (date picker, toggle, rich text editor), the engine:

1. Identifies the widget family from observable DOM signals
2. Walks up to the **semantic widget root** (not the inner clicked node)
3. Emits the **correct keyword** (`DATE PICKER`, `TOGGLE`, `RICH TEXT`)
4. Suppresses **unstable server-generated IDs** for legacy .NET platforms
5. Hints the locator strategy toward the most stable selector for that widget

Framework detection is a supporting optimisation only — rules work correctly with or without it. Adding a new widget family in a future phase requires adding one rule object to `WIDGET_RULES`, not editing any engine code.

**Realistic ceiling after Phase 2:** ~95–97% correct keyword + locator target at capture time for known widget families. Unknown widgets (no matching rule) fall through to today's behaviour — zero regression.

---

## Architecture

```
User interaction (click / fill / change)
        │
        ▼
resolveWidget(el)   ← walks WIDGET_RULES, returns first match or { matched: false }
        │
        ├─ matched: false  →  existing behaviour unchanged (zero regression path)
        │
        └─ matched: true
               │  keyword   = rule.keyword   (or existing keyword if null)
               │  target    = rule.root(el)  (semantic widget root)
               │  locHint   = rule.locatorHint
               │  noIdLoc   = rule.noIdLocator
               ▼
        buildUniversalAlternatives(target, { locatorHint, noIdLocator })
               │
               ▼
        postStep() → RecorderEvent
               │  + widgetRule:     'primeng-calendar'
               │  + frameworkHints: { angular: true, primeng: true, ... }
               ▼
        POST /api/recorder/step → recorderParser.ts → Locator repo
               │
               ├── codegenGenerator.ts  keyword dispatch (TOGGLE, RICH TEXT, ...)
               ├── debugger.routes.ts   live step execution
               ├── healingEngine.ts     T3 widget-rule score boost (+5)
               └── keywords.json        UI keyword dropdown
```

---

## Tech Stack

- **Browser JS (ES5-compatible)** — `recorder-extension/content_script.js` — WIDGET_RULES array + resolveWidget() + detectFramework()
- **TypeScript** — `src/data/types.ts`, `src/utils/recorderParser.ts`, `src/utils/interactionType.ts`, `src/utils/healingEngine.ts`, `src/utils/codegenGenerator.ts`, `src/ui/routes/debugger.routes.ts`
- **JSON** — `src/data/keywords.json`
- **Vitest** — `src/utils/__tests__/widgetRules.test.ts` (new), plus extensions to existing test files

---

## Cross-Cutting Constraints (from Roadmap)

Before any implementation touches a file, the implementer must verify:

1. **Locator Grammar Contract** — `widgetRule` and `frameworkHints` are metadata fields, not new `selectorType` values. No codegen dispatch change needed for these fields specifically — only for the new *keywords* (TOGGLE, RICH TEXT, MULTISELECT, STAR RATING).
2. **N-rule review** — N17 added; N2a/N2b must be re-verified against widget engine output (see Section 7).
3. **No hard framework branches** — framework hints tune performance only; `detect()` predicates use observable DOM signals.
4. **Interaction-type gate** — all new keywords added to `interactionType.ts` `KEYWORD_REQUIRED` before use.
5. **Proposal pipeline** — no change to proposal flow; healer boost is a scoring weight only.
6. **`_domObserver` is live infrastructure** — Phase 2 does not extend the observer (deferred to Phase 3).

---

## Section 1 — Widget Rule Schema

Every widget family is one rule object in the `WIDGET_RULES` array.

```js
{
  name:             string,           // identifier — logged in RecorderEvent.widgetRule
  detect:           (el) => boolean,  // is this element part of this widget?
  root:             (el) => Element|null, // semantic widget root for locator target; null = use el
  keyword:          string|null,      // keyword override; null = keep existing keyword
  interactionClass: string|null,      // InteractionClass for healer gate; null = no override
  noIdLocator:      boolean,          // suppress id strategy (WebForms ctl00_, ExtJS ext-gen*)
  locatorHint:      string,           // 'formcontrolname'|'testid'|'role'|'aria-label'|'universal'
}
```

### `resolveWidget(el)` return shape

```js
// Match:
{
  matched:          true,
  name:             'primeng-calendar',
  keyword:          'DATE PICKER',
  target:           <p-calendar element>,
  interactionClass: 'clickable',
  noIdLocator:      false,
  locatorHint:      'formcontrolname',
}

// No match — fall through to existing behaviour:
{ matched: false }
```

### Engine implementation

```js
function resolveWidget(el) {
  if (!el) return { matched: false };
  for (var i = 0; i < WIDGET_RULES.length; i++) {
    var rule = WIDGET_RULES[i];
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

**Safety guarantees:**
- `try/catch` per rule — a buggy rule never crashes the recorder
- `rule.root(el) || el` — if root() returns null the clicked element is used
- `{ matched: false }` path — zero change to existing handlers

---

## Section 2 — Framework Detector

Runs once at `startRecording()`. Result stored in module-scoped `_frameworkHints`. Used by individual rules to skip `closest()` calls on irrelevant pages — a performance optimisation, not a correctness gate. Rules work correctly when `_frameworkHints` is all-false.

```js
function detectFramework() {
  var d = document;
  var w = window;
  return {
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
    unknown:         false, // set to true after all checks if nothing matched
  };
}
```

After detection, set `unknown: true` if all boolean values are false (truly unrecognised platform). In that case, the recorder runs all universal strategies — no regression.

`frameworkHints` travels with every `RecorderEvent` and is stored in the `Locator` repo for future use by the healer and analytics.

**SPA staleness caveat:** `detectFramework()` runs once at `startRecording()`. On SPAs, the framework may not have mounted components yet (e.g. user starts recording on a server-rendered login page, then navigates into the Angular app). The stored `frameworkHints` on early Locators will reflect the entry-page state, not the framework active when the step was recorded. This is not a correctness bug (rules work on observable DOM signals, not framework flags), but it means `frameworkHints` stored in the Locator repo may be unreliable for analytics across SPA navigations. **Mitigation:** re-run `detectFramework()` on each SPA navigation event (URL change without full page reload) and update `_frameworkHints`. If not implemented in Phase 2, add a note to the stored payload: `frameworkHints.detectedAt = 'session-start'` so future consumers know to treat it as approximate.

---

## Section 3 — WIDGET_RULES Registry

Rules are ordered **most-specific first**. The first matching rule wins.

### Date Pickers (8 families)

```js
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
  detect: (el) => el.matches('input[type="date"],input[type="datetime-local"],input[type="month"],input[type="week"],input[type="time"]'),
  root:   (el) => el,
  keyword: 'DATE PICKER', interactionClass: 'fillable',
  noIdLocator: false, locatorHint: 'universal' },
```

### Toggles and Switches

```js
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
```

### Rich Text Editors

```js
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

// contenteditable-richtext: heuristic — single rich paragraph (<div><p>one line</p></div>)
// has children.length === 1 and no <br>, so it falls through and is treated as a plain field.
// This is intentional: single-paragraph editables behave like inputs and .fill() works on them.
// The boundary is pinned by the test fixtures below (single-paragraph → not claimed, multi-line → claimed).
// Edge cases that misfire in either direction are acceptable until a customer reports one.
{ name: 'contenteditable-richtext',
  detect: (el) => {
    var t = el.closest('[contenteditable="true"]');
    return !!t && (t.children.length > 1 || !!t.querySelector('p,br,h1,h2,ul,ol'));
  },
  root:   (el) => el.closest('[contenteditable="true"]'),
  keyword: 'RICH TEXT', interactionClass: 'fillable',
  noIdLocator: false, locatorHint: 'aria-label' },
```

### Legacy .NET — ID Suppression Rules

`keyword: null` and `interactionClass: null` mean: do not override the keyword or interaction gate. Only suppress the bad locator strategy.

```js
// aspnet-webforms: suppress ID only on elements whose OWN id matches the ctl00_ pattern.
// The page-level __VIEWSTATE signal is used by detectFramework() as a framework hint only —
// NOT here as a blanket id-suppression trigger. Using __VIEWSTATE here would suppress
// perfectly stable IDs on every element of a WebForms page, including those that don't
// follow the generated-ID pattern and would otherwise be the best locator.
{ name: 'aspnet-webforms',
  detect: (el) => /^ctl\d{2}_/.test(el.id || ''),
  root:   (el) => el,
  keyword: null, interactionClass: null,
  noIdLocator: true, locatorHint: 'universal' },

{ name: 'extjs-component',
  detect: (el) => /^ext-gen\d+$|^x-auto-\d+$/.test(el.id || '') || !!el.closest('[id^="ext-gen"]'),
  root:   (el) => el.closest('[data-ref],[data-componentid]') || el,
  keyword: null, interactionClass: null,
  noIdLocator: true, locatorHint: 'testid' },

{ name: 'gwt-component',
  detect: (el) => /^gwt-uid-\d+$/.test(el.id || '') || el.classList.contains('gwt-Button'),
  root:   (el) => el,
  keyword: null, interactionClass: null,
  noIdLocator: true, locatorHint: 'universal' },
```

### Phase 3+ Stubs (registered, detect always returns false)

```js
{ name: 'slider-range',       detect: () => false, root: (el)=>el, keyword: 'SLIDER',      interactionClass: 'fillable',   noIdLocator: false, locatorHint: 'aria-label' },
{ name: 'autocomplete-panel', detect: () => false, root: (el)=>el, keyword: 'FILL',        interactionClass: 'fillable',   noIdLocator: false, locatorHint: 'aria-label' },
{ name: 'multiselect-chips',  detect: () => false, root: (el)=>el, keyword: 'MULTISELECT', interactionClass: 'selectable', noIdLocator: false, locatorHint: 'aria-label' },
{ name: 'star-rating',        detect: () => false, root: (el)=>el, keyword: 'STAR RATING', interactionClass: 'clickable',  noIdLocator: false, locatorHint: 'aria-label' },
```

Phase 3 activates these by replacing `() => false` with real detection logic — no engine change needed.

---

## Section 4 — File-by-File Changes

### `recorder-extension/content_script.js`

- Add `detectFramework()` — called at `startRecording()`, result stored in `_frameworkHints`
- Add `WIDGET_RULES` array (all rules from Section 3)
- Add `resolveWidget(el)` engine function
- Modify click handler: call `resolveWidget(el)`, override keyword/target/locatorHint/noIdLocator
- Modify fill handler: same pattern
- Add `widgetRule` and `frameworkHints` to `postStep()` payload

### `src/data/types.ts`

Add to `Locator` interface (additive only):
```typescript
widgetRule?:     string | null;
frameworkHints?: FrameworkHints | null;
```

Add new exported type:
```typescript
export interface FrameworkHints {
  angular: boolean; react: boolean; vue: boolean;
  primeng: boolean; materialAngular: boolean; materialReact: boolean;
  antDesign: boolean; reactFlow: boolean;
  jquery: boolean; jqueryUi: boolean; knockout: boolean; extjs: boolean;
  salesforceLwc: boolean; salesforceAura: boolean; sapUi5: boolean;
  blazor: boolean; aspNetWebForms: boolean; telerik: boolean; syncfusion: boolean;
  nextJs: boolean; nuxtJs: boolean;
  unknown: boolean;
}
```

Add to `RecorderEvent` interface (additive):
```typescript
widgetRule?:     string | null;
frameworkHints?: FrameworkHints | null;
```

### `src/utils/recorderParser.ts`

In `parseRecorderEvent()` / locator upsert path, pass through:
```typescript
locator.widgetRule     = event.widgetRule     ?? null;
locator.frameworkHints = event.frameworkHints ?? null;
```

No change to `EVENT_TO_KEYWORD` — the widget engine overrides keyword in the recorder before the event is posted. The parser receives the already-correct keyword.

### `src/utils/interactionType.ts`

Add to `KEYWORD_REQUIRED`:
```typescript
'TOGGLE':      ['checkable'],
'RICH TEXT':   ['fillable'],
'MULTISELECT': ['selectable'],
'STAR RATING': ['clickable'],
'SLIDER':      ['fillable'],   // Phase 3 stub
```

### `src/data/keywords.json`

Add to the **Interactions** category:
```json
{ "key": "TOGGLE",     "label": "Toggle Switch",    "needsLocator": true,  "needsValue": false,
  "helpLabel": "Toggles a switch or checkbox on or off",
  "tooltip": { "what": "Clicks a toggle switch or ARIA switch to change its state.",
               "example": "Locator: [aria-label='Dark mode']", "tip": "Use after recording to verify the toggle state changed." }},
{ "key": "RICH TEXT",  "label": "Type Rich Text",   "needsLocator": true,  "needsValue": true,
  "helpLabel": "Types content into a rich text editor (Quill, TipTap, CKEditor, Froala)",
  "tooltip": { "what": "Clears and types into a rich text editor.", "example": "Value: Hello <b>world</b>", "tip": "Plain text only in the value field — HTML tags are not interpreted." }},
{ "key": "MULTISELECT","label": "Multi Select",     "needsLocator": true,  "needsValue": true,
  "helpLabel": "Selects one or more options from a multi-select widget",
  "tooltip": { "what": "Selects multiple options by label.", "example": "Value: Option A, Option B", "tip": "Separate option labels with commas." }},
{ "key": "STAR RATING","label": "Set Star Rating",  "needsLocator": true,  "needsValue": true,
  "helpLabel": "Sets a star rating value (e.g. 3 for 3 stars)",
  "tooltip": { "what": "Clicks the Nth star in a rating widget.", "example": "Value: 3", "tip": "Value must be a number matching the star position." }}
```

### `src/utils/keywordActions.ts` *(new file — single source of truth)*

**Why this file exists:** `codegenGenerator.ts` and `debugger.routes.ts` both execute keyword semantics. Without a shared definition, a bug fix in one path silently leaves the other broken — "what the debugger shows" diverges from "what CI runs." This file is the single definition both consumers import.

```typescript
// src/utils/keywordActions.ts
// Keyword → ordered list of Playwright sub-actions.
// codegenGenerator emits these as strings; debugger.routes executes them live.
// Adding a new keyword: add one entry here; both consumers pick it up automatically.

export interface KeywordRecipe {
  // Returns Playwright code lines for codegen emission
  toCode(loc: string, value: string): string;
  // Executes the recipe live against a Playwright Locator
  execute(locator: import('@playwright/test').Locator, value: string): Promise<void>;
}

export const KEYWORD_RECIPES: Record<string, KeywordRecipe> = {

  TOGGLE: {
    toCode:  (loc)        => `await ${loc}.click(); // toggle`,
    execute: async (l)    => { await l.click(); },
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
      // Try singular then plural aria-label — rating libraries use both conventions.
      return [
        `// try singular label first, fall back to plural`,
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

### `src/utils/codegenGenerator.ts`

Import `KEYWORD_RECIPES` and delegate — no inline recipe duplication:

```typescript
import { KEYWORD_RECIPES } from './keywordActions';

// In the keyword dispatch switch:
case 'TOGGLE':
case 'RICH TEXT':
case 'MULTISELECT':
case 'STAR RATING': {
  const recipe = KEYWORD_RECIPES[step.keyword];
  return recipe ? recipe.toCode(loc, step.value || '') : `// unsupported keyword: ${step.keyword}`;
}
```

### `src/ui/routes/debugger.routes.ts`

Import `KEYWORD_RECIPES` and delegate:

```typescript
import { KEYWORD_RECIPES } from '../utils/keywordActions';

// In the keyword execution switch:
case 'TOGGLE':
case 'RICH TEXT':
case 'MULTISELECT':
case 'STAR RATING': {
  const recipe = KEYWORD_RECIPES[keyword];
  if (recipe) await recipe.execute(page.locator(selector), value || '');
  break;
}
```

### `src/utils/healingEngine.ts`

Add `widgetRule?: string | null` to `DomCandidate` (already has `shadowHostSelector` from Phase 1b-ii):
```typescript
widgetRule?: string | null;
```

Add widget-rule scoring dimension in `scoreCandidate()`. The widget score is a **separate sort key**, not added into the normalised 0–100 band.

**Why not `Math.min(100, normalised + wScore)`:** A candidate already at normalised=100 gets min(100,105)=100. A non-widget candidate at normalised=98 that matches on all other dimensions also gets 100 after the clamp. The tiebreaker vanishes exactly when two strong candidates need separating — the only time it matters. Clamping the signal into the same band destroys it at the top of the range.

**Correct approach — separate sort key:**

```typescript
// scoreCandidate returns { score: number, wScore: number }
// score   = normalised 0-100 from the existing 9-dimension weighted sum
// wScore  = 1 if widgetRule matches, 0 otherwise — never added to score

function scoreCandidate(profile, c): { score: number; wScore: number } {
  const rawScore = /* existing 9-dimension sum, unchanged */;
  const score    = Math.min(100, Math.round((rawScore / 49) * 100));
  const wScore   = (profile.widgetRule && c.widgetRule === profile.widgetRule) ? 1 : 0;
  return { score, wScore };
}
```

`scoreCandidates()` sorts by `score desc`, then by `wScore desc` as a tiebreaker:

```typescript
results.sort((a, b) =>
  b.score  !== a.score  ? b.score  - a.score :   // primary: normalised score
  b.wScore !== a.wScore ? b.wScore - a.wScore :   // tiebreaker: widget rule match
  0
);
```

This way the widget match separates two candidates at the same normalised score without polluting the score band or requiring re-tuning of any existing weight.

---

## Section 5 — N-Rule Audit

### N17 — New rule (Phase 2 addition)

**Pattern:** One or more consecutive CLICK steps immediately before a RICH TEXT step on the same locator.
**Action:** Drop all preceding CLICKs on that locator.
**Why:** Clicking into a rich text editor to focus it (sometimes twice — once to activate the toolbar, once to place the cursor) emits CLICK events. The subsequent RICH TEXT on the same element makes those CLICKs redundant. N5 does not handle this because N5 only targets CLICK→FILL/SELECT; RICH TEXT is neither.

**Cluster variant is required:** Rich text editors routinely produce two CLICKs before the typing event (activation click + cursor placement click). N17 must drop the entire cluster, not just the immediately-adjacent CLICK. This mirrors what N5b does for the SELECT cluster case.

**Position in pipeline:** After N5/N5b, before N9. The ordering constraint is not "N5 might consume RICH TEXT" (it cannot — N5 only matches FILL/SELECT). The real constraint is that N9 (dual-locator collapse) must see the already-cleaned array, so N17 runs before N9 to avoid N9 treating a dropped-CLICK locator as a valid dual-emit pair.

```typescript
// N17 — CLICK cluster before RICH TEXT on same locator → drop all CLICKs
// Walk backwards from each RICH TEXT step and drop all preceding CLICKs on the same locator.
const richTextLocators = new Set(
  steps.filter(s => s.keyword === 'RICH TEXT').map(s => normalise(s.locator ?? ''))
);
steps = steps.filter((step, i, arr) => {
  if (step.keyword !== 'CLICK') return true;
  const loc = normalise(step.locator ?? '');
  if (!richTextLocators.has(loc)) return true;
  // Drop this CLICK only if a RICH TEXT on the same locator follows (anywhere ahead, not just i+1)
  return !arr.slice(i + 1).some(s =>
    s.keyword === 'RICH TEXT' && normalise(s.locator ?? '') === loc
  );
});
```

**Test fixtures required (both cases must be pinned):**

```typescript
// Single CLICK before RICH TEXT — dropped
it('N17: drops single CLICK before RICH TEXT on same locator', () => {
  const steps = [
    makeStep({ keyword: 'CLICK',     locator: '#editor' }),
    makeStep({ keyword: 'RICH TEXT', locator: '#editor', value: 'Hello' }),
  ];
  expect(normalizeRecordedSteps(steps)).toHaveLength(1);
  expect(normalizeRecordedSteps(steps)[0].keyword).toBe('RICH TEXT');
});

// Two CLICKs before RICH TEXT — both dropped (cluster case)
it('N17: drops CLICK cluster (two CLICKs) before RICH TEXT on same locator', () => {
  const steps = [
    makeStep({ keyword: 'CLICK',     locator: '#editor' }),
    makeStep({ keyword: 'CLICK',     locator: '#editor' }),
    makeStep({ keyword: 'RICH TEXT', locator: '#editor', value: 'Hello' }),
  ];
  expect(normalizeRecordedSteps(steps)).toHaveLength(1);
  expect(normalizeRecordedSteps(steps)[0].keyword).toBe('RICH TEXT');
});

// CLICK on different locator before RICH TEXT — NOT dropped
it('N17: does not drop CLICK on different locator', () => {
  const steps = [
    makeStep({ keyword: 'CLICK',     locator: '#toolbar-btn' }),
    makeStep({ keyword: 'RICH TEXT', locator: '#editor', value: 'Hello' }),
  ];
  expect(normalizeRecordedSteps(steps)).toHaveLength(2);
});
```

### N2a — Verify still needed after widget engine

N2a drops CLICK steps whose locator targets PrimeNG dynamic session-scoped panel IDs (e.g. `#pn_id_7_panel`, `p-calendar` inner content divs).

With the widget engine, `resolveWidget()` reroutes a click on a PrimeNG calendar day cell to the `<p-calendar>` root. The click event reaching N2a will now have locator `p-calendar[formcontrolname="dob"]` — not the inner session-scoped ID that N2a currently matches.

**Conclusion:** N2a remains needed for residual noise clicks that `resolveWidget()` does not claim (e.g. clicks on the calendar overlay backdrop, month navigation arrows). Do NOT remove N2a. The widget engine handles the primary interaction; N2a handles the residual noise.

### All other N-rules — no change needed

| Rule | Assumption | Impact of Phase 2 |
|---|---|---|
| N4 (consecutive FILLs) | Keys on `keyword === 'FILL'` | RICH TEXT has a different keyword — not collapsed by N4 ✅ |
| N5 (CLICK before FILL/SELECT) | Keys on `keyword === 'FILL' \|\| 'SELECT'` | RICH TEXT not matched — N17 handles it separately ✅ |
| N5b (CLICK cluster before SELECT) | Keys on SELECT | No new SELECT-like keywords in Phase 2 ✅ |
| N9 (dual-locator collapse) | Keys on locator strings | Widget engine changes target element, not locator grammar — N9 unaffected ✅ |
| N11 (ASSERT dual-locator) | Keys on ASSERT keywords | Phase 2 adds no new ASSERT keywords ✅ |
| N15 (CLICK combobox → COMBOBOX SELECT) | Keys on `combobox:` prefix | Phase 2 does not change combobox handling ✅ |
| N16 (aria-label XPath collapse) | Keys on XPath format | Widget engine does not change XPath strategy ✅ |

---

## Section 6 — Testing Strategy

### New test file: `src/utils/__tests__/widgetRules.test.ts`

One `detect()` true-case and one false-case per rule. One `root()` test per rule. Engine contract tests.

```typescript
// Engine contracts
it('returns matched:false for unrecognised element', () => {
  expect(resolveWidget(document.createElement('div'))).toEqual({ matched: false });
});
it('bad rule detect() throws — engine skips silently', () => {
  // resolveWidget accepts an optional second arg `rules` for testability (defaults to WIDGET_RULES)
  const bad = [{ name:'bad', detect: ()=>{throw new Error()}, root:(el)=>el,
                 keyword:'CLICK', interactionClass:'clickable', noIdLocator:false, locatorHint:'universal' }];
  expect(()=> resolveWidget(document.createElement('button'), bad)).not.toThrow();
  expect(resolveWidget(document.createElement('button'), bad)).toEqual({ matched: false });
});

// Rule: primeng-calendar
it('detects day cell click inside p-calendar', () => {
  const host = document.createElement('p-calendar');
  const cell = document.createElement('td');
  host.appendChild(cell);
  expect(findRule('primeng-calendar').detect(cell)).toBe(true);
});
it('does not detect a plain button as primeng-calendar', () => {
  expect(findRule('primeng-calendar').detect(document.createElement('button'))).toBe(false);
});

// Rule: aria-switch
it('detects element with role=switch', () => {
  const el = document.createElement('div');
  el.setAttribute('role', 'switch');
  expect(findRule('aria-switch').detect(el)).toBe(true);
});

// Rule: aspnet-webforms — noIdLocator
it('aspnet-webforms rule sets noIdLocator:true', () => {
  const el = document.createElement('input');
  el.id = 'ctl00_ContentPlaceHolder1_txtEmail';
  const result = resolveWidget(el);
  expect(result.matched).toBe(true);
  expect(result.noIdLocator).toBe(true);
});

// Rule: contenteditable-richtext — boundary pinned
it('multi-paragraph contenteditable is claimed as RICH TEXT', () => {
  const host = document.createElement('div');
  host.setAttribute('contenteditable', 'true');
  host.appendChild(document.createElement('p'));
  host.appendChild(document.createElement('p'));  // children.length > 1
  const span = document.createElement('span');
  host.appendChild(span);
  expect(findRule('contenteditable-richtext').detect(span)).toBe(true);
});
it('single-paragraph contenteditable is NOT claimed (treated as plain input)', () => {
  const host = document.createElement('div');
  host.setAttribute('contenteditable', 'true');
  host.appendChild(document.createElement('p'));  // children.length === 1, no br/h*/ul
  const span = document.createElement('span');
  host.appendChild(span);
  // children.length is now 2 (p + span) — test with truly single-child
  const host2 = document.createElement('div');
  host2.setAttribute('contenteditable', 'true');
  const only = document.createElement('p');
  host2.appendChild(only);
  expect(findRule('contenteditable-richtext').detect(only)).toBe(false);
});

// Rule: quill-editor
it('resolveWidget returns RICH TEXT keyword for Quill editor', () => {
  const container = document.createElement('div');
  container.className = 'ql-editor';
  const span = document.createElement('span');
  container.appendChild(span);
  const result = resolveWidget(span);
  expect(result.matched).toBe(true);
  expect(result.keyword).toBe('RICH TEXT');
});
```

### Extensions to existing test files

**`src/utils/__tests__/interactionType.test.ts`**
```typescript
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
```

**`src/utils/__tests__/recorderParser.test.ts`** — N17 + N2a regression
```typescript
it('N17: drops CLICK immediately before RICH TEXT on same locator', () => {
  const steps = [
    makeStep({ keyword: 'CLICK',     locator: '#editor' }),
    makeStep({ keyword: 'RICH TEXT', locator: '#editor', value: 'Hello' }),
  ];
  expect(normalizeRecordedSteps(steps)).toHaveLength(1);
  expect(normalizeRecordedSteps(steps)[0].keyword).toBe('RICH TEXT');
});
it('N2a: still drops PrimeNG session-id clicks after widget engine reroutes primary interaction', () => {
  const steps = [
    makeStep({ keyword: 'CLICK',      locator: '#pn_id_7_panel' }),
    makeStep({ keyword: 'DATE PICKER',locator: 'p-calendar[formcontrolname="dob"]', value: '01/01/2025' }),
  ];
  const result = normalizeRecordedSteps(steps);
  expect(result).toHaveLength(1);
  expect(result[0].keyword).toBe('DATE PICKER');
});
```

**`src/utils/__tests__/selfHealing.test.ts`** — widget rule tiebreaker (separate sort key)
```typescript
it('W-score: same-widgetRule candidate wins tiebreaker when normalised scores are equal', () => {
  const profile  = makeProfile({ widgetRule: 'primeng-calendar', keyword: 'DATE PICKER' });
  // Both candidates have the same testId → same normalised score
  const specific = makeCandidate({ widgetRule: 'primeng-calendar', testId: 'cal' });
  const generic  = makeCandidate({ widgetRule: null,              testId: 'cal' });
  const [first]  = scoreCandidates(profile, [generic, specific]);
  // specific must rank first despite equal normalised score
  expect(first.widgetRule).toBe('primeng-calendar');
});

it('W-score: higher normalised score still wins even without widget rule match', () => {
  const profile   = makeProfile({ widgetRule: 'primeng-calendar', keyword: 'DATE PICKER' });
  const widgetMatch = makeCandidate({ widgetRule: 'primeng-calendar', cssSelector: 'div.cal' }); // lower normalised
  const betterFit   = makeCandidate({ widgetRule: null,              testId: 'cal' });            // higher normalised
  const [first]     = scoreCandidates(profile, [widgetMatch, betterFit]);
  // normalised score wins over widget tiebreaker — wScore is tiebreaker only
  expect(first.widgetRule).toBeNull();
});
```

### Manual smoke tests (add to Phase 1a smoke test doc)

| ID | Scenario | Expected |
|----|----------|----------|
| SC-10 | Record click on PrimeNG `p-calendar` day cell | keyword=DATE PICKER, locator targets `<p-calendar>` not `<td>` |
| SC-11 | Record click on `[role="switch"]` toggle | keyword=TOGGLE |
| SC-12 | Record fill in Quill `.ql-editor` | keyword=RICH TEXT, locator targets `.ql-container` |
| SC-13 | Record on ASP.NET WebForms page | No `ctl00_` id in `alternatives[]`; locator falls to `name`/`role`/`testid` |
| SC-14 | Record on page with no matching rules | `widgetRule=null`, behaviour identical to Phase 1 |
| SC-15 | Record on page where `detectFramework()` returns `unknown:true` | All universal strategies run, no regression |

---

## Section 7 — Success Criteria

| ID | Criterion | Verified by |
|----|-----------|-------------|
| SC-W1 | `resolveWidget()` returns `matched:false` for unknown elements | Unit test |
| SC-W2 | Bad `detect()` rule never crashes recorder | Unit test (throw inside detect) |
| SC-W3 | PrimeNG calendar day cell click → `DATE PICKER`, locator on `<p-calendar>` | Unit test + SC-10 smoke |
| SC-W4 | `[role=switch]` click → `TOGGLE` keyword | Unit test + SC-11 smoke |
| SC-W5 | Quill editor fill → `RICH TEXT`, locator on `.ql-container` | Unit test + SC-12 smoke |
| SC-W6 | ASP.NET WebForms element → `noIdLocator:true`, `ctl00_` id absent from alternatives | Unit test + SC-13 smoke |
| SC-W7 | `TOGGLE` / `RICH TEXT` in `interactionType.ts` gate | Unit test |
| SC-W8 | `TOGGLE` / `RICH TEXT` dispatchable by debugger | Manual debugger test |
| SC-W9 | N17 drops CLICK before RICH TEXT on same locator | Unit test |
| SC-W10 | N2a still drops PrimeNG session-id noise after engine reroutes primary | Unit test |
| SC-W11 | Same-`widgetRule` healer candidate scores higher than generic candidate | Unit test |
| SC-W12 | `widgetRule` and `frameworkHints` stored in Locator repo | Integration: inspect repo after recording |
| SC-W13 | Phase 3+ stub rules (`detect: ()=>false`) never fire | Unit test |

---

## Out of Scope (Phase 2)

- Slider detection (P3 stub registered, `detect: ()=>false`)
- Autocomplete/typeahead portal detection (requires MutationObserver extension — Phase 3)
- Multiselect chips live detection (P3 stub registered)
- Nested shadow DOM (Phase 4)
- React Fiber / Vue / Svelte framework layers (Phase 4)
- AG Grid, Kendo, DevExtreme, Ant Design component-library grids (Phase 4)
- `scheduleUniversalEnrichment` revival (requires server patch endpoint — Phase 3)
- Visual bounding box in `DomCandidate` (Phase 3 — P3-B)
