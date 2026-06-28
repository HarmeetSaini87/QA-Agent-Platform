# Universal DOM Fingerprint — Backlog & Phase Fit Analysis

**Created:** 2026-06-28  
**Owner:** Harmeet Saini  
**Source:** R&D vision (31-layer Universal DOM Intelligence Engine)  
**Rule:** Deep codebase analysis required before touching anything. Each item that enters Phase 2 or Phase 3 must go through brainstorm → spec → plan cycle. This file is the durable backlog index.

---

## 1. Codebase Reality Check (as of 2026-06-28)

Before classifying any R&D item as "missing," what does the codebase actually have?

### Already Wired (not gaps)

| R&D Layer | Claimed "missing" | Reality |
|---|---|---|
| **Layer 10 — Frame/iframe** | "Not implemented" | **FULLY wired.** `SWITCH FRAME` / `SWITCH MAIN` keywords, `_iframeContextMap`, `frameContext` field in `RecorderEvent`, auto-emit on first iframe interaction, `_iframeSelector()` priority logic, `_iframeIsVisible()` check. Same-origin iframes fully covered. |
| **Layer 8 — SVG** | "Not captured" | **Partially wired.** `SVG_ACTIONABLE_TAGS = {text, tspan, use, image, foreignobject}`, `isSvgActionable()` function, SVG locator builder including React Flow connector path detection. Non-actionable SVG structural containers are explicitly filtered. |
| **Layer 16 — React Flow** | "Not captured" | **Fully wired.** `RF_NODE_DRAG`, `RF_CONNECT`, `RF_PAN`, `RF_DROP_NODE` event types + keywords. Canvas bounding rect, graph coordinates, `data-nodeid`, `data-handleid`. Already a first-class citizen. |
| **Layer 12 — Angular** | "Not implemented" | **Partially wired.** `formcontrolname` + `ng-reflect-name` already used as locator strategies in `buildUniversalAlternatives` (strategies 4.5A/4.5B). Dynamic-ID filter strips Angular session IDs (`ny3`, `ny12`). Not a framework detector, but Angular-specific strategies exist. |
| **Layer 25 — MutationObserver** | "Not implemented" | **Exists but scoped.** `_domObserver` at line 2890 monitors `childList` + `attributes`. Used for: (1) shadow root injection, (2) iframe injection, (3) toast/alert visibility detection. **NOT used for element fingerprint enrichment** — that's the gap. |
| **Layer 6 — Bounding box** | "Not captured" | **Computed but not stored.** `getBoundingClientRect()` is called in 8+ places (iframe visibility, React Flow canvas math, scroll detection, SVG hit testing). But the rect is **never stored in `DomCandidate` or `HealingProfile`**. |
| **scheduleUniversalEnrichment** | "Wired stub" | **Dead code.** Defined at line 861 but **never called.** Comment at line 1382 explains why: step is POSTed synchronously so `requestIdleCallback` fires too late. No call site exists anywhere. |

### Confirmed Gaps (truly not wired)

| R&D Layer | Status |
|---|---|
| Framework Detector (pre-scan module) | ❌ None — Angular/PrimeNG detection is scattered inline |
| React Fiber (Layer 11) — FiberNode, displayName, props | ❌ No `__react*` / `_reactFiber` detection |
| Vue (Layer 13) — `__vue__`, component, props | ❌ Not implemented |
| Svelte (Layer 14) — `__svelte` | ❌ Not implemented |
| Lit (Layer 15) | ❌ Not implemented |
| Nested/recursive shadow DOM (Layer 9) | ❌ One level only (Phase 1b) |
| Visual bounding box stored in DomCandidate/HealingProfile | ❌ Computed inline, never persisted |
| AG Grid (Layer 18) — row-id, col-id, virtual rows | ❌ Not implemented |
| Kendo (Layer 22) — k-grid, k-dropdown | ❌ Not implemented |
| DevExtreme (Layer 23) — dx- prefix | ❌ Not implemented |
| Ant Design (Layer 24) — ant- prefix | ❌ Not implemented |
| MutationObserver for fingerprint enrichment (Layer 25) | ❌ Observer exists, but not hooked to fingerprinting |
| Event listener capture (Layer 26) — attached listeners | ❌ Not implemented |
| Network/XHR correlation (Layer 27) | ❌ Not implemented |
| Visual AI / screenshot hash (Layer 28) | ❌ Not implemented |
| OCR (Layer 29) | ❌ Not implemented |
| AI Semantic Layer (Layer 30) — natural language naming | ❌ Not implemented |
| Canvas (Layer 17) — no-DOM, mouse coords, CV | ❌ Not implemented (Canvas Drag coordinates captured but not CV) |

---

## 2. Phase 2 Fit (WS-4: Keyword Intelligence + Widget Capture)

Phase 2 adds correct keyword detection for composite widgets (date pickers, dropdowns, file upload, toggles, rich-text editors, sliders, multi-select chips). The following R&D items naturally belong here because they directly serve keyword correctness or locator ranking for these widget types.

### Items that FIT into Phase 2

