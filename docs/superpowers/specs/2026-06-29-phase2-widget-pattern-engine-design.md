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

{ name: 'contenteditable-richtext',
  detect: (el) => {
    var t = el.closest('[contenteditable="true"]');
    // multi-line rich content only — excludes simple single-line editable fields
    return !!t && (t.children.length > 1 || !!t.querySelector('p,br,h1,h2,ul,ol'));
  },
  root:   (el) => el.closest('[contenteditable="true"]'),
  keyword: 'RICH TEXT', interactionClass: 'fillable',
  noIdLocator: false, locatorHint: 'aria-label' },
```

### Legacy .NET — ID Suppression Rules

`keyword: null` and `interactionClass: null` mean: do not override the keyword or interaction gate. Only suppress the bad locator strategy.

```js
{ name: 'aspnet-webforms',
  detect: (el) => /^ctl\d{2}_/.test(el.id || '') || !!document.getElementById('__VIEWSTATE'),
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

### `src/utils/codegenGenerator.ts`

Add keyword dispatch cases (place alongside existing keyword cases):
```typescript
case 'TOGGLE':
  return `await ${loc}.click(); // toggle`;

case 'RICH TEXT':
  return [
    `await ${loc}.click();`,
    `await ${loc}.selectAll();`,
    `await ${loc}.type(${JSON.stringify(step.value || '')});`,
  ].join('\n');

case 'MULTISELECT':
  return (step.value || '').split(',').map((v: string) =>
    `await ${loc}.locator('[aria-label="${v.trim()}"]').click();`
  ).join('\n');

case 'STAR RATING': {
  const stars = parseInt(step.value || '1', 10);
  return `await ${loc}.locator('[aria-label="${stars} star"], [aria-label="${stars} stars"]').click();`;
}
```

### `src/ui/routes/debugger.routes.ts`

Add cases to the keyword execution switch (alongside existing FILL, CLICK, etc.):
```typescript
case 'TOGGLE':
  await page.locator(selector).click();
  break;

case 'RICH TEXT':
  await page.locator(selector).click();
  await page.locator(selector).selectAll();
  await page.locator(selector).type(value || '');
  break;

case 'MULTISELECT':
  for (const opt of (value || '').split(',')) {
    await page.locator(selector).locator(`[aria-label="${opt.trim()}"]`).click();
  }
  break;

case 'STAR RATING':
  const stars = parseInt(value || '1', 10);
  await page.locator(selector)
    .locator(`[aria-label="${stars} star"], [aria-label="${stars} stars"]`)
    .click();
  break;
```

### `src/utils/healingEngine.ts`

Add `widgetRule?: string | null` to `DomCandidate` (already has `shadowHostSelector` from Phase 1b-ii):
```typescript
widgetRule?: string | null;
```

Add widget-rule scoring dimension in `scoreCandidate()`:
```typescript
// W — widget rule match: same widget family = +5
const wScore = (profile.widgetRule && c.widgetRule === profile.widgetRule) ? 5 : 0;
```

Include `wScore` in the weighted total. Max raw score increases from 49 to 54 — normalise to 100 accordingly (or keep 49 cap and treat wScore as a tiebreaker added after normalisation; simpler and avoids re-tuning other weights).

**Recommendation:** add `wScore` as a **post-normalisation tiebreaker**:
```typescript
const normalised = Math.round((rawScore / 49) * 100);
return Math.min(100, normalised + wScore);
```

---

## Section 5 — N-Rule Audit

### N17 — New rule (Phase 2 addition)

**Pattern:** CLICK step immediately before a RICH TEXT step on the same locator.
**Action:** Drop the CLICK.
**Why:** Clicking into a Quill/TipTap editor to focus it emits a CLICK event; the subsequent FILL (now RICH TEXT) on the same element makes the CLICK redundant. Same as N5 but for RICH TEXT.
**Position in pipeline:** After N5, before N9. N17 must run after N5 so N5 does not consume RICH TEXT steps first. RICH TEXT is not a FILL — N5 only drops CLICK before FILL/SELECT.

```typescript
// N17 — CLICK before RICH TEXT on same locator → drop CLICK
steps = steps.filter((step, i, arr) => {
  if (step.keyword !== 'CLICK') return true;
  const next = arr[i + 1];
  return !(next && next.keyword === 'RICH TEXT' &&
           normalise(next.locator ?? '') === normalise(step.locator ?? ''));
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

**`src/utils/__tests__/selfHealing.test.ts`** — widget rule score boost
```typescript
it('W-score: same-widgetRule candidate scores higher than generic candidate', () => {
  const profile = makeProfile({ widgetRule: 'primeng-calendar', keyword: 'DATE PICKER' });
  const specific = makeCandidate({ widgetRule: 'primeng-calendar', testId: 'cal' });
  const generic  = makeCandidate({ widgetRule: null,              testId: 'cal' });
  const [first, second] = scoreCandidates(profile, [generic, specific]);
  expect(first.score).toBeGreaterThan(second.score);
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