#### P2-A: Visual Bounding Box in DomCandidate / HealingProfile
**Why Phase 2:** Date picker popups, dropdown overlays, and modal dialogs open at computed positions. A `boundingBox` field in `DomCandidate` lets the healer disambiguate two same-text buttons by position — critical when widget popups have multiple "OK" buttons.

**What it touches:**
- `DomCandidate` interface in `src/utils/healingEngine.ts` — add `boundingBox?: { x: number; y: number; width: number; height: number } | null`
- `DOM_SCANNER_IIFE` in `healingEngine.ts` — add `getBoundingClientRect()` to the candidate map
- `HealingProfile` in `src/data/types.ts` — add `boundingBox` field
- `snapshotElement()` in `content_script.js` — add `boundingBox` capture
- **Impact:** Additive only. No existing consumer reads `boundingBox`; adding it to the interface doesn't break anything. Low risk.

#### P2-B: MutationObserver → Widget Popup Detection
**Why Phase 2:** The existing `_domObserver` already watches `childList` mutations. Phase 2 widget capture needs to know when a date picker popup, dropdown option list, or autocomplete panel is **added to the DOM** so the recorder can emit the correct keyword (FILL the input, not CLICK the day cell). The observer exists — it just doesn't feed into keyword decisions.

**What it touches:**
- `content_script.js` — extend `_domObserver`'s `addedNodes` handler to check new nodes against a widget-popup pattern list (`.p-datepicker`, `.mat-datepicker-popup`, `.dp-popup`, etc.)
- When a popup matching a known widget pattern appears, tag the pending step context so the keyword emitter can choose correctly
- **Impact:** Additive to existing observer. N2a/N2b rules already handle PrimeNG date picker — this generalizes that pattern. N-rule review required.

#### P2-C: Lightweight Framework Detector (pre-scan flag)
**Why Phase 2:** Widget keyword detection accuracy improves significantly if we know the stack before scanning. A `<mat-datepicker>` needs different handling than `<p-calendar>`. A 10-line pre-scan that sets `window.__qaStack` flags takes <1ms and costs nothing.

**What it touches:**
- `content_script.js` — add `detectFramework()` at initialization, storing result in a module-scoped variable
- Detection signals: `window.ng` (Angular), `window.__REACT_DEVTOOLS_GLOBAL_HOOK__` or `document.querySelector('[data-reactroot]')` (React), `window.__vue_app__` or `document.querySelector('[data-v-]')` (Vue), PrimeNG (`window.PrimeFaces` or `p-` custom elements in DOM), Material UI (`mat-` custom elements), Ant Design (`ant-` prefix classes)
- **Impact:** Read-only introspection. No mutation of page state. Used only to tune strategy priority — never a hard branch. Per roadmap principle #2.

#### P2-D: New Keywords for Widget Catalog
**Why Phase 2:** These are the explicit WS-4 deliverables from the roadmap widget catalog.

| New Keyword | Widget | Interaction class | N-rule needed? |
|---|---|---|---|
| `TOGGLE` | Switch/toggle/checkbox role=switch | `checkable` | Possible N-new: CLICK on `[role=switch]` → TOGGLE |
| `SLIDER` | Range input / custom slider | `fillable` | TBD during brainstorm |
| `RICH TEXT` | contenteditable divs (Quill, TipTap, Froala) | `fillable` | N-new: FILL on contenteditable → RICH TEXT |
| `MULTISELECT` | Multi-select chips, checkbox group | `selectable` | N5b extension for multi-select burst |
| `STAR RATING` | Rating widget clicks | `clickable` | Probably not — single CLICK |

- `interactionType.ts` — add new entries to `KEYWORD_REQUIRED`
- `keywords.json` — add new category entries with tooltip/helpLabel
- `EVENT_TO_KEYWORD` in `recorderParser.ts` — add new event mappings
- N-rules review: which existing rules assume only current keywords? N5, N5b, N9, N15, N16 all key on keyword values.
- **Impact:** Medium. Every new keyword must be taught to `interactionType.ts`, `keywords.json`, `EVENT_TO_KEYWORD`, codegen dispatch, and reviewed against all 16 N-rules. Misplace a keyword and N9/N11 can silently drop real steps.

#### P2-E: Angular strategy formalization
**Why Phase 2:** `formcontrolname` strategies already exist at lines 1137–1192 in `content_script.js` as inline anonymous logic. Phase 2's framework detector flag (`__qaStack.angular = true`) should gate these strategies explicitly instead of running them speculatively on all pages. Also adds `ng-reflect-name` as a first-class strategy in `buildUniversalAlternatives`.

**Impact:** Refactor of existing code (lines 1137-1192). Low risk if done carefully — strategies currently produce correct results, just not gated.

---

## 3. Phase 3 Fit (WS-5: AI + Vision Tiers)

Phase 3 adds T4-LLM and T5-Vision to the heal cascade, feeding the existing `HealingProposal` pipeline.

### Items that FIT into Phase 3

#### P3-A: AI Semantic Layer (Layer 30) — natural language element naming
**Why Phase 3:** T4-LLM needs a way to describe the element to the LLM. Instead of `button#btn-0x3f`, it should say "Login Button" or "Submit Order". This is the input to the LLM prompt. The `smartName` field already partially does this (recorder emits human-readable names), but it's not stored in the healing context.

**What it touches:**
- `HealingProfile` in `types.ts` — add `semanticName?: string` field
- `buildStepMeta()` in `content_script.js` — populate from existing `smartName` logic
- T4-LLM prompt builder (new file in Phase 3) — use `semanticName` as the element description
- **Impact:** Additive. `smartName` already computed, just not persisted to `HealingProfile`.

#### P3-B: Visual Bounding Box for T5-Vision (depends on P2-A)
**Why Phase 3:** T5-Vision needs to know where on the screen the element was to correlate with a screenshot. If P2-A already added `boundingBox` to `DomCandidate` and `HealingProfile`, T5-Vision can use it directly. P3-B is zero additional change if P2-A ships.

#### P3-C: scheduleUniversalEnrichment revival (with server-side patch endpoint)
**Why Phase 3:** The function exists at line 861 but is never called because the server `/api/recorder/step` doesn't support async enrichment patches. Phase 3 could add `/api/recorder/step/:stepId/enrich` so the rIC callback can POST an enrichment patch after the step is saved. This enables the full 10-strategy scan to run in idle time rather than blocking the capture event.

**What it touches:**
- New endpoint: `POST /api/recorder/step/:stepId/enrich` in `recorder.routes.ts`
- `content_script.js` — call `scheduleUniversalEnrichment()` after `postStep()` returns the stepId
- **Impact:** Server-side additive. Recorder-side: one call site added. Careful: must handle race where user stops recording before rIC fires.

#### P3-D: MutationObserver for element change tracking (Layer 25 full)
**Why Phase 3:** T4-LLM benefits from knowing "this element's text changed from X to Y between record and execution" — that's a healing signal. The existing `_domObserver` tracks attribute mutations (`hasAttrMutation` flag) but doesn't store what changed or on which element.

**Impact:** Significant extension to observer logic. Defer to Phase 3 where AI can consume mutation history.

---

## 4. Dedicated Backlog (Phase 4+, no Phase 2/3 inclusion)

These items require standalone brainstorm sessions. Too large, too risky, or not needed until Phase 2/3 foundation is stable.

| Item | Reason for deferral |
|---|---|
| **React Fiber (Layer 11)** | Requires `__REACT_DEVTOOLS_GLOBAL_HOOK__` injection and FiberNode tree walking — this is what React DevTools does. High complexity, potential page-side effects if done wrong. Phase 4. |
| **Vue detection (Layer 13)** | `__vue_app__` / `_vei` vary by Vue version. Low enterprise priority until Vue apps appear in customer portfolio. |
| **Svelte / Lit (Layers 14-15)** | Very low current customer prevalence. Backlog. |
| **Nested/recursive shadow DOM (Layer 9)** | One level added in Phase 1b. Multi-level requires recursive traversal with cycle detection. Phase 4. |
| **AG Grid (Layer 18)** | Virtual scrolling + row IDs need a dedicated AG Grid adapter module. Phase 4. |
| **Kendo / DevExtreme / Ant Design (Layers 22-24)** | Customer demand driven. Add when a customer brings one of these. Backlog. |
| **Event listener capture (Layer 26)** | `getEventListeners()` is DevTools-only (not available in page context). Would need a monkey-patch injected before page JS runs. Complex, fragile. Backlog. |
| **Network/XHR correlation (Layer 27)** | Requires a service worker or `chrome.devtools.network` API (only in DevTools panels). Architecture decision required. Phase 4+. |
| **Canvas / OCR (Layers 17, 29)** | No DOM. Requires `canvas.toDataURL()` + server-side Tesseract or Vision API. Phase 4+. |
| **Visual AI screenshot hash (Layer 28)** | Phase 3 lays the groundwork (bounding box + screenshot capture at heal time). Full visual fingerprint is Phase 4+. |

---

## 5. Cross-Cutting Constraints to Honor (from Roadmap)

Before ANY item above enters a spec, the author must verify:

1. **Locator Grammar Contract** — if the item introduces a new `selectorType` value, all 5 consumers must be updated together: recorder, types.ts, codegen, debugger, healer.
2. **N-rule review** — any item that changes emitted keywords or event types must audit N1-N16 (especially N5, N5b, N9, N11, N15, N16) for assumption breaks.
3. **No hard framework branches** — framework detection must tune ranking/strategy priority only. Never `if (isAngular) { ... only path ... }`.
4. **Interaction-type gate** — every new keyword must appear in `interactionType.ts` `KEYWORD_REQUIRED` before it can be stored as a healed/recorded step.
5. **Proposal pipeline only** — AI/Vision (Phase 3) must feed `HealingProposal` flow, never auto-apply directly.
6. **scheduleUniversalEnrichment** is dead code — do NOT call it until the server patch endpoint exists.
7. **`_domObserver` is live infrastructure** — any extension to it must not break the shadow root injection or iframe injection paths it currently manages.
